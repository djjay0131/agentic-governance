#!/usr/bin/env node
// Regression tests for governance-checks.mjs.
//
// The checker is the enforcement mechanism for the two-plane rule, and until
// v0.6.0 it had no tests. It shipped a silent defect for the whole life of the
// `artifacts` slot: LAYOUT_SLOTS matched labels by unanchored substring, and
// /plan/i matched the delta template's own "Artifacts directory (the data
// plane)" label, so the artifacts declaration bound to `plans` and artifacts
// fell back to its default. A repo declaring a non-default artifacts directory
// had the drift scan pointed at the wrong tree and was told PASS.
//
// The script has no main guard and resolves ROOT from `git rev-parse`, so these
// are end-to-end: build a throwaway git repo, run the real checker in it, and
// assert on its output and exit code.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHECKER = fileURLToPath(new URL('./governance-checks.mjs', import.meta.url));
let failed = 0;

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'govchk-'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  }
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  // `git init -b` needs git >= 2.28; this runs on 2.25 too.
  git('init', '-q');
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: dir, stdio: 'pipe' });
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  git('add', '-A');
  git('commit', '-qm', 'fixture');
  return dir;
}

function runChecker(dir, args = ['--layout']) {
  try {
    return { code: 0, out: execFileSync('node', [CHECKER, ...args], { cwd: dir, encoding: 'utf8' }) };
  } catch (e) {
    return { code: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

function check(name, cond, detail) {
  if (cond) { console.log(`PASS  ${name}`); return; }
  failed++;
  console.log(`FAIL  ${name}`);
  if (detail) console.log(`      ${detail.split('\n').join('\n      ')}`);
}

const delta = (layoutLines) => `# Governance Delta: fixture

Governance: agentic-governance v0.6

## Repository Layout

${layoutLines}

## L0 Path Allowlist

\`\`\`l0-allowlist
allow llm/** link-target-only
\`\`\`
`;

// ---------------------------------------------------------------------------
// The bug: "Artifacts directory (the data plane)" must bind `artifacts`.
// A control-plane document under the DECLARED artifacts dir must be flagged.
// Before the fix, artifacts fell back to "docs", so `published/` went unscanned
// and the checker reported PASS.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta(
      '- Governance directory: `llm/governance/`\n' +
      '- Artifacts directory (the data plane): `published/`'
    ),
    // a POLICY_BASENAME: control plane, must never sit in the artifacts tree
    'published/architecture-governance.md': '# nope\n',
    'docs/README.md': '# decoy: the OLD default artifacts dir, deliberately clean\n',
  });
  const { code, out } = runChecker(dir);
  check(
    'artifacts label containing "plane" binds artifacts, not plans',
    /FAIL {2}layout/.test(out) && out.includes('published/architecture-governance.md'),
    `exit=${code}\n${out}`
  );
  check(
    'the drift scan reads the DECLARED artifacts dir, not the default',
    !/docs\/README\.md/.test(out),
    out
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// A declared path that does not exist must fail. This is the kgcs #8/#9
// collision: declaring `plans` over a directory nothing occupies.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta(
      '- Governance directory: `llm/governance/`\n' +
      '- Plans directory: `llm/plans/`'
    ),
    'docs/README.md': '# artifacts\n',
  });
  const { out } = runChecker(dir);
  check(
    'a declared-but-missing path fails with the slot named',
    /FAIL {2}layout/.test(out) && /plans declared as "llm\/plans"/.test(out),
    out
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// "Sprint plans directory" must bind sprints, not plans (v0.5.0 ordering).
// Asserted here so the \b-anchoring change cannot silently undo it.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta(
      '- Governance directory: `llm/governance/`\n' +
      '- Sprint plans directory: `llm/sprints/`'
    ),
    'llm/sprints/README.md': '# sprints\n',
    'docs/README.md': '# artifacts\n',
  });
  const { out } = runChecker(dir);
  check(
    '"Sprint plans directory" binds sprints, not plans',
    /PASS {2}layout/.test(out),
    out
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// No delta at all: a graded SKIP, never a bare PASS. A check that verifies
// nothing must say so.
// ---------------------------------------------------------------------------
{
  const dir = fixture({ 'docs/README.md': '# artifacts\n' });
  const { out } = runChecker(dir);
  check(
    'a missing delta reports SKIP, not PASS',
    /SKIP {2}layout/.test(out) && /NOT VERIFIED/.test(out),
    out
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// adr-index / adr-status must NOT pass on a nonexistent ADR directory.
// Two repos (mats-12-application, agentic-kgis) ran for weeks with both checks
// green while the checker resolved ADR_REL to a directory that did not exist:
// adrFiles() returned [] and the empty set satisfied every assertion.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/README.md': '# artifacts\n',
  });
  const { out } = runChecker(dir);
  check(
    'adr-index SKIPs when the ADR directory does not exist',
    /SKIP {2}adr-index/.test(out) && /no ADR was checked/.test(out),
    out
  );
  check(
    'adr-status SKIPs when the ADR directory does not exist',
    /SKIP {2}adr-status/.test(out),
    out
  );
  check(
    'neither ADR check reports a bare PASS on an absent directory',
    !/PASS {2}adr-index/.test(out) && !/PASS {2}adr-status/.test(out),
    out
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// A directory that exists but holds no ADRs is also verifying nothing.
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta(
      '- Governance directory: `llm/governance/`\n' +
      '- ADR directory: `llm/governance/adr/`'
    ),
    'llm/governance/adr/README.md': '# Index\n',
    'docs/README.md': '# artifacts\n',
  });
  const { out } = runChecker(dir);
  check(
    'an ADR directory with no ADRs SKIPs rather than passing',
    /SKIP {2}adr-index/.test(out) && /contains no ADR files/.test(out),
    out
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// A real ADR that agrees with its index row still passes — the guard must not
// turn every repo's ADR checks into a permanent SKIP.
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta(
      '- Governance directory: `llm/governance/`\n' +
      '- ADR directory: `llm/governance/adr/`'
    ),
    'llm/governance/adr/0001-a-real-decision.md': '# ADR-0001\n\nStatus: Accepted\n',
    'llm/governance/adr/README.md':
      '# Index\n\n| ADR | Title | Status |\n|---|---|---|\n' +
      '| [0001](0001-a-real-decision.md) | A real decision | Accepted |\n',
    'docs/README.md': '# artifacts\n',
  });
  const { out } = runChecker(dir);
  check(
    'a populated, consistent ADR directory still PASSes',
    /PASS {2}adr-index/.test(out) && /PASS {2}adr-status/.test(out),
    out
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// A passing run must not print git's own error text. existsInBase probes the
// base with `cat-file -e` and handles the miss, but execFileSync inherits
// stderr as well as capturing it, so every absent file leaked a bare
// "fatal: Not a valid object name" into CI logs on an otherwise green run.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta(
      '- Governance directory: `llm/governance/`\n' +
      '- ADR directory: `llm/governance/adr/`'
    ),
    'llm/governance/adr/0001-x.md': '# ADR-0001\n\nStatus: Accepted\n',
    'llm/governance/adr/README.md':
      '# Index\n\n| ADR | Title | Status |\n|---|---|---|\n| [0001](0001-x.md) | X | Accepted |\n',
    'docs/README.md': '# artifacts\n',
  });
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('checkout', '-q', '-b', 'feature');
  // files absent from the base: each one drives an expected-negative probe
  for (let i = 0; i < 4; i++) fs.writeFileSync(path.join(dir, `llm/governance/new-${i}.md`), `# new ${i}\n`);
  git('add', '-A');
  git('-c', 'user.email=t@e.invalid', '-c', 'user.name=t', 'commit', '-qm', 'add files absent from base');

  let stderr = '';
  try {
    execFileSync('node', [CHECKER, '--base', 'main', '--layout'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    stderr = e.stderr ?? '';
  }
  check(
    "git's own error text never reaches stderr",
    !/fatal:/.test(stderr),
    `stderr was:\n${stderr}`
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// exists -> declared. --layout verified declared->exists from the start, but
// never the inverse, so a repo could hold control-plane content in a canonical
// slot directory it never declared and still be told PASS. agentic-kg carried
// llm/plans/ with a file in it while its delta asserted "this repo has no such
// content", and all four checks passed.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'llm/plans/a-real-plan.md': '# a plan nobody declared\n',
    'docs/README.md': '# artifacts\n',
  });
  const { out } = runChecker(dir);
  check(
    'content in an undeclared canonical slot fails',
    /FAIL {2}layout/.test(out) && /"llm\/plans" exists and holds content.*plans slot is not declared/.test(out),
    out
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// A directory with NO canonical slot is legitimate — canon documents such paths
// as deliberately outside the slot table (llm/session_notes/, llm/construction/).
// It must not false-positive.
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'llm/session_notes/2026-09-10-a-note.md': '# journal\n',
    'docs/README.md': '# artifacts\n',
  });
  const { out } = runChecker(dir);
  check(
    'a directory with no canonical slot is not flagged',
    /PASS {2}layout/.test(out),
    out
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// An undeclared artifacts slot must NOT be flagged: docs/ exists in nearly every
// repo for unrelated reasons, and the slot has a safe canonical default.
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/index.md': '# a published site\n',
  });
  const { out } = runChecker(dir);
  check(
    'an undeclared artifacts slot is not flagged',
    /PASS {2}layout/.test(out),
    out
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// ===========================================================================
// --security: the G-5 security baseline
// (llm/specs/2026-12-09-chief-security-architect-design.md §Layer 2).
// Every check has a pass and a fail fixture; checks that can verify nothing
// must SKIP, never PASS.
// ===========================================================================

const SEC = ['--security'];
const outcome = (out, name) => {
  const m = out.match(new RegExp(`^(PASS|FAIL|SKIP) {2}${name.replace('.', '\\.')}\\b`, 'm'));
  return m ? m[1] : 'ABSENT';
};
function secRun(files) {
  const dir = fixture(files);
  const r = runChecker(dir, SEC);
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}

const PRODUCT_BASELINE = {
  'Risk owner': 'Dana Example (@dana)',
  'Security surface': 'CI workflow permissions and triggers; dependency manifests and lockfiles',
  'Threat model': '`llm/specs/threat-model.md`',
  'Lockfile required': 'yes',
  'Update tool': 'dependabot',
  'Patch SLA': 'critical 7 days, high 30 days, medium and low next release',
  'Secret handling': 'CI secrets store only; nothing in the tree',
  'Secure coding standard': 'OWASP ASVS 4.0 level 1',
  'Security testing': 'governance-checks --security in CI',
  'Vulnerability intake': 'external: GitHub private vulnerability reporting',
  'Exclusions': 'none',
};
// A paper repo: every field answered, almost all "not applicable, because".
const PAPER_BASELINE = {
  'Risk owner': 'Dana Example (@dana)',
  'Security surface': 'not applicable, because the repository holds a LaTeX paper and no executable product',
  'Threat model': 'none, because no security-relevant surface category is touched',
  'Lockfile required': 'not applicable, because there is no dependency manifest',
  'Update tool': 'not applicable, because there is no dependency manifest',
  'Patch SLA': 'not applicable, because nothing is shipped to users',
  'Secret handling': 'not applicable, because the build uses no credentials',
  'Secure coding standard': 'not applicable, because there is no production code',
  'Security testing': 'not applicable, because there is no production code',
  'Vulnerability intake': 'not applicable, because nothing is shipped to users',
  'Exclusions': 'none',
};
const secDelta = (fields, { section = true } = {}) => `# Governance Delta: fixture

Governance: agentic-governance v0.10

## Repository Layout

- Governance directory: \`llm/governance/\`
${section ? `
## Security Baseline

| Field | Answer |
|---|---|
${Object.entries(fields).map(([k, v]) => `| ${k} | ${v} |`).join('\n')}
` : ''}
## Roadmap

Path: none
`;
const DELTA_PATH = 'llm/governance/governance-delta.md';
const GOOD_WORKFLOW = `name: ci
on: [push, pull_request]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: some-org/some-action@0123456789abcdef0123456789abcdef01234567
      - uses: ./.github/actions/local
      - name: script mentioning keys must not be read as keys
        run: |
          cat > action-notes.txt <<'EOF'
          uses: evil/unpinned@v1
          EOF
`;
const productRepo = (over = {}) => ({
  [DELTA_PATH]: secDelta(PRODUCT_BASELINE),
  'llm/specs/threat-model.md': '# Threat model\n',
  'SECURITY.md': '# Security policy\n\nReport privately via GitHub.\n',
  '.github/workflows/ci.yml': GOOD_WORKFLOW,
  '.github/dependabot.yml': 'version: 2\nupdates: []\n',
  'package.json': JSON.stringify({ name: 'x', dependencies: { lodash: '^4' } }),
  'package-lock.json': '{}\n',
  ...over,
});

// ---- the whole baseline, both shapes of repo ----
{
  const { code, out } = secRun(productRepo());
  for (const c of ['security.workflows', 'security.secrets', 'security.delta', 'security.policy', 'security.deps']) {
    check(`product repo: ${c} PASSes`, outcome(out, c) === 'PASS', out);
  }
  check('product repo: --security exits 0', code === 0, out);
}
{
  // The paper-repo case: "not applicable, because ..." everywhere must PASS
  // security.delta, and the dependent checks must SKIP, not FAIL.
  const { code, out } = secRun({ [DELTA_PATH]: secDelta(PAPER_BASELINE), 'paper/main.tex': '\\documentclass{article}\n' });
  check('paper repo: an all-"not applicable, because" baseline PASSes security.delta', outcome(out, 'security.delta') === 'PASS', out);
  check('paper repo: security.policy SKIPs (no external intake)', outcome(out, 'security.policy') === 'SKIP', out);
  check('paper repo: security.deps SKIPs (nothing required)', outcome(out, 'security.deps') === 'SKIP', out);
  check('paper repo: security.workflows SKIPs (no workflows)', outcome(out, 'security.workflows') === 'SKIP', out);
  check('paper repo: --security exits 0', code === 0, out);
}

// ---- security.workflows (highest-value check) ----
{
  const wf = (body) => secRun(productRepo({ '.github/workflows/ci.yml': body }));
  let r = wf('on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n');
  check('workflows: a job with no permissions and no top-level block FAILs',
    outcome(r.out, 'security.workflows') === 'FAIL' && /job "build" declares no permissions/.test(r.out), r.out);

  r = wf('on: push\njobs:\n  a:\n    permissions:\n      contents: read\n    runs-on: ubuntu-latest\n    steps: []\n  b:\n    permissions: {}\n    runs-on: ubuntu-latest\n    steps: []\n');
  check('workflows: per-job permissions on every job PASSes', outcome(r.out, 'security.workflows') === 'PASS', r.out);

  r = wf('on: push\npermissions: write-all\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps: []\n');
  check('workflows: top-level write-all FAILs', /top-level "permissions: write-all"/.test(r.out), r.out);

  r = wf('on: push\npermissions:\n  contents: write\n  issues: read\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps: []\n');
  check('workflows: a top-level write scope FAILs', /top-level permissions grant write \(contents\)/.test(r.out), r.out);

  r = wf('on: push\npermissions: read-all\njobs:\n  a:\n    permissions:\n      contents: write\n    runs-on: ubuntu-latest\n    steps: []\n');
  check('workflows: write granted at job level only PASSes', outcome(r.out, 'security.workflows') === 'PASS', r.out);

  r = wf('on:\n  pull_request_target:\n    types: [opened]\npermissions:\n  contents: read\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          ref: ${{ github.event.pull_request.head.sha }}\n');
  check('workflows: pull_request_target checking out the head ref FAILs',
    /pull_request_target workflow checks out the pull request head/.test(r.out), r.out);

  r = wf('on: pull_request_target\npermissions:\n  contents: read\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: git fetch origin ${{ github.head_ref }}\n');
  check('workflows: pull_request_target fetching the head inside run: FAILs',
    /pull_request_target workflow checks out/.test(r.out), r.out);

  r = wf('on: pull_request_target\npermissions:\n  pull-requests: write\njobs:\n  label:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/labeler@v5\n');
  check('workflows: pull_request_target that never checks out the head is not flagged as a head checkout',
    !/checks out the pull request head/.test(r.out), r.out);

  r = wf(GOOD_WORKFLOW.replace('some-org/some-action@0123456789abcdef0123456789abcdef01234567', 'some-org/some-action@v2'));
  check('workflows: a third-party action pinned to a tag FAILs',
    /third-party action some-org\/some-action@v2 is pinned to "v2", not a full 40-character commit SHA/.test(r.out), r.out);

  r = wf(GOOD_WORKFLOW.replace('actions/checkout@v4', 'docker://alpine:3'));
  check('workflows: a docker action without a digest FAILs', /docker:\/\/alpine:3 is not pinned to an image digest/.test(r.out), r.out);

  r = wf(GOOD_WORKFLOW);
  check('workflows: first-party tags, local actions and run: script text are not flagged',
    outcome(r.out, 'security.workflows') === 'PASS', r.out);

  r = secRun(productRepo({
    '.github/actions/local/action.yml': 'runs:\n  using: composite\n  steps:\n    - uses: other-org/tool@main\n',
  }));
  check('workflows: an unpinned action inside a local composite action FAILs',
    /action\.yml:4: third-party action other-org\/tool@main/.test(r.out), r.out);
}

// ---- security.secrets ----
{
  // Built by concatenation so this test file never itself matches a rule.
  const awsKey = 'AKIA' + 'Q7XK3NZ2W9PLM4RT';
  const pem = '-----BEGIN ' + 'RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----\n';
  let r = secRun(productRepo({ 'src/config.js': `const k = "${awsKey}";\n`, 'deploy/key.pem': pem }));
  check('secrets: an AWS key id and a private key block FAIL',
    outcome(r.out, 'security.secrets') === 'FAIL' && /src\/config\.js:1: matches aws-access-key-id/.test(r.out) &&
    /deploy\/key\.pem:1: matches private-key/.test(r.out), r.out);
  check('secrets: the matched value is never printed', !r.out.includes(awsKey), r.out);

  const ghToken = 'ghp_' + 'a'.repeat(36);
  r = secRun(productRepo({
    'docs/aws.md': 'Example from AWS docs: AKIA' + 'IOSFODNN7EXAMPLE\n',
    'test/fixture.js': `const t = "${ghToken}"; // security: allow-secret (fake token for a parser test)\n`,
    'assets/blob.bin': Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(awsKey)]),
  }));
  check('secrets: documented EXAMPLE keys, allow-marked lines and binaries PASS',
    outcome(r.out, 'security.secrets') === 'PASS', r.out);
}

