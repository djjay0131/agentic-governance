# Governance Gate — Script Usage

Status: Active
Last updated: 2026-12-11
Owner: Project owner (canonical governance)

## Purpose

Documents `plugin/scripts/gate/gate.mjs`, the installer and verifier for the
enforced governance gate on an adopter's default branch. Policy lives in
`llm/governance/branch-protection.md`; the design and decisions are in
`llm/specs/2026-12-02-governance-gate-design.md`; the owner-approval status is
`llm/specs/2026-12-11-owner-approval-design.md`; backlog G-2 is the demand that
produced the gate.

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
a managed `.github/CODEOWNERS` block between marker comments, and the two
owner-approval callers (`.github/workflows/owner-approval.yml` and
`.github/workflows/owner-approval-signal.yml`). Every line outside the markers
survives, and a second run is a no-op. The caller passes `delta-path` from
`--delta`; `--owner` sets the CODEOWNERS owner (a name, `@name`, or `org/team`),
defaulting to the repo owner. `--approval-owner` sets the user the
`owner-approval` evaluator treats as owner for an organization-owned repo; it
refuses a team.

`protect` refuses with a non-zero exit unless the gate context
(`governance-gate / governance-gate`, caller job / called job) has already
reported on the default-branch head, and unless both owner-approval caller files
exist on the default branch. The owner-approval status is posted on pull-request
heads, not the default-branch head, so its ordering check is the presence of the
callers. It then applies classic branch protection and `delete_branch_on_merge`,
and runs `verify`. `--dry-run` prints the exact API payload and changes nothing.

`verify` reads the live settings back and prints PASS or FAIL per piece. Exit
code is 0 only when every piece passes. A 403 is `FAIL — platform cannot
enforce`; a 404 is `FAIL — not protected`. A platform that cannot enforce a
piece is never reported as a passing SKIP.

## Owner-Approval

GitHub's built-in required-approval rule applies to every pull request and
forbids self-approval, so it deadlocks a single-maintainer repo whose agents all
act as the owner. The built-in rule stays off (`requiredApprovingReviewCount: 0`,
`requireCodeOwnerReviews: false`) and a second required status, `owner-approval`,
replaces it.

`owner-approval` is success for an owner-authored pull request; otherwise it is
success only when the owner's latest non-comment, non-dismissed review is
`APPROVED` on the current head SHA. The evaluator runs from
`owner-approval-reusable.yml` through `pull_request_target`, `workflow_run` and a
6-hour `schedule`, reads API data only, and never checks out pull request code.
A no-op signal workflow on `pull_request_review` triggers the evaluator through
`workflow_run`. Re-evaluating all open pull requests on `workflow_run` and
`schedule` means the evaluator never depends on the signal run carrying a pull
request number. A non-owner change touching `.github/` or a control-plane path is
still failure until the owner approves the current head; the description says so.
The residual risk — a write collaborator forging a status with their own run
token — is stated plainly in the spec.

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
request required, 0 required approving reviews and code-owner review off while
`ownerApproval` is enabled, stale approvals dismissed, conversation resolution
required, force pushes and deletions blocked, required contexts
`governance-gate / governance-gate` (the `callerJob` / `calledJob` check-run
pair, not the bare job name) and `owner-approval`, admin enforcement off by
default, and `delete_branch_on_merge: true`. Admin enforcement is off because
every agent session uses the owner's token, so the owner cannot approve his own
pull requests; turning it on would deadlock every PR in a single-maintainer
repo. A repo that turns it on is stricter than the spec and still passes
`verify`; only a spec that demands admin enforcement may fail a repo without
it.

## Tests

```bash
node plugin/scripts/gate/gate.test.mjs
node plugin/scripts/gate/owner-approval.test.mjs
```

Plain Node, no dependencies, no network. Both suites run the real CLI against a
fake `gh` injected through `GATE_GH` and scratch git repos under a temp
directory. Neither applies branch protection to a real repository, and the
owner-approval suite posts statuses only to the fake.

## Cross-References

- `llm/governance/branch-protection.md` — the rules the gate installs
- `llm/specs/2026-12-02-governance-gate-design.md` — design and decisions
- `llm/specs/2026-12-11-owner-approval-design.md` — owner-approval design
- `.github/workflows/governance-gate-reusable.yml` — the gate reusable workflow
- `.github/workflows/owner-approval-reusable.yml` — the owner-approval evaluator
- `plugin/scripts/governance-checks.mjs` — the check the gate makes required
