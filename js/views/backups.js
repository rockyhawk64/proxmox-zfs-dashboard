// Backups: a USB drive with dated full copies, and Proxmox's container/VM backup jobs.
// Deleting backups is shown as a command, never run.

import { h, bytesIEC, bytesSI, pct, bar, fillClass, info, shortModel, icon, iconButton, linkButton, modal, field, copyButton } from "../util.js";
import { openDrive, setUpDrive, ejectDrive, startUsbBackup, startVerify, startRestore, listBackupDir, folderDate, JOB_SCHEDULES, KEEP_OPTIONS, scheduleLabel, keepLabel, brokenJobs, addJob, deleteJob, updateJob, runJobNow, jobGuests } from "../data/backups.js";
import { saveConfig } from "../data/config.js";

const USB = ["disks", "usb"];
const PVE = ["pve", "pveBackups"];

export function renderBackups(model, ctx) {
  return [usbCard(model, ctx), pveCard(model, ctx)];
}

export function backupsRunning(model) {
  return Boolean(model && ((model.usb && model.usb.running) || (model.pveBackups && model.pveBackups.running)));
}

function cardHead(title, sub, ...right) {
  return h("div", { class: "card-head" },
    h("div", {}, h("h2", { text: title }), h("div", { class: "muted small", style: { marginTop: "4px" }, text: sub })),
    h("div", { style: { display: "flex", gap: "10px", alignItems: "center" } }, right));
}

function commandDialog(title, intro, command) {
  modal({ title, intro, confirmLabel: "Done", body: [h("div", { class: "code" }, h("span", { text: command, style: { whiteSpace: "pre-wrap" } }), copyButton(command))] });
}

// ---------- USB ----------

function usbCard(model, ctx) {
  const usb = model.usb;
  const head = cardHead("USB backups", "Dated copies on a removable drive, kept away from the server",
    info([
      "Each backup is a dated folder holding a complete copy of the datasets you choose.",
      [
        "Files that haven't changed are stored once and shared with the previous backup, so each new backup only uses space for what changed.",
        "Deleting a backup never affects the others.",
        "Datasets are copied from a snapshot, so files changing during a backup are copied consistently.",
        "Check re-reads a backup and compares every file with the checksum saved when it was made.",
        "Restore copies a folder or file into a new folder in a dataset. Nothing already there is changed.",
      ],
    ], null));
  if (!usb) return h("section", { class: "card" }, head, h("div", { class: "error", text: "Couldn't read USB drives. Settings has the details." }));
  if (!usb.drives.length) return h("section", { class: "card" }, head, h("div", { class: "empty", text: "No USB drive connected." }));
  return h("section", { class: "card" }, head, usb.drives.map((d) => usbDrive(d, usb, model, ctx)));
}

function formatCommands(d) {
  const dev = d.disk.path;
  const part = /\d$/.test(dev) ? `${dev}p1` : `${dev}1`;
  // Only tools Proxmox always has: wipefs and blockdev (util-linux), sgdisk (Proxmox's own disk tool), mkfs.ext4.
  // Each step runs only if the one before worked.
  return [
    `wipefs -a ${dev}`,
    `sgdisk -n 1:0:0 -t 1:8300 -c 1:zfs-backup ${dev}`,
    `blockdev --rereadpt ${dev}`,
    "udevadm settle",
    `wipefs -a ${part}`,
    `mkfs.ext4 -m 0 -L zfs-backup ${part}`,
  ].join(" &&\n");
}

