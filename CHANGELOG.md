# Changelog

## 0.11.0 — 2026-12-11

### The approval rule bound nobody, because it bound everybody
GitHub's built-in required-approval rule applies to every pull request, and
GitHub forbids approving your own. Every agent session opens pull requests under
the owner's account, so one required approval meant the owner could not merge his
own or his agents' work. The rule was turned off — approvals 0, code-owner review
off — and after that no approval bound anyone, including student collaborators.
Turning it back on deadlocks the owner; leaving it off trusts everyone.

v0.11 replaces it with a second required status, `owner-approval`, computed by
trusted code on the default branch:

- **Owner-authored pull requests pass.** The rule is a pure function in
  `plugin/scripts/gate/owner-approval.mjs`; the status description says
  `authored by owner`.
- **Everyone else needs the owner's approval of the current head.** Take the
  owner's reviews in submitted order, ignore `COMMENTED` and `DISMISSED`, and
  accept the latest only when it is `APPROVED` and its `commit_id` equals the
  head SHA. A later `CHANGES_REQUESTED` cancels an approval; a new commit drops
  it back to failure.
- **Drafts are evaluated the same way**, because a draft is still a pull
  request.

### The evaluator runs only from code the pull request cannot rewrite
A `pull_request` or `pull_request_review` workflow runs the pull request's own
copy, so a contributor could rewrite the evaluator. The evaluator therefore runs
only from `pull_request_target`, `workflow_run`, and `schedule` — triggers GitHub
loads from the default branch. It never checks out, builds or runs pull request
code; it reads only API data. A separate `pull_request_review` workflow does
nothing except exist and succeed (`permissions: {}`, no token access), and the
evaluator listens to it through `workflow_run`. On `workflow_run` and a 6-hour
`schedule` it re-evaluates every open pull request, so it never depends on the
signal run carrying a number.

### A status, not a job name
`pull_request_target` runs against the base commit, so its job name does not
describe the pull request head. The evaluator posts a commit status with the
Statuses API on the head SHA at context `owner-approval`, success or failure,
with a one-line reason. The evaluator job itself succeeds whenever it ran
correctly; the status is the signal. `gate protect` requires both the gate check
run and `owner-approval`. For `owner-approval` the ordering check is different:
that status is posted on pull-request heads, so `protect` refuses, changing
nothing, until both caller workflows exist on the default branch.

### Ownership changes are visible, not a separate bypass
If a non-owner pull request touches `.github/` or any owned control-plane path,
the description says so, and the status is failure until the owner approves the
current head — the same rule as any other change. No extra bypass was added.

### Built-in approvals stay off, on purpose
`gate-spec.json` now defaults to 0 required approving reviews and code-owner
review off, with the reason recorded. `verify` reports that 0 is the expected
count while `ownerApproval` is enabled. Every other protection piece is
unchanged: pull request required, stale approvals dismissed, conversation
resolution, force pushes and deletions blocked, admin enforcement off by
default, and `delete_branch_on_merge`.

### What this does not prevent
A collaborator with write access can push a branch containing their own workflow
that posts a forged `owner-approval` status with that run's token. This design
does not prevent deliberate forgery by a write collaborator. It prevents the
accidental and agent-driven paths and makes forgery visible. Full prevention
needs either required code-owner review on `.github/` with a separate identity
for agents, or a GitHub App as the only allowed status source. That residual risk
is stated in `llm/specs/2026-12-11-owner-approval-design.md`.

### Tests, no network, and a mutation
`plugin/scripts/gate/owner-approval.test.mjs` covers the pure rule (owner
authored, no reviews, approval on head, approval on an older commit, a later
change request, an ignored comment after approval, a dismissed approval, and a
non-owner approval), the tamper description, the exact status payload, the
re-evaluate-all path posting one status per open pull request, both generated
callers and idempotency, and the workflow safety checks: no pull request
checkout, no `refs/pull` or `head_ref`, and no input or event interpolation into
a run script. `gate.test.mjs` gains the two required contexts, the missing-caller
refusal, and the missing-`owner-approval` verify failure. A mutation that accepts
any approval regardless of `commit_id` makes the suite fail; it was reverted
before the release.

## 0.10.0 — 2026-12-02

### The gate was advisory because nothing required it
v0.9.1 named the gap (backlog G-2): `establish` wired the governance check into
CI and never made it a required status check, so a red PR merged anyway. v0.10
ships the installer, a reusable workflow, and a verifier.

- **`plugin/scripts/gate/gate.mjs`** has four commands: `plan` (read-only
  preview), `files` (caller workflow and managed CODEOWNERS block), `protect`
  (branch protection and `delete_branch_on_merge`, then verify), and `verify`
  (live settings compared to the spec, PASS/FAIL per piece).
- **`gate-spec.json`** is platform-neutral. Owned paths come from the delta,
  never hardcoded: every declared control-plane slot plus the delta,
  `.github/`, `AGENTS.md`, and `CLAUDE.md`; the artifacts slot is data plane
  and excluded. Admin enforcement stays off by default because all agent
  sessions use the owner's token and the owner cannot approve his own PRs.
