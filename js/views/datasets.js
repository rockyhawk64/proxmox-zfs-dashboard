// Datasets: every dataset in the selected pool, its settings (editable), what uses it,
// how to connect, and creating new ones. Deleting is shown as a command, never run.

import { fillClass, h, bytesIEC, pct, bar, info, copyButton, num, icon, linkButton, modal, field } from "../util.js";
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
    h("div", { class: "col-main" }, table(list, selected, pool, ctx)),
    selected ? detail(selected, list, model, ctx) : null)];
}

function table(list, selected, pool, ctx) {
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
  h("td", { class: quotaFull(d) ? "warn-text" : "", text: bytesIEC(d.used) }),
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
              h("button", { class: "btn sm primary", type: "button", onclick: (e) => { e.stopPropagation(); newDialog(list, pool, ctx); } }, icon("plus"), "New dataset"))))),
        h("tbody", {}, root ? row(root, 0) : null, children.map((d, i) => row(d, i))))),
    !children.length ? h("div", { class: "empty", text: "No datasets yet. Datasets are folders with their own settings, snapshots and sharing." }) : null);
}

function quotaFull(d) {
  return Number.isFinite(d.quota) && d.quota > 0 && d.used >= d.quota * 0.9;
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
  return tags.length ? tags : h("span", { class: "muted small", text: "Nothing" });
}

// ---------- New dataset ----------

const RECORD = [
  { id: "131072", label: "General files", hint: "128 KiB records, the ZFS default" },
  { id: "1048576", label: "Large files: video, photos, disk images", hint: "1 MiB records, faster for big files read start to finish" },
];
const COMPRESSION = [["", "Same as parent"], ["lz4", "LZ4 (fast)"], ["zstd", "ZSTD (smaller)"], ["off", "Off"]];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

function nameProblem(n, parent, list) {
  if (!n) return "Enter a name";
  if (n.includes("/")) return "Use Inside to put it in another dataset. Names can't contain /";
  if (/\s/.test(n)) return "Names can't contain spaces";
  if (!NAME_RE.test(n)) return "Use letters, numbers, dots, dashes, underscores or colons, starting with a letter or number";
  const full = `${parent}/${n}`;
  if (full.length > 200) return "That name is too long";
  if (list.some((d) => d.name === full)) return `${full} already exists`;
  return null;
}

function newDialog(list, pool, ctx) {
  const name = h("input", { class: "input", type: "text", placeholder: "e.g. documents", "aria-label": "Name", autocomplete: "off" });
  const parent = h("select", { class: "sel", "aria-label": "Inside" },
    list.map((d) => h("option", { value: d.name, text: d.depth === 0 ? `${d.name} (top level)` : d.name })));
  const record = h("select", { class: "sel", "aria-label": "Optimised for" }, RECORD.map((r) => h("option", { value: r.id, text: r.label })));
  const recordHint = h("span", { class: "field-hint", text: RECORD[0].hint });
  record.addEventListener("change", () => { recordHint.textContent = RECORD.find((r) => r.id === record.value).hint; });
  const comp = h("select", { class: "sel", "aria-label": "Compression" }, COMPRESSION.map(([v, t]) => h("option", { value: v, text: t })));
  const limit = h("input", { class: "input", type: "number", min: "1", step: "1", placeholder: "No limit", "aria-label": "Space limit in GiB" });
  const preview = h("span", { class: "field-hint mono" });
  const check = () => {
    const n = name.value.trim();
    const p = n ? nameProblem(n, parent.value, list) : null;
    preview.textContent = p || (n ? `${parent.value}/${n}` : "");
    preview.classList.toggle("bad-text", Boolean(p));
  };
  name.addEventListener("input", check);
  parent.addEventListener("change", check);

  modal({
    title: `New dataset in ${pool.name}`,
    confirmLabel: "Create",
    body: [
      field("Name", name), preview,
      field("Inside", parent),
      h("label", { class: "field" }, h("span", { class: "field-label", text: "Optimised for" }), record, recordHint),
      field("Compression", comp),
      field("Space limit (GiB)", limit, "Leave empty for no limit. Can be changed later."),
    ],
    onConfirm: () => {
      const n = name.value.trim();
      const problem = nameProblem(n, parent.value, list);
      if (problem) return problem;
      const gib = num(limit.value);
      if (limit.value && !(gib > 0)) return "Space limit must be a number of GiB, or empty";
      const full = `${parent.value}/${n}`;
      ctx.act(`Creating ${full}`, async () => {
        await createDataset(full, {
          recordsize: record.value === "131072" ? null : record.value,
          compression: comp.value || null,
          quota: gib > 0 ? `${Math.round(gib)}G` : null,
        });
        ctx.set({ dataset: full });
        return `Created ${full}`;
      }, ["datasets", "pools"]);
      return null;
    },
  });
}

