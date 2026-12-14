// Backups: a USB drive with dated full copies, and Proxmox's container/VM backup jobs.
// Deleting old backups is shown as a command, never run.

import { h, bytesIEC, bytesSI, pct, bar, info, shortModel } from "../util.js";
import { openDrive, setUpDrive, ejectDrive, startUsbBackup, startVerify, JOB_SCHEDULES, KEEP_OPTIONS, scheduleLabel, setUpPveBackups, updateJob, runJobNow, jobGuests } from "../data/backups.js";
import { saveConfig } from "../data/config.js";

export function renderBackups(model, ctx) {
  return [usbCard(model, ctx), pveCard(model, ctx)];
}

// ---------- USB ----------

function usbCard(model, ctx) {
  const usb = model.usb;
  const head = h("div", { class: "card-head" },
    h("div", {}, h("h2", { text: "USB drive" }), h("div", { class: "muted small", style: { marginTop: "4px" }, text: "Dated copies you can unplug and keep somewhere else" })),
    info("Each backup is a dated folder holding a full copy. Files that haven't changed are hard links to the previous folder, so they take no extra space. A checksum of every file is saved alongside, so Check can tell if the drive has damaged anything.", null));
  if (!usb) return h("section", { class: "card" }, head, h("div", { class: "error", text: "Couldn't read USB drives. Settings has the details." }));
  if (!usb.drives.length) return h("section", { class: "card" }, head, h("div", { class: "empty", text: "Plug in a USB drive to back up to it." }));
  return h("section", { class: "card" }, head, usb.drives.map((d) => usbDrive(d, usb, model, ctx)));
}

function formatCommands(d) {
  const dev = d.disk.path;
  const part = /\d$/.test(dev) ? `${dev}p1` : `${dev}1`;
  return `wipefs -a ${dev}\nparted -s ${dev} mklabel gpt mkpart backup ext4 0% 100%\nmkfs.ext4 -L zfs-backup ${part}`;
}

function usbDrive(d, usb, model, ctx) {
  const title = h("div", {},
    h("b", { text: `${shortModel(d.disk.smart, d.disk.model || d.disk.name)} ${bytesSI(d.disk.size)}` }),
    h("span", { class: "mono muted small", text: `  ${d.disk.name}` }));
  const busy = usb.running || usb.verifying;
  const eject = h("button", { class: "btn sm", type: "button", text: "Eject", disabled: busy,
    onclick: () => ctx.act("Ejecting drive", async () => { await ejectDrive(d); return "Safe to unplug"; }) });

  const wrap = (right, ...below) => h("div", { class: "pool-section" },
    h("div", { class: "pool-head", style: { alignItems: "center" } }, title, h("div", { style: { display: "flex", gap: "8px", alignItems: "center" } }, right)),
    below);

  switch (d.state) {
    case "blank":
      return wrap([h("span", { class: "pill neutral", text: "Not formatted" }),
        info("Format it for backups in the Proxmox Shell. Check the device name first: this erases the drive.", formatCommands(d))]);
    case "unsupported":
      return wrap([h("span", { class: "pill warn", text: d.part.fstype }),
        info(`${d.part.fstype} can't keep Linux permissions or hard links, so it can't hold these backups. Reformatting erases everything on it. Check the device name first:`, formatCommands(d))]);
    case "closed":
      return wrap(h("button", { class: "btn sm", type: "button", text: "Open", onclick: () => ctx.act("Opening drive", async () => { await openDrive(d); return "Drive opened"; }) }));
    case "open":
      return wrap([h("button", { class: "btn sm primary", type: "button", text: "Use for backups", onclick: () => ctx.act("Setting up drive", async () => { await setUpDrive(d); return "Drive ready for backups"; }) }), eject],
        h("div", { class: "muted small", text: `Open at ${d.mountpoint}. Using it for backups adds a backups folder and leaves everything else alone.` }));
    default:
      return wrap(eject, readyDrive(d, usb, model, ctx));
  }
}