- **The reusable workflow** checks out the caller (`fetch-depth: 0`), checks out
  canon at a full commit SHA, fails the pin check when the caller delta's
  `Governance:` major.minor disagrees with canon's `VERSION`, and runs the
  canonical checker. Its check run, `governance-gate / governance-gate`, is the
  required context.
- **`establish` installs in two phases** — `files` inside the upgrade PR and
  `protect` after it merges, with one user approval per repo. A repo records a
  version as installed only after `verify` passes.

### Workflow first, required check second — enforced, not documented
The v0.9.1 entry recorded the ordering trap. `protect` now refuses unless the
required context has already reported on the default-branch head. Requiring it
earlier makes GitHub treat it as permanently pending and blocks every merge,
including the one that would fix it.

### A 403 is a failure, not a quiet SKIP
`verify` reads the live settings back. A 403 is `FAIL — platform cannot
enforce` and a 404 is `FAIL — not protected`; neither prints a passing SKIP.
GitLab and Azure DevOps exit non-zero with `driver not implemented` rather than
falling back to a weaker check.

### Tests that never touch a real repository
`plugin/scripts/gate/gate.test.mjs` runs the real CLI against a fake `gh`
injected through `GATE_GH` and scratch git repos. The suite covers the
read-only plan, the idempotent files writer, non-default owned paths, the
protect refusal and payload, dry-run, the 403/404 verify failures, single-piece
drift, the unimplemented platforms, and the 40-character SHA pin. It is wired
into `.github/workflows/ci.yml`.

### Review fixes before merge
An independent review found four defects, fixed here before merge. A fifth was
found only by a live run once the gate was installed on a real repository.

- **The required context was wrong.** A job inside a reusable workflow reports
  as `caller job / called job`, so the real name is
  `governance-gate / governance-gate`, not the bare `governance-gate`. The spec
  now records `callerJob` and `calledJob`, the caller workflow names its job
  from `callerJob`, and `protect` matches the check-run name exactly and lists
  what did report when it refuses. The fake `gh` hid this defect because it
  reports whatever name the test supplies. **The check-run name is now
  confirmed by a live run**: baseball-ai pull request 86 reported
  `governance-gate / governance-gate`.
- **A stricter repo now passes `verify`.** Admin enforcement is off in the spec,
  but a repo that turns it on is stricter and must pass. Only a spec that
  demands admin enforcement may fail a repo without it.
- **The reusable workflow no longer hardcodes the delta path.** It takes a
  `delta-path` input, defaults to `llm/governance/governance-delta.md`, uses it
  in the pin check, and passes it to `governance-checks.mjs` as `--delta`; the
  caller passes it from `--delta`.
- **CODEOWNERS owner is configurable.** `gate files --owner` accepts a name,
  `@name`, or `org/team`; the default stays the repo owner.
- **Canon could not be checked out outside the workspace.** The reusable
  workflow fetched canon with `actions/checkout` and
  `path: ${{ runner.temp }}/agentic-governance`. `actions/checkout` refuses any
  path outside the caller workspace, so the gate job failed in seven seconds on
  baseball-ai pull request 86 with `Repository path ... is not under ...`. The
  workflow now fetches canon with plain `git` (`init`, `remote add`,
  `fetch --depth 1 origin <sha>`, `checkout FETCH_HEAD`) into the runner temp
  directory, and validates that `canon-ref` is exactly 40 hex characters before
  any git call. Inputs reach the scripts only through environment variables,
  never interposed directly into a run block. **This defect was found only by
  that live run, because nothing in the test suite executes the workflow.** The
  gate tests now read the reusable workflow text and fail if a checkout leaves
  the workspace, a run script interpolates an input, or the canon fetch stops
  using the `canon-ref` input.

## 0.9.1 — 2026-09-18

### `audit` check 6 passed repos that ran no checks at all
It asked whether the declared governance check command *worked* — and the
auditor satisfied that by running the command itself during the audit. Whether
**anything ran it automatically** was never asked. So a repo with no
`.github/workflows/` directory passed a check about its governance checks.

Found by running `/governance:audit` end to end for the first time since it
gained checks 8 and 11. `mats-12-application` passed check 6 with zero CI, and
its own history showed the cost: **9 of its last 15 commits went directly to
`main`**, bypassing the Issue → branch → PR flow its delta declares. A rule
nothing enforced was duly ignored — not carelessness, just the absence of a
mechanism.

Check 6 now asks three questions and names the middle one as the one that
matters: is a command declared, **does anything run it automatically**, and
does it pass. (b) is reported as **blocking** where the delta claims the flow
is enforced, since that claim is false without automation. The check must read
the workflow and confirm it invokes the declared command, not infer enforcement
from the existence of a `.github/` directory.

It also now reports separately whether the check is a *required status check* —
running is not blocking, which is the next gap up (backlog G-2) — and records
the ordering trap: requiring a context before its workflow has ever reported
makes GitHub treat it as permanently pending and blocks every merge, including
the one that would fix it. Workflow first, required-check second, always.

