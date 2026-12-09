#!/usr/bin/env node
// governance-checks.mjs — lightweight convention checks cited by the canonical
// L0 Fast-Track Policy (agentic-governance llm/governance/l0-fast-track.md).
// Plain Node, no dependencies. See plugin/scripts/README.md.
//
// Runs against the adopting repository containing the current working
// directory (git toplevel), NOT against the directory holding this script —
// keep the canonical copy in agentic-governance and invoke it from any repo.
//
// Paths are declared, not hardcoded: where the target repo's governance delta
// carries a `## Repository Layout` block, the paths below are read from it.
// Precedence is CLI flag > delta block > canonical default.
//
// Usage:
//   node governance-checks.mjs                        # default checks (all PRs)
//   node governance-checks.mjs --l0                   # + fast-track checks
//   node governance-checks.mjs --layout               # + declared-layout check
//   node governance-checks.mjs --security             # + G-5 security baseline checks
//   node governance-checks.mjs --l0 --cert-file f.md  # cert from file (else stdin)
//   node governance-checks.mjs --delta llm/governance/governance-delta.md  # delta path override
//   node governance-checks.mjs --adr-dir llm/governance/adr                # ADR dir override
//   node governance-checks.mjs --base origin/main                          # base ref override

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const l0Mode = args.includes('--l0');
const layoutMode = args.includes('--layout');
const securityMode = args.includes('--security');
function argValue(flag, fallback) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : fallback;
}
const certFile = argValue('--cert-file', null);
// Resolve the diff base. `origin/main` is right in CI but does not exist in a
// repo with no remote — and governance:establish itself records "no remote" as a
// legitimate configuration, so crashing on it means the plugin fails a repo it
// just finished setting up. Fall back through plausible bases and say which one
// was used, rather than emitting a raw `fatal: ambiguous argument`.
const BASE = (() => {
  const explicit = argValue('--base', null);
  const refExists = (ref) => {
    try {
      execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { stdio: 'pipe' });
      return true;
    } catch { return false; }
  };
  if (explicit) {
    if (refExists(explicit)) return explicit;
    console.warn(`WARN: --base ${explicit} does not resolve; falling back.`);
  }
  for (const ref of ['origin/main', 'origin/master', 'main', 'master']) {
    if (refExists(ref)) {
      if (ref !== 'origin/main') console.warn(`WARN: origin/main not found; diffing against ${ref}.`);
      return ref;
    }
  }
  // No branch to compare against at all. Use the empty tree, so every tracked
  // file reads as added — the honest answer to "changed vs nothing".
  console.warn('WARN: no comparable base ref found (no remote, no main/master). ' +
    'Diffing against the empty tree — every tracked file counts as changed.');
  return '4b825dc642cb6eb9a060e54bf8d69288fbee4904'; // git empty tree
})();

// The target repo is the one the caller stands in, not the one holding this file.
const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();

