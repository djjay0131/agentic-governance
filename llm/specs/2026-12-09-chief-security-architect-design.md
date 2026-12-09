# Chief Security Architect and the G-5 Security Baseline

Status: Draft, held. Not for PR until agentic-protocol `agent.schema.json` lands.
Last updated: 2026-12-09
Branch: `feat/chief-security-architect` (from `main` at `bc2d952`, VERSION 0.10.0)
Backlog: G-5 (`llm/features/BACKLOG.md`)

## Purpose

This adds a security role that participates in design, plus a baseline any
adopting repo can answer and the checker can verify. The baseline must work
for a paper repo as well as a product. The design closes SSDF PW.1 ("design
software to meet security requirements"). The standards pilot coded PW.1 at
depth 1, MENTIONED, with the rationale "Security design is reviewable but
not required" (`docs/research/standards-benchmark/coding-CL.csv`, row
`SSDF-PW.1`). It also covers the checkable part of the G-5 candidate list:
Scorecard Token-Permissions, Dangerous-Workflow, Pinned-Dependencies,
Security-Policy and Dependency-Update-Tool, and SSDF PO.1, PS.2 and RV.1 in
part.

## Why this is held

The role must be authored in canonical form, not as another Claude-coupled
charter (`llm/specs/2026-10-01-harness-independence-audit.md` §Agent
definitions mix semantics with runtime metadata). The canonical agent schema
is being defined in `djjay0131/agentic-protocol` Phase 1–2 by a sibling
session. When this branch was cut, that repo held only its initial commit
(`a81aed4`), and no `agent.schema.json` existed.

The role is therefore authored to the shape that session was briefed with:
`purpose`, `inputs`, `outputs`, `required_capabilities`, `prohibitions`,
`independence_requirements`, `governance_gates`, `evidence_obligations`.
It names no model, no tool allowlist, and no permission syntax. The PR
waits until the schema lands and the role validates against it.

## The design

The role is a **design participant**, not a reviewer with a checklist and
not a gatekeeper. The existing charters already split authority. The Chief
Architect owns design authority and issues contracts. The Chief Reviewer
reviews designs, ADRs and requirements before implementation and reviews
implementation after. The security role fits between them and takes neither
job.

| Phase | Who | Produces |
|---|---|---|
| Design | Chief Security Architect, with the Chief Architect | Surface classification, trust boundaries, threat model, abuse cases, security verification criteria, residual-risk statement |
| Implementation | Implementer | Code, plus tests derived from the verification criteria |
| Verification | Chief Reviewer | Conformance to the threat model; each deviation documented and vetted, not silently absorbed |
| Risk decision | Risk owner (a named human) | Accept or reject each residual risk |

The verification criteria are written upstream and travel in the
implementer's bounded contract. The reviewer checks that the proof exists
and matches the criteria. The reviewer does not write the criteria; doing
so would make it the author of what it verifies.

## Deliverables and where they live

| Deliverable | File |
|---|---|
| 1. Canonical role | `llm/constitution/roles/chief-security-architect.role.json` |
| 2a. Layer 1, Security Baseline section | `llm/governance/governance-delta-template.md` §Security Baseline |
| 2b. Layer 2, five checks | `plugin/scripts/governance-checks.mjs` `--security`; tests in `governance-checks.test.mjs`; documented in `plugin/scripts/README.md` §Checks 7–11 |
| 2c. Layer 3, security-relevant surface | `llm/governance/governance-levels.md` §Security-Relevant Surface |
| 3. Gate extensions | `plugin/agents/chief-reviewer.md` §Security Review; `llm/governance/review-checklist.md` §Security Review; `plugin/agents/chief-architect.md` Core Rules; `plugin/agents/repository-steward.md` escalation 12; `llm/governance/governance-levels.md` §Security Baseline Changes; `llm/governance/definition-of-done.md` Design Work and Implementation Work |

## Decisions and reasons

### Role

1. **Name: Chief Security Architect, not Officer.** "Officer" reads as
   compliance sign-off, while "Architect" says the work happens at design
   time, which is the point of the role.
