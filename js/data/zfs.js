// Everything read from ZFS itself: pools, their drive layout, scans, datasets, snapshots.
// Uses the JSON output added in OpenZFS 2.3 (Proxmox VE 9), so nothing depends on text layout.

import { run, runJSON, logged, num } from "../util.js";

const LEAF_TYPES = new Set(["disk", "file"]);
const GROUP_NAMES = { mirror: "Mirror", raidz: "RAIDZ", draid: "dRAID" };
const EXTRA_CLASSES = [["logs", "Log"], ["l2cache", "Cache"], ["spares", "Spare"], ["special", "Special"], ["dedup", "Dedup"]];

export async function loadPools() {
  const [status, list] = await Promise.all([
    // GUIDs are 64-bit, too big for a JavaScript number, so they're quoted before parsing.
    logged("zpool status -j --json-int", run(["zpool", "status", "-j", "--json-int"]))
      .then((t) => JSON.parse(t.replace(/"(guid|pool_guid)":\s*(\d+)/g, '"$1": "$2"'))),
    logged("zpool list -j --json-int", runJSON(["zpool", "list", "-j", "--json-int", "-o", "name,size,allocated,free,capacity,health,autoexpand"])),
  ]);

  const pools = [];
  for (const [name, p] of Object.entries(status.pools || {})) {
    const props = ((list.pools || {})[name] || {}).properties || {};
    const prop = (k) => (props[k] ? props[k].value : undefined);
    const root = (p.vdevs && (p.vdevs[name] || Object.values(p.vdevs)[0])) || {};

    const groups = buildGroups(root);
    for (const [key, label] of EXTRA_CLASSES) {
      if (p[key] && typeof p[key] === "object") groups.push(...buildGroups({ vdevs: p[key] }, label).map((g) => ({ ...g, role: label })));
    }

    pools.push({
      name,
      state: p.state || prop("health") || "UNKNOWN",
      status: p.status || null,
      action: p.action || null,
      size: num(prop("size")),
      alloc: num(prop("allocated")),
      free: num(prop("free")),
      autoexpand: prop("autoexpand") === "on",
      scan: normaliseScan(p.scan_stats),
      errorCount: num(p.error_count),
      groups,
    });
  }
  // ZFS only remembers the most recent scan, so after a resilver the last scrub comes from the pool's history.
  await Promise.all(pools.map(async (p) => {
    if (p.scan && p.scan.kind === "scrub") { p.lastScrub = { date: p.scan.end || p.scan.start, errors: p.scan.errors, repaired: p.scan.repaired, running: p.scan.running }; return; }
    const line = await logged(`scrub history ${p.name}`, run(["sh", "-c", 'zpool history "$1" 2>/dev/null | grep " zpool scrub " | grep -v -e " -s" -e " -p" | tail -n 1; true', "sh", p.name])).catch(() => "");
    const m = String(line).match(/^(\d{4})-(\d{2})-(\d{2})\.(\d{2}):(\d{2}):(\d{2})/);
    p.lastScrub = m ? { date: new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]), errors: null, running: false } : null;
  }));
  return pools;
}

// Turn the vdev tree into display groups: one per mirror / raidz / single drive.
function buildGroups(root, role = null) {
  const groups = [];
  const counters = {};
  for (const child of Object.values(root.vdevs || {})) {
    if (!child || typeof child !== "object") continue;
    const type = String(child.vdev_type || "").toLowerCase();
    if (LEAF_TYPES.has(type) || !child.vdevs) {
      groups.push({ kind: "single", label: role ? `${role} drive` : "Single drive", state: child.state, disks: [leaf(child)] });
      continue;
    }
    const base = Object.keys(GROUP_NAMES).find((k) => type.startsWith(k)) || type;
    let label = GROUP_NAMES[base] || type;
    const level = String(child.name || "").match(/^raidz(\d)/i);
    if (level) label = `RAIDZ${level[1]}`;
    counters[label] = (counters[label] || 0) + 1;
    const letter = String.fromCharCode(64 + counters[label]);
    groups.push({
      kind: base,
      label: role ? `${role} ${label.toLowerCase()} ${letter}` : `${label} ${letter}`,
      name: child.name,
      state: child.state,
      disks: leaves(child),
    });
  }
  // Only letter groups when there's more than one of a kind ("Mirror" vs "Mirror A").
  const totals = {};
  groups.forEach((g) => { const k = g.label.replace(/ [A-Z]$/, ""); totals[k] = (totals[k] || 0) + 1; });
  groups.forEach((g) => { const k = g.label.replace(/ [A-Z]$/, ""); if (totals[k] === 1) g.label = k; });
  return groups;
}

function leaves(vdev, parentType = null) {
  const out = [];
  for (const child of Object.values(vdev.vdevs || {})) {
    const type = String(child.vdev_type || "").toLowerCase();
    if (LEAF_TYPES.has(type) || !child.vdevs) out.push(leaf(child, parentType));
    else out.push(...leaves(child, type)); // replacing-0 / spare-1: flatten, remember why
  }
  return out;
}

function leaf(v, parentType = null) {
  return {
    name: v.name,
    guid: v.guid ? String(v.guid) : null,
    path: v.path || (String(v.name || "").startsWith("/") ? v.name : `/dev/disk/by-id/${v.name}`),
    state: v.state || "UNKNOWN",
    read: num(v.read_errors),
    write: num(v.write_errors),
    cksum: num(v.checksum_errors),
    replacing: parentType === "replacing",
    resilvering: Boolean(v.resilvering) || /resilver/i.test(String(v.status || "")),
  };
}

