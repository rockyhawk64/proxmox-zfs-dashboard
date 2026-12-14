// People & sharing: Samba sign-ins and what each person can open, SMB shares, and NFS exports.
// Every change goes through a dialog, so nothing changes from a single stray click.

import { h, info, copyButton, icon, iconButton, linkButton, modal, field, passwordInput } from "../util.js";
import {
  accessOf, ownerProblem, setAccessBatch, addShare, removeShare, restartContainer, startContainer, addUser, setPassword, removeUser,
  nfsMode, setNfs, passwordScore, FILES_USER, SHARE_NAME_RE, USER_NAME_RE,
} from "../data/samba.js";
import { saveConfig } from "../data/config.js";

const LEVELS = [["none", "No access"], ["r", "Read only"], ["rw", "Read & write"]];
const LEVEL_TEXT = { r: "Read only", rw: "Read & write" };
const SAMBA = ["samba", "pve"];
let filter = "";
let allPeople = false;

export function renderPeople(model, ctx) {
  const samba = model.samba;
  const ready = Boolean(samba && samba.container);
  return [
    ready ? peopleCard(samba, ctx) : null,
    sharesCard(samba, model, ctx),
    nfsCard(model, ctx),
  ];
}

// ---------- Shared bits ----------

function accessSelect(label, value) {
  return h("select", { class: "sel", "aria-label": label }, LEVELS.map(([v, t]) => h("option", { value: v, text: t, selected: v === value })));
}

function strength(pwInput) {
  const meter = h("div", { class: "meter", "aria-hidden": "true" }, h("span"), h("span"), h("span"), h("span"));
  const words = ["", "Weak", "Okay", "Good", "Strong"];
  const label = h("span", { class: "field-hint", text: "Use 8 or more characters. A few random words is easy to remember and hard to guess." });
  pwInput.addEventListener("input", () => {
    const sc = passwordScore(pwInput.value);
    meter.className = `meter ${sc ? `s${sc}` : ""}`.trim();
    label.textContent = sc ? (sc < 3 ? `${words[sc]}. Longer is better: a few random words works well.` : words[sc]) : "Use 8 or more characters. A few random words is easy to remember and hard to guess.";
  });
  return h("div", { style: { display: "flex", flexDirection: "column", gap: "6px" } }, meter, label);
}

function passwordFields() {
  const pw = passwordInput("Password");
  const again = passwordInput("Confirm password");
  return {
    nodes: [field("Password", pw.el), strength(pw.input), field("Confirm password", again.el)],
    check: () => (!pw.input.value ? "Enter a password" : pw.input.value !== again.input.value ? "The two passwords don't match" : null),
    value: () => pw.input.value,
  };
}

function accessRows(rows) {
  return h("div", { class: "access-grid" }, rows.map(([label, sel]) => h("div", { class: "access" }, h("span", { text: label }), sel)));
}

// ---------- People ----------