2. **Format: JSON, at `llm/constitution/roles/`.** The schema is
   `agent.schema.json`, so a JSON instance validates with no conversion and
   no YAML dependency. A role definition is a charter, and charters are
   control plane (`CLAUDE.md` canonical destinations: `llm/constitution/`).
   That path is also already hard-denied from L0 by the checker
   (`${CONSTITUTION_REL}/**`). The harness audit's proposed top-level
   `agents/` directory is explicitly undecided ("Exact folder names should be
   decided during planning"). If agentic-protocol fixes a location, the
   file moves; the content does not change.
3. **Only the eight schema fields plus `id` and `name`.** An extra key such
   as `optional_capabilities` or `status` could fail an
   `additionalProperties: false` schema, so they stay out. The optional
   capabilities are recorded here instead: `web.search`, `web.fetch`,
   `agents.delegate`. Draft status is carried by this document and the
   branch, not the instance.
4. **Assumed value shapes.** Capabilities and prohibitions are string
   arrays. Inputs, outputs, gates and evidence obligations are arrays of
   objects with an `id`. If the schema wants plain strings, the conversion
   is mechanical and loses nothing.
5. **Required capabilities:** `filesystem.read`, `filesystem.write` (it
   writes threat models into design documents), `execution.command` (it
   runs the `--security` checks), `scm.inspect`,
   `verification.independent_review`, `human.request_decision`. The last
   two are the ones the brief requires. `independent_review` describes the
   role's own act: a security reading of a design by a session that did
   not author it.
6. **Prohibitions put residual-risk acceptance first.** Accepting risk is a
   human decision, owned by the risk owner the delta declares, and is
   requested through `human.request_decision`. The role may not implement
   what it threat-modelled, verify conformance to its own criteria, approve
   or merge anything, override design authority, or edit the Security
   Baseline without the risk owner.
7. **It does not veto designs.** A security disagreement with the Chief
   Architect is recorded in the design document and escalated to the human
   owner. A veto would make it a gate, which the design rules out.
8. **No Claude adapter charter (`plugin/agents/chief-security-architect.md`)
   on this branch.** Writing one would be "another Claude-coupled charter",
   the thing this branch is held to avoid. The adapter is generated from
   the canonical role once the adapter model exists (harness audit,
   migration boundaries 3 and 6). Until then the role cannot be invoked as a
   Claude subagent, and that is accepted.

### Layer 1: the Security Baseline section

9. **A `| Field | Answer |` table.** The table makes each field
   addressable for the checker. It matches the field-table convention that
   agentic-research's `upgrade.mjs` already merges by (`isFieldTable`), so a
   composed repo's tooling does not need to learn a second shape.
10. **Eleven rows.** The brief's "dependency policy (lockfile required, update
    tool, patch SLA by severity)" is split into three rows, because
    `security.deps` needs to read the first two separately.
11. **"not applicable, because <reason>" is a valid answer; a bare "n/a" is
    not.** The reason is the answer, and it is what makes an exclusion
    reviewable. Without that reason, a paper repo would face a choice
    between lying and failing.
12. **The risk owner can never be "not applicable" and must not be an agent,
    role or team.** Somebody owns the risk even in a paper repo. The checker
    cannot prove that a name belongs to a person. It rejects the obvious
    non-persons: claude, agent, ai, bot, chief-*, steward, team, committee.
13. **`Exclusions: none` is complete on its own.** "No exclusions" needs no
    reason.
14. **Machine-readable prefixes only where a check depends on them.** "Lockfile
    required" must start with `yes`. "Vulnerability intake" must start with
    `external` or `internal`. "Update tool" names dependabot or renovate or
    gives a config path in backticks. "Threat model" gives a path in
    backticks or "none, because". Everything else is free text.
15. **The section sits after Platform Enforcement Reality.** Both declare
    facts about controls that are in force, so they belong next to each
    other.

### Layer 2: the checks

16. **Working tree and local git only.** There is no network access, no CVE
    feed and no advisory database, as the brief specifies, for the v0.6.0
    reason: a check that silently passes when it cannot reach its facts is
    worse than no check. Every result below is decidable offline, so it
    means the same thing on a laptop, in CI, and on a fork.
17. **`--security` is additive, like `--layout` and `--l0`.** The default
    three checks still run.
18. **Workflows and secrets run regardless of the delta.** A write-all token
    or a committed private key is a defect in a paper repo too. Delta,
    policy and deps read the delta and SKIP when they cannot read the fact
    they depend on, naming the reason.
19. **SKIP, never PASS, when nothing was verified.** Examples are no
    workflows, no delta, intake not external, or nothing required. This
    follows the house rule in `checkLayout`. A SKIP does not fail the run.
20. **security.workflows, the permissions rule.** Every workflow must have a
    top-level `permissions:` block or one on every job. `write-all` is
    rejected anywhere. A write scope at top level is rejected, because it
    reaches every job, so writes belong on the job that needs them. This
    matches Scorecard Token-Permissions. `read-all` and `{}` are accepted.
