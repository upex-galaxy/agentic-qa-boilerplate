# Stage Gates: Definition-of-Done and agentic contract per workflow stage

> Shared doctrine cited by every workflow skill's `## Subagent Dispatch Strategy`.
> Companion to `briefing-template.md` (the 7-component dispatch),
> `session-management.md` (the per-stage progress checkpoint) and
> `artifact-lifecycle.md` (which status every artifact must be in). The briefing
> says what to send a subagent and session-management says how to record that
> it ran. This file says what must be true before the orchestrator advances to
> the next stage or hands off, and who was allowed to decide what while the
> stage ran.

## The gate rule

A workflow stage is done when its **Definition of Done (DoD)** is satisfied, and a
returned subagent does not satisfy it by itself. The orchestrator (main thread):

1. Names the stage's DoD in the dispatch briefing (component 6, "Report format")
   so the subagent reports against the checklist, not free-form.
2. On return, verifies each DoD item against the subagent's report and the
   artifacts on disk before appending the `status: completed` checkpoint to
   `progress.md` and advancing.
3. If any DoD item is unmet, the stage is **NEEDS REVISION**: re-dispatch with
   the gap named, or surface a blocker. A partial stage does not advance.

DoD items are observable: a file exists, a link resolves, a checklist line is
answered YES or a justified N/A. "N/A" counts only when stated, never when skipped.

> Planning and design stages also run the **Test-Design Checklist** from
> `test-design-doctrine.md` §"Part 3" as part of their DoD. It is the gate that
> the 5 principles and technique triggers were actually applied (1:N, EP, BVA,
> State-Transition, Decision Table, Pairwise, risk-beyond-AC).

---

## The stages, by name

The pipeline is **eight named stages**, named by word and not by number. The
number collided in two directions at once: the old "Stage 4" hosted IQL steps
4 and 5, and "Stage 1" already meant something else inside the legacy TMLC prose
that used to live under docs/methodology. The table below is the only place the historical
numbering appears; anything that still cites `stage-gates.md §Stage N` resolves
there.

| Stage | Owning skill | Moment | Capability | Historical number |
|---|---|---|---|---|
| **Shift-Left** | `shift-left-testing` | pre-sprint (batch) | L1 Prevention | (Stage 0) |
| **Planning** | `sprint-testing` | in-sprint | L1 Prevention | (Stage 1) |
| **Execution** | `sprint-testing` | in-sprint | L2 Early Detection | (Stage 2) |
| **Execution** (exploration without a ticket) | `exploratory-testing` | in-sprint or post-sprint | L2 Early Detection | (none) |
| **Reporting** | `sprint-testing` | in-sprint | L2 Early Detection | (Stage 3) |
| **Documentation** | `test-documentation` | post-sprint | L3 Continuous Detection | (Stage 4) |
| **Automation** | `test-automation` | post-sprint | L3 Continuous Detection | (Stage 5) |
| **Regression** | `regression-testing` | post-sprint | L3 Continuous Detection | (Stage 6) |
| **Observation** | *no owning skill* | production | L4 Production Observation | (never had one) |

**Observation is declared, not implemented.** It has no skill; its operating
unit is an agentic routine (a recurring or autonomous run, not a user-invoked
skill), and its capability level is L4. It is named here so the pipeline is
honest about where it stops: no skill under `.agents/skills/` owns it. It carries no DoD checklist below, because an empty checklist
would read as an implemented gate that an orchestrator could tick.

**Exploration without a ticket is a second entry into the Execution stage**, and `exploratory-testing` owns it. It is not a new stage: its scope is a flow, a module or a whole-product sweep instead of a
ticket, and it produces characterized scenarios (`oracle: observed`) for a person to confirm, each
marked against existing coverage (`discovery-driven-doctrine.md` §1, §4). Its contract, lifecycle and
DoD rows below are its own; the ticket-scoped Execution rows stay `sprint-testing`'s.

