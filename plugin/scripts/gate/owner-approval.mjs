#!/usr/bin/env node
// owner-approval.mjs — the owner-approval status evaluator.
//
// Design: llm/specs/2026-12-11-owner-approval-design.md.
//
// The approval rule is a pure function so it can be tested without a network.
// The CLI half reads only GitHub API data (never pull-request code) and posts a
// commit status on each evaluated pull request's head SHA. The reusable
// workflow that runs it is loaded from the default branch, so a contributor
// cannot rewrite the evaluator in their pull request.
//
// Usage (inside .github/workflows/owner-approval-reusable.yml):
//   node owner-approval.mjs evaluate --repo owner/name [--owner user] [--pr N] [--delta path] [--json]
//
// --pr evaluates one pull request (pull_request_target). Without --pr every open
// pull request is re-evaluated (workflow_run and schedule). The GitHub CLI is
// resolved from GATE_GH (default "gh") so tests inject a fake and never reach
// the network.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ownedPaths, normalizePath } from './delta.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SPEC = JSON.parse(fs.readFileSync(path.join(SCRIPT_DIR, 'gate-spec.json'), 'utf8'));
const GH = process.env.GATE_GH || 'gh';

// ---------------------------------------------------------------------------
// Pure rule
// ---------------------------------------------------------------------------

function loginOf(user) {
  if (!user) return null;
  return typeof user === 'string' ? user : user.login || null;
}

// A team is "org/team" and is never a valid owner override: reviews are cast by
// a user, and a team cannot approve on the owner's behalf in this design.
export function resolveOwner(repoOwner, ownerInput) {
  if (ownerInput === undefined || ownerInput === null || String(ownerInput).trim() === '') {
    return repoOwner;
  }
  let value = String(ownerInput).trim();
  if (value.startsWith('@')) value = value.slice(1);
  if (value.includes('/')) {
    throw new Error(`owner must be a user, not a team: "${ownerInput}"`);
  }
  if (!value) throw new Error('owner input is empty');
  return value;
}

// Reviews arrive newest-last from the API, but do not rely on it: sort by
// submitted_at (falling back to array order) and take the latest remaining
// owner review. COMMENTED and DISMISSED are ignored entirely.
export function latestOwnerReview(reviews, owner) {
  if (!Array.isArray(reviews)) return null;
  const kept = [];
  reviews.forEach((review, index) => {
    if (!review) return;
    if (loginOf(review.user) !== owner) return;
    const state = String(review.state || '').toUpperCase();
    if (state === 'COMMENTED' || state === 'DISMISSED') return;
    const at = review.submitted_at ? Date.parse(review.submitted_at) : NaN;
    kept.push({ review, order: Number.isNaN(at) ? index : at, index });
  });
  kept.sort((a, b) => a.order - b.order || a.index - b.index);
  return kept.length ? kept[kept.length - 1].review : null;
}

function isOwnedPath(file, owned) {
  const p = normalizePath(file);
  return owned.some((raw) => {
    const o = normalizePath(raw);
    if (!o) return false;
    if (o.endsWith('/')) return p.startsWith(o) || p === o.slice(0, -1);
    return p === o || p.startsWith(`${o}/`);
  });
}

export function touchedOwnedPaths(changedPaths, owned) {
  if (!Array.isArray(changedPaths)) return [];
  return changedPaths
    .map((entry) => (typeof entry === 'string' ? entry : entry && entry.filename))
    .filter(Boolean)
    .filter((file) => isOwnedPath(file, owned || []));
}

export function evaluateApproval({
  author,
  owner,
  headSha,
  reviews = [],
  changedPaths = [],
  ownedPaths: owned = [],
}) {
  const sha7 = String(headSha || '').slice(0, 7);
  const touched = touchedOwnedPaths(changedPaths, owned);
  const tampered = touched.length > 0;
  const suffix = tampered ? ' (touches .github/ or control-plane paths)' : '';

  if (author === owner) {
    return { state: 'success', description: 'authored by owner', tampered, touched };
  }

  const latest = latestOwnerReview(reviews, owner);
  if (latest && String(latest.state || '').toUpperCase() === 'APPROVED' && String(latest.commit_id) === String(headSha)) {
    return { state: 'success', description: `approved by owner at ${sha7}${suffix}`, tampered, touched };
  }
  return { state: 'failure', description: `waiting for owner approval of ${sha7}${suffix}`, tampered, touched };
}