21. **security.workflows, pull_request_target.** The check flags a `ref:`
    that names the PR head, and a `git checkout|fetch|switch|pull` or
    `gh pr checkout` of it, including inside `run:` scripts. An unsafe
    checkout is as often a shell line as a `with: ref:`. A
    `pull_request_target` workflow that never checks out the head (a
    labeler) is not flagged for head checkout. `workflow_run`
    artifact-poisoning is out of scope for this pass, because no
    high-confidence local signal exists for it.
22. **security.workflows, pinning, with first-party actions exempt.** The
    brief says "third-party actions pinned to a commit SHA". `actions/*` and
    `github/*` are GitHub's own. GitHub already runs the runner, so pinning
    them narrows no trust boundary. Every other owner must use a full
    40-character SHA, and `docker://` needs an `@sha256:` digest. Local
    `./` actions are exempt, and local composite actions under `.github/`
    are pin-checked too. This is weaker than Scorecard's Pinned-Dependencies
    (which pins everything) on purpose. Tightening it is one constant
    (`FIRST_PARTY_ACTION_OWNERS`) if the owner decides otherwise.
23. **security.workflows reads YAML with a small indentation reader.** It
    uses no YAML library because the checker is dependency-free. Comments
    are stripped and block scalars (`run: |`) are not read as keys, so a
    script that prints "uses: x@v1" cannot false-positive. A test pins this.
24. **security.secrets uses high-confidence, vendor-prefixed patterns only.**
    It does no generic entropy detection, which is the false-positive engine
    that teaches people to ignore a scanner. The matched value is never
    printed, because the output goes to CI logs. `EXAMPLE` keys (the AWS
    documentation key) are ignored. A per-line `security: allow-secret`
    marker exempts a line. The exemption appears in the diff, so suppression
    is a reviewable decision. Binaries are skipped. A text file over 5 MiB
    is reported as unscanned rather than passed. This is a floor every repo
    can run offline, not a replacement for a scanning service.
25. **security.deps only flags manifests that declare dependencies.** A
    `pyproject.toml` that only configures a linter, a `go.mod` with no
    `require`, or a `package.json` with only scripts needs no lockfile.
    Flagging those would train people to ignore the check. A lockfile in
    an ancestor directory satisfies nested manifests (npm, pnpm, yarn and
    Cargo workspaces). Only tracked lockfiles count, because the point is
    reproducibility from the commit. `requirements.txt` is not treated as a
    manifest, since it is its own pin list.
26. **security.deps finds the update-tool config from the delta.** A
    backticked path is checked exactly. Otherwise dependabot maps to
    `.github/dependabot.y{a,}ml` and renovate to its documented config
    locations, including a `renovate` key in the root `package.json`.
27. **security.delta reads the delta from the working tree, not the base.** A
    PR could weaken its own baseline, for example by flipping "Lockfile
    required" to not applicable. That is caught by classification, not by
    the checker: every Security Baseline change is L2+ and needs the risk
    owner's approval (decision 30). Reading the base, as `--l0` does, would
    make a PR that legitimately adds the section fail until it merges.
28. **Order of checks: workflows first.** It is the highest-value check,
    because its findings are directly exploitable.

### Layer 3: the surface

29. **The nine categories are defined once, in `governance-levels.md`.** They
    determine classification, so they live in the classification source of
    truth. Everything else cites them. OWASP belongs here as the list that
    decides when security evidence is **required**, not as "follow the Top
    10", which nobody can verify. Unclear means touched, which applies the
    conservative default to the surface. A change that touches the surface
    is never L0.

### Gate extensions (no new gate)