function normaliseScan(s) {
  if (!s || typeof s !== "object") return null;
  const fn = String(s.function || "").toUpperCase(); // SCRUB / RESILVER
  const st = String(s.state || "").toUpperCase(); // SCANNING / FINISHED / CANCELED
  const total = num(s.to_examine);
  const done = Number.isFinite(num(s.issued)) ? num(s.issued) : num(s.examined);
  return {
    kind: fn === "RESILVER" ? "resilver" : fn === "SCRUB" ? "scrub" : fn.toLowerCase() || null,
    running: st === "SCANNING",
    finished: st === "FINISHED",
    state: st,
    start: parseTime(s.start_time),
    end: parseTime(s.end_time),
    errors: num(s.errors),
    repaired: num(s.processed),
    percent: Number.isFinite(total) && total > 0 && Number.isFinite(done) ? Math.min(100, (done / total) * 100) : null,
    done: Number.isFinite(done) ? done : null,
    total: Number.isFinite(total) ? total : null,
    // Speed over the current pass, for a time estimate.
    rate: (() => {
      const since = parseTime(s.pass_start) || parseTime(s.start_time);
      const passDone = Number.isFinite(num(s.issued_bytes_per_scan)) ? num(s.issued_bytes_per_scan) : done;
      const secs = since ? (Date.now() - since.getTime()) / 1000 : 0;
      return secs > 30 && passDone > 0 ? passDone / secs : null;
    })(),
  };
}

function parseTime(t) {
  if (t === undefined || t === null || t === "" || t === 0 || t === "0") return null;
  const n = num(t);
  const d = typeof t === "number" || /^\d+$/.test(String(t)) ? new Date(n * 1000) : new Date(String(t));
  return Number.isNaN(d.getTime()) ? null : d;
}

// ---------- Datasets ----------

const DATASET_PROPS = ["encryption", "keystatus", "used", "usedbysnapshots", "available", "referenced", "mountpoint", "compression", "compressratio", "recordsize", "atime", "quota", "sharenfs", "casesensitivity", "acltype"];

export async function loadDatasets() {
  const [list, snapText] = await Promise.all([
    logged("zfs list -j --json-int", runJSON(["timeout", "60", "zfs", "list", "-j", "--json-int", "-t", "filesystem", "-o", DATASET_PROPS.join(",")])),
    logged("zfs list -t snapshot", run(["timeout", "60", "zfs", "list", "-H", "-t", "snapshot", "-o", "name"])).catch(() => ""),
  ]);

  const snapCounts = {};
  for (const line of String(snapText).split("\n")) {
    const ds = line.trim().split("@")[0];
    if (ds) snapCounts[ds] = (snapCounts[ds] || 0) + 1;
  }

  const datasets = [];
  for (const [name, d] of Object.entries(list.datasets || {})) {
    const props = d.properties || {};
    const p = (k) => (props[k] ? props[k].value : undefined);
    const parts = name.split("/");
    datasets.push({
      name,
      pool: d.pool || parts[0],
      depth: parts.length - 1,
      hidden: parts.some((seg, i) => i > 0 && seg.startsWith(".")),
      used: num(p("used")),
      usedBySnapshots: num(p("usedbysnapshots")),
      available: num(p("available")),
      referenced: num(p("referenced")),
      mountpoint: p("mountpoint"),
      compression: p("compression"),
      compressratio: p("compressratio"),
      recordsize: num(p("recordsize")),
      atime: p("atime"),
      quota: num(p("quota")),
      sharenfs: p("sharenfs"),
      casesensitivity: p("casesensitivity"),
      acltype: p("acltype"),
      encryption: p("encryption") || "off",
      locked: p("keystatus") === "unavailable",
      snapshots: snapCounts[name] || 0,
      // Properties set on this dataset itself (the rest are inherited from its parent or defaults).
      local: new Set(Object.entries(props).filter(([, v]) => v && v.source && String(v.source.type || "").toUpperCase() === "LOCAL").map(([k]) => k)),
    });
  }
  datasets.sort((a, b) => a.name.localeCompare(b.name));
  return datasets;
}

// Which pool holds the running system ("rpool/ROOT/pve-1" → "rpool"). Null if / isn't on ZFS.
export async function loadBootPool() {
  const src = (await logged("findmnt /", run(["findmnt", "-n", "-o", "SOURCE,FSTYPE", "/"]))).trim();
  const [source, fstype] = src.split(/\s+/);
  return fstype === "zfs" && source ? source.split("/")[0] : null;
}

// ---------- Drive changes ----------
// Adding a drive to a mirror starts a resilver (shown as "Copying").
// Removing a drive from a mirror is never run from here; the Drives page shows the command.

// The name zpool status shows (by-id name or file path) is what zpool commands accept.
function vdevRef(leaf) {
  return leaf.name;
}

function devPath(disk) {
  return disk.byId || disk.path;
}

export function attachDrive(poolName, leaf, disk) {
  return run(["zpool", "attach", poolName, vdevRef(leaf), devPath(disk)]);
}

// ---------- Dataset changes ----------

export function createDataset(name, props) {
  const args = ["zfs", "create"];
  for (const [k, v] of Object.entries(props)) if (v !== null && v !== undefined && v !== "") args.push("-o", `${k}=${v}`);
  return run([...args, name]);
}

export function setProp(dataset, key, value) {
  return run(["zfs", "set", `${key}=${value}`, dataset]);
}

export function inheritProp(dataset, key) {
  return run(["zfs", "inherit", key, dataset]);
}

// Reset a drive's error counters once the cause is dealt with (a cable reseated, say).
export function clearErrors(poolName, leaf) {
  return run(["zpool", "clear", poolName, vdevRef(leaf)]);
}
