#!/usr/bin/env node
// gate.mjs — install and verify the governance gate on a repo's default branch.
// Plain Node, no dependencies. See plugin/scripts/README.md and
// llm/specs/2026-12-02-governance-gate-design.md.
//
// Usage:
//   node gate.mjs plan    --repo owner/name [--platform github] [--owner name|@name|org/team] [--json]
//   node gate.mjs files   --repo owner/name [--canon-ref <40-char SHA>] [--owner name|@name|org/team] [--delta path]
//   node gate.mjs protect --repo owner/name [--dry-run] [--json]
//   node gate.mjs verify  --repo owner/name [--json]
//
// Paths come from the adopter's delta §Repository Layout. The GitHub CLI is
// resolved from GATE_GH (default "gh") so tests inject a fake and never reach
// the network.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownedPaths, normalizePath } from './delta.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SPEC = JSON.parse(fs.readFileSync(path.join(SCRIPT_DIR, 'gate-spec.json'), 'utf8'));

const argv = process.argv.slice(2);
const command = argv[0];
const jsonMode = argv.includes('--json');
const dryRun = argv.includes('--dry-run');

function flag(name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
}

const platform = flag('--platform', 'github');
const repo = flag('--repo', null);
const branch = flag('--branch', SPEC.defaultBranch);
const deltaRel = flag('--delta', 'llm/governance/governance-delta.md');

function gitRoot() {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
}