// ---------- Detail ----------

// Nearly full: a dataset near its own space limit, or a pool with little room left.
function fullNote(d, total) {
  const p = pct(d.used, total);
  if (p < 80) return null;
  const hasQuota = Number.isFinite(d.quota) && d.quota > 0;
  const text = hasQuota && d.used >= d.quota * 0.8
    ? `${Math.round(p)}% of its space limit is used. Writes fail once it's full. Raise the limit in Edit settings or free up space.`
    : `${Math.round(p)}% of the pool's space is used. ZFS slows down when a pool is over 80% full.`;
  return h("div", { class: `small ${p >= 90 ? "bad-text" : "warn-text"}`, style: { marginTop: "8px" }, text });
}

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
      bar(pct(d.used, total), fillClass(pct(d.used, total))),
      h("div", { style: { display: "flex", justifyContent: "space-between", marginTop: "6px" } },
        h("span", { class: "muted small", text: `${usedText(d)} used` }),
        h("span", { class: "muted small", text: `${bytesIEC(d.available)} free` })),
      fullNote(d, total)),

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
  const row = (label, value, help) => h("div", { class: "fact", style: { alignItems: "center" } },
    h("span", { text: label }),
    h("span", { style: { display: "flex", alignItems: "center", gap: "10px", justifyContent: "flex-end" } }, value, help ? info(help) : null));
  const compLocal = d.depth === 0 || d.local.has("compression");
  const acl = String(d.acltype || "off");
  const perm = acl === "off" ? "Unix" : /posix/.test(acl) ? "Unix with ACLs" : acl === "nfsv4" ? "NFSv4" : acl;
  const hasQuota = Number.isFinite(d.quota) && d.quota > 0;

  return h("div", { class: "facts" },
    row("Compression", h("span", {}, compName(d.compression), compLocal ? null : h("span", { class: "muted", text: " (inherited)" }),
      d.compressratio && num(d.compressratio) > 1.005 ? h("span", { class: "muted", text: `, ${ratio(d.compressratio)} smaller` }) : null),
    "Shrinks data as it's written. LZ4 is fast and nearly free. Photos and video are already compressed and barely shrink."),
    row("Record size", bytesIEC(d.recordsize), "The largest block ZFS writes. 1 MiB suits big files like media. 128 KiB is the default."),
    row("Track access times", d.atime === "on" ? "On" : "Off", "Records every time a file is read. Off avoids extra writes."),
    row("Space limit", hasQuota ? bytesIEC(d.quota) : "None", "The most this dataset, and anything inside it, can use."),
    row("Case sensitive", d.casesensitivity === "insensitive" ? "No" : d.casesensitivity === "mixed" ? "Mixed" : "Yes", "Whether Photo.jpg and photo.jpg can both exist. Fixed when the dataset is created."),
    row("Permissions", acl === "nfsv4" ? h("span", { class: "pill warn", text: perm }) : perm,
      acl === "nfsv4" ? null : "How file permissions are stored. Unix works with Samba and containers."),
    acl === "nfsv4" ? h("div", { class: "muted small", style: { display: "flex", gap: "8px", alignItems: "center", padding: "8px 0" } },
      "NFSv4 permissions come from TrueNAS and don't work on Proxmox.",
      info("Switch to Unix permissions with ACLs. Existing files keep their owners.", `zfs set acltype=posixacl xattr=sa ${d.name}`)) : null,
    d.encryption && d.encryption !== "off" ? row("Encryption", d.locked ? h("span", { class: "pill warn", text: "Locked" }) : d.encryption.toUpperCase(),
      d.locked ? "The key isn't loaded, so the files can't be read until it is." : "Set when the dataset was created.") : null,
    h("div", { style: { paddingTop: "10px" } }, linkButton("Edit settings", () => editDialog(d, list, ctx))));
}