function usbDrive(d, usb, model, ctx) {
  const name = `${shortModel(d.disk.smart, d.disk.model || d.disk.name)} ${bytesSI(d.disk.size)}`;
  const busy = Boolean(usb.running);
  const title = h("div", {}, h("b", { text: name }), h("span", { class: "mono muted small", text: `  ${d.disk.name}` }));
  const eject = d.mountpoint ? h("button", { class: "btn sm", type: "button", disabled: busy,
    onclick: () => ctx.act("Ejecting drive", async () => { await ejectDrive(d); return `${name} can be unplugged`; }, USB) }, icon("eject"), "Eject") : null;
  const formatLink = (why) => linkButton("How to format", () => commandDialog(`Format ${name}`,
    `${why} Formatting erases everything on the drive, so it isn't done from here. Check that ${d.disk.path} is this drive, then run this in the Proxmox Shell and press Refresh when it finishes:`, formatCommands(d)));

  let right;
  let body = null;
  switch (d.state) {
    case "blank":
      right = [h("span", { class: "pill neutral", text: "Not formatted" }), formatLink("It needs a Linux filesystem first.")];
      break;
    case "unsupported":
      right = [h("span", { class: "pill warn", text: d.part.fstype }), formatLink(`${d.part.fstype} can't keep Linux permissions or hard links, so it can't hold these backups.`)];
      break;
    case "closed":
      right = h("button", { class: "btn sm", type: "button", onclick: () => ctx.act("Opening drive", async () => { await openDrive(d); return "Drive opened"; }, USB) }, "Open");
      break;
    case "open":
      right = [eject, h("button", { class: "btn sm primary", type: "button", onclick: () => modal({
        title: `Use ${name} for backups?`,
        intro: "Adds a backups folder and a small marker file so the dashboard recognises the drive. Everything else on it is left alone.",
        confirmLabel: "Use for backups",
        onConfirm: () => { ctx.act("Setting up drive", async () => { await setUpDrive(d); return "Drive ready for backups"; }, USB); return null; },
      }) }, "Use for backups")];
      break;
    default:
      right = [eject, h("button", { class: "btn sm primary", type: "button", disabled: busy, onclick: () => backupDialog(d, model, ctx) }, icon("play"), "Back up now")];
      body = readyDrive(d, usb, model, ctx);
  }

  return h("div", { class: "pool-section" },
    h("div", { class: "pool-head", style: { alignItems: "center" } }, title, h("div", { style: { display: "flex", gap: "10px", alignItems: "center" } }, right)),
    body);
}

function backupDialog(d, model, ctx) {
  const all = model.datasets.filter((x) => x.depth > 0);
  const saved = Array.isArray(model.config.usbDatasets) ? new Set(model.config.usbDatasets) : null;
  const boxes = all.map((x) => [x, h("input", { type: "checkbox", checked: saved ? saved.has(x.name) : true })]);
  const total = h("span", { class: "field-hint" });
  const update = () => {
    const size = boxes.filter(([, cb]) => cb.checked).reduce((a, [x]) => a + x.used, 0);
    total.textContent = `${bytesIEC(size)} selected. ${bytesIEC(d.free)} free on the drive. Files unchanged since the last backup take no new space.`;
    // The first backup copies everything, so it has to fit in full.
    const first = !d.backups.length;
    total.classList.toggle("warn-text", size > d.free && (first || d.free < size * 0.1));
    if (size > d.free) total.textContent += first ? " This first backup copies everything, so it won't fit." : " If a lot has changed, it may not fit.";
  };
  const setAll = (v) => { boxes.forEach(([, cb]) => { cb.checked = v; }); update(); };
  boxes.forEach(([, cb]) => cb.addEventListener("change", update));
  update();
  modal({
    title: "Back up now",
    intro: "Creates a new dated backup on the drive. It runs on the server, so this page can be closed.",
    confirmLabel: "Start backup",
    body: [
      h("div", {},
        h("div", { class: "subhead", style: { marginBottom: "4px" } }, h("span", { class: "field-label", style: { fontSize: "13px" }, text: "Datasets" }),
          h("div", { class: "select-links" }, linkButton("Select all", () => setAll(true)), linkButton("Deselect all", () => setAll(false)))),
        boxes.map(([x, cb]) => h("label", { class: "check" }, cb, h("span", { style: { flex: "1" }, text: x.name }), h("span", { class: "muted small", text: bytesIEC(x.used) })))),
      total],
    onConfirm: () => {
      const chosen = boxes.filter(([, cb]) => cb.checked).map(([x]) => x.name);
      if (!chosen.length) return "Select at least one dataset";
      ctx.act("Starting backup", async () => {
        await saveConfig({ usbDatasets: chosen });
        await startUsbBackup(d, chosen);
      }, ["config", "usb"], { quiet: true });
      return null;
    },
  });
}

// Times come as seconds (current scripts) or ISO text (backups made by earlier versions).
function toDate(x) {
  if (x === null || x === undefined || x === "") return null;
  const d = typeof x === "number" ? new Date(x * 1000) : new Date(x);
  return Number.isNaN(d.getTime()) ? null : d;
}

function dateText(date) {
  if (!date || Number.isNaN(date.getTime())) return "Unknown date";
  const today = new Date();
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === today.toDateString()) return `Today, ${time}`;
  return `${date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: date.getFullYear() === today.getFullYear() ? undefined : "numeric" })}, ${time}`;
}

