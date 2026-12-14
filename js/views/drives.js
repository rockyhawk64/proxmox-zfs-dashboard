// Drives: the selected pool's layout, the boot pool (always), drives not in any pool,
// drive details, and adding or replacing a drive.

import { h, bytesSI, bytesIEC, powerOn, num, titleState, stateClass, bar, shortModel, info, icon, linkButton, modal, field, copyButton } from "../util.js";
import { poolLayout, driveStatus, capacityLabel, agoText, shortDate } from "./common.js";
import { poolDrives } from "../data/index.js";
import { attachDrive, clearErrors } from "../data/zfs.js";

export function renderDrives(model, ctx) {
  const pools = [ctx.pool, model.bootPool].filter(Boolean);
  const drives = pools.flatMap(poolDrives);
  const selected = drives.find((d) => d.id === ctx.state.drive)
    || drives.find((d) => d.pool === (ctx.pool && ctx.pool.name) && driveStatus(d).cls !== "ok")
    || drives.find((d) => d.pool === (ctx.pool && ctx.pool.name))
    || drives[0];
  const selectedPool = selected ? pools.find((p) => p.name === selected.pool) : null;

  return [
    ...pools.filter((p) => p.scan && p.scan.running).map(scanBanner),
    h("div", { class: "row" },
      h("section", { class: "card col-main", style: { gap: "0" } },
        pools.length ? pools.map((p) => poolSection(p, selected, ctx)) : h("div", { class: "empty", text: "No pools found." }),
        freeDrives(model)),
      selected ? h("div", { class: "col-side" }, detail(selected, selectedPool, ctx), changes(selected, selectedPool, model, ctx)) : null),
  ];
}

function scanBanner(p) {
  const sc = p.scan;
  const resilver = sc.kind === "resilver";
  const pctText = sc.percent !== null ? `${Math.floor(sc.percent)}%` : "";
  const left = sc.rate && sc.total && sc.done !== null ? (sc.total - sc.done) / sc.rate : null;
  const detail = [
    sc.done !== null && sc.total ? `${bytesIEC(sc.done)} of ${bytesIEC(sc.total)}` : null,
    left !== null ? `about ${duration(left)} left` : "working out time left",
  ].filter(Boolean).join(", ");
  return h("section", { class: "card scan-card" },
    h("div", { class: "scan-icon", "aria-hidden": "true" }, icon(resilver ? "copy" : "check", 18)),
    h("div", { class: "scan-body" },
      h("div", { class: "scan-top" },
        h("div", {},
          h("b", { text: resilver ? `Copying onto the new drive in ${p.name}` : `Scrubbing ${p.name}` }),
          h("div", { class: "muted small", text: `${detail}. Continues if this tab is closed.` })),
        h("span", { class: "scan-pct", text: pctText })),
      sc.percent !== null ? bar(sc.percent, "scan-bar") : null));
}

function duration(secs) {
  if (secs < 90) return "a minute";
  const m = Math.round(secs / 60);
  if (m < 60) return `${m} minutes`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest >= 5 && h < 10 ? `${h} h ${rest} min` : `${h} hour${h === 1 ? "" : "s"}`;
}

function poolSection(pool, selected, ctx) {
  const cls = stateClass(pool.state);
  return h("div", { class: "pool-section" },
    h("div", { class: "pool-head" },
      h("div", {},
        h("h2", {}, pool.boot ? "Boot pool " : "Pool ", h("span", { class: "mono", text: pool.name })),
        h("div", { class: "muted small", style: { marginTop: "3px" }, text: pool.boot ? "Where Proxmox runs" : `${pool.groups.length} group${pool.groups.length === 1 ? "" : "s"}, ${poolDrives(pool).length} drives` })),
      h("span", { class: `pill ${cls === "idle" ? "neutral" : cls}`, text: titleState(pool.state) })),
    poolLayout(pool, selected && selected.id, (d) => ctx.set({ drive: d.id })));
}

const USE_PILL = { use: ["neutral", "In use"], data: ["warn", "Has data"], empty: ["ok", "Empty"] };

function freeDrives(model) {
  const free = model.freeDisks || [];
  if (!free.length) return null;
  return h("div", { class: "pool-section" },
    h("div", { class: "pool-head" }, h("h2", { text: "Not in a pool" })),
    h("div", { class: "freelist" }, free.map((disk) => {
      const [cls, label] = USE_PILL[disk.use.state];
      return h("div", { class: "freeitem" },
        h("div", { class: "freeitem-left" },
          h("div", {},
            h("div", {}, h("b", { text: `${disk.file ? disk.name : shortModel(disk.smart, disk.model || disk.name)} ${bytesSI(disk.size)}` }),
              disk.file ? null : h("span", { class: "mono muted small", text: `  ${disk.name}` })),
            disk.use.by ? h("div", { class: "muted small", text: disk.use.by }) : null)),
        h("div", { class: "tags" },
          disk.tran === "usb" ? h("span", { class: "pill neutral", text: "USB" }) : null,
          disk.file ? h("span", { class: "pill neutral", text: "Test file" }) : null,
          disk.smart && disk.smart.passed === false ? h("span", { class: "pill bad", text: "SMART failed" }) : null,
          h("span", { class: `pill ${cls}`, text: label })));
    })));
}