export function statusRequest({ repo, context, headSha, evaluation }) {
  return {
    method: 'POST',
    endpoint: `repos/${repo}/statuses/${headSha}`,
    body: {
      state: evaluation.state,
      context,
      description: evaluation.description,
    },
  };
}

// ---------------------------------------------------------------------------
// CLI (network through an injectable gh)
// ---------------------------------------------------------------------------

function gh(args, input) {
  return execFileSync(GH, args, {
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function ghJson(args) {
  const stdout = gh(args);
  return JSON.parse(stdout || '{}');
}

function ghWrite(request) {
  gh(['api', '-X', request.method, request.endpoint, '--input', '-'], JSON.stringify(request.body));
}

function repoInfo(repo) {
  return ghJson(['api', `repos/${repo}`]);
}

function deltaContent(repo, ref, deltaPath) {
  try {
    const data = ghJson(['api', `repos/${repo}/contents/${deltaPath}?ref=${ref}`]);
    if (!data || !data.content) return null;
    return Buffer.from(String(data.content).replace(/\n/g, ''), 'base64').toString('utf8');
  } catch {
    return null;
  }
}

// Owned paths are computed from the default branch's delta, never from the pull
// request's copy. The delta is API data, not checked-out pull-request code.
function ownedPathsFor(repo, ref, deltaPath) {
  const content = deltaContent(repo, ref, deltaPath);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-approval-delta-'));
  try {
    const abs = path.join(dir, deltaPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content || '');
    return ownedPaths(dir, deltaPath, SPEC);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function pullRequests(repo, prNumber) {
  if (prNumber) return [ghJson(['api', `repos/${repo}/pulls/${prNumber}`])];
  return ghJson(['api', `repos/${repo}/pulls?state=open&per_page=100`]);
}

function reviewsFor(repo, number) {
  return ghJson(['api', `repos/${repo}/pulls/${number}/reviews?per_page=100`]);
}

function filesFor(repo, number) {
  return ghJson(['api', `repos/${repo}/pulls/${number}/files?per_page=100`]);
}

function flag(argv, name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
}

export async function main(argv = process.argv.slice(2)) {
  const command = argv[0];
  if (command !== 'evaluate') {
    console.error('usage: owner-approval.mjs evaluate --repo owner/name [--owner user] [--pr N] [--delta path] [--json]');
    return 1;
  }
  const repo = flag(argv, '--repo', null);
  if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    console.error('FAIL  --repo owner/name is required');
    return 1;
  }
  const deltaPath = flag(argv, '--delta', 'llm/governance/governance-delta.md');
  const prNumber = flag(argv, '--pr', null);
  const jsonMode = argv.includes('--json');
  const context = SPEC.ownerApproval.statusContext;

  let owner;
  let ref;
  try {
    const info = repoInfo(repo);
    owner = resolveOwner(info.owner.login, flag(argv, '--owner', null));
    ref = info.default_branch || SPEC.defaultBranch;
  } catch (e) {
    console.error(`FAIL  ${e.message}`);
    return 1;
  }
  const owned = ownedPathsFor(repo, ref, deltaPath);
  const results = [];

  for (const pr of pullRequests(repo, prNumber)) {
    const number = pr.number;
    const headSha = pr.head && pr.head.sha;
    const author = loginOf(pr.user);
    const evaluation = evaluateApproval({
      author,
      owner,
      headSha,
      reviews: reviewsFor(repo, number),
      changedPaths: filesFor(repo, number),
      ownedPaths: owned,
    });
    const request = statusRequest({ repo, context, headSha, evaluation });
    ghWrite(request);
    results.push({ number, sha: headSha, ...request, ...evaluation });
  }

  if (jsonMode) {
    console.log(JSON.stringify({ command: 'evaluate', repo, owner, context, results }, null, 2));
  } else {
    for (const r of results) {
      console.log(`${r.state.toUpperCase()}  #${r.number} ${r.sha.slice(0, 7)} ${r.description}`);
    }
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main());
}
