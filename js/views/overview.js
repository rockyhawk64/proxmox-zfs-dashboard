// Overview: read-only summary of every pool, drive and dataset.

import { h, bytesIEC, bytesSI, pct, bar, titleState, stateClass } from "../util.js";
import { driveChip, driveStatus } from "./common.js";
import { poolDrives } from "../data/index.js";

export function renderOverview(model, ctx) {
  const { pools, dataPools, datasets } = model;
  return [
    banner(pools),
    stats(model),
    h("section", { class: "row" },
      h("div", { class: "col-main" },
        drivesCard(pools, ctx),
        datasetsCard(datasets, dataPools, ctx)),
      h("div", { class: "col-side" },
        poolsCard(pools))),
  ];
}

function banner(pools) {
  if (!pools.length) {
    return h("section", { class: "card banner warn" },
      h("div", { class: "banner-icon", text: "!" }),
      h("div", { class: "banner-text" }, h("h2", { text: "No ZFS pools found" }), h("p", { text: "Import or create a pool and it will show up here." })));
  }
  const unhealthy = pools.filter((p) => String(p.state).toUpperCase() !== "ONLINE");
  const scanning = pools.filter((p) => p.scan && p.scan.running);
  const parts = unhealthy.map((p) => {
    const drives = poolDrives(p);
    const off = drives.filter((d) => !["ONLINE", "AVAIL", "INUSE"].includes(String(d.state).toUpperCase()));
    const counts = {};
    for (const d of off) { const k = titleState(d.state).toLowerCase(); counts[k] = (counts[k] || 0) + 1; }
    const detail = Object.entries(counts).map(([k, n]) => `${n} drive${n === 1 ? "" : "s"} ${k}`).join(", ");
    const state = titleState(p.state).toLowerCase();
    if (String(p.state).toUpperCase() === "DEGRADED" && off.length) return `${p.name} has ${detail}`;
    return off.length ? `${p.name} is ${state}, with ${detail}` : `${p.name} is ${state}`;
  });
  for (const p of scanning) {
    const what = p.scan.kind === "resilver" ? "copying data" : "scrubbing";
    parts.push(`${p.name} ${what}${p.scan.percent !== null ? ` ${Math.floor(p.scan.percent)}%` : ""}`);
  }

  if (!unhealthy.length) {
    return h("section", { class: "card banner ok" },
      h("div", { class: "banner-icon", text: "✓" }),
      h("div", { class: "banner-text" }, h("h2", { text: "Everything looks good" }),
        parts.length ? parts.map((t) => h("p", { text: t })) : h("p", { text: pools.length === 1 ? "The pool is healthy" : `All ${pools.length} pools are healthy` })));
  }
  const worst = unhealthy.some((p) => stateClass(p.state) === "bad") ? "bad" : "warn";
  const first = unhealthy[0];
  const title = unhealthy.length === 1
    ? `${first.boot ? "Boot pool" : `Pool ${first.name}`} ${titleState(first.state).toLowerCase()}`
    : `${unhealthy.length} pools need attention`;
  return h("section", { class: `card banner ${worst}` },
    h("div", { class: "banner-icon", text: "!" }),
    h("div", { class: "banner-text" }, h("h2", { text: title }), parts.map((t) => h("p", { text: t }))));
}

function stats(model) {
  const { dataPools, pools, datasets } = model;
  const size = dataPools.reduce((a, p) => a + (p.size || 0), 0);
  const alloc = dataPools.reduce((a, p) => a + (p.alloc || 0), 0);
  const drives = pools.flatMap(poolDrives);
  const okDrives = drives.filter((d) => driveStatus(d).cls === "ok").length;
  const scrubbed = dataPools.map((p) => p.scan).filter((s) => s && s.kind === "scrub" && s.end).sort((a, b) => b.end - a.end)[0];
  const snaps = datasets.reduce((a, d) => a + d.snapshots, 0);
  const notOk = drives.length - okDrives;

  return h("section", { class: "grid-stats" },
    dataPools.length ? h("div", { class: "card" },
      h("div", { class: "stat-label", text: "Space used" }),
      h("div", { class: "stat-value" }, bytesIEC(alloc), " ", h("span", { class: "unit", text: `of ${bytesIEC(size)}` })),
      bar(pct(alloc, size)),
      h("div", { class: "muted small", style: { marginTop: "8px" }, text: `${bytesIEC(size - alloc)} free` }))
      : h("div", { class: "card" },
        h("div", { class: "stat-label", text: "Space used" }),
        h("div", { class: "stat-value", text: "—" }),
        h("div", { class: "muted small", text: "No data pool imported" })),
    h("div", { class: "card" },
      h("div", { class: "stat-label", text: "Drives" }),
      h("div", { class: "stat-value", text: notOk ? `${okDrives} of ${drives.length} OK` : `${drives.length} healthy` }),
      h("div", { class: notOk ? "small chip-sub warn" : "muted small", text: notOk ? `${notOk} need${notOk === 1 ? "s" : ""} attention` : avgTemp(drives) })),
    h("div", { class: "card" },
      h("div", { class: "stat-label", text: "Last scrub" }),
      h("div", { class: "stat-value", text: scrubbed ? `${scrubbed.errors || 0} errors` : "—" }),
      h("div", { class: "muted small", text: scrubbed ? scrubbed.end.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : dataPools.length ? "No scrub recorded yet" : "No data pool imported" })),
    h("div", { class: "card" },
      h("div", { class: "stat-label", text: "Snapshots" }),
      h("div", { class: "stat-value", text: `${snaps} kept` }),
      h("div", { class: "muted small", text: `Across ${datasets.length} datasets` })));
}

