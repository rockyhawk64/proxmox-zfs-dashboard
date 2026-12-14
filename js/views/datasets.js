// Datasets: every dataset in the selected pool, its settings (editable), what uses it,
// how to connect, and creating new ones. Deleting is shown as a command, never run.

import { h, bytesIEC, pct, bar, info, copyButton, num } from "../util.js";
import { createDataset, setProp, inheritProp } from "../data/zfs.js";

let sambaId = null;
const COLORS = ["#3B7BFF", "#A78BFA", "#34D3C5", "#F5B97A", "#C7A6FF", "#6EE0D4", "#F2A93B"];
const GiB = 2 ** 30;

export function renderDatasets(model, ctx) {
  const pool = ctx.pool;
  sambaId = model.samba && model.samba.container ? model.samba.container.id : null;
  if (!pool) return [h("section", { class: "card empty", text: "No data pool found." })];
  const list = model.datasets.filter((d) => d.pool === pool.name);
  const selected = list.find((d) => d.name === ctx.state.dataset) || list.find((d) => d.depth > 0) || list[0];

  return [h("div", { class: "row" },
    h("div", { class: "col-main" },
      table(list, selected, ctx),
      ctx.state.newDataset ? newForm(list, pool, ctx) : null),
    selected ? detail(selected, list, model, ctx) : null)];
}

function table(list, selected, ctx) {
  const root = list.find((d) => d.depth === 0);
  const children = list.filter((d) => d.depth > 0);
  const row = (d, i) => h("tr", {
    class: [d === selected ? "sel" : "", d.depth === 0 ? "root" : ""].join(" ").trim(),
    onclick: () => ctx.set({ dataset: d.name }),
    tabindex: "0",
    onkeydown: (e) => { if (e.key === "Enter") ctx.set({ dataset: d.name }); },
  },
  h("th", { scope: "row" },
    d.depth === 0 ? h("span", { class: "mono", text: d.name }) : [
      h("span", { class: "indent", style: { width: `${(d.depth - 1) * 18 + 14}px` } }),
      h("span", { class: "swatch", style: { background: COLORS[i % COLORS.length] } }),
      d.name.split("/").pop()]),
  h("td", { text: usedText(d) }),
  h("td", { class: "muted", text: d.depth === 0 && !d.snapshots ? "" : String(d.snapshots) }),
  h("td", {}, d.depth === 0 ? null : h("div", { class: "tags" }, usedByTags(d))));

  return h("section", { class: "card", style: { padding: "6px 4px" } },
    h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {},
          h("th", { scope: "col", style: { width: "34%" }, text: "Dataset" }),
          h("th", { scope: "col", style: { width: "18%" }, text: "Used" }),
          h("th", { scope: "col", style: { width: "12%" }, text: "Snapshots" }),
          h("th", { scope: "col", style: { width: "36%" } },
            h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center" } }, "Used by",
              h("button", { class: "btn sm", type: "button", text: "New dataset", onclick: (e) => { e.stopPropagation(); ctx.set({ newDataset: true }); } }))))),
        h("tbody", {}, root ? row(root, 0) : null, children.map((d, i) => row(d, i))))),
    !children.length ? h("div", { class: "empty", text: "No datasets yet. Datasets are folders with their own settings, snapshots and sharing." }) : null);
}

function usedText(d) {
  return Number.isFinite(d.quota) && d.quota > 0 ? `${bytesIEC(d.used)} of ${bytesIEC(d.quota)}` : bytesIEC(d.used);
}

function usedByTags(d) {
  const u = d.usedBy || {};
  const tags = [];
  if ((u.smb || []).length) tags.push(h("span", { class: "pill info", text: "SMB" }));
  if (u.nfs) tags.push(h("span", { class: "pill info", text: "NFS" }));
  for (const s of u.storage || []) tags.push(h("span", { class: "pill neutral", text: "Proxmox backups" }));
  for (const c of u.containers || []) if (c.ct.id !== sambaId) tags.push(h("span", { class: "pill neutral", text: c.ct.name }));
  return tags.length ? tags : h("span", { class: "muted small", text: "—" });
}

// ---------- New dataset ----------

