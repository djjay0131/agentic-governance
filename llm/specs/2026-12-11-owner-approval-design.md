# Owner-Approval Check Design

Status: Accepted
Last updated: 2026-12-11
Owner: Project owner
Governance: agentic-governance v0.11

## Problem

GitHub's built-in required-approval rule applies to every pull request, and
GitHub forbids approving your own. Every agent session opens pull requests under
the owner's account, so with one required approval the owner could not merge his
own or his agents' work. The rule was turned off — approvals 0, code-owner
review off — and now no approval binds anyone, including student collaborators.

## Goal

A second required status, `owner-approval`, that:

- is success for a pull request authored by the repository owner;
- for any other author, is success only when the owner has approved the pull
  request's current head commit, and failure otherwise;
- is computed only by trusted code, never by code from the pull request itself.

GitHub's built-in approval rule stays off. It applies to every pull request and
forbids self-approval, so it deadlocks a single-maintainer repository whose
agents all act as the owner. The owner-authored case needs an allow, and the
non-owner case needs an approval bound to the current head — neither is what
GitHub's built-in rule does.

## Decisions Recorded

- **The built-in approval rule stays off.** `requiredApprovingReviewCount` is 0
  and `requireCodeOwnerReviews` is false. The reason is recorded in
  `gate-spec.json`, and `verify` reports that 0 is the expected count whenever
  `ownerApproval` is enabled.
- **Required contexts are a list.** The gate check run and `owner-approval` are
  both required. `owner-approval` is a commit status, not a job name, because a
  `pull_request_target` job is associated with the base commit, not the pull
  request head.
- **The evaluator is a separate reusable workflow.** It is pinned by full commit
  SHA like the gate workflow, and it runs only from triggers GitHub loads from
  the default branch.
- **The evaluator re-evaluates every open pull request** on `workflow_run` and
  on the 6-hour `schedule`, so it never depends on the signal run carrying a
  pull request number. It still accepts one pull request on
  `pull_request_target`.
- **A team is refused as the owner override.** `owner` accepts a user login; an
  `org/team` value fails with `owner must be a user, not a team`.
- **`gate files` writes two callers.** The evaluator caller and the no-op
  signal caller are written beside the gate caller and the CODEOWNERS block, and
  a second run is a no-op.
- **`gate protect` checks caller files, not a check run, for `owner-approval`.**
  The status is posted on pull-request heads, so it cannot have reported on the
  default-branch head. `protect` reads both caller files from the default branch
  through the API and refuses, changing nothing, until both exist.

## Trust Argument

A `pull_request` or `pull_request_review` workflow runs the pull request's own
copy of the workflow, so a contributor could rewrite it and report whatever they
wanted. Therefore:

- The evaluator runs only from workflows GitHub always loads from the default
  branch: `pull_request_target` (opened, synchronize, reopened,
  ready_for_review, edited), `workflow_run`, and `schedule`.
- It never checks out, builds or runs pull request code. It reads only API data:
  the repository, the open pull requests, reviews, changed file names, and the
  default-branch delta used to compute owned paths.
- Reviews are only a signal. A separate workflow on `pull_request_review`
  (submitted, dismissed, edited) does nothing except exist and succeed. It has
  `permissions: {}` and no step touches the token. The evaluator listens to it
  with `workflow_run` (completed).
- The evaluator fetches canon at a full commit SHA and runs that copy of
  `owner-approval.mjs`, not the caller's copy.
- Because `workflow_run` and `schedule` do not carry a reliable pull request
  number, both re-evaluate every open pull request in the repository.

## Approval Rule

The rule is a pure function in `plugin/scripts/gate/owner-approval.mjs`:

1. `owner` is the repository owner login, overridable by the reusable workflow's
   `owner` input for organization-owned repositories (a user, never a team).
2. If the pull request author equals `owner`, the state is `success`.
3. Otherwise take the owner's reviews in submitted order, discard `COMMENTED`
   and `DISMISSED`, and take the latest remaining one. The state is `success`
   only when that review is `APPROVED` and its `commit_id` equals the current
   head SHA; otherwise `failure`.
