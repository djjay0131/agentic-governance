# Governance Gate Implementation Plan

Status: Active
Last updated: 2026-12-02
Owner: Project owner

Spec: `llm/specs/2026-12-02-governance-gate-design.md` (backlog G-2).

## Steps

1. Declare the Plans slot in `llm/governance/governance-delta.md` and create
   `llm/plans/`, so the plan required by the work order has a declared home and
   `--layout` keeps passing.
2. Add `plugin/scripts/gate/gate-spec.json`: platform-neutral gate pieces,
   rules for owned paths, admin-off rationale, required context.
3. Add `plugin/scripts/gate/delta.mjs`: a small Repository Layout reader that
   mirrors the checker's slot table and defaults; owned paths come from it.
4. Add `plugin/scripts/gate/gate.mjs` with `plan`, `files`, `protect`, `verify`,
   `--repo`, `--platform`, `--branch`, `--canon-ref`, `--dry-run`, `--json`.
   The GitHub binary comes from `GATE_GH` (default `gh`).
5. Add `plugin/scripts/gate/drivers/index.mjs` and `drivers/github.mjs`:
   classic branch protection via `gh api`; GitLab and Azure DevOps throw
   `driver not implemented`.
6. Add `.github/workflows/governance-gate-reusable.yml` with `workflow_call`,
   canon checkout at a full SHA, pin check, and the canonical checker.
7. Add `plugin/scripts/gate/gate.test.mjs` covering work-order cases (a)–(k)
   against a fake `gh` and scratch git repos; wire it into
   `.github/workflows/ci.yml`.
8. Update `establish`, `audit`, `branch-protection.md`, the gate README, and the
   delta template. Move BACKLOG G-2 to IMPLEMENTED; add CHANGELOG 0.10.0 and
   bump VERSION and both plugin manifests.
9. Run `node plugin/scripts/gate/gate.test.mjs`,
   `node plugin/scripts/governance-checks.mjs --layout`, and
   `node plugin/scripts/governance-checks.test.mjs`. Fix failures. Push, open a
   draft PR labelled `gov-L2`, and record truthful output in
   `~/work/gate/PROOF.md`.

## Commit Shape

Small commits by deliverable: spec/plan, gate implementation, tests/CI, skills
and documents, release metadata.

## Verification

No network in tests; `GATE_GH` points at a fake. No branch protection is applied
to any real repository. The reusable workflow is validated by inspection and by
the test for the caller's 40-char SHA pin.
