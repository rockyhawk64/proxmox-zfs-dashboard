// People & sharing: Samba logins, what each person can open, SMB shares, and NFS exports.

import { h, info, copyButton } from "../util.js";
import { accessOf, ownerProblem, setAccess, addShare, removeShare, restartContainer, addUser, setPassword, removeUser, nfsMode, setNfs, FILES_USER } from "../data/samba.js";
import { saveConfig } from "../data/config.js";

const LEVELS = [["none", "No access"], ["r", "Read only"], ["rw", "Read & write"]];

export function renderPeople(model, ctx) {
  const samba = model.samba;
  const datasets = model.datasets.filter((d) => d.depth > 0);
  return [
    samba && samba.container ? sambaHeader(samba, ctx) : noSamba(samba),
    samba && samba.container && ctx.state.addPerson ? addPersonForm(samba, ctx) : null,
    samba && samba.container ? peopleCards(samba, ctx) : null,
    samba && samba.container ? sharesCard(samba, model, datasets, ctx) : null,
    nfsCard(model, datasets, ctx),
  ];
}

function confirmButton(label, confirmLabel, onConfirm) {
  let armed = false;
  let timer = null;
  const btn = h("button", { class: "btn sm danger", type: "button", text: label });
  btn.addEventListener("click", () => {
    if (armed) { clearTimeout(timer); onConfirm(); return; }
    armed = true;
    btn.textContent = confirmLabel;
    btn.classList.add("confirm");
    timer = setTimeout(() => { armed = false; btn.textContent = label; btn.classList.remove("confirm"); }, 4000);
  });
  return btn;
}

function noSamba(samba) {
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: "SMB sharing" }),
      info("The dashboard looks in every running container for /etc/samba/smb.conf. The README has the steps for setting one up.", null)),
    h("div", { class: "muted", text: samba ? "No running container has Samba set up." : "Couldn't check containers for Samba." }));
}

function sambaHeader(samba, ctx) {
  const ct = samba.container;
  const others = samba.candidates.filter((c) => c.id !== ct.id);
  const address = samba.ip ? `\\\\${samba.ip}` : null;
  return h("section", { class: "card", style: { display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "16px" } },
    h("div", {},
      h("h2", { text: "SMB sharing" }),
      h("div", { class: "muted small", style: { marginTop: "4px" }, text: `Samba in container ${ct.id} ${ct.name}` })),
    h("div", { style: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } },
      address ? h("div", { class: "code" }, h("span", { text: address }), copyButton(address)) : null,
      others.length ? h("select", {
        class: "sel", "aria-label": "Samba container",
        onchange: (e) => ctx.act("Switching Samba container", async () => { await saveConfig({ sambaContainer: Number(e.target.value) }); return "Samba container changed"; }),
      }, h("option", { value: String(ct.id), text: `Change container`, selected: true }), others.map((c) => h("option", { value: String(c.id), text: `${c.id} ${c.name}` }))) : null,
      h("button", { class: "btn primary", type: "button", text: "Add person", onclick: () => ctx.set({ addPerson: true }) })));
}

function addPersonForm(samba, ctx) {
  const name = h("input", { class: "input", type: "text", placeholder: "e.g. sam", autocomplete: "off", "aria-label": "Name" });
  const pw = h("input", { class: "input", type: "password", autocomplete: "new-password", "aria-label": "Password" });
  const show = h("button", { class: "btn sm", type: "button", text: "Show", onclick: () => { pw.type = pw.type === "password" ? "text" : "password"; show.textContent = pw.type === "password" ? "Show" : "Hide"; } });
  setTimeout(() => name.focus(), 0);
  const submit = () => {
    const n = name.value.trim().toLowerCase();
    const p = pw.value;
    ctx.act(`Adding ${n || "person"}`, async () => {
      await addUser(samba, n, p);
      ctx.set({ addPerson: false });
      return `${n} added. Give them access to shares below.`;
    });
  };
  return h("section", { class: "card", style: { padding: "22px" } },
    h("div", { class: "card-head" }, h("h2", { text: "Add person" })),
    h("div", { class: "form-grid" },
      h("label", { class: "field" }, h("span", { text: "Name (what they type to sign in)" }), name),
      h("label", { class: "field" }, h("span", { text: "Password" }), h("div", { style: { display: "flex", gap: "8px" } }, pw, show))),
    h("div", { style: { display: "flex", gap: "8px", marginTop: "16px" } },
      h("button", { class: "btn primary", type: "button", text: "Add", onclick: submit }),
      h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => ctx.set({ addPerson: false }) })));
}