function peopleCard(samba, ctx) {
  const users = samba.users.filter((u) => !filter || u.name.includes(filter.toLowerCase()));
  const search = samba.users.length > 8 ? h("input", { class: "input search", type: "search", placeholder: "Find a person", value: filter, "aria-label": "Find a person" }) : null;
  if (search) search.addEventListener("input", () => { filter = search.value.trim(); ctx.render(); setTimeout(() => { const el = document.querySelector(".search"); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 0); });

  return h("section", { class: "card" },
    h("div", { class: "card-head" },
      h("div", {}, h("h2", { text: "People" }), h("div", { class: "muted small", style: { marginTop: "4px" }, text: "Sign-ins for SMB shares" })),
      h("div", { style: { display: "flex", gap: "10px", alignItems: "center" } }, search,
        h("button", { class: "btn primary", type: "button", onclick: () => addPersonDialog(samba, ctx) }, icon("plus"), "Add person"))),
    !samba.users.length ? h("div", { class: "empty", text: "No one can sign in yet." })
      : !users.length ? h("div", { class: "empty", text: "No one matches." })
        // Past a dozen people, one line each keeps the shares below within reach.
        : samba.users.length > 12
          ? h("div", { class: "people-list" }, (filter || allPeople ? users : users.slice(0, 12)).map((u) => personRow(u, samba, ctx)),
            !filter && !allPeople && users.length > 12 ? h("div", { class: "person-row" }, linkButton(`Show all ${users.length} people`, () => { allPeople = true; ctx.render(); })) : null)
          : h("div", { class: "people" }, users.map((u) => personCard(u, samba, ctx))));
}

function personRow(u, samba, ctx) {
  const open = samba.shares.map((s) => [s, accessOf(s, u.name, samba)]).filter(([, a]) => a !== "none");
  return h("div", { class: "person-row" },
    h("span", { class: "avatar", text: u.name.charAt(0).toUpperCase() }),
    h("div", { class: "person-row-main" },
      h("b", { text: u.name }),
      h("div", { class: "muted small person-row-shares" }, open.length
        ? open.map(([s, a], i) => [i ? ", " : "", s.name, a === "r" ? h("span", { class: "dim", text: " (read only)" }) : null])
        : samba.shares.length ? "No shares" : "No shares yet")),
    h("div", { class: "person-row-actions" },
      samba.shares.length ? linkButton("Edit access", () => editPersonDialog(u, samba, ctx)) : null,
      linkButton("Change password", () => passwordDialog(u, samba, ctx)),
      iconButton("trash", `Remove ${u.name}`, () => removePersonDialog(u, samba, ctx), "danger")));
}

function personCard(u, samba, ctx) {
  const access = samba.shares.map((s) => [s, accessOf(s, u.name, samba)]);
  const open = access.filter(([, a]) => a !== "none");
  return h("div", { class: "person" },
    h("div", { class: "person-head" },
      h("span", { class: "avatar", text: u.name.charAt(0).toUpperCase() }),
      h("div", { style: { flex: "1", minWidth: "0" } }, h("b", { text: u.name }),
        h("div", { class: "muted small", text: samba.shares.length ? `${open.length} of ${samba.shares.length} share${samba.shares.length === 1 ? "" : "s"}` : "No shares yet" })),
      iconButton("trash", `Remove ${u.name}`, () => removePersonDialog(u, samba, ctx), "danger")),
    open.length ? h("div", {}, open.map(([s, a]) => h("div", { class: "access" }, h("span", { text: s.name }), h("span", { class: "muted small", text: LEVEL_TEXT[a] })))) : null,
    h("div", { style: { display: "flex", gap: "16px", marginTop: "2px" } },
      samba.shares.length ? linkButton("Edit access", () => editPersonDialog(u, samba, ctx)) : null,
      linkButton("Change password", () => passwordDialog(u, samba, ctx))));
}

function addPersonDialog(samba, ctx) {
  const name = h("input", { class: "input", type: "text", autocomplete: "off", placeholder: "e.g. sam", "aria-label": "Name" });
  const pw = passwordFields();
  const sels = samba.shares.map((s) => [s.name, accessSelect(`Access to ${s.name}`, "none")]);
  modal({
    title: "Add person",
    confirmLabel: "Add person",
    body: [
      field("Name", name, "What they type to sign in. Lowercase letters, numbers, - and _."),
      ...pw.nodes,
      sels.length ? h("div", {}, h("div", { class: "field-label", style: { fontSize: "13px", marginBottom: "4px" }, text: "Access" }), accessRows(sels)) : null,
    ],
    onConfirm: () => {
      const n = name.value.trim().toLowerCase();
      if (!USER_NAME_RE.test(n)) return "Names are lowercase letters, numbers, - or _, starting with a letter, up to 32 characters.";
      if (samba.users.some((u) => u.name === n)) return `${n} already exists.`;
      const problem = pw.check();
      if (problem) return problem;
      const password = pw.value();
      const changes = sels.map(([share, sel]) => ({ share, user: n, level: sel.value })).filter((c) => c.level !== "none");
      ctx.act(`Adding ${n}`, async () => {
        await addUser(samba, n, password);
        await setAccessBatch(samba, changes, [n]);
        return `${n} added`;
      }, ["samba"]);
      return null;
    },
  });
}

function editPersonDialog(u, samba, ctx) {
  const sels = samba.shares.map((s) => {
    const sel = accessSelect(`${u.name} on ${s.name}`, accessOf(s, u.name, samba));
    if (s.usesGroups) sel.disabled = true;
    return [s, sel];
  });
  const grouped = sels.some(([s]) => s.usesGroups);
  modal({
    title: `Access for ${u.name}`,
    intro: "Computers using a changed share reconnect automatically, so the new access applies straight away. Files open on that share may need saving again.",
    body: [accessRows(sels.map(([s, sel]) => [s.name, sel])),
      grouped ? h("div", { class: "field-hint", text: "Greyed-out shares use groups in smb.conf, so they're changed there." }) : null],
    onConfirm: () => {
      const changes = sels.filter(([s, sel]) => !s.usesGroups && sel.value !== accessOf(s, u.name, samba)).map(([s, sel]) => ({ share: s.name, user: u.name, level: sel.value }));
      if (changes.length) ctx.act(`Updating access for ${u.name}`, async () => { await setAccessBatch(samba, changes); return "Access updated"; }, ["samba"]);
      return null;
    },
  });
}

function passwordDialog(u, samba, ctx) {
  const pw = passwordFields();
  modal({
    title: `New password for ${u.name}`,
    confirmLabel: "Change password",
    body: pw.nodes,
    onConfirm: () => {
      const problem = pw.check();
      if (problem) return problem;
      const password = pw.value();
      ctx.act(`Changing ${u.name}'s password`, async () => { await setPassword(samba, u.name, password); return "Password changed"; }, []);
      return null;
    },
  });
}

function removePersonDialog(u, samba, ctx) {
  modal({
    title: `Remove ${u.name}?`,
    intro: `${u.name} won't be able to sign in, and they're taken off every share. Their files stay where they are.`,
    confirmLabel: "Remove",
    danger: true,
    onConfirm: () => { ctx.act(`Removing ${u.name}`, async () => { await removeUser(samba, u.name); return `${u.name} removed`; }, ["samba"]); return null; },
  });
}

// ---------- SMB shares ----------

function datasetFor(hostPath, datasets) {
  if (!hostPath) return null;
  return [...datasets].filter((d) => typeof d.mountpoint === "string" && d.mountpoint.startsWith("/"))
    .sort((a, b) => b.mountpoint.length - a.mountpoint.length)
    .find((d) => hostPath === d.mountpoint || hostPath.startsWith(`${d.mountpoint}/`)) || null;
}

function sharesCard(samba, model, ctx) {
  const head = (sub, right) => h("div", { class: "card-head" },
    h("div", {}, h("h2", { text: "SMB shares" }), h("div", { class: "muted small", style: { marginTop: "4px" }, text: sub })), right);

  if (!samba) return h("section", { class: "card" }, head("For Windows, Mac and phones"), h("div", { class: "error", text: "Couldn't check containers for Samba. Settings has the details." }));
  const changer = samba.candidates.length > (samba.container ? 1 : 0) ? linkButton("Change", () => changeContainerDialog(samba, ctx)) : null;
  if (samba.stopped) {
    return h("section", { class: "card" }, head("For Windows, Mac and phones", changer),
      h("div", { class: "line" }, h("span", { text: `The Samba container, ${samba.stopped.id} ${samba.stopped.name}, is stopped.` }),
        h("button", { class: "btn sm", type: "button", onclick: () => ctx.act(`Starting container ${samba.stopped.id}`, async () => { await startContainer(samba.stopped.id); return "Container started"; }, ["pve", "samba"]) }, icon("play"), "Start")));
  }
  if (!samba.container) {
    return h("section", { class: "card" }, head("For Windows, Mac and phones"),
      h("div", { class: "line" }, h("span", { class: "muted", text: "No running container has Samba set up." }),
        info("Install Samba in a container. The dashboard looks in every running container for /etc/samba/smb.conf and uses the first one it finds.", null)));
  }

  const ct = samba.container;
  const address = samba.ip ? `\\\\${samba.ip}` : null;
  const rows = samba.shares.map((s) => {
    const ds = datasetFor(s.hostPath, model.datasets);
    const who = samba.users.map((u) => [u.name, accessOf(s, u.name, samba)]).filter(([, a]) => a !== "none");
    const owner = ownerProblem(s, samba);
    return h("tr", { style: { cursor: "default" } },
      h("th", { scope: "row", text: s.name }),
      h("td", {}, ds ? ds.name : h("span", { class: "muted", text: s.hostPath || s.path })),
      h("td", { title: who.length > 6 ? who.map(([n, a]) => (a === "r" ? `${n} (read only)` : n)).join(", ") : null },
        !who.length ? h("span", { class: "muted", text: "No one" })
          : who.length === samba.users.length && who.every(([, a]) => a === "rw") ? "Everyone"
            : [who.slice(0, 6).map(([n, a], i) => [i ? ", " : "", n, a === "r" ? h("span", { class: "muted", text: " (read only)" }) : null]),
              who.length > 6 ? h("span", { class: "muted", text: ` and ${who.length - 6} more` }) : null]),
      h("td", {}, h("div", { class: "tags", style: { alignItems: "center" } },
        s.pendingRestart ? [h("span", { class: "pill warn", text: "Restart needed" }),
          linkButton("Restart container", () => restartDialog(samba, ctx))] : null,
        owner && s.chownRunning ? [h("span", { class: "pill info", text: "Changing owner" }),
          info("Running in the background on the server. This updates by itself when it's done. To check on it:", owner.status)]
          : owner ? [h("span", { class: "pill warn", text: "Can't write" }),
            info([
              `Samba writes as ${FILES_USER} (${samba.filesHost.uid} on the host), but this folder belongs to ${owner.owner === 0 ? "root (0)" : owner.owner}. To hand every file in it to ${FILES_USER}, run this in the Proxmox Shell. It keeps running if the shell closes, and can take a while with many files.`,
              ...(owner.others.length ? [`${owner.others.map((c) => `CT ${c.id} ${c.name}`).join(" and ")} also ${owner.others.length === 1 ? "uses" : "use"} this folder. Any files ${owner.others.length === 1 ? "it writes" : "they write"} here change owner too, which can stop ${owner.others.length === 1 ? "it" : "them"} working. If ${owner.others.length === 1 ? "it keeps its own files in a subfolder, give that subfolder back to it" : "they keep their own files in subfolders, give those back to them"} afterwards.`] : []),
            ], owner.command)] : null,
        s.guest ? h("span", { class: "pill neutral", text: "Guests allowed" }) : null)),
      h("td", {}, h("div", { class: "actions" },
        iconButton("pencil", `Edit who can open ${s.name}`, () => editShareDialog(s, samba, ctx)),
        iconButton("trash", `Remove share ${s.name}`, () => removeShareDialog(s, samba, ctx), "danger"))));
  });

  return h("section", { class: "card", style: { padding: "6px 4px 10px" } },
    h("div", { style: { padding: "14px 16px 0" } },
      head(`For Windows, Mac and phones. Samba runs in container ${ct.id} ${ct.name}.`,
        h("div", { style: { display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap" } },
          changer,
          address ? h("div", { class: "code" }, h("span", { text: address }), copyButton(address)) : null,
          h("button", { class: "btn primary", type: "button", onclick: () => addShareDialog(samba, model, ctx) }, icon("plus"), "Add share")))),
    samba.shares.length ? h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {},
          h("th", { scope: "col", style: { width: "18%" }, text: "Share" }), h("th", { scope: "col", style: { width: "24%" }, text: "Dataset" }),
          h("th", { scope: "col", style: { width: "28%" }, text: "Who can open it" }), h("th", { scope: "col", style: { width: "20%" } }), h("th", { scope: "col", style: { width: "10%" } }))),
        h("tbody", {}, rows))) : h("div", { class: "empty", text: "No shares yet" }));
}