**`home-network` is the remaining live instance**: no CI, so nothing runs its
declared command.

## 0.9.0 — 2026-09-16

### Branch cleanup was asserted three times and implemented nowhere
The PR lifecycle table has always ended with *"Branch deleted post-merge"*,
`governance-levels.md` classifies branch cleanup as L0 category 13, and the
fast track tells the steward to pass `--delete-branch`. Nothing set
`delete_branch_on_merge`, nothing checked it, and **all ten repos in this
portfolio had it off** — so the lifecycle's closing clause depended entirely on
whoever merged remembering a flag. Fifteen merged branches had accumulated.

- **`branch-protection.md` gains §Branch Cleanup.** `delete_branch_on_merge:
  true` is now the stated default, with the reasoning: a rule enforced by memory
  is a rule that decays.
- **`establish` sets it** at the protection step. It is a *repository* setting
  rather than branch protection, so it works on every plan — including the
  private-repo-on-a-free-plan case where the protection call 403s. That case is
  real here, so the distinction matters.
- **`audit` gains check 8, stale branches.** Report only; deletion stays the
  owner's call, and a skill that audits is not a skill that mutates.

### The squash trap, written down
A squash-merged branch **always looks unmerged**: the squash commit on the
default branch is none of the branch's commits, so `git branch --merged` omits
it and the compare API reports `diverged, ahead=N`. Reading `ahead=N` as "holds
unique work" is what makes a cleanup look risky and stalls it — I nearly
reported a dozen safe branches as unsafe on exactly that mistake.

The discriminator is the pull request, and the policy table says so: merged PR →
delete; open PR → keep; **PR closed unmerged → keep, the branch is the only
copy**; **no PR at all → never delete**, because that destroys the only copy of
work no review ever saw. Those last two rows are why this cannot be a blind
sweep, and why the check reports instead of acting.

### Why the checker does not enforce it
`governance-checks.mjs` reads the working tree and local git only. Branch, PR and
repository-settings state are remote facts behind the API, and a check that
silently passed when it could not reach them would be the v0.6.0 defect again.
Stated in canon rather than left as an unexplained gap.

## 0.8.3 — 2026-09-10

### Two version pins that could not stop going stale
v0.5.1 fixed the delta template's pin line, which read `v0.2` and had been
handing every new adopter a three-version-stale pin. Eight releases later it read
`v0.5` and was stale again — because the fix was to **bump a hardcoded number**,
which guarantees a repeat.

It is now a placeholder that cannot rot: `v[canon's current minor — read it from
canon's VERSION, do not copy a number from this template]`. `establish` already
reads `VERSION` at step 1, so it can fill it correctly; nothing parses this line
mechanically (`audit` compares it to `VERSION` by reading), so the shape is free
to change.

This repository's **own** delta had the same defect from the other direction: it
pinned itself at `v0.5` while `VERSION` said `0.8.2`. A repo that is canon has no
external version to pin, so the line now points at `VERSION` instead of copying
it. Same principle as §Canon Location in v0.7.0 — the value lives in one place or
it drifts.

Found during the final portfolio verification sweep, where canon was the only
repo whose declared pin disagreed with reality.

## 0.8.2 — 2026-09-10

### Declaring a marketplace is not installing it
v0.7.0 added `establish` step 8 to fix the `/governance:*` skills being
unreachable in eight of nine repos, and v0.8.1 documented the same registration
in the README. Both treated **writing `.claude/settings.json` as completing the
install.** It does not.

Claude Code fetches and trusts a newly declared marketplace on a later session,
and that requires the human to accept it — there is no non-interactive path
(`claude plugin` offers `enable`, `disable` and `details` for *already-installed*
plugins only). Until the accept happens the declaration is inert:

    ~/.claude/plugins/known_marketplaces.json      → ["claude-plugins-official"]
    ~/.claude/plugins/marketplaces/agentic-governance → does not exist

Measured across this portfolio **after** all eight repos had been deployed:
every one carried the declaration, and the marketplace had never been fetched.
So the headline fix of v0.7.0 was necessary and not sufficient, and the release
notes overstated it.

Step 8 now says so, and instructs the skill to **report the accept step as a
required human follow-up rather than claim the skills are available.** The README
names the two paths to check when the skills seem missing.

Found by an agent that was told to delete six vendored canon copies in
`mats-12-application` because they "shadow the installed plugin". It verified
first, found the plugin was not installed at all, and **refused** — deleting them
would have removed the repo's only governance capability. It also disproved the
shadowing mechanism outright: plugin skills are namespaced (`governance:establish`)
and the vendored copies are not (`governance-establish`), so the two coexist and
neither is suppressed. The real hazard is narrower and still worth fixing — an
*unqualified* reference resolves to the stale vendored copy, and unqualified is
exactly how that repo's own prose names them.

## 0.8.1 — 2026-09-10