function detail(d, pool, ctx) {
  const s = d.smart;
  const st = driveStatus(d, pool);
  const facts = [];
  const add = (label, value, cls) => { if (value !== null && value !== undefined && value !== "") facts.push(h("div", { class: "fact" }, h("span", { text: label }), h("span", { class: cls || "", text: value }))); };

  add("ZFS state", titleState(d.state), stateClass(d.state) === "ok" ? "" : stateClass(d.state));
  add("Read errors", fmt(d.read), d.read > 0 ? "warn" : "");
  add("Write errors", fmt(d.write), d.write > 0 ? "warn" : "");
  add("Checksum errors", fmt(d.cksum), d.cksum > 0 ? "warn" : "");
  if (s && s.available) {
    add("SMART overall", s.passed === false ? "Failed" : "Passed", s.passed === false ? "bad" : "");
    if (Number.isFinite(s.hours)) add("Powered on", s.hours >= 48 ? `${powerOn(s.hours)} (${Math.round(s.hours).toLocaleString()} hours)` : powerOn(s.hours));
    if (Number.isFinite(s.temp)) add("Temperature", `${Math.round(s.temp)} °C`);
    if (Number.isFinite(s.reallocated)) add("Reallocated sectors", String(s.reallocated), s.reallocated > 0 ? "warn" : "");
    if (Number.isFinite(s.pending)) add("Pending sectors", String(s.pending), s.pending > 0 ? "warn" : "");
    if (Number.isFinite(s.uncorrectable)) add("Uncorrectable sectors", String(s.uncorrectable), s.uncorrectable > 0 ? "warn" : "");
    if (Number.isFinite(s.mediaErrors)) add("Media errors", String(s.mediaErrors), s.mediaErrors > 0 ? "warn" : "");
    if (Number.isFinite(s.percentUsed)) add("Wear used", `${s.percentUsed}%`, s.percentUsed >= 80 ? "warn" : "");
    if (Number.isFinite(s.criticalWarning) && s.criticalWarning > 0) add("Critical warning", `0x${s.criticalWarning.toString(16)}`, "bad");
    if (Number.isFinite(s.unsafeShutdowns)) add("Unsafe shutdowns", s.unsafeShutdowns.toLocaleString());
    if (Number.isFinite(s.cycles)) add("Power cycles", s.cycles.toLocaleString());
    const t = s.tests || {};
    const testText = (x) => (x ? `${x.passed === false ? "Failed" : "Passed"}${x.hoursAgo !== null ? `, ${agoText(x.hoursAgo)}` : ""}` : "Never");
    if (t.running) add("Self-test", `Running, ${t.running.remaining}% left`);
    add("Last quick test", testText(t.short), t.short && t.short.passed === false ? "bad" : t.short ? "" : "muted");
    add("Last full test", testText(t.long), t.long && t.long.passed === false ? "bad" : t.long ? "" : "muted");
  } else if (s && s.standby) {
    add("SMART", "Asleep, not woken to check", "muted");
  } else if (!d.name.startsWith("/")) {
    add("SMART", "Not available", "muted");
  }

  return h("aside", { class: "card", style: { display: "flex", flexDirection: "column", gap: "14px", padding: "22px" } },
    h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" } },
      h("div", {},
        h("h2", { style: { fontSize: "19px" }, text: [d.display, capacityLabel(d)].filter(Boolean).join(" ") }),
        d.serial ? h("div", { class: "mono muted small", style: { marginTop: "4px" }, text: d.serial }) : null,
        d.kernelName ? h("div", { class: "mono muted small", text: `/dev/${d.kernelName}` }) : null),
      h("span", { class: `pill ${st.cls === "idle" ? "neutral" : st.cls}`, text: st.label })),
    h("div", { class: "facts" }, facts),
    d.read + d.write + d.cksum > 0 ? errorNote(d, pool, ctx) : null,
    h("div", { class: "mono muted small", style: { overflowWrap: "anywhere" }, text: d.name }));
}

// ZFS keeps error counts until they are reset or the pool is imported again; a clean scrub
// since then means the data was checked and nothing needed repairing.
function errorNote(d, pool, ctx) {
  const sc = pool.lastScrub;
  const clean = sc && !sc.running && sc.date && sc.errors === 0 && sc.repaired === 0;
  return h("div", { style: { display: "flex", flexDirection: "column", gap: "6px" } },
    h("div", { class: "muted small", text: clean
      ? `The scrub on ${shortDate(sc.date)} found nothing to repair. ZFS keeps these counts until they are reset.`
      : "ZFS keeps these counts until they are reset. Run a scrub first to check the data." }),
    h("div", {}, linkButton("Reset error counts", () => clearDialog(d, pool, ctx))));
}

