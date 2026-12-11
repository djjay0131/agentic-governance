#!/usr/bin/env node
// Tests for the owner-approval evaluator. Plain Node, no dependencies, no
// network. The pure rule is imported directly; the API half runs the real CLI
// against a fake `gh` injected through GATE_GH. No test touches a real repo.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateApproval,
  latestOwnerReview,
  resolveOwner,
  statusRequest,
  touchedOwnedPaths,
} from './owner-approval.mjs';

const GATE = fileURLToPath(new URL('./gate.mjs', import.meta.url));
const OWNER_APPROVAL = fileURLToPath(new URL('./owner-approval.mjs', import.meta.url));
const REUSABLE = fileURLToPath(
  new URL('../../../.github/workflows/owner-approval-reusable.yml', import.meta.url)
);
const SHA = '0123456789abcdef0123456789abcdef01234567';
const OLD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OWNER = 'owner';
const CONTEXT = 'owner-approval';
let failed = 0;

const FAKE_GH = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const scenario = JSON.parse(fs.readFileSync(process.env.FAKE_GH_SCENARIO, 'utf8'));
const logPath = process.env.FAKE_GH_LOG;
function log(entry) { fs.appendFileSync(logPath, JSON.stringify(entry) + '\n'); }
let method = 'GET';
let endpoint = '';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-X') method = args[i + 1];
  if (args[i].startsWith('repos/')) endpoint = args[i];
}
let body = null;
if (args.includes('--input')) {
  try { body = fs.readFileSync(0, 'utf8'); } catch (e) { body = ''; }
}
log({ method: method, endpoint: endpoint, body: body });
function ok(obj) { process.stdout.write(JSON.stringify(obj)); }
function err(status) { process.stderr.write('gh: request failed (HTTP ' + status + ')\n'); process.exit(1); }
const clean = endpoint.split('?')[0];
if (method === 'POST' && /\/statuses\//.test(clean)) { ok({}); }
else if (clean === 'repos/me/proj') { ok(scenario.repo || { owner: { login: 'me' }, default_branch: 'main' }); }
else if (/\/contents\//.test(clean)) {
  const p = clean.replace(/^repos\/me\/proj\/contents\//, '');
  if (scenario.contents && scenario.contents[p]) ok({ encoding: 'base64', content: Buffer.from(scenario.contents[p]).toString('base64') });
  else ok({ encoding: 'base64', content: Buffer.from(scenario.delta || '').toString('base64') });
}
else if (clean === 'repos/me/proj/pulls') { ok(scenario.pulls || []); }
else if (/^repos\/me\/proj\/pulls\/\d+$/.test(clean)) {
  const n = Number(clean.split('/').pop());
  const pr = (scenario.pulls || []).find(function (p) { return p.number === n; });
  if (pr) ok(pr); else err(404);
}
else if (/\/reviews$/.test(clean)) {
  const n = Number(clean.split('/')[4]);
  ok((scenario.reviews || {})[n] || []);
}
else if (/\/files$/.test(clean)) {
  const n = Number(clean.split('/')[4]);
  ok((scenario.files || {})[n] || []);
}
else { process.stderr.write('unexpected endpoint ' + endpoint + '\n'); process.exit(2); }
`;

function scratch(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fixture(files) {
  const dir = scratch('owner-approval-fixture-');
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: dir, stdio: 'pipe' });
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  git('add', '-A');
  git('commit', '-qm', 'fixture');
  return dir;
}

function runCli(file, args, scenario = {}, cwd = process.cwd()) {
  const state = scratch('owner-approval-gh-');
  const gh = path.join(state, 'gh');
  fs.writeFileSync(gh, FAKE_GH, { mode: 0o755 });
  const scenarioPath = path.join(state, 'scenario.json');
  const logPath = path.join(state, 'calls.log');
  fs.writeFileSync(scenarioPath, JSON.stringify(scenario));
  let code = 0;
  let out = '';
  try {
    out = execFileSync('node', [file, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GATE_GH: gh,
        FAKE_GH_SCENARIO: scenarioPath,
        FAKE_GH_LOG: logPath,
      },
    });
  } catch (e) {
    code = e.status ?? 1;
    out = `${e.stdout ?? ''}${e.stderr ?? ''}`;
  }
  const log = fs.existsSync(logPath)
    ? fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
  fs.rmSync(state, { recursive: true, force: true });
  return { code, out, log };
}

function posts(log) {
  return log.filter((c) => c.method === 'POST');
}

function check(name, cond, detail) {
  if (cond) {
    console.log(`PASS  ${name}`);
    return;
  }
  failed++;
  console.log(`FAIL  ${name}`);
  if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`);
}

