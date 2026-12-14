// Proxmox and sharing services: version, containers and their mounts, storage, Samba, NFS.

import { run, runJSON, runLoose, logged } from "../util.js";

export async function loadProxmox() {
  const node = (await logged("hostname", run(["hostname"]))).trim();
  const [versionText, addrText, lxcs, storage] = await Promise.all([
    logged("pveversion", runLoose(["pveversion"])).catch(() => ""),
    logged("ip addr", run(["ip", "-o", "-4", "addr", "show", "scope", "global"])).catch(() => ""),
    logged("pvesh lxc", runJSON(["pvesh", "get", `/nodes/${node}/lxc`, "--output-format", "json"])).catch(() => []),
    logged("pvesh storage", runJSON(["pvesh", "get", "/storage", "--output-format", "json"])).catch(() => []),
  ]);

  const version = (String(versionText).match(/pve-manager\/([\d.]+)/) || [])[1] || null;
  // First global IPv4 address and its network, e.g. 192.168.50.210 on 192.168.50.0/24.
  const cidr = (String(addrText).match(/inet (\d+\.\d+\.\d+\.\d+)\/(\d+)/) || []);
  const ip = cidr[1] || null;
  const subnet = ip ? network(ip, Number(cidr[2])) : null;

  const containers = (Array.isArray(lxcs) ? lxcs : [])
    .map((c) => ({ id: Number(c.vmid), name: c.name || `CT ${c.vmid}`, status: c.status, mounts: [], usedMp: new Set(), unprivileged: false, idmap: [] }))
    .sort((a, b) => a.id - b.id);

  await Promise.all(containers.map(async (ct) => {
    try {
      const cfg = await logged(`pvesh lxc ${ct.id} config`, runJSON(["pvesh", "get", `/nodes/${node}/lxc/${ct.id}/config`, "--output-format", "json"]));
      ct.unprivileged = String(cfg && cfg.unprivileged) === "1";
      // Custom id maps arrive as raw lxc lines: [["lxc.idmap", "u 0 100000 1000"], …]
      for (const entry of (cfg && Array.isArray(cfg.lxc) ? cfg.lxc : [])) {
        const [k, v] = Array.isArray(entry) ? entry : [];
        const m = k === "lxc.idmap" && String(v).trim().match(/^([ug])\s+(\d+)\s+(\d+)\s+(\d+)$/);
        if (m) ct.idmap.push({ kind: m[1], inside: Number(m[2]), host: Number(m[3]), count: Number(m[4]) });
      }
      for (const [key, value] of Object.entries(cfg || {})) {
        const m = key.match(/^mp(\d+)$/);
        if (!m) continue;
        ct.usedMp.add(Number(m[1]));
        const parts = String(value).split(",");
        const source = parts[0];
        const target = (parts.find((p) => p.startsWith("mp=")) || "").slice(3);
        // Only real paths are bind mounts; "local-zfs:subvol-…" is a Proxmox-managed volume.
        if (source.startsWith("/")) ct.mounts.push({ key, source, target, readOnly: parts.includes("ro=1") });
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
        const parts = String(value).split(",");
        if (parts[0].startsWith("/dev/")) vm.passthrough.push({ key, path: parts[0], value: String(value), noBackup: parts.includes("backup=0") });
      }
    } catch { /* unreadable VM config */ }
  }));

  return {
    node,
    version,
    vms,
    ip,
    subnet,
    containers,
    storage: (Array.isArray(storage) ? storage : []).map((s) => ({
      id: s.storage, type: s.type, path: s.path || null, content: String(s.content || "").split(","), pool: s.pool || null,
      prune: s["prune-backups"] || null, isMountpoint: s.is_mountpoint || null,
    })),
  };
}

export async function loadNfs() {
  const script = "dpkg-query -W -f='${Status}\\n' nfs-kernel-server 2>/dev/null || echo missing; systemctl is-active nfs-server 2>/dev/null";
  const out = await logged("nfs status", runLoose(["sh", "-c", script])).catch(() => "");
  const [pkg = "", act = ""] = String(out).split("\n");
  return { installed: /install ok installed/.test(pkg), active: act.trim() === "active" };
}

function network(ip, prefix) {
  const n = ip.split(".").reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
  const mask = prefix === 0 ? 0 : (0xFFFFFFFF << (32 - prefix)) >>> 0;
  const net = (n & mask) >>> 0;
  return `${[24, 16, 8, 0].map((sh) => (net >>> sh) & 255).join(".")}/${prefix}`;
}

// Map a uid inside a container to the uid the host sees on bind-mounted files.
export function hostUid(ct, uid, kind = "u") {
  if (!ct || !ct.unprivileged) return uid;
  const maps = ct.idmap.filter((m) => m.kind === kind);
  if (!maps.length) return 100000 + uid;
  const m = maps.find((x) => uid >= x.inside && uid < x.inside + x.count);
  return m ? m.host + (uid - m.inside) : null;
}
