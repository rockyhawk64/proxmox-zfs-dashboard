// Loads everything and links it together: drives ↔ pools, datasets ↔ shares and mounts.
// Each source is loaded independently, so one failing command never blanks the whole dashboard.

import { shortModel } from "../util.js";
import { loadPools, loadDatasets, loadBootPool } from "./zfs.js";
import { run, logged } from "../util.js";
import { loadDisks, resolveVdevPaths, parseById, diskUse } from "./disks.js";
import { loadProxmox, loadNfs } from "./pve.js";
import { loadSamba } from "./samba.js";
import { loadConfig } from "./config.js";
import { loadUsb, loadPveBackups } from "./backups.js";
import { loadMemory } from "./system.js";
import { loadSanoid } from "./snapshots.js";
import { loadImportable } from "./imports.js";
import { loadHostSettings } from "./settings.js";

function message(err) {
  return String((err && (err.message || err.problem)) || err || "unknown error");
}

// Sources that can be reloaded on their own after a change, so the page updates quickly.
// The rest are kept from the previous load; a full refresh reloads everything.
const LABELS = {
  pools: "ZFS pools", datasets: "ZFS datasets", disks: "Drives", bootPool: "Boot pool", pve: "Proxmox", nfs: "NFS",
  memory: "Memory", sanoid: "Sanoid", host: "Host settings", config: "Dashboard settings", samba: "Samba",
  pveBackups: "Proxmox backups", usb: "USB drives",
};

export async function loadAll(prev = null, only = null) {
  const keep = prev && only ? prev.raw : null;
  const want = (k) => !keep || only.includes(k);
  const errors = keep ? Object.fromEntries(Object.entries(prev.errors).filter(([k]) => !Object.keys(LABELS).some((s) => want(s) && LABELS[s] === k))) : {};
  const load = (key, fn) => (want(key)
    ? fn().catch((err) => { errors[LABELS[key]] = message(err); return null; })
    : Promise.resolve(keep[key]));
  const safe = (key, promise) => promise.catch((err) => { errors[key] = message(err); return null; });

  const [pools, datasets, diskInfo, bootPool, pve, nfs, memory, sanoid, host, config] = await Promise.all([
    load("pools", loadPools),
    load("datasets", loadDatasets),
    load("disks", () => loadDisks(keep && keep.disks)),
    load("bootPool", loadBootPool),
    load("pve", loadProxmox),
    load("nfs", loadNfs),
    load("memory", loadMemory),
    load("sanoid", loadSanoid),
    load("host", loadHostSettings),
    load("config", loadConfig).then((c) => c || {}),
  ]);
  const [samba, pveBackups, usb] = await Promise.all([
    pve ? load("samba", () => loadSamba(pve, config)) : null,
    pve ? load("pveBackups", () => loadPveBackups(pve)) : null,
    diskInfo ? load("usb", () => loadUsb(diskInfo.disks)) : null,
  ]);
  const raw = { pools, datasets, disks: diskInfo, bootPool, pve, nfs, memory, sanoid, host, config, samba, pveBackups, usb };

  // ---- Link ZFS drives to physical disks ----
  const poolList = pools || [];
  const allLeaves = poolList.flatMap((p) => p.groups.flatMap((g) => g.disks));
  const vms = (pve && pve.vms) || [];
  const passPaths = vms.flatMap((vm) => vm.passthrough.map((p) => p.path));
  const real = (await safe("Drive paths", resolveVdevPaths([...allLeaves.map((l) => l.path), ...passPaths]))) || new Map();
  if (diskInfo) {
    for (const disk of diskInfo.disks) { disk.passedTo = null; disk.passKey = null; }
    for (const vm of vms) {
      for (const p of vm.passthrough) {
        const disk = diskInfo.partToDisk.get(real.get(p.path) || p.path);
        if (disk) { disk.passedTo = vm; disk.passKey = p.key; }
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
  // Pools on these drives that aren't imported; their drives are shown with the pool, not as loose drives.
  const otherPools = diskInfo ? (await safe("Pools not imported", loadImportable(disks, used, diskInfo.partToDisk))) || [] : [];
  for (const p of otherPools) for (const g of p.groups) for (const l of g.leaves) if (l.disk) used.add(l.disk.path);
  const freeDisks = disks.filter((d) => !used.has(d.path));
  freeDisks.push(...await safe("Test drive files", spareImageFiles(allLeaves)) || []);
  for (const d of freeDisks) d.use = diskUse(d);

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
    otherPools,
    pve,
    samba,
    nfs,
    usb,
    pveBackups,
    config,
    memory,
    sanoid,
    host,
    errors,
    raw,
    loadedAt: new Date(),
  };
}

// Every drive of a pool, flat.
export function poolDrives(pool) {
  return pool ? pool.groups.flatMap((g) => g.disks) : [];
}

// Pools built from files (test pools) get their unused sibling *.img files offered as spare drives,
// so adding and replacing drives can be tried without real hardware.
async function spareImageFiles(leaves) {
  const files = leaves.map((l) => l.path).filter((p) => p && p.startsWith("/") && !p.startsWith("/dev/"));
  if (!files.length) return [];
  const dirs = [...new Set(files.map((p) => p.slice(0, p.lastIndexOf("/"))))];
  const script = 'for d in "$@"; do for f in "$d"/*.img; do [ -f "$f" ] && stat -c "%s %n" "$f"; done; done; true';
  const out = await logged("test drive files", run(["sh", "-c", script, "sh", ...dirs]));
  const found = out.split("\n").filter(Boolean).map((l) => {
    const i = l.indexOf(" ");
    return { size: Number(l.slice(0, i)), path: l.slice(i + 1) };
  });
  for (const leaf of leaves) { const f = found.find((x) => x.path === leaf.path); if (f) leaf.capacity = f.size; }
  return found.filter((f) => !files.includes(f.path)).map((f) => ({
    name: f.path.split("/").pop(), path: f.path, byId: f.path, size: f.size, model: "", serial: "", tran: "", file: true,
    mounted: [], fstypes: [], holders: [], parts: [], partitions: 0, passedTo: null, smart: null,
  }));
}