### The README told you to run a skill it never told you to install
§Adopting a Project opened with *"Run `/governance:establish` in the target
repo"* and said nothing about registering the plugin — so for a first-time
adopter the very first instruction refers to a command that does not exist yet.
The first adoption is a chicken-and-egg: the skill that installs the plugin
registration is the one the registration makes available.

The section now leads with the marketplace JSON, by git URL, and carries the two
traps found while deploying v0.7: merge into an existing settings file rather
than replacing it, and check `.gitignore` first — a repo that ignores `.claude/`
gets a registration valid on one machine and nobody else.

Still pointer-first. The procedure is not restated; `establish` remains the only
copy.

## 0.8.0 — 2026-09-10

### `--layout` now checks the direction that catches drift
From the day it shipped, `--layout` verified **declared → exists**: every path a
delta binds must be present. It never verified the inverse. So a repo could hold
control-plane content in a canonical slot directory it had never declared and be
told `PASS` — the exact drift ADR-0001 exists to catch, invisible to the check
written to catch it.

`agentic-kg` was doing it. `llm/plans/` held a file, while its delta asserted:

> Not declared: constitution, spec and plans directories — this repo has no such
> content

A false statement in a governance delta, and 4 of 4 passing over it.

`--layout` now also verifies **exists → declared**: if a canonical slot's default
path exists and holds Markdown, that slot must be declared.

Two exclusions, both deliberate:

- **`artifacts`.** Its default (`docs/`) exists in nearly every repo for
  unrelated reasons — a published site, a Jekyll build — and the slot already has
  a safe canonical default the drift scan uses. The violation worth failing on is
  control-plane content in an undeclared *control-plane* slot.
- **A repo with no delta at all.** That is already a graded SKIP (v0.6.0);
  listing eight per-slot failures instead would undo that design. A repo that
  declares nothing has one problem, not eight.

A directory with no canonical slot is never flagged — canon documents such paths
(`llm/session_notes/`, `llm/construction/`) as deliberately outside the slot
table, and they remain legitimate.

Verified against all nine repos before shipping: it fails `agentic-kg` on the real
violation and produces **zero** findings in the other eight. Three regression
tests pin it, including both exclusions — the first draft of this check broke two
existing tests by flagging undeclared `artifacts` and by turning the no-delta SKIP
into a hard failure, which is how the exclusions were found.

## 0.7.2 — 2026-09-10

### `establish` step 8 could register the plugin for nobody
v0.7.0 added step 8 so the `/governance:*` skills would actually be reachable in
an adopting repo. It wrote `.claude/settings.json` without checking whether
`.claude/` is tracked — and `baseball-ai` ignored it outright as "local
workspace artifacts". Writing there registers the plugin **for one machine and
nobody else**, while the step reports success: a per-machine file masquerading
as repository configuration.

Step 8 now runs `git check-ignore -v .claude/settings.json` first and refuses to
write an ignored file. Either the ignore rule is narrowed so the settings file
is tracked, or registration moves to user level and the choice is recorded in
§Canon Location.

The narrowing is less obvious than it looks, so the skill spells it out: a bare
`.claude/` makes git refuse to *descend into the directory*, so `!.claude/…`
alone cannot rescue it — the pattern must be `.claude/*` plus
`!.claude/settings.json`.

Found by the agent deploying v0.7.0 to `baseball-ai`, which hit this and fixed
it there. Three releases in a row have now been triggered by deployment rather
than review — v0.6.0, v0.7.1 and this one.

## 0.7.1 — 2026-09-10

### `.claude/` joins the tool-contract exemption class
The class is declared **closed** in three places — `project-operating-system.md`
§Repository Areas, this repo's `CLAUDE.md`, and the routing rule `establish`
writes into every adopting repo — and `.claude/` was in none of them, though
`.claude-plugin/` was. Every adopting repo already had a `.claude/` tree, and
v0.7.0 made it worse: step 8 now *writes* `.claude/settings.json`, so the
package's own tool wrote into a directory its own closed class excluded.

Two agents flagged it independently while deploying v0.7.0, from different
repos. Added to all three statements at once, because a closed class stated
three times is three things to keep in sync.

### The check command must not expand the canon path
v0.7.0 gave the delta a single `Canon checkout` declaration so the
machine-specific path appears in **one** place per repo. The template then
described the plain-shell fallback as
`node <canon checkout>/plugin/scripts/...` — ambiguous enough that a deploying
agent reasonably wrote the *expanded* literal, putting the machine path in a
second place twenty lines below the first. Being nearby does not make a copy one
place.

The template now says to reference the declaration and not to expand it, with
the reason and a `grep -c` check that the count is 1. The two repos deployed
before this correction (`agentic-kgcs`, `agentic-kgis`) carry the expanded form
and are swept separately.

## 0.7.0 — 2026-09-10

### The package stopped hardcoding its own location
This package's second principle is **declared, not hardcoded**: canon prescribes
the shape, each repo binds paths in its delta, nothing downstream hardcodes a
path. It then hardcoded `~/code/agentic-governance` into thirteen places across
seven files, and `establish` wrote that literal into every repo it onboarded —
the routing rule in `CLAUDE.md`, and the delta's own check command.

