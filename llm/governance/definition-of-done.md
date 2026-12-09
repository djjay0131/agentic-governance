# Definition of Done

Status: Active
Last updated: 2026-12-09
Owner: Project owner (canonical governance)

## Purpose

This document is the single source of truth for when work is considered
complete for adopting projects. Projects may add work types in their
governance delta.

## Which Checklist Applies at Which Governance Level

Every change carries a governance level (`llm/governance/governance-levels.md`):

- **L0 — Administrative:** this document does not apply. L0 completion is
  the Administrative Change Certification plus independent audit, per the
  L0 Fast-Track Policy (`llm/governance/l0-fast-track.md`).
- **L1 — Governance & Architecture:** Design Work, Research Work, and/or
  ADR Work below, as applicable.
- **L2 — Implementation:** Implementation Work below, plus AI Feature Work
  and Integration Work where applicable.
- **L3 — Product:** Design Work below (product design docs), plus Research
  Work where applicable.

Merge Readiness applies to all semantic (L1–L3) PRs.

## Design Work

Design work is done when:

- [ ] It is captured in the repository as Markdown.
- [ ] The document has status and last updated date.
- [ ] Purpose, scope, assumptions, and open questions are included.
- [ ] It aligns with the project's design-authority document.
- [ ] Cross-references are included.
- [ ] ADR candidates are identified.
- [ ] Only when the design touches the security-relevant surface
      (`llm/governance/governance-levels.md` §Security-Relevant Surface):
      it contains a threat model, and a heading alone does not count. The
      threat model names the categories touched, the trust boundaries, the
      assets at each boundary, the threats and abuse cases against them,
      the mitigation chosen for each, and the security verification
      criteria the implementation must prove. Residual risk is listed for
      the risk owner's decision (delta §Security Baseline), not accepted in
      the document.
- [ ] Memory-bank updates are included if project context changed.
- [ ] The PR has been reviewed.

## Research Work

Research work is done when:

- [ ] The research question is clear.
- [ ] Sources are listed.
- [ ] Findings are summarized.
- [ ] Recommendation is explicit.
- [ ] Risks and unknowns are listed.
- [ ] Follow-up issues are created or proposed.

## ADR Work

ADR work is done when:

- [ ] Context is clear.
- [ ] Decision is explicit.
- [ ] Alternatives are documented.
- [ ] Consequences are documented.
- [ ] Status is set.
- [ ] Related docs/PRs are linked.

## Implementation Work

Implementation work is done when:

- [ ] There is an approved issue or spec.
- [ ] Relevant design docs/ADRs exist.
- [ ] Code is reviewed through PR.
- [ ] Tests or validation steps are included.
- [ ] Only when the change touches the security-relevant surface
      (`llm/governance/governance-levels.md` §Security-Relevant Surface):
      security verification evidence is recorded. That means, for each
      verification criterion in the design handoff, the test or check that
      proves it and its result, plus every deviation from the threat model
      with its documented vetting.
- [ ] Documentation is updated.
- [ ] Data/security/privacy impacts are documented.
- [ ] Memory bank is updated if the project state changed.

## AI Feature Work

AI feature work is done when:

- [ ] AI behavior is specified.
- [ ] Inputs and outputs are defined.
- [ ] Evidence/provenance is tracked.
- [ ] Human review requirements are defined.
- [ ] Evaluation method is defined.
- [ ] Safety/guardrails are documented.

## Integration Work

Integration work is done when:

- [ ] Access method is documented.
- [ ] Terms/API/export constraints are noted.
- [ ] Raw payload storage is defined.
- [ ] Normalized mapping is defined.
- [ ] Failure modes are documented.
- [ ] Manual fallback is considered.

## Merge Readiness

A PR is ready to merge when:

- [ ] It is no longer draft.
- [ ] Review comments are resolved.
- [ ] Required docs are updated.
- [ ] ADR/memory-bank needs are addressed.
- [ ] Project owner approves (L1–L3); L0 PRs merge via the steward fast
      track where activated (`llm/governance/l0-fast-track.md`), otherwise by the
      project owner.

## Cross-References

- `llm/governance/governance-levels.md` — classification model
- `llm/governance/l0-fast-track.md` — L0 completion (certification + audit)
- `llm/governance/review-checklist.md` — review criteria (source of truth)