function shortDs(name) {
  return name.includes("/") ? name.slice(name.indexOf("/") + 1) : name;
}

// rsync gives "48.20MB/s" and "0:03:12".
function speed(text) {
  const m = String(text).match(/^([\d.]+)([kMGT]?B)\/s$/);
  return m ? `${Number(m[1]).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${m[2]}/s` : text;
}

function eta(text) {
  const [hh, mm, ss] = String(text).split(":").map(Number);
  const secs = (hh || 0) * 3600 + (mm || 0) * 60 + (ss || 0);
  if (secs < 60) return "less than a minute";
  if (secs < 3600) return `${Math.round(secs / 60)} min`;
  return `${Math.floor(secs / 3600)} h ${Math.round((secs % 3600) / 60)} min`;
}

// Progress while a backup, check or restore runs. Nothing is shown otherwise: finished backups and
// checks appear in the list, and failures show in red on the backup they belong to.
function activityPanel(d, usb) {
  const a = d.activity;
  if (!a || !usb.running || a.state !== "running") return null;
  const p = d.progress;
  let title; let pct = null; let detail = "";
  if (a.kind === "backup") {
    const step = a.total ? Math.min(a.done + 1, a.total) : 0;
    title = a.total > 1 ? `${a.text} (${step} of ${a.total})` : a.text;
    if (a.total) pct = ((a.done + (p && /^Copying/.test(a.text) ? p.percent / 100 : /^Recording/.test(a.text) ? 1 : 0)) / a.total) * 100;
    if (p && /^Copying/.test(a.text)) detail = `${speed(p.speed)}, about ${eta(p.eta)} left on this dataset`;
    else if (/^Recording/.test(a.text)) detail = "Saving checksums for the files that changed";
  } else if (a.kind === "check") {
    title = `Checking the ${dateText(folderDate(a.backup))} backup`;
    pct = a.total ? (a.done / a.total) * 100 : null;
    detail = a.total ? `${a.done.toLocaleString()} of ${a.total.toLocaleString()} files` : "";
  } else {
    title = `Restoring from the ${dateText(folderDate(a.backup))} backup`;
    pct = p ? p.percent : null;
    detail = p ? `${speed(p.speed)}, about ${eta(p.eta)} left` : "";
  }
  return h("div", { class: "activity running" },
    h("div", { class: "scan-icon", "aria-hidden": "true" }, icon(a.kind === "check" ? "shield" : a.kind === "restore" ? "restore" : "copy", 18)),
    h("div", { class: "scan-body" },
      h("div", { class: "scan-top" },
        h("div", {}, h("b", { text: title }), h("div", { class: "muted small", text: [detail, "Continues if this page is closed."].filter(Boolean).join(". ") })),
        pct !== null ? h("span", { class: "scan-pct", text: `${Math.floor(pct)}%` }) : null),
      pct !== null ? bar(pct, "scan-bar") : null));
}

// A restore that finishes while this page is open gets one short message saying where the files went.
const pageOpened = Date.now() / 1000;
const announced = new Set();