// Slot -> label matcher for the delta's `## Repository Layout` bullet list
// (llm/governance/governance-delta-template.md §Repository Layout). Declared
// before use: `readLayout` runs while this module's constants initialize.
// Matched against the LABEL half of a "- <label>: <path>" line, in order;
// first match wins, and readLayout keeps the first declaration per slot.
//
// Every pattern is \b-anchored. Unanchored /plan/i matched the template's own
// "Artifacts directory (the data plane)" label — "plane" contains "plan" — so
// the artifacts declaration was swallowed by the plans slot and artifacts
// silently fell back to its default, pointing the drift scan at the wrong
// tree. Substring matching on prose labels is not safe; keep the anchors.
//
// Order still matters where one label legitimately contains another word:
// "Sprint plans directory" must bind sprints, not plans, so sprints is tested
// first (agentic-governance v0.5.0).
const LAYOUT_SLOTS = [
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

// Canonical default paths (llm/governance/project-operating-system.md
// §Repository Areas). A repo overrides any of them by declaring it in its
// delta's `## Repository Layout` block; a flag overrides both.
const LAYOUT_DEFAULTS = {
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

const DELTA = argValue('--delta', `${LAYOUT_DEFAULTS.governance}/governance-delta.md`);
// Declared layout wins over the defaults; the flag wins over both.
const LAYOUT = readLayout(DELTA);
for (const w of LAYOUT.warnings) console.warn(`WARN: ${w}`);
const ADR_REL = argValue('--adr-dir', LAYOUT.declared.adr || LAYOUT_DEFAULTS.adr);
const CONSTITUTION_REL = LAYOUT.declared.constitution || LAYOUT_DEFAULTS.constitution;
const ADR_DIR = path.join(ROOT, ADR_REL);
const LEGAL_STATUSES = ['Proposed', 'Accepted', 'Superseded', 'Deprecated'];

// Hard denies (llm/governance/l0-fast-track.md §The Deny Rule): the governance
// delta (it contains the allowlist that judges the PR), repo-local governance
// policy docs and role charters, production code, scripts, the plugin payload,
// and CI config. These fail --l0 outright regardless of the repo's own
// allow/deny block.
//
// Deliberately NOT hard-denied: `llm/governance/**` as a prefix. It would
// swallow `llm/governance/adr/**` and kill the L0 lane for ADR status flips
// and index-row regeneration — the fast track's two primary uses
// (llm/governance/adr/0001-llm-control-plane-docs-data-plane.md §Risks).
// Policy documents are denied by basename instead, so they stay denied
// wherever a repo declares its governance directory.
//
// Role charters are denied at whatever path the delta declares as its
// constitution directory (§Repository Layout slot `constitution`), plus the
// two canonical locations, so the deny holds for a repo that binds it
// elsewhere. Duplicates collapse when a repo declares a canonical default.
const HARD_DENY = [...new Set([
  DELTA,
  '.github/**',
  'scripts/**',
  'plugin/**', // the plugin payload root: `scripts/**` never matched a nested one
  'src/**',
  'constitution/**',
  'llm/constitution/**',
  `${CONSTITUTION_REL}/**`,
  '**/governance-delta.md',
  '**/architecture-governance.md',
  '**/project-operating-system.md',
  '**/governance-levels.md',
  '**/l0-fast-track.md',
  '**/review-checklist.md',
  '**/definition-of-done.md',
  '**/branch-protection.md',
  '**/labels.md',
])];

// The basenames above, used by --layout to spot a control-plane policy
// document sitting under the artifacts directory.
const POLICY_BASENAMES = HARD_DENY.filter((g) => /^\*\*\/[^/*]+$/.test(g)).map((g) => g.slice(3));

const SHAPES = ['path-only', 'status-line-only', 'index-table-rows', 'checkbox-only', 'link-target-only'];

// ---------- helpers ----------

// stdio stderr:'pipe' is deliberate. execFileSync both captures stderr on the
// thrown error AND inherits it to the parent, so existsInBase's
// expected-negative `cat-file -e` probe printed a bare
// "fatal: Not a valid object name <base>:<file>" line into the log for every
// file absent from the base — around twenty lines on a passing run in one
// adopting repo. Piping keeps the text on e.stderr for real diagnostics while
// keeping predictable, handled probes out of CI output. A check that cries
// "fatal" while passing teaches people to stop reading its output.
function git(...a) {
  return execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
function read(p) {
  return fs.readFileSync(p, 'utf8');
}
function rel(p) {
  return path.relative(ROOT, p);
}
function listMd(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listMd(p));
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
function adrFiles() {
  if (!fs.existsSync(ADR_DIR)) return [];
  return fs
    .readdirSync(ADR_DIR)
    .filter((f) => /^\d{4}-.*\.md$/.test(f) && f !== '0000-template.md');
}
// First word of the file's `Status:` line, e.g. "Accepted" from
// "Status: Accepted (via PR #18, 2026-07-09)".
function statusOf(file) {
  const m = read(file).match(/^Status:\s*(\w+)/m);
  return m ? m[1] : null;
}
function changedFiles() {
  return git('diff', '--name-only', BASE).split('\n').filter(Boolean);
}
// Added/removed content lines of one file's diff vs BASE.
function diffLines(file) {
  const out = git('diff', BASE, '--', file);
  const added = [];
  const removed = [];
  for (const line of out.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added.push(line.slice(1));
    else if (line.startsWith('-')) removed.push(line.slice(1));
  }
  return { added, removed };
}
function existsInBase(file) {
  try {
    git('cat-file', '-e', `${BASE}:${file}`);
    return true;
  } catch {
    return false;
  }
}
// Minimal glob: ** = any path, * = any non-slash run, [..] kept as a character class.
//
// `**/` matches ZERO or more path segments, not one or more. Compiling it to
// `.*/` required a slash, so `**/labels.md` matched `llm/governance/labels.md`
// but not a root-level `labels.md` — a repo keeping its policy documents at the
// repository root escaped every basename hard-deny. This is the same class of
// bug as `scripts/**` never matching the nested `plugin/scripts/` payload.
// A trailing or bare `**` (e.g. `plugin/**`) still compiles to `.*`.
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?'; // `**/` — zero or more leading segments
          i += 2; // consume the second `*` and the `/`
        } else {
          re += '.*';
          i++;
        }
      } else re += '[^/]*';
    } else if (c === '[') {
      const end = glob.indexOf(']', i + 1);
      // An unterminated class must fail loudly: setting i = -1 here restarts
      // the loop on the same character forever (the checker hangs instead of
      // reporting). See plugin/scripts/README.md §Glob Parsing.
      if (end === -1) throw new Error(`unparseable glob (unterminated "[" character class): "${glob}"`);
      re += glob.slice(i, end + 1);
      i = end;
    } else if ('\\^$.|?+(){}'.includes(c)) re += '\\' + c;
    else re += c;
  }
  try {
    return new RegExp('^' + re + '$');
  } catch (e) {
    throw new Error(`unparseable glob "${glob}": ${e.message}`);
  }
}

// ---------- declared repository layout ----------

// A declared value may still carry the template's bracketed default, its
// backticks, a `|`-separated menu of options, or a trailing slash. Anything
// left unfilled (angle-bracketed placeholder, "none", prose) declares nothing.
function cleanLayoutValue(raw) {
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

// Reads declared paths from the delta. Never throws: a missing delta, a
// missing block, or an unparseable one degrades to LAYOUT_DEFAULTS, with a
// warning whenever a delta exists but declares nothing usable.
function readLayout(deltaRel) {
  const out = { declared: {}, warnings: [], hasDelta: false, hasBlock: false };
  const abs = path.join(ROOT, deltaRel);
  let text;
  try {
    if (!fs.existsSync(abs)) return out; // no delta: canonical defaults, silently
    text = read(abs);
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
    out.warnings.push(`${deltaRel}: no "## Repository Layout" block — using canonical default paths`);
  } else if (Object.keys(out.declared).length === 0) {
    out.warnings.push(`${deltaRel} §Repository Layout: no path declaration parsed — using canonical default paths`);
  }
  return out;
}

// ---------- check 1: governance-links ----------

function checkLinks() {
  const files = listMd(ROOT);
  const failures = [];
  for (const file of files) {
    const text = read(file)
      .replace(/```[\s\S]*?```/g, '') // ignore fenced code blocks
      .replace(/`[^`\n]*`/g, ''); // ignore inline code spans
    for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      let target = m[1];
      if (/^(https?:|mailto:|#|\/)/.test(target)) continue; // external, anchor-only, absolute
      target = target.split('#')[0]; // anchors ignored
      if (!target.endsWith('.md')) continue; // only .md links are validated
      const resolved = path.resolve(path.dirname(file), decodeURI(target));
      if (rel(resolved).split(path.sep).includes('samples')) continue; // skip samples/
      if (!fs.existsSync(resolved)) failures.push(`${rel(file)}: broken link -> ${m[1]}`);
    }
  }
  return failures;
}

// ---------- check 2: adr-index ----------

function checkAdrIndex() {
  const indexPath = path.join(ADR_DIR, 'README.md');
  // A nonexistent ADR directory used to PASS here: adrFiles() returned [] and
  // the empty set satisfied every assertion. Two repos ran for weeks with
  // adr-index and adr-status green while the checker was resolving ADR_REL to a
  // directory that did not exist. A check that verifies nothing must say so.
  if (!fs.existsSync(ADR_DIR)) {
    return { skipped: `no ADR directory at "${ADR_REL}": no ADR was checked. Declare the ADR directory in the delta's §Repository Layout, or pass --adr-dir <path>.` };
  }
  if (adrFiles().length === 0) {
    return { skipped: `"${ADR_REL}" contains no ADR files (NNNN-*.md): no ADR was checked.` };
  }
  if (!fs.existsSync(indexPath)) {
    return [`${ADR_REL}/README.md: missing, but ADR files exist`];
  }
  const failures = [];
  const rows = new Map(); // filename -> status cell
  for (const line of read(indexPath).split('\n')) {
    const m = line.match(/^\|\s*\[\d{4}\]\(([^)]+)\)\s*\|[^|]*\|\s*([^|]+?)\s*\|/);
    if (m) rows.set(m[1], m[2]);
  }
  const files = adrFiles();
  for (const f of files) {
    const rowStatus = rows.get(f);
    const fileStatus = statusOf(path.join(ADR_DIR, f));
    if (rowStatus === undefined) {
      failures.push(`${ADR_REL}/${f}: no row in the ${ADR_REL}/README.md index`);
    } else if (rowStatus !== fileStatus) {
      failures.push(
        `${ADR_REL}/README.md: row for ${f} says "${rowStatus}" but the file's Status line starts with "${fileStatus}"`
      );
    }
  }
  for (const f of rows.keys()) {
    if (!files.includes(f)) failures.push(`${ADR_REL}/README.md: index row for ${f}, but no such ADR file exists`);
  }
  return failures;
}

// ---------- check 3: adr-status ----------

const ADR_FILE_RE = new RegExp(`^${ADR_REL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\d{4}-.*\\.md$`);

function checkAdrStatus() {
  if (!fs.existsSync(ADR_DIR)) {
    return { skipped: `no ADR directory at "${ADR_REL}": no ADR status was checked. Declare the ADR directory in the delta's §Repository Layout, or pass --adr-dir <path>.` };
  }
  if (adrFiles().length === 0) {
    return { skipped: `"${ADR_REL}" contains no ADR files (NNNN-*.md): no ADR status was checked.` };
  }
  const failures = [];
  for (const f of adrFiles()) {
    const st = statusOf(path.join(ADR_DIR, f));
    if (!st || !LEGAL_STATUSES.includes(st)) {
      failures.push(
        `${ADR_REL}/${f}: Status line missing or "${st}" is not one of ${LEGAL_STATUSES.join('/')}`
      );
    }
  }
  // A status flip on a pre-existing ADR must be status-line-only to be L0.
  for (const file of changedFiles()) {
    if (!ADR_FILE_RE.test(file) || file.endsWith('0000-template.md')) continue;
    if (!existsInBase(file)) continue; // newly created ADR: not a status flip
    const { added, removed } = diffLines(file);
    const statusChanged = [...added, ...removed].some((l) => /^Status:/.test(l));
    const otherChanged = [...added, ...removed].filter((l) => !/^Status:/.test(l));
    if (statusChanged && otherChanged.length > 0) {
      failures.push(
        `${file}: Status changed vs ${BASE} together with ${otherChanged.length} other changed line(s) — a status flip must be status-line-only to be L0`
      );
    }
  }
  return failures;
}

// ---------- check 4 (--layout): layout ----------

// Two-plane enforcement (llm/governance/project-operating-system.md
// §Repository Areas): every path the delta declares must exist, and no source
// of truth may live under the declared artifacts directory.
//
// This check must never print a bare PASS while having verified nothing. It
// used to: a missing delta (a typo'd `--delta`, a non-default governance
// directory, a pre-v0.3 repo) left `declared` empty, the loop over it did
// nothing, and the run reported `PASS layout`. "Verified nothing" and
// "verified and clean" printed identically. The two no-op cases are now graded
// differently, deliberately:
//
//   * No delta at `DELTA` — loud SKIP, exit code unaffected. The checker
//     cannot distinguish "this repo legitimately has no delta" (the canon
//     package itself is such a repo) from "you mistyped the path", so it
//     refuses to claim a PASS but does not manufacture a failure either. The
//     SKIP line names the exact path it looked for, which is what makes a typo
//     or a non-default governance directory obvious to the reader.
//   * A delta exists but binds no paths — no `## Repository Layout` block, or
//     a block from which nothing usable parsed — FAIL. Since v0.3 the template
//     always carries the block, so a delta that declares nothing is a real
//     governance defect: the repo has the binding mechanism and left the
//     two-plane rule unbound. The fix is in the repo's own hands, which is
//     what makes a hard failure fair here.
//
// The artifacts scan runs in every case, against the declared artifacts
// directory or the canonical default, so a source-of-truth document sitting in
// the data plane still FAILs even when no path is declared. A SKIP therefore
// means "the declared-path assertions could not run", not "nothing ran".
function checkLayout() {
  const failures = [];
  for (const [slot, p] of Object.entries(LAYOUT.declared)) {
    if (!fs.existsSync(path.join(ROOT, p))) {
      failures.push(`${DELTA} §Repository Layout: ${slot} declared as "${p}", which does not exist`);
    }
  }
  // The inverse direction. Above verifies declared -> exists; this verifies
  // exists -> declared. Without it a repo can hold control-plane content in a
  // canonical slot directory it never declared and still be told PASS, which is
  // exactly the drift ADR-0001 exists to catch. agentic-kg carried
  // llm/plans/ with a file in it while its delta asserted "this repo has no
  // such content", and every check passed.
  //
  // Only the canonical DEFAULT path of an undeclared slot is flagged. A
  // directory with no canonical slot at all (llm/session_notes/,
  // llm/construction/) is legitimate and documented as outside the slot table,
  // so it must not false-positive here.
  //
  // Two exclusions, both deliberate:
  //
  // - `artifacts`. Its default (`docs/`) exists in nearly every repo for
  //   unrelated reasons — a published site, a Jekyll build — and the slot has a
  //   safe canonical default the drift scan above already uses. The violation
  //   worth failing on is control-plane content in an undeclared CONTROL-plane
  //   slot, not the presence of a docs directory.
  // - A repo with no delta at all. That is already reported as a graded SKIP
  //   (v0.6.0), and turning it into a list of per-slot failures would undo that
  //   deliberate design: a repo that declares nothing has one problem, not eight.
  if (LAYOUT.hasDelta && Object.keys(LAYOUT.declared).length > 0) {
    for (const [slot, def] of Object.entries(LAYOUT_DEFAULTS)) {
      if (slot === 'artifacts') continue;
      if (slot in LAYOUT.declared) continue;
      const abs = path.join(ROOT, def);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) continue;
      if (listMd(abs).length === 0) continue; // empty: nothing to govern yet
      failures.push(
        `${DELTA} §Repository Layout: "${def}" exists and holds content, but the ${slot} slot is not declared — an undeclared path in use is a violation. Declare it, or move the content.`
      );
    }
  }

  const artifacts = LAYOUT.declared.artifacts || LAYOUT_DEFAULTS.artifacts;
  const declaredNothing = Object.keys(LAYOUT.declared).length === 0;
  if (declaredNothing && LAYOUT.hasDelta) {
    failures.push(
      LAYOUT.hasBlock
        ? `${DELTA} §Repository Layout: block present but no path declaration parsed — this repo binds no layout path, so no declared path could be verified`
        : `${DELTA}: no "## Repository Layout" block — this repo binds no layout path, so no declared path could be verified (add the block from llm/governance/governance-delta-template.md)`
    );
  }
  for (const file of listMd(path.join(ROOT, artifacts))) {
    const name = path.basename(file);
    let kind = null;
    if (POLICY_BASENAMES.includes(name)) kind = 'a governance policy document';
    else if (/-design\.md$/.test(name)) kind = 'a design document';
    // ADR numbering only: an ISO-dated name (2026-08-18-...) is an ordinary
    // artifact filename, not a sequence number, and must not false-positive.
    else if (/^\d{4}-(?!\d{2}-\d{2}-).*\.md$/.test(name)) kind = 'an ADR';
    if (kind) {
      failures.push(
        `${rel(file)}: ${kind} under the declared artifacts directory "${artifacts}/" — source-of-truth content is control plane and belongs under the declared llm/ paths`
      );
    }
  }
  if (declaredNothing && !LAYOUT.hasDelta) {
    const note =
      `no governance delta at "${DELTA}": nothing is declared, so no declared path was verified ` +
      `(the artifacts scan of "${artifacts}/" still ran). ` +
      `Pass --delta <path> if this repo's delta lives elsewhere.`;
    // Any real violation the artifacts scan found still fails; the skip only
    // covers the assertions that could not run.
    if (failures.length > 0) return [note, ...failures];
    return { skipped: note };
  }
  return failures;
}

// ---------- check 5 (--l0): l0-paths ----------

// Reads the L0 Path Allowlist from the repo's governance delta: a fenced block
// whose info string is `l0-allowlist`, containing `allow <glob> <shape>` /
// `deny <glob>` lines (llm/governance/l0-fast-track.md §L0 Path Allowlist).
function parseAllowlist() {
  // Security property 1: the allowlist is read from the base ref, never from
  // the working tree, so an L0 PR cannot amend the allowlist that judges it.
  // Fallback to the worktree only if the base delta predates the block
  // (bootstrap), with a loud warning.
  let doc;
  try {
    doc = git('show', `${BASE}:${DELTA}`);
    if (!doc.includes('```l0-allowlist')) doc = null;
  } catch {
    doc = null;
  }
  if (doc === null) {
    console.warn(`WARN: reading L0 allowlist from working tree (absent on ${BASE} — bootstrap only)`);
    doc = read(path.join(ROOT, DELTA));
  }
  const fenced = doc.match(/```l0-allowlist\n([\s\S]*?)```/);
  if (!fenced) throw new Error(`no \`\`\`l0-allowlist fenced block found in ${DELTA}`);
  const allow = []; // [glob, shape]
  const deny = [];
  for (const raw of fenced[1].split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const m = line.match(/^(allow|deny)\s+(\S+)(?:\s+(\S+))?$/);
    if (!m) throw new Error(`unparseable l0-allowlist line: "${line}"`);
    if (m[1] === 'deny') {
      deny.push(m[2]);
    } else {
      if (!SHAPES.includes(m[3])) {
        throw new Error(`allow line for "${m[2]}" needs a shape (one of ${SHAPES.join(', ')}): "${line}"`);
      }
      allow.push([m[2], m[3]]);
    }
  }
  if (allow.length === 0) throw new Error(`parsed no allow rules from the l0-allowlist block in ${DELTA}`);
  return { allow, deny };
}

// Constrained legal shape for an added ADR Status line — no free prose in the
// parenthetical (llm/governance/l0-fast-track.md, shape `status-line-only`).
const LEGAL_STATUS_LINE = /^Status: (Proposed|Accepted|Superseded|Deprecated)( \(via (review and merge of )?PR #\d+(, \d{4}-\d{2}-\d{2})?\))?$/;

// Security property 2 (paired-diff shape constraints): pair every removed line
// with exactly one added line under a transform rule. Returns failures for
// unpaired lines or pairs violating the rule.
function pairedConstraint(file, removed, added, normalize, ruleName) {
  const failures = [];
  if (removed.length !== added.length) {
    failures.push(`${file}: unpaired diff lines (${removed.length} removed vs ${added.length} added) — L0 ${ruleName} edits must be 1:1 line replacements`);
    return failures;
  }
  const pool = added.map(normalize);
  for (const r of removed) {
    const idx = pool.indexOf(normalize(r));
    if (idx === -1) {
      failures.push(`${file}: removed line has no ${ruleName}-equivalent added counterpart: "${r.slice(0, 80)}"`);
    } else {
      pool.splice(idx, 1);
    }
  }
  return failures;
}

function shapeConstraint(file, shape) {
  if (shape === 'path-only') return [];
  const { added, removed } = diffLines(file);
  const changed = [...added, ...removed];
  if (shape === 'status-line-only') {
    const bad = changed.filter((l) => !/^Status:/.test(l));
    if (bad.length) return [`${file}: diff must be Status-line-only for L0 (${bad.length} other changed line(s))`];
    const shapeBad = added.filter((l) => !LEGAL_STATUS_LINE.test(l.trim()));
    if (shapeBad.length)
      return [`${file}: Status line must match "Status: <Legal> (via PR #n[, YYYY-MM-DD])": "${shapeBad[0].slice(0, 90)}"`];
    return [];
  }
  if (shape === 'index-table-rows') {
    const bad = changed.filter((l) => l.trim() !== '' && !l.startsWith('|'));
    if (bad.length) return [`${file}: L0 diff must be confined to index-table rows (${bad.length} non-table line(s))`];
    return [];
  }
  if (shape === 'checkbox-only') {
    const bad = changed.filter((l) => !/^\s*[-*]\s+\[( |[xX])\]\s/.test(l));
    if (bad.length) return [`${file}: L0 diff must be checkbox list items only (${bad.length} non-checkbox line(s))`];
    // Each removed/added pair must be identical except the checkbox toggle.
    return pairedConstraint(file, removed, added, (l) => l.replace(/\[( |[xX])\]/, '[·]'), 'checkbox-toggle');
  }
  if (shape === 'link-target-only') {
    const bad = changed.filter((l) => l.trim() !== '' && !/\]\([^)]*\)/.test(l));
    if (bad.length)
      return [`${file}: L0 changes here are link fixes only; ${bad.length} changed line(s) contain no Markdown link`];
    // Each pair must be identical except Markdown link TARGETS —
    // link text and all surrounding prose must be unchanged.
    return pairedConstraint(file, removed, added, (l) => l.replace(/\]\([^)]*\)/g, '](·)'), 'link-target');
  }
  return [`${file}: unknown shape "${shape}"`];
}