const PURPOSE = [
  { id: "general", label: "General files", recordsize: null },
  { id: "media", label: "Large files like video and photos", recordsize: "1M" },
];
const COMPRESSION = [
  { id: "", label: "Same as the pool" },
  { id: "lz4", label: "LZ4 (fast)" },
  { id: "zstd", label: "ZSTD (smaller)" },
  { id: "off", label: "Off" },
];

function newForm(list, pool, ctx) {
  const name = h("input", { class: "input", type: "text", placeholder: "e.g. documents", "aria-label": "Name", autocomplete: "off" });
  const parent = h("select", { class: "sel", "aria-label": "Inside" },
    list.map((d) => h("option", { value: d.name, text: d.depth === 0 ? `${d.name} (top level)` : d.name })));
  const purpose = h("select", { class: "sel", "aria-label": "Good for" }, PURPOSE.map((p) => h("option", { value: p.id, text: p.label })));
  const comp = h("select", { class: "sel", "aria-label": "Compression" }, COMPRESSION.map((c) => h("option", { value: c.id, text: c.label })));
  const limit = h("input", { class: "input", type: "number", min: "1", step: "1", placeholder: "No limit", "aria-label": "Space limit in GiB", style: { width: "120px" } });
  const full = h("div", { class: "mono muted small" });
  const update = () => { full.textContent = name.value.trim() ? `${parent.value}/${name.value.trim()}` : ""; };
  name.addEventListener("input", update);
  parent.addEventListener("change", update);

  const field = (label, control) => h("label", { class: "field" }, h("span", { text: label }), control);
  const create = () => {
    const n = name.value.trim();
    ctx.act(`Creating ${n || "dataset"}`, async () => {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(n)) throw new Error("Use letters, numbers, dots, dashes or underscores, with no spaces");
      const full = `${parent.value}/${n}`;
      if (list.some((d) => d.name === full)) throw new Error(`${full} already exists`);
      const gib = num(limit.value);
      await createDataset(full, {
        recordsize: PURPOSE.find((p) => p.id === purpose.value).recordsize,
        compression: comp.value || null,
        quota: Number.isFinite(gib) && gib > 0 ? `${Math.round(gib)}G` : null,
      });
      ctx.set({ newDataset: false, dataset: full });
      return `Created ${full}`;
    });
  };
  setTimeout(() => name.focus(), 0);
  return h("section", { class: "card", style: { padding: "22px" } },
    h("div", { class: "card-head" }, h("h2", { text: `New dataset in ${pool.name}` })),
    h("div", { class: "form-grid" },
      field("Name", name), field("Inside", parent), field("Good for", purpose), field("Compression", comp), field("Space limit (GiB)", limit)),
    h("div", { style: { display: "flex", gap: "8px", alignItems: "center", marginTop: "16px", flexWrap: "wrap" } },
      h("button", { class: "btn primary", type: "button", text: "Create", onclick: create }),
      h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => ctx.set({ newDataset: false }) }),
      full));
}

// ---------- Detail ----------

function ratio(r) {
  const n = num(r);
  return Number.isFinite(n) ? `${n.toFixed(2)}×` : String(r);
}

function detail(d, list, model, ctx) {
  const total = d.used + (Number.isFinite(d.available) ? d.available : 0);
  const shortName = d.depth === 0 ? d.name : d.name.split("/").slice(1).join("/");
  return h("aside", { class: "card col-side", style: { gap: "18px", padding: "22px" } },
    h("div", {},
      h("h2", { style: { fontSize: "20px" }, text: shortName }),
      h("div", { class: "mono muted small", style: { marginTop: "4px" }, text: d.mountpoint || "" })),
    h("div", {},
      bar(pct(d.used, total)),
      h("div", { style: { display: "flex", justifyContent: "space-between", marginTop: "6px" } },
        h("span", { class: "muted small", text: `${usedText(d)} used` }),
        h("span", { class: "muted small", text: `${bytesIEC(d.available)} free` }))),

    h("div", {},
      h("h3", { class: "section-label", text: "Settings" }),
      settings(d, list, ctx)),

    d.depth === 0 ? null : h("div", {},
      h("h3", { class: "section-label", text: "Used by" }),
      usedByDetail(d)),

    connect(d, model),
    d.depth === 0 ? null : remove(d, list));
}

