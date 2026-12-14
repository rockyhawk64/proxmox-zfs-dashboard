// Loads everything and links it together: drives ↔ pools, datasets ↔ shares and mounts.
// Each source is loaded independently, so one failing command never blanks the whole dashboard.

import { shortModel } from "../util.js";
import { loadPools, loadDatasets, loadBootPool } from "./zfs.js";
import { loadDisks, resolveVdevPaths, parseById } from "./disks.js";
import { loadProxmox, loadSamba, loadNfs } from "./pve.js";
import { loadMemory } from "./system.js";
import { loadSanoid } from "./snapshots.js";
import { loadHostSettings } from "./settings.js";

function message(err) {
  return String((err && (err.message || err.problem)) || err || "unknown error");
}

export async function loadAll() {
  const errors = {};
  const safe = (key, promise) => promise.catch((err) => { errors[key] = message(err); return null; });

  const [pools, datasets, diskInfo, bootPool, pve, nfs, memory, sanoid, host] = await Promise.all([
    safe("ZFS pools", loadPools()),
    safe("ZFS datasets", loadDatasets()),
    safe("Drives", loadDisks()),
    safe("Boot pool", loadBootPool()),
    safe("Proxmox", loadProxmox()),
    safe("NFS", loadNfs()),
    safe("Memory", loadMemory()),
    safe("Sanoid", loadSanoid()),
    safe("Host settings", loadHostSettings()),
  ]);
  const samba = pve ? await safe("Samba", loadSamba(pve.containers)) : null;

  // ---- Link ZFS drives to physical disks ----
  const poolList = pools || [];
  const allLeaves = poolList.flatMap((p) => p.groups.flatMap((g) => g.disks));
  const vms = (pve && pve.vms) || [];
  const passPaths = vms.flatMap((vm) => vm.passthrough);
  const real = (await safe("Drive paths", resolveVdevPaths([...allLeaves.map((l) => l.path), ...passPaths]))) || new Map();
  if (diskInfo) {
    for (const vm of vms) {
      for (const p of vm.passthrough) {
        const disk = diskInfo.partToDisk.get(real.get(p) || p);
        if (disk) disk.passedTo = vm;
      }
    }
  }
  const used = new Set();
  for (const pool of poolList) {
    pool.boot = pool.name === bootPool;
    for (const group of pool.groups) {
      for (const d of group.disks) {
        const resolved = real.get(d.path);
        const disk = diskInfo && resolved ? diskInfo.partToDisk.get(resolved) || null : null;
        const byId = parseById(d.name);
        d.id = `${pool.name}::${d.name}`;
        d.pool = pool.name;
        d.disk = disk;
        d.smart = disk ? disk.smart : null;
        d.display = shortModel(d.smart, (disk && disk.model) || byId.model);
        d.serial = (d.smart && d.smart.serial) || (disk && disk.serial) || byId.serial || "";
        d.capacity = (d.smart && d.smart.capacity) || (disk && disk.size) || NaN;
        d.kernelName = disk ? disk.name : null;
        if (disk) used.add(disk.path);
      }
    }
  }
  const disks = diskInfo ? diskInfo.disks : [];
  const freeDisks = disks.filter((d) => !used.has(d.path));

  // ---- Link datasets to shares, container mounts and Proxmox storage ----
  const visible = (datasets || []).filter((d) => !d.hidden && d.pool !== bootPool);
  const byMount = visible.filter((d) => typeof d.mountpoint === "string" && d.mountpoint.startsWith("/"))
    .sort((a, b) => b.mountpoint.length - a.mountpoint.length);
  const owner = (path) => path && byMount.find((d) => path === d.mountpoint || path.startsWith(`${d.mountpoint.replace(/\/$/, "")}/`));

  for (const d of visible) d.usedBy = { smb: [], nfs: Boolean(d.sharenfs && d.sharenfs !== "off"), containers: [], storage: [] };
  for (const share of (samba && samba.shares) || []) { const d = owner(share.hostPath); if (d) d.usedBy.smb.push(share); }
  for (const ct of (pve && pve.containers) || []) {
    for (const m of ct.mounts) { const d = owner(m.source); if (d) d.usedBy.containers.push({ ct, mount: m }); }
  }
  for (const s of (pve && pve.storage) || []) {
    if (s.path && s.content.includes("backup")) { const d = owner(s.path); if (d) d.usedBy.storage.push(s); }
  }

  const dataPools = poolList.filter((p) => !p.boot);
  return {
    pools: poolList,
    dataPools,
    bootPool: poolList.find((p) => p.boot) || null,
    datasets: visible,
    disks,
    freeDisks,
    pve,
    samba,
    nfs,
    memory,
    sanoid,
    host,
    errors,
    loadedAt: new Date(),
  };
}

// Every drive of a pool, flat.
export function poolDrives(pool) {
  return pool ? pool.groups.flatMap((g) => g.disks) : [];
}
