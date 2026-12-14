// Backups: copies to a USB drive (rsync into dated folders) and Proxmox's own container/VM backup jobs.

import { run, runLoose, writeFile, logged, num } from "../util.js";
import { USB_MOUNT_ROOT } from "./disks.js";

const LIB = "/usr/local/lib/zfs-dashboard";
const MARKER = ".zfs-dashboard-backup.json";
export const GOOD_FS = ["ext4", "xfs", "btrfs"];
const USB_UNIT = "zfs-dashboard-usb-backup";
const VERIFY_UNIT = "zfs-dashboard-usb-verify";
const RESTORE_UNIT = "zfs-dashboard-usb-restore";
const VZDUMP_UNIT = "zfs-dashboard-vzdump";

// ---------- USB ----------

// Every USB drive is in exactly one state:
// blank        no filesystem at all
// unsupported  a filesystem that can't hold hard links and Linux permissions (exFAT, NTFS, FAT…)
// closed       a usable filesystem that isn't mounted
// open         mounted, not set up for backups yet
// ready        mounted and holds the backup marker
export async function loadUsb(disks) {
  const usb = disks.filter((d) => d.tran === "usb");
  const drives = usb.map((disk) => {
    const good = disk.parts.find((p) => GOOD_FS.includes(p.fstype));
    const part = good || disk.parts[0] || null;
    let state;
    if (!disk.parts.length) state = "blank";
    else if (!good) state = "unsupported";
    else if (!good.mounted.length) state = "closed";
    else state = "open";
    return { disk, part, state, mountpoint: good && good.mounted[0] ? good.mounted[0] : null, backups: [], partials: [], marker: null, size: NaN, free: NaN, activity: null, progress: null };
  });

  const open = drives.filter((d) => d.mountpoint);
  if (open.length) {
    // One pass per drive: marker, free space, current activity, and each backup's summary.
    const script = `for m in "$@"; do
echo "@@drive $m"; cat "$m/${MARKER}" 2>/dev/null; echo
echo "@@df"; df -B1 --output=size,avail "$m" | tail -n 1
echo "@@status"; cat "$m/backups/.status" 2>/dev/null
echo "@@progress"; tail -c 400 "$m/backups/.progress" 2>/dev/null | tr '\\r' '\\n' | grep '%' | tail -n 1
for d in "$m"/backups/*.partial/; do [ -d "$d" ] && echo "@@partial $(basename "$d" .partial)"; done
for d in "$m"/backups/*/; do [ -f "$d/info.json" ] || continue; echo "@@backup $(basename "$d")"; cat "$d/info.json"; echo; if [ -f "$d/verify.json" ]; then echo "@@verify"; cat "$d/verify.json"; echo; fi; done
done
true`;
    const out = await logged("usb drives", runLoose(["sh", "-c", script, "sh", ...open.map((d) => d.mountpoint)])).catch(() => "");
    for (const chunk of out.split("@@drive ").slice(1)) {
      const mp = chunk.slice(0, chunk.indexOf("\n"));
      const d = open.find((x) => x.mountpoint === mp);
      if (!d) continue;
      const part = (name) => { const m = chunk.match(new RegExp(`@@${name}\\n([\\s\\S]*?)(?=\\n@@|$)`)); return m ? m[1].trim() : ""; };
      d.marker = parseJSON(chunk.slice(mp.length + 1).split("\n@@df")[0].trim());
      if (d.marker) d.state = "ready";
      const [size, avail] = part("df").split(/\s+/).map(num);
      d.size = size; d.free = avail;
      d.activity = parseJSON(part("status"));
      d.progress = parseProgress(part("progress"));
      d.partials = [...chunk.matchAll(/@@partial (\S+)/g)].map((m) => ({ name: m[1], date: folderDate(m[1]) }));
      d.backups = chunk.split("@@backup ").slice(1).map((b) => {
        const name = b.slice(0, b.indexOf("\n"));
        const [info, verify] = b.slice(name.length + 1).split("@@verify\n");
        return { name, date: folderDate(name), info: parseJSON(info.split("\n@@")[0].trim()) || {}, verify: verify ? parseJSON(verify.split("\n@@")[0].trim()) : null };
      }).sort((x, y) => y.name.localeCompare(x.name));
    }
  }

  const active = await logged("usb jobs", runLoose(["systemctl", "is-active", `${USB_UNIT}.service`, `${VERIFY_UNIT}.service`, `${RESTORE_UNIT}.service`])).catch(() => "");
  const [b = "", v = "", r = ""] = String(active).split("\n").map((x) => x.trim());
  const on = (x) => x === "active" || x === "activating";
  const running = on(b) ? "backup" : on(v) ? "check" : on(r) ? "restore" : null;
  // A status file still saying "running" with no job running means the job was stopped (e.g. a reboot).
  for (const d of drives) if (d.activity && d.activity.state === "running" && !running) d.activity = { ...d.activity, state: "failed", text: "Stopped before it finished" };
  return { drives, running };
}