function clearDialog(d, pool, ctx) {
  modal({
    title: "Reset error counts?",
    intro: `Sets ${d.display}'s read, write and checksum errors back to 0. Only the counts change. If errors come back, check the cable or slot, and if they keep coming back the drive is likely failing.`,
    confirmLabel: "Reset",
    onConfirm: () => { ctx.act(`Resetting errors on ${d.display}`, async () => { await clearErrors(pool.name, d); return "Error counts reset"; }, ["pools"]); return null; },
  });
}

// Add a drive to this drive's mirror. Replacing is add-then-remove: the removal is a command to run yourself.
function changes(d, pool, model, ctx) {
  if (!pool || pool.boot) return null;
  const group = pool.groups.find((g) => g.disks.includes(d));
  if (!group) return null;
  const busy = pool.scan && pool.scan.running && pool.scan.kind === "resilver";
  const canMirror = (group.kind === "mirror" || group.kind === "single") && (!group.role || ["Log", "Special", "Dedup"].includes(group.role));
  const healthy = group.disks.filter((x) => String(x.state).toUpperCase() === "ONLINE");
  const caps = group.disks.map((x) => num(x.capacity)).filter(Number.isFinite);
  const need = caps.length ? Math.min(...caps) : 0;
  const options = (model.freeDisks || []).map((disk) => {
    let why = null;
    if (disk.use.state === "use") why = "in use";
    else if (disk.use.state === "data") why = "has data";
    else if (need && disk.size < need) why = "too small";
    const name = disk.file ? `${disk.name} ${bytesSI(disk.size)}` : `${shortModel(disk.smart, disk.model || disk.name)} ${bytesSI(disk.size)} (${disk.name})`;
    return { disk, why, name };
  });
  const usable = options.filter((o) => !o.why);
  const hasData = options.filter((o) => o.why === "has data" && !o.disk.file);
  const ref = (x) => x.name;
  const lines = [];

  if (canMirror) {
    lines.push(h("div", { class: "line", style: { flexWrap: "wrap" } },
      h("div", {}, group.kind === "single" ? "Mirror this drive" : `Add a drive to ${group.label}`,
        h("div", { class: "sub", text: usable.length ? `${usable.length} spare drive${usable.length === 1 ? "" : "s"} can be used` : "No spare drive is big enough and empty" })),
      h("button", { class: "btn sm primary", type: "button", disabled: !usable.length || busy || !healthy.length, onclick: () => addDialog(group, pool, healthy[0], options, ctx) }, icon("plus"), "Add drive")));
  }
  if (group.kind === "mirror" && group.disks.length > 1) {
    lines.push(h("div", { class: "line" }, h("span", { class: "muted", text: `Take this drive out of ${group.label}` }),
      info(`Not done from here. Once the other drive${group.disks.length > 2 ? "s" : ""} in the mirror show Healthy, run this in the Proxmox Shell. To replace a drive, add the new one first, wait for copying to finish, then take the old one out.`, `zpool detach ${pool.name} ${ref(d)}`)));
  }
  if (/^RAIDZ|dRAID/.test(group.label)) {
    lines.push(h("div", { class: "line" }, h("span", { class: "muted", text: "Replace this drive" }),
      info("RAIDZ drives are swapped one for one. Connect the new drive, then run this in the Proxmox Shell with its /dev/disk/by-id name:", `zpool replace ${pool.name} ${ref(d)} /dev/disk/by-id/<new drive>`)));
  }
  if (hasData.length) {
    lines.push(h("div", { class: "line" }, h("span", { class: "muted", text: "Wiping a drive" }),
      info("Drives with data on them can't be added. Wiping erases the drive, so check it's the right one before running its line:",
        hasData.map((o) => `wipefs -a ${o.disk.path}   # ${o.name}, ${o.disk.use.by}`).join("\n"))));
  }
  if (!lines.length) return null;
  return h("section", { class: "card", style: { padding: "22px" } },
    h("div", { class: "card-head" }, h("h2", { text: "Manage drives" })),
    busy ? h("div", { class: "muted small", style: { marginBottom: "6px" }, text: "Wait for copying to finish before changing drives again." }) : null,
    lines);
}

function addDialog(group, pool, target, options, ctx) {
  const usable = options.filter((o) => !o.why);
  const sel = h("select", { class: "sel", "aria-label": "Drive to add" },
    options.map((o) => h("option", { value: o.disk.path, text: o.why ? `${o.name}, ${o.why}` : o.name, disabled: Boolean(o.why), selected: o === usable[0] })));
  modal({
    title: group.kind === "single" ? "Mirror this drive" : `Add a drive to ${group.label}`,
    intro: `ZFS copies everything from ${target.display} onto the new drive. The pool stays usable while it copies, and the Drives page shows progress. Anything already on the new drive is overwritten.`,
    confirmLabel: "Add drive",
    body: [field("Drive", sel)],
    onConfirm: () => {
      const o = usable.find((x) => x.disk.path === sel.value);
      if (!o) return "Pick a drive that's empty and big enough";
      ctx.act(`Adding ${o.name} to ${pool.name}`, async () => { await attachDrive(pool.name, target, o.disk); return "Drive added. Copying has started."; }, ["pools", "disks"]);
      return null;
    },
  });
}

function fmt(n) {
  return Number.isFinite(num(n)) ? String(n) : "—";
}
