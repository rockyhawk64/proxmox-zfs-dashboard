// Settings that change the host: ZFS cache limit, health-check schedules, pool options.
// Schedules are plain systemd timers named zfs-dashboard-*, so they also show in Cockpit's Services page.

/* global cockpit */
import { run, runLoose, readFile, logged } from "../util.js";

const TASK_SCRIPT = "/usr/local/lib/zfs-dashboard/task.sh";
const UNIT_DIR = "/etc/systemd/system";

// Preset schedules: value → systemd OnCalendar (null = off).
export const SCHEDULES = {
  scrub: {
    label: "Scrub all pools",
    sub: "Reads every block and repairs errors from the mirror · includes the boot pool",
    options: [
      { id: "builtin", label: "Monthly · 2nd Sunday (built in)", calendar: null },
      { id: "weekly", label: "Weekly · Sunday 3:00 am", calendar: "Sun *-*-* 03:00" },
    ],
  },
  "smart-short": {
    label: "Quick SMART test",
    sub: "About 2 minutes per drive",
    options: [
      { id: "off", label: "Off", calendar: null },
      { id: "daily", label: "Daily · 2:00 am", calendar: "*-*-* 02:00" },
      { id: "weekly", label: "Weekly · Saturday 2:00 am", calendar: "Sat *-*-* 02:00" },
    ],
  },
  "smart-long": {
    label: "Full SMART test",
    sub: "Several hours per hard drive · runs in the background",
    options: [
      { id: "off", label: "Off", calendar: null },
      { id: "monthly", label: "Monthly · 3rd Saturday 1:00 am", calendar: "Sat *-*-15..21 01:00" },
    ],
  },
};

export async function loadHostSettings() {
  const kinds = Object.keys(SCHEDULES);
  const script = kinds.map((k) => `systemctl is-enabled zfs-dashboard-${k}.timer 2>/dev/null || echo disabled`).join("; ")
    + "; if grep -qs 'scrub' /etc/cron.d/zfsutils-linux; then echo builtin-cron; elif systemctl list-timers --all 2>/dev/null | grep -q 'zfs-scrub'; then echo builtin-timer; else echo builtin-none; fi";
  const [enabledText, arcParam, modprobe, ...timerFiles] = await Promise.all([
    logged("dashboard timers", runLoose(["sh", "-c", script])).catch(() => ""),
    logged("zfs_arc_max", readFile("/sys/module/zfs/parameters/zfs_arc_max")).catch(() => null),
    logged("modprobe zfs.conf", readFile("/etc/modprobe.d/zfs.conf")).catch(() => null),
    ...kinds.map((k) => readFile(`${UNIT_DIR}/zfs-dashboard-${k}.timer`).catch(() => null)),
  ]);
  const enabled = String(enabledText).split("\n").map((s) => s.trim());
  const schedules = {};
  kinds.forEach((k, i) => {
    const on = enabled[i] === "enabled";
    const cal = (String(timerFiles[i] || "").match(/^OnCalendar=(.+)$/m) || [])[1];
    const match = SCHEDULES[k].options.find((o) => on && o.calendar && o.calendar === (cal || "").trim());
    schedules[k] = match ? match.id : SCHEDULES[k].options[0].id;
  });
  const persisted = (String(modprobe || "").match(/zfs_arc_max=(\d+)/) || [])[1];
  const builtinScrub = enabled[kinds.length] !== "builtin-none";
  return { schedules, builtinScrub, arcParam: Number(String(arcParam || "0").trim()) || 0, arcPersisted: persisted ? Number(persisted) : null };
}

function write(path, text) {
  return cockpit.file(path, { superuser: "try" }).replace(text);
}

const TASK = `#!/bin/sh
# Written by ZFS Dashboard. Runs scheduled health checks.
case "$1" in
  scrub)
    for p in $(zpool list -H -o name); do zpool scrub "$p" 2>/dev/null || true; done ;;
  smart-short|smart-long)
    kind=\${1#smart-}
    for d in $(lsblk -dn -o PATH,TYPE | awk '$2=="disk"{print $1}'); do
      case "$d" in /dev/zd*|/dev/loop*|/dev/zram*|/dev/sr*) continue ;; esac
      smartctl -t "$kind" "$d" >/dev/null 2>&1 || true
    done ;;
esac
`;

export async function setSchedule(kind, optionId) {
  const opt = SCHEDULES[kind].options.find((o) => o.id === optionId);
  const unit = `zfs-dashboard-${kind}`;
  if (!opt || !opt.calendar) {
    await runLoose(["systemctl", "disable", "--now", `${unit}.timer`]);
    return;
  }
  await run(["mkdir", "-p", "/usr/local/lib/zfs-dashboard"]);
  await write(TASK_SCRIPT, TASK);
  await run(["chmod", "755", TASK_SCRIPT]);
  await write(`${UNIT_DIR}/${unit}.service`, `[Unit]\nDescription=ZFS Dashboard: ${SCHEDULES[kind].label}\n\n[Service]\nType=oneshot\nExecStart=${TASK_SCRIPT} ${kind}\n`);
  await write(`${UNIT_DIR}/${unit}.timer`, `[Unit]\nDescription=ZFS Dashboard: ${SCHEDULES[kind].label}\n\n[Timer]\nOnCalendar=${opt.calendar}\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n`);
  await run(["systemctl", "daemon-reload"]);
  await run(["systemctl", "enable", "--now", `${unit}.timer`]);
}

export async function runNow(kind) {
  if (kind === "scrub") {
    const pools = (await run(["zpool", "list", "-H", "-o", "name"])).split("\n").filter(Boolean);
    for (const p of pools) await runLoose(["zpool", "scrub", p]);
    return `Scrub started on ${pools.join(", ")}`;
  }
  const disks = (await run(["lsblk", "-dn", "-o", "PATH,TYPE"])).split("\n")
    .map((l) => l.trim().split(/\s+/)).filter(([p, t]) => t === "disk" && !/^\/dev\/(zd|loop|zram|sr)/.test(p)).map(([p]) => p);
  for (const d of disks) await runLoose(["smartctl", "-t", "short", d]);
  return `Quick test started on ${disks.length} drives`;
}

// Cache limit: applies now, and saves to /etc/modprobe.d/zfs.conf + initramfs so it survives reboots.
export async function setArcMax(bytes) {
  const n = Math.round(bytes);
  const script = `set -e
echo ${n} > /sys/module/zfs/parameters/zfs_arc_max
f=/etc/modprobe.d/zfs.conf
touch "$f"
if grep -q 'zfs_arc_max=' "$f"; then sed -i -E 's/zfs_arc_max=[0-9]+/zfs_arc_max=${n}/' "$f"; else echo 'options zfs zfs_arc_max=${n}' >> "$f"; fi
update-initramfs -u -k all >/dev/null 2>&1 || update-initramfs -u -k all`;
  await logged("set zfs_arc_max", run(["sh", "-c", script]));
}

export async function setAutoexpand(pool, on) {
  await run(["zpool", "set", `autoexpand=${on ? "on" : "off"}`, pool]);
}

export async function setDefaultCompression(pool, value) {
  await run(["zfs", "set", `compression=${value}`, pool]);
}
