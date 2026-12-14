// Settings: what the dashboard is connected to, ZFS cache memory, health-check schedules,
// pool options, and raw diagnostics.

import { h, bytesIEC, pct, bar, rawLog, info, modal, icon } from "../util.js";
import { healthSummary, agoText, shortDate } from "./common.js";
import { SCHEDULES, setSchedule, runNow, setArcMax, setAutoexpand, setDefaultCompression } from "../data/settings.js";

const GiB = 2 ** 30;

export function renderSettings(model, ctx) {
  return [h("div", { class: "settings-grid" },
    connected(model),
    // Two independent columns, so a short card isn't pushed down by a tall one beside it.
    h("div", { class: "settings-cols wide" },
      h("div", { class: "settings-col" }, cache(model, ctx), poolOptions(model, ctx)),
      h("div", { class: "settings-col" }, health(model, ctx))),
    diagnostics(model))];
}

function statusLine(name, sub, status, level = "ok") {
  return h("div", { class: "line" },
    h("div", { class: "line-left" },
      h("span", { class: `status-dot ${level === "ok" ? "" : level}`.trim() }),
      h("div", {}, name, h("div", { class: "sub", text: sub }))),
    h("span", { class: `status-text ${level === "ok" ? "" : level}`.trim(), text: status }));
}

function connected(model) {
  const { pve, pools, samba, nfs, sanoid } = model;
  const data = pools.filter((p) => !p.boot).map((p) => p.name);
  const boot = pools.filter((p) => p.boot).map((p) => `${p.name} (boot)`);
  const sambaCt = samba && samba.container;
  return h("section", { class: "card wide" },
    h("div", { class: "card-head" }, h("h2", { text: "Connected to" })),
    statusLine("Proxmox VE", pve ? `Version ${pve.version || "unknown"} on ${pve.node}` : "Couldn't read Proxmox details", pve ? "Connected" : "Not found", pve ? "ok" : "warn"),
    statusLine("ZFS pools", pools.length ? [...data, ...boot].join(", ") : "No pools imported", pools.length ? `${pools.length} found` : "None", pools.length ? "ok" : "warn"),
    statusLine("Samba",
      sambaCt ? `Container ${sambaCt.id} ${sambaCt.name}, ${samba.shares.length} share${samba.shares.length === 1 ? "" : "s"}` : "No running container has /etc/samba/smb.conf",
      sambaCt ? "Detected" : "Not found", sambaCt ? "ok" : "idle"),
    statusLine(h("span", {}, "Sanoid ", h("span", { class: "muted small", text: "automatic snapshots" })),
      sanoid && sanoid.installed ? (sanoid.failed ? "Its last run failed. The Snapshots page has the error." : sanoid.timerActive ? "Checks every 15 minutes" : "Installed, timer not running") : "To enable: apt install sanoid",
      sanoid && sanoid.installed ? (sanoid.failed ? "Failing" : sanoid.timerActive ? "Running" : "Stopped") : "Not installed",
      sanoid && sanoid.installed ? (sanoid.failed ? "warn" : sanoid.timerActive ? "ok" : "idle") : "idle"),
    statusLine(h("span", {}, "NFS server ", h("span", { class: "muted small", text: "optional" })),
      nfs && nfs.installed ? "nfs-kernel-server on the host" : "To enable: apt install nfs-kernel-server",
      nfs && nfs.active ? "Running" : nfs && nfs.installed ? "Installed, stopped" : "Not installed",
      nfs && nfs.active ? "ok" : "idle"));
}