function checkL0Paths() {
  const failures = [];
  const { allow, deny } = parseAllowlist();
  const hardDenyRe = HARD_DENY.map((g) => [g, globToRegExp(g)]);
  const denyRe = deny.map((g) => [g, globToRegExp(g)]);
  const allowRe = allow.map(([g, shape]) => [g, globToRegExp(g), shape]);
  for (const file of changedFiles()) {
    const hard = hardDenyRe.find(([, re]) => re.test(file));
    if (hard) {
      failures.push(`${file}: matches always-denied pattern "${hard[0]}" (canonical deny rule) — fails --l0 outright`);
      continue;
    }
    const denied = denyRe.find(([, re]) => re.test(file));
    if (denied) {
      failures.push(`${file}: matches disallowed pattern "${denied[0]}" — fails --l0 outright`);
      continue;
    }
    const allowed = allowRe.find(([, re]) => re.test(file));
    if (!allowed) {
      failures.push(`${file}: matches no L0 allowlist pattern`);
      continue;
    }
    failures.push(...shapeConstraint(file, allowed[2]));
  }
  return failures;
}

// ---------- check 6 (--l0): cert-present ----------

const DECLARATIONS = [
  'Architecture',
  'Product meaning and requirements',
  'ADR meaning',
  'Business rules',
  'Privacy and consent policy',
  'Security posture and controls',
  'Implementation behavior',
];