function compName(c) {
  return { lz4: "LZ4", zstd: "ZSTD", off: "Off", on: "On" }[c] || (c ? String(c).toUpperCase() : "Unknown");
}

function editDialog(d, list, ctx) {
  const compLocal = d.depth === 0 || d.local.has("compression");
  const parentDs = list.find((x) => x.name === d.name.slice(0, d.name.lastIndexOf("/")));
  const compOpts = [...(d.depth > 0 ? [["inherit", `Same as parent (${compName(parentDs ? parentDs.compression : "")})`]] : []), ["lz4", "LZ4 (fast)"], ["zstd", "ZSTD (smaller)"], ["off", "Off"]];
  if (compLocal && !compOpts.some(([v]) => v === d.compression)) compOpts.push([d.compression, compName(d.compression)]);
  const comp = h("select", { class: "sel", "aria-label": "Compression" }, compOpts.map(([v, t]) => h("option", { value: v, text: t, selected: v === (compLocal ? d.compression : "inherit") })));
  const rsOpts = [["131072", "128 KiB (default)"], ["1048576", "1 MiB (large files)"]];
  if (!rsOpts.some(([v]) => Number(v) === d.recordsize)) rsOpts.push([String(d.recordsize), bytesIEC(d.recordsize)]);
  const record = h("select", { class: "sel", "aria-label": "Record size" }, rsOpts.map(([v, t]) => h("option", { value: v, text: t, selected: Number(v) === d.recordsize })));
  const atime = h("select", { class: "sel", "aria-label": "Track access times" }, [["off", "Off"], ["on", "On"]].map(([v, t]) => h("option", { value: v, text: t, selected: v === (d.atime === "on" ? "on" : "off") })));
  const hasQuota = Number.isFinite(d.quota) && d.quota > 0;
  const limit = h("input", { class: "input", type: "number", min: "1", step: "1", placeholder: "No limit", value: hasQuota ? String(Math.round(d.quota / GiB)) : "", "aria-label": "Space limit in GiB" });

  modal({
    title: `Settings for ${d.name.split("/").pop()}`,
    intro: "Compression and record size apply to data written from now on.",
    body: [field("Compression", comp), field("Record size", record), field("Track access times", atime), field("Space limit (GiB)", limit, "Leave empty for no limit")],
    onConfirm: () => {
      const gib = num(limit.value);
      if (limit.value && !(gib > 0)) return "Space limit must be a number of GiB, or empty";
      if (gib > 0 && gib * GiB < d.used) return `${d.name.split("/").pop()} already uses ${bytesIEC(d.used)}, more than that limit`;
      const ops = [];
      const compNow = compLocal ? d.compression : "inherit";
      if (comp.value !== compNow) ops.push(() => (comp.value === "inherit" ? inheritProp(d.name, "compression") : setProp(d.name, "compression", comp.value)));
      if (Number(record.value) !== d.recordsize) ops.push(() => setProp(d.name, "recordsize", record.value));
      if (atime.value !== (d.atime === "on" ? "on" : "off")) ops.push(() => setProp(d.name, "atime", atime.value));
      const quotaNew = gib > 0 ? Math.round(gib) * GiB : 0;
      if (quotaNew !== (hasQuota ? Math.round(d.quota / GiB) * GiB : 0)) ops.push(() => setProp(d.name, "quota", quotaNew ? `${Math.round(gib)}G` : "none"));
      if (ops.length) ctx.act(`Saving settings for ${d.name.split("/").pop()}`, async () => { for (const op of ops) await op(); return "Settings saved"; }, ["datasets"]);
      return null;
    },
  });
}

