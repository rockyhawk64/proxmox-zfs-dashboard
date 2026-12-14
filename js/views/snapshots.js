// Snapshots: automatic schedules per dataset (sanoid), the snapshot list, and taking one now.

import { h, bytesIEC, info, copyButton, icon, modal, field, readFile } from "../util.js";
import { scheduleFor, describe, coverage, PERIODS, listSnapshots, takeSnapshot, saveSchedule, enableSanoidTimer, defaultSnapshotName, SNAPSHOT_NAME_RE } from "../data/snapshots.js";

const readSanoid = () => readFile("/etc/sanoid/sanoid.conf").then((t) => t || "");
const cache = new Map(); // dataset → { list, error, loading }
const drafts = new Map(); // dataset → unsaved schedule values
let showAll = false;

export function clearSnapshotCache() { cache.clear(); }

export function renderSnapshots(model, ctx) {
  const pool = ctx.pool;
  if (!pool) return [h("section", { class: "card empty", text: "No data pool found." })];
  // The pool's top level is a dataset too, but files rarely live there; only list it when it's in use.
  const list = model.datasets.filter((d) => d.pool === pool.name
    && (d.depth > 0 || d.snapshots > 0 || (model.sanoid && model.sanoid.schedules[d.name])));
  if (!list.length) return [h("section", { class: "card empty", text: "This pool has no datasets yet. Create one on the Datasets page." })];
  const selected = list.find((d) => d.name === ctx.state.snapDataset) || list.find((d) => d.depth > 0) || list[0];
  const sanoid = model.sanoid;

  return [
    sanoidNotice(sanoid, ctx),
    staleNotice(model, ctx),
    overviewTable(list, selected, sanoid, ctx),
    selected ? h("div", { class: "row" },
      h("div", { class: "col-main" }, snapshotList(selected, ctx)),
      h("div", { class: "col-side" }, scheduleEditor(selected, sanoid, ctx), restoreCard(selected))) : null,
  ];
}

function sanoidNotice(sanoid, ctx) {
  if (!sanoid) return null;
  if (!sanoid.installed) {
    return h("section", { class: "card hint warn", style: { marginTop: "0" } },
      h("span", { class: "status-dot warn" }),
      h("div", { style: { flex: "1" } }, h("b", { text: "Automatic snapshots need sanoid." }), " Install it in the Proxmox Shell, then refresh:"),
      h("div", { class: "code", style: { minWidth: "260px" } }, h("span", { text: "apt install sanoid" }), copyButton("apt install sanoid")));
  }
  if (sanoid.failed) {
    return h("section", { class: "card hint warn", style: { marginTop: "0", alignItems: "flex-start" } },
      h("span", { class: "status-dot warn", style: { marginTop: "5px" } }),
      h("div", { style: { flex: "1", display: "flex", flexDirection: "column", gap: "8px" } },
        h("div", {}, h("b", { text: "Sanoid's last run failed, so snapshots aren't being taken or cleaned up." }), " Its error:"),
        h("pre", { class: "raw", style: { margin: "0", maxHeight: "160px" }, text: sanoid.log || "No log lines found. Run: journalctl -u sanoid -n 30" })),
      info("Once the cause is fixed, the next run (within 15 minutes) clears this. To check straight away:", "systemctl start sanoid.service && systemctl status sanoid.service"));
  }
  if (!sanoid.timerActive) {
    return h("section", { class: "card hint warn", style: { marginTop: "0" } },
      h("span", { class: "status-dot warn" }),
      h("div", { style: { flex: "1" } }, h("b", { text: "Sanoid is installed but its timer isn't running," }), " so schedules won't take snapshots."),
      h("button", { class: "btn sm", type: "button", text: "Turn on", onclick: () => ctx.act("Turning on sanoid", () => enableSanoidTimer(), ["sanoid"]) }));
  }
  return null;
}

// Schedules in sanoid.conf for datasets that no longer exist make every sanoid run fail.
function staleNotice(model, ctx) {
  const sanoid = model.sanoid;
  const all = (model.raw && model.raw.datasets) || model.datasets;
  if (!sanoid || !sanoid.installed || !all.length) return null;
  const names = new Set(all.map((d) => d.name));
  const stale = Object.keys(sanoid.schedules).filter((n) => !names.has(n));
  if (!stale.length) return null;
  const one = stale.length === 1;
  return h("section", { class: "card hint warn", style: { marginTop: "0" } },
    h("span", { class: "status-dot warn" }),
    h("div", { style: { flex: "1" } },
      h("b", { text: one ? `There's a schedule for ${stale[0]}, which no longer exists.` : `There are schedules for ${stale.length} datasets that no longer exist: ${stale.join(", ")}.` }),
      " Sanoid stops with an error when it reaches one."),
    h("button", { class: "btn sm", type: "button", text: one ? "Remove schedule" : "Remove schedules", onclick: () => modal({
      title: one ? "Remove this schedule?" : "Remove these schedules?",
      intro: `Removes ${stale.join(", ")} from sanoid.conf. Nothing else changes.`,
      confirmLabel: "Remove",
      onConfirm: () => {
        ctx.act("Removing old schedules", async () => {
          let current = sanoid;
          for (const n of stale) {
            await saveSchedule(current, n, { hourly: 0, daily: 0, weekly: 0, monthly: 0 });
            current = { ...current, text: await readSanoid() };
          }
          return one ? "Schedule removed" : "Schedules removed";
        }, ["sanoid"]);
        return null;
      },
    }) }));
}