**A sprint run through a fleet is not a new stage either.** `sprint-conductor` boots, watches and closes
a fleet of `sprint-testing` workers (one per issue) from the Sprint Board; each worker runs Planning,
Execution and Reporting on its own issue, and the DoD rows of those stages stay `sprint-testing`'s. What
the conductor adds is verification at each close: it reads the issue's status back itself and checks the
artifacts, so the report alone never closes a round (`sprint-conductor/references/round-close.md`).

**Sprint close is not a stage.** It is the batch boundary where the sprint-altitude
artifacts (STP / STR) are closed out, reached from Reporting or from
Regression, whichever arrives first. It keeps its own DoD block below.

---

## The agentic contract per stage

A DoD says what must be true. The contract says who did it, who signed it, what
evidence survives, how much rope the agent had, and whether a second agent checked
the first one. Both are gates: an orchestrator that advances a stage whose
contract was not honoured has skipped a gate exactly as much as one that ticked a
DoD item it never verified.

### Autonomy scale (CSA 0-5)

| Level | Means |
|---|---|
| 0 | none: the human performs the work |
| 1 | assisted: approval per action |
| 2 | supervised: approval per plan or per batch |
| 3 | conditional: decides inside stated limits, escalates outside them |
| 4 | high: supervision by monitoring, not by approval |
| 5 | full: no routine human involvement |

**No stage in this pipeline runs above 3, except Regression, which may reach 4
on a clean GO.** The ceiling is the architectural decision behind "skills do not
run end-to-end autonomously", and it does not reflect how much has been built. The
Regression exception is deliberate: a run with zero failures needs no human
approval to advance, while any CAUTION or NO-GO is signed by a person.

### Contract table

