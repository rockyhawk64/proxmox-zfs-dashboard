// Overview: read-only summary of every pool, drive and dataset.

import { h, bytesIEC, bytesSI, pct, bar, fillClass, titleState, stateClass, linkButton } from "../util.js";
import { driveChip, driveStatus, healthSummary, agoText, shortDate } from "./common.js";
import { poolDrives } from "../data/index.js";
import { brokenJobs } from "../data/backups.js";

export function renderOverview(model, ctx) {
  const { pools, dataPools, datasets } = model;
  return [
    banner(model, ctx),
    stats(model),
    h("section", { class: "row" },
      h("div", { class: "col-main" },
        drivesCard(pools, ctx),
        datasetsCard(datasets, dataPools, ctx)),
      h("div", { class: "col-side" },
        poolsCard(pools))),
  ];
}

// One banner for everything that needs a look: pool states first, then drives, space,
// snapshots, NFS and backup jobs. Green only when none of them has anything to say.
function banner(model, ctx) {
  const { pools } = model;
  if (!pools.length) {
    const failed = model.errors && model.errors["ZFS pools"];
    return h("section", { class: `card banner ${failed ? "bad" : "warn"}` },
      h("div", { class: "banner-icon", text: "!" }),
      h("div", { class: "banner-text" }, failed
        ? [h("h2", { text: "Couldn't read ZFS pools" }), h("p", { text: failed }), h("p", {}, linkButton("Open Diagnostics", () => ctx.go("settings")))]
        : [h("h2", { text: "No ZFS pools found" }), h("p", { text: "Import or create a pool and it will show up here." })]));
  }
  const unhealthy = pools.filter((p) => String(p.state).toUpperCase() !== "ONLINE");
  const lines = []; // { text, cls, go }
  for (const p of unhealthy) {
    const drives = poolDrives(p);
    const off = drives.filter((d) => !["ONLINE", "AVAIL", "INUSE"].includes(String(d.state).toUpperCase()));
    const counts = {};
    for (const d of off) { const k = titleState(d.state).toLowerCase(); counts[k] = (counts[k] || 0) + 1; }
    const detail = Object.entries(counts).map(([k, n]) => `${n} drive${n === 1 ? "" : "s"} ${k}`).join(", ");
    const state = titleState(p.state).toLowerCase();
    const text = String(p.state).toUpperCase() === "DEGRADED" && off.length ? `${p.name} has ${detail}` : off.length ? `${p.name} is ${state}, with ${detail}` : `${p.name} is ${state}`;
    lines.push({ text, cls: stateClass(p.state) === "bad" ? "bad" : "warn", go: () => ctx.go("drives", { pool: p.boot ? null : p.name }) });
  }
  // Drives that are online but have errors, a failed SMART check or self-test, bad sectors, wear or heat.
  for (const p of pools) {
    for (const d of poolDrives(p)) {
      if (String(d.state).toUpperCase() !== "ONLINE") continue;
      const st = driveStatus(d, p);
      if (!["warn", "bad"].includes(st.cls)) continue;
      const errs = [["read", d.read], ["write", d.write], ["checksum", d.cksum]].filter(([, n]) => n > 0);
      const what = st.label === "Errors"
        ? `${errs.map(([k, n]) => `${n.toLocaleString()} ${k}`).join(", ")} error${errs.reduce((a, [, n]) => a + n, 0) === 1 ? "" : "s"}`
        : st.label.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
      lines.push({ text: `${d.display}${d.kernelName ? ` (${d.kernelName})` : ""} in ${p.name}: ${what}`, cls: st.cls, go: () => ctx.go("drives", { pool: p.boot ? null : p.name, drive: d.id }) });
    }
  }
  for (const p of pools) {
    const used = pct(p.alloc, p.size);
    if (fillClass(used)) lines.push({ text: `${p.name} is ${Math.round(used)}% full. ZFS slows down past 80%, so free up space or add drives.`, cls: fillClass(used), go: () => ctx.go("datasets", { pool: p.boot ? null : p.name }) });
  }
  if (model.sanoid && model.sanoid.installed && model.sanoid.failed) lines.push({ text: "Automatic snapshots are failing, so none are being taken.", cls: "warn", go: () => ctx.go("snapshots") });
  const nfsOn = model.datasets.some((d) => d.usedBy && d.usedBy.nfs);
  if (nfsOn && model.nfs && model.nfs.installed && !model.nfs.active) lines.push({ text: "The NFS server isn't running, so NFS exports can't be reached.", cls: "warn", go: () => ctx.go("people") });
  for (const j of brokenJobs(model)) lines.push({ text: `A backup job saves to ${j.storage}, which no longer exists, so it fails every run.`, cls: "warn", go: () => ctx.go("backups") });
  const scans = pools.filter((p) => p.scan && p.scan.running).map((p) => `${p.name} ${p.scan.kind === "resilver" ? "copying data" : "scrubbing"}${p.scan.percent !== null ? ` ${Math.floor(p.scan.percent)}%` : ""}`);

  const line = (l) => h("p", {}, l.text, l.go ? h("span", { text: "  " }) : null, l.go ? linkButton("View", l.go) : null);
  if (!lines.length) {
    const importable = (model.otherPools || []).filter((p) => !(p.groups || []).some((g) => g.leaves.some((x) => x.disk && x.disk.passedTo)));
    const extra = [
      !model.dataPools.length ? "Only the boot pool is imported. There's no pool for files yet." : null,
      importable.length ? `${importable.map((p) => p.name).join(", ")} ${importable.length === 1 ? "was" : "were"} found on connected drives and isn't imported.` : null,
    ].filter(Boolean);
    return h("section", { class: "card banner ok" },
      h("div", { class: "banner-icon", text: "✓" }),
      h("div", { class: "banner-text" }, h("h2", { text: pools.length === 1 ? "Pool healthy" : "All pools healthy" }),
        [...scans, ...(scans.length ? [] : [pools.length === 1 ? `${pools[0].boot ? "The boot pool" : pools[0].name} is healthy` : `All ${pools.length} pools are healthy`]), ...extra].map((t) => h("p", { text: t }))));
  }
  const worst = lines.some((l) => l.cls === "bad") ? "bad" : "warn";
  const first = unhealthy[0];
  const title = unhealthy.length === 1 && lines.length === 1
    ? `${first.boot ? "Boot pool" : `Pool ${first.name}`} ${titleState(first.state).toLowerCase()}`
    : unhealthy.length ? `${unhealthy.length} pool${unhealthy.length === 1 ? "" : "s"} need${unhealthy.length === 1 ? "s" : ""} attention${lines.length > unhealthy.length ? `, and ${lines.length - unhealthy.length} more` : ""}`
      : lines.length === 1 ? "1 thing needs attention" : `${lines.length} things need attention`;
  return h("section", { class: `card banner ${worst}` },
    h("div", { class: "banner-icon", text: "!" }),
    h("div", { class: "banner-text" }, h("h2", { text: title }), lines.map(line), scans.map((t) => h("p", { class: "muted", text: t }))));
}