function parseJSON(text) {
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

// rsync's progress line: "  1,234,567  45%  10.5MB/s    0:01:23 (xfr#12, to-chk=100/500)"
function parseProgress(line) {
  const m = String(line || "").match(/([\d,]+)\s+(\d+)%\s+(\S+\/s)\s+(\d+:\d+:\d+)/);
  return m ? { bytes: Number(m[1].replace(/,/g, "")), percent: Number(m[2]), speed: m[3], eta: m[4] } : null;
}

// Backup folders are named 2026-12-14_173700.
export function folderDate(name) {
  const m = String(name).match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})?$/);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)) : null;
}

export async function openDrive(drive) {
  const dir = `${USB_MOUNT_ROOT}${drive.part.uuid || drive.disk.name}`;
  await run(["mkdir", "-p", dir]);
  await run(["mount", drive.part.path, dir]);
}

export async function setUpDrive(drive) {
  const marker = { createdBy: "ZFS Dashboard", created: new Date().toISOString(), uuid: drive.part.uuid || null };
  await run(["mkdir", "-p", `${drive.mountpoint}/backups`]);
  await writeFile(`${drive.mountpoint}/${MARKER}`, `${JSON.stringify(marker, null, 2)}\n`);
}

export async function ejectDrive(drive) {
  await run(["sync"]);
  await run(["umount", drive.mountpoint]);
  if (drive.mountpoint.startsWith(USB_MOUNT_ROOT)) await runLoose(["rmdir", drive.mountpoint]);
}