function cache(model, ctx) {
  const mem = model.memory;
  if (!mem) return h("section", { class: "card" }, h("h2", { text: "Memory for ZFS cache" }), h("div", { class: "empty", text: "Couldn't read memory stats" }));
  const maxGiB = Math.max(2, Math.floor(mem.total / GiB) - 2);
  const currentGiB = Math.max(1, Math.round(mem.arcMax / GiB));
  const persisted = model.host && model.host.arcPersisted;
  const valueText = h("span", { style: { fontWeight: "600" }, text: `${currentGiB} GiB` });
  const slider = h("input", { type: "range", min: "1", max: String(maxGiB), step: "1", value: String(Math.min(currentGiB, maxGiB)), "aria-label": "Cache limit in GiB", style: { width: "100%" } });
  const paint = () => { const p = ((Number(slider.value) - 1) / Math.max(1, maxGiB - 1)) * 100; slider.style.background = `linear-gradient(to right, var(--accent) ${p}%, var(--border) ${p}%)`; };
  paint();
  slider.addEventListener("input", paint);
  const apply = h("button", { class: "btn primary", type: "button", text: "Apply", disabled: persisted !== null });
  slider.addEventListener("input", () => {
    valueText.textContent = `${slider.value} GiB`;
    apply.disabled = Number(slider.value) === currentGiB && persisted !== null;
  });
  apply.addEventListener("click", () => modal({
    title: `Set the cache limit to ${slider.value} GiB?`,
    intro: `Applies now and is saved for reboots. The boot image is rebuilt on every boot drive, which takes about a minute.${model.bootPool && String(model.bootPool.state).toUpperCase() !== "ONLINE" ? " The boot pool is missing a drive right now, so that drive's copy won't be updated. Fixing the boot pool first is safer." : ""}`,
    confirmLabel: "Apply",
    onConfirm: () => {
      ctx.act(`Setting cache limit to ${slider.value} GiB`, async () => {
        await setArcMax(Number(slider.value) * GiB);
        return `Cache limit set to ${slider.value} GiB, now and after reboots`;
      }, ["memory", "host"]);
      return null;
    },
  }));

  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("div", {}, h("h2", { text: "Memory for ZFS cache" }), h("div", { class: "muted small", style: { marginTop: "4px" }, text: "One cache on the host, shared by every pool" })),
      info("Applies immediately and is saved to /etc/modprobe.d/zfs.conf. Because Proxmox boots from ZFS, the boot image is rebuilt too, which takes a minute.", "echo <bytes> > /sys/module/zfs/parameters/zfs_arc_max\nupdate-initramfs -u -k all")),
    h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "12px", flexWrap: "wrap" } },
      h("span", { style: { fontSize: "24px", fontWeight: "700" } }, bytesIEC(mem.arcSize), " ", h("span", { class: "muted", style: { fontSize: "14px", fontWeight: "500" }, text: `of ${bytesIEC(mem.arcMax)} limit` })),
      h("span", { class: "muted small", text: mem.hitRate === null ? "" : `${Math.round(mem.hitRate)}% of reads from cache` })),
    h("div", { style: { margin: "10px 0 6px" } }, bar(pct(mem.arcSize, mem.arcMax))),
    h("div", { class: "muted small", text: `${bytesIEC(mem.total)} RAM in the host, ${bytesIEC(mem.available)} free` }),
    persisted ? null : h("div", { class: "small chip-sub warn", style: { marginTop: "4px" }, text: "Current limit isn't saved, so it resets on reboot" }),
    mem.advice.level === "ok" ? null : h("div", { class: `hint ${mem.advice.level}` },
      h("span", { class: `status-dot ${mem.advice.level === "info" ? "idle" : "warn"}` }),
      h("div", {}, h("b", { text: mem.advice.title }), " ", mem.advice.text)),
    h("div", { style: { marginTop: "16px", display: "flex", flexDirection: "column", gap: "8px" } },
      h("div", { style: { display: "flex", justifyContent: "space-between" } }, h("span", { text: "Cache limit" }), valueText),
      slider,
      h("div", { class: "muted small", style: { display: "flex", justifyContent: "space-between" } }, h("span", { text: "More RAM for containers" }), h("span", { text: "Faster repeat reads" }))),
    h("div", { style: { marginTop: "12px" } }, apply));
}

const drafts = {};

// When each check last ran and how it went, straight from ZFS and each drive's own self-test log.
function lastRun(kind, hs) {
  if (kind === "scrub") {
    return hs.pools.map((x) => `${x.pool.name} ${x.scanning ? "scrubbing now" : x.scrub && x.scrub.date ? `${shortDate(x.scrub.date)}${x.scrub.errors > 0 ? `, ${x.scrub.errors} errors` : ""}` : "never"}`).join(", ");
  }
  const t = kind === "smart-short" ? hs.quick : hs.full;
  const runningKind = hs.running.length && kind === "smart-short";
  if (runningKind) return `Running on ${hs.running.length} drive${hs.running.length === 1 ? "" : "s"}`;
  if (!t) return "Not run yet";
  return `${agoText(t.hoursAgo) || "Done"} on ${t.tested} drive${t.tested === 1 ? "" : "s"}, ${t.failed.length ? `${t.failed.length} failed` : "all passed"}`;
}