function changeContainerDialog(samba, ctx) {
  const sel = h("select", { class: "sel", "aria-label": "Samba container" },
    samba.candidates.map((c) => h("option", { value: String(c.id), text: `${c.id} ${c.name}`, selected: samba.container && c.id === samba.container.id })));
  modal({
    title: "Samba container",
    intro: "These running containers have /etc/samba/smb.conf. Pick the one the dashboard manages.",
    body: [field("Container", sel)],
    onConfirm: () => { ctx.act("Switching Samba container", async () => { await saveConfig({ sambaContainer: Number(sel.value) }); return "Samba container changed"; }, ["config", "samba"]); return null; },
  });
}

function addShareDialog(samba, model, ctx) {
  const shared = new Set(samba.shares.map((s) => s.hostPath).filter(Boolean));
  const available = model.datasets.filter((d) => d.depth > 0 && typeof d.mountpoint === "string" && d.mountpoint.startsWith("/") && !shared.has(d.mountpoint));
  if (!available.length) {
    modal({ title: "Add share", intro: "Every dataset is already shared. Create a new dataset first.", confirmLabel: "OK", body: [] });
    return;
  }
  const dsSel = h("select", { class: "sel", "aria-label": "Dataset" }, available.map((d) => h("option", { value: d.name, text: d.name })));
  const name = h("input", { class: "input", type: "text", "aria-label": "Share name", value: available[0].name.split("/").pop() });
  dsSel.addEventListener("change", () => { name.value = dsSel.value.split("/").pop(); });
  const sels = samba.users.map((u) => [u.name, accessSelect(`Access for ${u.name}`, "rw")]);
  modal({
    title: "Add share",
    confirmLabel: "Add share",
    body: [
      field("Dataset", dsSel),
      field("Share name", name, "What people see on the network."),
      sels.length ? h("div", {}, h("div", { class: "field-label", style: { fontSize: "13px", marginBottom: "4px" }, text: "Who can open it" }), accessRows(sels))
        : h("div", { class: "field-hint", text: "No one can sign in yet. Add people first, or give them access later." }),
    ],
    onConfirm: () => {
      const n = name.value.trim();
      if (!SHARE_NAME_RE.test(n)) return "Share names use letters, numbers, spaces, dots, dashes or underscores, and start with a letter or number.";
      if (samba.shares.some((s) => s.name.toLowerCase() === n.toLowerCase())) return `A share called ${n} already exists.`;
      const ds = available.find((d) => d.name === dsSel.value);
      const access = Object.fromEntries(sels.map(([u, sel]) => [u, sel.value]));
      ctx.act(`Sharing ${ds.name}`, () => addShare(samba, model.pve, ds, n, access), SAMBA);
      return null;
    },
  });
}