function readyDrive(d, usb, model, ctx) {
  const all = model.datasets.filter((x) => x.depth > 0);
  const chosen = new Set(Array.isArray(model.config.usbDatasets) ? model.config.usbDatasets.filter((n) => all.some((x) => x.name === n)) : all.map((x) => x.name));
  const busy = usb.running || usb.verifying;
  const latest = d.backups[0];

  const boxes = all.map((x) => {
    const cb = h("input", { type: "checkbox", checked: chosen.has(x.name), disabled: busy });
    cb.addEventListener("change", () => {
      if (cb.checked) chosen.add(x.name); else chosen.delete(x.name);
      saveConfig({ usbDatasets: [...chosen] }).catch(() => {});
    });
    return h("label", { class: "check" }, cb, x.name, h("span", { class: "muted small", text: bytesIEC(x.used) }));
  });

  const rows = d.backups.slice(0, 20).map((b) => {
    const v = b.verify;
    return h("tr", { style: { cursor: "default" } },
      h("th", { scope: "row", text: when(b.name) }),
      h("td", { class: "muted", text: (b.info.datasets || []).join(", ") }),
      h("td", { text: Number.isFinite(b.info.changed) ? b.info.changed.toLocaleString() : "—" }),
      h("td", {}, v ? h("span", { class: `pill ${v.failed ? "bad" : "ok"}`, text: v.failed ? `${v.failed} damaged` : "OK" })
        : h("button", { class: "btn sm", type: "button", text: "Check", disabled: busy, onclick: () => ctx.act("Starting check", async () => { await startVerify(d, b.name); return "Checking. This reads every file, so it takes a while."; }) })),
      h("td", { style: { textAlign: "right" } }, info("Older backups can be deleted to free space. Newer backups stay complete.", `rm -rf ${d.mountpoint}/backups/${b.name}`)));
  });

  return h("div", { style: { display: "flex", flexDirection: "column", gap: "14px" } },
    h("div", {},
      bar(pct(d.size - d.free, d.size), pct(d.size - d.free, d.size) > 90 ? "warn" : ""),
      h("div", { style: { display: "flex", justifyContent: "space-between", marginTop: "6px" } },
        h("span", { class: "muted small", text: latest ? `Last backup ${when(latest.name)}` : "No backups yet" }),
        h("span", { class: "muted small", text: `${bytesIEC(d.free)} free` }))),
    busy || /^Failed/.test(d.status) ? h("div", { class: `hint ${busy ? "info" : /^Failed/.test(d.status) ? "warn" : ""}`.trim(), style: { marginTop: "0" } },
      h("span", { class: `status-dot ${busy ? "idle" : /^Failed/.test(d.status) ? "warn" : ""}`.trim() }),
      h("span", { text: d.status || "Starting…" })) : null,
    h("div", {}, h("h3", { class: "section-label", text: "Datasets to copy" }), h("div", { style: { display: "flex", flexWrap: "wrap", columnGap: "24px" } }, boxes)),
    h("div", {}, h("button", { class: "btn primary", type: "button", text: usb.running ? "Backing up…" : "Back up now", disabled: busy || !chosen.size,
      onclick: () => ctx.act("Starting backup", async () => { await startUsbBackup(d, [...chosen]); return "Backup started. It keeps going if you close this tab."; }) })),
    rows.length ? h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {},
          h("th", { scope: "col", text: "Backup" }), h("th", { scope: "col", text: "Datasets" }),
          h("th", { scope: "col", text: "Files copied" }), h("th", { scope: "col", text: "Check" }), h("th", { scope: "col", text: "" }))),
        h("tbody", {}, rows))) : null);
}