| Stage | The agent does | The person signs | Evidence that must survive | Autonomy | Separate verifier |
|---|---|---|---|---|---|
| **Shift-Left** | Rewrites ACs as Given/When/Then with concrete data, surfaces gaps and ambiguities, authors the pre-sprint ATP into the Story field, applies the Test-Design Checklist, sets `AI Effort` | The batch of candidate Stories and the per-Story summary; the Story does not pass `Ready For Dev` without `AI Effort` set | Rewritten ACs, gaps as open questions to PO/Dev, dated label, review subtask | **2** | **none**: the PO/Dev refining the Story is the natural reviewer |
| **Planning** | Creates ATS → ATP → ATR set-first, derives TCs or outlines per modality, decides the UI/API/DB surfaces by triage + veto + risk score | Nothing at Stage 1: the skill reports the Story Explanation with what it decided and goes on (a project that wants the checkpoint declares it in `agent-project.md`) | ATP as a Test Plan item, ATR carrying its Test Environment (hard gate), coverage stated on both axes | **2** | **none** |
| **Execution** | Runs smoke as Go/No-Go, executes the outlines, explores past them across the trifuerza, proposes bugs with derived severity | The triage of every bug and the **filing** of every bug; any security/auth severity recalibration | Screenshots under the PBI `evidence/` folder, smoke demonstrably run first | **3** | **none** |
| **Execution** (exploration without a ticket) | Writes the charter, fans out recon across UI / API / DB, refutes every Medium+ anomaly, settles disagreements in the main thread, marks every candidate NEW / WEAK / COVERED against existing coverage, drafts bugs and coverage Tech Story proposals | The charter (unless the request already said go); every oracle answer ("is this intended?"); the **filing** of every bug; every coverage Tech Story; every module-context write | `charter.md`, one finding file per finding (confirmed and refuted), `candidate-scenarios.md` with marks and outcomes, captures verified on disk, `created_rows` re-read gone | **3** | **none**: the Refute step is an internal adversarial check, not a separate verifier |
| **Reporting** | Fills the ATR, writes the QA comment, creates and verifies the traceability links | The workflow transition (`qa_sign_off` / `defect_reported`); on a Story, Tech Story or Tech Debt with any `DEFERRED (execution)` case, also the explicit OK on the deferral list, given before the transition and verified (`sprint-testing/references/shift-right-deferral.md` §3) | ATR as a Test Execution item, links resolved and verified in direction; with a deferral, the notice comment and the cited OK | **2** | **none** |
| **Sprint close** | Creates or completes the sprint STR (first-to-arrive creates it, the other completes it), sets its Test Environment, links STR → STP via the `testPlan` edge and STR → RTP (dual membership) | The STP's closure: its final scope/progress and the transition to its terminal state | STR as a Test Execution item carrying its Test Environment, STR → STP and STR → RTP links resolved, STP at its terminal state | **2** | **none** |
| **Documentation** | Derives scenarios by technique, scores ROI, proposes Candidate / Manual / Deferred, persists only the regression-worthy ones | **Every ROI verdict**, the regression epic, the Test Set | ROI score per scenario; the >50% Candidate/Manual alarm answered | **2** | **recommended**: a second agent re-reads the verdicts against the ATR |
| **Automation** | Takes only TCs with a signed Candidate verdict (the TC source gate; never creates or scores a Test), writes `spec.md` + `automation-plan.md`, then KATA code with `@atc`, then runs the three verifiers and the two axis reviewers (spec and standards) and hands off to `/git-flow-master`, which opens the PR (`/test-automation` never runs git itself) | The plan **before a line of code**; the merge only where `git_strategy.policy.merge_mode` gives it to a person (the approval under `human-approves`, the merge itself under `manual`; `edd/references/human-gates.md`); the call at the third revision loop | Tests green, types clean, lint clean, `@atc` ids resolving to real tickets, manifest fresh | **2 → 3** inside the approved plan | **required**: `/pr-review-lead` or `/judgment-day`, in a clean context |
| **Regression** | Runs the suite, classifies every failure, computes pass-rate and trend, emits GO / CAUTION / NO-GO, writes the RTR (one per verdict, `testPlan → RTP`); the STR only when the run is the sprint close | The CAUTION verdict; never invents the sprint number | Allure report; ≥5 runs of history before the word FLAKY is allowed (below that: INSUFFICIENT HISTORY, which counts as REGRESSION for the verdict); run counts from `reports/test-outcomes.json` (Allure only for failure detail and history, or for counts when that file is missing); rate computed over the last N = min(10, available); RTR → RTP (STR → STP and STR → RTP at sprint close) | **3** (4 for a clean GO) | **none** |
| **Observation** | *(agentic routine, no skill)* Watches SLOs, error budget, RUM and canary signals; opens items into the backlog; feeds the next Shift-Left pass | The SLOs and the error-budget policy; the decision to stop releases | Product metrics against the project's own targets | **3** | **n/a** |

Read the table together with the DoD checklist of the same stage: the
DoD is the exit bar, the contract is the operating licence.

**Signed ROI before automation is a hard gate.** The person's signature on every
Candidate verdict (Documentation) is what lets a TC into Automation, and it has no
collapse path: a TC that is missing, unsigned or not `candidate` goes back to
`test-documentation`, and Automation never creates a Test itself to fill the gap.

The "The person signs" column is also the fourth escalation kind of
`decision-protocol.md` §5: what it lists for the running stage goes to a person,
and a technical call inside the approved plan that it does not list is the
agent's, decided and reported. The protocol changes no Autonomy value.

Who the signature comes from depends on who runs the stage. A person present signs
as the table says. A supervised worker raises the signature to its conductor or
launcher, which holds the gate. A routine with nobody present takes the signature
from the delegating brief when the brief covers that decision. Without one it does the
reversible work, stops before any outward or irreversible action (a Jira write, a push or a merge the git policy gives to a person under Critical Rule 5 and `git_strategy.policy.merge_mode`,
a message), and reports what is waiting for a signature. The shift-right deferral OK is narrower: it is the
owner's own words (the owner signs the transition: whoever launched the session, or whom the brief names; a
comment an agent session posted never counts), so a conductor or a brief only relays it
(`sprint-testing/references/shift-right-deferral.md` §3).