function settings(d, list, ctx) {
  const row = (label, control, help) => h("div", { class: "fact", style: { alignItems: "center" } },
    h("span", { text: label }),
    h("span", { style: { display: "flex", alignItems: "center", gap: "10px", justifyContent: "flex-end" } }, control, help ? info(help) : null));
  const select = (label, options, value, onChange) => {
    const el = h("select", { class: "sel", "aria-label": label }, options.map(([v, t]) => h("option", { value: v, text: t, selected: v === value })));
    el.addEventListener("change", () => onChange(el.value));
    return el;
  };
  const change = (label, fn) => ctx.act(`Changing ${label.toLowerCase()} on ${d.name.split("/").pop()}`, fn);

  const compLocal = d.depth === 0 || d.local.has("compression");
  const parentDs = list.find((x) => x.name === d.name.slice(0, d.name.lastIndexOf("/")));
  const parentComp = parentDs ? parentDs.compression : "";
  const comp = select("Compression",
    [...(d.depth > 0 ? [["inherit", `Inherit (${parentComp})`]] : []), ["lz4", "LZ4"], ["zstd", "ZSTD"], ["off", "Off"],
      ...(["lz4", "zstd", "off"].includes(d.compression) ? [] : [[d.compression, d.compression]])],
    compLocal ? d.compression : "inherit",
    (v) => change("Compression", () => (v === "inherit" ? inheritProp(d.name, "compression") : setProp(d.name, "compression", v))));

  const rs = bytesIEC(d.recordsize);
  const record = select("Record size",
    [["131072", "128 KiB"], ["1048576", "1 MiB"], ...([131072, 1048576].includes(d.recordsize) ? [] : [[String(d.recordsize), rs]])],
    String(d.recordsize),
    (v) => change("Record size", () => setProp(d.name, "recordsize", v)));

  const atime = select("Track access times", [["off", "Off"], ["on", "On"]], d.atime === "on" ? "on" : "off",
    (v) => change("Access times", () => setProp(d.name, "atime", v)));

  const hasQuota = Number.isFinite(d.quota) && d.quota > 0;
  const quotaInput = h("input", { class: "input", type: "number", min: "1", step: "1", placeholder: "None", value: hasQuota ? String(Math.round(d.quota / GiB)) : "", "aria-label": "Space limit in GiB", style: { width: "90px" } });
  quotaInput.addEventListener("change", () => {
    const gib = num(quotaInput.value);
    change("Space limit", () => setProp(d.name, "quota", Number.isFinite(gib) && gib > 0 ? `${Math.round(gib)}G` : "none"));
  });

  const acl = String(d.acltype || "off");
  const perm = acl === "off" ? "Unix" : /posix/.test(acl) ? "Unix with ACLs" : acl === "nfsv4" ? "NFSv4" : acl;

  return h("div", { class: "facts" },
    row("Compression", h("span", { style: { display: "flex", gap: "8px", alignItems: "center" } }, comp, d.compressratio ? h("span", { class: "muted small", text: ratio(d.compressratio) }) : null),
      "Shrinks data as it's written. LZ4 is fast and nearly free. Photos and video are already compressed and barely shrink. Applies to new writes."),
    row("Record size", record, "The largest block ZFS writes. 1 MiB suits big files like media. 128 KiB is the general default. Applies to new writes."),
    row("Track access times", atime, "Records every time a file is read. Off avoids extra writes."),
    row("Space limit (GiB)", quotaInput, "The most this dataset, and anything inside it, can use. Leave empty for no limit."),
    row("Case sensitive", h("span", { text: d.casesensitivity === "insensitive" ? "No" : d.casesensitivity === "mixed" ? "Mixed" : "Yes" }), "Whether Photo.jpg and photo.jpg can both exist. Fixed when the dataset is created."),
    row("Permissions", acl === "nfsv4" ? h("span", { class: "pill warn", text: perm }) : h("span", { text: perm }),
      acl === "nfsv4" ? null : "How file permissions are stored. Unix works with Samba and containers."),
    acl === "nfsv4" ? h("div", { class: "muted small", style: { display: "flex", gap: "8px", alignItems: "center", paddingTop: "8px" } },
      "NFSv4 permissions come from TrueNAS and don't work on Proxmox.",
      info("Switch to Unix permissions with ACLs. Existing files keep their owners.", `zfs set acltype=posixacl xattr=sa ${d.name}`)) : null);
}

