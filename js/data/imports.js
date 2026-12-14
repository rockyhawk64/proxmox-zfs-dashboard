// Pools on connected drives that aren't imported: what's on them, whether they can be imported, and importing.
//
// lsblk already knows which partitions hold ZFS (from udev, without touching the drives), so the
// real scan (`zpool import`, which reads every drive's labels and wakes sleeping ones) only runs
// when such partitions exist, and again only when they change or on a manual refresh.

import { run, runLoose, logged, num } from "../util.js";

const STATES = new Set(["ONLINE", "DEGRADED", "FAULTED", "OFFLINE", "UNAVAIL", "REMOVED", "AVAIL", "INUSE"]);
const SECTIONS = { logs: "Log", cache: "Cache", spares: "Spare", special: "Special", dedup: "Dedup" };
const GROUP_NAMES = { mirror: "Mirror", raidz: "RAIDZ", draid: "dRAID" };

let cache = null; // { sig, pools }
export function clearImportCache() { cache = null; }

// `zpool import` has no JSON output, so its text is read here. Layout per pool:
//    pool: tank           (key lines, right-aligned)
//      id: 1234…
//   state: ONLINE
//  status: …              (may continue on tab-indented lines)
//  action: …
//  config:
//  <tab>tank        ONLINE
//  <tab>  mirror-0  ONLINE  (two spaces per level)
export function parseImport(text) {
  const pools = [];
  let cur = null;
  let key = null;
  let inConfig = false;
  for (const line of String(text).split("\n")) {
    const m = line.match(/^ *(pool|id|state|status|action|see|comment|config):(.*)$/);
    if (m) {
      if (m[1] === "pool") {
        cur = { name: m[2].trim(), id: null, state: "", status: "", action: "", tree: [] };
        pools.push(cur);
        inConfig = false; key = null;
      } else if (cur) {
        inConfig = m[1] === "config";
        key = inConfig ? null : m[1];
        if (key) cur[key] = m[2].trim();
      }
      continue;
    }
    if (!cur || !line.trim()) continue;
    if (inConfig) {
      const t = line.match(/^\t( *)(\S+)(?:\s+(\S+))?/);
      if (!t) continue;
      const depth = Math.floor(t[1].length / 2);
      const state = (t[3] || "").toUpperCase();
      // Only vdev lines; notes like "Additional devices are known…" are skipped.
      if (STATES.has(state) || (depth === 0 && SECTIONS[t[2]])) cur.tree.push({ depth, name: t[2], state });
    } else if (key && /^\s/.test(line)) {
      cur[key] += ` ${line.trim()}`;
    }
  }
  for (const p of pools) p.groups = groupsOf(p);
  return pools;
}

function groupsOf(pool) {
  const groups = [];
  let role = null;
  let group = null;
  for (const e of pool.tree) {
    if (e.depth === 0) { role = e.name === pool.name ? null : SECTIONS[e.name] || e.name; group = null; continue; }
    if (e.depth === 1) {
      const base = Object.keys(GROUP_NAMES).find((k) => e.name.startsWith(k));
      if (base) {
        const level = e.name.match(/^raidz(\d)/i);
        const label = level ? `RAIDZ${level[1]}` : GROUP_NAMES[base];
        group = { kind: base, label: role ? `${role} ${label.toLowerCase()}` : label, role, state: e.state, leaves: [] };
        groups.push(group);
      } else {
        group = null;
        groups.push({ kind: "single", label: role ? `${role} drive` : "Single drive", role, state: e.state, leaves: [{ name: e.name, state: e.state }] });
      }
      continue;
    }
    // Deeper: drives, possibly under replacing-0 / spare-0, which are flattened.
    if (group && !/^(replacing|spare)-\d+$/.test(e.name)) group.leaves.push({ name: e.name, state: e.state });
  }
  // Letter groups only when there's more than one of a kind ("Mirror A", "Mirror B").
  const totals = {};
  groups.forEach((g) => { totals[g.label] = (totals[g.label] || 0) + 1; });
  const seen = {};
  groups.forEach((g) => { if (totals[g.label] > 1 && g.kind !== "single") { seen[g.label] = (seen[g.label] || 0) + 1; g.label = `${g.label} ${String.fromCharCode(64 + seen[g.label])}`; } });
  return groups;
}

// Partitions lsblk marks as ZFS that aren't part of an imported pool.
function foreignZfs(disks, used) {
  return disks.filter((d) => !used.has(d.path)).flatMap((d) => d.parts.filter((p) => p.fstype === "zfs_member").map((p) => `${p.path}=${p.uuid || ""}`)).sort();
}

export async function loadImportable(disks, used, partToDisk, force = false) {
  const found = foreignZfs(disks, used);
  if (!found.length) { cache = { sig: "", pools: [] }; return []; }
  const sig = found.join(",");
  let pools;
  if (!force && cache && cache.sig === sig) pools = cache.pools;
  else {
    // -d by-id: the names shown (and kept after importing) are the stable /dev/disk/by-id ones,
    // and pools inside VM disks (zvols) aren't listed.
    const out = await logged("zpool import (scan)", run(["sh", "-c", "timeout 90 zpool import -d /dev/disk/by-id 2>&1; true"]));
    pools = parseImport(out);
    cache = { sig, pools };
  }
  // Link each drive name to the physical disk.
  const names = [...new Set(pools.flatMap((p) => p.groups.flatMap((g) => g.leaves.map((l) => l.name))))].filter((n) => !/^\d+$/.test(n));
  const real = new Map();
  if (names.length) {
    const paths = names.map((n) => `/dev/disk/by-id/${n}`);
    const out = await logged("realpath (import)", run(["realpath", "-m", ...paths])).catch(() => "");
    String(out).split("\n").forEach((r, i) => { if (i < names.length) real.set(names[i], r.trim()); });
  }
  return pools.map((p) => ({
    ...p,
    groups: p.groups.map((g) => ({ ...g, leaves: g.leaves.map((l) => ({ ...l, disk: partToDisk.get(real.get(l.name)) || null })) })),
  }));
}

