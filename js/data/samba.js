// Samba runs in a container. Its smb.conf, user list and groups are the source of truth;
// the dashboard only edits the share sections and users you change.

import { run, runLoose, runInput, logged } from "../util.js";
import { parseIni, serialiseIni, setKey } from "./ini.js";
import { hostUid } from "./pve.js";

const SKIP_SECTIONS = ["global", "homes", "printers", "print$"];
const CONF = "/etc/samba/smb.conf";
// The account shares write files as, when it exists (created in the setup steps).
export const FILES_USER = "nas";

export async function loadSamba(pve, config) {
  const containers = pve.containers;
  const running = containers.filter((c) => c.status === "running");
  // One quick look through each running container's root (/proc/<pid>/root) instead of a pct exec per container.
  const check = `for id in "$@"; do pid=$(lxc-info -n "$id" -p -H 2>/dev/null); [ -n "$pid" ] && [ -f "/proc/$pid/root${CONF}" ] && echo "$id"; done; true`;
  const found0 = running.length ? await logged("samba check", run(["sh", "-c", check, "sh", ...running.map((c) => String(c.id))])).catch(() => "") : "";
  const ids = new Set(String(found0).split("\n").map((l) => Number(l.trim())).filter(Boolean));
  const found = running.filter((c) => ids.has(c.id));
  // The container picked before is stopped: say so instead of quietly using another one.
  const chosen = containers.find((c) => c.id === Number(config && config.sambaContainer));
  if (chosen && chosen.status !== "running") return { container: null, stopped: chosen, candidates: found, users: [], shares: [] };
  if (!found.length) return { container: null, candidates: [], users: [], shares: [] };

  const ct = found.find((c) => c.id === Number(config && config.sambaContainer)) || found[0];
  const script = `pdbedit -L 2>/dev/null; echo @@; getent group; echo @@; getent passwd; echo @@; hostname -I; echo @@; cat ${CONF}`;
  const out = await logged(`samba CT ${ct.id}`, run(["timeout", "30", "pct", "exec", String(ct.id), "--", "sh", "-c", script]));
  const [pdb = "", grp = "", pw = "", ipText = "", conf = ""] = out.split(/\n?@@\n/);

  const passwd = new Map();
  for (const l of pw.split("\n")) { const p = l.split(":"); if (p.length > 3) passwd.set(p[0], { uid: Number(p[2]), gid: Number(p[3]) }); }
  const groups = new Map();
  for (const l of grp.split("\n")) { const p = l.split(":"); if (p.length > 3) groups.set(p[0], { gid: Number(p[2]), members: p[3] ? p[3].split(",").filter(Boolean) : [] }); }
  const users = pdb.split("\n").map((l) => l.split(":")[0].trim()).filter(Boolean).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((name) => ({ name }));

  const pendingKeys = ct.pending || new Set();

  const ini = parseIni(conf);
  const files = passwd.get(FILES_USER) || null;
  const filesHost = files ? { uid: hostUid(ct, files.uid, "u"), gid: hostUid(ct, files.gid, "g") } : null;

  const shares = ini.sections.filter((s) => !SKIP_SECTIONS.includes(s.name.toLowerCase()) && s.values.path).map((s) => {
    const v = s.values;
    const mount = mountFor(v.path, ct.mounts);
    const lists = { valid: tokens(v["valid users"]), read: tokens(v["read list"]), write: tokens(v["write list"]), invalid: tokens(v["invalid users"]) };
    return {
      name: s.name,
      path: v.path,
      hostPath: mount ? mount.source.replace(/\/$/, "") + v.path.slice(mount.target.replace(/\/$/, "").length) : null,
      pendingRestart: Boolean(mount && pendingKeys.has(mount.key)),
      lists,
      readOnly: /^(yes|true|1)$/i.test(v["read only"] || (v.writeable || v.writable ? (/^(yes|true|1)$/i.test(v.writeable || v.writable) ? "no" : "yes") : "yes")),
      forceUser: v["force user"] || null,
      guest: /^(yes|true|1)$/i.test(v["guest ok"] || v.public || "no"),
      usesGroups: Object.values(lists).some((l) => l.some((t) => /^[@+&]/.test(t))),
      ownerUid: null,
    };
  });

  // Who owns each shared folder on the host, to spot shares Samba can't write to.
  const owned = shares.filter((s) => s.hostPath);
  if (owned.length) {
    const statOut = await logged("share owners", run(["stat", "-c", "%u", ...owned.map((s) => s.hostPath)])).catch(() => "");
    statOut.split("\n").forEach((u, i) => { if (owned[i] && u.trim()) owned[i].ownerUid = Number(u.trim()); });
    // An ownership change started from a share's (i) runs as a systemd unit; while it runs, the share says so.
    const active = await logged("share chown jobs", runLoose(["systemctl", "is-active", ...owned.map((s) => `${chownUnit(s)}.service`)])).catch(() => "");
    String(active).split("\n").forEach((a, i) => { if (owned[i]) owned[i].chownRunning = ["active", "activating"].includes(a.trim()); });
    // Other containers that mount the same folder (or a folder inside or around it) and may write their own files there.
    for (const s of owned) {
      const inside = (a, b) => a === b || a.startsWith(`${b}/`);
      s.alsoUsedBy = pve.containers.filter((c) => c.id !== ct.id && c.mounts.some((m) => {
        const src = m.source.replace(/\/$/, "");
        return inside(src, s.hostPath) || inside(s.hostPath, src);
      }));
    }
  }

  return {
    container: ct,
    candidates: found,
    ip: ipText.trim().split(/\s+/)[0] || null,
    users,
    groups,
    passwd,
    shares,
    conf,
    filesHost,
  };
}

