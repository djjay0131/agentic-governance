// Reads the adopting repo's declared Repository Layout, mirroring the slot
// table and defaults in plugin/scripts/governance-checks.mjs. The checker is a
// single-file CLI with top-level side effects, so the gate reuses its parsing
// rules here rather than importing it (see plugin/scripts/README.md
// §Path Resolution). Keep this table in step with the checker.

import fs from 'node:fs';
import path from 'node:path';

export const LAYOUT_SLOTS = [
  ['adr', /\badrs?\b/i],
  ['constitution', /\bconstitution\b/i],
  ['governance', /\bgovernance\b/i],
  ['spec', /\bspecs?\b/i],
  ['sprints', /\bsprints?\b/i],
  ['plans', /\bplans?\b/i],
  ['features', /\bfeatures?\b/i],
  ['memoryBank', /\bmemory[\s_-]*bank\b/i],
  ['artifacts', /\bartifacts?\b/i],
];

export const LAYOUT_DEFAULTS = {
  constitution: 'llm/constitution',
  governance: 'llm/governance',
  adr: 'llm/governance/adr',
  spec: 'llm/specs',
  sprints: 'llm/sprints',
  plans: 'llm/plans',
  features: 'llm/features',
  memoryBank: 'llm/memory_bank',
  artifacts: 'docs',
};

export function cleanLayoutValue(raw) {
  let v = raw.trim();
  if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1).trim();
  v = v.split('|')[0].trim();
  const backticked = v.match(/`([^`]+)`/);
  if (backticked) v = backticked[1].trim();
  v = v.replace(/\/+$/, '');
  if (v === '' || /[<>\s`]/.test(v)) return null;
  if (/^(none|n\/a|tbd|other)$/i.test(v)) return null;
  return v;
}

export function readLayout(root, deltaRel) {
  const out = { declared: {}, warnings: [], hasDelta: false, hasBlock: false };
  const abs = path.join(root, deltaRel);
  let text;
  try {
    if (!fs.existsSync(abs)) return out;
    text = fs.readFileSync(abs, 'utf8');
    out.hasDelta = true;
  } catch (e) {
    out.warnings.push(`${deltaRel}: unreadable (${e.message}) — using canonical default paths`);
    return out;
  }
  let inBlock = false;
  for (const line of text.split('\n')) {
    if (/^##\s+\S/.test(line)) {
      inBlock = /^##\s+Repository Layout\s*$/i.test(line.trim());
      if (inBlock) out.hasBlock = true;
      continue;
    }
    if (!inBlock) continue;
    const m = line.match(/^\s*[-*]\s+([^:]+):\s*(.+?)\s*$/);
    if (!m) continue;
    const slot = LAYOUT_SLOTS.find(([, re]) => re.test(m[1]));
    const value = cleanLayoutValue(m[2]);
    if (!slot || value === null) continue;
    if (!(slot[0] in out.declared)) out.declared[slot[0]] = value;
  }
  if (!out.hasBlock) {
    out.warnings.push(`${deltaRel}: no "## Repository Layout" block — no paths are declared`);
  } else if (Object.keys(out.declared).length === 0) {
    out.warnings.push(`${deltaRel} §Repository Layout: no path declaration parsed — no paths are declared`);
  }
  return out;
}

// Owned paths are computed, never hardcoded: every declared control-plane slot,
// the delta itself, .github/, AGENTS.md and CLAUDE.md. The artifacts slot is the
// data plane and is deliberately excluded.
export function ownedPaths(root, deltaRel, spec) {
  const layout = readLayout(root, deltaRel);
  const slots = new Set(spec.ownedPaths.fromLayoutSlots);
  const excluded = new Set(spec.ownedPaths.excludeLayoutSlots || []);
  const paths = new Set();
  for (const [slot, p] of Object.entries(layout.declared)) {
    if (excluded.has(slot) || !slots.has(slot)) continue;
    paths.add(p);
  }
  for (const p of spec.ownedPaths.always) paths.add(p === '<delta>' ? deltaRel : p);
  return [...paths].sort();
}

export function isDirectoryPath(p) {
  return p.endsWith('/') || p === '.github' || !path.extname(p);
}

export function normalizePath(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}