On the machine this portfolio lives on, that path resolved **only because of a
symlink** (`~/code -> /mnt/c/code`) created by hand on 2026-08-21. Remove the
symlink and every canon citation in all eight adopting repos goes dead at once.

Two mechanisms replace it, because the two audiences differ:

- **Inside the plugin** — skills, agent charters, `scripts/README.md` — canon is
  now `${CLAUDE_PLUGIN_ROOT}/..`. The plugin ships from inside the canonical
  repo, so that resolves wherever it is installed, on any machine, with no
  declaration at all. `migrate` already did this for `VERSION`; nothing else had
  adopted it.
- **Written into an adopting repo** — `CLAUDE.md`, `AGENTS.md`, the recorded
  check command — cannot use an environment variable: they are static prose read
  when the plugin may not be loaded. These now cite canon by **repo-relative
  path**, resolved against a single declared `Canon checkout`, with the GitHub
  URL alongside so a human can always follow the reference.

### New: `## Canon Location` in the delta
Declares the canon checkout, the canon repository URL, and where the plugin is
registered. One machine-specific value per repo, in one place, instead of a
literal repeated through the routing rule and the check command.

**Deliberately not verified by `--layout`.** A canon checkout is
environment-specific — CI fetches canon into a runner temp directory and has no
such path, so asserting it would fail every CI run for a repo whose local
declaration is perfectly correct. Stated in the template rather than left as an
unexplained gap, since v0.6.0 was about checks that claim more than they verify.

### New in `establish`: register the plugin (step 8)
Writing the routing rule never made the skills reachable. A survey of the nine
repos found the marketplace registered in **one**; another had a
`.claude/settings.json` that registered other marketplaces and omitted this one;
seven had no file at all, and there was no user-level registration either. So
`/governance:establish`, `/governance:audit` and `/governance:migrate` were
uninvokable almost everywhere — this session's own agents reached them by
reading the SKILL.md files directly by path.

Registration is **by git URL, never by local path**, and **merges** into an
existing `.claude/settings.json` rather than replacing it: those files normally
carry other marketplaces and a populated `enabledPlugins`, and clobbering one
would silently disable the user's other plugins.

Steps 8–12 renumber to 9–13.

## 0.6.1 — 2026-09-10

### The checker printed "fatal:" on passing runs
`existsInBase` probes the base with `git cat-file -e` and handles the miss —
that is how it asks "did this file exist before?". But `execFileSync` both
captures stderr on the thrown error *and* inherits it to the parent, so every
file absent from the base leaked a bare
`fatal: Not a valid object name <base>:<file>` into the log. One adopting repo
was emitting roughly twenty of them on a **green** run.

The helper now pipes stderr. The text is still on `e.stderr` for real
diagnostics; it simply stops printing for predictable, handled probes. A check
that cries "fatal" while passing teaches people to stop reading its output,
which is a slower version of the same failure as passing while verifying
nothing.

Found by the agent onboarding `baseball-ai`, which had silenced it in that
repo's hand-rolled checker copy and could not fix it upstream from there.

### §Related Repos: `baseball-ai` is no longer un-onboarded
It adopted governance the same day the table was rebuilt, so the row was stale
within hours of being written. All eight adopters are now on the two-plane
layout.

## 0.6.0 — 2026-09-10

### Two silent defects in the checker itself
Both found by upgrading real repos, not by reading the code. Both meant the
checker printed `PASS` while verifying nothing — the failure mode the whole
package exists to prevent.

**The artifacts slot was never declarable.** `LAYOUT_SLOTS` matched labels by
unanchored substring, and `/plan/i` matched the delta template's own label
`Artifacts directory (the data plane)` — **"plane" contains "plan"**. Because
`readLayout` keeps the first declaration per slot and the template lists
`Plans directory` above `Artifacts directory`, the artifacts line was swallowed
and artifacts fell back to its default. Any repo declaring a non-default
artifacts directory had **the drift scan pointed at the wrong tree** and was
told PASS. In a delta with no plans line, the reverse happened: `plans` bound
silently to the artifacts path. Every pattern is now `\b`-anchored.

**`adr-index` and `adr-status` passed on a nonexistent ADR directory.**
`adrFiles()` returned `[]` and the empty set satisfied every assertion. Both
`agentic-kgis` and `mats-12-application` ran for weeks with both checks green
while the checker resolved its ADR directory to a path that did not exist —
`agentic-kgis` was hiding two broken ADR links and fifteen malformed index
rows behind it. Both checks now report a graded `SKIP` naming what was not
verified, matching how `--layout` already handled a missing delta.

### First tests for the checker
`plugin/scripts/governance-checks.test.mjs`, run in CI. Nine end-to-end
regression tests over throwaway git fixtures — the script has no main guard and
resolves its root from `git rev-parse`, so they invoke the real checker rather
than importing pieces of it. Each defect above is pinned, including the
`"Sprint plans directory"` → `sprints` ordering that the anchoring change could
otherwise have undone, and a positive case so the new guards cannot degrade into
a permanent SKIP.

