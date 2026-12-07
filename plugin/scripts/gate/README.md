# Governance Gate — Script Usage

Status: Active
Last updated: 2026-12-02
Owner: Project owner (canonical governance)

## Purpose

Documents `plugin/scripts/gate/gate.mjs`, the installer and verifier for the
enforced governance gate on an adopter's default branch. Policy lives in
`llm/governance/branch-protection.md`; the design and decisions are in
`llm/specs/2026-12-02-governance-gate-design.md`; backlog G-2 is the demand
that produced it.

## Install Order

Workflow first, required check second. Requiring a status-check context before
its workflow has ever reported makes GitHub treat it as permanently pending and
blocks every merge (the ordering trap recorded in `CHANGELOG.md` v0.9.1).

```bash
# Phase 1 — inside the onboarding/upgrade PR
node gate.mjs files --repo owner/name --canon-ref <40-char canon commit SHA>

# Bind a non-default delta path or CODEOWNERS owner (both optional)
node gate.mjs files --repo owner/name --canon-ref <SHA> \
  --delta governance/governance-delta.md --owner org/team

# Phase 2 — after that PR merges and the gate workflow has run on the default branch
node gate.mjs protect --repo owner/name

# Read the live settings back at any time
node gate.mjs verify --repo owner/name
```

`files` writes `.github/workflows/governance-gate.yml`, which calls
`.github/workflows/governance-gate-reusable.yml` pinned by a full commit SHA,
and a managed `.github/CODEOWNERS` block between marker comments. Every line
outside the markers survives, and a second run is a no-op. The caller passes
`delta-path` from `--delta`; `--owner` sets the CODEOWNERS owner (a name,
`@name`, or `org/team`), defaulting to the repo owner.

`protect` refuses with a non-zero exit unless the required context has already
reported on the default-branch head. The required context is the exact check-run
name, `governance-gate / governance-gate` (caller job / called job); the bare
job name is not enough. It then applies classic branch protection and
`delete_branch_on_merge`, and runs `verify`. `--dry-run` prints the exact API
payload and changes nothing.

`verify` reads the live settings back and prints PASS or FAIL per piece. Exit
code is 0 only when every piece passes. A 403 is `FAIL — platform cannot
enforce`; a 404 is `FAIL — not protected`. A platform that cannot enforce a
piece is never reported as a passing SKIP.

## Paths

Paths are declared, not hardcoded. The owned-path list is computed from the
adopter's delta `## Repository Layout`: every declared control-plane slot, the
delta file itself, `.github/`, `AGENTS.md`, and `CLAUDE.md`. The `artifacts`
slot is the data plane and is excluded. `--delta` overrides the default delta
path when a repo binds its governance directory elsewhere.

## Platforms

`--platform github` (default) uses classic branch protection through `gh api`.
`gitlab` and `azure-devops` exit non-zero with `driver not implemented`. They
never fall back to a weaker check. A 403 from GitHub is recorded as
`platform cannot enforce` in the delta's Platform Enforcement Reality, not
silently treated as a pass.

## Spec

`gate-spec.json` is the platform-neutral source of truth for the gate: pull
request required, 1 approving review, code-owner review required, stale
approvals dismissed, conversation resolution required, force pushes and
deletions blocked, required context `governance-gate / governance-gate` (the
`callerJob` / `calledJob` check-run pair, not the bare job name), admin
enforcement off by default, and `delete_branch_on_merge: true`. Admin
enforcement is off because every agent session uses the owner's token, so the
owner cannot approve his own pull requests; turning it on would deadlock every
PR in a single-maintainer repo. A repo that turns it on is stricter than the
spec and still passes `verify`; only a spec that demands admin enforcement may
fail a repo without it.

## Tests

```bash
node plugin/scripts/gate/gate.test.mjs
```

Plain Node, no dependencies, no network. The suite runs the real CLI against a
fake `gh` injected through `GATE_GH` and scratch git repos under a temp
directory. It never applies branch protection to a real repository.

## Cross-References

- `llm/governance/branch-protection.md` — the rules the gate installs
- `llm/specs/2026-12-02-governance-gate-design.md` — design and decisions
- `.github/workflows/governance-gate-reusable.yml` — the reusable workflow
- `plugin/scripts/governance-checks.mjs` — the check the gate makes required
