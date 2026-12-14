// Small helpers shared by every page: building DOM, running commands, formatting.

/* global cockpit */

// Build an element. attrs: class, text, title, aria-*, data-*, on* handlers, style (object).
// Inline style attributes are blocked by Cockpit, so styles are set through the DOM instead.
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "text") el.textContent = value;
    else if (key === "style") Object.assign(el.style, value);
    else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, String(value));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

// Run a command on the host. Root sessions run it directly; sudo sessions use admin access.
export function run(argv) {
  return cockpit.spawn(argv, { superuser: "try", err: "message" });
}

// Run a command whose exit code isn't meaningful (smartctl, systemctl is-active, …)
// and always get its output back instead of an error.
export function runLoose(argv) {
  return run(["sh", "-c", '"$@"; exit 0', "sh", ...argv]);
}

// Run a command and feed it text on stdin (passwords, file contents).
export function runInput(argv, input) {
  const proc = cockpit.spawn(argv, { superuser: "try", err: "message" });
  proc.input(input);
  return proc;
}

export function writeFile(path, text) {
  return cockpit.file(path, { superuser: "try" }).replace(text);
}

export async function runJSON(argv) {
  const out = await run(argv);
  return JSON.parse(out);
}

export function readFile(path) {
  return cockpit.file(path, { superuser: "try" }).read();
}

// Keep a copy of raw command output for the Diagnostics card in Settings.
export const rawLog = new Map();
export async function logged(name, promise) {
  try {
    const value = await promise;
    rawLog.set(name, { ok: true, value });
    return value;
  } catch (err) {
    rawLog.set(name, { ok: false, value: String(err && err.message ? err.message : err) });
    throw err;
  }
}

// ---------- Formatting ----------

export function num(v) {
  if (typeof v === "number") return v;
  if (v === undefined || v === null || v === "" || v === "-") return NaN;
  const n = Number(String(v).replace(/[^0-9.eE+-]/g, ""));
  return Number.isFinite(n) ? n : NaN;
}

// Binary units for pool/dataset sizes (what ZFS itself shows).
export function bytesIEC(n) {
  n = num(n);
  if (!Number.isFinite(n)) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  const digits = n >= 100 || i === 0 ? 0 : n >= 10 ? 1 : 2;
  return `${n.toFixed(digits).replace(/\.0+$/, "")} ${units[i]}`;
}

// Decimal units for drive capacities (what's printed on the label).
export function bytesSI(n) {
  n = num(n);
  if (!Number.isFinite(n)) return "—";
  if (n >= 1e12) return `${Math.round(n / 1e11) / 10} TB`.replace(".0 ", " ");
  if (n >= 1e9) return `${Math.round(n / 1e9)} GB`;
  return `${Math.round(n / 1e6)} MB`;
}

export function pct(part, whole) {
  part = num(part); whole = num(whole);
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return 0;
  return Math.max(0, Math.min(100, (part / whole) * 100));
}

export function years(hours) {
  hours = num(hours);
  if (!Number.isFinite(hours)) return null;
  const y = hours / 8766;
  return y >= 1 ? `${y.toFixed(1)} yrs` : `${Math.round(hours / 730)} months`;
}

export function titleState(s) {
  if (!s) return "Unknown";
  s = String(s).toLowerCase();
  return s === "unavail" ? "Unavailable" : s.charAt(0).toUpperCase() + s.slice(1);
}

// Map a ZFS state to a colour class.
export function stateClass(state) {
  switch (String(state || "").toUpperCase()) {
    case "ONLINE": return "ok";
    case "DEGRADED": case "REMOVED": case "OFFLINE": return "warn";
    case "FAULTED": case "UNAVAIL": case "SUSPENDED": return "bad";
    default: return "idle";
  }
}

export function bar(percent, cls = "") {
  return h("div", { class: `bar ${cls}`.trim() }, h("div", { style: { width: `${Math.round(percent)}%` } }));
}

// (i) button with an explanation and the related command, tucked out of the way.
export function info(text, command) {
  const wrap = h("span", { class: "info" });
  const btn = h("button", {
    class: "info-btn", type: "button", "aria-label": "More info", text: "i",
    onclick: (e) => {
      e.stopPropagation();
      const open = !wrap.classList.contains("open");
      document.querySelectorAll(".info.open").forEach((x) => x.classList.remove("open"));
      if (open) wrap.classList.add("open");
    },
  });
  wrap.append(btn, h("span", { class: "info-pop", role: "tooltip" }, text, command ? h("span", { class: "mono", text: command }) : null));
  return wrap;
}
document.addEventListener("click", () => document.querySelectorAll(".info.open").forEach((x) => x.classList.remove("open")));

export function copyButton(text, label = "Copy") {
  return h("button", {
    class: "btn sm", type: "button", text: label,
    onclick: async (e) => {
      const btn = e.currentTarget;
      try { await navigator.clipboard.writeText(text); btn.textContent = "Copied"; }
      catch { btn.textContent = "Select & copy"; }
      setTimeout(() => { btn.textContent = label; }, 1500);
    },
  });
}

export function shortModel(smart, lsblkModel) {
  let name = (smart && (smart.family || smart.model)) || lsblkModel || "Unknown drive";
  name = String(name)
    .replace(/\s*\(.*?\)\s*/g, " ")
    .replace(/^Western Digital\s+/i, "WD ")
    .replace(/^WDC\s+/i, "WD ")
    .replace(/^Seagate\s+/i, "Seagate ")
    .replace(/\s+/g, " ")
    .trim();
  return name;
}