// ---- security.delta ----
{
  let r = secRun(productRepo({ [DELTA_PATH]: secDelta(PRODUCT_BASELINE, { section: false }) }));
  check('delta: a missing Security Baseline section FAILs',
    outcome(r.out, 'security.delta') === 'FAIL' && /no "## Security Baseline" section/.test(r.out), r.out);

  r = secRun(productRepo({ [DELTA_PATH]: secDelta({ ...PRODUCT_BASELINE, 'Patch SLA': '[critical N days, high N days, ...]', 'Exclusions': '' }) }));
  check('delta: a template placeholder and an empty answer FAIL',
    /"Patch SLA" — unanswered/.test(r.out) && /"Exclusions" — unanswered/.test(r.out), r.out);

  r = secRun(productRepo({ [DELTA_PATH]: secDelta({ ...PRODUCT_BASELINE, 'Secret handling': 'n/a' }) }));
  check('delta: a bare "n/a" with no reason FAILs', /"Secret handling" — a "not applicable"\/"none" answer must give its reason/.test(r.out), r.out);

  const { 'Security testing': _drop, ...missingRow } = PRODUCT_BASELINE;
  r = secRun(productRepo({ [DELTA_PATH]: secDelta(missingRow) }));
  check('delta: a missing field row FAILs', /"Security testing" — row missing/.test(r.out), r.out);

  r = secRun(productRepo({ [DELTA_PATH]: secDelta({ ...PRODUCT_BASELINE, 'Risk owner': 'not applicable, because it is a small repo' }) }));
  check('delta: a "not applicable" risk owner FAILs', /"Risk owner" — must name a human/.test(r.out), r.out);

  r = secRun(productRepo({ [DELTA_PATH]: secDelta({ ...PRODUCT_BASELINE, 'Risk owner': 'Chief Security Architect' }) }));
  check('delta: an agent role as risk owner FAILs', /"Risk owner" — must name one accountable human/.test(r.out), r.out);

  r = secRun(productRepo({ [DELTA_PATH]: secDelta({ ...PRODUCT_BASELINE, 'Threat model': '`llm/specs/missing.md`' }) }));
  check('delta: a threat-model path that does not exist FAILs', /"Threat model" — declares "llm\/specs\/missing\.md", which does not exist/.test(r.out), r.out);

  r = secRun({ 'README.md': '# no delta\n' });
  check('delta: no delta at all SKIPs, never PASSes', outcome(r.out, 'security.delta') === 'SKIP', r.out);
}