function peopleCards(samba, ctx) {
  if (!samba.users.length) {
    return h("section", { class: "card empty", text: "No one can sign in yet. Add a person to get started." });
  }
  const shares = samba.shares;
  return h("section", { class: "people" }, samba.users.map((u) => {
    const count = shares.filter((s) => accessOf(s, u.name, samba) !== "none").length;
    const pwOpen = ctx.state.pwFor === u.name;
    const pw = h("input", { class: "input", type: "password", autocomplete: "new-password", "aria-label": `New password for ${u.name}`, style: { flex: "1" } });
    return h("div", { class: "person" },
      h("div", { class: "person-head" },
        h("span", { class: "avatar", text: u.name.charAt(0).toUpperCase() }),
        h("div", { style: { flex: "1" } }, h("b", { text: u.name }), h("div", { class: "muted small", text: `${count} of ${shares.length} share${shares.length === 1 ? "" : "s"}` }))),
      shares.length ? shares.map((s) => {
        const sel = h("select", { class: "sel", "aria-label": `${u.name} on ${s.name}`, disabled: s.usesGroups },
          LEVELS.map(([v, t]) => h("option", { value: v, text: t, selected: v === accessOf(s, u.name, samba) })));
        sel.addEventListener("change", () => ctx.act(`Updating ${u.name} on ${s.name}`, async () => { await setAccess(samba, s.name, u.name, sel.value); return "Access updated"; }));
        return h("div", { class: "access" },
          h("span", {}, s.name, s.usesGroups ? h("span", { class: "muted small", text: "  set by groups in smb.conf" }) : null),
          sel);
      }) : h("div", { class: "muted small", text: "No shares yet" }),
      pwOpen ? h("div", { style: { display: "flex", gap: "8px", marginTop: "4px" } }, pw,
        h("button", { class: "btn sm primary", type: "button", text: "Save", onclick: () => ctx.act(`Changing ${u.name}'s password`, async () => { await setPassword(samba, u.name, pw.value); ctx.set({ pwFor: null }); return "Password changed"; }) }),
        h("button", { class: "btn sm", type: "button", text: "Cancel", onclick: () => ctx.set({ pwFor: null }) })) : null,
      h("div", { style: { display: "flex", gap: "8px", marginTop: "4px" } },
        pwOpen ? null : h("button", { class: "btn sm", type: "button", text: "Change password", onclick: () => ctx.set({ pwFor: u.name }) }),
        h("span", { style: { flex: "1" } }),
        confirmButton("Remove", "Confirm remove", () => ctx.act(`Removing ${u.name}`, async () => { await removeUser(samba, u.name); return `${u.name} removed. Their files are untouched.`; }))));
  }));
}

function datasetFor(hostPath, datasets) {
  if (!hostPath) return null;
  return [...datasets].sort((a, b) => b.mountpoint.length - a.mountpoint.length)
    .find((d) => typeof d.mountpoint === "string" && (hostPath === d.mountpoint || hostPath.startsWith(`${d.mountpoint}/`))) || null;
}

function sharesCard(samba, model, datasets, ctx) {
  const rows = samba.shares.map((s) => {
    const ds = datasetFor(s.hostPath, model.datasets);
    const who = samba.users.map((u) => [u.name, accessOf(s, u.name, samba)]).filter(([, a]) => a !== "none");
    const owner = ownerProblem(s, samba);
    return h("tr", { style: { cursor: "default" } },
      h("th", { scope: "row", text: s.name }),
      h("td", {}, ds ? ds.name : h("span", { class: "muted", text: s.hostPath || s.path })),
      h("td", {}, who.length ? who.map(([n, a], i) => [i ? ", " : "", n, a === "r" ? h("span", { class: "muted", text: " (read only)" }) : null]) : h("span", { class: "muted", text: "No one" })),
      h("td", {}, h("div", { class: "tags", style: { alignItems: "center" } },
        s.pendingRestart ? [h("span", { class: "pill warn", text: "Restart needed" }),
          h("button", { class: "btn sm", type: "button", text: "Restart container", onclick: () => ctx.act(`Restarting container ${samba.container.id}`, async () => { await restartContainer(samba); return "Container restarted"; }) })] : null,
        owner ? [h("span", { class: "pill warn", text: "Can't write" }),
          info(`Samba writes as ${FILES_USER}, which is ${samba.filesHost.uid} on the host, but this folder belongs to ${owner.owner}. To hand every file in it to ${FILES_USER}, run:`, owner.command)] : null,
        s.guest ? h("span", { class: "pill neutral", text: "Guests allowed" }) : null)),
      h("td", { style: { textAlign: "right" } },
        confirmButton("Remove", "Confirm remove", () => ctx.act(`Removing share ${s.name}`, async () => { await removeShare(samba, s.name); return `Share ${s.name} removed. The files are untouched.`; }))));
  });

  const sharedPaths = new Set(samba.shares.map((s) => s.hostPath).filter(Boolean));
  const available = datasets.filter((d) => typeof d.mountpoint === "string" && d.mountpoint.startsWith("/") && !sharedPaths.has(d.mountpoint));
  const dsSel = h("select", { class: "sel", "aria-label": "Dataset to share" },
    available.length ? available.map((d) => h("option", { value: d.name, text: d.name })) : h("option", { text: "Every dataset is shared" }));
  const name = h("input", { class: "input", type: "text", "aria-label": "Share name", value: available[0] ? available[0].name.split("/").pop() : "" });
  dsSel.addEventListener("change", () => { name.value = dsSel.value.split("/").pop(); });
  const everyone = h("input", { type: "checkbox", checked: true });

  return h("section", { class: "card", style: { padding: "6px 4px 16px" } },
    h("div", { class: "card-head", style: { padding: "14px 16px 0" } }, h("h2", { text: "Shares" })),
    samba.shares.length ? h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {},
          h("th", { scope: "col", text: "Share" }), h("th", { scope: "col", text: "Dataset" }),
          h("th", { scope: "col", text: "Who can open it" }), h("th", { scope: "col", text: "" }), h("th", { scope: "col", text: "" }))),
        h("tbody", {}, rows))) : h("div", { class: "empty", text: "No shares yet" }),
    h("div", { style: { display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap", padding: "12px 16px 0", borderTop: "1px solid var(--line)" } },
      h("b", { style: { fontSize: "14px" }, text: "Share a dataset" }),
      dsSel, name,
      h("label", { class: "check" }, everyone, "Everyone can read & write"),
      h("button", { class: "btn sm primary", type: "button", text: "Share", disabled: !available.length,
        onclick: () => {
          const ds = available.find((d) => d.name === dsSel.value);
          ctx.act(`Sharing ${ds.name}`, () => addShare(samba, model.pve, ds, name.value.trim(), everyone.checked));
        } })));
}

