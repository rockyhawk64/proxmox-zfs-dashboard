// Host memory and the ZFS cache (ARC), read straight from /proc.

import { readFile, logged, num } from "../util.js";

export async function loadMemory() {
  const [arcText, memText] = await Promise.all([
    logged("arcstats", readFile("/proc/spl/kstat/zfs/arcstats")),
    logged("meminfo", readFile("/proc/meminfo")),
  ]);

  const arc = {};
  for (const line of String(arcText || "").split("\n")) {
    const [name, , value] = line.trim().split(/\s+/);
    if (name && value !== undefined && /^\d+$/.test(value)) arc[name] = Number(value);
  }
  const mem = {};
  for (const line of String(memText || "").split("\n")) {
    const m = line.match(/^(\w+):\s+(\d+)\s*kB/);
    if (m) mem[m[1]] = Number(m[2]) * 1024;
  }

  const hits = num(arc.hits);
  const misses = num(arc.misses);
  const hitRate = hits + misses > 0 ? (hits / (hits + misses)) * 100 : null;
  const total = num(mem.MemTotal);
  const available = num(mem.MemAvailable);

  let advice = { level: "ok", title: "Looks right.", text: "" };
  if (hitRate !== null && hitRate < 85 && available > 4 * 2 ** 30) advice = { level: "info", title: "Consider more.", text: "Under 85% of reads come from cache and there's RAM to spare." };
  else if (total > 0 && available / total < 0.1) advice = { level: "warn", title: "Consider less.", text: "Less than 10% of RAM is free for containers and VMs." };
  else advice.text = hitRate === null ? `${formatGiB(available)} of RAM is free.` : `${Math.round(hitRate)}% of reads come from cache and ${formatGiB(available)} of RAM is free.`;

  return { arcSize: num(arc.size), arcMax: num(arc.c_max), hitRate, total, available, advice };
}

function formatGiB(n) {
  return Number.isFinite(n) ? `${Math.round(n / 2 ** 30)} GiB` : "an unknown amount";
}
