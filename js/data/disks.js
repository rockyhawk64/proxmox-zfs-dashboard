// Physical drives: what Linux sees (lsblk) plus each drive's SMART health (smartctl).

import { run, runJSON, runLoose, logged, num } from "../util.js";

const SKIP = /^(loop|ram|zram|zd|sr|fd|md|dm-|nbd)/;

const COLUMNS = "NAME,PATH,TYPE,SIZE,MODEL,SERIAL,TRAN,ROTA,MOUNTPOINTS,FSTYPE,UUID,LABEL";

export async function loadDisks(prev = null) {
  // ID-LINK (the /dev/disk/by-id name) needs util-linux 2.39+; fall back without it.
  const tree = await logged("lsblk -J", runJSON(["lsblk", "-J", "-b", "-o", `${COLUMNS},ID-LINK`]))
    .catch(() => logged("lsblk -J", runJSON(["lsblk", "-J", "-b", "-o", COLUMNS])));
  const disks = [];
  const partToDisk = new Map();

  for (const dev of tree.blockdevices || []) {
    if (dev.type !== "disk" || SKIP.test(dev.name || "")) continue;
    const disk = {
      name: dev.name,
      path: dev.path || `/dev/${dev.name}`,
      byId: dev["id-link"] ? `/dev/disk/by-id/${dev["id-link"]}` : null,
      size: num(dev.size),
      model: (dev.model || "").trim(),
      serial: (dev.serial || "").trim(),
      tran: dev.tran || "",
      rotational: dev.rota === true || dev.rota === "1" || dev.rota === 1,
      mounted: [],
      fstypes: [],
      holders: [], // LVM volumes, RAID arrays, encrypted volumes built on this disk
      parts: [], // partitions (or the bare disk) that hold a filesystem
      partitions: 0,
      passedTo: null,
      smart: null,
    };
    partToDisk.set(disk.path, disk);
    const note = (node) => {
      const mounts = (node.mountpoints || []).filter(Boolean);
      if (node.fstype) {
        disk.fstypes.push(node.fstype);
        disk.parts.push({ path: node.path || `/dev/${node.name}`, fstype: node.fstype, uuid: node.uuid || null, label: node.label || null, size: num(node.size), mounted: mounts });
      }
      disk.mounted.push(...mounts);
    };
    note(dev);
    walk(dev.children || [], (child) => {
      partToDisk.set(child.path || `/dev/${child.name}`, disk);
      if (child.type === "part") disk.partitions++;
      else disk.holders.push(child.type);
      note(child);
    });
    disks.push(disk);
  }

  // "-n standby" leaves sleeping drives asleep; their last known details are kept.
  // "timeout" stops a stuck USB bridge from holding up the whole page.
  const before = new Map(((prev && prev.disks) || []).map((d) => [d.path, d.smart]));
  await Promise.all(disks.map(async (disk) => {
    try {
      const out = await logged(`smartctl ${disk.path}`, runLoose(["timeout", "20", "smartctl", "-n", "standby", "-j", "-a", disk.path]));
      const parsed = JSON.parse(out);
      const messages = ((parsed.smartctl && parsed.smartctl.messages) || []).map((m) => String(m.string || "")).join(" ");
      if (/STANDBY|SLEEP/i.test(messages)) {
        disk.smart = { ...(before.get(disk.path) || { available: false }), standby: true };
      } else {
        disk.smart = smartFacts(parsed);
      }
    } catch {
      disk.smart = before.get(disk.path) || null;
    }
  }));

  return { disks, partToDisk };
}

// What a drive outside every imported pool holds. Exactly one of three answers:
// "use"   something is using it right now (a VM, a mount, LVM/RAID/encryption on top),
// "data"  it has partitions or a filesystem but nothing is using it,
// "empty" nothing on it at all.
export function diskUse(disk) {
  if (disk.file) return { state: "empty" };
  if (disk.passedTo) return { state: "use", by: `VM ${disk.passedTo.id} ${disk.passedTo.name}` };
  const backup = disk.mounted.find((m) => m.startsWith(USB_MOUNT_ROOT));
  if (backup) return { state: "use", by: "Backup drive" };
  if (disk.mounted.length) return { state: "use", by: disk.mounted[0] === "[SWAP]" ? "Swap" : `Mounted at ${disk.mounted[0]}` };
  if (disk.holders.length) {
    const t = disk.holders[0];
    return { state: "use", by: t === "lvm" ? "LVM" : t === "crypt" ? "Encrypted volume" : /^raid/.test(t) ? "RAID" : t };
  }
  if (disk.fstypes.length || disk.partitions) {
    const kinds = [...new Set(disk.fstypes)].map((f) => (f === "zfs_member" ? "ZFS" : f === "LVM2_member" ? "LVM" : f === "linux_raid_member" ? "RAID" : f));
    return { state: "data", by: kinds.join(", ") || "Partitions" };
  }
  return { state: "empty" };
}

// A full (extended) SMART test runs inside the drive; smartctl only starts it.
export function startLongTest(disk) {
  return run(["smartctl", "-t", "long", disk.path]);
}