function stats(model) {
  const { dataPools, pools, datasets } = model;
  const size = dataPools.reduce((a, p) => a + (p.size || 0), 0);
  const alloc = dataPools.reduce((a, p) => a + (p.alloc || 0), 0);
  const drives = pools.flatMap(poolDrives);
  const okDrives = drives.filter((d) => driveStatus(d).cls === "ok").length;
  const snaps = datasets.reduce((a, d) => a + d.snapshots, 0);
  const notOk = drives.length - okDrives;

  return h("section", { class: "grid-stats" },
    dataPools.length ? h("div", { class: "card" },
      h("div", { class: "stat-label", text: "Space used" }),
      h("div", { class: "stat-value" }, bytesIEC(alloc), " ", h("span", { class: "unit", text: `of ${bytesIEC(size)}` })),
      bar(pct(alloc, size), fillClass(pct(alloc, size))),
      h("div", { class: "muted small", style: { marginTop: "8px" }, text: `${bytesIEC(size - alloc)} free` }))
      : h("div", { class: "card" },
        h("div", { class: "stat-label", text: "Space used" }),
        h("div", { class: "stat-value", text: "No data pool" }),
        h("div", { class: "muted small", text: "Import or create one to store files" })),
    h("div", { class: "card" },
      h("div", { class: "stat-label", text: "Drives" }),
      h("div", { class: "stat-value", text: notOk ? `${okDrives} of ${drives.length} OK` : `${drives.length} healthy` }),
      h("div", { class: notOk ? "small chip-sub warn" : "muted small", text: notOk ? `${notOk} need${notOk === 1 ? "s" : ""} attention` : avgTemp(drives) })),
    healthCard(model),
    h("div", { class: "card" },
      h("div", { class: "stat-label", text: "Snapshots" }),
      h("div", { class: "stat-value", text: `${snaps} kept` }),
      h("div", { class: "muted small", text: `Across ${datasets.length} datasets` })));
}

