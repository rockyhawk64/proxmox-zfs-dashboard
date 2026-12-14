// The dashboard's own settings file. Everything else lives in the system's own config.

import { run, readFile, writeFile, logged } from "../util.js";

const DIR = "/etc/zfs-dashboard";
const PATH = `${DIR}/settings.json`;

export async function loadConfig() {
  const text = await logged("dashboard settings", readFile(PATH)).catch(() => null);
  if (!text) return {};
  try { return JSON.parse(text) || {}; } catch { return {}; }
}

export async function saveConfig(patch) {
  const current = await loadConfig();
  await run(["mkdir", "-p", DIR]);
  await writeFile(PATH, `${JSON.stringify({ ...current, ...patch }, null, 2)}\n`);
}