function overviewTable(list, selected, sanoid, ctx) {
  return h("section", { class: "card", style: { padding: "6px 4px" } },
    h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {},
          h("th", { scope: "col", style: { width: "24%" }, text: "Dataset" }),
          h("th", { scope: "col", style: { width: "14%" }, text: "Automatic" }),
          h("th", { scope: "col", style: { width: "32%" }, text: "Keeps" }),
          h("th", { scope: "col", style: { width: "14%" }, text: "Snapshots" }),
          h("th", { scope: "col", style: { width: "16%" }, text: "Space used" }))),
        h("tbody", {}, list.map((d) => {
          const s = scheduleFor(sanoid, d.name);
          const desc = describe(s);
          const inherited = s && s.from !== d.name ? ` (from ${s.from})` : "";
          return h("tr", { class: d === selected ? "sel" : "", tabindex: "0", onclick: () => select(ctx, d.name), onkeydown: (e) => { if (e.key === "Enter") select(ctx, d.name); } },
            h("th", { scope: "row" },
              h("span", { class: "indent", style: { width: `${Math.max(0, d.depth - 1) * 18}px` } }),
              d.depth === 0 ? d.name : d.name.split("/").pop()),
            h("td", {}, h("span", { class: `pill ${desc.label === "Off" ? "off" : "ok"}`, text: desc.label })),
            h("td", { class: "muted", text: desc.keeps + inherited }),
            h("td", { text: String(d.snapshots) }),
            h("td", { text: bytesIEC(d.usedBySnapshots > 0 ? d.usedBySnapshots : 0) }));
        })))));
}

function select(ctx, name) {
  showAll = false;
  ctx.set({ snapDataset: name });
}

function snapshotList(d, ctx) {
  const entry = cache.get(d.name);
  if (!entry) {
    cache.set(d.name, { loading: true });
    listSnapshots(d.name)
      .then((list) => cache.set(d.name, { list }))
      .catch((err) => cache.set(d.name, { error: String(err.message || err) }))
      .finally(() => ctx.render());
  }
  const shortName = d.depth === 0 ? d.name : d.name.split("/").slice(1).join("/");
  const count = entry && entry.list ? entry.list.length : d.snapshots;
  const head = h("div", { class: "card-head" },
    h("h2", {}, shortName, h("span", { class: "muted", style: { fontWeight: "400" }, text: `  ${count} snapshot${count === 1 ? "" : "s"}` })),
    h("button", { class: "btn primary", type: "button", onclick: () => snapshotDialog(d, shortName, entry, ctx) }, icon("camera"), "Take snapshot"));

  if (!entry || entry.loading) return h("section", { class: "card" }, head, h("div", { class: "empty", text: "Loading snapshots…" }));
  if (entry.error) return h("section", { class: "card" }, head, h("div", { class: "error", text: entry.error }));
  if (!entry.list.length) return h("section", { class: "card" }, head, h("div", { class: "empty", text: "No snapshots yet." }));

  const rows = showAll ? entry.list : entry.list.slice(0, 15);
  const base = d.mountpoint && d.mountpoint.startsWith("/") ? `${d.mountpoint}/.zfs/snapshot` : null;
  return h("section", { class: "card" }, head,
    h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {},
          h("th", { scope: "col", style: { width: "40%" }, text: "Taken" }),
          h("th", { scope: "col", style: { width: "16%" }, text: "Type" }),
          h("th", { scope: "col", style: { width: "16%" }, text: "Unique size" }),
          h("th", { scope: "col", style: { width: "28%" }, text: "Files" }))),
        h("tbody", {}, rows.map((s) => h("tr", { style: { cursor: "default" } },
          h("td", {}, h("div", { style: { fontWeight: "500" }, text: when(s.created) }), h("div", { class: "mono muted small", text: s.name })),
          h("td", { class: "muted", text: s.type }),
          h("td", { text: bytesIEC(s.used) }),
          h("td", {}, h("div", { style: { display: "flex", gap: "8px", alignItems: "center", justifyContent: "flex-end" } },
            base ? copyButton(`${base}/${s.name}`, "Copy path") : null,
            info("Roll back replaces the whole dataset with this snapshot and deletes everything newer. Delete removes just this snapshot. Run them yourself in the Proxmox Shell if you're sure.",
              `zfs rollback -r ${s.full}\nzfs destroy ${s.full}`)))))))),
    entry.list.length > 15 ? h("div", { style: { marginTop: "12px" } },
      h("button", { class: "btn", type: "button", text: showAll ? "Show fewer" : `Show all ${entry.list.length}`, onclick: () => { showAll = !showAll; ctx.render(); } })) : null);
}