### Feedforward and feedback

Every stage is governed on two paths. A stage with only one of them is either
unguided or uncorrected.

| Path | Direction | What it is, concretely |
|---|---|---|
| **Feedforward** | conditions the work *before* it happens | the skill itself (`SKILL.md` + its `references/`), the compact rules resolved from `.agents/skills/REGISTRY.md` into the briefing, and the spec written and approved first (the ATP, `spec.md`, `automation-plan.md`) |
| **Feedback** | corrects the work *after* it happens | the DoD checklists below; the executable gates (`bun run test`, `types:check`, `lint:check`, `skills:check`, `kata:manifest:check`); the regression suite and its failure classification; the separate verifier where the contract demands one |

Feedforward is cheap and pre-emptive, feedback is expensive and late, and the two
trade off against each other. That is why **Automation**, whose
autonomy rises from 2 to 3 inside the approved plan, is also the only stage with a mandatory separate verifier:
more rope on the way in is paid for with a harder check on the way out.

---

## Lifecycle expectations per stage

A DoD item can be ticked while the artifact it produced sits frozen in the status
Jira's `Create` transition dropped it in. This section closes that failure.
Every stage below owns the status of the artifacts it created or finished, not
just their existence. The canonical per-artifact table (born here, moved there,
terminal there) is `artifact-lifecycle.md` §1; resolve against it and do not restate it.

| Stage | Artifacts whose status this stage owns | Where they must be when the stage closes |
|---|---|---|
| **Shift-Left** | Story · `[QA] Shift-Left Review` subtask | Story at `ready_for_dev` (via `analyze` → `refined`, stopping there) with `{{jira.ai_effort}}` set; subtask at `close` (via `complete`) |
| **Planning** | ATP · ATS · ATR · sprint TCs (xray) · STP | ATP at `ready` (via `designed`); ATS still `designing` (open until Documentation closes it); ATR `active` **carrying its Test Environment**; TCs at `ready` (via `start_design` → `ready_to_run`), parented to **QA Test Repository**; STP at `ready` once the sprint scope is set |
| **Execution** | Story / coverable | at `in_test` (via `start_testing`), `qa_assignee` set (filled in Shift-Left; self when still empty) |
| **Execution** (exploration without a ticket) | filed Bug / Improvement · coverage Tech Story (only those a person approved) | each filed issue at `open`, parented to **QA Defect Management**; each coverage Tech Story at the status its `create` transition lands it, parented to **QA Test Repository** (`artifact-lifecycle.md` §1, row "Coverage Tech Story"); no Test is created here |
| **Reporting** | ATR · ATS · ATP · Story · filed Bug/Defect/Improvement · shift-right test plan (only with a deferral) | ATR at `close` (via `complete`) when the Story ends `qa_approved`; ATR stays `active` when the Story ends `blocked`, so a later retest appends to it (`artifact-lifecycle.md` §1), and while waiting for the owner's deferral OK (the ATP then stays as it is: `sprint-testing/references/shift-right-deferral.md` §3); ATS still `designing`, with the fields Reporting knows written (the hand-off marker to Documentation); ATP at `completed` (via `complete`); Story at `qa_approved` (`{{jira.quality_token_usage}}` written when a figure is available) or `blocked`; each filed issue at `open`, parented to **QA Defect Management**; the shift-right test plan open, parented to **QA Test Artifacts**, one row per deferred case (`sprint-testing/references/shift-right-deferral.md`) |
| **Sprint close** | STP · STR · open ATRs of the sprint · shift-right test plan | STP at `completed` (via `complete`); STR at `close` (via `complete`) after the verdict is written; sprint ATRs whose Story is already `done` at close (via `complete`) — read the Story status live, not from the STP or the local PBI cache; ATRs whose Story is still open (`blocked`, in test, carried to the next sprint) stay `active`, and so does any ATR waiting for the owner's deferral OK, exempt from the sweep; every open shift-right test plan, whatever its sprint, stays open past the close until every row is `PASSED` or `WITHDRAWN` |
| **Documentation** | the Story's ATS · promoted TCs · RTP · feature TS · Preconditions | the Story's ATS at `close` (via `done`) once the ROI verdict has filled the fields its close demands; Candidate TCs at `candidate` (via `automation_review_from_ready` → `approve_to_automate`); Manual TCs at `manual` (via `for_manual`, **from `ready`; there is no `in_review` to `manual` edge**); Deferred TCs stay `ready`; RTP at `ready` and **stays there** (long-lived, never `completed`); feature TS stays `designing`; Preconditions stay `active` (no transition exists) |
| **Automation** | TCs in scope | `in_automation` at Code start (via `start_automation`); `pull_request` when the ticket PR opens (via `create_pr`); `automated` ONLY once the code is on the production branch (`git_strategy.branches.production`) with CI green (via `merged`; a case CI cannot run by design is the exception: `discovery-driven-doctrine.md` §6), never at a trunk or integration merge (`discovery-driven-doctrine.md` §6) |
| **Regression** | RTR · STR · RTP | RTR at `close` (via `complete`) after the verdict comment is posted on it, one RTR per verdict; STR at `close` (via `complete`) only when the run is the sprint close; RTP **untouched at `ready`**: a regression run never completes the plan it ran from |
| **Observation** | *(no skill, no artifacts)* | n/a |

