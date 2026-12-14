// Tiny INI parser for sanoid.conf and smb.conf that keeps comments, order and unknown keys.

export function parseIni(text) {
  const preamble = [];
  const sections = [];
  let current = null;
  for (const raw of String(text).split("\n")) {
    const header = raw.trim().match(/^\[(.+)\]$/);
    if (header) {
      current = { name: header[1].trim(), lines: [] };
      sections.push(current);
      continue;
    }
    (current ? current.lines : preamble).push(raw);
  }
  for (const s of sections) {
    while (s.lines.length && !s.lines[s.lines.length - 1].trim()) s.lines.pop();
    s.values = {};
    for (const l of s.lines) {
      const m = l.replace(/[#;].*$/, "").match(/^\s*([^=]+?)\s*=\s*(.*?)\s*$/);
      if (m) s.values[m[1].toLowerCase()] = m[2];
    }
  }
  while (preamble.length && !preamble[preamble.length - 1].trim()) preamble.pop();
  return { preamble, sections };
}

export function serialiseIni(ini) {
  const out = [...ini.preamble];
  for (const s of ini.sections) {
    if (out.length) out.push("");
    out.push(`[${s.name}]`, ...s.lines);
  }
  return `${out.join("\n")}\n`;
}

// Set (or with value null, remove) a key in a section, keeping the section's indentation.
export function setKey(section, key, value, aliases = []) {
  const names = [key, ...aliases].map((k) => k.toLowerCase());
  const keyOf = (l) => { const m = l.replace(/^\s*[#;].*$/, "").match(/^\s*([^=]+?)\s*=/); return m ? m[1].toLowerCase() : null; };
  const indent = (section.lines.find((l) => keyOf(l)) || "\t").match(/^\s*/)[0] || "\t";
  let done = false;
  section.lines = section.lines.flatMap((l) => {
    const k = keyOf(l);
    if (!k || !names.includes(k)) return [l];
    if (value === null || done) return [];
    done = true;
    return [`${indent}${key} = ${value}`];
  });
  if (!done && value !== null) section.lines.push(`${indent}${key} = ${value}`);
  section.values = {};
  for (const l of section.lines) {
    const m = l.replace(/[#;].*$/, "").match(/^\s*([^=]+?)\s*=\s*(.*?)\s*$/);
    if (m) section.values[m[1].toLowerCase()] = m[2];
  }
}