function when(folder) {
  const m = String(folder).match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})?$/);
  if (!m) return folder;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return `${d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}, ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

// ---------- Proxmox backup jobs ----------

function pveCard(model, ctx) {
  const pb = model.pveBackups;
  const head = h("div", { class: "card-head" },
    h("div", {}, h("h2", { text: "Containers and VMs" }), h("div", { class: "muted small", style: { marginTop: "4px" }, text: "Proxmox's own backup jobs, kept on a dataset" })),
    info("These are regular Proxmox backup jobs. They also show under Datacenter, Backup in the Proxmox web interface, and restoring is done there.", "pvesh get /cluster/backup"));
  if (!pb) return h("section", { class: "card" }, head, h("div", { class: "error", text: "Couldn't read Proxmox backup jobs. Settings has the details." }));
  return h("section", { class: "card" }, head,
    pb.jobs.length ? pb.jobs.map((j) => jobBlock(j, pb, model, ctx)) : setupForm(model, ctx),
    pb.notCovered.length ? h("div", { class: "muted small", style: { marginTop: "12px" }, text: `Not in any backup job: ${pb.notCovered.map((g) => `${g.type === "qemu" ? "VM" : "CT"} ${g.id} ${g.name || ""}`.trim()).join(", ")}` }) : null);
}

function storageLabel(storageId, model) {
  const s = (model.pveBackups.storage || []).find((x) => x.id === storageId);
  if (!s) return storageId;
  const ds = s.path ? model.datasets.find((d) => d.mountpoint === s.path) : null;
  return ds ? ds.name : s.path ? `${storageId} (${s.path})` : storageId;
}

function jobBlock(job, pb, model, ctx) {
  const guests = jobGuests(job, model.pve);
  const heavy = guests.filter((g) => g.type === "qemu" && g.passthrough.some((p) => !p.noBackup));
  const knownSchedule = JOB_SCHEDULES.some((s) => s.id === job.schedule);
  const schedule = h("select", { class: "sel", "aria-label": "Schedule" },
    [...(knownSchedule ? [] : [[job.schedule, `Custom: ${job.schedule}`]]), ...JOB_SCHEDULES.map((s) => [s.id, s.label])]
      .map(([v, t]) => h("option", { value: v, text: t, selected: v === job.schedule })));
  schedule.addEventListener("change", () => ctx.act("Changing backup schedule", async () => { await updateJob(job, { schedule: schedule.value }); return "Schedule saved"; }));
  const keepOpts = [...new Set([...KEEP_OPTIONS, ...(job.keep ? [job.keep] : [])])].sort((a, b) => a - b);
  const keep = h("select", { class: "sel", "aria-label": "Backups to keep" },
    job.keep ? null : h("option", { value: "", text: "Storage default", selected: true }),
    keepOpts.map((n) => h("option", { value: String(n), text: `Keep ${n}`, selected: n === job.keep })));
  keep.addEventListener("change", () => ctx.act("Changing how many to keep", async () => { await updateJob(job, { keep: Number(keep.value) }); return "Saved. Older backups are removed after the next run."; }));

  const files = pb.contents[job.storage];
  const byGuest = new Map();
  for (const f of Array.isArray(files) ? files : []) {
    const id = Number(f.vmid);
    if (!byGuest.has(id)) byGuest.set(id, []);
    byGuest.get(id).push(f);
  }
  const rows = guests.map((g) => {
    const list = (byGuest.get(g.id) || []).sort((a, b) => b.ctime - a.ctime);
    const last = list[0];
    return h("tr", { style: { cursor: "default" } },
      h("th", { scope: "row" }, `${g.type === "qemu" ? "VM" : "CT"} ${g.id} `, h("span", { style: { fontWeight: "400" }, text: g.name })),
      h("td", { text: last ? new Date(last.ctime * 1000).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "None yet" }),
      h("td", { text: last ? bytesIEC(last.size) : "—" }),
      h("td", { class: "muted", text: String(list.length) }),
      h("td", { style: { textAlign: "right" } }, last ? info("Restore from the Proxmox web interface: the guest's Backup tab. To delete a backup file yourself:", list.map((f) => `pvesm free ${f.volid}`).join("\n")) : null));
  });

  return h("div", { class: "pool-section" },
    h("div", { style: { display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center", justifyContent: "space-between" } },
      h("div", {},
        h("b", { text: job.all ? "All containers and VMs" : `${guests.length} selected` }),
        h("div", { class: "muted small", style: { marginTop: "3px" }, text: `Saved to ${storageLabel(job.storage, model)}` })),
      h("div", { style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } },
        job.enabled ? null : h("span", { class: "pill off", text: "Paused" }),
        schedule, keep,
        h("button", { class: "btn sm", type: "button", text: pb.running ? "Running…" : "Run now", disabled: pb.running,
          onclick: () => ctx.act("Starting backup job", async () => { await runJobNow(job); return "Backup job started. It keeps going if you close this tab."; }) }))),
    heavy.length ? h("div", { class: "hint warn", style: { marginTop: "0" } },
      h("span", { class: "status-dot warn" }),
      h("div", { style: { flex: "1" } }, `${heavy.map((g) => `VM ${g.id} ${g.name}`).join(", ")} has drives passed straight through. The job copies those whole drives too.`),
      info("Exclude them by adding backup=0 to each passed-through drive:", heavy.flatMap((g) => g.passthrough.filter((p) => !p.noBackup).map((p) => `qm set ${g.id} --${p.key} ${p.value},backup=0`)).join("\n"))) : null,
    rows.length ? h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {}, h("th", { scope: "col", text: "Guest" }), h("th", { scope: "col", text: "Latest" }), h("th", { scope: "col", text: "Size" }), h("th", { scope: "col", text: "Kept" }), h("th", { scope: "col", text: "" }))),
        h("tbody", {}, rows))) : h("div", { class: "empty", text: "This job covers no guests" }));
}

function setupForm(model, ctx) {
  const pool = ctx.pool;
  if (!pool) return h("div", { class: "empty", text: "Import a data pool to keep backups on." });
  const list = model.datasets.filter((d) => d.pool === pool.name && d.depth > 0);
  const suggested = `${pool.name}/backups`;
  const exists = list.some((d) => d.name === suggested);
  const target = h("select", { class: "sel", "aria-label": "Dataset" },
    exists ? null : h("option", { value: `new:${suggested}`, text: `New dataset ${suggested}` }),
    list.map((d) => h("option", { value: d.name, text: d.name, selected: d.name === suggested })));
  const schedule = h("select", { class: "sel", "aria-label": "Schedule" }, JOB_SCHEDULES.map((s, i) => h("option", { value: s.id, text: s.label, selected: i === 1 })));
  const keep = h("select", { class: "sel", "aria-label": "Keep" }, KEEP_OPTIONS.map((n) => h("option", { value: String(n), text: `Keep ${n}`, selected: n === 2 })));
  const field = (label, control) => h("label", { class: "field" }, h("span", { text: label }), control);
  return h("div", {},
    h("div", { class: "muted", style: { marginBottom: "14px" }, text: "No backup jobs yet. This sets one up for every container and VM." }),
    h("div", { class: "form-grid" }, field("Keep backups on", target), field("When", schedule), field("How many", keep)),
    h("div", { style: { marginTop: "16px" } },
      h("button", { class: "btn primary", type: "button", text: "Set up backups",
        onclick: () => ctx.act("Setting up container backups", async () => {
          const create = target.value.startsWith("new:");
          const id = await setUpPveBackups(model.pve, { dataset: create ? target.value.slice(4) : target.value, create, schedule: schedule.value, keep: Number(keep.value) });
          return `Backups set up on storage ${id}`;
        }) })));
}

export function backupsRunning(model) {
  return Boolean(model && ((model.usb && (model.usb.running || model.usb.verifying)) || (model.pveBackups && model.pveBackups.running)));
}

