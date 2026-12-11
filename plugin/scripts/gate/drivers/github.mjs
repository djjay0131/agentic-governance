// GitHub driver: classic branch protection through `gh api`.
//
// The binary is resolved from GATE_GH (default "gh") so tests can inject a fake
// and never touch the network. This driver never falls back to a weaker check:
// every failure is returned to the caller, which grades a 403 as "platform
// cannot enforce" and a 404 as "not protected".

import { execFileSync } from 'node:child_process';

const GH = process.env.GATE_GH || 'gh';

function run(args, input) {
  try {
    const stdout = execFileSync(GH, args, {
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { ok: true, code: 0, stdout, stderr: '' };
  } catch (e) {
    return {
      ok: false,
      code: typeof e.status === 'number' ? e.status : 1,
      stdout: e.stdout ? String(e.stdout) : '',
      stderr: e.stderr ? String(e.stderr) : '',
    };
  }
}

function httpStatus(text) {
  const m = text.match(/\(HTTP (\d{3})\)/) || text.match(/\b(403|404|401)\b/);
  return m ? Number(m[1]) : null;
}

function apiJson(args) {
  const r = run(args);
  if (!r.ok) {
    return { ok: false, status: httpStatus(`${r.stdout}${r.stderr}`), error: (r.stderr || r.stdout).trim() };
  }
  try {
    return { ok: true, data: JSON.parse(r.stdout || '{}') };
  } catch {
    return { ok: false, status: null, error: `unparseable JSON from gh: ${r.stdout.slice(0, 200)}` };
  }
}

export function hasCheckReported(repo, branch, context) {
  const r = apiJson(['api', `repos/${repo}/commits/${branch}/check-runs`]);
  if (!r.ok) return { ok: false, status: r.status, error: r.error };
  const runs = Array.isArray(r.data.check_runs) ? r.data.check_runs : [];
  const names = runs.map((c) => c && c.name).filter(Boolean);
  return { ok: true, reported: names.some((name) => name === context), names };
}

export function getProtection(repo, branch) {
  return apiJson(['api', `repos/${repo}/branches/${branch}/protection`]);
}

export function getFileContents(repo, filePath, ref) {
  return apiJson(['api', `repos/${repo}/contents/${filePath}?ref=${ref}`]);
}

export function getRepo(repo) {
  return apiJson(['api', `repos/${repo}`]);
}

export function applyProtection(repo, branch, payload) {
  const r = run(
    ['api', '-X', 'PUT', `repos/${repo}/branches/${branch}/protection`, '--input', '-'],
    JSON.stringify(payload)
  );
  return r.ok
    ? { ok: true }
    : { ok: false, status: httpStatus(`${r.stdout}${r.stderr}`), error: (r.stderr || r.stdout).trim() };
}

export function setDeleteBranchOnMerge(repo) {
  const r = run(
    ['api', '-X', 'PATCH', `repos/${repo}`, '--input', '-'],
    JSON.stringify({ delete_branch_on_merge: true })
  );
  return r.ok
    ? { ok: true }
    : { ok: false, status: httpStatus(`${r.stdout}${r.stderr}`), error: (r.stderr || r.stdout).trim() };
}