function checkCert() {
  let text;
  if (certFile) {
    if (!fs.existsSync(certFile)) return [`--cert-file ${certFile}: file not found`];
    text = read(certFile);
  } else if (!process.stdin.isTTY) {
    text = fs.readFileSync(0, 'utf8');
  } else {
    return ['no certification supplied: pass --cert-file <path> or pipe the PR body on stdin'];
  }
  const failures = [];
  if (!/Administrative Change Certification/.test(text)) {
    failures.push('missing "Administrative Change Certification" heading');
  }
  for (const d of DECLARATIONS) {
    if (!new RegExp(`\\[[xX]\\]\\s+${d}`).test(text)) {
      failures.push(`declaration not present and checked ("[x] ${d}")`);
    }
  }
  return failures;
}

// ---------- security checks (--security): the G-5 security baseline ----------
//
// Design: llm/specs/2026-12-09-chief-security-architect-design.md §Layer 2.
//
// These checks read the working tree and local git ONLY. No network, no CVE
// feed, no vulnerability database, no advisory API. That is deliberate, and
// for the same reason the v0.6.0 checks refuse to print a bare PASS: a check
// that silently passes when it cannot reach its facts is worse than no check.
// Everything below is decidable from files the repo itself carries, so a
// result means the same thing offline, in CI, and on a fork.
//
// Two of the five checks (workflows, secrets) are universal: they run whatever
// the delta says, because a write-all token or a committed private key is a
// defect in a paper repo too. The other three (delta, policy, deps) read the
// delta's `## Security Baseline` table, and SKIP — loudly, naming why — when
// they cannot read the fact they depend on.

