// Settings: what the dashboard is connected to, ZFS cache memory, health-check schedules,
// pool options, and raw diagnostics.

import { h, bytesIEC, pct, bar, rawLog, copyButton, info } from "../util.js";
import { SCHEDULES, setSchedule, runNow, setArcMax, setAutoexpand, setDefaultCompression } from "../data/settings.js";

const GiB = 2 ** 30;

export function renderSettings(model, ctx) {
  return [h("div", { class: "settings-grid" },
    connected(model),
    cache(model, ctx),
    health(model, ctx),
    poolOptions(model, ctx),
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
  const data = pools.filter((p) => !p.boot).map((p) => `${p.name} (data)`);
  const boot = pools.filter((p) => p.boot).map((p) => `${p.name} (boot, view only)`);
  const sambaCt = samba && samba.container;
  return h("section", { class: "card wide" },
    h("div", { class: "card-head" }, h("h2", { text: "Connected to" })),
    statusLine("Proxmox VE", pve ? `Version ${pve.version || "unknown"} · node ${pve.node}` : "Couldn't read Proxmox details", pve ? "Connected" : "Not found", pve ? "ok" : "warn"),
    statusLine("ZFS pools", pools.length ? [...data, ...boot].join(" · ") : "No pools imported", pools.length ? `${pools.length} found` : "None", pools.length ? "ok" : "warn"),
    statusLine("Samba",
      sambaCt ? `Container ${sambaCt.id} · ${sambaCt.name} · ${samba.shares.length} share${samba.shares.length === 1 ? "" : "s"}${samba.candidates.length > 1 ? ` · ${samba.candidates.length} containers have Samba` : ""}` : "No running container has /etc/samba/smb.conf",
      sambaCt ? "Detected" : "Not found", sambaCt ? "ok" : "idle"),
    statusLine(h("span", {}, "Sanoid ", h("span", { class: "muted small", text: "automatic snapshots" })),
      sanoid && sanoid.installed ? (sanoid.timerActive ? "Checks every 15 minutes" : "Installed, timer not running") : "To enable: apt install sanoid",
      sanoid && sanoid.installed ? (sanoid.timerActive ? "Running" : "Stopped") : "Not installed",
      sanoid && sanoid.installed && sanoid.timerActive ? "ok" : "idle"),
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
  const slider = h("input", { type: "range", min: "1", max: String(maxGiB), step: "1", value: String(Math.min(currentGiB, maxGiB)), "aria-label": "Cache limit in GiB", style: { width: "100%", accentColor: "#3B7BFF" } });
  const apply = h("button", { class: "btn primary", type: "button", text: "Apply", disabled: persisted !== null });
  slider.addEventListener("input", () => {
    valueText.textContent = `${slider.value} GiB`;
    apply.disabled = Number(slider.value) === currentGiB && persisted !== null;
  });
  apply.addEventListener("click", () => ctx.act(`Setting cache limit to ${slider.value} GiB`, async () => {
    await setArcMax(Number(slider.value) * GiB);
    return `Cache limit set to ${slider.value} GiB, now and after reboots`;
  }));

  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: "Memory for ZFS cache" }),
      info("Applies immediately and is saved to /etc/modprobe.d/zfs.conf. Because Proxmox boots from ZFS, the boot image is rebuilt too, which takes a minute.", "echo <bytes> > /sys/module/zfs/parameters/zfs_arc_max\nupdate-initramfs -u -k all")),
    h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "12px", flexWrap: "wrap" } },
      h("span", { style: { fontSize: "24px", fontWeight: "700" } }, bytesIEC(mem.arcSize), " ", h("span", { class: "muted", style: { fontSize: "14px", fontWeight: "500" }, text: `of ${bytesIEC(mem.arcMax)} limit` })),
      h("span", { class: "muted small", text: mem.hitRate === null ? "" : `${Math.round(mem.hitRate)}% of reads from cache` })),
    h("div", { style: { margin: "10px 0 6px" } }, bar(pct(mem.arcSize, mem.arcMax))),
    h("div", { class: "muted small", text: `Host has ${bytesIEC(mem.total)} RAM · ${bytesIEC(mem.available)} available${persisted ? "" : " · limit not saved for reboots yet"}` }),
    h("div", { class: `hint ${mem.advice.level === "ok" ? "" : mem.advice.level}`.trim() },
      h("span", { class: `status-dot ${mem.advice.level === "ok" ? "" : mem.advice.level === "info" ? "idle" : "warn"}`.trim() }),
      h("div", {}, h("b", { text: mem.advice.title }), " ", mem.advice.text)),
    h("div", { style: { marginTop: "16px", display: "flex", flexDirection: "column", gap: "8px" } },
      h("div", { style: { display: "flex", justifyContent: "space-between" } }, h("span", { text: "Cache limit" }), valueText),
      slider,
      h("div", { class: "muted small", style: { display: "flex", justifyContent: "space-between" } }, h("span", { text: "More RAM for containers" }), h("span", { text: "Faster repeat reads" }))),
    h("div", { style: { marginTop: "12px" } }, apply));
}