### Closes three gaps v0.5.0 left behind
v0.5.0 added the Sprints slot to the delta template, `establish`'s layout
interview, `migrate`'s move plan and the `--layout` check — but not everywhere it
needed to go. Found while upgrading `fantasy-sports` from v0.3.

- **`<sprints dir>` was missing from `establish`'s placeholder list.** The
  skill's preamble enumerates every angle-bracketed name it substitutes;
  `<sprints dir>` was never added, so the one name the interview could newly
  collect was not declared substitutable.
- **The Sprints row was missing from §Canonical destinations.** That table lives
  *inside the `CLAUDE.md` routing block written into every adopting repo*. A repo
  that adopted the Sprints slot therefore got a routing rule that never named
  where sprint content goes — the slot existed in the delta and was invisible to
  the agent reading `CLAUDE.md`.

### New in `establish`: the execution-lessons file is actually created
Canon states in two places that each repo keeps its own evidence-backed lessons
in a local `<governance dir>/patterns/execution-patterns.md` **"seeded from"**
`execution-patterns-template.md`, and the CONTRIBUTING template points
contributors at it. Nothing ever created it. Every adopted repo has been citing
a file that does not exist.

`establish` now has step 7 for it, and **never overwrites an existing one** — that
file holds evidence a repo accumulated, which is exactly the content a
regenerating tool must not clobber. Steps 7–11 renumber to 8–12; internal
cross-references and the skill's frontmatter description were updated with them.

This is the same defect class as G-2 and as the drift ADR-0001 corrected: canon
prescribes, the tool does not install, and the audit cannot tell the difference.
Prescribing a file into existence is not the same as creating it.

## 0.5.2 — 2026-09-10

### PR responsibilities, the PR-before-review invariant, and a normative lifecycle
A governance correction that has been sitting unmerged since 2026-07-16 as
draft PR #3. It was opened against the pre-v0.3 `docs/` layout, so the v0.3
migration left it unrebasable, and the defects it fixes are still in canon
two months later: `### Project Owner / Chief Architect (human)` conflated the
human owner with the AI Chief Architect, and §Git Workflow still described the
PR flow as an actor-less nine-step list. Together those implied the repository
owner opens semantic PRs.

This forward-ports the original work to the current layout, unchanged in
substance:

- **Role de-conflation.** `Project Owner (human)` is now distinct from the AI
  Chief Architect, with merging, branch protection and repository
  administration named as owner responsibilities, and an explicit note that
  ownership does not make the owner the author of the PRs they merge.
- **Governance invariant.** Every semantic (L1–L3) change MUST exist as a PR
  before review can occur; therefore opening a draft PR is an *author*
  responsibility. Review is an act performed *on* a pull request.
- **PR Responsibilities.** Author / Reviewer / Repository Owner, each with its
  own list. In a solo project one person may wear several hats, but for L1–L3
  the author↔reviewer and reviewer↔merge separations are never collapsed.
- **PR Lifecycle (normative).** Task → Branch → Draft PR → Review → Fix loop →
  Approval → Merge, as a table attributing every stage to an actor. Replaces
  the actor-less list.
- Aligned wording in `project-operating-system.md` §5 and
  `templates/contributing-template.md` step 4, so the attribution propagates
  into every adopter's CONTRIBUTING by reference.

Framed as a patch, following the original PR's reasoning: the responsibility
split is made **explicit**, not newly introduced. The `v0.5` pin is unchanged,
so adopters inherit the correction by reference with no delta churn.

## 0.5.1 — 2026-09-10

### The canon now governs itself
This package published the two-plane rule, shipped a `--layout` check to
enforce it, and then ran that check against itself as a permanent `SKIP` — it
had no delta of its own, so there was nothing to verify. ADR-0001 decided the
rule applies to this repository too; that decision was stated but never
mechanically closed.

`llm/governance/governance-delta.md` closes it. This repo now declares its own
layout and `--layout` is a real assertion here: **4 of 4 checks pass** where it
previously reported 3 of 4 with one verifying nothing.

Two paths are documented as deliberately outside the slot table rather than
quietly ignored: `llm/session_notes/` (a dated journal, not a governed artifact
class) and `plugin/` (a tool-contract path whose shape the plugin loader owns).
The Plans and Sprints slots are declared absent, with the reason.

The delta's Platform Enforcement Reality section is verified against the GitHub
API, not assumed, and it records an uncomfortable fact: required status checks
are **not enabled**, so governance checks are advisory at the platform level and
mandatory only by convention.

### Fixed: new adopters were handed a three-version-stale pin
`governance-delta-template.md` still read `Governance: agentic-governance v0.2`.
Every repo onboarded since v0.3 copied that line, so a fresh adopter declared a
pin predating the layout rule it was being onboarded to. Now `v0.5`.

