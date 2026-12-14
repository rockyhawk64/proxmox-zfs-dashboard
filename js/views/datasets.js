// Datasets: every dataset in the selected pool, its settings, what uses it, and how to connect.

import { h, bytesIEC, pct, bar, info, copyButton, num } from "../util.js";

let sambaId = null;
const COLORS = ["#3B7BFF", "#A78BFA", "#34D3C5", "#F5B97A", "#C7A6FF", "#6EE0D4", "#F2A93B"];

export function renderDatasets(model, ctx) {
  const pool = ctx.pool;
  sambaId = model.samba && model.samba.container ? model.samba.container.id : null;
  if (!pool) return [h("section", { class: "card empty", text: "No data pool found." })];
  const list = model.datasets.filter((d) => d.pool === pool.name);
  let selected = list.find((d) => d.name === ctx.state.dataset) || list.find((d) => d.depth > 0) || list[0];

  return [h("div", { class: "row" },
    h("div", { class: "col-main" }, table(list, selected, ctx)),
    selected ? detail(selected, model, ctx) : null)];
}

function table(list, selected, ctx) {
  return h("section", { class: "card", style: { padding: "6px 4px" } },
    h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {},
          h("th", { scope: "col", style: { width: "30%" }, text: "Dataset" }),
          h("th", { scope: "col", style: { width: "18%" }, text: "Used" }),
          h("th", { scope: "col", style: { width: "12%" }, text: "Snapshots" }),
          h("th", { scope: "col", style: { width: "40%" }, text: "Used by" }))),
        h("tbody", {}, list.map((d, i) => h("tr", {
          class: d === selected ? "sel" : "",
          onclick: () => ctx.set({ dataset: d.name }),
          tabindex: "0",
          onkeydown: (e) => { if (e.key === "Enter") ctx.set({ dataset: d.name }); },
        },
        h("th", { scope: "row" },
          h("span", { class: "indent", style: { width: `${Math.max(0, d.depth - 1) * 18}px` } }),
          h("span", { class: "swatch", style: { background: d.depth === 0 ? "#6F7889" : COLORS[i % COLORS.length] } }),
          d.depth === 0 ? d.name : d.name.split("/").pop()),
        h("td", { text: usedText(d) }),
        h("td", { class: "muted", text: String(d.snapshots) }),
        h("td", {}, h("div", { class: "tags" }, usedByTags(d)))))))));
}

function usedText(d) {
  return Number.isFinite(d.quota) && d.quota > 0 ? `${bytesIEC(d.used)} of ${bytesIEC(d.quota)}` : bytesIEC(d.used);
}

function usedByTags(d) {
  const u = d.usedBy || {};
  const tags = [];
  if ((u.smb || []).length) tags.push(h("span", { class: "pill info", text: "SMB" }));
  if (u.nfs) tags.push(h("span", { class: "pill info", text: "NFS" }));
  for (const s of u.storage || []) tags.push(h("span", { class: "pill neutral", text: `Proxmox backups · ${s.id}` }));
  for (const c of u.containers || []) if (c.ct.id !== sambaId) tags.push(h("span", { class: "pill neutral", text: c.ct.name }));
  return tags.length ? tags : h("span", { class: "muted small", text: "—" });
}

const PROPS = [
  ["compression", "Compression", (d) => `${d.compression || "—"}${d.compressratio ? ` · ${ratio(d.compressratio)}` : ""}`,
    "Shrinks data as it's written. LZ4 is fast and nearly free; already-compressed files like photos and video barely shrink."],
  ["recordsize", "Record size", (d) => bytesIEC(d.recordsize),
    "The largest block ZFS writes. 1 MiB suits big files like media; 128 KiB is the general default."],
  ["atime", "Track access times", (d) => (d.atime === "on" ? "On" : "Off"),
    "Records every time a file is read. Off avoids extra writes and is usually best."],
  ["quota", "Space limit", (d) => (Number.isFinite(d.quota) && d.quota > 0 ? bytesIEC(d.quota) : "None"),
    "The most this dataset (and anything inside it) can use."],
  ["casesensitivity", "Case sensitive", (d) => (d.casesensitivity === "sensitive" ? "Yes" : d.casesensitivity === "insensitive" ? "No" : d.casesensitivity || "—"),
    "Whether Photo.jpg and photo.jpg can both exist. Fixed when the dataset is created."],
  ["acltype", "Permission type", (d) => d.acltype || "—",
    "posix works with Samba on Proxmox. nfsv4 is TrueNAS-only and needs resetting to posix after an import."],
];