function health(model, ctx) {
  const host = model.host;
  const hs = healthSummary(model);
  const rows = Object.entries(SCHEDULES).map(([kind, def]) => {
    const options = def.options.map((o) => (kind === "scrub" && o.id === "builtin" && host && !host.builtinScrub ? { ...o, label: "Off" } : o));
    const current = host ? host.schedules[kind] : options[0].id;
    const value = drafts[kind] || current;
    const select = h("select", { class: "sel", "aria-label": def.label, disabled: !host },
      options.map((o) => h("option", { value: o.id, text: o.label, selected: o.id === value })));
    select.addEventListener("change", () => { if (select.value === current) delete drafts[kind]; else drafts[kind] = select.value; ctx.render(); });
    const last = lastRun(kind, hs);
    const bad = /failed|errors/.test(last);
    return h("div", { class: "line" }, h("div", {}, def.label, h("div", { class: "sub", text: def.sub }),
      h("div", { class: `sub last-run ${bad ? "bad-text" : ""}`.trim() }, h("span", { class: "muted", text: "Last: " }), last)), select);
  });
  const changed = Object.keys(drafts).length > 0;
  const save = () => ctx.act("Saving health check schedules", async () => {
    for (const [kind, id] of Object.entries(drafts)) await setSchedule(kind, id);
    for (const k of Object.keys(drafts)) delete drafts[k];
    return "Schedules saved";
  }, ["host"]);

  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("div", {}, h("h2", { text: "Health checks" }), h("div", { class: "muted small", style: { marginTop: "4px" }, text: "Every pool and every drive, including the boot pool" })),
      h("div", { style: { display: "flex", gap: "8px" } },
        h("button", { class: "btn sm", type: "button", onclick: () => runDialog("scrub", ctx) }, icon("play"), "Scrub now"),
        h("button", { class: "btn sm", type: "button", onclick: () => runDialog("smart-short", ctx) }, icon("play"), "Quick test now"))),
    rows,
    h("div", { style: { display: "flex", gap: "8px", alignItems: "center", marginTop: "12px" } },
      h("button", { class: "btn primary", type: "button", text: "Save", disabled: !changed, onclick: save }),
      changed ? h("button", { class: "btn", type: "button", text: "Undo", onclick: () => { for (const k of Object.keys(drafts)) delete drafts[k]; ctx.render(); } }) : null,
      h("span", { style: { marginLeft: "auto" } }, info("Each schedule is a systemd timer named zfs-dashboard-scrub, -smart-short or -smart-long. Results appear on the Drives page.", "systemctl list-timers 'zfs-dashboard-*'"))));
}

function runDialog(kind, ctx) {
  const scrub = kind === "scrub";
  modal({
    title: scrub ? "Scrub all pools now?" : "Run a quick SMART test now?",
    intro: scrub
      ? "Reads every block in every pool and repairs anything damaged from the mirror copy. It runs in the background and can take hours on big pools. The pools stay usable, a little slower."
      : "Each drive checks itself for about 2 minutes in the background. Results show on the Drives page.",
    confirmLabel: scrub ? "Start scrub" : "Start test",
    onConfirm: () => { ctx.act(scrub ? "Starting scrub" : "Starting quick SMART tests", () => runNow(kind), scrub ? ["pools"] : []); return null; },
  });
}

const COMPRESSION = ["lz4", "zstd", "off"];
const poolDrafts = {};

