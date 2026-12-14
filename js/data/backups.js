// Backups: copies to a USB drive (rsync into dated folders) and Proxmox's own container/VM backup jobs.

import { run, runLoose, writeFile, logged, num } from "../util.js";
import { USB_MOUNT_ROOT } from "./disks.js";

const LIB = "/usr/local/lib/zfs-dashboard";
const MARKER = ".zfs-dashboard-backup.json";
export const GOOD_FS = ["ext4", "xfs", "btrfs"];
const USB_UNIT = "zfs-dashboard-usb-backup";
const VERIFY_UNIT = "zfs-dashboard-usb-verify";
const VZDUMP_UNIT = "zfs-dashboard-vzdump";

// ---------- USB drive ----------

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
    return { disk, part, state, mountpoint: good && good.mounted[0] ? good.mounted[0] : null, backups: [], marker: null, size: NaN, free: NaN, status: "" };
  });

  const open = drives.filter((d) => d.mountpoint);
  if (open.length) {
    const script = `for m in "$@"; do
echo "@@drive $m"; cat "$m/${MARKER}" 2>/dev/null; echo
echo "@@df"; df -B1 --output=size,avail "$m" | tail -n 1
echo "@@status"; cat "$m/backups/.status" 2>/dev/null
for d in "$m"/backups/*/; do [ -f "$d/info.json" ] || continue; echo "@@backup $(basename "$d")"; cat "$d/info.json"; echo; if [ -f "$d/verify.json" ]; then echo "@@verify"; cat "$d/verify.json"; echo; fi; done
done
true`;
    const out = await logged("usb drives", runLoose(["sh", "-c", script, "sh", ...open.map((d) => d.mountpoint)])).catch(() => "");
    for (const chunk of out.split("@@drive ").slice(1)) {
      const mp = chunk.slice(0, chunk.indexOf("\n"));
      const d = open.find((x) => x.mountpoint === mp);
      if (!d) continue;
      const [head, ...rest] = chunk.slice(mp.length + 1).split("\n@@df\n");
      d.marker = parseJSON(head.trim());
      if (d.marker) d.state = "ready";
      const body = rest.join("");
      const [dfLine = "", afterDf = ""] = body.split("\n@@status\n");
      const [size, avail] = dfLine.trim().split(/\s+/).map(num);
      d.size = size; d.free = avail;
      const [status = "", ...backups] = afterDf.split("@@backup ");
      d.status = status.trim();
      d.backups = backups.map((b) => {
        const name = b.slice(0, b.indexOf("\n"));
        const [info, verify] = b.slice(name.length + 1).split("@@verify\n");
        return { name, info: parseJSON(info.trim()) || {}, verify: verify ? parseJSON(verify.trim()) : null };
      }).sort((a, b) => b.name.localeCompare(a.name));
    }
  }

  const active = await logged("usb jobs", runLoose(["systemctl", "is-active", `${USB_UNIT}.service`, `${VERIFY_UNIT}.service`])).catch(() => "");
  const [backupState = "", verifyState = ""] = String(active).split("\n").map((s) => s.trim());
  return { drives, running: backupState === "active" || backupState === "activating", verifying: verifyState === "active" || verifyState === "activating" };
}