function trackedFiles() {
  return git('ls-files', '-z').split('\0').filter(Boolean);
}

// Field labels of the `| Field | Answer |` table in the delta's
// `## Security Baseline` section (llm/governance/governance-delta-template.md).
// Matched case-insensitively against the first cell. Order is report order.
const SECURITY_FIELDS = [
  ['riskOwner', 'Risk owner'],
  ['surface', 'Security surface'],
  ['threatModel', 'Threat model'],
  ['lockfile', 'Lockfile required'],
  ['updateTool', 'Update tool'],
  ['patchSla', 'Patch SLA'],
  ['secrets', 'Secret handling'],
  ['codingStandard', 'Secure coding standard'],
  ['testing', 'Security testing'],
  ['intake', 'Vulnerability intake'],
  ['exclusions', 'Exclusions'],
];

const NOT_APPLICABLE = /^(not applicable|n\/a|none)\b/i;
const stripMd = (s) => s.replace(/\*\*/g, '').trim();
const backtickedPath = (s) => {
  const m = s.match(/`([^`\s]+)`/);
  return m ? m[1].replace(/\/+$/, '') : null;
};

// Parses the Security Baseline section. Never throws; the shape it returns
// tells each check what it can and cannot verify.
function readSecurityBaseline() {
  const out = { hasDelta: false, hasSection: false, hasTable: false, fields: {} };
  const abs = path.join(ROOT, DELTA);
  if (!fs.existsSync(abs)) return out;
  out.hasDelta = true;
  const lines = read(abs).split('\n');
  const start = lines.findIndex((l) => /^##\s+Security Baseline\s*$/i.test(l.trim()));
  if (start < 0) return out;
  out.hasSection = true;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+\S/.test(lines[i])) { end = i; break; }
  }
  for (const line of lines.slice(start + 1, end)) {
    if (!line.trim().startsWith('|')) continue;
    if (/^[\s|:-]+$/.test(line.trim())) continue; // separator row
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    const label = stripMd(cells[0]).replace(/`/g, '').toLowerCase();
    if (label === 'field') { out.hasTable = true; continue; }
    const field = SECURITY_FIELDS.find(([, l]) => l.toLowerCase() === label);
    if (field && !(field[0] in out.fields)) out.fields[field[0]] = stripMd(cells.slice(1).join(' | '));
  }
  return out;
}

const isPlaceholder = (s) =>
  s === '' || /^\[.*\]$/.test(s) || /<[^>]*>/.test(s) || /^(tbd|todo|\?+|-+|…|\.\.\.)$/i.test(s);
const isNotApplicable = (s) => NOT_APPLICABLE.test(s);

// Returns null when the answer is acceptable, else the reason it is not.
// "not applicable, because <reason>" is valid for every field except the
// risk owner. A bare "n/a" is not: the reason is the answer.
function securityAnswerProblem(key, v) {
  if (v === undefined) return 'row missing';
  if (isPlaceholder(v)) return 'unanswered (empty or still the template placeholder)';
  if (key === 'exclusions' && /^none\.?$/i.test(v)) return null; // "no exclusions" is a complete answer
  if (key === 'riskOwner') {
    if (isNotApplicable(v)) return 'must name a human; a risk owner is never "not applicable"';
    // Cannot prove a name is a person; can reject the obvious non-persons.
    if (/\b(claude|agents?|ai|bots?|chief[\s-]+\w+|steward|team|committee|tbd)\b/i.test(v)) {
      return 'must name one accountable human, not a role, team or agent';
    }
    return null;
  }
  if (isNotApplicable(v)) {
    return /\bbecause\b\s*\S+(?:\s+\S+){2,}/i.test(v)
      ? null
      : 'a "not applicable"/"none" answer must give its reason: "not applicable, because <reason>"';
  }
  // Field grammars the dependent checks need to read mechanically.
  if (key === 'lockfile' && !/^yes\b/i.test(v)) return 'must start with "yes" or "not applicable, because ..."';
  if (key === 'intake' && !/^(external|internal)\b/i.test(v)) {
    return 'must start with "external", "internal", or "not applicable, because ..."';
  }
  if (key === 'updateTool' && !/\b(dependabot|renovate)\b/i.test(v) && !backtickedPath(v)) {
    return 'name dependabot or renovate, or give the tool\'s config path in backticks, so security.deps can verify it';
  }
  if (key === 'threatModel') {
    const p = backtickedPath(v);
    if (!p) return 'give the threat model path in backticks, or "none, because ..."';
    if (!fs.existsSync(path.join(ROOT, p))) return `declares "${p}", which does not exist`;
  }
  return null;
}

