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

// Power-on time as one plain amount: hours, then days, then years.
export function powerOn(hours) {
  hours = num(hours);
  if (!Number.isFinite(hours)) return null;
  if (hours < 48) return `${Math.round(hours).toLocaleString()} hours`;
  const days = hours / 24;
  if (days < 730) return `${Math.round(days).toLocaleString()} days`;
  return `${(days / 365.25).toFixed(1)} years`;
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

// How full something is: "" under 80%, "warn" from 80%, "bad" from 90%.
export function fillClass(percent) {
  return percent >= 90 ? "bad" : percent >= 80 ? "warn" : "";
}

export function bar(percent, cls = "") {
  return h("div", { class: `bar ${cls}`.trim() }, h("div", { style: { width: `${Math.round(percent)}%` } }));
}

// ---------- Icons (inline SVG, drawn with currentColor) ----------

const ICONS = {
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  pencil: "M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4",
  plus: "M12 5v14M5 12h14",
  copy: "M9 9h10v10H9zM5 15V5h10",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  eyeOff: "M3 3l18 18M10.6 6.1A10 10 0 0 1 12 6c6 0 10 6 10 6a17 17 0 0 1-3 3.5M6.3 7.7A17 17 0 0 0 2 12s4 7 10 7a9.7 9.7 0 0 0 4.2-1M9.9 10a3 3 0 0 0 4.1 4.1",
  x: "M6 6l12 12M18 6L6 18",
  play: "M7 5l12 7-12 7z",
  eject: "M5 15h14L12 6zM5 19h14",
  check: "M5 12l5 5 9-10",
  key: "M15 7a4 4 0 1 1-3.5 6H9v2H7v2H4v-3l5.5-5.5A4 4 0 0 1 15 7zM16 9h.01",
  camera: "M4 8h3l2-3h6l2 3h3v11H4zM12 11a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  refresh: "M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  file: "M7 3h7l5 5v13H7zM14 3v5h5",
  chevron: "M9 6l6 6-6 6",
  restore: "M3 12a9 9 0 1 0 3-6.7M3 4v5h5",
  shield: "M12 3l8 3v6c0 4.6-3.4 8-8 9-4.6-1-8-4.4-8-9V6zM8.5 12l2.5 2.5 4.5-5",
  database: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
};

export function icon(name, size = 16) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name] || "");
  svg.append(path);
  return svg;
}

// Small square button with just an icon. The label is read by screen readers and shown on hover.
export function iconButton(name, label, onClick, cls = "") {
  return h("button", { class: `icon-btn ${cls}`.trim(), type: "button", "aria-label": label, title: label, onclick: onClick }, icon(name));
}

// Text-only action, for secondary things that don't need a box.
export function linkButton(text, onClick, cls = "") {
  return h("button", { class: `link-btn ${cls}`.trim(), type: "button", text, onclick: onClick });
}

// ---------- (i) popover ----------
// Drawn on top of the page (not inside the card), so tables never get scrollbars from it.
// Clicking inside it keeps it open, so commands can be selected and copied.

let openPop = null;
function closePop() {
  if (!openPop) return;
  openPop.pop.remove();
  openPop.btn.classList.remove("open");
  openPop = null;
}
document.addEventListener("click", (e) => { if (openPop && !openPop.pop.contains(e.target)) closePop(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closePop(); closeModal(); } });
window.addEventListener("scroll", closePop, true);
window.addEventListener("resize", closePop);