4. Draft pull requests are evaluated the same way.

The status description says why: `authored by owner`, `approved by owner at
<sha7>`, or `waiting for owner approval of <sha7>`.

## Tamper Signal

If a non-owner pull request changes any path under `.github/` or any owned
control-plane path — the same list the gate computes from the delta — the
description also says it touches `.github/` or control-plane paths. The status
is still failure until the owner approves the current head, exactly like any
other change. There is no separate bypass.

## Reporting

The evaluator posts a commit status with the Statuses API on the pull request
head SHA at context `owner-approval`, state `success` or `failure`, and a
one-line description. The evaluator job itself succeeds whenever it ran
correctly; the status is the signal. A status, not the job name, is used because
a `pull_request_target` job is associated with the base commit.

## Workflows

- `.github/workflows/owner-approval-reusable.yml` is `on: workflow_call` with
  `canon-ref` (required, validated as 40 hex), `owner` (optional user), and
  `delta-path` (default `llm/governance/governance-delta.md`). Permissions are
  `contents: read`, `pull-requests: read`, and `statuses: write`. It fetches
  canon with plain `git` into `runner.temp`, exactly as the gate workflow does.
  Inputs and event values reach the script only through the environment.
- `gate files` writes `.github/workflows/owner-approval.yml` (triggers
  `pull_request_target`, `workflow_run` on the signal workflow by name, and a
  6-hour `schedule`; calls the reusable workflow pinned by full SHA) and
  `.github/workflows/owner-approval-signal.yml` (`pull_request_review`, no-op,
  `permissions: {}`). Both are idempotent like the gate files.

## Gate Integration

`gate-spec.json` gains `ownerApproval { enabled: true, statusContext:
"owner-approval" }`, the caller and signal paths, and the reusable workflow
path. `requiredStatusCheckContexts` is the gate check run plus `owner-approval`;
`protect` requires both. `verify` checks both contexts are required and reports
that required approving reviews are expected to be 0 while `ownerApproval` is
enabled. Every other protection piece is unchanged: pull request required,
stale approvals dismissed, conversation resolution, force pushes and deletions
blocked, admin enforcement off by default, and `delete_branch_on_merge`.

## Residual risk

A collaborator with write access can push a branch containing their own workflow
that posts a forged `owner-approval` status with that run's token. This design
does not prevent deliberate forgery by a write collaborator. It prevents the
accidental and agent-driven paths and makes forgery visible. Full prevention
needs either required code-owner review on `.github/` with a separate identity
for agents, or a GitHub App as the only allowed status source.

## Tests

All tests run in Node with no network and a fake `gh`:

- The pure rule: owner-authored, no reviews, approval on the head SHA, approval
  on an older commit, a later `CHANGES_REQUESTED`, a later ignored `COMMENTED`, a
  dismissed approval, and a non-owner approval.
- The tamper description when `.github/` or a control-plane path is touched.
- The exact posted status payload (context, state, SHA, description) and the
  re-evaluate-all path posting one status per open pull request.
- `gate files` writing both callers and a second run changing nothing.
- The generated caller using `pull_request_target`, `workflow_run` and
  `schedule`, never `pull_request`.
- No generated or reusable workflow checking out pull request code, and no run
  script interpolating inputs or event values.
- `gate protect` sending both contexts, refusing when the callers are missing
  from the default branch, and `verify` failing when `owner-approval` is not
  required.
- A mutation check that makes the evaluator accept any approval regardless of
  `commit_id`; the suite must fail, then the mutation is reverted.

## Acceptance

`node plugin/scripts/gate/owner-approval.test.mjs`,
`node plugin/scripts/gate/gate.test.mjs`, the other CI test files, and
`governance-checks.mjs --layout` pass. The PR closes the issue and its CI run is
green. Truthful output is captured in `~/work/gate/PROOF-owner-approval.md`.