**Ownership and parenting are part of the same gate.** Every artifact a
stage creates carries `assignee` = the acting QA user at create time (`artifact-lifecycle.md`
§2: an unassigned Xray Test Plan cannot have Tests added to it later, which surfaces
as a blocker long after the Plan exists), and is parented to its QA process epic
(§3). Ask before editing an artifact someone else owns.

**When the slug does not resolve**, run the unmapped-status fallback protocol
(`artifact-lifecycle.md` §4): list the live transitions, propose the closest synonym in
one `AskUserQuestion`, fire the live id on yes, and recommend `bun run jira:sync-workflows`
so the catalog learns it. Do not skip silently and do not guess an id. A worker raises the
question to its conductor. A routine with nobody present, and no brief that names the
transition, leaves the artifact where it is and reports the unmapped status with the
closest synonym it found, because a transition is a Jira write.

## The light stage verifier: every stage's closing step

**Each stage below closes by running the light stage verifier** from
`artifact-lifecycle.md` §5: the eight-line checklist covering artifact keys, links,
statuses, assignee, parent + components, Jira body written, `progress.md` checkpoint,
and the chat session footer. It is light: the agent answers from what it already did
this stage, plus at most one extra read (a single `Get Issue` on the stage's primary
key) to confirm status. It is not a re-audit.

The verifier composes with the DoD and does not replace it: the DoD says the work
happened, the verifier says nothing was silently left behind. Every line is `YES` or a
stated `N/A` with its reason; a blank line is a failed verifier, and any `NO` makes
the stage NEEDS REVISION.

---

## Per-stage DoD checklists

### Shift-Left: `shift-left-testing`, per-Story refinement

```
[ ] Refined ACs written as Given/When/Then with specific data
[ ] Gaps / ambiguities / edge-cases-not-in-story surfaced as PO/Dev questions
[ ] Test-Design Checklist applied: each non-trivial AC exploded to outlines by
    technique (EP/BVA/State-Transition/Decision-Table/Pairwise) or a stated
    `trivially atomic` justification
[ ] Coverage estimate reflects the real 1:N (not a minimized count)
[ ] Inferred scenarios marked NEEDS PO/DEV CONFIRMATION
[ ] `{{jira.ai_effort}}` set (Low/Medium/High; a High carries a size note and still moves on, a split is optional)
[ ] No TMS test entities created (outlines only); label and transition applied
[ ] Artifact statuses match §"Lifecycle expectations per stage"; light stage verifier run
```