export function info(text, command) {
  const btn = h("button", { class: "info-btn", type: "button", "aria-label": "More info", text: "i" });
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const same = openPop && openPop.btn === btn;
    closePop();
    if (same) return;
    const paras = (Array.isArray(text) ? text : [text]).map((p) => (Array.isArray(p)
      ? h("ul", {}, p.map((li) => h("li", { text: li })))
      : h("p", { text: p })));
    const pop = h("div", { class: `info-pop ${Array.isArray(text) ? "wide" : ""}`.trim(), role: "tooltip" },
      paras,
      command ? h("div", { class: "pop-code" }, h("pre", { text: command }), copyButton(command)) : null);
    document.body.append(pop);
    const r = btn.getBoundingClientRect();
    const w = pop.offsetWidth;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w));
    const below = r.bottom + 8 + pop.offsetHeight < window.innerHeight;
    pop.style.left = `${left}px`;
    pop.style.top = below ? `${r.bottom + 8}px` : `${Math.max(8, r.top - 8 - pop.offsetHeight)}px`;
    btn.classList.add("open");
    openPop = { pop, btn };
  });
  return btn;
}

// ---------- Modal ----------
// body: nodes. onConfirm: returns an error message to keep the dialog open, or nothing to close it.

let openModal = null;
export function closeModal() {
  if (!openModal) return;
  openModal.overlay.remove();
  if (openModal.returnFocus && document.contains(openModal.returnFocus)) openModal.returnFocus.focus();
  openModal = null;
}

export function modal({ title, intro, body = [], confirmLabel = "Save", danger = false, onConfirm, wide = false }) {
  closeModal();
  closePop();
  const error = h("div", { class: "modal-error", role: "alert", hidden: true });
  const confirm = h("button", { class: `btn ${danger ? "danger-fill" : "primary"}`, type: "submit", text: confirmLabel });
  const form = h("form", { class: `modal ${wide ? "wide" : ""}`.trim(), role: "dialog", "aria-modal": "true", "aria-label": title },
    h("div", { class: "modal-head" }, h("h2", { text: title }), iconButton("x", "Close", () => closeModal())),
    intro ? h("p", { class: "modal-intro", text: intro }) : null,
    h("div", { class: "modal-body" }, body),
    error,
    h("div", { class: "modal-foot" }, h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => closeModal() }), confirm));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const problem = onConfirm ? onConfirm() : null;
    if (problem) { error.textContent = problem; error.hidden = false; return; }
    closeModal();
  });
  const overlay = h("div", { class: "overlay", onclick: (e) => { if (e.target === overlay) closeModal(); } }, form);
  openModal = { overlay, returnFocus: document.activeElement };
  document.body.append(overlay);
  const first = form.querySelector(".modal-body input, .modal-body select, .modal-body textarea") || confirm;
  setTimeout(() => first.focus(), 0);
  return { form, error, setError: (t) => { error.textContent = t; error.hidden = !t; } };
}

// A labelled form field for modals.
export function field(label, control, hint) {
  return h("label", { class: "field" }, h("span", { class: "field-label", text: label }), control, hint ? h("span", { class: "field-hint", text: hint }) : null);
}

// Password input with a show/hide eye.
export function passwordInput(label) {
  const input = h("input", { class: "input", type: "password", autocomplete: "new-password", "aria-label": label });
  const eye = h("button", { class: "icon-btn inset", type: "button", "aria-label": "Show password", title: "Show password" }, icon("eye"));
  eye.addEventListener("click", () => {
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    eye.replaceChildren(icon(show ? "eyeOff" : "eye"));
    eye.setAttribute("aria-label", show ? "Hide password" : "Show password");
  });
  return { input, el: h("div", { class: "pw-wrap" }, input, eye) };
}

export function copyButton(text, label = "Copy") {
  const btn = h("button", { class: "icon-btn", type: "button", "aria-label": label, title: label }, icon("copy"));
  btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    try { await navigator.clipboard.writeText(text); } catch { /* clipboard blocked: text is still selectable */ }
    btn.replaceChildren(icon("check"));
    btn.classList.add("done");
    setTimeout(() => { btn.replaceChildren(icon("copy")); btn.classList.remove("done"); }, 1400);
  });
  return btn;
}

// Run with a time limit, for commands that can hang (sleeping USB drives, suspended pools).
export function runTimed(argv, seconds = 30) {
  return run(["timeout", String(seconds), ...argv]);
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