function tokens(value) {
  if (!value) return [];
  return String(value).match(/"[^"]*"|[^\s,]+/g).map((t) => t.replace(/^"|"$/g, "")).filter(Boolean);
}

function expand(list, samba) {
  const out = new Set();
  for (const t of list) {
    const g = t.match(/^[@+&]+(.+)$/);
    if (g) {
      const group = samba.groups.get(g[1]);
      if (!group) continue;
      for (const m of group.members) out.add(m);
      // People whose primary group it is aren't listed as members.
      for (const [name, p] of samba.passwd) if (p.gid === group.gid) out.add(name);
    } else out.add(t);
  }
  return out;
}

function mountFor(ctPath, mounts) {
  if (!ctPath) return null;
  return [...mounts].sort((a, b) => b.target.length - a.target.length)
    .find((m) => ctPath === m.target || ctPath.startsWith(`${m.target.replace(/\/$/, "")}/`)) || null;
}

// "rw", "r" or "none" for one person on one share, following Samba's own rules.
export function accessOf(share, user, samba) {
  if (expand(share.lists.invalid, samba).has(user)) return "none";
  if (share.lists.valid.length && !expand(share.lists.valid, samba).has(user)) return "none";
  if (expand(share.lists.read, samba).has(user)) return "r";
  if (!share.readOnly || expand(share.lists.write, samba).has(user)) return "rw";
  return "r";
}

// Whether Samba can write into the share's folder: shares write as the "nas" account.
export function chownUnit(share) {
  return `zfs-dashboard-chown-${String(share.name).replace(/[^A-Za-z0-9_.-]/g, "-")}`;
}

// The command runs as a background systemd unit, so it keeps going if the shell closes,
// and the share can show it's still running.
export function ownerProblem(share, samba) {
  if (!samba.filesHost || !share.forceUser || share.forceUser !== FILES_USER || share.ownerUid === null) return null;
  if (share.ownerUid === samba.filesHost.uid) return null;
  const unit = chownUnit(share);
  return {
    command: `systemd-run --unit=${unit} chown -R ${samba.filesHost.uid}:${samba.filesHost.gid} ${share.hostPath}`,
    status: `systemctl status ${unit}`,
    owner: share.ownerUid,
    others: share.alsoUsedBy || [],
  };
}

// ---------- Changes ----------

function ctExec(samba, argv) {
  return run(["pct", "exec", String(samba.container.id), "--", ...argv]);
}

// Validate with testparm, keep a .bak, swap in and reload. A bad config never replaces the good one.
async function writeConf(samba, text) {
  const script = `set -e
tmp=${CONF}.zfs-dashboard
cat > "$tmp"
if ! testparm -s "$tmp" >/dev/null; then rm -f "$tmp"; exit 1; fi
cp ${CONF} ${CONF}.bak
mv "$tmp" ${CONF}
smbcontrol all reload-config 2>/dev/null || systemctl reload smbd 2>/dev/null || true`;
  await runInput(["pct", "exec", String(samba.container.id), "--", "sh", "-c", script], text);
}