function parseJSON(text) {
  try { return text ? JSON.parse(text) : null; } catch { return null; }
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

const BACKUP_SH = `#!/bin/sh
# Written by ZFS Dashboard: copies datasets to a USB drive as a dated folder.
# Files that haven't changed are hard links to the previous folder, so every folder
# is a complete copy but only changed files take new space.
set -eu
dest="$1"; shift
root="$dest/backups"
mkdir -p "$root"
status="$root/.status"
trap 'rc=$?; [ $rc -eq 0 ] || echo "Failed (exit $rc). Details: journalctl -u ${USB_UNIT}" > "$status"' EXIT
command -v rsync >/dev/null || { echo "rsync is not installed (apt install rsync)" > "$status"; exit 1; }
rm -rf "$root"/*.partial
stamp=$(date +%Y-%m-%d_%H%M%S)
prev=$(ls -1d "$root"/[0-9]*_[0-9]* 2>/dev/null | grep -v '\\.partial$' | tail -n 1 || true)
new="$root/$stamp.partial"
rm -rf "$new"; mkdir -p "$new"
total=$#; i=0; changed=0; list=""
for ds in "$@"; do
  i=$((i + 1))
  mp=$(zfs get -H -o value mountpoint "$ds")
  folder=$(printf '%s' "$ds" | tr '/' '_')
  snap="zfs-dashboard-usb"
  echo "Copying $ds ($i of $total)" > "$status"
  zfs destroy "$ds@$snap" 2>/dev/null || true
  zfs snapshot "$ds@$snap"
  link=""
  if [ -n "$prev" ] && [ -d "$prev/$folder" ]; then link="--link-dest=$prev/$folder"; fi
  rsync -aHAX --numeric-ids $link --out-format='%n' "$mp/.zfs/snapshot/$snap/" "$new/$folder/" > "$new/.out"
  grep -v '/$' "$new/.out" > "$new/.changed" || true
  zfs destroy "$ds@$snap"
  echo "Recording checksums for $ds ($i of $total)" > "$status"
  (cd "$new/$folder" && find . -type f -printf '%P\\n') > "$new/.all"
  if [ -n "$prev" ] && [ -f "$prev/$folder.sha256" ]; then
    awk 'FILENAME == ARGV[1] { c[$0] = 1; next } FILENAME == ARGV[2] { a[$0] = 1; next } { p = substr($0, 67); if ((p in a) && !(p in c)) print }' "$new/.changed" "$new/.all" "$prev/$folder.sha256" > "$new/$folder.sha256"
  else
    : > "$new/$folder.sha256"
    cp "$new/.all" "$new/.changed"
  fi
  (cd "$new/$folder" && tr '\\n' '\\0' < "$new/.changed" | xargs -0 -r sha256sum -- >> "$new/$folder.sha256")
  changed=$((changed + $(wc -l < "$new/.changed")))
  list="$list\\"$ds\\","
done
rm -f "$new/.changed" "$new/.all" "$new/.out"
printf '{"finished":"%s","datasets":[%s],"changed":%s}\\n' "$(date -Iseconds)" "\${list%,}" "$changed" > "$new/info.json"
mv "$new" "$root/$stamp"
echo "Finished $stamp" > "$status"
`;

const VERIFY_SH = `#!/bin/sh
# Written by ZFS Dashboard: re-reads every file in one backup folder and compares checksums.
set -u
dir="$1"
status="$(dirname "$dir")/.status"
failed=0
for m in "$dir"/*.sha256; do
  [ -f "$m" ] || continue
  folder="\${m%.sha256}"
  echo "Checking $(basename "$dir") $(basename "$folder")" > "$status"
  n=$(cd "$folder" && sha256sum -c --quiet "$m" 2>&1 | grep -c 'FAILED' || true)
  failed=$((failed + n))
done
printf '{"checked":"%s","failed":%s}\\n' "$(date -Iseconds)" "$failed" > "$dir/verify.json"
echo "Checked $(basename "$dir"): $failed problems" > "$status"
`;

async function installScripts() {
  await run(["mkdir", "-p", LIB]);
  await writeFile(`${LIB}/usb-backup.sh`, BACKUP_SH);
  await writeFile(`${LIB}/usb-verify.sh`, VERIFY_SH);
  await run(["chmod", "755", `${LIB}/usb-backup.sh`, `${LIB}/usb-verify.sh`]);
}

// Runs as a systemd unit, so it keeps going after the browser tab is closed.
export async function startUsbBackup(drive, datasets) {
  if (!datasets.length) throw new Error("Pick at least one dataset");
  await installScripts();
  await run(["systemd-run", `--unit=${USB_UNIT}`, "--collect", "--quiet", `${LIB}/usb-backup.sh`, drive.mountpoint, ...datasets]);
}

export async function startVerify(drive, backupName) {
  await installScripts();
  await run(["systemd-run", `--unit=${VERIFY_UNIT}`, "--collect", "--quiet", `${LIB}/usb-verify.sh`, `${drive.mountpoint}/backups/${backupName}`]);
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

export function scheduleLabel(schedule) {
  const known = JOB_SCHEDULES.find((s) => s.id === schedule);
  return known ? known.label : schedule || "No schedule";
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