let SECURITY_BASELINE_CACHE = null;
const securityBaseline = () => (SECURITY_BASELINE_CACHE ??= readSecurityBaseline());

// ---- security.delta ----

function checkSecurityDelta() {
  const b = securityBaseline();
  if (!b.hasDelta) {
    return { skipped: `no governance delta at "${DELTA}": no Security Baseline was checked. Pass --delta <path> if this repo's delta lives elsewhere.` };
  }
  if (!b.hasSection) {
    return [`${DELTA}: no "## Security Baseline" section — add it from llm/governance/governance-delta-template.md. "not applicable, because ..." is a valid answer for every field except the risk owner.`];
  }
  if (!b.hasTable) {
    return [`${DELTA} §Security Baseline: no "| Field | Answer |" table parsed, so no field could be read`];
  }
  const failures = [];
  for (const [key, label] of SECURITY_FIELDS) {
    const problem = securityAnswerProblem(key, b.fields[key]);
    if (problem) failures.push(`${DELTA} §Security Baseline: "${label}" — ${problem}`);
  }
  return failures;
}

// ---- security.policy ----

// The three locations GitHub itself recognizes for a security policy.
const SECURITY_POLICY_PATHS = ['SECURITY.md', '.github/SECURITY.md', 'docs/SECURITY.md'];

function checkSecurityPolicy() {
  const b = securityBaseline();
  const intake = b.fields.intake;
  if (!b.hasDelta || !b.hasSection || securityAnswerProblem('intake', intake)) {
    return { skipped: `the delta declares no readable "Vulnerability intake" answer (see security.delta), so whether SECURITY.md is required could not be decided` };
  }
  if (!/^external\b/i.test(intake)) {
    return { skipped: `the delta declares no external vulnerability intake ("${intake.slice(0, 60)}"): SECURITY.md is not required, nothing was checked` };
  }
  const found = SECURITY_POLICY_PATHS.find((p) => fs.existsSync(path.join(ROOT, p)));
  if (!found) {
    return [`the delta declares external vulnerability intake, but no security policy exists at ${SECURITY_POLICY_PATHS.join(', ')}`];
  }
  if (read(path.join(ROOT, found)).trim() === '') return [`${found}: exists but is empty`];
  return [];
}

// ---- security.workflows ----

// A deliberately small YAML reader: GitHub workflow files are regular enough
// that indentation and keys answer every question these checks ask, and a
// dependency-free checker cannot pull in a YAML library. Comments are
// stripped; block-scalar bodies (`run: |`) are skipped for key lookups, so a
// shell script that happens to say "permissions:" is not read as a key.
function stripYamlComment(line) {
  let inS = false;
  let inD = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (c === '#' && !inS && !inD && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).replace(/\s+$/, '');
  }
  return line.replace(/\s+$/, '');
}
const indentOf = (l) => l.match(/^ */)[0].length;
function yamlKeyLines(text) {
  const out = [];
  let blockIndent = -1;
  text.split('\n').forEach((raw, i) => {
    const l = stripYamlComment(raw);
    if (l.trim() === '') return;
    if (blockIndent >= 0) {
      if (indentOf(l) > blockIndent) return;
      blockIndent = -1;
    }
    out.push({ n: i + 1, l });
    if (/:\s*[|>][+-]?\d*\s*$/.test(l)) blockIndent = indentOf(l);
  });
  return out;
}
// The top-level mapping entry `key:` and the lines nested under it.
function yamlTopBlock(ls, key) {
  const re = new RegExp(`^['"]?${key}['"]?\\s*:`);
  const i = ls.findIndex((x) => indentOf(x.l) === 0 && re.test(x.l));
  if (i < 0) return null;
  let end = ls.length;
  for (let k = i + 1; k < ls.length; k++) if (indentOf(ls[k].l) === 0) { end = k; break; }
  return { head: ls[i], body: ls.slice(i + 1, end) };
}
const inlineValue = (l) => l.slice(l.indexOf(':') + 1).trim();

// GitHub-owned actions are exempt from SHA pinning: GitHub already runs the
// runner, so pinning its own actions narrows no trust boundary. Every other
// owner is third-party and must pin a full commit SHA, because a tag is
// mutable and whoever controls it controls the job.
const FIRST_PARTY_ACTION_OWNERS = ['actions', 'github'];