function nfsCard(model, datasets, ctx) {
  const nfs = model.nfs;
  const subnet = model.pve && model.pve.subnet;
  const ip = model.pve && model.pve.ip;
  const ready = nfs && nfs.installed;
  const list = datasets.filter((d) => typeof d.mountpoint === "string" && d.mountpoint.startsWith("/"));

  return h("section", { class: "card", style: { padding: "6px 4px 12px" } },
    h("div", { class: "card-head", style: { padding: "14px 16px 0" } },
      h("div", {}, h("h2", { text: "NFS" }), h("div", { class: "muted small", style: { marginTop: "4px" }, text: subnet ? `For Linux computers on ${subnet}` : "For Linux computers on your network" })),
      info("Stored in each dataset's own sharenfs property, so it survives reboots and moves with the pool.", "zfs get sharenfs")),
    !ready ? h("div", { style: { display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap", padding: "0 16px 12px" } },
      h("span", { class: "muted", text: "Needs the NFS server on the host. Run this in the Proxmox Shell, then refresh:" }),
      h("div", { class: "code" }, h("span", { text: "apt install nfs-kernel-server" }), copyButton("apt install nfs-kernel-server"))) : null,
    list.length ? h("div", { class: "tablewrap" },
      h("table", { class: "t" },
        h("thead", {}, h("tr", {}, h("th", { scope: "col", style: { width: "28%" }, text: "Dataset" }), h("th", { scope: "col", style: { width: "22%" }, text: "Access" }), h("th", { scope: "col", text: "Connect" }))),
        h("tbody", {}, list.map((d) => {
          const m = nfsMode(d.sharenfs);
          const opts = [["off", "Off"], ["ro", "Read only"], ["rw", "Read & write"]];
          if (m.mode === "custom") opts.push(["custom", `Custom: ${m.raw}`]);
          const sel = h("select", { class: "sel", "aria-label": `NFS for ${d.name}`, disabled: !ready || !subnet },
            opts.map(([v, t]) => h("option", { value: v, text: t, selected: v === m.mode, disabled: v === "custom" })));
          sel.addEventListener("change", () => ctx.act(`Updating NFS for ${d.name}`, async () => { await setNfs(d.name, sel.value, subnet); return "NFS updated"; }));
          const line = m.mode !== "off" && ip ? `mount -t nfs ${ip}:${d.mountpoint} /mnt/${d.name.split("/").pop()}` : null;
          return h("tr", { style: { cursor: "default" } },
            h("th", { scope: "row", text: d.name }),
            h("td", {}, sel, m.mode !== "off" && m.subnet && m.subnet !== subnet ? h("div", { class: "muted small", style: { marginTop: "4px" }, text: `For ${m.subnet}` }) : null),
            h("td", {}, line ? h("div", { class: "code" }, h("span", { text: line }), copyButton(line)) : h("span", { class: "muted", text: "—" })));
        })))) : h("div", { class: "empty", text: "No datasets yet" }));
}