function usedByDetail(d) {
  const u = d.usedBy;
  const items = [];
  for (const s of u.smb) items.push(h("span", { class: "pill info", text: `SMB share ${s.name}` }));
  if (u.nfs) items.push(h("span", { class: "pill info", text: "NFS" }));
  for (const s of u.storage) items.push(h("span", { class: "pill neutral", text: `Proxmox backups (${s.id})` }));
  for (const c of u.containers) if (c.ct.id !== sambaId) items.push(h("span", { class: "pill neutral", text: `CT ${c.ct.id} ${c.ct.name}` }));
  return items.length ? h("div", { class: "tags" }, items) : h("div", { class: "muted small", text: "Nothing" });
}

function connect(d, model) {
  if (!d.mountpoint || !d.mountpoint.startsWith("/")) return null;
  const blocks = [h("h3", { class: "section-label", text: "How to connect" })];
  const containers = (model.pve && model.pve.containers) || [];
  const base = d.name.split("/").pop();

  if (containers.length) {
    const code = h("span");
    const select = h("select", { class: "sel", "aria-label": "Container" },
      containers.map((ct) => h("option", { value: String(ct.id), text: `${ct.id} ${ct.name}` })));
    const wrap = h("div", { class: "code" }, code, h("span"));
    const update = () => {
      const ct = containers.find((c) => String(c.id) === select.value) || containers[0];
      let mp = 0;
      while (ct.usedMp.has(mp)) mp++;
      code.textContent = `pct set ${ct.id} -mp${mp} ${d.mountpoint},mp=/mnt/${base}`;
      wrap.replaceChild(copyButton(code.textContent), wrap.lastChild);
    };
    select.addEventListener("change", update);
    blocks.push(h("div", { class: "connect-label", style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" } },
      "A container on this server", select), wrap);
    update();
  }

  const samba = model.samba;
  for (const s of d.usedBy.smb) {
    const path = `\\\\${(samba && samba.ip) || "server"}\\${s.name}`;
    blocks.push(h("div", { class: "connect-label", text: "Windows, Mac or phone" }), h("div", { class: "code" }, h("span", { text: path }), copyButton(path)));
  }
  if (d.usedBy.nfs && model.pve && model.pve.ip) {
    const line = `mount -t nfs ${model.pve.ip}:${d.mountpoint} /mnt/${base}`;
    blocks.push(h("div", { class: "connect-label", text: "Linux PC or VM (NFS)" }), h("div", { class: "code" }, h("span", { text: line }), copyButton(line)));
  }
  return h("div", { style: { display: "flex", flexDirection: "column", gap: "10px" } }, blocks);
}

function remove(d, list) {
  const u = d.usedBy;
  const users = [...u.smb.map((s) => `SMB share ${s.name}`), ...(u.nfs ? ["NFS"] : []), ...u.storage.map((s) => `Proxmox backups (${s.id})`), ...u.containers.filter((c) => c.ct.id !== sambaId).map((c) => `CT ${c.ct.id} ${c.ct.name}`)];
  const inside = list.filter((x) => x.name.startsWith(`${d.name}/`)).length;
  const text = users.length
    ? `Still used by ${users.join(", ")}. Stop using it there first.`
    : `Deletes ${d.name}${inside ? `, the ${inside} dataset${inside === 1 ? "" : "s"} inside it` : ""}, all files and all snapshots. This can't be undone. Run it yourself in the Proxmox Shell:`;
  return h("div", { class: "line", style: { borderTop: "1px solid var(--line)", borderBottom: "none" } },
    h("span", { class: "muted", text: "Delete this dataset" }),
    info(text, users.length ? null : `zfs destroy -r ${d.name}`));
}
