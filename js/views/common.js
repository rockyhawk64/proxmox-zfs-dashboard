// Pieces used on more than one page: drive status, drive chips and boxes, pool layout.

import { h, powerOn, titleState, stateClass, bytesSI, num } from "../util.js";

// What to call a drive's condition. ZFS's own state wins; SMART adds a warning on top of "Online".
export function driveStatus(d, pool) {
  const resilvering = pool && pool.scan && pool.scan.kind === "resilver" && pool.scan.running && (d.replacing || d.resilvering);
  if (resilvering) {
    const p = pool.scan.percent;
    return { cls: "info", label: p === null ? "Copying" : `Copying ${Math.floor(p)}%` };
  }
  const state = String(d.state || "").toUpperCase();
  if (state === "AVAIL") return { cls: "ok", label: "Spare, ready" };
  if (state === "INUSE") return { cls: "info", label: "Spare, in use" };
  if (state === "ONLINE") {
    if (d.smart && d.smart.passed === false) return { cls: "bad", label: "SMART failed" };
    const t = d.smart && d.smart.tests;
    if (t && ((t.short && t.short.passed === false) || (t.long && t.long.passed === false))) return { cls: "warn", label: "Self-test failed" };
    if (d.read + d.write + d.cksum > 0) return { cls: "warn", label: "Errors" };
    return { cls: "ok", label: "Healthy" };
  }
  return { cls: stateClass(state), label: titleState(state) };
}

export function driveFacts(d) {
  const s = d.smart;
  const bits = [];
  if (s && Number.isFinite(s.temp)) bits.push(`${Math.round(s.temp)} °C`);
  const on = s ? powerOn(s.hours) : null;
  if (on) bits.push(on);
  return bits.join(", ");
}

export function capacityLabel(d) {
  return Number.isFinite(num(d.capacity)) ? bytesSI(d.capacity) : "";
}

// Compact chip for the Overview.
export function driveChip(d, pool, onClick) {
  const st = driveStatus(d, pool);
  const sub = st.cls === "ok" ? driveFacts(d) || "Healthy" : st.label;
  const on = d.smart ? powerOn(d.smart.hours) : null;
  return h("button", { class: `chip ${st.cls === "ok" ? "" : st.cls}`.trim(), type: "button", onclick: onClick, title: on ? `Powered on for ${on}` : d.name },
    h("span", { class: `led ${st.cls === "ok" ? "" : st.cls}`.trim() }),
    h("span", {},
      h("span", { class: "chip-name", text: [d.display, capacityLabel(d)].filter(Boolean).join(" ") }),
      h("br"),
      h("span", { class: `chip-sub ${st.cls === "ok" ? "" : st.cls}`.trim(), text: sub })));
}

// Upright drive box for the Drives page.
export function driveBox(d, pool, selected, onClick) {
  const st = driveStatus(d, pool);
  const s = d.smart;
  const lines = [];
  if (st.cls === "info" && pool.scan && pool.scan.percent !== null) {
    lines.push(h("div", { class: "bar" }, h("div", { style: { width: `${Math.floor(pool.scan.percent)}%` } })));
  } else if (s && Number.isFinite(s.temp)) {
    lines.push(h("div", { text: `${Math.round(s.temp)} °C` }));
  }
  const bad = s ? [s.reallocated, s.pending, s.mediaErrors].map(num).filter((v) => Number.isFinite(v) && v > 0) : [];
  if (bad.length) lines.push(h("div", { class: "chip-sub warn", text: `${bad.reduce((a, b) => a + b, 0)} bad sectors` }));

  return h("button", {
    class: `dbox ${selected ? "sel" : ""} ${st.cls === "warn" || st.cls === "bad" ? st.cls : ""}`.replace(/\s+/g, " ").trim(),
    type: "button", onclick: onClick, "aria-pressed": selected ? "true" : "false", title: d.name,
  },
  h("span", { class: "dbox-top" },
    h("span", { class: `led ${st.cls === "ok" ? "" : st.cls}`.trim() }),
    h("span", { class: "muted small", text: d.kernelName || "" })),
  h("span", { class: "dbox-name", text: d.display }),
  h("span", { class: "muted", text: capacityLabel(d) }),
  d.smart && d.smart.nvme ? h("span", { class: "muted small", text: "NVMe" }) : null,
  h("span", { class: "grow" }),
  lines,
  h("span", { class: "mono muted small", text: d.serial || "" }),
  h("span", { class: `pill ${st.cls === "idle" ? "neutral" : st.cls}`, text: st.label }));
}

// A pool drawn as groups of boxes joined by brackets.
export function poolLayout(pool, selectedId, onSelect) {
  return h("div", { class: "groups" },
    pool.groups.map((g) => {
      const size = g.disks.map((d) => num(d.capacity)).filter(Number.isFinite);
      const label = g.label;
      const extra = [g.disks.length > 1 ? `${g.disks.length} drives` : null, size.length ? bytesSI(Math.min(...size)) + (g.kind === "mirror" ? " each" : "") : null].filter(Boolean).join(", ");
      return h("div", { class: `group ${g.disks.length < 2 ? "single" : ""}`.trim() },
        h("div", { class: "boxes" }, g.disks.map((d) => driveBox(d, pool, d.id === selectedId, () => onSelect(d)))),
        h("div", { class: "bracket" }),
        h("div", { class: "group-label" }, label, extra ? h("div", { class: "muted small", text: extra }) : null));
    }));
}

export function placeholder(title, text) {
  return h("section", { class: "card placeholder" }, h("h2", { text: title }), h("p", { class: "muted", text }));
}

// "2 hours ago", "yesterday", "12 days ago" from an age in hours.
export function agoText(hours) {
  if (hours === null || hours === undefined || !Number.isFinite(hours)) return "";
  if (hours < 1) return "within the last hour";
  if (hours < 24) return `${Math.round(hours)} hour${Math.round(hours) === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 60) return `${days} days ago`;
  return `${Math.round(days / 30)} months ago`;
}

export function shortDate(date) {
  if (!date) return "";
  const now = new Date();
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

// One summary of scrubs and SMART self-tests, used by Overview and Settings.
export function healthSummary(model) {
  const disks = (model.disks || []).filter((d) => d.smart && (d.smart.available || d.smart.tests));
  const latest = (kind) => {
    const done = disks.map((d) => ({ d, t: d.smart.tests && d.smart.tests[kind] })).filter((x) => x.t);
    if (!done.length) return null;
    const hoursAgo = Math.min(...done.map((x) => (x.t.hoursAgo === null ? Infinity : x.t.hoursAgo)));
    return { hoursAgo: Number.isFinite(hoursAgo) ? hoursAgo : null, tested: done.length, failed: done.filter((x) => x.t.passed === false).map((x) => x.d) };
  };
  const running = disks.filter((d) => d.smart.tests && d.smart.tests.running);
  const pools = (model.pools || []).map((p) => ({ pool: p, scrub: p.lastScrub || null, scanning: p.scan && p.scan.running && p.scan.kind === "scrub" }));
  const scrubErrors = pools.filter((x) => x.scrub && x.scrub.errors > 0);
  const quick = latest("short");
  const full = latest("long");
  const problems = (quick ? quick.failed.length : 0) + (full ? full.failed.length : 0) + scrubErrors.length;
  return { quick, full, running, pools, problems, drives: disks.length };
}