### Planning: `sprint-testing`

```
[ ] ATP authored as a **Test Plan** item (`ATP: {STORY-KEY}: {title}`), find-or-created from the
    Story's `{{jira.acceptance_test_plan}}` field content (shift-left is field-first: pre-sprint
    the ATP lives only in the field, and the item is born here); Story custom field only as fallback
[ ] xray: Set-first order honored: the Story's **ATS** (`ATS: {US_ID}: {story title}`, mandatory
    even with 1 TC; parent QA Test Artifacts; components inherited from the Story) created/updated
    holding ALL the Story's TCs, linked ATS→Story via the `test` slug (THE coverage link); the
    ATP's and the ATR's test lists derived from the ATS membership, never independent id lists
[ ] **ATR carries the Test Environment** resolved from `active_env` in `.agents/project.yaml`
    (or the session env switch). No ATR without environment: an environment-less Execution is a
    DoD failure, re-dispatch (hard gate)
[ ] Coverage = two axes: AC-conformance (floor) + risk-beyond-AC, both present
[ ] Test-Design Checklist applied (techniques fired per AC shape; collapses justified)
[ ] Bug: veto + risk-score decision tree applied before the ATP; xray plans ONE repro Test by
    default, created at fix-verification time (1:N only if the scope genuinely covers distinct
    conditions, justified per test-design-doctrine)
[ ] Preconditions another person owes requested on the Story with the person and the date, or noted
    `not requested` (`sprint-testing/references/acceptance-test-planning.md`)
[ ] TC timing honored: native means outlines only; xray means Tests created and ready to execute
    (no persistent regression set assumed here)
[ ] Sprint altitude: the sprint **STP** (`STP: Sprint#{N}: {objective}`, Test Plan item, parent
    QA Master Test Plan) is found-or-created on the sprint's FIRST ticket and updated on every
    later ticket; skip with a stated note only when the `Test Plan` work type is absent from the
    instance (there is no field fallback at sprint altitude)
[ ] Artifact statuses match §"Lifecycle expectations per stage"; light stage verifier run
```

### Execution: `sprint-testing`

```
[ ] Smoke pass run first (Go/No-Go) before deep exploration
[ ] Planned outlines executed AND exploration probed beyond them
[ ] Newly-discovered partition/boundary/transition folded back into the outline set
[ ] Evidence captured under the PBI folder; outline/Test status updated: PASSED / FAILED only
    on observation in the precondition's environment, else NOT RUN with its ladder reason
    (`discovery-driven-doctrine.md` §5)
[ ] Every `BLOCKED` / `DEFERRED (execution)` case carries its preflight record, and every dropped
    case its out-of-scope line (`sprint-testing/references/preflight-gate.md`)
[ ] Bugs filed with story + AC traceability where found
[ ] Artifact statuses match §"Lifecycle expectations per stage"; light stage verifier run
```

### Execution (exploration without a ticket): `exploratory-testing`, Charter / Recon / Refute / Tie-break / Handoff

```
[ ] Scope mode picked (flow / module / sweep), not a ticket key; charter written and confirmed
[ ] The module context read for every in-scope module
[ ] Coverage view built before Recon (the gap list, or the session's coverage-view.json, with
    `TMS not read` stated when the TMS was not read) and passed to every Recon agent
[ ] Every Recon report in the structured schema, `created_rows` present even when empty;
    a failed or skipped surface recorded as "not covered this round"
[ ] Every Medium+ anomaly sent to a refute-mandated verifier; every disagreement settled by the
    main-thread tie-break (decisive query + live code read)
[ ] One finding file per finding, CONFIRMED and REFUTED alike
[ ] Every candidate marked NEW / WEAK / COVERED (a weak, stale or unverified cover never makes
    COVERED) and carrying `oracle: observed | confirmed | not intended`; PASSED / FAILED only on
    observation in the precondition's environment, else NOT RUN with its ladder reason
    (`discovery-driven-doctrine.md` §5), written only after the unblock preflight
    (`sprint-testing/references/preflight-gate.md`)