// Expressions that name the pull request's head (attacker-controlled) code.
const PR_HEAD_REF = /github\.event\.pull_request\.head\.(sha|ref)|github\.head_ref|refs\/pull\/[^\s'"]*\/(head|merge)/;

function checkWorkflowFile(file, text) {
  const failures = [];
  const ls = yamlKeyLines(text);

  // 1. Permissions: a top-level block, or one on every job.
  const top = yamlTopBlock(ls, 'permissions');
  if (top) {
    const v = inlineValue(top.head.l);
    if (/^write-all\b/.test(v)) {
      failures.push(`${file}:${top.head.n}: top-level "permissions: write-all" — declare the minimal scopes instead`);
    } else {
      const writes = [];
      const flow = v.match(/^\{(.*)\}$/);
      if (flow) for (const m of flow[1].matchAll(/([\w-]+)\s*:\s*write\b/g)) writes.push(m[1]);
      for (const x of top.body) { const m = x.l.match(/^\s*([\w-]+)\s*:\s*write\b/); if (m) writes.push(m[1]); }
      if (writes.length) {
        failures.push(`${file}:${top.head.n}: top-level permissions grant write (${writes.join(', ')}) to every job — grant write only on the job that needs it`);
      }
    }
  }
  const jobs = yamlTopBlock(ls, 'jobs');
  if (jobs && jobs.body.length) {
    const jobIndent = indentOf(jobs.body[0].l);
    const heads = jobs.body.map((x, i) => [x, i]).filter(([x]) => indentOf(x.l) === jobIndent);
    heads.forEach(([head, i], h) => {
      const name = head.l.trim().replace(/:.*$/, '').replace(/^['"]|['"]$/g, '');
      const end = h + 1 < heads.length ? heads[h + 1][1] : jobs.body.length;
      const body = jobs.body.slice(i + 1, end);
      const childIndent = body.length ? indentOf(body[0].l) : -1;
      const perm = body.find((x) => indentOf(x.l) === childIndent && /^\s*permissions\s*:/.test(x.l));
      if (perm && /^write-all\b/.test(inlineValue(perm.l))) {
        failures.push(`${file}:${perm.n}: job "${name}" uses "permissions: write-all" — declare the minimal scopes instead`);
      }
      if (!top && !perm) {
        failures.push(`${file}:${head.n}: job "${name}" declares no permissions: block and the workflow has no top-level one, so it gets the repository's default token scope (possibly write-all)`);
      }
    });
  }

  // 2. pull_request_target that checks out the PR head. Raw lines, not
  // yamlKeyLines: the dangerous checkout is just as often inside a `run:`
  // script as in an actions/checkout `ref:`.
  const on = yamlTopBlock(ls, 'on');
  const triggers = on ? [on.head, ...on.body].map((x) => x.l).join('\n') : '';
  if (/\bpull_request_target\b/.test(triggers)) {
    text.split('\n').forEach((raw, i) => {
      const l = stripYamlComment(raw);
      if (!PR_HEAD_REF.test(l)) return;
      if (/^\s*-?\s*ref\s*:/.test(l) || /\b(git\s+(checkout|fetch|switch|pull)|gh\s+pr\s+checkout)\b/.test(l)) {
        failures.push(`${file}:${i + 1}: pull_request_target workflow checks out the pull request head — untrusted code would run with a privileged token and repository secrets`);
      }
    });
    for (const [i, raw] of text.split('\n').entries()) {
      if (/\bgh\s+pr\s+checkout\b/.test(stripYamlComment(raw)) && !PR_HEAD_REF.test(raw)) {
        failures.push(`${file}:${i + 1}: pull_request_target workflow runs "gh pr checkout" — untrusted code would run with a privileged token and repository secrets`);
      }
    }
  }

  failures.push(...checkActionPins(file, ls));
  return failures;
}

function checkActionPins(file, ls) {
  const failures = [];
  for (const x of ls) {
    const m = x.l.match(/^\s*(?:-\s+)?uses\s*:\s*['"]?([^'"\s]+)['"]?\s*$/);
    if (!m) continue;
    const ref = m[1];
    if (ref.startsWith('./')) continue; // local action or reusable workflow in this repo
    if (ref.startsWith('docker://')) {
      if (!/@sha256:[0-9a-f]{64}$/.test(ref)) failures.push(`${file}:${x.n}: ${ref} is not pinned to an image digest (@sha256:...)`);
      continue;
    }
    const at = ref.lastIndexOf('@');
    const owner = ref.split('/')[0].toLowerCase();
    if (FIRST_PARTY_ACTION_OWNERS.includes(owner)) continue;
    const version = at < 0 ? '' : ref.slice(at + 1);
    if (!/^[0-9a-f]{40}$/.test(version)) {
      failures.push(`${file}:${x.n}: third-party action ${ref} is ${at < 0 ? 'unpinned' : `pinned to "${version}"`}, not a full 40-character commit SHA`);
    }
  }
  return failures;
}

function checkSecurityWorkflows() {
  const tracked = trackedFiles();
  const workflows = tracked.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f));
  // Local composite actions can call third-party actions too: pin-check them.
  const actions = tracked.filter((f) => /^\.github\/.*(^|\/)action\.ya?ml$/.test(f) && !workflows.includes(f));
  if (workflows.length === 0 && actions.length === 0) {
    return { skipped: 'no tracked workflow files under .github/workflows/: no workflow was checked' };
  }
  const failures = [];
  for (const f of workflows) {
    if (fs.existsSync(path.join(ROOT, f))) failures.push(...checkWorkflowFile(f, read(path.join(ROOT, f))));
  }
  for (const f of actions) {
    if (fs.existsSync(path.join(ROOT, f))) failures.push(...checkActionPins(f, yamlKeyLines(read(path.join(ROOT, f)))));
  }
  return failures;
}

// ---- security.deps ----

// Manifest basename -> lockfiles that satisfy it. A lockfile in the manifest's
// own directory or any ancestor counts (npm/pnpm/yarn and Cargo workspaces put
// one lockfile at the workspace root). Only TRACKED lockfiles count: the
// point is that the resolved tree is reproducible from the commit.
const LOCKFILES = {
  'package.json': ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'],
  'Pipfile': ['Pipfile.lock'],
  'pyproject.toml': ['poetry.lock', 'uv.lock', 'pdm.lock', 'Pipfile.lock'],
  'Cargo.toml': ['Cargo.lock'],
  'go.mod': ['go.sum'],
  'Gemfile': ['Gemfile.lock'],
  'composer.json': ['composer.lock'],
};

// A manifest that declares no dependencies needs no lockfile: a pyproject.toml
// that only configures a linter, a go.mod with no require, a package.json
// that only holds scripts. Flagging those would teach people to ignore this.
function declaresDependencies(file, text) {
  const base = path.posix.basename(file);
  if (base === 'package.json' || base === 'composer.json') {
    try {
      const j = JSON.parse(text);
      const keys = base === 'package.json' ? ['dependencies', 'devDependencies', 'optionalDependencies'] : ['require', 'require-dev'];
      return keys.some((k) => j[k] && Object.keys(j[k]).length > 0);
    } catch { return true; } // unparseable: assume it does, and let the lockfile question stand
  }
  if (base === 'pyproject.toml') return /^\s*dependencies\s*=\s*\[\s*["']/m.test(text) || /^\[tool\.poetry\.(dev-)?dependencies\]/m.test(text);
  if (base === 'go.mod') return /^\s*require\b/m.test(text);
  if (base === 'Cargo.toml') return /^\[(dev-|build-)?dependencies\]/m.test(text) || /^\[workspace\.dependencies\]/m.test(text);
  return true; // Pipfile, Gemfile: their only purpose is declaring dependencies
}

const DEPENDABOT_PATHS = ['.github/dependabot.yml', '.github/dependabot.yaml'];
const RENOVATE_PATHS = [
  'renovate.json', 'renovate.json5', '.github/renovate.json', '.github/renovate.json5',
  '.gitlab/renovate.json', '.gitlab/renovate.json5', '.renovaterc', '.renovaterc.json', '.renovaterc.json5',
];

function checkSecurityDeps() {
  const b = securityBaseline();
  const lock = b.fields.lockfile;
  const tool = b.fields.updateTool;
  const readable = (k, v) => b.hasSection && !securityAnswerProblem(k, v);
  if (!b.hasDelta || !readable('lockfile', lock) || !readable('updateTool', tool)) {
    return { skipped: 'the delta declares no readable "Lockfile required" and "Update tool" answers (see security.delta), so what is required could not be decided' };
  }
  const lockRequired = /^yes\b/i.test(lock);
  const toolRequired = !isNotApplicable(tool);
  if (!lockRequired && !toolRequired) {
    return { skipped: 'the delta requires neither a lockfile nor an update tool: nothing was checked' };
  }
  const tracked = trackedFiles();
  const trackedSet = new Set(tracked);
  const failures = [];
  let verified = 0;
  if (lockRequired) {
    const manifests = tracked.filter((f) => {
      if (!(path.posix.basename(f) in LOCKFILES)) return false;
      if (/(^|\/)(node_modules|vendor)\//.test(f)) return false;
      const abs = path.join(ROOT, f);
      return fs.existsSync(abs) && declaresDependencies(f, read(abs));
    });
    for (const m of manifests) {
      verified++;
      const names = LOCKFILES[path.posix.basename(m)];
      let dir = path.posix.dirname(m);
      let found = false;
      for (;;) {
        if (names.some((n) => trackedSet.has(dir === '.' ? n : `${dir}/${n}`))) { found = true; break; }
        if (dir === '.') break;
        dir = path.posix.dirname(dir);
      }
      if (!found) failures.push(`${m}: declares dependencies but no tracked lockfile (${names.join(' | ')}) in its directory or any ancestor`);
    }
  }
  if (toolRequired) {
    verified++;
    const declared = backtickedPath(tool);
    let candidates = [];
    if (declared) candidates = [declared];
    else if (/\bdependabot\b/i.test(tool)) candidates = DEPENDABOT_PATHS;
    else if (/\brenovate\b/i.test(tool)) candidates = RENOVATE_PATHS;
    const hasRenovateKey = /\brenovate\b/i.test(tool) && !declared && trackedSet.has('package.json') &&
      (() => { try { return 'renovate' in JSON.parse(read(path.join(ROOT, 'package.json'))); } catch { return false; } })();
    if (!candidates.some((c) => trackedSet.has(c)) && !hasRenovateKey) {
      failures.push(`the delta declares update tool "${tool.slice(0, 60)}", but no tracked config exists at ${candidates.join(', ')}`);
    }
  }
  if (verified === 0) {
    return { skipped: 'a lockfile is required but no tracked manifest declares dependencies, and no update tool is required: nothing was checked' };
  }
  return failures;
}

// ---- security.secrets ----

// High-confidence patterns only: each has a fixed, vendor-assigned prefix or
// framing, so a match is almost never a coincidence. Generic "high entropy
// string" detection is deliberately absent — it is the false-positive engine
// that teaches people to ignore a scanner. This is not a replacement for a
// secret-scanning service; it is the floor every repo can run offline.
const SECRET_RULES = [
  ['aws-access-key-id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['github-fine-grained-pat', /\bgithub_pat_[A-Za-z0-9_]{60,}\b/],
  ['private-key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/],
  ['slack-token', /\bxox[abposr]-[0-9A-Za-z-]{10,}/],
  ['stripe-live-key', /\b[sr]k_live_[0-9A-Za-z]{24,}\b/],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['anthropic-api-key', /\bsk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{20,}/],
  ['openai-api-key', /\bsk-[A-Za-z0-9_-]*T3BlbkFJ[A-Za-z0-9_-]+/],
  ['npm-token', /\bnpm_[A-Za-z0-9]{36}\b/],
];
// A line carrying this marker is exempt. The exemption is visible in the diff
// and therefore reviewable, which is the point: suppression is a decision.
const SECRET_ALLOW_MARKER = 'security: allow-secret';
const SECRET_SCAN_MAX_BYTES = 5 * 1024 * 1024;

function checkSecuritySecrets() {
  const failures = [];
  const oversized = [];
  for (const f of trackedFiles()) {
    const abs = path.join(ROOT, f);
    let st;
    try { st = fs.lstatSync(abs); } catch { continue; } // tracked but deleted in the worktree
    if (!st.isFile()) continue; // symlinks, submodules
    // Binary test first, from the head of the file only, so a large PDF or
    // dataset is skipped as binary rather than reported as unscanned text.
    const head = Buffer.alloc(Math.min(8000, st.size));
    const fd = fs.openSync(abs, 'r');
    try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
    if (head.includes(0)) continue; // binary
    if (st.size > SECRET_SCAN_MAX_BYTES) { oversized.push(f); continue; }
    fs.readFileSync(abs, 'utf8').split('\n').forEach((line, i) => {
      if (line.includes(SECRET_ALLOW_MARKER)) return;
      for (const [rule, re] of SECRET_RULES) {
        const m = line.match(re);
        if (m && !m[0].includes('EXAMPLE')) {
          // Never print the value: the report goes to CI logs.
          failures.push(`${f}:${i + 1}: matches ${rule} (value not printed)`);
          break;
        }
      }
    });
  }
  if (oversized.length) {
    failures.push(...oversized.map((f) => `${f}: larger than ${SECRET_SCAN_MAX_BYTES} bytes, NOT scanned — exclude it from the repo or scan it with a dedicated tool`));
  }
  return failures;
}

// ---------- runner ----------

const checks = [
  ['governance-links', checkLinks],
  ['adr-index', checkAdrIndex],
  ['adr-status', checkAdrStatus],
];
if (layoutMode) checks.push(['layout', checkLayout]);
// Workflows first: it is the highest-value check of the five (a write-all token
// or a pull_request_target head checkout is directly exploitable).
if (securityMode) {
  checks.push(
    ['security.workflows', checkSecurityWorkflows],
    ['security.secrets', checkSecuritySecrets],
    ['security.delta', checkSecurityDelta],
    ['security.policy', checkSecurityPolicy],
    ['security.deps', checkSecurityDeps],
  );
}
if (l0Mode) checks.push(['l0-paths', checkL0Paths], ['cert-present', checkCert]);

// A check returns an array of failures, or `{ skipped: reason }` when it could
// not run at all. SKIP is printed as its own outcome and named in the summary:
// a reader must never mistake "verified nothing" for "verified and clean". A
// skip does not fail the run (see checkLayout for why that grading is right).
let failed = 0;
const skipped = [];
for (const [name, fn] of checks) {
  let failures;
  try {
    failures = fn();
  } catch (e) {
    failures = [`check error: ${e.message}`];
  }
  if (!Array.isArray(failures) && failures && failures.skipped) {
    skipped.push(name);
    console.log(`SKIP  ${name} — NOT VERIFIED`);
    console.log(`      - ${failures.skipped}`);
  } else if (failures.length === 0) {
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}`);
    for (const f of failures) console.log(`      - ${f}`);
  }
}
const skipNote = skipped.length ? ` ${skipped.length} check(s) SKIPPED, verifying nothing: ${skipped.join(', ')}.` : '';
console.log(
  failed === 0
    ? `\n${checks.length - skipped.length} of ${checks.length} checks passed, 0 failed.${skipNote}`
    : `\n${failed} of ${checks.length} check(s) failed.${skipNote}`
);
process.exit(failed === 0 ? 0 : 1);