const review = (state, login, commit, at) => ({
  user: { login },
  state,
  commit_id: commit,
  submitted_at: at,
});

// ---------------------------------------------------------------------------
// Pure approval rule
// ---------------------------------------------------------------------------
{
  const ownerAuthored = evaluateApproval({ author: OWNER, owner: OWNER, headSha: SHA });
  check(
    'owner-authored pull request is success',
    ownerAuthored.state === 'success' && ownerAuthored.description === 'authored by owner',
    JSON.stringify(ownerAuthored)
  );

  const noReviews = evaluateApproval({ author: 'alice', owner: OWNER, headSha: SHA, reviews: [] });
  check(
    'no reviews is failure waiting for owner approval',
    noReviews.state === 'failure' && noReviews.description === `waiting for owner approval of ${SHA.slice(0, 7)}`,
    JSON.stringify(noReviews)
  );

  const approved = evaluateApproval({
    author: 'alice',
    owner: OWNER,
    headSha: SHA,
    reviews: [review('APPROVED', OWNER, SHA, '2026-12-01T00:00:00Z')],
  });
  check(
    'owner APPROVED review on the head SHA is success',
    approved.state === 'success' && approved.description === `approved by owner at ${SHA.slice(0, 7)}`,
    JSON.stringify(approved)
  );

  const older = evaluateApproval({
    author: 'alice',
    owner: OWNER,
    headSha: SHA,
    reviews: [review('APPROVED', OWNER, OLD, '2026-12-01T00:00:00Z')],
  });
  check('approval on an older commit is failure', older.state === 'failure', JSON.stringify(older));

  const changed = evaluateApproval({
    author: 'alice',
    owner: OWNER,
    headSha: SHA,
    reviews: [
      review('APPROVED', OWNER, SHA, '2026-12-01T00:00:00Z'),
      review('CHANGES_REQUESTED', OWNER, SHA, '2026-12-01T01:00:00Z'),
    ],
  });
  check('a later CHANGES_REQUESTED cancels an approval', changed.state === 'failure', JSON.stringify(changed));

  const commented = evaluateApproval({
    author: 'alice',
    owner: OWNER,
    headSha: SHA,
    reviews: [
      review('APPROVED', OWNER, SHA, '2026-12-01T00:00:00Z'),
      review('COMMENTED', OWNER, SHA, '2026-12-01T01:00:00Z'),
    ],
  });
  check('COMMENTED after APPROVED does not cancel it', commented.state === 'success', JSON.stringify(commented));

  const dismissed = evaluateApproval({
    author: 'alice',
    owner: OWNER,
    headSha: SHA,
    reviews: [review('DISMISSED', OWNER, SHA, '2026-12-01T00:00:00Z')],
  });
  check('a DISMISSED approval does not count', dismissed.state === 'failure', JSON.stringify(dismissed));

  const nonOwner = evaluateApproval({
    author: 'alice',
    owner: OWNER,
    headSha: SHA,
    reviews: [review('APPROVED', 'mallory', SHA, '2026-12-01T00:00:00Z')],
  });
  check('a non-owner approval does not count', nonOwner.state === 'failure', JSON.stringify(nonOwner));

  const latest = latestOwnerReview(
    [
      review('APPROVED', OWNER, SHA, '2026-12-01T02:00:00Z'),
      review('APPROVED', OWNER, OLD, '2026-12-01T01:00:00Z'),
    ],
    OWNER
  );
  check('latestOwnerReview orders by submitted_at', latest && latest.commit_id === SHA, JSON.stringify(latest));
}

// ---------------------------------------------------------------------------
// Tamper signal
// ---------------------------------------------------------------------------
{
  const owned = ['llm/governance', '.github/', 'AGENTS.md', 'CLAUDE.md'];
  const touched = touchedOwnedPaths(['.github/workflows/owner-approval.yml', 'src/app.js'], owned);
  check('a .github/ change is in the owned set', touched.length === 1 && touched[0] === '.github/workflows/owner-approval.yml', JSON.stringify(touched));

  const tampered = evaluateApproval({
    author: 'alice',
    owner: OWNER,
    headSha: SHA,
    reviews: [],
    changedPaths: ['.github/workflows/owner-approval.yml'],
    ownedPaths: owned,
  });
  check(
    'tamper description names .github/ or control plane',
    tampered.state === 'failure' && /\.github\/ or control-plane paths/.test(tampered.description),
    JSON.stringify(tampered)
  );
  check('tamper still waits for approval of the current head', /waiting for owner approval/.test(tampered.description), tampered.description);

  const tamperedApproved = evaluateApproval({
    author: 'alice',
    owner: OWNER,
    headSha: SHA,
    reviews: [review('APPROVED', OWNER, SHA, '2026-12-01T00:00:00Z')],
    changedPaths: ['llm/governance/governance-delta.md'],
    ownedPaths: owned,
  });
  check(
    'owner approval of the current head clears a tampered change',
    tamperedApproved.state === 'success' && /control-plane/.test(tamperedApproved.description),
    JSON.stringify(tamperedApproved)
  );
}

