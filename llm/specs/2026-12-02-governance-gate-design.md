# Governance Gate Design

Status: Proposed
Last updated: 2026-12-02
Owner: Project owner
Governance: agentic-governance v0.10

## Problem

`establish` wires `governance-checks.mjs` into CI but never makes the job a
required status check, so a red PR can merge. Backlog G-2 asks for an installer
that both wires the reusable workflow and turns it into an enforced gate, and
that refuses to claim success where the platform cannot enforce a piece.

## Gate Description

`plugin/scripts/gate/gate-spec.json` is the platform-neutral single source of
truth for the gate. It declares a protected default branch with:

- pull request required;
- 1 approving review, code-owner review required, stale approvals dismissed;
- conversation resolution required;
- force pushes and deletions blocked;
- required status-check context `governance-gate / governance-gate` — a job in a
  reusable workflow reports as `<caller job> / <called job>` (`callerJob` /
  `calledJob` in the spec), not the bare job name;
- admin enforcement **off** by default — every agent session uses the owner's
  token, so the owner cannot approve his own pull requests, and turning admin
  enforcement on would deadlock every PR in a single-maintainer repo;
- `delete_branch_on_merge: true`.

Owned paths are computed from the adopter's delta at run time, never hardcoded:
every declared control-plane slot (`constitution`, `governance`, `adr`, `spec`,
`sprints`, `plans`, `features`, `memoryBank`), the delta file itself,
`.github/`, `AGENTS.md`, and `CLAUDE.md`. The `artifacts` slot is data plane
and is deliberately excluded.

## Phases

1. **`gate files`** writes `.github/workflows/governance-gate.yml` (a caller
   workflow that pins the reusable workflow and `canon-ref` to a full 40-char
   commit SHA) and a managed CODEOWNERS block between marker comments. Every
   byte outside the markers is preserved; a second run produces no diff.
   `--delta` sets the delta path passed as `delta-path`; `--owner` sets the
   CODEOWNERS owner (name, `@name`, or `org/team`), defaulting to the repo owner.
2. **`gate protect`** verifies that the required context has already reported
   on the default-branch head before it writes anything. Requiring a context
   before its workflow has ever reported makes GitHub treat it as permanently
   pending and blocks every merge (the v0.9.1 ordering trap). It then applies
   classic branch protection and `delete_branch_on_merge`, and runs `verify`.
   `--dry-run` prints the exact API payload and changes nothing.
3. **`gate verify`** reads live settings back and compares each piece to the
   spec. A 403 is `FAIL — platform cannot enforce`. A 404 is
   `FAIL — not protected`. Non-GitHub platforms exit non-zero with
   `driver not implemented`; they never fall back to a weaker check.

`gate plan` prints the same file and protection intent without writing or
calling the GitHub API.

## Reusable Workflow

`.github/workflows/governance-gate-reusable.yml` is `on: workflow_call` with
`canon-ref` (required, full SHA), `check-args` (default `--layout`), and
`delta-path` (default `llm/governance/governance-delta.md`). It checks out the
caller (`fetch-depth: 0`), checks out agentic-governance at `canon-ref` into a
separate directory, fails a pin check when the caller's delta `Governance:`
major.minor differs from canon's `VERSION`, and runs the canonical
`governance-checks.mjs` against the caller tree with `--delta <delta-path>`. Its
job is named `governance-gate`; the check run is
`governance-gate / governance-gate` (caller job / called job), which is the
required context in the spec.

## Decisions Recorded

- **Plans slot declared here.** The delta previously said this repo writes plans
  into the spec and does not bind a plans tree. The work order requires a
  separate plan document, so this change binds `llm/plans/` in the delta before
  creating it; `--layout` asserts the declaration and the directory together.
- **`--gh` injection.** The CLI resolves the GitHub binary from `GATE_GH`
  (default `gh`) so tests can supply a fake and never touch the network.
- **Exact install state.** A repo is recorded as on v0.10 only after
  `gate verify` passes. A wired-but-advisory gate is not installed.
- **No real mutation in this build.** This work order forbids applying branch
  protection to any repository; tests exercise a fake driver only.

## Acceptance

All four CI test files pass locally, `governance-checks.mjs --layout` passes,
and the draft PR's CI run is green. Truthful output is captured in
`~/work/gate/PROOF.md`.

## Follow-ups

- GitLab and Azure DevOps drivers are explicitly unimplemented. Each needs a
  platform driver before `gate protect` can be offered there.
- A second human or distinct steward identity would allow turning admin
  enforcement on; that remains a per-repo decision.