// ---- security.policy ----
{
  const { 'SECURITY.md': _p, ...noPolicy } = productRepo();
  let r = secRun(noPolicy);
  check('policy: external intake with no SECURITY.md FAILs',
    outcome(r.out, 'security.policy') === 'FAIL' && /declares external vulnerability intake, but no security policy exists/.test(r.out), r.out);

  r = secRun({ ...noPolicy, '.github/SECURITY.md': '# Policy\n\nEmail security@example.invalid\n' });
  check('policy: external intake with .github/SECURITY.md PASSes', outcome(r.out, 'security.policy') === 'PASS', r.out);

  r = secRun({ ...noPolicy, [DELTA_PATH]: secDelta({ ...PRODUCT_BASELINE, 'Vulnerability intake': 'internal: issues from the owner only' }) });
  check('policy: internal-only intake SKIPs (SECURITY.md not required)', outcome(r.out, 'security.policy') === 'SKIP', r.out);
}

// ---- security.deps ----
{
  const { 'package-lock.json': _l, ...noLock } = productRepo();
  let r = secRun(noLock);
  check('deps: a manifest with dependencies and no lockfile FAILs',
    outcome(r.out, 'security.deps') === 'FAIL' && /package\.json: declares dependencies but no tracked lockfile/.test(r.out), r.out);

  r = secRun({ ...noLock, 'pnpm-lock.yaml': 'lockfileVersion: 9\n', 'packages/a/package.json': JSON.stringify({ dependencies: { x: '1' } }) });
  check('deps: a workspace lockfile at an ancestor satisfies nested manifests', outcome(r.out, 'security.deps') === 'PASS', r.out);

  r = secRun({ ...productRepo(), 'tools/pyproject.toml': '[tool.ruff]\nline-length = 100\n' });
  check('deps: a pyproject.toml that declares no dependencies is not flagged', outcome(r.out, 'security.deps') === 'PASS', r.out);

  r = secRun({ ...productRepo(), 'svc/pyproject.toml': '[project]\nname = "svc"\ndependencies = ["requests>=2"]\n' });
  check('deps: a pyproject.toml with dependencies and no lockfile FAILs', /svc\/pyproject\.toml: declares dependencies/.test(r.out), r.out);

  const { '.github/dependabot.yml': _d, ...noBot } = productRepo();
  r = secRun(noBot);
  check('deps: a declared update tool with no config FAILs', /declares update tool "dependabot", but no tracked config exists/.test(r.out), r.out);

  r = secRun({ ...noBot, [DELTA_PATH]: secDelta({ ...PRODUCT_BASELINE, 'Update tool': 'renovate (`.github/renovate.json`)' }), '.github/renovate.json': '{}\n' });
  check('deps: an update tool config at a declared path PASSes', outcome(r.out, 'security.deps') === 'PASS', r.out);
}

console.log(failed === 0 ? '\nall regression tests passed' : `\n${failed} regression test(s) failed`);
process.exit(failed === 0 ? 0 : 1);