### Fixed: `/governance:migrate` was invisible
The whole of v0.4.0 appeared nowhere outside this changelog — not in the README,
not in `marketplace.json`, not in `plugin.json`. Anyone browsing the plugin could
not discover the skill that migrates their repo, and the README's advice on
pre-v0.3 repos still implied the move was purely manual. All four now name it.

## 0.5.0 — 2026-08-31

### Sprints get a canonical slot
The layout slot table had no home for sprint plans, so `/governance:migrate`
classified `construction/sprints/` as "control plane by nature, but with no
canonical slot" and left it where it was. That was the wrong conclusion from the
right observation: sprint plans record how work was executed and are control
plane by any reading. The gap was in the slot table, not in the content.

`Sprints directory` (default `llm/sprints/`) is now a declarable slot in the
delta template, `establish`'s layout interview, `migrate`'s move plan, and the
`--layout` check.

Ordering note: the slot matcher tests `sprints` **before** `plans`, so a label
like "Sprint plans directory" binds to sprints rather than being swallowed by
the `/plan/i` matcher.

Existing repos are unaffected — an undeclared slot is not a violation. A repo
adopts it by declaring the path and moving the content, which `migrate` now
proposes as a normal row rather than an exception.

## 0.4.0 — 2026-08-31

### New: `/governance:migrate`
`establish` has always *detected* a pre-v0.3 repo and stopped, correctly —
moving control-plane content is L1+ work needing its own issue, branch and PR.
But nothing then did the work, so every repo left on the old layout stayed there.

`migrate` does it under the same rules rather than around them:

- **History follows.** Every relocation is `git mv`, never copy-then-delete. The
  history of an old memory bank is usually the most valuable thing in it.
- **Content is preserved.** Existing entries are moved, never regenerated. Where
  an old file and a canonical file both exist they are merged under dated
  headings; a canonical file with no counterpart becomes a labelled stub rather
  than invented content.
- **Superseded material is archived**, with a dated note on what replaced it.
  Only `docs/superpowers/` is deleted, and only after relocation, per ADR-0001.
- **Branch and PR, never `main`.** The moves and the version pin land together.
- **`--plan` is the default** — it prints the full per-file move list and
  changes nothing until `--execute`.

It installs the routing rule *before* moving anything, so `obra/superpowers`
cannot recreate `docs/superpowers/` mid-migration, and it verifies reference
rewrites with `grep` rather than the link check — `governance-links` strips
inline code spans, so a stale backticked path survives a green CI run.

`establish` and `audit` now point at it instead of dead-ending.

## 0.3.1 — 2026-08-31

Two fixes found while testing `agentic-governance` composed with
`agentic-research` on repos with no remote.

### `governance-checks.mjs` no longer crashes without a remote
`adr-status` and the other diff-based checks ran `git diff --name-only
origin/main` with no guard. On a repo with no remote that emitted git's raw
`fatal: ambiguous argument 'origin/main'` to stderr and FAILed — a configuration
`governance:establish` itself records as a legitimate Platform Enforcement
Reality ("no remote — branch protection unavailable"). The plugin was failing a
setup it had just finished documenting.

The base ref now resolves through `origin/main` → `origin/master` → `main` →
`master` → the git empty tree, warning which one it settled on. An explicit
`--base` that does not resolve warns and falls back rather than crashing. A repo
that does have `origin/main` is unaffected and prints no warning.

### `establish` creates the memory bank it declares
Step 10 wrote a `<memory-bank path>` into the delta but only *recommended*
creating the directory, so a repo with no prior memory bank ended up with a
delta pointing at nothing. Every check, agent and adopting plugin that reads
that path inherited the error — and in practice a second plugin was backfilling
it, which puts the fix in the wrong repo.

`establish` now creates and seeds the directory when it is absent, and states
the rule plainly: do not declare a path you did not create. The Constellize
`memory:establish` recommendation stays, as the next step rather than a
precondition.

## 0.3.0 — 2026-08-18

Corrects the repository architecture: `llm/` is the control plane, `docs/`
is the data plane. Breaking — every canonical path moved.

- **The two-plane rule**: new `llm/governance/adr/0001-llm-control-plane-docs-data-plane.md`
  and a rewritten `llm/governance/project-operating-system.md` §Repository
  Areas — the control/data split, the pre-write decision procedure, and a
  closed exemption class for tool-contract paths (`.github/`,
  `.claude-plugin/`, the plugin payload root, root-convention files).
  §Repository Areas was previously the package's only statement of layout,
  and it named `docs/` as the home for design, architecture, product and
  roadmap documents — the inverse of the intended architecture.
- **Control-plane migration**: role charters to `llm/constitution/`, policy
  docs, templates and patterns to `llm/governance/`, ADRs to
  `llm/governance/adr/`, design specs to `llm/specs/`. `docs/` now holds
  only a README naming what belongs there.
- **Plugin payload renamed** `governance/` → `plugin/`, removing the
  collision with `llm/governance/`. The plugin's `name` is unchanged, so
  `/governance:establish` and `/governance:audit` still work; the
  marketplace `source` moved to `./plugin`, so installs need one re-add.