function editShareDialog(s, samba, ctx) {
  if (s.usesGroups) {
    modal({ title: `Who can open ${s.name}`, intro: "This share uses groups in smb.conf, so who can open it is changed there.", confirmLabel: "OK", body: [] });
    return;
  }
  const sels = samba.users.map((u) => [u.name, accessSelect(`Access for ${u.name}`, accessOf(s, u.name, samba))]);
  modal({
    title: `Who can open ${s.name}`,
    intro: "Computers using this share reconnect automatically, so changes apply straight away. Files open on it may need saving again.",
    body: [sels.length ? accessRows(sels) : h("div", { class: "field-hint", text: "No one can sign in yet." })],
    onConfirm: () => {
      const changes = sels.filter(([u, sel]) => sel.value !== accessOf(s, u, samba)).map(([u, sel]) => ({ share: s.name, user: u, level: sel.value }));
      if (changes.length) ctx.act(`Updating ${s.name}`, async () => { await setAccessBatch(samba, changes); return "Access updated"; }, ["samba"]);
      return null;
    },
  });
}

function removeShareDialog(s, samba, ctx) {
  modal({
    title: `Remove share ${s.name}?`,
    intro: "It stops being visible on the network. The dataset and its files are untouched.",
    confirmLabel: "Remove share",
    danger: true,
    onConfirm: () => { ctx.act(`Removing share ${s.name}`, async () => { await removeShare(samba, s.name); return `Share ${s.name} removed`; }, ["samba"]); return null; },
  });
}