// Whether the pool can be imported here, and why not. Exactly one of:
// "vm"       its drives are passed through to a VM (running or not),
// "blocked"  ZFS says it can't be imported (missing drives, unsupported features, damage),
// "ready"    it can be imported (maybe degraded, read-only, or after another system used it).
export function importState(pool, importedNames) {
  const leaves = pool.groups.flatMap((g) => g.leaves);
  const disks = [...new Set(leaves.map((l) => l.disk).filter(Boolean))];
  const missing = leaves.filter((l) => !l.disk || ["UNAVAIL", "FAULTED", "REMOVED", "OFFLINE"].includes(l.state)).length;
  const vms = [...new Map(disks.filter((d) => d.passedTo).map((d) => [d.passedTo.id, d.passedTo])).values()];
  const text = `${pool.status} ${pool.action}`;

  if (vms.length) {
    const vm = vms[0];
    const keys = disks.filter((d) => d.passedTo && d.passedTo.id === vm.id).map((d) => d.passKey).filter(Boolean);
    const running = vm.status === "running";
    return {
      kind: "vm", cls: "neutral", label: "In use",
      reason: `Passed through to VM ${vm.id} ${vm.name}${running ? ", which is running" : ""}`,
      help: `Only one system can use a pool at a time. To import it here, ${running ? "shut down the VM, then " : ""}remove the drives from it in the Proxmox Shell:`,
      command: [running ? `qm shutdown ${vm.id}` : null, keys.length ? `qm set ${vm.id} --delete ${keys.join(",")}` : null].filter(Boolean).join("\n"),
    };
  }
  if (/cannot be imported(?! in read-write)/i.test(pool.action) || ["UNAVAIL", "FAULTED"].includes(pool.state.toUpperCase())) {
    // ZFS's own explanation is kept for the cases worded here only briefly (it lists the features).
    let reason;
    let help = null;
    if (/feature/i.test(text)) { reason = "Uses ZFS features this server's version of ZFS doesn't support"; help = pool.status; }
    else if (missing) reason = `${missing} of ${leaves.length} drive${leaves.length === 1 ? "" : "s"} missing, too many to import`;
    else { reason = firstSentence(pool.status) || "ZFS can't import it"; help = pool.status !== reason ? pool.status : null; }
    return { kind: "blocked", cls: "bad", label: "Can't import", reason, help };
  }
  const readOnly = /read-only/i.test(text);
  const otherSystem = /another system|'-f'/i.test(text);
  const notes = [];
  if (missing) notes.push(`${missing} drive${missing === 1 ? "" : "s"} missing`);
  if (readOnly) notes.push("Read-only on this server");
  if (otherSystem) notes.push("Last used by another system");
  if (importedNames.includes(pool.name)) notes.push(`Needs a new name, ${pool.name} is already in use`);
  return {
    kind: "ready",
    cls: missing ? "warn" : "ok",
    label: missing ? "Degraded" : "Can be imported",
    reason: notes.join(". ") || null,
    readOnly, otherSystem, missing,
  };
}

function firstSentence(s) {
  const t = String(s || "").trim();
  const i = t.indexOf(". ");
  return i > 0 ? t.slice(0, i + 1) : t;
}

export const POOL_NAME_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,239}$/;
export function poolNameProblem(name, importedNames) {
  if (!POOL_NAME_RE.test(name)) return "Use letters, numbers, - _ . or :, starting with a letter";
  if (/^(mirror|raidz|draid|spare|log)/i.test(name) || /^c\d/.test(name)) return "ZFS reserves names starting with mirror, raidz, draid, spare, log or c and a digit";
  if (importedNames.includes(name)) return `A pool called ${name} is already imported`;
  return null;
}

// Import by numeric id (unambiguous even when two pools share a name), without mounting,
// then set where it mounts and mount everything. A read-only import isn't remembered for the next boot.
export async function importPool(pool, { name, mountUnderMnt, force, readOnly }) {
  const argv = ["zpool", "import", "-d", "/dev/disk/by-id", "-N"];
  if (force) argv.push("-f");
  if (readOnly) argv.push("-o", "readonly=on", "-o", "cachefile=none");
  argv.push(pool.id || pool.name);
  if (name !== pool.name) argv.push(name);
  await run(argv);
  if (mountUnderMnt && !readOnly) await run(["zfs", "set", `mountpoint=/mnt/${name}`, name]);
  const out = await runLoose(["sh", "-c", "zfs mount -a 2>&1; echo \"@@$?\""]);
  const code = num((String(out).match(/@@(\d+)\s*$/) || [])[1]);
  if (code) {
    const msg = String(out).replace(/@@\d+\s*$/, "").trim().split("\n")[0];
    return `${name} imported, but not everything mounted: ${msg}`;
  }
  return `${name} imported`;
}