[ ] Oracle questions, bug filings, Tech Stories and module-context writes asked by weight and
    signed by a person; every approved write read back
[ ] Module-context harvest asked for every touched module, or recorded as skipped
[ ] A `DEFERRED (execution)` with no coverable keeps its follow-up on the coverage Tech Story, or
    as a Handoff item until that Story is approved
[ ] Every `created_rows` entry re-read gone
[ ] Artifact statuses match §"Lifecycle expectations per stage"; light stage verifier run
```

### Reporting: `sprint-testing`

```
[ ] ATR authored as a **Test Execution** item (`ATR: {STORY-KEY}: Story Testing`); Story custom field only as fallback
[ ] QA comment posted; ticket transitioned to the correct status
[ ] On approval, `{{jira.quality_token_usage}}` written when a figure is available (cumulative: current value read, this cycle's delta added, one `QTU cycle N` comment; comment fallback when the field is absent); no figure means left empty, a valid stated N/A that never fails this verifier
[ ] No case left `BLOCKED` before a sign-off (a confirmed FAIL is reported at once with the `BLOCKED`
    cases listed); every `DEFERRED (execution)` recorded in the ATR and listed in the QA comment
[ ] Story, Tech Story or Tech Debt with a deferral: notice comment posted, owner's OK verified (a pointer
    opened with author and time, or `owner OK given in session` with its time) and cited in the ATR, label read back before `qa_sign_off` (or
    `test_finished`), one shift-right plan row per case (a fleet worker sends the rows to its
    conductor); without the OK, no transition and the pending OK reported
    (`sprint-testing/references/shift-right-deferral.md`)
[ ] Regression follow-up noted for any regression-worthy bug (Stage-4 hand-off); bug retest (xray):
    repro Test's run recorded PASSED/FAILED in the retest Execution
[ ] Traceability verified. xray: Story↔ATS (`test` slug, coverage) + ATS membership complete
    (Xray membership AND one TC→ATS link per member, `traceability-linking.md` §9) and
    Story↔ATP / Story↔ATR (administrative); native: field/comment containers populated
[ ] Artifact statuses match §"Lifecycle expectations per stage"; light stage verifier run
```

### Sprint close: `sprint-testing` (batch close, or `/regression-testing` if it arrives first)

```
[ ] The sprint **STR** (`STR: Sprint#{N}: Regression Testing`, Test Execution item, parent
    QA Test Artifacts) exists (first-to-arrive creates it, the other completes it)
[ ] The STR carries its **Test Environment** (same hard gate as the ATR): no environment is a DoD failure
[ ] The STR links to the sprint STP via the `testPlan` edge (`STR → STP`) and to the RTP
    (`STR → RTP`, dual membership); the STP is closed out with its final scope/progress and
    transitioned to its terminal state
[ ] Open rows of every open shift-right plan (any sprint) checked for an arrived precondition; a plan
    with a row neither `PASSED` nor `WITHDRAWN` stays open
[ ] Skip with a stated note only when the `Test Plan` / `Test Execution` work types are absent
    (no field fallback at sprint altitude); never a silent skip
[ ] Artifact statuses match §"Lifecycle expectations per stage"; light stage verifier run
```

### Documentation: `test-documentation`, Analyze / Prioritize / Document

```
Analyze:
[ ] Behavior is already-validated (not exploration); source-code validated
[ ] Candidate scenarios derived by technique (1:N), cross-cutting deferral explicit
Prioritize:
[ ] ROI applied → each scenario is exactly one of Candidate / Manual / Deferred
[ ] Candidate / Manual fired only after the person signed it; the ROI comment carries the
    `Verdict signed:` line (`test-documentation/references/tms-conventions.md` §9)