// Scrub and self-test results in one place. Lines: when each last ran, and how it went.
function healthCard(model) {
  const hs = healthSummary(model);
  const never = hs.pools.filter((x) => !x.scrub && !x.scanning).map((x) => x.pool.name);
  const dates = hs.pools.filter((x) => x.scrub && x.scrub.date).map((x) => x.scrub.date);
  const oldest = hs.pools.filter((x) => x.scrub && x.scrub.date).sort((a, b) => a.scrub.date - b.scrub.date)[0];
  const scrubLine = hs.pools.some((x) => x.scanning) ? "Scrubbing now"
    : never.length ? `Never on ${never.join(", ")}`
      : hs.pools.length <= 2 ? hs.pools.map((x) => `${x.pool.name} ${shortDate(x.scrub.date)}`).join(", ")
        : oldest ? `Oldest ${shortDate(oldest.scrub.date)} (${oldest.pool.name})` : "Not run";
  const quickLine = hs.running.length ? `Running on ${hs.running.length} drive${hs.running.length === 1 ? "" : "s"}`
    : hs.quick ? agoText(hs.quick.hoursAgo) || "Done" : "Not run";
  const value = hs.problems ? "Problems found" : !hs.quick && !dates.length ? "Not run yet" : "No problems";
  const row = (label, text) => h("div", { class: "health-line" }, h("span", { class: "muted", text: label }), h("span", { text }));
  const failedTests = [...new Set([...(hs.quick ? hs.quick.failed : []), ...(hs.full ? hs.full.failed : [])])].length;
  const found = [
    ...hs.pools.filter((x) => x.scrub && x.scrub.errors > 0).map((x) => `${x.pool.name}'s last scrub found ${x.scrub.errors} error${x.scrub.errors === 1 ? "" : "s"}`),
    failedTests ? `${failedTests} drive${failedTests === 1 ? "" : "s"} failed a self-test` : null,
  ].filter(Boolean);
  return h("div", { class: "card" },
    h("div", { class: "stat-label", text: "Health checks" }),
    h("div", { class: `stat-value ${hs.problems ? "warn-text" : ""}`.trim(), text: value }),
    row("Scrub", scrubLine),
    row("Quick test", quickLine),
    found.length ? h("div", { class: "small warn-text", style: { marginTop: "6px" }, text: found.join(". ") }) : null);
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
      // Mirrors are drawn joined. Wider groups (RAIDZ) wrap onto more lines, where a joining line
      // would dangle at the end of a row, so their drives just sit side by side.
      const joined = g.kind === "mirror" && g.disks.length <= 3;
      g.disks.forEach((d, i) => {
        if (i && joined) chips.push(h("span", { class: "link", "aria-hidden": "true" }));
        chips.push(driveChip(d, pool, () => ctx.go("drives", { pool: pool.boot ? null : pool.name, drive: d.id })));
      });
      rows.push(h("div", { class: "vrow" },
        h("div", { class: "vlabel" }, h("b", { text: label }), h("span", { class: "muted small", text: pool.boot ? pool.name : [pool.name, groupSize(g)].filter(Boolean).join(", ") })),
        h("div", { class: `chips ${joined ? "" : "spaced"}`.trim() }, chips)));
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
        h("span", { text: dataPools.length > 1 ? d.name : d.name.split("/").slice(1).join("/") }), h("span", { class: "muted", text: bytesIEC(d.used) })),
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
        bar(pct(p.alloc, p.size), fillClass(pct(p.alloc, p.size))),
        h("div", { class: `small ${fillClass(pct(p.alloc, p.size)) ? `${fillClass(pct(p.alloc, p.size))}-text` : "muted"}`, style: { marginTop: "6px" }, text: `${bytesIEC(p.alloc)} of ${bytesIEC(p.size)} used${fillClass(pct(p.alloc, p.size)) ? `, ${Math.round(pct(p.alloc, p.size))}% full` : ""}` }),
        scanText(p) ? h("div", { class: "muted small", text: scanText(p) }) : null);
    }));
}

function scanText(p) {
  const s = p.scan;
  if (!s) return p.lastScrub && p.lastScrub.date ? `Last scrub ${shortDate(p.lastScrub.date)}` : "Not scrubbed yet";
  if (s.running) return `${s.kind === "resilver" ? "Copying onto a new drive" : "Scrubbing"}${s.percent !== null ? ` ${Math.floor(s.percent)}%` : ""}`;
  return p.lastScrub && p.lastScrub.date ? `Last scrub ${shortDate(p.lastScrub.date)}` : "Not scrubbed yet";
}