function restartDialog(samba, ctx) {
  const ct = samba.container;
  modal({
    title: `Restart container ${ct.id}?`,
    intro: "Needed to finish connecting a new folder. Anyone with a share open is disconnected for a few seconds.",
    confirmLabel: "Restart",
    onConfirm: () => { ctx.act(`Restarting container ${ct.id}`, async () => { await restartContainer(samba); return "Container restarted"; }, SAMBA); return null; },
  });
}

// ---------- NFS exports ----------

function nfsCard(model, ctx) {
  const nfs = model.nfs;
  const subnet = model.pve && model.pve.subnet;
  const ip = model.pve && model.pve.ip;
  const ready = Boolean(nfs && nfs.installed);
  const stopped = ready && !nfs.active;
  const all = model.datasets.filter((d) => d.depth > 0 && typeof d.mountpoint === "string" && d.mountpoint.startsWith("/"));
  const exported = all.filter((d) => nfsMode(d.sharenfs).mode !== "off");

  const rows = exported.map((d) => {
    const m = nfsMode(d.sharenfs);
    const line = ip ? `mount -t nfs ${ip}:${d.mountpoint} /mnt/${d.name.split("/").pop()}` : null;
    return h("tr", { style: { cursor: "default" } },
      h("th", { scope: "row", text: d.name }),
      h("td", {}, m.mode === "custom" ? h("span", { class: "mono small", text: m.raw }) : m.mode === "ro" ? "Read only" : "Read & write",
        m.everyone ? h("div", { class: "small bad-text", text: "Open to any network" }) : null,
        m.subnet && m.subnet !== subnet ? h("div", { class: "muted small", text: `For ${m.subnet}` }) : null,
        m.extras && m.extras.length ? h("div", { class: "muted small mono", text: m.extras.join(", ") }) : null),
      h("td", {}, line ? h("div", { class: "code" }, h("span", { text: line }), copyButton(line)) : null),
      h("td", {}, h("div", { class: "actions" },
        iconButton("pencil", `Edit NFS for ${d.name}`, () => exportDialog(d, all, model, ctx), ""),
        iconButton("trash", `Stop exporting ${d.name}`, () => stopExportDialog(d, ctx), "danger"))));
  });

  return h("section", { class: "card", style: { padding: "6px 4px 10px" } },
    h("div", { class: "card-head", style: { padding: "14px 16px 0" } },
      h("div", {}, h("h2", { text: "NFS exports" }), h("div", { class: "muted small", style: { marginTop: "4px" }, text: subnet ? `For Linux computers on ${subnet}` : "For Linux computers on your network" })),
      h("div", { style: { display: "flex", gap: "10px", alignItems: "center" } },
        info("Saved in each dataset's own sharenfs property, so exports survive reboots and move with the pool.", "zfs get sharenfs"),
        h("button", { class: "btn primary", type: "button", disabled: !ready || !subnet, onclick: () => exportDialog(null, all, model, ctx) }, icon("plus"), "Add export"))),
    !ready ? h("div", { class: "line", style: { padding: "4px 16px 10px" } },
      h("span", { class: "muted", text: "Needs the NFS server on the host. Run this in the Proxmox Shell, then refresh." }),
      h("div", { class: "code" }, h("span", { text: "apt install nfs-kernel-server" }), copyButton("apt install nfs-kernel-server"))) : null,
    stopped ? h("div", { class: "line", style: { padding: "4px 16px 10px" } },
      h("span", { class: "warn-text", text: exported.length ? "The NFS server isn't running, so these exports can't be reached. Start it in the Proxmox Shell:" : "The NFS server isn't running. Start it in the Proxmox Shell:" }),
      h("div", { class: "code" }, h("span", { text: "systemctl enable --now nfs-server" }), copyButton("systemctl enable --now nfs-server"))) : null,
    rows.length ? h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {}, h("th", { scope: "col", style: { width: "26%" }, text: "Dataset" }), h("th", { scope: "col", style: { width: "16%" }, text: "Access" }), h("th", { scope: "col", text: "Connect from Linux" }), h("th", { scope: "col", style: { width: "10%" } }))),
        h("tbody", {}, rows))) : h("div", { class: "empty", text: "No exports" }));
}

