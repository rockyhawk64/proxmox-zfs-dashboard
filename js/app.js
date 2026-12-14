// ZFS Dashboard — app shell: tabs, pool switch, loading and refreshing.

/* global cockpit */
import { h, icon, iconButton } from "./util.js";
import { loadAll } from "./data/index.js";
import { clearImportCache } from "./data/imports.js";
import { renderOverview } from "./views/overview.js";
import { renderDatasets } from "./views/datasets.js";
import { renderDrives } from "./views/drives.js";
import { renderSettings } from "./views/settings.js";
import { renderSnapshots, clearSnapshotCache } from "./views/snapshots.js";
import { renderPeople } from "./views/people.js";
import { renderBackups, backupsRunning } from "./views/backups.js";
import { placeholder } from "./views/common.js";

const TABS = [
  { id: "overview", label: "Overview", sub: "Every pool, drive and dataset at a glance" },
  { id: "people", label: "People & sharing", sub: "Who can sign in, what they can open, and NFS" },
  { divider: true },
  { id: "datasets", label: "Datasets", sub: "Folders on your pool, each with its own settings and snapshots", pool: true },
  { id: "snapshots", label: "Snapshots", sub: "Point-in-time copies of your datasets", pool: true },
  { id: "backups", label: "Backups", sub: "Copies that survive losing the pool", pool: true },
  { id: "drives", label: "Drives", sub: "Physical drives, how they're grouped, and their health", pool: true },
  { id: "settings", label: "Settings", sub: "Connections, memory, health checks and pool options" },
];

const REFRESH_MS = 60_000;
const state = { tab: "overview", pool: null, dataset: null, drive: null, snapDataset: null };
let busy = false;
let model = null;
let loading = false;
let lastError = null;
const root = document.getElementById("app");

// Remember the tab and pool between visits.
try {
  const saved = JSON.parse(window.localStorage.getItem("zfs-dashboard") || "{}");
  if (saved.tab && TABS.some((t) => t.id === saved.tab)) state.tab = saved.tab;
  if (saved.pool) state.pool = saved.pool;
} catch { /* storage unavailable */ }

function save() {
  try { window.localStorage.setItem("zfs-dashboard", JSON.stringify({ tab: state.tab, pool: state.pool })); } catch { /* ignore */ }
}

const ctx = {
  state,
  pool: null,
  render: () => render(),
  set(patch) { Object.assign(state, patch); save(); render(); },
  // Run a change on the server with a progress message, then reload what it touched
  // (reload: list of sources, see data/index.js) or everything.
  // quiet: for jobs whose progress shows on the page itself, only failures get a message.
  async act(label, fn, reload = null, { quiet = false } = {}) {
    if (busy) { toast("bad", "Another change is still running. Try again in a moment."); return; }
    busy = true;
    ctx.setBusy(true);
    const t = quiet ? null : toast("info", `${label}…`, 0);
    try {
      const result = await fn();
      if (t) t.update("ok", typeof result === "string" ? result : `${label}: done`);
    } catch (err) {
      const text = `${label} failed: ${String((err && (err.message || err.problem)) || err).trim()}`;
      if (t) t.update("bad", text, 0); else toast("bad", text, 0);
    }
    busy = false;
    clearSnapshotCache();
    await refresh(reload);
    ctx.setBusy(false);
  },
  go(tab, opts = {}) {
    state.tab = tab;
    if (opts.pool) state.pool = opts.pool;
    if (opts.drive) state.drive = opts.drive;
    if (opts.dataset) state.dataset = opts.dataset;
    save();
    render();
    window.scrollTo(0, 0);
    if (autoTab() && stale()) refresh();
  },
};

// Messages stack in the bottom-right corner, over the page, so nothing moves.
const toastArea = h("div", { class: "toasts", "aria-live": "polite" });
document.body.append(toastArea);
function toast(level, text, ms = 5000) {
  const msg = h("span", { text });
  const el = h("div", { class: `toast ${level}`, role: "status" }, msg);
  let timer = null;
  const close = () => { clearTimeout(timer); el.remove(); };
  el.append(h("button", { class: "toast-close", type: "button", "aria-label": "Dismiss", onclick: close }, icon("x", 14)));
  toastArea.append(el);
  timer = ms ? setTimeout(close, ms) : null;
  return {
    update(lvl, t, after = 5000) {
      el.className = `toast ${lvl}`;
      msg.textContent = t;
      clearTimeout(timer);
      timer = after ? setTimeout(close, after) : null;
    },
  };
}
ctx.toast = toast;

// While loading, the page stays as it is (no redraw, no flicker); a thin bar at the top shows activity.
const loadBar = h("div", { class: "load-bar", "aria-hidden": "true" });
document.body.append(loadBar);
function setLoading(on) {
  loading = on;
  loadBar.classList.toggle("on", on || busy);
  const btn = root.querySelector(".refresh-btn");
  if (btn) { btn.disabled = on; btn.classList.toggle("spinning", on); }
}
ctx.setBusy = (on) => loadBar.classList.toggle("on", on || loading);