[ ] Most scenarios Deferred (re-apply Phase 0 if >50% land Candidate/Manual; a discovery
    batch per chunk of one anchor)
[ ] Discovery intake: COVERED dropped with a line, WEAK as a strengthen proposal for the
    existing test (no new Test), anchors and oracle answers read back from Jira
[ ] Bug-driven: golden rule applied (regression-worthy bug reuses/creates a Test)
Document:
[ ] Persist only regression-worthy (Candidate/Manual); Deferred = report only,
    no TMS TC (native) / unpromoted sprint Test (xray)
[ ] US ↔ ATS ↔ ATP ↔ ATR ↔ TC links created; the **ATS→Story** `test` edge is the coverage one
    (a direct TC→Story link is the last-resort substitute when no ATS can exist); promoted TCs
    added to the Story's ATS + the Test Plan (xray) or feature/Epic label (native)
[ ] Artifact statuses match §"Lifecycle expectations per stage"; light stage verifier run
```

### Automation: `test-automation`, Plan / Code / Review

```
Plan:
[ ] TC source gate passed: every TC in scope read from the TMS this run at `candidate`, its
    `Verdict signed:` comment created and last updated before this run started; Manual and
    recorded-Deferred Tests listed out of scope; none created, scored or signed by this stage
[ ] Only Candidate verdicts in scope; spec.md derives ATCs by technique (1:N)
[ ] Test-Design Checklist applied (BVA where ranges exist; EP partitions distinct)
Code:
[ ] KATA compliance (fixture selection, ATC identity, inline locators, aliases)
[ ] EP-merge only within a partition, never across partitions/boundaries/states
Review:
[ ] Review checklist passes: §3.4.1 input-domain (EP+BVA) + §3.4.2 state/temporal
    covered or explicit N/A; coverage exceeds the AC floor
[ ] tests green, types clean, lint clean; @atc IDs resolve to real TMS tickets
[ ] Spec and Standards reviewers returned no CRITICAL or HIGH finding (two-axis review,
    lying tests checked)
[ ] Separate verifier run in a clean context (`/pr-review-lead` or `/judgment-day`)
    (required, not opt-in); skipping it is a DoD failure, not a high-risk-only step
[ ] Artifact statuses match §"Lifecycle expectations per stage"; light stage verifier run
```

### Regression: `regression-testing`, Run / Classify / Decide

```
[ ] Suite run completed; results + Allure artifacts collected
[ ] Every failure classified (REGRESSION / FLAKY / KNOWN / ENVIRONMENT / NEW TEST)
[ ] Pass-rate + trend computed; no silent truncation of skipped/dropped tests
[ ] GO / CAUTION / NO-GO verdict stated with the evidence behind it
[ ] The RTR (Test Execution, parent QA Test Artifacts) exists BEFORE the CI trigger and CI
    imported into ITS key (never the shared sprint secret)
[ ] The RTR carries its Test Environment and an assignee (self)
[ ] The RTR links to the RTP via the `testPlan` edge (`RTR → RTP`); the RTP stays `ready`
[ ] The verdict comment is posted on the RTR, then `complete` → `close`; a re-run after the
    verdict opens a NEW RTR
[ ] Modality jira-native: no RTR item, skip with a stated note; results = per-Test status
    writes + the `[LOCAL]` report
[ ] Artifact statuses match §"Lifecycle expectations per stage"; light stage verifier run
```

---

### Observation: no checklist

Intentionally empty. Observation has no owning skill and no DoD; its operating
unit is an agentic routine, not a skill. A checklist here would hand an orchestrator a gate it cannot verify.

---

These checklists are the minimum exit bar per stage; a skill may add stage-
specific items in its own reference. Keep them observable, keep N/A explicit, and
verify them in the main thread before advancing, which is what turns the prose
doctrine into an enforced gate. The contract table above is verified the same way:
name the stage's autonomy level and its verifier in the briefing, and check on
return that the human signatures it lists were collected.