- **Repository layout is declared, not hardcoded**: new `## Repository
  Layout` block in `llm/governance/governance-delta-template.md`. The
  canon prescribes the shape; each repo binds the paths.
- **The routing rule propagates**: `/governance:establish` now installs it
  into each onboarded repo's `CLAUDE.md` and `AGENTS.md`. Its absence was
  the drift vector — onboarding installed `docs/`-shaped machinery and
  nothing opposing a tool's default output path.
- **The delta template no longer ratifies a vendor default.** Its
  Design-Authority Document field cited `docs/superpowers/specs/…` as the
  worked example, which promoted a third-party tool's hardcoded output path
  to rank-2 design authority in every adopting repo.
- **`/governance:audit` stops scoring the drift as compliance**: checks
  retargeted at declared paths, plus findings for source-of-truth content
  under the artifacts dir and for undeclared layout paths.
- **`governance-checks.mjs`**: new `--layout` check; reads paths from the
  delta's layout block (CLI flag > delta > default); `plugin/**` added to
  the hard denies (`scripts/**` only ever matched a top-level `scripts/`,
  so the check script was never denied in its own repo); fixed an infinite
  loop in `globToRegExp` on an unterminated `[`, and a temporal-dead-zone
  crash in layout parsing that would have affected every adopting repo.
- **L0 allowlist de-duplicated.** Two copies existed and had diverged;
  `llm/governance/l0-fast-track.md` is now the declared source and the
  delta template's block is a labelled instance, so drift is detectable.

### Migration for repos pinned at v0.2

Pins are by commit SHA, so nothing breaks until a repo bumps. To upgrade:
move `docs/governance-delta.md` → the declared governance dir and
`docs/adr/` → the declared ADR dir, add the `## Repository Layout` block,
re-express the L0 allowlist against declared paths, install the routing
rule into `CLAUDE.md`/`AGENTS.md`, and repoint the check command at
`plugin/scripts/governance-checks.mjs`. Verify cross-references by grep:
`governance-links` strips inline code spans, so it cannot see them.

## 0.2.0 — 2026-07-11

Generalizes a prior internal project's "Governance 2.0" into the canonical
framework.

- **Governance levels (L0–L3)**: new `docs/governance-levels.md` — the
  semantic vs non-semantic test, the conservative default, the closed
  14-category L0 list, mixed-level = highest, asymmetric escalation (AI
  up-only, human down-only), level-aware merge authority.
- **L0 fast track**: new `docs/l0-fast-track.md` — twelve conditions,
  Administrative Change Certification, ordered artifact chain,
  allowlist model (fenced `l0-allowlist` block, read from `origin/main`),
  honest-gaps declaration. **Per-repo activation (owner decision):**
  steward merge authority ships INERT everywhere; each repo activates via
  its own ADR plus a human-approved activation PR. `/governance:establish`
  never activates it.
- **Repository Steward**: fourth executive persona
  (`governance/agents/repository-steward.md`) with activation gate,
  escalation conditions, absolute prohibitions, PR-as-audit-trail.
  Chief Reviewer gains the Governance Auditor duty; shared principles gain
  the steward, the qualified single-exception merge rule, and
  "a superior's direction is never authority to cross a charter
  prohibition."
- **Workflow-selection policy**: Modes 1–3 (single agent / specialist
  team / ultracode dynamic workflow) with selection signals and the
  canonical Mode 3 invocation; four Non-Negotiables ("ultracode is an
  execution mechanism, NOT a governance bypass"); issue-scoped sprint
  rhythm; Governance-2.0 agent-contract field set (retaining Required
  skills/workflows and Definition of Done).
- **Pattern libraries**: `docs/patterns/prompt-patterns.md` (Universal
  Bounded-Contract Skeleton + eight project-agnostic patterns) and
  `docs/patterns/execution-patterns-template.md` (seeded lessons with
  per-repo evidence slots).
- **Governance checks**: `governance/scripts/governance-checks.mjs` —
  parameterized port that reads each repo's delta allowlist from the base
  ref and enforces paired-diff shape constraints; honest
  enforced/not-enforced boundary in `governance/scripts/README.md`.
- **Level-aware surfaces**: definition-of-done (level → checklist
  mapping), review-checklist (L1–L3 applicability), labels
  (`gov-L0`…`gov-L3`), new PR-template template (level declaration first),
  pointer-first contributing template, delta template v0.2 fields
  (roadmap/memory-bank paths, governance check command, L0 allowlist,
  Platform Enforcement Reality, Steward Activation Status).

## 0.1.0 — 2026-07-09

- Initial release: generalized from a prior internal project's governance system
  (project-operating-system, architecture-governance, constitution,
  definition-of-done, review-checklist, branch-protection, labels,
  ADR/design/feature/research templates).
- Added the delta-file model (`docs/governance-delta-template.md`) and
  version pinning.
- Added Claude Code plugin surface: chief-architect, chief-reviewer,
  chief-product-officer personas; `/governance:establish` and
  `/governance:audit` skills.