30. **The Security Baseline classification rule lives in
    `governance-levels.md` §Security Baseline Changes. The steward cites it.**
    The brief attaches the rule to the repository-steward. Classification
    policy, however, is stated once, in `governance-levels.md` ("Other
    documents cite this one; they must not restate this policy"), so the
    rule is stated there and the steward charter gets escalation trigger 12
    citing it. The rule is "L2 or above" rather than the L1 that ordinary
    delta changes get, because changing which security controls are in force
    is L2 ("security controls"). The section also covers a change of risk
    owner, which needs both the outgoing and the incoming owner's approval,
    and the case where the risk owner and the project owner are the same
    person, where one approval suffices.
31. **The Chief Reviewer's criteria went into `review-checklist.md`; the
    charter cites them.** The charter forbids a private question list ("Do
    not maintain a private question list; propose changes to that
    checklist"). The phrase "implications are considered" appeared twice in
    the checklist (Architecture and Implementation Review), and both
    instances now point to the new §Security Review. Privacy keeps its own
    line, because privacy as a separate concern is out of scope and is left
    exactly as it was. The new charter section, "Security Review", states
    the duty and the boundary: verify, never author criteria, never accept
    risk.
32. **Chief Reviewer frontmatter untouched.** The tools are still `Read, Glob,
    Grep, Bash, WebSearch, Agent`, write and edit are still disallowed, and
    the description still ends "does not implement". The write prohibition
    is what carries its independence. If criteria are missing, the
    reviewer asks the design side for them.
33. **The threat model's minimum content lives in `definition-of-done.md`
    §Design Work.** "A threat model, not a heading" needs a definition of
    what a threat model must contain, and the DoD is the completeness source
    of truth. That required one added line in Design Work beyond the brief's
    line-71 split. The Chief Architect charter cites it rather than restating
    it.
34. **DoD line 71 is split as specified.** "Tests or validation steps are
    included" stays. A conditional line follows: "only when the change
    touches the security-relevant surface: security verification evidence is
    recorded", with evidence defined as the test or check that proves each
    criterion, plus every deviation with its vetting. Line 73 ("Data/
    security/privacy impacts are documented") is left as it was. It still
    reads true, and editing privacy is out of scope.
35. **The Chief Architect gets a rule, a quality question and a forbidden
    item.** The rule is that a design touching the surface contains a threat
    model produced with the Chief Security Architect, with the criteria in
    the implementer's contract. The quality question asks which categories
    are touched. The forbidden item is implementation starting with no
    threat model. Its design authority is unchanged.

## Sequencing note for the standards-completeness study

The standards-completeness study (issue #32,
`llm/specs/2026-11-09-standards-completeness-study-design.md`) codes canon
pinned to commit **`01c7d69`** (v0.9.1). Every row of
`docs/research/standards-benchmark/coding-CL.csv` carries
`01c7d6971b4362bd3ba4df18bf66186046a140c2`. Moving `main`, including merging
this branch, does not invalidate that coding. The method section should
say that it describes canon at `01c7d69`, and that SSDF PW.1 was coded
depth 1 there, before this design existed. A later re-coding against a
post-merge commit would be a separate measurement. G-5 remains a
*candidate* in the backlog until the two-coder study reports. This branch
proceeds ahead of that confirmation by the owner's direction, and the
backlog row records it as a held draft.

## Findings while building

- **Canon's own `ci.yml` fails `security.workflows`.** It has no
  `permissions:` block, so the `governance-checks` job gets the repository
  default token scope. The reusable gate workflow already declares
  `contents: read`. Fixing `ci.yml` is a one-line change. It is not made on
  this branch, because changing canon's CI behavior is its own L2 decision.
- **Canon's own delta has no Security Baseline.** Adding one means naming
  canon's risk owner, a decision for the owner and not for this branch. So
  `--security` is not wired into canon's CI here, and wiring it is a
  follow-up.
- `actions/checkout@v4` and `actions/setup-node@v4` are tag-pinned. Under
  decision 22 they pass as first-party.

## Out of scope (not started)

G-6 measurement, G-7 risk register, G-9 release governance, G-10 incident
response, privacy and data governance as a separate concern, any new agent
besides this role, and any change to harness coupling (owned by the sibling
session). `establish` and `audit` are also not taught to install or run the
baseline yet; that follows once the PR is accepted.

## Blocked on `agent.schema.json`

1. Validating `chief-security-architect.role.json` against the schema, and
   fixing field shapes (decision 4) and its location (decision 2) to match.
2. Opening the PR. This branch is pushed for durability only.
3. Generating the Claude adapter charter from the canonical role (decision
   8). That also depends on the adapter work.

Layers 1–3 and the gate extensions do not depend on the schema. They are
held only so that the whole security baseline lands in one reviewable PR
together with the role.

## Validation

- `node plugin/scripts/governance-checks.test.mjs`: 57 passed, 13
  pre-existing and 44 new. Every security check has pass and fail fixtures,
  and a full product-repo fixture and a full paper-repo fixture pass end to
  end.
- `node plugin/scripts/governance-checks.mjs --layout` on this branch passes.
- `node plugin/scripts/governance-checks.mjs --security` on this branch
  reports the two findings above, as expected.

## Open questions for the owner

1. Should first-party actions also be SHA-pinned (Scorecard-strict)? The
   change is one constant.
2. Who is canon's own risk owner, so that canon can carry its own Security
   Baseline and run `--security` in CI?
3. When agentic-protocol fixes a location for canonical roles, should
   `llm/constitution/roles/` move to it, or be declared as a layout slot?