function health(model, ctx) {
  const host = model.host;
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: "Health checks" }),
      h("div", { style: { display: "flex", gap: "8px" } },
        h("button", { class: "btn sm", type: "button", text: "Scrub now", onclick: () => ctx.act("Starting scrub", () => runNow("scrub")) }),
        h("button", { class: "btn sm", type: "button", text: "Quick test now", onclick: () => ctx.act("Starting quick SMART tests", () => runNow("smart-short")) }))),
    Object.entries(SCHEDULES).map(([kind, def]) => {
      const options = def.options.map((o) => (kind === "scrub" && o.id === "builtin" && host && !host.builtinScrub ? { ...o, label: "Off" } : o));
      const current = host ? host.schedules[kind] : options[0].id;
      const select = h("select", { class: "sel", "aria-label": def.label, disabled: !host },
        options.map((o) => h("option", { value: o.id, text: o.label, selected: o.id === current })));
      select.addEventListener("change", () => ctx.act(`Updating ${def.label.toLowerCase()} schedule`, async () => {
        await setSchedule(kind, select.value);
        return "Schedule saved";
      }));
      return h("div", { class: "line" }, h("div", {}, def.label, h("div", { class: "sub", text: def.sub })), select);
    }),
    h("div", { style: { marginTop: "8px", textAlign: "right" } },
      info("Each schedule is a systemd timer (zfs-dashboard-scrub, -smart-short, -smart-long). Results appear on the Drives page.", "systemctl list-timers 'zfs-dashboard-*'")));
}

const COMPRESSION = ["lz4", "zstd", "off"];

function poolOptions(model, ctx) {
  const pools = model.dataPools;
  if (!pools.length) return null;
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: "Pools" })),
    pools.map((p) => {
      const rootDs = model.datasets.find((d) => d.name === p.name);
      const comp = rootDs ? String(rootDs.compression || "") : "";
      const compSelect = h("select", { class: "sel", "aria-label": `Compression for new datasets in ${p.name}` },
        [...new Set([comp, ...COMPRESSION].filter(Boolean))].map((c) => h("option", { value: c, text: c === "lz4" ? "LZ4 · fast" : c === "zstd" ? "ZSTD · smaller" : c === "off" ? "Off" : c, selected: c === comp })));
      compSelect.addEventListener("change", () => ctx.act(`Setting ${p.name} compression`, () => setDefaultCompression(p.name, compSelect.value)));
      const sw = h("button", {
        class: "btn sm", type: "button", role: "switch", "aria-checked": p.autoexpand ? "true" : "false",
        text: p.autoexpand ? "On" : "Off",
        onclick: () => ctx.act(`Turning ${p.autoexpand ? "off" : "on"} auto-grow for ${p.name}`, () => setAutoexpand(p.name, !p.autoexpand)),
      });
      return h("div", {},
        pools.length > 1 ? h("h3", { class: "section-label mono", style: { marginTop: "6px" }, text: p.name }) : null,
        h("div", { class: "line" }, h("div", {}, "Grow when bigger drives are added", h("div", { class: "sub", text: "Uses the extra space once every drive in a mirror is larger" })), sw),
        h("div", { class: "line" }, h("div", {}, "Compression for new datasets", h("div", { class: "sub", text: "Datasets that set their own keep it" })), compSelect));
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
      h("div", { style: { display: "flex", gap: "8px" } }, toggle, copyButton(all(), "Copy all"))),
    h("div", { class: "muted small", style: { marginBottom: "8px" }, text: `${entries.length} commands · ${failed ? `${failed} failed` : "all OK"}. Copy all and paste it into a chat if something looks wrong.` }),
    errors.length ? h("div", { class: "error", style: { marginBottom: "10px" }, text: errors.map(([k, v]) => `${k}: ${v}`).join("\n") }) : null,
    listEl);
}

function pretty(v) {
  if (typeof v !== "string") return JSON.stringify(v, null, 2);
  try { return JSON.stringify(JSON.parse(v), null, 2); } catch { return v; }
}