function gitHead() {
  try {
    return execFileSync('git', ['-C', SCRIPT_DIR, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return null;
  }
}

const canonRef = flag('--canon-ref', null) || gitHead();

function protectionPayload() {
  return {
    required_status_checks: {
      strict: false,
      contexts: [SPEC.requiredStatusCheckContext],
    },
    enforce_admins: SPEC.enforceAdmins,
    required_pull_request_reviews: {
      dismiss_stale_reviews: SPEC.requiredPullRequestReviews.dismissStaleReviews,
      require_code_owner_reviews: SPEC.requiredPullRequestReviews.requireCodeOwnerReviews,
      required_approving_review_count:
        SPEC.requiredPullRequestReviews.requiredApprovingReviewCount,
    },
    restrictions: null,
    allow_force_pushes: SPEC.allowForcePushes,
    allow_deletions: SPEC.allowDeletions,
    required_conversation_resolution: SPEC.requiredConversationResolution,
  };
}

function ownerRef() {
  const raw = flag('--owner', null);
  if (!raw) return `@${repo.split('/')[0]}`;
  return raw.startsWith('@') ? raw : `@${raw}`;
}

function callerWorkflow() {
  return [
    `name: ${SPEC.callerJob}`,
    'on:',
    '  pull_request:',
    '  push:',
    '    branches:',
    `      - ${branch}`,
    '  schedule:',
    "    - cron: '0 6 * * 1'",
    '',
    'permissions:',
    '  contents: read',
    '',
    'jobs:',
    `  ${SPEC.callerJob}:`,
    `    name: ${SPEC.callerJob}`,
    `    uses: ${SPEC.reusableWorkflow}@${canonRef}`,
    '    with:',
    `      canon-ref: ${canonRef}`,
    '      check-args: "--layout"',
    `      delta-path: ${deltaRel}`,
    '',
  ].join('\n');
}

function codeownersBody(root) {
  const lines = ['# Managed by agentic-governance gate. Edit outside the markers.'];
  for (const p of ownedPaths(root, deltaRel, SPEC)) {
    const q = normalizePath(p);
    const isFile = !p.endsWith('/') && /\.[A-Za-z0-9_-]+$/.test(q);
    lines.push(`/${q}${isFile ? '' : '/'} ${ownerRef()}`);
  }
  return lines.join('\n');
}

function withManagedBlock(existing, body) {
  const { begin, end } = SPEC.markers;
  const block = `${begin}\n${body}\n${end}\n`;
  const b = existing.indexOf(begin);
  const e = existing.indexOf(end);
  if (b !== -1 && e !== -1 && e > b) {
    const after = existing.slice(e + end.length).replace(/^\r?\n/, '');
    return existing.slice(0, b) + block + after;
  }
  if (existing.trim() === '') return block;
  return existing.endsWith('\n') ? `${existing}\n${block}` : `${existing}\n\n${block}`;
}

function plannedAction(abs, content) {
  if (!fs.existsSync(abs)) return 'create';
  return fs.readFileSync(abs, 'utf8') === content ? 'unchanged' : 'update';
}

function writeIfChanged(abs, content) {
  const action = plannedAction(abs, content);
  if (action !== 'unchanged') {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return action;
}

function requireRepo() {
  if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error('--repo owner/name is required');
  }
}

function requireCanonRef() {
  if (!canonRef || !/^[0-9a-f]{40}$/i.test(canonRef)) {
    throw new Error(
      `canon-ref must be a full 40-character commit SHA, got "${canonRef || 'none'}" — never a branch or tag`
    );
  }
}

function printPlan(root) {
  const workflowPath = SPEC.callerWorkflowPath;
  const codeownersPath = SPEC.codeownersPath;
  const workflowAbs = path.join(root, workflowPath);
  const codeownersAbs = path.join(root, codeownersPath);
  const existing = fs.existsSync(codeownersAbs) ? fs.readFileSync(codeownersAbs, 'utf8') : '';
  const files = [
    { path: workflowPath, action: plannedAction(workflowAbs, callerWorkflow()) },
    {
      path: codeownersPath,
      action: plannedAction(codeownersAbs, withManagedBlock(existing, codeownersBody(root))),
    },
  ];
  const payload = protectionPayload();
  const out = {
    command: 'plan',
    repo,
    platform,
    branch,
    delta: deltaRel,
    canonRef,
    files,
    protection: payload,
    repositoryPatch: { delete_branch_on_merge: SPEC.deleteBranchOnMerge },
  };
  if (jsonMode) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  console.log('plan (no changes):');
  for (const f of files) console.log(`  ${f.action.padEnd(9)} ${f.path}`);
  console.log(
    `  protect   ${branch}: pull request required, ${SPEC.requiredPullRequestReviews.requiredApprovingReviewCount} approving review, ` +
      `code owner review, stale approvals dismissed, conversation resolution, ` +
      `force pushes and deletions blocked, required context "${SPEC.requiredStatusCheckContext}"`
  );
  console.log(`  repo      delete_branch_on_merge=${SPEC.deleteBranchOnMerge}`);
}

function commandPlan() {
  requireRepo();
  requireCanonRef();
  printPlan(gitRoot());
  return 0;
}

function commandFiles() {
  requireRepo();
  requireCanonRef();
  const root = gitRoot();
  const workflowAbs = path.join(root, SPEC.callerWorkflowPath);
  const codeownersAbs = path.join(root, SPEC.codeownersPath);
  const existing = fs.existsSync(codeownersAbs) ? fs.readFileSync(codeownersAbs, 'utf8') : '';
  const workflowAction = writeIfChanged(workflowAbs, callerWorkflow());
  const codeownersAction = writeIfChanged(
    codeownersAbs,
    withManagedBlock(existing, codeownersBody(root))
  );
  const out = {
    command: 'files',
    repo,
    platform,
    files: [
      { path: SPEC.callerWorkflowPath, action: workflowAction },
      { path: SPEC.codeownersPath, action: codeownersAction },
    ],
  };
  if (jsonMode) {
    console.log(JSON.stringify(out, null, 2));
    return 0;
  }
  for (const f of out.files) console.log(`${f.action.padEnd(9)} ${f.path}`);
  return 0;
}

function enabled(v) {
  if (v && typeof v === 'object') return v.enabled === true;
  return v === true;
}

function disabled(v) {
  if (v && typeof v === 'object') return v.enabled === false;
  return v === false;
}

function requiredContexts(protection) {
  const sc = protection.required_status_checks;
  if (!sc) return [];
  const list = [];
  if (Array.isArray(sc.contexts)) list.push(...sc.contexts);
  if (Array.isArray(sc.checks)) for (const c of sc.checks) list.push(c.context ?? c.name);
  return list.filter(Boolean);
}

function runVerify(driver) {
  const prot = driver.getProtection(repo, branch);
  if (!prot.ok) {
    const detail = prot.status === 403 ? 'platform cannot enforce' : prot.status === 404 ? 'not protected' : prot.error || 'could not read protection';
    return {
      ok: false,
      pieces: [{ piece: 'protected default branch', pass: false, detail }],
    };
  }
  const p = prot.data;
  const pieces = [];
  const add = (piece, pass, detail = '') => pieces.push({ piece, pass, detail });

  add('protected default branch', true);
  const pr = p.required_pull_request_reviews;
  const wantCount = SPEC.requiredPullRequestReviews.requiredApprovingReviewCount;
  const haveCount = pr ? pr.required_approving_review_count ?? 0 : 0;
  add('pull request required', !!pr);
  add(
    'required approving reviews',
    !!pr && haveCount >= wantCount,
    `live ${pr ? haveCount : 'missing'}, spec ${wantCount}`
  );
  add('code owner review required', !!pr && pr.require_code_owner_reviews === true);
  add('stale approvals dismissed', !!pr && pr.dismiss_stale_reviews === true);
  add(
    'conversation resolution required',
    enabled(p.required_conversation_resolution),
    `live ${JSON.stringify(p.required_conversation_resolution)}`
  );
  add('force pushes blocked', disabled(p.allow_force_pushes));
  add('deletions blocked', disabled(p.allow_deletions));
  add(
    'admin enforcement',
    SPEC.enforceAdmins ? enabled(p.enforce_admins) : true,
    SPEC.enforceAdmins
      ? `live ${JSON.stringify(p.enforce_admins)}, spec requires it`
      : `live ${JSON.stringify(p.enforce_admins)} (stricter than the spec is allowed)`
  );
  const contexts = requiredContexts(p);
  add(
    `required status check "${SPEC.requiredStatusCheckContext}"`,
    contexts.includes(SPEC.requiredStatusCheckContext),
    `live contexts: ${contexts.join(', ') || 'none'}`
  );

  const repoInfo = driver.getRepo(repo);
  if (!repoInfo.ok) {
    add('delete_branch_on_merge', false, repoInfo.error || 'could not read repository');
  } else {
    add(
      'delete_branch_on_merge',
      repoInfo.data.delete_branch_on_merge === SPEC.deleteBranchOnMerge,
      `live ${repoInfo.data.delete_branch_on_merge}`
    );
  }

  return { ok: pieces.every((x) => x.pass), pieces };
}

function printVerify(result) {
  if (jsonMode) {
    console.log(
      JSON.stringify(
        { command: 'verify', repo, platform, branch, result: result.ok ? 'PASS' : 'FAIL', pieces: result.pieces },
        null,
        2
      )
    );
    return;
  }
  for (const x of result.pieces) {
    console.log(`${x.pass ? 'PASS' : 'FAIL'}  ${x.piece}${!x.pass && x.detail ? ` — ${x.detail}` : ''}`);
  }
  const passed = result.pieces.filter((x) => x.pass).length;
  console.log(
    `\n${result.ok ? 'PASS' : 'FAIL'} governance gate: ${passed} of ${result.pieces.length} pieces pass.`
  );
}

function commandProtect(driver) {
  requireRepo();
  const payload = protectionPayload();
  if (dryRun) {
    const out = {
      command: 'protect',
      dryRun: true,
      repo,
      platform,
      branch,
      request: {
        method: 'PUT',
        endpoint: `repos/${repo}/branches/${branch}/protection`,
        body: payload,
      },
      repositoryPatch: {
        method: 'PATCH',
        endpoint: `repos/${repo}`,
        body: { delete_branch_on_merge: SPEC.deleteBranchOnMerge },
      },
    };
    if (jsonMode) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.log('dry run: prints the exact API payload and changes nothing.');
      console.log(`PUT repos/${repo}/branches/${branch}/protection`);
      console.log(JSON.stringify(payload, null, 2));
      console.log(`PATCH repos/${repo}`);
      console.log(JSON.stringify({ delete_branch_on_merge: SPEC.deleteBranchOnMerge }, null, 2));
    }
    return 0;
  }

  const check = driver.hasCheckReported(repo, branch, SPEC.requiredStatusCheckContext);
  if (!check.ok) {
    console.error(`FAIL  could not read check runs for ${branch}: ${check.error || 'unknown error'}`);
    console.error('      Nothing was changed.');
    return 1;
  }
  if (!check.reported) {
    const reported = check.names && check.names.length ? check.names.join(', ') : 'none';
    console.error(
      `FAIL  required check "${SPEC.requiredStatusCheckContext}" has never reported on ${branch} head.`
    );
    console.error(`      Check runs that did report: ${reported}.`);
    console.error(
      `      The required context must match exactly: "${SPEC.requiredStatusCheckContext}", not the bare job name.`
    );
    console.error(
      '      Workflow first, required check second: requiring a context before its workflow has reported'
    );
    console.error(
      '      makes GitHub treat it as permanently pending and blocks every merge. Nothing was changed.'
    );
    console.error(
      '      Run `gate files`, merge the caller workflow, let it report, then run `gate protect` again.'
    );
    return 1;
  }

  const applied = driver.applyProtection(repo, branch, payload);
  if (!applied.ok) {
    const why = applied.status === 403 ? 'platform cannot enforce' : applied.error || 'protection update failed';
    console.error(`FAIL  could not apply branch protection — ${why}`);
    return 1;
  }
  const cleaned = driver.setDeleteBranchOnMerge(repo);
  if (!cleaned.ok) {
    console.error(`FAIL  could not set delete_branch_on_merge — ${cleaned.error || 'update failed'}`);
    return 1;
  }

  const result = runVerify(driver);
  printVerify(result);
  return result.ok ? 0 : 1;
}

function commandVerify(driver) {
  requireRepo();
  const result = runVerify(driver);
  printVerify(result);
  return result.ok ? 0 : 1;
}

function usage() {
  console.error(
    'usage: gate.mjs <plan|files|protect|verify> --repo owner/name ' +
      '[--platform github] [--branch main] [--canon-ref SHA] ' +
      '[--owner name|@name|org/team] [--delta path] [--dry-run] [--json]'
  );
}

async function main() {
  if (!['plan', 'files', 'protect', 'verify'].includes(command)) {
    usage();
    return 1;
  }

  let driver;
  try {
    const { loadDriver } = await import('./drivers/index.mjs');
    driver = await loadDriver(platform);
  } catch (e) {
    console.error(e.message);
    return 1;
  }

  try {
    if (command === 'plan') return commandPlan();
    if (command === 'files') return commandFiles();
    if (command === 'protect') return commandProtect(driver);
    return commandVerify(driver);
  } catch (e) {
    console.error(`FAIL  ${e.message}`);
    return 1;
  }
}

process.exit(await main());