function poolOptions(model, ctx) {
  const pools = model.dataPools;
  if (!pools.length) return null;
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("div", {}, h("h2", { text: "Pool options" }), h("div", { class: "muted small", style: { marginTop: "4px" }, text: "Data pools only. The boot pool is left as Proxmox set it up." }))),
    pools.map((p) => {
      const rootDs = model.datasets.find((d) => d.name === p.name);
      const comp = rootDs ? String(rootDs.compression || "") : "";
      const draft = poolDrafts[p.name] || {};
      const compValue = draft.compression || comp;
      const growValue = draft.autoexpand !== undefined ? draft.autoexpand : p.autoexpand;
      const set = (k, v, orig) => { const d = { ...(poolDrafts[p.name] || {}) }; if (v === orig) delete d[k]; else d[k] = v; if (Object.keys(d).length) poolDrafts[p.name] = d; else delete poolDrafts[p.name]; ctx.render(); };
      const compSelect = h("select", { class: "sel", "aria-label": `Compression for new datasets in ${p.name}` },
        [...new Set([comp, ...COMPRESSION].filter(Boolean))].map((c) => h("option", { value: c, text: c === "lz4" ? "LZ4 (fast)" : c === "zstd" ? "ZSTD (smaller)" : c === "off" ? "Off" : c, selected: c === compValue })));
      compSelect.addEventListener("change", () => set("compression", compSelect.value, comp));
      const grow = h("select", { class: "sel", "aria-label": `Grow ${p.name} when bigger drives are added` },
        [["on", "On"], ["off", "Off"]].map(([v, t]) => h("option", { value: v, text: t, selected: (v === "on") === growValue })));
      grow.addEventListener("change", () => set("autoexpand", grow.value === "on", p.autoexpand));
      const changed = Object.keys(draft).length > 0;
      return h("div", {},
        h("h3", { class: "section-label mono", style: { marginTop: "10px" }, text: p.name }),
        h("div", { class: "line" }, h("div", {}, "Grow when bigger drives are added", h("div", { class: "sub", text: "Uses the extra space once every drive in a mirror is larger" })), grow),
        h("div", { class: "line" }, h("div", {}, "Compression for new datasets", h("div", { class: "sub", text: "Datasets that set their own keep it" })), compSelect),
        h("div", { style: { display: "flex", gap: "8px", marginTop: "12px" } },
          h("button", { class: "btn primary", type: "button", text: "Save", disabled: !changed, onclick: () => ctx.act(`Saving ${p.name} options`, async () => {
            if (draft.autoexpand !== undefined) await setAutoexpand(p.name, draft.autoexpand);
            if (draft.compression) await setDefaultCompression(p.name, draft.compression);
            delete poolDrafts[p.name];
            return "Pool options saved";
          }, ["pools", "datasets"]) }),
          changed ? h("button", { class: "btn", type: "button", text: "Undo", onclick: () => { delete poolDrafts[p.name]; ctx.render(); } }) : null));
    }));
}

function diagnostics(model) {
  const entries = [...rawLog.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const errors = Object.entries(model.errors || {});
  const all = () => entries.map(([name, r]) => `### ${name} (${r.ok ? "ok" : "error"})\n${pretty(r.value)}`).join("\n\n");
  const failed = entries.filter(([, r]) => !r.ok).length;
  const listEl = h("div", { hidden: !failed }, entries.map(([name, r]) => {
    const pre = h("pre", { class: "raw", text: pretty(r.value), hidden: true });
    const btn = h("button", { class: "btn sm", type: "button", text: "Show", onclick: () => { pre.hidden = !pre.hidden; btn.textContent = pre.hidden ? "Show" : "Hide"; } });
    return h("div", { style: { padding: "8px 0", borderBottom: "1px solid var(--line)" } },
      h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px" } },
        h("span", { class: "line-left" }, h("span", { class: `status-dot ${r.ok ? "" : "warn"}`.trim() }), h("span", { class: "mono small", text: name })),
        btn),
      pre);
  }));
  const toggle = h("button", { class: "btn sm", type: "button", text: listEl.hidden ? "Show commands" : "Hide commands",
    onclick: () => { listEl.hidden = !listEl.hidden; toggle.textContent = listEl.hidden ? "Show commands" : "Hide commands"; } });
  return h("section", { class: "card wide" },
    h("div", { class: "card-head" },
      h("h2", { text: "Diagnostics" }),
      h("div", { style: { display: "flex", gap: "8px" } }, toggle,
        h("button", { class: "btn sm", type: "button", onclick: async (e) => { const b = e.currentTarget; try { await navigator.clipboard.writeText(all()); b.lastChild.textContent = "Copied"; } catch { b.lastChild.textContent = "Couldn't copy"; } setTimeout(() => { b.lastChild.textContent = "Copy all"; }, 1500); } }, icon("copy"), h("span", { text: "Copy all" })))),
    h("div", { class: "muted small", style: { marginBottom: "8px" }, text: `${entries.length} commands, ${failed ? `${failed} failed` : "all OK"}` }),
    errors.length ? h("div", { class: "error", style: { marginBottom: "10px" }, text: errors.map(([k, v]) => `${k}: ${v}`).join("\n") }) : null,
    listEl);
}

function pretty(v) {
  if (typeof v !== "string") return JSON.stringify(v, null, 2);
  try { return JSON.stringify(JSON.parse(v), null, 2); } catch { return v; }
}