function snapshotDialog(d, shortName, entry, ctx) {
  const name = h("input", { class: "input", type: "text", value: defaultSnapshotName(), "aria-label": "Snapshot name", autocomplete: "off" });
  modal({
    title: `Snapshot of ${shortName}`,
    intro: "A read-only copy of the dataset as it is right now. It takes no space until files change.",
    confirmLabel: "Take snapshot",
    body: [field("Name", name, "Something like before-cleanup makes it easy to find later.")],
    onConfirm: () => {
      const n = name.value.trim();
      if (!SNAPSHOT_NAME_RE.test(n)) return "Use letters, numbers, dots, dashes, underscores or colons, with no spaces";
      if (entry && entry.list && entry.list.some((s) => s.name === n)) return `${n} already exists`;
      ctx.act(`Snapshot of ${shortName}`, async () => { await takeSnapshot(d.name, n); return `Created ${n}`; }, ["datasets"]);
      return null;
    },
  });
}

function when(date) {
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return sameDay ? `Today ${time}` : `${date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" })} ${time}`;
}

function scheduleEditor(d, sanoid, ctx) {
  const current = scheduleFor(sanoid, d.name);
  const own = sanoid && sanoid.schedules[d.name];
  const base = own || { hourly: 0, daily: 0, weekly: 0, monthly: 0 };
  const draft = drafts.get(d.name) || { hourly: base.hourly, daily: base.daily, weekly: base.weekly, monthly: base.monthly };
  const changed = PERIODS.some((p) => draft[p] !== base[p]);
  const disabled = !sanoid || !sanoid.installed;
  const shortName = d.depth === 0 ? d.name : d.name.split("/").pop();

  const step = (p, delta) => {
    const next = { ...draft, [p]: Math.max(0, Math.min(999, draft[p] + delta)) };
    drafts.set(d.name, next);
    ctx.render();
  };
  const labels = { hourly: "Hourly", daily: "Daily", weekly: "Weekly", monthly: "Monthly" };

  return h("section", { class: "card", style: { padding: "22px" } },
    h("div", { class: "card-head" }, h("h2", { text: `${shortName} schedule` }),
      current && current.from !== d.name ? h("span", { class: "muted small", text: `Following ${current.from}` }) : null),
    h("div", { class: "muted small", style: { margin: "-6px 0 4px" }, text: "How many of each to keep" }),
    PERIODS.map((p) => h("div", { class: "line" },
      h("div", {}, labels[p], h("div", { class: "sub", text: coverage(p, draft[p]) })),
      h("div", { style: { display: "flex", alignItems: "center", gap: "6px" } },
        h("button", { class: "btn sm", type: "button", "aria-label": `Fewer ${p}`, text: "−", disabled: disabled || draft[p] === 0, onclick: () => step(p, -1) }),
        h("span", { style: { minWidth: "32px", textAlign: "center" }, text: String(draft[p]) }),
        h("button", { class: "btn sm", type: "button", "aria-label": `More ${p}`, text: "+", disabled, onclick: () => step(p, 1) })))),
    h("div", { style: { display: "flex", gap: "8px", marginTop: "14px", flexWrap: "wrap" } },
      h("button", {
        class: "btn primary", type: "button", text: "Save schedule", disabled: disabled || !changed,
        onclick: () => ctx.act(`Saving ${shortName} schedule`, async () => {
          await saveSchedule(sanoid, d.name, draft);
          drafts.delete(d.name);
          return PERIODS.every((p) => !draft[p]) ? "Automatic snapshots turned off" : "Schedule saved";
        }, ["sanoid"]),
      }),
      changed ? h("button", { class: "btn", type: "button", text: "Undo", onclick: () => { drafts.delete(d.name); ctx.render(); } }) : null,
      h("span", { style: { marginLeft: "auto" } }, info("Saved to sanoid's own config file. Sanoid checks every 15 minutes, takes snapshots that are due and removes ones past the keep count.", `/etc/sanoid/sanoid.conf  [${d.name}]`))));
}

function restoreCard(d) {
  if (!d.mountpoint || !d.mountpoint.startsWith("/")) return null;
  const path = `${d.mountpoint}/.zfs/snapshot/`;
  return h("section", { class: "card", style: { padding: "22px", display: "flex", flexDirection: "column", gap: "10px" } },
    h("h2", { style: { fontSize: "16px" }, text: "Restoring files" }),
    h("p", { style: { margin: "0", color: "#C9CFDA" }, text: "Every snapshot is a read-only folder. Copy files out of it to restore them:" }),
    h("div", { class: "code" }, h("span", { text: path }), copyButton(path)));
}