// ---------------------------------------------------------------------------
// Status request payload
// ---------------------------------------------------------------------------
{
  const request = statusRequest({
    repo: 'me/proj',
    context: CONTEXT,
    headSha: SHA,
    evaluation: { state: 'failure', description: `waiting for owner approval of ${SHA.slice(0, 7)}` },
  });
  check(
    'status request has the exact context, state, sha and description',
    request.method === 'POST' &&
      request.endpoint === `repos/me/proj/statuses/${SHA}` &&
      JSON.stringify(request.body) ===
        JSON.stringify({
          state: 'failure',
          context: CONTEXT,
          description: `waiting for owner approval of ${SHA.slice(0, 7)}`,
        }),
    JSON.stringify(request)
  );
}

// ---------------------------------------------------------------------------
// CLI: one pull request posts one status with the exact payload
// ---------------------------------------------------------------------------
{
  const scenario = {
    repo: { owner: { login: 'me' }, default_branch: 'main' },
    delta: '## Repository Layout\n\n- Governance directory: `llm/governance/`\n',
    pulls: [{ number: 7, user: { login: 'alice' }, head: { sha: SHA } }],
    reviews: { 7: [] },
    files: { 7: [] },
  };
  const { code, out, log } = runCli(OWNER_APPROVAL, ['evaluate', '--repo', 'me/proj'], scenario);
  const posted = posts(log);
  check('evaluator exits 0 when it ran correctly', code === 0, out);
  check('evaluator posts exactly one status for one open pull request', posted.length === 1, JSON.stringify(log));
  const body = posted[0] && JSON.parse(posted[0].body);
  check(
    'posted body is exactly state, context and description',
    body &&
      JSON.stringify(body) ===
        JSON.stringify({
          state: 'failure',
          context: CONTEXT,
          description: `waiting for owner approval of ${SHA.slice(0, 7)}`,
        }),
    JSON.stringify(body)
  );
  check(
    'posted status targets the pull request head SHA',
    posted[0] && posted[0].endpoint === `repos/me/proj/statuses/${SHA}`,
    posted[0] && posted[0].endpoint
  );
}

// ---------------------------------------------------------------------------
// CLI: re-evaluate-all-open posts one status per open pull request
// ---------------------------------------------------------------------------
{
  const scenario = {
    repo: { owner: { login: 'owner' }, default_branch: 'main' },
    delta: '## Repository Layout\n\n- Governance directory: `llm/governance/`\n',
    pulls: [
      { number: 8, user: { login: 'owner' }, head: { sha: SHA } },
      { number: 9, user: { login: 'alice' }, head: { sha: OLD } },
    ],
    reviews: { 8: [], 9: [] },
    files: { 8: [], 9: [] },
  };
  const { code, out, log } = runCli(OWNER_APPROVAL, ['evaluate', '--repo', 'me/proj'], scenario);
  const posted = posts(log);
  check('re-evaluate-all exits 0', code === 0, out);
  check('re-evaluate-all posts one status per open pull request', posted.length === 2, JSON.stringify(log));
  const shas = posted.map((p) => p.endpoint.split('/').pop()).sort();
  check('re-evaluate-all uses each pull request head SHA', JSON.stringify(shas) === JSON.stringify([OLD, SHA].sort()), JSON.stringify(shas));
  const states = posted.map((p) => JSON.parse(p.body).state).sort();
  check('re-evaluate-all evaluates each pull request independently', JSON.stringify(states) === JSON.stringify(['failure', 'success']), JSON.stringify(states));
}

// ---------------------------------------------------------------------------
// CLI: a team is refused as the owner override
// ---------------------------------------------------------------------------
{
  const scenario = { repo: { owner: { login: 'org' }, default_branch: 'main' }, pulls: [] };
  const { code, out, log } = runCli(OWNER_APPROVAL, ['evaluate', '--repo', 'me/proj', '--owner', 'acme/team'], scenario);
  check('a team owner override exits non-zero', code !== 0, out);
  check('a team owner override says user, not team', /user, not a team/.test(out), out);
  check('a team owner override posts nothing', posts(log).length === 0, JSON.stringify(log));
}