function readyDrive(d, usb, model, ctx) {
  const busy = Boolean(usb.running);
  const act = d.activity;
  if (act && act.kind === "restore" && act.state === "done" && act.target && act.time > pageOpened && !announced.has(act.time)) {
    announced.add(act.time);
    setTimeout(() => ctx.toast("ok", `Restored to ${act.target}`, 12000), 0);
  }
  const failedOn = (kind, name) => act && act.state === "failed" && act.kind === kind && act.backup === name ? act : null;
  const checking = usb.running === "check" && act && act.kind === "check" ? act.backup : null;
  const used = d.size - d.free;
  const errorLine = (text) => h("div", { class: "row-error" }, text);

  const rows = d.backups.map((b) => {
    const v = b.verify;
    const datasets = b.info.datasets || [];
    const checkFail = failedOn("check", b.name);
    const restoreFail = failedOn("restore", b.name);
    let check;
    if (checking === b.name) check = h("span", { class: "muted", text: "Checking…" });
    else if (checkFail) check = errorLine("Check didn't finish");
    else if (v) {
      check = h("div", {},
        h("span", { class: `pill ${v.failed ? "bad" : "ok"}`, text: v.failed ? `${v.failed.toLocaleString()} damaged file${v.failed === 1 ? "" : "s"}` : "No damage found" }),
        toDate(v.checked) ? h("div", { class: "muted small", style: { marginTop: "4px" }, text: dateText(toDate(v.checked)) }) : null);
    } else check = h("span", { class: "muted", text: "Not checked" });
    return h("tr", { style: { cursor: "default" } },
      h("th", { scope: "row" }, h("div", { text: dateText(b.date) }), restoreFail ? errorLine(`Restore didn't finish. ${restoreFail.text.replace(/^Restore failed /, "")}`) : null),
      h("td", {}, h("div", { class: "tags" }, datasets.map((x) => h("span", { class: "pill neutral", title: x, text: shortDs(x) })))),
      h("td", {}, bytesIEC(b.info.added || 0),
        Number.isFinite(b.info.changed) ? h("div", { class: "muted small", text: `${b.info.changed.toLocaleString()} file${b.info.changed === 1 ? "" : "s"}` }) : null),
      h("td", {}, check),
      h("td", {}, h("div", { class: "actions" },
        h("button", { class: "btn sm", type: "button", disabled: busy, onclick: () => restoreDialog(d, b, model, ctx) }, icon("restore"), "Restore"),
        h("button", { class: "icon-btn", type: "button", disabled: busy, "aria-label": `Check the ${dateText(b.date)} backup`, title: v ? "Check again" : "Check", onclick: () => checkDialog(d, b, ctx) }, icon("shield")),
        iconButton("trash", `Delete the ${dateText(b.date)} backup`, () => commandDialog(`Delete the ${dateText(b.date)} backup`,
          "Frees the space only this backup uses. The other backups stay complete. Deleting isn't done from here; run this in the Proxmox Shell:", `rm -rf ${d.mountpoint}/backups/${b.name}`), "danger"))));
  });

  // A backup that stopped partway (failure, reboot, drive unplugged) stays as an unfinished folder.
  // It's listed in red; the next backup removes it.
  const backupFail = act && act.state === "failed" && act.kind === "backup" ? act : null;
  const partialRows = usb.running === "backup" ? [] : d.partials.map((p) => h("tr", { class: "row-failed", style: { cursor: "default" } },
    h("th", { scope: "row", text: dateText(p.date) }),
    h("td", { colspan: "3" }, errorLine("Backup didn't finish"),
      h("div", { class: "muted small", text: `${backupFail ? `${backupFail.text}. ` : ""}This partial copy is removed by the next backup.` })),
    h("td", {}, h("div", { class: "actions" },
      iconButton("trash", "Delete the unfinished backup", () => commandDialog("Delete the unfinished backup",
        "The next backup removes it automatically. To remove it now, run this in the Proxmox Shell:", `rm -rf ${d.mountpoint}/backups/${p.name}.partial`), "danger")))));
  // A backup that failed before it started copying (for example rsync missing) leaves no folder.
  const startFail = backupFail && !d.partials.length && !usb.running
    ? [h("tr", { class: "row-failed", style: { cursor: "default" } },
      h("th", { scope: "row", text: dateText(toDate(backupFail.time)) }),
      h("td", { colspan: "4" }, errorLine("Backup didn't start"), h("div", { class: "muted small", text: backupFail.text })))]
    : [];

  const all = [...startFail, ...partialRows, ...rows];
  return h("div", { style: { display: "flex", flexDirection: "column", gap: "14px" } },
    h("div", {},
      bar(pct(used, d.size), fillClass(pct(used, d.size))),
      h("div", { style: { display: "flex", justifyContent: "space-between", marginTop: "6px" } },
        h("span", { class: "muted small", text: d.backups.length ? `${d.backups.length} backup${d.backups.length === 1 ? "" : "s"}, newest ${dateText(d.backups[0].date)}` : "No backups yet" }),
        h("span", { class: "muted small", text: `${bytesIEC(d.free)} free of ${bytesIEC(d.size)}` })),
      pct(used, d.size) >= 90 ? h("div", { class: `small ${fillClass(pct(used, d.size))}-text`, style: { marginTop: "6px" }, text: "Almost full. A backup with many changed files may not fit. Deleting the oldest backups frees space." }) : null),
    activityPanel(d, usb),
    all.length ? h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {},
          h("th", { scope: "col", style: { width: "18%" }, text: "Backup" }), h("th", { scope: "col", style: { width: "30%" }, text: "Datasets" }),
          h("th", { scope: "col", style: { width: "13%" }, text: "Added" }), h("th", { scope: "col", style: { width: "17%" }, text: "Check" }), h("th", { scope: "col", style: { width: "22%" } }))),
        h("tbody", {}, all)))
      : h("div", { class: "empty", text: "No backups yet. Back up now copies the datasets you choose onto this drive." }));
}