function avgTemp(drives) {
  const temps = drives.map((d) => d.smart && d.smart.temp).filter(Number.isFinite);
  return temps.length ? `Avg ${Math.round(temps.reduce((a, b) => a + b, 0) / temps.length)} °C` : "";
}

function drivesCard(pools, ctx) {
  const ordered = [...pools.filter((p) => !p.boot), ...pools.filter((p) => p.boot)];
  const rows = [];
  for (const pool of ordered) {
    for (const g of pool.groups) {
      const label = pool.boot ? (pool.groups.length > 1 ? `Boot ${g.label.toLowerCase()}` : "Boot") : g.label;
      const chips = [];
      g.disks.forEach((d, i) => {
        if (i) chips.push(h("span", { class: "link", "aria-hidden": "true" }));
        chips.push(driveChip(d, pool, () => ctx.go("drives", { pool: pool.boot ? null : pool.name, drive: d.id })));
      });
      rows.push(h("div", { class: "vrow" },
        h("div", { class: "vlabel" }, h("b", { text: label }), h("span", { class: "muted small", text: pool.boot ? pool.name : [pool.name, groupSize(g)].filter(Boolean).join(", ") })),
        h("div", { class: "chips" }, chips)));
    }
  }
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: "Drives" }), h("span", { class: "muted small", text: "Click a drive for details" })),
    rows.length ? rows : h("div", { class: "empty", text: "No pool drives found" }));
}

function groupSize(g) {
  const caps = g.disks.map((d) => d.capacity).filter(Number.isFinite);
  if (!caps.length) return "";
  return `${bytesSI(Math.min(...caps))}${g.disks.length > 1 ? " each" : ""}`;
}

function datasetsCard(datasets, dataPools, ctx) {
  const top = datasets.filter((d) => d.depth > 0).sort((a, b) => b.used - a.used).slice(0, 6);
  const poolSize = Object.fromEntries(dataPools.map((p) => [p.name, p.size]));
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: "Datasets" }),
      h("button", { class: "btn sm", type: "button", text: "View all", onclick: () => ctx.go("datasets") })),
    top.length ? top.map((d) => h("div", { style: { marginBottom: "14px" } },
      h("div", { class: "fact", style: { border: "none", padding: "0 0 6px" } },
        h("span", { text: d.name.split("/").slice(1).join("/") }), h("span", { class: "muted", text: bytesIEC(d.used) })),
      bar(pct(d.used, poolSize[d.pool])))) : h("div", { class: "empty", text: dataPools.length ? "No datasets yet" : "No data pool imported yet" }));
}

function poolsCard(pools) {
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: "Pools" })),
    pools.map((p) => {
      const cls = stateClass(p.state);
      return h("div", { style: { marginBottom: "16px" } },
        h("div", { class: "fact", style: { border: "none", padding: "0 0 6px" } },
          h("span", {}, h("b", { class: "mono", text: p.name }), p.boot ? h("span", { class: "muted small", text: "  boot" }) : null),
          h("span", { class: `pill ${cls === "idle" ? "neutral" : cls}`, text: titleState(p.state) })),
        bar(pct(p.alloc, p.size), pct(p.alloc, p.size) > 85 ? "warn" : ""),
        h("div", { class: "muted small", style: { marginTop: "6px" }, text: `${bytesIEC(p.alloc)} of ${bytesIEC(p.size)} used` }),
        scanText(p) ? h("div", { class: "muted small", text: scanText(p) }) : null);
    }));
}

function scanText(p) {
  const s = p.scan;
  if (!s) return "";
  if (s.running) return `${s.kind === "resilver" ? "Copying" : "Scrubbing"}${s.percent !== null ? ` ${Math.floor(s.percent)}%` : ""}`;
  if (s.end) return `Last ${s.kind} ${s.end.toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
  return "";
}