function usedByDetail(d) {
  const u = d.usedBy;
  const items = [];
  for (const s of u.smb) items.push(h("span", { class: "pill info", text: `SMB share ${s.name}` }));
  if (u.nfs) items.push(h("span", { class: "pill info", text: "NFS" }));
  for (const s of u.storage) items.push(h("span", { class: "pill neutral", text: `Proxmox backups (${s.id})` }));
  for (const c of u.containers) if (c.ct.id !== sambaId) items.push(h("span", { class: "pill neutral", text: `CT ${c.ct.id} ${c.ct.name}` }));
  return items.length ? h("div", { class: "tags" }, items) : h("div", { class: "muted small", text: "Not in use" });
}

function connect(d, model) {
  const label = h("h3", { class: "section-label", text: "How to connect" });
  const note = (text, command) => h("div", { style: { display: "flex", flexDirection: "column", gap: "10px" } }, label,
    h("div", { class: "muted small", style: { display: "flex", gap: "8px", alignItems: "center" } }, text, command ? info("Run in the Proxmox Shell:", command) : null));
  if (d.locked) return note("Locked, so it isn't mounted. Load its key to use it.", `zfs load-key ${d.name}\nzfs mount ${d.name}`);
  if (d.mountpoint === "legacy") return note("Mounted by hand or through /etc/fstab (mount point legacy), so there's no folder to connect to here.");
  if (!d.mountpoint || !d.mountpoint.startsWith("/")) return note("Not mounted (mount point none), so it has no folder. Give it a mount point to use it.", `zfs set mountpoint=/mnt/${d.name} ${d.name}`);
  const blocks = [label];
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

// Deleting removes everything inside too, so anything using a child blocks it as well.
function remove(d, list) {
  const inside = list.filter((x) => x.name.startsWith(`${d.name}/`));
  const users = [d, ...inside].flatMap((x) => {
    const u = x.usedBy;
    const where = x === d ? "" : ` (on ${x.name.slice(d.name.length + 1)})`;
    return [...u.smb.map((s) => `SMB share ${s.name}${where}`), ...(u.nfs ? [`NFS${where}`] : []), ...u.storage.map((s) => `Proxmox backups (${s.id})${where}`),
      ...u.containers.filter((c) => c.ct.id !== sambaId).map((c) => `CT ${c.ct.id} ${c.ct.name}${where}`)];
  });
  const open = () => {
    if (users.length) {
      modal({ title: `Delete ${d.name}`, intro: `It's still used by ${users.join(", ")}. Stop using it there first.`, confirmLabel: "OK", body: [] });
      return;
    }
    const cmd = `zfs destroy -r ${d.name}`;
    modal({
      title: `Delete ${d.name}`,
      intro: `This deletes ${d.name}${inside.length ? ` and the ${inside.length} dataset${inside.length === 1 ? "" : "s"} inside it` : ""}, with all files and snapshots. It can't be undone, so the dashboard doesn't do it. If you're sure, run this in the Proxmox Shell:`,
      confirmLabel: "Done",
      body: [h("div", { class: "code" }, h("span", { text: cmd }), copyButton(cmd))],
    });
  };
  return h("div", { style: { borderTop: "1px solid var(--line)", paddingTop: "14px" } }, linkButton("Delete dataset", open, "danger"));
}
