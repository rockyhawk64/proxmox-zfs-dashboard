// Drives: the selected pool's layout, the boot pool (always), drives not in any pool, and drive details.

import { h, bytesSI, years, num, titleState, stateClass, bar, shortModel } from "../util.js";
import { poolLayout, driveStatus, capacityLabel } from "./common.js";
import { poolDrives } from "../data/index.js";

export function renderDrives(model, ctx) {
  const pools = [ctx.pool, model.bootPool].filter(Boolean);
  const drives = pools.flatMap(poolDrives);
  const selected = drives.find((d) => d.id === ctx.state.drive)
    || drives.find((d) => driveStatus(d).cls !== "ok")
    || drives[0];
  const selectedPool = selected ? pools.find((p) => p.name === selected.pool) : null;

  return [
    ...pools.filter((p) => p.scan && p.scan.running).map(scanBanner),
    h("div", { class: "row" },
      h("section", { class: "card col-main", style: { gap: "0" } },
        pools.length ? pools.map((p) => poolSection(p, selected, ctx)) : h("div", { class: "empty", text: "No pools found." }),
        freeDrives(model)),
      selected ? detail(selected, selectedPool) : null),
  ];
}

function scanBanner(p) {
  const what = p.scan.kind === "resilver" ? "Copying data" : "Scrubbing";
  return h("section", { class: "card", style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "16px", background: "#121A28", borderColor: "#2B4470", padding: "16px 20px" } },
    h("div", { style: { flex: "1 1 420px", display: "flex", flexDirection: "column", gap: "8px" } },
      h("div", {}, h("b", { text: `${what} in ${p.name}` }), p.scan.percent !== null ? ` · ${Math.floor(p.scan.percent)}%` : ""),
      p.scan.percent !== null ? bar(p.scan.percent) : null),
    h("span", { class: "muted small", text: "Runs on the server · safe to close this tab" }));
}

function poolSection(pool, selected, ctx) {
  const cls = stateClass(pool.state);
  return h("div", { class: "pool-section" },
    h("div", { class: "pool-head" },
      h("div", {},
        h("h2", {}, pool.boot ? "Boot pool · " : "Pool · ", h("span", { class: "mono", text: pool.name })),
        h("div", { class: "muted small", style: { marginTop: "3px" }, text: pool.boot ? "Where Proxmox itself runs · view only" : `${pool.groups.length} group${pool.groups.length === 1 ? "" : "s"} · ${poolDrives(pool).length} drives` })),
      h("span", { class: `pill ${cls === "idle" ? "neutral" : cls}`, text: titleState(pool.state) })),
    poolLayout(pool, selected && selected.id, (d) => ctx.set({ drive: d.id })));
}

function freeDrives(model) {
  const free = model.freeDisks || [];
  if (!free.length) return null;
  return h("div", { class: "pool-section" },
    h("div", { class: "pool-head" }, h("h2", { text: "Not in a pool" })),
    h("div", { class: "freelist" }, free.map((disk) => {
      const s = disk.smart;
      const name = shortModel(s, disk.model || disk.name);
      const facts = [disk.tran ? disk.tran.toUpperCase() : null, s && s.passed === false ? "SMART failed" : s && s.available ? "SMART passed" : null,
        contents(disk)].filter(Boolean).join(" · ");
      return h("div", { class: "freeitem" },
        h("div", { class: "freeitem-left" },
          h("span", { class: `led ${disk.passedTo ? "info" : "idle"}` }),
          h("div", {},
            h("div", {}, h("b", { text: `${name} ${bytesSI(disk.size)}` }), h("span", { class: "mono muted small", text: `  ${disk.name}` })),
            h("div", { class: "muted small", text: facts }))));
    })));
}

function contents(disk) {
  if (disk.passedTo) return `Passed through to VM ${disk.passedTo.id} · ${disk.passedTo.name}`;
  if (disk.fstypes.includes("zfs_member")) return "Holds a ZFS pool that isn't imported here";
  if (disk.mounted.length) return `Mounted at ${disk.mounted[0]}`;
  if (disk.fstypes.length) return `Has ${[...new Set(disk.fstypes)].join(", ")}`;
  return disk.partitions ? "Has partitions" : "Empty";
}

function detail(d, pool) {
  const s = d.smart;
  const st = driveStatus(d, pool);
  const facts = [];
  const add = (label, value, cls) => { if (value !== null && value !== undefined && value !== "") facts.push(h("div", { class: "fact" }, h("span", { text: label }), h("span", { class: cls || "", text: value }))); };

  add("ZFS state", titleState(d.state), stateClass(d.state) === "ok" ? "" : stateClass(d.state));
  add("ZFS errors (read / write / checksum)", `${fmt(d.read)} / ${fmt(d.write)} / ${fmt(d.cksum)}`, d.read + d.write + d.cksum > 0 ? "warn" : "");
  if (s && s.available) {
    add("SMART overall", s.passed === false ? "Failed" : "Passed", s.passed === false ? "bad" : "");
    if (Number.isFinite(s.hours)) add("Powered on", `${years(s.hours)} · ${Math.round(s.hours).toLocaleString()} h`);
    if (Number.isFinite(s.temp)) add("Temperature", `${Math.round(s.temp)} °C`);
    if (Number.isFinite(s.reallocated)) add("Reallocated sectors", String(s.reallocated), s.reallocated > 0 ? "warn" : "");
    if (Number.isFinite(s.pending)) add("Pending sectors", String(s.pending), s.pending > 0 ? "warn" : "");
    if (Number.isFinite(s.uncorrectable)) add("Uncorrectable sectors", String(s.uncorrectable), s.uncorrectable > 0 ? "warn" : "");
    if (Number.isFinite(s.mediaErrors)) add("Media errors", String(s.mediaErrors), s.mediaErrors > 0 ? "warn" : "");
    if (Number.isFinite(s.percentUsed)) add("Wear used", `${s.percentUsed}%`, s.percentUsed >= 80 ? "warn" : "");
    if (Number.isFinite(s.criticalWarning) && s.criticalWarning > 0) add("Critical warning", `0x${s.criticalWarning.toString(16)}`, "bad");
    if (Number.isFinite(s.unsafeShutdowns)) add("Unsafe shutdowns", s.unsafeShutdowns.toLocaleString());
    if (Number.isFinite(s.cycles)) add("Power cycles", s.cycles.toLocaleString());
    if (s.lastTest) add("Last SMART test", `${s.lastTest.type || "Test"} · ${s.lastTest.passed === false ? "failed" : "passed"}${Number.isFinite(s.lastTest.hours) ? ` at ${Math.round(s.lastTest.hours).toLocaleString()} h` : ""}`, s.lastTest.passed === false ? "bad" : "");
  } else {
    add("SMART", "Not available", "muted");
  }

  return h("aside", { class: "card col-side", style: { gap: "14px", padding: "22px" } },
    h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" } },
      h("div", {},
        h("h2", { style: { fontSize: "19px" }, text: [d.display, capacityLabel(d)].filter(Boolean).join(" ") }),
        h("div", { class: "mono muted small", style: { marginTop: "4px", overflowWrap: "anywhere" }, text: [d.smart && d.smart.model, d.serial, d.kernelName].filter(Boolean).join(" · ") })),
      h("span", { class: `pill ${st.cls === "idle" ? "neutral" : st.cls}`, text: st.label })),
    h("div", { class: "facts" }, facts),
    h("div", { class: "mono muted small", style: { overflowWrap: "anywhere" }, text: d.name }));
}

function fmt(n) {
  return Number.isFinite(num(n)) ? String(n) : "—";
}
