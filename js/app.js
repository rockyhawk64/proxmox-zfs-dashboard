// ZFS Dashboard — app shell: tabs, pool switch, loading and refreshing.

/* global cockpit */
import { h } from "./util.js";
import { loadAll } from "./data/index.js";
import { renderOverview } from "./views/overview.js";
import { renderDatasets } from "./views/datasets.js";
import { renderDrives } from "./views/drives.js";
import { renderSettings } from "./views/settings.js";
import { renderSnapshots, clearSnapshotCache } from "./views/snapshots.js";
import { placeholder } from "./views/common.js";

const TABS = [
  { id: "overview", label: "Overview", sub: "Every pool, drive and dataset at a glance" },
  { id: "people", label: "People & sharing", sub: "Who can open which datasets, and how they're shared" },
  { divider: true },
  { id: "datasets", label: "Datasets", sub: "Folders on your pool, each with its own settings and snapshots", pool: true },
  { id: "snapshots", label: "Snapshots", sub: "Point-in-time copies of your datasets", pool: true },
  { id: "backups", label: "Backups", sub: "Copies that survive losing the pool itself", pool: true },
  { id: "drives", label: "Drives", sub: "Physical drives, how they're grouped, and their health", pool: true },
  { id: "settings", label: "Settings", sub: "Connections, memory, health checks and pool options" },
];

const REFRESH_MS = 60_000;
const state = { tab: "overview", pool: null, dataset: null, drive: null, snapDataset: null };
let toast = null;
let toastTimer = null;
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
  // Run a change on the server with visible progress, then reload everything.
  async act(label, fn) {
    if (busy) return;
    busy = true;
    showToast("info", `${label}…`, 0);
    try {
      const result = await fn();
      showToast("ok", typeof result === "string" ? result : `${label}: done`);
    } catch (err) {
      showToast("bad", `${label} failed: ${String((err && (err.message || err.problem)) || err)}`, 0);
    }
    busy = false;
    await refresh();
  },
  go(tab, opts = {}) {
    state.tab = tab;
    if (opts.pool) state.pool = opts.pool;
    if (opts.drive) state.drive = opts.drive;
    if (opts.dataset) state.dataset = opts.dataset;
    save();
    render();
    window.scrollTo(0, 0);
  },
};

function showToast(level, text, ms = 6000) {
  toast = { level, text };
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { toast = null; render(); }, ms);
  render();
}

async function refresh() {
  if (loading) return;
  clearSnapshotCache();
  loading = true;
  render();
  try {
    model = await loadAll();
    lastError = null;
  } catch (err) {
    lastError = String((err && err.message) || err);
  }
  loading = false;
  render();
}

function render() {
  const tab = TABS.find((t) => t.id === state.tab) || TABS[0];
  const dataPools = model ? model.dataPools : [];
  if (!dataPools.some((p) => p.name === state.pool)) state.pool = dataPools[0] ? dataPools[0].name : null;
  ctx.pool = dataPools.find((p) => p.name === state.pool) || null;

  const header = h("header", { class: "top" },
    h("div", {}, h("h1", { text: tab.label }), h("div", { class: "subtitle", text: tab.sub })),
    h("div", { style: { display: "flex", alignItems: "center", gap: "12px" } },
      model ? h("span", { class: "muted small", text: loading ? "Refreshing…" : `Updated ${model.loadedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` }) : null,
      h("button", { class: "btn", type: "button", text: "Refresh", disabled: loading, onclick: refresh })));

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

  const toastEl = toast ? h("div", { class: `toast ${toast.level}`, role: "status" },
    h("span", { text: toast.text }),
    h("button", { class: "btn sm", type: "button", text: "Dismiss", onclick: () => { toast = null; render(); } })) : null;

  root.replaceChildren(header, h("div", { class: "tabbar" }, tabs, picker), ...(toastEl ? [toastEl] : []), ...[].concat(body).filter(Boolean));
}

function pageFor(id) {
  try {
    switch (id) {
      case "overview": return renderOverview(model, ctx);
      case "datasets": return renderDatasets(model, ctx);
      case "drives": return renderDrives(model, ctx);
      case "settings": return renderSettings(model, ctx);
      case "people": return placeholder("People & sharing comes in phase 3", "Adding people, giving access to datasets, and managing SMB shares and NFS exports.");
      case "snapshots": return renderSnapshots(model, ctx);
      case "backups": return placeholder("Backups come in phase 4", "USB drive backups and the Proxmox container backup job.");
      default: return placeholder("Not found", "");
    }
  } catch (err) {
    console.error(err);
    return h("div", { class: "error", text: `This page hit an error while drawing:\n${err && err.stack ? err.stack : err}\n\nSettings → Diagnostics has the raw data.` });
  }
}

cockpit.transport.wait(() => {
  refresh();
  // Auto-refresh only on read-only pages, so it never wipes something you are editing.
  setInterval(() => { if (!document.hidden && ["overview", "drives"].includes(state.tab)) refresh(); }, REFRESH_MS);
});
