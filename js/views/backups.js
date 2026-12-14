// Backups: a USB drive with dated full copies, and Proxmox's container/VM backup jobs.
// Deleting backups is shown as a command, never run.

import { h, bytesIEC, bytesSI, pct, bar, info, shortModel, icon, iconButton, linkButton, modal, field, copyButton } from "../util.js";
import { openDrive, setUpDrive, ejectDrive, startUsbBackup, startVerify, JOB_SCHEDULES, KEEP_OPTIONS, scheduleLabel, addJob, deleteJob, updateJob, runJobNow, jobGuests } from "../data/backups.js";
import { saveConfig } from "../data/config.js";

const USB = ["disks", "usb"];
const PVE = ["pve", "pveBackups"];

export function renderBackups(model, ctx) {
  return [usbCard(model, ctx), pveCard(model, ctx)];
}

export function backupsRunning(model) {
  return Boolean(model && ((model.usb && (model.usb.running || model.usb.verifying)) || (model.pveBackups && model.pveBackups.running)));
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
      "Each backup is a dated folder in backups/ on the drive, holding a complete copy of every dataset you picked.",
      [
        "Every folder is complete. Copy any one of them somewhere and you get every file, nothing missing.",
        "Files that didn't change since the last backup are hard links: the same file stored once but appearing in both folders. That's why later backups take little space.",
        "Deleting an old folder never affects the others. A file's space is freed only when no folder uses it any more.",
        "Each dataset is copied from a snapshot, so files changing during the backup don't matter.",
        "A checksum of every file is saved alongside, so Check can tell if the drive has damaged anything.",
      ],
      "The drive uses ext4, which Windows can't open directly. To restore, plug it into the server and copy files out over a share, or read it on a Linux PC.",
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
  const busy = usb.running || usb.verifying;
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
        intro: "Adds a backups folder and a small marker file so the dashboard recognises it. Everything else on the drive is left alone.",
        confirmLabel: "Use for backups",
        onConfirm: () => { ctx.act("Setting up drive", async () => { await setUpDrive(d); return "Drive ready for backups"; }, USB); return null; },
      }) }, "Use for backups")];
      break;
    default:
      right = [eject, h("button", { class: "btn sm primary", type: "button", disabled: busy, onclick: () => backupDialog(d, model, ctx) }, icon("play"), usb.running ? "Backing up…" : "Back up now")];
      body = readyDrive(d, usb, ctx);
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
    total.textContent = `${bytesIEC(size)} selected, ${bytesIEC(d.free)} free on the drive. Unchanged files from the last backup take no new space.`;
  };
  boxes.forEach(([, cb]) => cb.addEventListener("change", update));
  update();
  modal({
    title: "Back up now",
    intro: "Each dataset is copied from a snapshot, so the copy is consistent even if files change during it. The backup continues if this tab is closed.",
    confirmLabel: "Start backup",
    body: [h("div", {}, boxes.map(([x, cb]) => h("label", { class: "check" }, cb, x.name, h("span", { class: "muted small", text: bytesIEC(x.used) })))), total],
    onConfirm: () => {
      const chosen = boxes.filter(([, cb]) => cb.checked).map(([x]) => x.name);
      if (!chosen.length) return "Pick at least one dataset";
      ctx.act("Starting backup", async () => {
        await saveConfig({ usbDatasets: chosen });
        await startUsbBackup(d, chosen);
        return "Backup started";
      }, ["config", "usb"]);
      return null;
    },
  });
}

function readyDrive(d, usb, ctx) {
  const busy = usb.running || usb.verifying;
  const latest = d.backups[0];
  const failed = /^Failed/.test(d.status);
  const rows = d.backups.map((b) => {
    const v = b.verify;
    return h("tr", { style: { cursor: "default" } },
      h("th", { scope: "row", text: when(b.name) }),
      h("td", { class: "muted", text: (b.info.datasets || []).join(", ") }),
      h("td", { text: Number.isFinite(b.info.changed) ? b.info.changed.toLocaleString() : "—" }),
      h("td", {}, v ? h("span", { class: `pill ${v.failed ? "bad" : "ok"}`, text: v.failed ? `${v.failed} damaged` : "Checked" })
        : busy ? h("span", { class: "muted", text: "—" }) : linkButton("Check", () => modal({
          title: `Check the ${when(b.name)} backup?`,
          intro: "Reads every file in it back from the drive and compares it with the checksum saved at backup time. It takes about as long as reading that much data.",
          confirmLabel: "Start check",
          onConfirm: () => { ctx.act("Starting check", async () => { await startVerify(d, b.name); return "Check started"; }, ["usb"]); return null; },
        }))),
      h("td", {}, h("div", { class: "actions" },
        iconButton("trash", `Delete the ${when(b.name)} backup`, () => commandDialog(`Delete the ${when(b.name)} backup`,
          "Frees the space only this backup uses. The other backups stay complete. Deleting isn't done from here, so run this in the Proxmox Shell:", `rm -rf ${d.mountpoint}/backups/${b.name}`), "danger"))));
  });

  return h("div", { style: { display: "flex", flexDirection: "column", gap: "14px" } },
    h("div", {},
      bar(pct(d.size - d.free, d.size), pct(d.size - d.free, d.size) > 90 ? "warn" : ""),
      h("div", { style: { display: "flex", justifyContent: "space-between", marginTop: "6px" } },
        h("span", { class: "muted small", text: latest ? `Last backup ${when(latest.name)}` : "No backups yet" }),
        h("span", { class: "muted small", text: `${bytesIEC(d.free)} free` }))),
    busy || failed ? h("div", { class: `hint ${failed ? "warn" : "info"}`, style: { marginTop: "0" } },
      h("span", { class: `status-dot ${failed ? "warn" : "idle"}` }), h("span", { text: d.status || "Starting…" })) : null,
    rows.length ? h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {},
          h("th", { scope: "col", style: { width: "26%" }, text: "Backup" }), h("th", { scope: "col", style: { width: "34%" }, text: "Datasets" }),
          h("th", { scope: "col", style: { width: "14%" }, text: "Files copied" }), h("th", { scope: "col", style: { width: "16%" }, text: "Check" }), h("th", { scope: "col", style: { width: "10%" } }))),
        h("tbody", {}, rows))) : null);
}

function when(folder) {
  const m = String(folder).match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})?$/);
  if (!m) return folder;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return `${d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}, ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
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

  const jobRows = pb.jobs.map((j) => h("tr", { style: { cursor: "default" } },
    h("th", { scope: "row" }, scheduleLabel(j.schedule), j.enabled ? null : h("span", { class: "pill off", style: { marginLeft: "8px" }, text: "Paused" })),
    h("td", { text: j.all ? (j.exclude.length ? `All except ${j.exclude.join(", ")}` : "All containers and VMs") : jobGuests(j, model.pve).map(guestLabel).join(", ") || j.vmids.join(", ") }),
    h("td", { text: storageLabel(j.storage, model) }),
    h("td", { class: "muted", text: j.keep ? `Last ${j.keep}` : "Storage default" }),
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
      h("td", { text: last ? new Date(last.ctime * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—" }),
      h("td", { text: last ? bytesIEC(last.size) : "—" }),
      h("td", { class: "muted", text: list.length ? String(list.length) : "—" }),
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