function exportDialog(d, all, model, ctx) {
  const subnet = model.pve.subnet;
  const choices = d ? [d] : all.filter((x) => nfsMode(x.sharenfs).mode === "off");
  if (!choices.length) {
    modal({ title: "Add export", intro: "Every dataset is already exported.", confirmLabel: "OK", body: [] });
    return;
  }
  const dsSel = h("select", { class: "sel", "aria-label": "Dataset", disabled: Boolean(d) }, choices.map((x) => h("option", { value: x.name, text: x.name })));
  const cur = d ? nfsMode(d.sharenfs) : null;
  const current = cur ? cur.mode : "rw";
  const replaced = cur && (cur.everyone || cur.mode === "custom" || (cur.extras && cur.extras.length) || (cur.subnet && cur.subnet !== subnet));
  const access = h("select", { class: "sel", "aria-label": "Access" },
    [["ro", "Read only"], ["rw", "Read & write"]].map(([v, t]) => h("option", { value: v, text: t, selected: v === current })));
  modal({
    title: d ? `NFS for ${d.name}` : "Add export",
    intro: replaced ? `Saving replaces its current options (${d.sharenfs}) with access for ${subnet} only.` : null,
    confirmLabel: d ? "Save" : "Add export",
    body: [field("Dataset", dsSel), field("Access", access, `Any computer on ${subnet} can connect. Files keep their owner numbers, so Linux users need matching IDs to write.`)],
    onConfirm: () => { ctx.act(`Updating NFS for ${dsSel.value}`, async () => { await setNfs(dsSel.value, access.value, subnet); return "NFS updated"; }, ["datasets"]); return null; },
  });
}

function stopExportDialog(d, ctx) {
  modal({
    title: `Stop exporting ${d.name}?`,
    intro: "Linux computers that have it mounted lose access. The files are untouched.",
    confirmLabel: "Stop exporting",
    danger: true,
    onConfirm: () => { ctx.act(`Stopping NFS for ${d.name}`, async () => { await setNfs(d.name, "off"); return "Export removed"; }, ["datasets"]); return null; },
  });
}