function checkDialog(d, b, ctx) {
  modal({
    title: `Check the ${dateText(b.date)} backup?`,
    intro: "Reads every file in this backup back from the drive and compares it with the checksum saved when the backup was made. It takes about as long as reading that much data.",
    confirmLabel: "Start check",
    onConfirm: () => { ctx.act("Starting check", () => startVerify(d, b.name), ["usb"], { quiet: true }); return null; },
  });
}

// ---------- Restore: browse a backup and copy a folder or file into a dataset ----------

function restoreDialog(d, b, model, ctx) {
  const datasets = model.datasets.filter((x) => typeof x.mountpoint === "string" && x.mountpoint.startsWith("/"));
  const folderOf = (ds) => ds.replace(/\//g, "_");
  let selected = null; // { ds, folder, rel, dir, name }
  const newFolder = `restored-${b.name.replace(/_(\d{2})(\d{2})\d{0,2}$/, "-$1$2")}`;

  const dest = h("select", { class: "sel", "aria-label": "Restore into" },
    datasets.map((x) => h("option", { value: x.name, text: x.name })));
  const summary = h("div", { class: "restore-summary" });
  const update = () => {
    const target = datasets.find((x) => x.name === dest.value);
    summary.replaceChildren(selected
      ? h("div", {},
        h("div", { class: "muted small", text: "Will be copied to" }),
        h("div", { class: "mono small restore-path", text: `${target ? target.mountpoint : ""}/${newFolder}${selected.rel === "." ? "" : `/${selected.rel}`}` }))
      : h("div", { class: "muted small", text: "Select a folder or file to restore." }));
  };
  dest.addEventListener("change", update);

  const select = (item, row) => {
    selected = item;
    treeBox.querySelectorAll(".tree-row.sel").forEach((r) => { r.classList.remove("sel"); r.setAttribute("aria-selected", "false"); });
    row.classList.add("sel");
    row.setAttribute("aria-selected", "true");
    if (datasets.some((x) => x.name === item.ds)) dest.value = item.ds;
    update();
  };

  // One row; folders load their contents the first time they're opened.
  const node = (item, level) => {
    const kids = h("div", { role: "group", hidden: true });
    let loaded = false;
    const chevron = item.dir ? h("span", { class: "tree-chev" }, icon("chevron", 14)) : h("span", { class: "tree-chev" });
    const row = h("button", { class: "tree-row", type: "button", role: "treeitem", "aria-selected": "false", "aria-expanded": item.dir ? "false" : null, style: { paddingLeft: `${8 + level * 18}px` } },
      chevron,
      h("span", { class: `tree-icon ${item.dir ? "dir" : ""}`.trim() }, icon(level === 0 ? "database" : item.dir ? "folder" : "file", 16)),
      h("span", { class: "tree-name", text: item.name }),
      item.dir ? null : h("span", { class: "tree-size", text: bytesIEC(item.size) }));
    const toggle = async (open) => {
      if (!item.dir) return;
      const show = open === undefined ? kids.hidden : open;
      kids.hidden = !show;
      row.setAttribute("aria-expanded", show ? "true" : "false");
      row.classList.toggle("open", show);
      if (show && !loaded) {
        loaded = true;
        kids.replaceChildren(h("div", { class: "tree-note", style: { paddingLeft: `${34 + (level + 1) * 18}px` }, text: "Loading…" }));
        try {
          const res = await listBackupDir(d, b.name, item.folder, item.rel);
          kids.replaceChildren(...[
            ...res.items.map((x) => node({ ...item, name: x.name, dir: x.dir, size: x.size, rel: item.rel === "." ? x.name : `${item.rel}/${x.name}` }, level + 1)),
            !res.items.length ? h("div", { class: "tree-note", style: { paddingLeft: `${34 + (level + 1) * 18}px` }, text: "Empty folder" }) : null,
            res.more ? h("div", { class: "tree-note", style: { paddingLeft: `${34 + (level + 1) * 18}px` }, text: "Only the first 2,000 items are shown. Restore this folder to get all of it." }) : null,
          ].filter(Boolean));
        } catch (err) {
          kids.replaceChildren(h("div", { class: "tree-note bad-text", text: `Couldn't open: ${err.message || err}` }));
        }
      }
    };
    chevron.addEventListener("click", (e) => { e.stopPropagation(); toggle(); });
    row.addEventListener("click", () => { select(item, row); if (item.dir) toggle(true); });
    row.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") { e.preventDefault(); toggle(true); }
      if (e.key === "ArrowLeft") { e.preventDefault(); toggle(false); }
    });
    return h("div", { role: "none" }, row, kids);
  };

  const treeBox = h("div", { class: "tree", role: "tree", "aria-label": "Backup contents" },
    (b.info.datasets || []).map((ds) => node({ ds, folder: folderOf(ds), rel: ".", name: ds, dir: true, size: 0 }, 0)));
  update();

  modal({
    title: `Restore from ${dateText(b.date)}`,
    intro: "Pick a folder or file. It's copied into a new folder in the dataset you choose, so nothing already there is changed.",
    confirmLabel: "Restore",
    wide: true,
    body: [treeBox, h("div", { class: "restore-foot" }, field("Restore into", dest), summary)],
    onConfirm: () => {
      if (!selected) return "Select a folder or file to restore";
      const target = datasets.find((x) => x.name === dest.value);
      if (!target) return "Pick a dataset to restore into";
      const item = selected;
      ctx.act(`Restoring ${item.rel === "." ? item.ds : item.name}`, () => startRestore(d, b.name, item.folder, item.rel, target.mountpoint, newFolder), ["usb"], { quiet: true });
      return null;
    },
  });
}