export const USB_MOUNT_ROOT = "/mnt/zfs-dashboard-usb/";

function walk(list, fn) {
  for (const item of list) { fn(item); walk(item.children || [], fn); }
}

// Resolve ZFS's device paths (/dev/disk/by-id/…-part1) to the physical disks above.
export async function resolveVdevPaths(paths) {
  const unique = [...new Set(paths.filter(Boolean))];
  if (!unique.length) return new Map();
  const out = await logged("realpath", run(["realpath", "-m", ...unique]));
  const lines = out.split("\n");
  return new Map(unique.map((p, i) => [p, (lines[i] || "").trim()]));
}

// When a drive has disappeared, its by-id name is all that's left: "nvme-ADATA_LEGEND_860_2Q1629174517-part3".
export function parseById(name) {
  const base = String(name || "").split("/").pop().replace(/-part\d+$/, "").replace(/^(ata|nvme|scsi|usb|sas)-/, "");
  if (/^wwn-|^[0-9a-f-]{20,}$/i.test(base)) return { model: "", serial: "" };
  const cut = base.lastIndexOf("_");
  if (cut <= 0) return { model: base.replace(/_/g, " "), serial: "" };
  return { model: base.slice(0, cut).replace(/_/g, " "), serial: base.slice(cut + 1) };
}

function smartFacts(s) {
  if (!s || typeof s !== "object") return null;
  const exit = num(s.smartctl && s.smartctl.exit_status);
  const openFailed = Number.isFinite(exit) && (exit & 2) !== 0;
  const table = (s.ata_smart_attributes && s.ata_smart_attributes.table) || [];
  const attr = (id) => { const a = table.find((x) => x.id === id); return a ? num(a.raw && a.raw.value) : NaN; };
  const nv = s.nvme_smart_health_information_log || {};
  const first = (...vals) => vals.map(num).find((v) => Number.isFinite(v));
  return {
    available: !openFailed && s.smart_status !== undefined,
    passed: s.smart_status ? s.smart_status.passed !== false : null,
    family: s.model_family || null,
    model: s.model_name || null,
    serial: s.serial_number || null,
    capacity: first(s.user_capacity && s.user_capacity.bytes, s.nvme_total_capacity),
    temp: first(s.temperature && s.temperature.current, nv.temperature),
    hours: first(s.power_on_time && s.power_on_time.hours, nv.power_on_hours),
    cycles: first(s.power_cycle_count, nv.power_cycles),
    reallocated: attr(5),
    pending: attr(197),
    uncorrectable: attr(198),
    mediaErrors: num(nv.media_errors),
    percentUsed: num(nv.percentage_used),
    unsafeShutdowns: num(nv.unsafe_shutdowns),
    criticalWarning: num(nv.critical_warning),
    nvme: Object.keys(nv).length > 0,
    tests: selfTests(s, first(s.power_on_time && s.power_on_time.hours, nv.power_on_hours)),
    // The drive's own estimate of how long a full test takes (ATA only).
    longMinutes: num(s.ata_smart_data && s.ata_smart_data.self_test && s.ata_smart_data.self_test.polling_minutes && s.ata_smart_data.self_test.polling_minutes.extended),
  };
}

// The drive's own self-test log. Times are in power-on hours, so "how long ago" is
// the drive's current power-on hours minus the hours when the test ran.
function selfTests(s, hoursNow) {
  const out = { short: null, long: null, running: null };
  const add = (kind, passed, atHours, status) => {
    if (!kind || out[kind]) return; // newest entry first
    const ago = Number.isFinite(hoursNow) && Number.isFinite(atHours) ? Math.max(0, hoursNow - atHours) : null;
    out[kind] = { passed, hoursAgo: ago, status };
  };
  const kindOf = (text) => (/short/i.test(text) ? "short" : /extended|long/i.test(text) ? "long" : null);
  const ata = s.ata_smart_self_test_log && s.ata_smart_self_test_log.standard && s.ata_smart_self_test_log.standard.table;
  for (const t of Array.isArray(ata) ? ata : []) {
    const st = t.status || {};
    if (st.value >= 240 && st.value <= 249) continue; // the in-progress entry
    add(kindOf(t.type && t.type.string), st.passed !== false, num(t.lifetime_hours), st.string || "");
  }
  const nv = s.nvme_self_test_log && s.nvme_self_test_log.table;
  for (const t of Array.isArray(nv) ? nv : []) {
    const r = t.self_test_result || {};
    add(kindOf(t.self_test_code && t.self_test_code.string), r.value === 0, num(t.power_on_hours), r.string || "");
  }
  const ataNow = s.ata_smart_data && s.ata_smart_data.self_test && s.ata_smart_data.self_test.status;
  if (ataNow && ataNow.value >= 241 && ataNow.value <= 249) out.running = { remaining: (ataNow.value - 240) * 10 };
  const nvNow = s.nvme_self_test_log && s.nvme_self_test_log.current_self_test_operation;
  if (nvNow && nvNow.value) out.running = { remaining: 100 - (num(s.nvme_self_test_log.current_self_test_completion_percent) || 0) };
  return out;
}