// ---------------------------------------------------------------------------
// Generated callers, idempotency, and workflow safety
// ---------------------------------------------------------------------------
const runScripts = (yaml) => {
  const lines = yaml.split('\n');
  const scripts = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s+)run:\s*(.*)$/);
    if (!m) continue;
    const indent = m[1].length;
    const inline = m[2];
    if (inline && inline !== '|' && inline !== '>') {
      scripts.push(inline);
      continue;
    }
    const body = [];
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (line.trim() === '') {
        body.push('');
        continue;
      }
      if (line.match(/^(\s*)/)[1].length <= indent) break;
      body.push(line);
    }
    scripts.push(body.join('\n'));
  }
  return scripts;
};

{
  const dir = fixture({
    'llm/governance/governance-delta.md': '## Repository Layout\n\n- Governance directory: `llm/governance/`\n',
    'docs/README.md': '# artifacts\n',
  });
  const first = runCli(GATE, ['files', '--repo', 'me/proj', '--canon-ref', SHA], {}, dir);
  const approvalPath = path.join(dir, '.github/workflows/owner-approval.yml');
  const signalPath = path.join(dir, '.github/workflows/owner-approval-signal.yml');
  check('gate files writes the owner-approval caller', first.code === 0 && fs.existsSync(approvalPath), first.out);
  check('gate files writes the owner-approval signal caller', fs.existsSync(signalPath), first.out);
  const caller1 = fs.readFileSync(approvalPath, 'utf8');
  const signal1 = fs.readFileSync(signalPath, 'utf8');
  const second = runCli(GATE, ['files', '--repo', 'me/proj', '--canon-ref', SHA], {}, dir);
  check(
    'a second gate files run changes neither owner-approval caller',
    fs.readFileSync(approvalPath, 'utf8') === caller1 &&
      fs.readFileSync(signalPath, 'utf8') === signal1 &&
      /unchanged/.test(second.out),
    second.out
  );

  check('the ownership caller uses pull_request_target', /\n  pull_request_target:/.test(caller1), caller1);
  check('the ownership caller uses workflow_run', /\n  workflow_run:/.test(caller1), caller1);
  check('the ownership caller uses schedule', /\n  schedule:/.test(caller1), caller1);
  check('the ownership caller never uses pull_request', !/^\s{2}pull_request:\s*$/m.test(caller1), caller1);
  check('the ownership caller pins the reusable workflow by SHA', new RegExp(`owner-approval-reusable\\.yml@${SHA}`).test(caller1), caller1);
  check('the signal caller uses pull_request_review', /\n  pull_request_review:/.test(signal1), signal1);
  check('the signal caller grants no permissions', /permissions: \{\}/.test(signal1), signal1);

  const reusable = fs.readFileSync(REUSABLE, 'utf8');
  for (const [name, yaml] of [
    ['owner-approval caller', caller1],
    ['owner-approval signal caller', signal1],
    ['owner-approval reusable workflow', reusable],
  ]) {
    check(`${name} never checks out pull request code`, !/actions\/checkout/.test(yaml), yaml);
    check(
      `${name} never references a pull request head ref`,
      !/head_ref|refs\/pull|github\.event\.pull_request\.head/.test(yaml),
      yaml
    );
    const interpolated = runScripts(yaml).filter(
      (s) => /\$\{\{\s*inputs\./.test(s) || /\$\{\{\s*github\.event\./.test(s)
    );
    check(`${name} never interpolates inputs or event values into a run script`, interpolated.length === 0, interpolated.join('\n---\n'));
  }
  const fetches = runScripts(reusable).filter((s) => /\bgit\b[^\n]*\bfetch\b/.test(s));
  check(
    'the owner-approval canon fetch uses CANON_REF through the environment',
    /CANON_REF:\s*\$\{\{\s*inputs\.canon-ref\s*\}\}/.test(reusable) &&
      fetches.length > 0 &&
      fetches.every((s) => /\$\{?CANON_REF\}?/.test(s)),
    fetches.join('\n---\n')
  );

  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// resolveOwner defaults
// ---------------------------------------------------------------------------
{
  check('owner defaults to the repository owner', resolveOwner('me', '') === 'me', resolveOwner('me', ''));
  check('owner accepts @name', resolveOwner('me', '@jason') === 'jason', resolveOwner('me', '@jason'));
}

console.log(failed === 0 ? '\nall owner-approval tests passed' : `\n${failed} owner-approval test(s) failed`);
process.exit(failed === 0 ? 0 : 1);