function editShares(samba, fn) {
  const ini = parseIni(samba.conf);
  fn(ini);
  return writeConf(samba, serialiseIni(ini));
}

// Samba works out read or write access when a share is opened, so open connections keep their old access.
// Closing them makes computers reconnect straight away (Windows and macOS do this by themselves).
async function reconnect(samba, shareNames) {
  for (const name of new Set(shareNames)) {
    await run(["pct", "exec", String(samba.container.id), "--", "smbcontrol", "all", "close-share", name]).catch(() => {});
  }
}

function section(ini, name) {
  const s = ini.sections.find((x) => x.name === name);
  if (!s) throw new Error(`Share ${name} not found in smb.conf`);
  return s;
}

// Rewrite who can open a share from a map of user → "rw" | "r" | "none".
function applyAccess(s, access) {
  const valid = Object.keys(access).filter((u) => access[u] !== "none");
  const readers = valid.filter((u) => access[u] === "r");
  // An empty "valid users" would mean everyone, so an unused share names an account that can't log in.
  setKey(s, "valid users", valid.length ? valid.join(" ") : "nobody");
  setKey(s, "read list", readers.length ? readers.join(" ") : null);
  setKey(s, "write list", null);
  setKey(s, "read only", "no", ["writeable", "writable"]);
}

// Apply several access changes in one smb.conf write: [{ share, user, level }].
// extraUsers: people just added, who aren't in samba.users yet.
export function setAccessBatch(samba, changes, extraUsers = []) {
  const people = [...samba.users.map((u) => u.name), ...extraUsers];
  const byShare = new Map();
  for (const c of changes) {
    if (!byShare.has(c.share)) {
      const share = samba.shares.find((s) => s.name === c.share);
      byShare.set(c.share, Object.fromEntries(people.map((u) => [u, extraUsers.includes(u) ? "none" : accessOf(share, u, samba)])));
    }
    byShare.get(c.share)[c.user] = c.level;
  }
  if (!byShare.size) return Promise.resolve();
  return editShares(samba, (ini) => { for (const [name, access] of byShare) applyAccess(section(ini, name), access); })
    .then(() => reconnect(samba, [...byShare.keys()]));
}

export const SHARE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,79}$/;
export const USER_NAME_RE = /^[a-z_][a-z0-9_-]{0,31}$/;

export async function addShare(samba, pve, dataset, name, access) {
  const ct = samba.container;
  if (!SHARE_NAME_RE.test(name)) throw new Error("Use letters, numbers, spaces, dots, dashes or underscores for the share name");
  if (samba.shares.some((s) => s.name.toLowerCase() === name.toLowerCase())) throw new Error(`A share called ${name} already exists`);

  // Make the dataset visible inside the Samba container, unless a bind mount already covers it.
  let ctPath;
  const existing = [...ct.mounts].sort((a, b) => b.source.length - a.source.length)
    .find((m) => dataset.mountpoint === m.source || dataset.mountpoint.startsWith(`${m.source.replace(/\/$/, "")}/`));
  let restart = false;
  if (existing) {
    ctPath = existing.target.replace(/\/$/, "") + dataset.mountpoint.slice(existing.source.replace(/\/$/, "").length);
  } else {
    let mp = 0;
    while (ct.usedMp.has(mp)) mp++;
    ctPath = `/mnt/${dataset.name.split("/").pop()}`;
    await run(["pct", "set", String(ct.id), `-mp${mp}`, `${dataset.mountpoint},mp=${ctPath}`]);
    const visible = await run(["sh", "-c", `pct exec ${ct.id} -- test -d '${ctPath}' && echo yes || echo no`]).catch(() => "no");
    restart = visible.trim() !== "yes";
  }

  const hasFilesUser = samba.passwd.has(FILES_USER);
  await editShares(samba, (ini) => {
    const s = { name, lines: [`\tpath = ${ctPath}`] };
    ini.sections.push(s);
    applyAccess(s, Object.fromEntries(samba.users.map((u) => [u.name, access[u.name] || "none"])));
    if (hasFilesUser) {
      setKey(s, "force user", FILES_USER);
      setKey(s, "force group", FILES_USER);
      setKey(s, "create mask", "0664");
      setKey(s, "directory mask", "0775");
    }
  });

  // A brand-new empty dataset is owned by root; hand its top folder to the files account.
  if (hasFilesUser && samba.filesHost) {
    const script = `[ -z "$(ls -A "$1")" ] && [ "$(stat -c %u "$1")" = 0 ] && chown "$2" "$1" || true`;
    await run(["sh", "-c", script, "sh", dataset.mountpoint, `${samba.filesHost.uid}:${samba.filesHost.gid}`]);
  }
  return restart ? `Share ${name} added. Restart the Samba container to finish connecting the folder.` : `Share ${name} added`;
}