function ratio(r) {
  const n = num(r);
  return Number.isFinite(n) ? `${n.toFixed(2)}×` : String(r);
}

function detail(d, model, ctx) {
  const total = d.used + (Number.isFinite(d.available) ? d.available : 0);
  return h("aside", { class: "card col-side", style: { gap: "18px", padding: "22px" } },
    h("div", {},
      h("h2", { style: { fontSize: "20px" }, text: d.depth === 0 ? d.name : d.name.split("/").slice(1).join("/") }),
      h("div", { class: "mono muted small", style: { marginTop: "4px" }, text: d.mountpoint || "" })),
    h("div", {},
      bar(pct(d.used, total)),
      h("div", { class: "muted small", style: { marginTop: "6px" }, text: `${usedText(d)} · ${bytesIEC(d.available)} free · ${d.snapshots} snapshot${d.snapshots === 1 ? "" : "s"}` })),

    h("div", {},
      h("h3", { class: "section-label", text: "Settings" }),
      h("div", { class: "facts" }, PROPS.map(([key, label, fmt, help]) => h("div", { class: "fact", style: { alignItems: "center" } },
        h("span", { text: label }),
        h("span", { style: { display: "flex", alignItems: "center", gap: "10px", justifyContent: "flex-end" } },
          fmt(d), info(help, `zfs get ${key} ${d.name}`)))))),

    h("div", {},
      h("h3", { class: "section-label", text: "Used by" }),
      usedByDetail(d)),

    connect(d, model));
}

function usedByDetail(d) {
  const u = d.usedBy;
  const items = [];
  for (const s of u.smb) items.push(h("span", { class: "pill info", text: `SMB · ${s.name}${s.readOnly ? " (read only)" : ""}` }));
  if (u.nfs) items.push(h("span", { class: "pill info", text: `NFS · ${d.sharenfs === "on" ? "everyone" : d.sharenfs}` }));
  for (const s of u.storage) items.push(h("span", { class: "pill neutral", text: `Proxmox backup storage · ${s.id}` }));
  for (const c of u.containers) items.push(h("span", { class: "pill neutral", text: `${c.ct.id} ${c.ct.name} → ${c.mount.target}` }));
  return items.length ? h("div", { class: "tags" }, items) : h("div", { class: "muted small", text: "Nothing yet" });
}

function connect(d, model) {
  if (!d.mountpoint || !d.mountpoint.startsWith("/")) return null;
  const blocks = [h("h3", { class: "section-label", text: "How to connect" })];
  const containers = (model.pve && model.pve.containers) || [];
  const base = d.name.split("/").pop();

  if (containers.length) {
    const code = h("span");
    const select = h("select", { class: "sel", "aria-label": "Container" },
      containers.map((ct) => h("option", { value: String(ct.id), text: `${ct.id} · ${ct.name}` })));
    const update = () => {
      const ct = containers.find((c) => String(c.id) === select.value) || containers[0];
      let mp = 0;
      while (ct.usedMp.has(mp)) mp++;
      code.textContent = `pct set ${ct.id} -mp${mp} ${d.mountpoint},mp=/mnt/${base}`;
      wrap.replaceChild(copyButton(code.textContent), wrap.lastChild);
    };
    const wrap = h("div", { class: "code" }, code, h("span"));
    select.addEventListener("change", update);
    blocks.push(h("div", { class: "connect-label", style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" } },
      "A container on this server", select), wrap);
    update();
  }

  const samba = model.samba && model.samba.container;
  for (const s of d.usedBy.smb) {
    const path = `\\\\${samba ? samba.name : "server"}\\${s.name}`;
    blocks.push(h("div", { class: "connect-label", text: "Windows, Mac or phone" }), h("div", { class: "code" }, h("span", { text: path }), copyButton(path)));
  }
  if (d.usedBy.nfs && model.pve && model.pve.ip) {
    const line = `${model.pve.ip}:${d.mountpoint}`;
    blocks.push(h("div", { class: "connect-label", text: "Linux PC or VM (NFS)" }), h("div", { class: "code" }, h("span", { text: line }), copyButton(line)));
  }
  return h("div", { style: { display: "flex", flexDirection: "column", gap: "10px" } }, blocks);
}