// ---------- Proxmox backup jobs ----------

function guestLabel(g) {
  return `${g.type === "qemu" ? "VM" : "CT"} ${g.id} ${g.name || ""}`.trim();
}

function storageLabel(storageId, model) {
  const s = (model.pveBackups.storage || []).find((x) => x.id === storageId);
  if (!s) return storageId;
  const ds = s.path ? model.datasets.find((d) => d.mountpoint === s.path) : null;
  if (ds) return ds.name;
  return s.id === "local" ? "local (boot drive)" : storageId;
}

function pveCard(model, ctx) {
  const pb = model.pveBackups;
  const addBtn = h("button", { class: "btn primary", type: "button", disabled: !pb, onclick: () => jobDialog(null, model, ctx) }, icon("plus"), "Add backup job");
  const head = cardHead("Proxmox backups", "Container and VM backups made by Proxmox. Restore them from the Proxmox web interface.");
  if (!pb) return h("section", { class: "card" }, head, h("div", { class: "error", text: "Couldn't read Proxmox backup jobs. Settings has the details." }));

  const guests = [...model.pve.containers.map((c) => ({ ...c, type: "lxc" })), ...model.pve.vms.map((v) => ({ ...v, type: "qemu" }))].sort((a, b) => a.id - b.id);
  const jobsFor = (g) => pb.jobs.filter((j) => j.enabled && jobGuests(j, model.pve).some((x) => x.id === g.id));
  const files = new Map();
  for (const list of Object.values(pb.contents)) for (const f of Array.isArray(list) ? list : []) {
    const id = Number(f.vmid);
    if (!files.has(id)) files.set(id, []);
    files.get(id).push(f);
  }
  const heavy = model.pve.vms.map((v) => ({ ...v, type: "qemu" })).filter((v) => v.passthrough.some((p) => !p.noBackup) && pb.jobs.some((j) => jobGuests(j, model.pve).some((x) => x.id === v.id)));

  const missing = new Set(brokenJobs(model));
  const jobRows = pb.jobs.map((j) => h("tr", { style: { cursor: "default" } },
    h("th", { scope: "row" }, scheduleLabel(j.schedule), j.enabled ? null : h("span", { class: "pill off", style: { marginLeft: "8px" }, text: "Paused" })),
    h("td", { text: j.all ? (j.exclude.length ? `All except ${j.exclude.join(", ")}` : "All containers and VMs") : jobGuests(j, model.pve).map(guestLabel).join(", ") || j.vmids.join(", ") }),
    h("td", {}, storageLabel(j.storage, model),
      missing.has(j) ? h("div", { class: "small bad-text", text: "This storage no longer exists, so the job fails. Delete it and add a new one." }) : null),
    h("td", { class: "muted", text: keepLabel(j) }),
    h("td", {}, h("div", { class: "actions" },
      iconButton("play", "Run now", () => modal({
        title: "Run this backup job now?",
        intro: "Backs up its containers and VMs straight away. Containers keep running while they're copied.",
        confirmLabel: "Run now",
        onConfirm: () => { ctx.act("Starting backup job", async () => { await runJobNow(j); return "Backup job started"; }, ["pveBackups"]); return null; },
      })),
      iconButton("pencil", "Edit job", () => jobDialog(j, model, ctx)),
      iconButton("trash", "Delete job", () => modal({
        title: "Delete this backup job?",
        intro: "Stops future backups from this job. Backups it already made stay where they are.",
        confirmLabel: "Delete job",
        danger: true,
        onConfirm: () => { ctx.act("Deleting backup job", async () => { await deleteJob(j); return "Backup job deleted"; }, PVE); return null; },
      }), "danger")))));

  const guestRows = guests.map((g) => {
    const jobs = jobsFor(g);
    const list = (files.get(g.id) || []).sort((a, b) => b.ctime - a.ctime);
    const last = list[0];
    return h("tr", { style: { cursor: "default" } },
      h("th", { scope: "row" }, `${g.type === "qemu" ? "VM" : "CT"} ${g.id} `, h("span", { style: { fontWeight: "400" }, text: g.name })),
      h("td", {}, jobs.length ? h("span", { class: "muted", text: jobs.map((j) => scheduleLabel(j.schedule)).join(", ") }) : h("span", { class: "pill warn", text: "Not backed up" })),
      h("td", { text: last ? new Date(last.ctime * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "Never" }),
      h("td", { text: bytesIEC(last ? last.size : 0) }),
      h("td", { class: "muted", text: String(list.length) }),
      h("td", {}, last ? h("div", { class: "actions" }, info("Restore from the guest's Backup tab in the Proxmox web interface. Deleting a backup file isn't done from here; these are the commands for each one:", list.map((f) => `pvesm free ${f.volid}`).join("\n"))) : null));
  });

  const subhead = (title, sub, right) => h("div", { class: "subhead" }, h("div", {}, h("h3", { text: title }), sub ? h("div", { class: "sub", text: sub }) : null), right || null);
  return h("section", { class: "card" }, head,
    pb.running ? h("div", { class: "hint info", style: { marginTop: "0", marginBottom: "14px" } }, h("span", { class: "status-dot idle" }), "A backup job is running.") : null,
    h("div", { class: "subsection" },
    subhead("Backup jobs", "When backups run, what they include and where they're kept", addBtn),
    pb.jobs.length ? h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {},
          h("th", { scope: "col", style: { width: "22%" }, text: "Job" }), h("th", { scope: "col", style: { width: "30%" }, text: "Backs up" }),
          h("th", { scope: "col", style: { width: "20%" }, text: "Saved to" }), h("th", { scope: "col", style: { width: "14%" }, text: "Keeps" }), h("th", { scope: "col", style: { width: "14%" } }))),
        h("tbody", {}, jobRows))) : h("div", { class: "empty", text: "No backup jobs" }),
    heavy.length ? h("div", { class: "hint warn" },
      h("span", { class: "status-dot warn" }),
      h("div", { style: { flex: "1" } }, `${heavy.map(guestLabel).join(", ")} has drives passed straight through, and backups copy those whole drives too.`),
      info("Leave them out by adding backup=0 to each passed-through drive. Run in the Proxmox Shell:", heavy.flatMap((g) => g.passthrough.filter((p) => !p.noBackup).map((p) => `qm set ${g.id} --${p.key} ${p.value},backup=0`)).join("\n"))) : null),
    h("div", { class: "subsection" },
    subhead("Containers and VMs", "The latest backup of each"),
    h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {},
          h("th", { scope: "col", style: { width: "26%" }, text: "Guest" }), h("th", { scope: "col", style: { width: "22%" }, text: "Backed up" }),
          h("th", { scope: "col", style: { width: "18%" }, text: "Latest" }), h("th", { scope: "col", style: { width: "12%" }, text: "Size" }),
          h("th", { scope: "col", style: { width: "10%" }, text: "Kept" }), h("th", { scope: "col", style: { width: "12%" } }))),
        h("tbody", {}, guestRows)))));
}

