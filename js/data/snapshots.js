// Snapshots: listing, taking one now, and automatic schedules through sanoid's own config file.
// The plugin only edits sanoid.conf sections for datasets you change; everything else is kept as-is.

import { run, runLoose, readFile, logged, num } from "../util.js";

export const SANOID_CONF = "/etc/sanoid/sanoid.conf";
export const PERIODS = ["hourly", "daily", "weekly", "monthly"];

export async function loadSanoid() {
  const script = "dpkg-query -W -f='${Status}\\n' sanoid 2>/dev/null || echo missing; systemctl is-active sanoid.timer 2>/dev/null; echo";
  const [status, conf] = await Promise.all([
    logged("sanoid status", runLoose(["sh", "-c", script])).catch(() => ""),
    logged("sanoid.conf", readFile(SANOID_CONF)).catch(() => null),
  ]);
  const [pkg = "", timer = ""] = String(status).split("\n");
  const ini = parseIni(conf || "");
  const schedules = {};
  for (const section of ini.sections) {
    if (section.name.startsWith("template_")) continue;
    const v = section.values;
    schedules[section.name] = {
      hourly: num(v.hourly) || 0,
      daily: num(v.daily) || 0,
      weekly: num(v.weekly) || 0,
      monthly: num(v.monthly) || 0,
      autosnap: !/^(no|0|false)$/i.test(v.autosnap || "yes"),
      usesTemplate: Boolean(v.use_template),
      recursive: /^(yes|1|true|zfs)$/i.test(v.recursive || "no"),
    };
  }
  return {
    installed: /install ok installed/.test(pkg),
    timerActive: timer.trim() === "active",
    exists: conf !== null,
    text: conf || "",
    schedules,
  };
}

// What applies to a dataset: its own section, or a parent's with recursive = yes.
export function scheduleFor(sanoid, dataset) {
  if (!sanoid) return null;
  if (sanoid.schedules[dataset]) return { ...sanoid.schedules[dataset], from: dataset };
  const parts = dataset.split("/");
  for (let i = parts.length - 1; i > 0; i--) {
    const parent = parts.slice(0, i).join("/");
    const s = sanoid.schedules[parent];
    if (s && s.recursive) return { ...s, from: parent };
  }
  return null;
}

export function describe(s) {
  if (!s || !s.autosnap) return { label: "Off", keeps: "—" };
  const on = PERIODS.filter((p) => s[p] > 0);
  if (!on.length) return { label: "Off", keeps: "—" };
  return { label: on[0].charAt(0).toUpperCase() + on[0].slice(1), keeps: on.map((p) => `${s[p]} ${p}`).join(" · ") };
}

export function coverage(period, count) {
  if (!count) return "off";
  const unit = { hourly: "hour", daily: "day", weekly: "week", monthly: "month" }[period];
  return count === 1 ? `covers the past ${unit}` : `covers the past ${count} ${unit}s`;
}

// Save one dataset's schedule. All zeros removes the dataset's section (schedule off).
export async function saveSchedule(sanoid, dataset, values) {
  const ini = parseIni(sanoid.text || "");
  const lines = [
    `\tfrequently = 0`,
    ...PERIODS.map((p) => `\t${p} = ${Math.max(0, Math.round(values[p] || 0))}`),
    `\tyearly = 0`,
    `\tautosnap = yes`,
    `\tautoprune = yes`,
  ];
  const off = PERIODS.every((p) => !values[p]);
  const existing = ini.sections.find((s) => s.name === dataset);
  if (off) ini.sections = ini.sections.filter((s) => s !== existing);
  else if (existing) existing.lines = lines;
  else ini.sections.push({ name: dataset, lines });

  if (!ini.preamble.some((l) => l.includes("ZFS Dashboard"))) {
    ini.preamble.unshift("# Snapshot schedules. Sections for datasets are edited by ZFS Dashboard; anything else is left alone.");
  }
  await run(["mkdir", "-p", "/etc/sanoid"]);
  await cockpitWrite(SANOID_CONF, serialiseIni(ini));
}

function cockpitWrite(path, text) {
  /* global cockpit */
  return cockpit.file(path, { superuser: "try" }).replace(text);
}

export async function listSnapshots(dataset) {
  const out = await logged(`snapshots ${dataset}`,
    run(["zfs", "list", "-H", "-p", "-t", "snapshot", "-o", "name,used,creation", "-s", "creation", "-d", "1", dataset]));
  return String(out).split("\n").filter(Boolean).map((line) => {
    const [full, used, creation] = line.split("\t");
    const name = full.split("@")[1] || full;
    const auto = name.match(/^autosnap_.*_(frequently|hourly|daily|weekly|monthly|yearly)$/);
    return {
      full,
      name,
      used: num(used),
      created: new Date(num(creation) * 1000),
      type: auto ? auto[1].charAt(0).toUpperCase() + auto[1].slice(1) : "Manual",
    };
  }).reverse();
}

export async function takeSnapshot(dataset) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const name = `manual-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  await run(["zfs", "snapshot", `${dataset}@${name}`]);
  return name;
}

export async function enableSanoidTimer() {
  await run(["systemctl", "enable", "--now", "sanoid.timer"]);
}

// ---- Tiny INI parser that keeps comments, order and unknown keys ----

export function parseIni(text) {
  const preamble = [];
  const sections = [];
  let current = null;
  for (const raw of String(text).split("\n")) {
    const header = raw.trim().match(/^\[(.+)\]$/);
    if (header) {
      current = { name: header[1].trim(), lines: [] };
      sections.push(current);
      continue;
    }
    (current ? current.lines : preamble).push(raw);
  }
  for (const s of sections) {
    while (s.lines.length && !s.lines[s.lines.length - 1].trim()) s.lines.pop();
    s.values = {};
    for (const l of s.lines) {
      const m = l.replace(/[#;].*$/, "").match(/^\s*([^=]+?)\s*=\s*(.*?)\s*$/);
      if (m) s.values[m[1].toLowerCase()] = m[2];
    }
  }
  while (preamble.length && !preamble[preamble.length - 1].trim()) preamble.pop();
  return { preamble, sections };
}

export function serialiseIni(ini) {
  const out = [...ini.preamble];
  for (const s of ini.sections) {
    if (out.length) out.push("");
    out.push(`[${s.name}]`, ...s.lines);
  }
  return `${out.join("\n")}\n`;
}
