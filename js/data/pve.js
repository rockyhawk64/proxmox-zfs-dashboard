// Proxmox and sharing services: version, containers and their mounts, storage, Samba, NFS.

import { run, runJSON, runLoose, logged } from "../util.js";

export async function loadProxmox() {
  const node = (await logged("hostname", run(["hostname"]))).trim();
  const [versionText, ipText, lxcs, storage] = await Promise.all([
    logged("pveversion", runLoose(["pveversion"])).catch(() => ""),
    logged("hostname -I", run(["hostname", "-I"])).catch(() => ""),
    logged("pvesh lxc", runJSON(["pvesh", "get", `/nodes/${node}/lxc`, "--output-format", "json"])).catch(() => []),
    logged("pvesh storage", runJSON(["pvesh", "get", "/storage", "--output-format", "json"])).catch(() => []),
  ]);

  const version = (String(versionText).match(/pve-manager\/([\d.]+)/) || [])[1] || null;
  const ip = String(ipText).trim().split(/\s+/)[0] || null;

  const containers = (Array.isArray(lxcs) ? lxcs : [])
    .map((c) => ({ id: Number(c.vmid), name: c.name || `CT ${c.vmid}`, status: c.status, mounts: [], usedMp: new Set() }))
    .sort((a, b) => a.id - b.id);

  await Promise.all(containers.map(async (ct) => {
    try {
      const cfg = await logged(`pvesh lxc ${ct.id} config`, runJSON(["pvesh", "get", `/nodes/${node}/lxc/${ct.id}/config`, "--output-format", "json"]));
      for (const [key, value] of Object.entries(cfg || {})) {
        const m = key.match(/^mp(\d+)$/);
        if (!m) continue;
        ct.usedMp.add(Number(m[1]));
        const parts = String(value).split(",");
        const source = parts[0];
        const target = (parts.find((p) => p.startsWith("mp=")) || "").slice(3);
        // Only real paths are bind mounts; "local-zfs:subvol-…" is a Proxmox-managed volume.
        if (source.startsWith("/")) ct.mounts.push({ key, source, target });
      }
    } catch { /* container config unreadable: just no mount info */ }
  }));

  const vmList = await logged("pvesh qemu", runJSON(["pvesh", "get", `/nodes/${node}/qemu`, "--output-format", "json"])).catch(() => []);
  const vms = (Array.isArray(vmList) ? vmList : []).map((v) => ({ id: Number(v.vmid), name: v.name || `VM ${v.vmid}`, status: v.status, passthrough: [] }));
  await Promise.all(vms.map(async (vm) => {
    try {
      const cfg = await logged(`pvesh qemu ${vm.id} config`, runJSON(["pvesh", "get", `/nodes/${node}/qemu/${vm.id}/config`, "--output-format", "json"]));
      for (const [key, value] of Object.entries(cfg || {})) {
        if (!/^(scsi|sata|virtio|ide)\d+$/.test(key)) continue;
        const source = String(value).split(",")[0];
        if (source.startsWith("/dev/")) vm.passthrough.push(source);
      }
    } catch { /* unreadable VM config */ }
  }));

  return {
    node,
    version,
    vms,
    ip,
    containers,
    storage: (Array.isArray(storage) ? storage : []).map((s) => ({
      id: s.storage, type: s.type, path: s.path || null, content: String(s.content || "").split(","), pool: s.pool || null,
    })),
  };
}

// Find the container running Samba and read its shares, mapping their paths back to host paths.
export async function loadSamba(containers) {
  const running = containers.filter((c) => c.status === "running");
  const found = [];
  await Promise.all(running.map(async (ct) => {
    const out = await logged(`samba check CT ${ct.id}`,
      run(["sh", "-c", `pct exec ${Number(ct.id)} -- test -f /etc/samba/smb.conf && echo yes || echo no`])).catch(() => "no");
    if (out.trim() === "yes") found.push(ct);
  }));
  found.sort((a, b) => a.id - b.id);
  if (!found.length) return { container: null, candidates: [], shares: [] };

  const ct = found[0];
  let conf = "";
  try { conf = await logged(`smb.conf CT ${ct.id}`, run(["pct", "exec", String(ct.id), "--", "cat", "/etc/samba/smb.conf"])); } catch { /* unreadable */ }

  const shares = parseSmbConf(conf).map((share) => ({ ...share, hostPath: toHostPath(share.path, ct.mounts) }));
  return { container: ct, candidates: found, shares };
}

function parseSmbConf(text) {
  const shares = [];
  let current = null;
  for (const raw of String(text).split("\n")) {
    const line = raw.replace(/[#;].*$/, "").trim();
    if (!line) continue;
    const section = line.match(/^\[(.+)\]$/);
    if (section) {
      const name = section[1].trim();
      current = ["global", "homes", "printers", "print$"].includes(name.toLowerCase()) ? null : { name, path: null, validUsers: null, readOnly: false };
      if (current) shares.push(current);
      continue;
    }
    if (!current) continue;
    const kv = line.match(/^([^=]+)=(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim().toLowerCase();
    const value = kv[2].trim();
    if (key === "path") current.path = value;
    else if (key === "valid users") current.validUsers = value;
    else if (key === "read only") current.readOnly = /^(yes|true|1)$/i.test(value);
    else if (key === "writeable" || key === "writable") current.readOnly = !/^(yes|true|1)$/i.test(value);
  }
  return shares.filter((s) => s.path);
}

function toHostPath(ctPath, mounts) {
  if (!ctPath) return null;
  const sorted = [...mounts].sort((a, b) => b.target.length - a.target.length);
  for (const m of sorted) {
    if (ctPath === m.target || ctPath.startsWith(`${m.target.replace(/\/$/, "")}/`)) return m.source.replace(/\/$/, "") + ctPath.slice(m.target.replace(/\/$/, "").length);
  }
  return null;
}

export async function loadNfs() {
  const script = "dpkg-query -W -f='${Status}\\n' nfs-kernel-server 2>/dev/null || echo missing; systemctl is-active nfs-server 2>/dev/null";
  const out = await logged("nfs status", runLoose(["sh", "-c", script])).catch(() => "");
  const [pkg = "", act = ""] = String(out).split("\n");
  return { installed: /install ok installed/.test(pkg), active: act.trim() === "active" };
}