async function refresh(only = null) {
  if (loading) return;
  if (!only) clearSnapshotCache();
  setLoading(true);
  try {
    model = await loadAll(only ? model : null, only);
    lastError = null;
  } catch (err) {
    lastError = String((err && err.message) || err);
  }
  setLoading(false);
  render();
}

// Redraw the page, keeping the scroll position and whichever control had focus.
function render() {
  const scroll = window.scrollY;
  const active = document.activeElement && root.contains(document.activeElement) ? document.activeElement : null;
  const key = active ? (active.getAttribute("aria-label") || active.textContent || "").trim() : null;
  const tagName = active ? active.tagName : null;
  draw();
  if (key) {
    const match = [...root.querySelectorAll(tagName)].find((el) => (el.getAttribute("aria-label") || el.textContent || "").trim() === key);
    if (match) match.focus({ preventScroll: true });
  }
  window.scrollTo(0, scroll);
}

function draw() {
  const tab = TABS.find((t) => t.id === state.tab) || TABS[0];
  const dataPools = model ? model.dataPools : [];
  if (!dataPools.some((p) => p.name === state.pool)) state.pool = dataPools[0] ? dataPools[0].name : null;
  ctx.pool = dataPools.find((p) => p.name === state.pool) || null;

  const header = h("header", { class: "top" },
    h("div", {}, h("h1", { text: tab.label }), h("div", { class: "subtitle", text: tab.sub })),
    h("div", { style: { display: "flex", alignItems: "center", gap: "12px" } },
      model ? h("span", { class: "muted small", text: `Updated ${model.loadedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` }) : null,
      h("button", { class: `btn refresh-btn ${loading ? "spinning" : ""}`.trim(), type: "button", disabled: loading, onclick: () => { clearImportCache(); refresh(); } }, icon("refresh"), "Refresh")));

  const tabs = h("nav", { class: "tabs", "aria-label": "Sections" },
    TABS.map((t) => t.divider
      ? h("span", { class: "tab-divider", "aria-hidden": "true" })
      : h("button", { class: `tab ${t.id === tab.id ? "on" : ""}`.trim(), type: "button", "aria-current": t.id === tab.id ? "page" : null, text: t.label, onclick: () => ctx.go(t.id) })));

  const picker = tab.pool && dataPools.length
    ? h("div", { class: "poolpick" },
      h("span", { class: "muted", text: "Pool" }),
      h("div", { class: "seg", role: "radiogroup", "aria-label": "Selected pool" },
        dataPools.map((p) => h("button", {
          type: "button", role: "radio", "aria-checked": p.name === state.pool ? "true" : "false",
          class: p.name === state.pool ? "on" : "", text: p.name,
          onclick: () => ctx.set({ pool: p.name, dataset: null, drive: null }),
        }))))
    : null;

  let body;
  if (!model) body = h("div", { class: "loading", text: lastError ? `Couldn't load: ${lastError}` : "Loading…" });
  else body = pageFor(tab.id);

  root.replaceChildren(header, h("div", { class: "tabbar" }, tabs, picker), ...[].concat(body).filter(Boolean));
}

function pageFor(id) {
  try {
    switch (id) {
      case "overview": return renderOverview(model, ctx);
      case "datasets": return renderDatasets(model, ctx);
      case "drives": return renderDrives(model, ctx);
      case "settings": return renderSettings(model, ctx);
      case "people": return renderPeople(model, ctx);
      case "snapshots": return renderSnapshots(model, ctx);
      case "backups": return renderBackups(model, ctx);
      default: return placeholder("Not found", "");
    }
  } catch (err) {
    console.error(err);
    return h("div", { class: "error", text: `This page hit an error while drawing:\n${err && err.stack ? err.stack : err}\n\nSettings → Diagnostics has the raw data.` });
  }
}

// Full data older than this is reloaded on its own.
const stale = () => model && !loading && Date.now() - model.loadedAt.getTime() >= REFRESH_MS;
// Settings is left alone because its cache slider holds an unsaved value; every other page keeps
// unsaved choices outside the page, so a redraw doesn't lose them.
const autoTab = () => state.tab !== "settings";
function quiet() {
  const el = document.activeElement;
  const typing = el && root.contains(el) && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !["checkbox", "radio", "range"].includes(el.type)));
  return !document.hidden && !busy && !loading && !typing && !document.querySelector(".overlay");
}

cockpit.transport.wait(() => {
  refresh();
  // Every 5 seconds: running USB jobs update their progress; scrubs and copies every 15 seconds;
  // everything else once it is a minute old.
  let ticks = 0;
  setInterval(() => {
    ticks++;
    if (!quiet()) return;
    if (state.tab === "backups" && backupsRunning(model)) refresh(["usb", "pveBackups"]);
    else if (autoTab() && stale()) refresh();
    else if (ticks % 3 === 0 && model && model.pools.some((p) => p.scan && p.scan.running)) refresh(["pools"]);
  }, 5000);
  // Coming back to the browser tab after a while shows current data straight away.
  document.addEventListener("visibilitychange", () => { if (autoTab() && stale() && quiet()) refresh(); });
});