function jobDialog(job, model, ctx) {
  const pb = model.pveBackups;
  const schedule = h("select", { class: "sel", "aria-label": "When" },
    [...(job && !JOB_SCHEDULES.some((s) => s.id === job.schedule) ? [[job.schedule, `Custom: ${job.schedule}`]] : []), ...JOB_SCHEDULES.map((s) => [s.id, s.label])]
      .map(([v, t], i) => h("option", { value: v, text: t, selected: job ? v === job.schedule : i === 1 })));
  const keepOpts = [...new Set([...KEEP_OPTIONS, ...(job && job.keep ? [job.keep] : [])])].sort((a, b) => a - b);
  const keep = h("select", { class: "sel", "aria-label": "How many to keep" },
    keepOpts.map((n) => h("option", { value: String(n), text: `Keep the last ${n}`, selected: job ? n === job.keep : n === 2 })));

  if (job) {
    modal({
      title: "Edit backup job",
      body: [field("When", schedule), field("How many to keep", keep, "Older backups are removed after the next run.")],
      onConfirm: () => { ctx.act("Saving backup job", async () => { await updateJob(job, { schedule: schedule.value, keep: Number(keep.value) }); return "Backup job saved"; }, ["pveBackups"]); return null; },
    });
    return;
  }

  const pool = ctx.pool;
  const onPool = model.datasets.filter((d) => d.depth > 0);
  const storages = pb.storage;
  const suggested = pool ? `${pool.name}/backups` : null;
  // Only places on a data pool: Proxmox's built-in "local" storage lives on the boot drive.
  const poolStorages = storages.filter((s) => s.path && onPool.some((d) => d.mountpoint === s.path));
  const where = h("select", { class: "sel", "aria-label": "Keep backups on" },
    suggested && !onPool.some((d) => d.name === suggested) ? h("option", { value: `new:${suggested}`, text: `New dataset ${suggested}` }) : null,
    poolStorages.map((s) => h("option", { value: `storage:${s.id}`, text: storageLabel(s.id, model) })),
    onPool.filter((d) => !storages.some((s) => s.path === d.mountpoint)).map((d) => h("option", { value: `dataset:${d.name}`, text: d.name })));
  const guests = [...model.pve.containers.map((c) => ({ ...c, type: "lxc" })), ...model.pve.vms.map((v) => ({ ...v, type: "qemu" }))].sort((a, b) => a.id - b.id);
  const picks = guests.map((g) => [g, h("input", { type: "checkbox", checked: true })]);
  const allNote = h("span", { class: "field-hint" });
  const note = () => {
    const all = picks.every(([, cb]) => cb.checked);
    allNote.textContent = all ? "Everything is selected, so containers and VMs added later are included too." : `${picks.filter(([, cb]) => cb.checked).length} of ${picks.length} selected.`;
  };
  picks.forEach(([, cb]) => cb.addEventListener("change", note));
  note();
  const setAll = (v) => { picks.forEach(([, cb]) => { cb.checked = v; }); note(); };

  modal({
    title: "Add backup job",
    wide: true,
    body: [
      h("div", { class: "form-grid" }, field("Keep backups on", where), field("When", schedule), field("How many to keep", keep)),
      h("div", {},
        h("div", { class: "subhead", style: { marginBottom: "4px" } }, h("span", { class: "field-label", style: { fontSize: "13px" }, text: "Containers and VMs" }),
          h("div", { class: "select-links" }, linkButton("Select all", () => setAll(true)), linkButton("Deselect all", () => setAll(false)))),
        h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", columnGap: "16px" } },
          picks.map(([g, cb]) => h("label", { class: "check" }, cb, guestLabel(g)))),
        allNote),
    ],
    confirmLabel: "Add job",
    onConfirm: () => {
      const vmids = picks.filter(([, cb]) => cb.checked).map(([g]) => g.id);
      const all = vmids.length === picks.length;
      if (!vmids.length) return "Select at least one container or VM";
      if (!where.value) return "Pick where to keep the backups";
      const [kind, value] = [where.value.slice(0, where.value.indexOf(":")), where.value.slice(where.value.indexOf(":") + 1)];
      ctx.act("Adding backup job", async () => {
        const id = await addJob(model.pve, {
          storage: kind === "storage" ? value : null,
          dataset: kind === "storage" ? null : value,
          create: kind === "new",
          all, vmids, schedule: schedule.value, keep: Number(keep.value),
        });
        return `Backup job added, saving to ${id}`;
      }, kind === "storage" ? PVE : [...PVE, "datasets", "pools"]);
      return null;
    },
  });
}
