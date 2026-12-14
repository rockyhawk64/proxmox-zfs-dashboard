// Physical drives: what Linux sees (lsblk) plus each drive's SMART health (smartctl).

import { run, runJSON, runLoose, logged, num } from "../util.js";

const SKIP = /^(loop|ram|zram|zd|sr|fd|md|dm-|nbd)/;

export async function loadDisks() {
  const tree = await logged("lsblk -J", runJSON(["lsblk", "-J", "-b", "-o", "NAME,PATH,TYPE,SIZE,MODEL,SERIAL,TRAN,ROTA,MOUNTPOINTS,FSTYPE"]));
  const disks = [];
  const partToDisk = new Map();

  for (const dev of tree.blockdevices || []) {
    if (dev.type !== "disk" || SKIP.test(dev.name || "")) continue;
    const disk = {
      name: dev.name,
      path: dev.path || `/dev/${dev.name}`,
      size: num(dev.size),
      model: (dev.model || "").trim(),
      serial: (dev.serial || "").trim(),
      tran: dev.tran || "",
      rotational: dev.rota === true || dev.rota === "1" || dev.rota === 1,
      mounted: [],
      fstypes: [],
      partitions: 0,
      passedTo: null,
      smart: null,
    };
    partToDisk.set(disk.path, disk);
    walk(dev.children || [], (child) => {
      partToDisk.set(child.path || `/dev/${child.name}`, disk);
      disk.partitions++;
      if (child.fstype) disk.fstypes.push(child.fstype);
      for (const m of child.mountpoints || []) if (m) disk.mounted.push(m);
    });
    for (const m of dev.mountpoints || []) if (m) disk.mounted.push(m);
    if (dev.fstype) disk.fstypes.push(dev.fstype);
    disks.push(disk);
  }

  await Promise.all(disks.map(async (disk) => {
    try {
      const out = await logged(`smartctl ${disk.path}`, runLoose(["smartctl", "-j", "-a", disk.path]));
      disk.smart = smartFacts(JSON.parse(out));
    } catch {
      disk.smart = null;
    }
  }));

  return { disks, partToDisk };
}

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
    lastTest: lastSelfTest(s),
  };
}

function lastSelfTest(s) {
  const ata = s.ata_smart_self_test_log && s.ata_smart_self_test_log.standard && s.ata_smart_self_test_log.standard.table;
  if (Array.isArray(ata) && ata.length) {
    const t = ata[0];
    return { type: t.type && t.type.string, passed: t.status ? t.status.passed !== false : null, hours: num(t.lifetime_hours) };
  }
  const nvme = s.nvme_self_test_log && s.nvme_self_test_log.table;
  if (Array.isArray(nvme) && nvme.length) {
    const t = nvme[0];
    return { type: t.self_test_code && t.self_test_code.string, passed: t.self_test_result ? t.self_test_result.value === 0 : null, hours: num(t.power_on_hours) };
  }
  return null;
}