// The scripts ship with the dashboard (scripts/) and are copied into place before each run,
// so updating the dashboard updates them too.
const SCRIPTS = ["usb-backup.sh", "usb-verify.sh", "usb-restore.sh"];
async function installScripts() {
  await run(["mkdir", "-p", LIB]);
  for (const name of SCRIPTS) {
    const res = await fetch(`scripts/${name}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`Couldn't read the dashboard's ${name}`);
    await writeFile(`${LIB}/${name}`, await res.text());
  }
  await run(["chmod", "755", ...SCRIPTS.map((n) => `${LIB}/${n}`)]);
}

// Each runs as a systemd unit, so it keeps going after the browser tab is closed.
export async function startUsbBackup(drive, datasets) {
  if (!datasets.length) throw new Error("Pick at least one dataset");
  await installScripts();
  await run(["systemd-run", `--unit=${USB_UNIT}`, "--collect", "--quiet", `${LIB}/usb-backup.sh`, drive.mountpoint, ...datasets]);
}

export async function startVerify(drive, backupName) {
  await installScripts();
  await run(["systemd-run", `--unit=${VERIFY_UNIT}`, "--collect", "--quiet", `${LIB}/usb-verify.sh`, `${drive.mountpoint}/backups/${backupName}`]);
}

// Restore a folder or file (rel, "." for everything) from one dataset's folder in a backup
// into a new folder inside a dataset. Nothing existing is changed.
export async function startRestore(drive, backupName, folder, rel, destMountpoint, newFolder) {
  await installScripts();
  await run(["systemd-run", `--unit=${RESTORE_UNIT}`, "--collect", "--quiet", `${LIB}/usb-restore.sh`,
    `${drive.mountpoint}/backups/${backupName}/${folder}`, rel || ".", destMountpoint, newFolder]);
}

// One level of a backup folder, for the restore browser. Folders first, then files, by name.
export async function listBackupDir(drive, backupName, folder, rel) {
  const dir = [`${drive.mountpoint}/backups/${backupName}`, folder, rel].filter((x) => x && x !== ".").join("/");
  const out = await run(["sh", "-c", 'find "$1" -mindepth 1 -maxdepth 1 -printf "%y\\t%s\\t%f\\n" 2>/dev/null | head -n 2001; true', "sh", dir]);
  const items = out.split("\n").filter(Boolean).map((l) => {
    const [type, size, ...name] = l.split("\t");
    return { name: name.join("\t"), dir: type === "d", size: Number(size) };
  });
  items.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  return { items: items.slice(0, 2000), more: items.length > 2000 };
}

// ---------- Proxmox backup jobs (vzdump) ----------

export const JOB_SCHEDULES = [
  { id: "02:00", label: "Every day, 2:00 am" },
  { id: "sun 02:00", label: "Every Sunday, 2:00 am" },
];
export const KEEP_OPTIONS = [1, 2, 3, 5, 7];

export async function loadPveBackups(pve) {
  if (!pve) return null;
  const [jobs, notCovered, active] = await Promise.all([
    logged("backup jobs", run(["pvesh", "get", "/cluster/backup", "--output-format", "json"])).then(JSON.parse).catch(() => []),
    logged("not backed up", run(["pvesh", "get", "/cluster/backup-info/not-backed-up", "--output-format", "json"])).then(JSON.parse).catch(() => []),
    logged("vzdump job", runLoose(["systemctl", "is-active", `${VZDUMP_UNIT}.service`])).catch(() => ""),
  ]);
  const backupStorage = pve.storage.filter((s) => s.content.includes("backup"));
  const contents = {};
  await Promise.all(backupStorage.map(async (s) => {
    contents[s.id] = await logged(`backups on ${s.id}`, run(["pvesh", "get", `/nodes/${pve.node}/storage/${s.id}/content`, "--content", "backup", "--output-format", "json"]))
      .then(JSON.parse).catch(() => null);
  }));
  return {
    jobs: (Array.isArray(jobs) ? jobs : []).map((j) => ({
      id: j.id,
      schedule: j.schedule || (j.starttime ? `${j.dow || ""} ${j.starttime}`.trim() : ""),
      storage: j.storage || null,
      all: String(j.all) === "1",
      vmids: j.vmid ? String(j.vmid).split(",").map(Number) : [],
      exclude: j.exclude ? String(j.exclude).split(",").map(Number) : [],
      enabled: j.enabled === undefined || String(j.enabled) === "1",
      keep: keepOf(j["prune-backups"]),
      prune: j["prune-backups"] || null,
      mode: j.mode || "snapshot",
      compress: j.compress || "zstd",
      comment: j.comment || "",
    })),
    notCovered: (Array.isArray(notCovered) ? notCovered : []).map((g) => ({ id: Number(g.vmid), name: g.name, type: g.type })),
    storage: backupStorage,
    contents,
    running: String(active).trim() === "active" || String(active).trim() === "activating",
  };
}

function keepOf(prune) {
  if (!prune) return null;
  if (typeof prune === "object") return num(prune["keep-last"]) || null;
  const m = String(prune).match(/keep-last=(\d+)/);
  return m ? Number(m[1]) : null;
}

// Proxmox schedules are systemd calendar events. The common shapes are put in words
// ("mon..fri 22:30" is "Weekdays, 10:30 pm"); anything else is shown as written.
const DAY_NAMES = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
const DAY_ORDER = Object.keys(DAY_NAMES);
export function scheduleLabel(schedule) {
  const known = JOB_SCHEDULES.find((s) => s.id === schedule);
  if (known) return known.label;
  const raw = String(schedule || "").trim();
  if (!raw) return "No schedule";
  const s = raw.toLowerCase();
  if (s === "hourly") return "Every hour";
  if (s === "daily") return "Every day, 12:00 am";
  if (s === "weekly") return "Every Monday, 12:00 am";
  const every = s.match(/^\*\/(\d+):(\d{2})$/);
  if (every) return `Every ${every[1]} hours`;
  const m = s.match(/^(?:([a-z.,]+)\s+)?(\d{1,2}):(\d{2})$/);
  if (!m) return raw;
  const time = clock(Number(m[2]), Number(m[3]));
  const days = dayText(m[1]);
  return days ? `${days}, ${time}` : raw;
}

function clock(hh, mm) {
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${String(mm).padStart(2, "0")} ${hh < 12 ? "am" : "pm"}`;
}

function dayText(spec) {
  if (!spec) return "Every day";
  const set = new Set();
  for (const part of spec.split(",")) {
    const r = part.match(/^([a-z]{3})(?:\.\.([a-z]{3}))?$/);
    if (!r || !DAY_NAMES[r[1]] || (r[2] && !DAY_NAMES[r[2]])) return null;
    const a = DAY_ORDER.indexOf(r[1]);
    const b = r[2] ? DAY_ORDER.indexOf(r[2]) : a;
    for (let i = a; ; i = (i + 1) % 7) { set.add(DAY_ORDER[i]); if (i === b) break; }
  }
  const list = DAY_ORDER.filter((d) => set.has(d));
  if (list.length === 7) return "Every day";
  if (list.join() === "mon,tue,wed,thu,fri") return "Weekdays";
  if (list.join() === "sat,sun") return "Weekends";
  if (list.length === 1) return `Every ${DAY_NAMES[list[0]]}`;
  const names = list.map((d) => DAY_NAMES[d]);
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// How many backups a job keeps, from its prune-backups setting.
export function keepLabel(job) {
  if (job.keep) return `Last ${job.keep}`;
  const p = job.prune;
  const parts = typeof p === "object" && p ? Object.entries(p) : String(p || "").split(",").map((x) => x.split("="));
  const words = { "keep-hourly": "hourly", "keep-daily": "daily", "keep-weekly": "weekly", "keep-monthly": "monthly", "keep-yearly": "yearly" };
  const out = parts.filter(([k, v]) => words[k] && Number(v) > 0).map(([k, v]) => `${v} ${words[k]}`);
  if (parts.some(([k]) => k === "keep-all")) return "All";
  return out.length ? out.join(", ") : "Storage default";
}

// Where: an existing backup storage, or a dataset (made if needed) that gets added as Proxmox storage.
// Who: every guest, or a list of IDs.
export async function addJob(pve, { storage, dataset, create, all, vmids, schedule, keep }) {
  let id = storage;
  if (!id) {
    if (create) await run(["zfs", "create", dataset]);
    const mp = (await run(["zfs", "get", "-H", "-o", "value", "mountpoint", dataset])).trim();
    id = "zfs-backups";
    let n = 2;
    while (pve.storage.some((s) => s.id === id)) id = `zfs-backups-${n++}`;
    await run(["pvesm", "add", "dir", id, "--path", mp, "--content", "backup", "--is_mountpoint", "yes"]);
  }
  const who = all ? ["--all", "1"] : ["--vmid", vmids.join(",")];
  await run(["pvesh", "create", "/cluster/backup", "--schedule", schedule, "--storage", id, ...who,
    "--mode", "snapshot", "--compress", "zstd", "--prune-backups", `keep-last=${keep}`, "--enabled", "1", "--comment", "ZFS Dashboard"]);
  return id;
}

// Removes the job only. Backup files already made stay on the storage.
export function deleteJob(job) {
  return run(["pvesh", "delete", `/cluster/backup/${job.id}`]);
}

export async function updateJob(job, { schedule, keep }) {
  const args = ["pvesh", "set", `/cluster/backup/${job.id}`];
  if (schedule) args.push("--schedule", schedule);
  if (keep) args.push("--prune-backups", `keep-last=${keep}`);
  await run(args);
}

export async function runJobNow(job) {
  const args = ["systemd-run", `--unit=${VZDUMP_UNIT}`, "--collect", "--quiet", "vzdump"];
  if (job.all) args.push("--all", "1");
  else args.push(...job.vmids.map(String));
  if (job.all && job.exclude.length) args.push("--exclude", job.exclude.join(","));
  args.push("--storage", job.storage, "--mode", job.mode, "--compress", job.compress);
  if (job.keep) args.push("--prune-backups", `keep-last=${job.keep}`);
  await run(args);
}

// Guests a job covers, and passed-through drives it would read in full.
export function jobGuests(job, pve) {
  const guests = [...pve.containers.map((c) => ({ ...c, type: "lxc" })), ...pve.vms.map((v) => ({ ...v, type: "qemu" }))];
  return guests.filter((g) => (job.all ? !job.exclude.includes(g.id) : job.vmids.includes(g.id)));
}

// Backup jobs whose storage isn't in Proxmox any more.
export function brokenJobs(model) {
  const pb = model.pveBackups;
  const pve = model.pve;
  if (!pb || !pve || !pve.storage.length) return [];
  return pb.jobs.filter((j) => j.storage && !pve.storage.some((s) => s.id === j.storage));
}