export async function removeShare(samba, name) {
  await editShares(samba, (ini) => { ini.sections = ini.sections.filter((s) => s.name !== name); });
  await reconnect(samba, [name]);
}

export function restartContainer(samba) {
  return run(["pct", "reboot", String(samba.container.id)]);
}

export async function addUser(samba, name, password) {
  if (!USER_NAME_RE.test(name)) throw new Error("Names are lowercase letters, numbers, - or _, starting with a letter");
  if (!password) throw new Error("Enter a password");
  if (samba.users.some((u) => u.name === name)) throw new Error(`${name} already exists`);
  const script = `id -u "$1" >/dev/null 2>&1 || useradd -M -s /usr/sbin/nologin "$1"
if getent group ${FILES_USER} >/dev/null; then usermod -aG ${FILES_USER} "$1"; fi
smbpasswd -a -s "$1" >/dev/null`;
  await runInput(["pct", "exec", String(samba.container.id), "--", "sh", "-c", script, "sh", name], `${password}\n${password}\n`);
}

export async function setPassword(samba, name, password) {
  if (!password) throw new Error("Enter a password");
  await runInput(["pct", "exec", String(samba.container.id), "--", "smbpasswd", "-s", name], `${password}\n${password}\n`);
}

// Removes the login and the person's entries on shares. Their files stay where they are.
export async function removeUser(samba, name) {
  const had = samba.shares.filter((s) => accessOf(s, name, samba) !== "none").map((s) => s.name);
  await editShares(samba, (ini) => {
    for (const s of ini.sections) {
      if (SKIP_SECTIONS.includes(s.name.toLowerCase())) continue;
      for (const key of ["valid users", "read list", "write list", "invalid users"]) {
        const v = s.values[key];
        if (!v) continue;
        const left = tokens(v).filter((t) => t !== name);
        setKey(s, key, left.length ? left.join(" ") : key === "valid users" ? "nobody" : null);
      }
    }
  });
  await ctExec(samba, ["sh", "-c", `smbpasswd -x "$1" >/dev/null 2>&1; userdel "$1" 2>/dev/null; true`, "sh", name]);
  await reconnect(samba, had);
}

// ---------- NFS, through ZFS's own sharenfs property ----------

// sharenfs on Linux: "off", "on" (every network, read & write), or comma-separated
// options such as "rw=@192.168.50.0/24,no_root_squash". Anything else is kept as raw text.
export function nfsMode(value) {
  const v = String(value || "off").trim();
  if (v === "off") return { mode: "off" };
  if (v === "on") return { mode: "rw", everyone: true, extras: [] };
  let mode = null;
  let subnet = null;
  let everyone = false;
  const extras = [];
  for (const opt of v.split(",").map((x) => x.trim()).filter(Boolean)) {
    const m = opt.match(/^(rw|ro)(?:=(.*))?$/);
    if (m && !mode) {
      mode = m[1];
      if (m[2] === undefined || m[2] === "" || m[2] === "*") everyone = true;
      else subnet = m[2].split(":").map((x) => x.replace(/^@/, "")).join(", ");
    } else extras.push(opt);
  }
  if (!mode) return { mode: "custom", raw: v };
  return { mode, subnet, everyone, extras };
}

export function setNfs(dataset, mode, subnet) {
  const value = mode === "off" ? "off" : `${mode}=@${subnet}`;
  return run(["zfs", "set", `sharenfs=${value}`, dataset]);
}

export function startContainer(id) {
  return run(["pct", "start", String(id)]);
}

// Rough password strength, 0–4, for the meter in the password dialogs.
export function passwordScore(pw) {
  if (!pw) return 0;
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (pw.length >= 16) score++;
  if ([/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length >= 3 || /\s/.test(pw.trim())) score++;
  return Math.max(1, Math.min(4, score));
}
