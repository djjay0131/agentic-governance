#!/usr/bin/env node
// Tests for gate.mjs. Plain Node, no dependencies, no network.
//
// Every test runs the real CLI against a scratch git repo and a fake `gh`
// (injected through GATE_GH). The fake records every call, so a test can prove
// that a read-only command made no write call and that `protect` sent the exact
// payload. No test applies branch protection to any real repository.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GATE = fileURLToPath(new URL('./gate.mjs', import.meta.url));
const SPEC = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./gate-spec.json', import.meta.url)), 'utf8'));
const REUSABLE = fileURLToPath(new URL('../../../.github/workflows/governance-gate-reusable.yml', import.meta.url));
const CONTEXT = `${SPEC.callerJob} / ${SPEC.calledJob}`;
const APPROVAL_CONTEXT = SPEC.ownerApproval.statusContext;
const CONTEXTS = SPEC.requiredStatusCheckContexts;
const CALLER_FILES = {
  [SPEC.ownerApproval.callerWorkflowPath]: 'name: owner-approval\n',
  [SPEC.ownerApproval.signalWorkflowPath]: 'name: owner-approval-signal\n',
};
const SHA = '0123456789abcdef0123456789abcdef01234567';
let failed = 0;

const FAKE_GH = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const scenario = JSON.parse(fs.readFileSync(process.env.FAKE_GH_SCENARIO, 'utf8'));
const logPath = process.env.FAKE_GH_LOG;
const state = process.env.FAKE_GH_STATE;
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
log({ method: method, endpoint: endpoint, args: args, body: body });
function err(status) { process.stderr.write('gh: request failed (HTTP ' + status + ')\n'); process.exit(1); }
function ok(obj) { process.stdout.write(JSON.stringify(obj)); }
if (endpoint.endsWith('/check-runs')) {
  if (scenario.checkStatus) err(scenario.checkStatus);
  ok({ check_runs: (scenario.checkRuns || []).map(function (n) { return { name: n }; }) });
} else if (endpoint.indexOf('/contents/') !== -1) {
  const p = endpoint.replace(/^repos\/[^/]+\/[^/]+\/contents\//, '').split('?')[0];
  if (scenario.contents && scenario.contents[p]) {
    ok({ content: Buffer.from(scenario.contents[p]).toString('base64'), encoding: 'base64' });
  } else {
    err(404);
  }
} else if (method === 'PUT' && endpoint.endsWith('/protection')) {
  fs.writeFileSync(state + '/put.json', body || '');
  if (scenario.putStatus) err(scenario.putStatus);
  ok({});
} else if (method === 'PATCH' && endpoint === scenario.repoEndpoint) {
  fs.writeFileSync(state + '/patch.json', body || '');
  if (scenario.patchStatus) err(scenario.patchStatus);
  ok({});
} else if (endpoint.endsWith('/protection')) {
  if (scenario.protectionStatus) err(scenario.protectionStatus);
  ok(scenario.protection || {});
} else if (endpoint === scenario.repoEndpoint) {
  if (scenario.repoStatus) err(scenario.repoStatus);
  ok(scenario.repo || {});
} else {
  process.stderr.write('unexpected endpoint ' + endpoint + '\n');
  process.exit(2);
}
`;

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-fixture-'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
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

function runGate(cwd, args, scenario = {}) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-gh-'));
  const gh = path.join(state, 'gh');
  fs.writeFileSync(gh, FAKE_GH, { mode: 0o755 });
  const scenarioPath = path.join(state, 'scenario.json');
  const logPath = path.join(state, 'calls.log');
  fs.writeFileSync(scenarioPath, JSON.stringify({ repoEndpoint: 'repos/me/proj', ...scenario }));
  const env = {
    ...process.env,
    GATE_GH: gh,
    FAKE_GH_SCENARIO: scenarioPath,
    FAKE_GH_LOG: logPath,
    FAKE_GH_STATE: state,
  };
  let code = 0;
  let out = '';
  try {
    out = execFileSync('node', [GATE, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
  } catch (e) {
    code = e.status ?? 1;
    out = `${e.stdout ?? ''}${e.stderr ?? ''}`;
  }
  const log = fs.existsSync(logPath)
    ? fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const readJson = (name) => {
    const p = path.join(state, name);
    return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
  };
  const putBody = readJson('put.json');
  const patchBody = readJson('patch.json');
  fs.rmSync(state, { recursive: true, force: true });
  return { code, out, log, putBody, patchBody };
}

function writes(log) {
  return log.filter((c) => ['PUT', 'PATCH', 'DELETE', 'POST'].includes(c.method));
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

const delta = (lines) => `# Governance Delta: fixture

Governance: agentic-governance v0.10

## Repository Layout

${lines}
`;

const baseProtection = () => ({
  required_pull_request_reviews: {
    required_approving_review_count: 0,
    require_code_owner_reviews: false,
    dismiss_stale_reviews: true,
  },
  required_status_checks: { strict: false, contexts: [...CONTEXTS] },
  required_conversation_resolution: { enabled: true },
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false },
  enforce_admins: { enabled: false },
});

// ---------------------------------------------------------------------------
// (A) The required context is the caller job plus the called job, never the
// bare job name. A reusable workflow job reports as "caller / called".
// ---------------------------------------------------------------------------
{
  const reusable = fs.readFileSync(REUSABLE, 'utf8');
  check(
    'spec context equals callerJob + " / " + calledJob',
    SPEC.requiredStatusCheckContext === `${SPEC.callerJob} / ${SPEC.calledJob}`,
    SPEC.requiredStatusCheckContext
  );
  check(
    'spec declares callerJob and calledJob',
    SPEC.callerJob === 'governance-gate' && SPEC.calledJob === 'governance-gate',
    JSON.stringify({ callerJob: SPEC.callerJob, calledJob: SPEC.calledJob })
  );
  check(
    'spec records why the context is the job pair',
    typeof SPEC.requiredStatusCheckContextReason === 'string' && SPEC.requiredStatusCheckContextReason.length > 0,
    SPEC.requiredStatusCheckContextReason
  );
  check(
    'spec requires both the gate check and owner-approval',
    JSON.stringify(CONTEXTS) === JSON.stringify([CONTEXT, APPROVAL_CONTEXT]),
    JSON.stringify(CONTEXTS)
  );
  check(
    'spec turns the built-in approval rule off with a recorded reason',
    SPEC.requiredPullRequestReviews.requiredApprovingReviewCount === 0 &&
      SPEC.requiredPullRequestReviews.requireCodeOwnerReviews === false &&
      typeof SPEC.requiredPullRequestReviewsReason === 'string' &&
      SPEC.requiredPullRequestReviewsReason.length > 0,
    JSON.stringify(SPEC.requiredPullRequestReviews)
  );
  check(
    'reusable workflow job is named calledJob',
    new RegExp(`\\njobs:\\s*\\n  ${SPEC.calledJob}:\\n    name: ${SPEC.calledJob}\\n`).test(reusable),
    reusable
  );
}

// ---------------------------------------------------------------------------
// (a) plan is read-only: it changes nothing on disk and makes no gh call.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/README.md': '# artifacts\n',
  });
  const { code, out, log } = runGate(dir, ['plan', '--repo', 'me/proj', '--canon-ref', SHA]);
  check('plan exits 0', code === 0, out);
  check(
    'plan writes no workflow and no CODEOWNERS',
    !fs.existsSync(path.join(dir, '.github/workflows/governance-gate.yml')) &&
      !fs.existsSync(path.join(dir, '.github/CODEOWNERS')),
    out
  );
  check(
    'plan writes neither owner-approval caller',
    !fs.existsSync(path.join(dir, SPEC.ownerApproval.callerWorkflowPath)) &&
      !fs.existsSync(path.join(dir, SPEC.ownerApproval.signalWorkflowPath)),
    out
  );
  check('plan makes no gh call at all', log.length === 0, JSON.stringify(log));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (b) files writes both files, is idempotent, and preserves outside-marker text.
// ---------------------------------------------------------------------------
{
  const outside = '# a human line that must survive\n/custom @me\n';
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    '.github/CODEOWNERS': outside,
    'docs/README.md': '# artifacts\n',
  });
  const first = runGate(dir, ['files', '--repo', 'me/proj', '--canon-ref', SHA]);
  const workflowPath = path.join(dir, '.github/workflows/governance-gate.yml');
  const codeownersPath = path.join(dir, '.github/CODEOWNERS');
  const workflow1 = fs.readFileSync(workflowPath, 'utf8');
  const codeowners1 = fs.readFileSync(codeownersPath, 'utf8');
  const approvalPath = path.join(dir, SPEC.ownerApproval.callerWorkflowPath);
  const signalPath = path.join(dir, SPEC.ownerApproval.signalWorkflowPath);
  check('files exits 0', first.code === 0, first.out);
  check('files creates the caller workflow', /uses: djjay0131\/agentic-governance/.test(workflow1), workflow1);
  check(
    'generated caller job id and name are callerJob',
    new RegExp(`\\njobs:\\n  ${SPEC.callerJob}:\\n    name: ${SPEC.callerJob}\\n`).test(workflow1),
    workflow1
  );
  check('files passes the default delta path to the workflow', /delta-path: llm\/governance\/governance-delta\.md/.test(workflow1), workflow1);
  check('files writes a managed CODEOWNERS block', /# BEGIN agentic-governance: gate/.test(codeowners1), codeowners1);
  check('files preserves every line outside the markers', codeowners1.startsWith(outside), codeowners1);
  check('files writes the owner-approval caller', fs.existsSync(approvalPath) && /pull_request_target:/.test(fs.readFileSync(approvalPath, 'utf8')), first.out);
  check('files writes the owner-approval signal caller', fs.existsSync(signalPath) && /pull_request_review:/.test(fs.readFileSync(signalPath, 'utf8')), first.out);
  const approval1 = fs.readFileSync(approvalPath, 'utf8');
  const signal1 = fs.readFileSync(signalPath, 'utf8');
  check('files writes no gh call', first.log.length === 0, JSON.stringify(first.log));

  const second = runGate(dir, ['files', '--repo', 'me/proj', '--canon-ref', SHA]);
  const workflow2 = fs.readFileSync(workflowPath, 'utf8');
  const codeowners2 = fs.readFileSync(codeownersPath, 'utf8');
  check('a second files run is a no-op', workflow2 === workflow1 && codeowners2 === codeowners1, second.out);
  check(
    'a second files run is a no-op for both owner-approval callers',
    fs.readFileSync(approvalPath, 'utf8') === approval1 &&
      fs.readFileSync(signalPath, 'utf8') === signal1 &&
      /unchanged/.test(second.out),
    second.out
  );
  check('the second run reports unchanged', /unchanged/.test(second.out), second.out);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (c) owned paths follow a delta that declares non-default paths.
// ---------------------------------------------------------------------------
{
  const deltaRel = 'governance/governance-delta.md';
  const dir = fixture({
    [deltaRel]: delta(
      '- Governance directory: `policy/`\n' +
        '- ADR directory: `policy/adr/`\n' +
        '- Spec directory: `blueprints/`\n' +
        '- Artifacts directory (the data plane): `site/`'
    ),
    'docs/README.md': '# decoy artifacts\n',
  });
  const { code, out } = runGate(dir, [
    'files', '--repo', 'me/proj', '--canon-ref', SHA, '--delta', deltaRel,
  ]);
  const codeowners = fs.readFileSync(path.join(dir, '.github/CODEOWNERS'), 'utf8');
  check('files with a non-default delta exits 0', code === 0, out);
  check('owned paths bind the declared governance directory', /^\/policy\/ @me$/m.test(codeowners), codeowners);
  check('owned paths bind the declared ADR directory', /^\/policy\/adr\/ @me$/m.test(codeowners), codeowners);
  check('owned paths bind the declared spec directory', /^\/blueprints\/ @me$/m.test(codeowners), codeowners);
  check('owned paths include the delta file itself', new RegExp(`^/${deltaRel} @me$`, 'm').test(codeowners), codeowners);
  check('owned paths exclude the artifacts directory', !/^\/site\//m.test(codeowners), codeowners);
  check('owned paths do not fall back to defaults', !/^\/llm\/governance\//m.test(codeowners), codeowners);
  const workflow = fs.readFileSync(path.join(dir, '.github/workflows/governance-gate.yml'), 'utf8');
  check(
    'files passes a non-default delta path to the caller workflow',
    new RegExp(`delta-path: ${deltaRel}`).test(workflow),
    workflow
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (C) The reusable workflow takes the delta path as an input, not a hardcode.
// ---------------------------------------------------------------------------
{
  const reusable = fs.readFileSync(REUSABLE, 'utf8');
  check(
    'reusable workflow declares delta-path with the default path',
    /delta-path:[\s\S]*?default: llm\/governance\/governance-delta\.md/.test(reusable),
    reusable
  );
  check(
    'reusable workflow uses delta-path in the pin check',
    /DELTA: \$\{\{ inputs\.delta-path \}\}/.test(reusable),
    reusable
  );
  check(
    'reusable workflow passes --delta to the checker',
    /governance-checks\.mjs[^\n]*--delta/.test(reusable),
    reusable
  );
}

// ---------------------------------------------------------------------------
// (D) --owner overrides the CODEOWNERS owner; the default is the repo owner.
// ---------------------------------------------------------------------------
{
  const mk = () =>
    fixture({
      'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
      'docs/README.md': '# artifacts\n',
    });
  const teamDir = mk();
  const team = runGate(teamDir, ['files', '--repo', 'me/proj', '--canon-ref', SHA, '--owner', 'acme/reviewers']);
  const teamOwners = fs.readFileSync(path.join(teamDir, '.github/CODEOWNERS'), 'utf8');
  check('--owner org/team sets the CODEOWNERS owner', team.code === 0 && /^\/llm\/governance\/ @acme\/reviewers$/m.test(teamOwners), teamOwners);

  const atDir = mk();
  const at = runGate(atDir, ['files', '--repo', 'me/proj', '--canon-ref', SHA, '--owner', '@someone']);
  const atOwners = fs.readFileSync(path.join(atDir, '.github/CODEOWNERS'), 'utf8');
  check('--owner @name keeps the single leading @', at.code === 0 && /^\/llm\/governance\/ @someone$/m.test(atOwners), atOwners);
  fs.rmSync(teamDir, { recursive: true, force: true });
  fs.rmSync(atDir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (d) protect refuses when the required check has never reported, writes nothing.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/README.md': '# artifacts\n',
  });
  const { code, out, log } = runGate(dir, ['protect', '--repo', 'me/proj'], {
    checkRuns: [],
    protection: baseProtection(),
    repo: { delete_branch_on_merge: true },
  });
  check('protect refuses with a non-zero exit when the check has not reported', code !== 0, out);
  check('protect names the ordering trap', /Workflow first, required check second/.test(out), out);
  check('protect makes no write call when it refuses', writes(log).length === 0, JSON.stringify(log));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (d2) protect refuses when only the bare job name has reported. The real
// check run is "caller / called"; an exact match is required.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/README.md': '# artifacts\n',
  });
  const { code, out, log } = runGate(dir, ['protect', '--repo', 'me/proj'], {
    checkRuns: ['governance-gate'],
  });
  check('protect refuses when only the bare name has reported', code !== 0, out);
  check(
    'the refusal lists the check runs that did report',
    /Check runs that did report: governance-gate\./.test(out),
    out
  );
  check('the refusal says the name must match exactly', /must match exactly/.test(out), out);
  check('the bare-name refusal makes no write call', writes(log).length === 0, JSON.stringify(log));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (d3) protect refuses when the owner-approval caller files are missing on the
// default branch. That status is posted on pull-request heads, so its ordering
// gate is the default-branch presence of both callers, not a check run.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/README.md': '# artifacts\n',
  });
  const { code, out, log } = runGate(dir, ['protect', '--repo', 'me/proj'], {
    checkRuns: [CONTEXT],
    protection: baseProtection(),
    repo: { delete_branch_on_merge: true },
  });
  check('protect refuses when the owner-approval callers are missing', code !== 0, out);
  check(
    'the refusal names the missing owner-approval caller files',
    /owner-approval caller workflows are not both present/.test(out) &&
      out.includes(SPEC.ownerApproval.callerWorkflowPath) &&
      out.includes(SPEC.ownerApproval.signalWorkflowPath),
    out
  );
  check('the missing-caller refusal makes no write call', writes(log).length === 0, JSON.stringify(log));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (e) protect sends the expected payload, then verify passes.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/README.md': '# artifacts\n',
  });
  const { code, out, putBody, patchBody, log } = runGate(dir, ['protect', '--repo', 'me/proj'], {
    checkRuns: [CONTEXT],
    protection: baseProtection(),
    repo: { delete_branch_on_merge: true },
    contents: CALLER_FILES,
  });
  check('protect exits 0 when the check has reported', code === 0, out);
  check('protect runs verify and it passes', /PASS governance gate/.test(out), out);
  check(
    'protect PUTs the expected classic protection payload',
    putBody &&
      JSON.stringify(putBody.required_status_checks.contexts) === JSON.stringify(CONTEXTS) &&
      putBody.required_pull_request_reviews.required_approving_review_count === 0 &&
      putBody.required_pull_request_reviews.require_code_owner_reviews === false &&
      putBody.required_pull_request_reviews.dismiss_stale_reviews === true &&
      putBody.required_conversation_resolution === true &&
      putBody.allow_force_pushes === false &&
      putBody.allow_deletions === false &&
      putBody.enforce_admins === false &&
      putBody.restrictions === null,
    JSON.stringify(putBody)
  );
  check(
    'protect sets delete_branch_on_merge',
    patchBody && patchBody.delete_branch_on_merge === true,
    JSON.stringify(patchBody)
  );
  check('protect made exactly one PUT and one PATCH', writes(log).length === 2, JSON.stringify(log));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (f) protect --dry-run prints the payload and makes no write call.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/README.md': '# artifacts\n',
  });
  const { code, out, log } = runGate(dir, ['protect', '--repo', 'me/proj', '--dry-run'], {});
  check('protect --dry-run exits 0', code === 0, out);
  check('dry run prints the exact API payload', /required_approving_review_count/.test(out) && out.includes(SPEC.requiredStatusCheckContext), out);
  check('dry run makes no write call', writes(log).length === 0, JSON.stringify(log));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (g) verify fails on 404 (not protected).
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/README.md': '# artifacts\n',
  });
  const { code, out } = runGate(dir, ['verify', '--repo', 'me/proj'], {
    protectionStatus: 404,
    repo: { delete_branch_on_merge: true },
  });
  check('verify fails on 404', code !== 0, out);
  check('verify says not protected', /FAIL/.test(out) && /not protected/.test(out), out);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (h) verify fails on 403 with "platform cannot enforce".
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/README.md': '# artifacts\n',
  });
  const { code, out } = runGate(dir, ['verify', '--repo', 'me/proj'], {
    protectionStatus: 403,
    repo: { delete_branch_on_merge: true },
  });
  check('verify fails on 403', code !== 0, out);
  check('verify says platform cannot enforce', /platform cannot enforce/.test(out), out);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (i) verify fails when any single piece differs.
// ---------------------------------------------------------------------------
{
  const cases = [
    {
      name: 'approvals 1 when the built-in rule must stay off',
      mut: (p) => { p.required_pull_request_reviews.required_approving_review_count = 1; },
      expect: /FAIL {2}required approving reviews/,
    },
    {
      name: 'missing gate context',
      mut: (p) => { p.required_status_checks.contexts = [APPROVAL_CONTEXT]; },
      expect: new RegExp(`FAIL {2}required status check "${CONTEXT}"`),
    },
    {
      name: 'missing owner-approval context',
      mut: (p) => { p.required_status_checks.contexts = [CONTEXT]; },
      expect: /FAIL {2}required status check "owner-approval"/,
    },
    {
      name: 'force pushes allowed',
      mut: (p) => { p.allow_force_pushes = { enabled: true }; },
      expect: /FAIL {2}force pushes blocked/,
    },
  ];
  for (const c of cases) {
    const dir = fixture({
      'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
      'docs/README.md': '# artifacts\n',
    });
    const protection = baseProtection();
    c.mut(protection);
    const { code, out } = runGate(dir, ['verify', '--repo', 'me/proj'], {
      protection,
      repo: { delete_branch_on_merge: true },
    });
    check(`verify fails when ${c.name}`, code !== 0 && c.expect.test(out), out);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// (i2) verify passes a repo that is stricter than the spec: admin enforcement
// is off in the spec, but a repo may turn it on. Only a spec that demands it
// may fail a repo without it.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/README.md': '# artifacts\n',
  });
  const protection = baseProtection();
  protection.enforce_admins = { enabled: true };
  const { code, out } = runGate(dir, ['verify', '--repo', 'me/proj'], {
    protection,
    repo: { delete_branch_on_merge: true },
  });
  check('verify exits 0 when enforce_admins is enabled', code === 0, out);
  check('verify reports admin enforcement as within spec', /PASS {2}admin enforcement/.test(out), out);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (j) GitLab and Azure DevOps do not fall back to a weaker driver.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/README.md': '# artifacts\n',
  });
  for (const platform of ['gitlab', 'azure-devops']) {
    const { code, out } = runGate(dir, ['verify', '--repo', 'me/proj', '--platform', platform]);
    check(`${platform} exits non-zero with driver not implemented`, code !== 0 && /driver not implemented/.test(out), out);
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (k) the caller workflow pins a 40-character SHA, never a branch or tag.
// ---------------------------------------------------------------------------
{
  const dir = fixture({
    'llm/governance/governance-delta.md': delta('- Governance directory: `llm/governance/`'),
    'docs/README.md': '# artifacts\n',
  });
  runGate(dir, ['files', '--repo', 'me/proj', '--canon-ref', SHA]);
  const workflow = fs.readFileSync(path.join(dir, '.github/workflows/governance-gate.yml'), 'utf8');
  const refs = [...workflow.matchAll(/@([^\s]+)/g)].map((m) => m[1]);
  check(
    'the caller workflow pins a full 40-character SHA',
    refs.length > 0 && refs.every((r) => /^[0-9a-f]{40}$/.test(r)),
    workflow
  );
  check('the caller workflow never pins a branch or tag', !/@(main|master|v?[0-9]+\.[0-9]+)/.test(workflow), workflow);

  const refused = runGate(dir, ['files', '--repo', 'me/proj', '--canon-ref', 'main']);
  check(
    'files refuses a non-SHA canon-ref',
    refused.code !== 0 && /40-character/.test(refused.out),
    refused.out
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// (L) The reusable workflow never checks anything out outside the workspace,
// never interpolates an input into a run script, and fetches canon by the
// canon-ref input. These are the defects a live run found: actions/checkout
// refused `path: ${{ runner.temp }}/agentic-governance` because it is outside
// the caller workspace, and nothing in this suite executed the workflow text.
// ---------------------------------------------------------------------------
{
  const reusable = fs.readFileSync(REUSABLE, 'utf8');

  const stepBlocks = (yaml) => {
    const marker = '\n    steps:\n';
    const at = yaml.indexOf(marker);
    if (at === -1) return [];
    const body = yaml.slice(at + marker.length);
    const starts = [...body.matchAll(/^      - /gm)].map((m) => m.index);
    return starts.map((s, i) => body.slice(s, i + 1 < starts.length ? starts[i + 1] : body.length));
  };

  const runScripts = (block) => {
    const lines = block.split('\n');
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

  const blocks = stepBlocks(reusable);
  const checkoutBlocks = blocks.filter((b) => /uses:\s*actions\/checkout/.test(b));
  const badCheckoutPaths = checkoutBlocks
    .map((b) => (b.match(/^\s+path:\s*(\S.*)$/m) || [])[1])
    .filter(Boolean)
    .filter((p) => {
      const v = p.trim();
      return v.includes('runner.temp') || v.startsWith('/') || v.startsWith('../');
    });
  check(
    'no actions/checkout step writes outside the workspace',
    checkoutBlocks.length > 0 && badCheckoutPaths.length === 0,
    badCheckoutPaths.join('\n') || reusable
  );

  const interpolated = blocks.flatMap(runScripts).filter((s) => /\$\{\{\s*inputs\./.test(s));
  check(
    'no run script interpolates an inputs value directly',
    interpolated.length === 0,
    interpolated.join('\n---\n')
  );

  const fetchScripts = blocks
    .flatMap(runScripts)
    .filter((s) => /\bgit\b[^\n]*\bfetch\b/.test(s));
  check(
    'the canon fetch uses the canon-ref input through the environment',
    /CANON_REF:\s*\$\{\{\s*inputs\.canon-ref\s*\}\}/.test(reusable) &&
      fetchScripts.length > 0 &&
      fetchScripts.every((s) => /\$\{?CANON_REF\}?/.test(s)),
    fetchScripts.join('\n---\n')
  );
}

console.log(failed === 0 ? '\nall gate tests passed' : `\n${failed} gate test(s) failed`);
process.exit(failed === 0 ? 0 : 1);
