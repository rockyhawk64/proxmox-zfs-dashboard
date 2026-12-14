// Settings (phase 1: read-only): what the dashboard is connected to, ZFS cache memory, and raw diagnostics.

import { h, bytesIEC, pct, bar, rawLog, copyButton } from "../util.js";

export function renderSettings(model, ctx) {
  return [h("div", { class: "settings-grid" },
    connected(model),
    cache(model.memory),
    diagnostics(model, ctx))];
}

function statusLine(name, sub, status, level = "ok") {
  return h("div", { class: "line" },
    h("div", { class: "line-left" },
      h("span", { class: `status-dot ${level === "ok" ? "" : level}`.trim() }),
      h("div", {}, name, h("div", { class: "sub", text: sub }))),
    h("span", { class: `status-text ${level === "ok" ? "" : level}`.trim(), text: status }));
}

function connected(model) {
  const { pve, pools, samba, nfs } = model;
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
    statusLine(h("span", {}, "NFS server ", h("span", { class: "muted small", text: "optional" })),
      nfs && nfs.installed ? "nfs-kernel-server on the host" : "To enable: apt install nfs-kernel-server",
      nfs && nfs.active ? "Running" : nfs && nfs.installed ? "Installed, stopped" : "Not installed",
      nfs && nfs.active ? "ok" : "idle"));
}

function cache(mem) {
  if (!mem) return h("section", { class: "card" }, h("h2", { text: "Memory for ZFS cache" }), h("div", { class: "empty", text: "Couldn't read memory stats" }));
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: "Memory for ZFS cache" })),
    h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "12px", flexWrap: "wrap" } },
      h("span", { style: { fontSize: "24px", fontWeight: "700" } }, bytesIEC(mem.arcSize), " ", h("span", { class: "muted", style: { fontSize: "14px", fontWeight: "500" }, text: `of ${bytesIEC(mem.arcMax)} limit` })),
      h("span", { class: "muted small", text: mem.hitRate === null ? "" : `${Math.round(mem.hitRate)}% of reads from cache` })),
    h("div", { style: { margin: "10px 0 6px" } }, bar(pct(mem.arcSize, mem.arcMax))),
    h("div", { class: "muted small", text: `Host has ${bytesIEC(mem.total)} RAM · ${bytesIEC(mem.available)} available` }),
    h("div", { class: `hint ${mem.advice.level === "ok" ? "" : mem.advice.level}`.trim() },
      h("span", { class: `status-dot ${mem.advice.level === "ok" ? "" : mem.advice.level === "info" ? "idle" : "warn"}`.trim() }),
      h("div", {}, h("b", { text: mem.advice.title }), " ", mem.advice.text)),
    h("div", { class: "muted small", style: { marginTop: "8px" }, text: "Suggests more when under 85% of reads hit the cache and RAM is free, or less when under 10% of RAM is free. Changing the limit arrives in phase 2." }));
}

function diagnostics(model, ctx) {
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
