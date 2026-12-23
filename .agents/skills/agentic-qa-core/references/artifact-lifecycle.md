# Artifact lifecycle: which status each harness artifact lives in, who moves it, and what to do when the slug is missing

> Shared doctrine cited by every workflow skill. It sits beside `stage-gates.md` (what must
> be true to advance a stage), `traceability-linking.md` (which edges must exist) and
> `defect-management-doctrine.md` (how a quality issue is classified, parented and owned).
> Stage-gates says the stage is done; this file says the artifacts the stage touched are in
> the status they belong in, and that someone owns them.
>
> Load this before firing any transition. The slugs below are the only valid
> `{{jira.status.<type>.<slug>}}` / `{{jira.transition.<type>.<slug>}}` references; they
> resolve against `.agents/jira-required.yaml` (`work_types.*.required_statuses` /
> `required_transitions`) and `.agents/jira-workflows.json` (the workspace-resolved ids).

## Why this file exists

An artifact that is created and never moved looks the same as one nobody worked on. A Test Plan
left in `Planning` after its Story shipped says the plan was never designed; a Test Set left in
`Designing` says the coverage set is still being assembled; a Test Execution left in `ACTIVE`
says the run is still going. All three happened in every project running the harness: the
skills created the artifacts, wrote their bodies, linked them, and left them where Jira's
`Create` transition dropped them.

The cause was that the harness had no declared lifecycle for the TMS work types.
`.agents/jira-required.yaml` declared lifecycles for work items only, so no skill could
reference a Test Plan, Test Execution, Test Set or subtask transition even if its author wanted to.

---

## 1. The lifecycle table

Read a row as: the artifact is born here, this stage moves it there, and it ends here.
"Created in" is whatever the work type's `create` transition lands on; Jira decides that, not
the skill. Everything after that is the harness's job.

| Artifact | Work type | Created by | Created in | Moved by → target (transition slug) | Terminal |
|---|---|---|---|---|---|
| **Story** | `story` | PO (external) | `backlog` | PO story refinement: `analyze` → `shift_left_qa` · `/shift-left-testing` handoff: `refined` → `ready_for_dev` · `/sprint-testing` Execution: `start_testing` → `in_test` · Reporting PASSED: `qa_sign_off` → `qa_approved` · Reporting FAILED (formal gate): `defect_reported` → `blocked` | `deployed_to_production` (released by the team, never by the harness) |
| **Bug / Defect / Improvement** | `bug` / `defect` / `improvement` | `/sprint-testing` Reporting (filed) | `open` | dev owns `start_fixing` → `in_progress` … `fixed_and_deployed` → `ready_for_qa` · `/sprint-testing` retest PASSED: `retest_passed` → `closed` · regression after close: `back` → `ready_for_qa`, or `re_open` → `open` | `closed` |
| **Product Epic** | `epic` | PO (external) | `backlog` | the harness never moves a product epic: `plan` / `ready_to_work` / `complete` belong to the PO | `done` |
| **QA process epics** (QA Defect Management · QA Test Repository · QA Master Test Plan · QA Test Artifacts) | `epic` | project setup (`qa.qa_epics.*`) | `backlog` | never moved: permanent buckets, not work, so nobody "completes" one | n/a (stays wherever setup left it) |
| **Test (TC)** | `test_case` | `/sprint-testing` Planning (jira-xray) · `/test-documentation` Document (jira-native) | `draft` | authoring: `start_design` → `in_design`, `ready_to_run` → `ready` · `/test-documentation` Candidate verdict: `automation_review_from_ready` → `in_review`, `approve_to_automate` → `candidate` · Manual verdict: `for_manual` → `manual` (from `ready`, see §1.1) · Deferred: stays `ready` · `/test-automation`: `start_automation` → `in_automation`, `create_pr` → `pull_request`, `merged` → `automated` (only once the code is on the production branch, not at a trunk or integration merge: `discovery-driven-doctrine.md` §6) | `automated` · `manual` · `deprecated` |
| **ATP** (Acceptance Test Plan) | `test_plan` | `/sprint-testing` Planning (find-or-create from the Story's `{{jira.acceptance_test_plan}}` field) | `planning` | Planning end: `designed` → `ready` · Reporting end (ATR filed): `complete` → `completed`, not while the Story waits for the owner's deferral OK | `completed` |
| **STP** (Sprint Test Plan) | `test_plan` | `/sprint-testing` Session Start, first ticket of the sprint | `planning` | once the sprint scope is set: `designed` → `ready` · sprint close: `complete` → `completed` | `completed` |
| **FTP** (Feature Test Plan) | `test_plan` | `/sprint-testing` feature-test-planning | `planning` | scope agreed: `designed` → `ready` · stays `ready` for the life of the feature · epic closes: `complete` → `completed` | `completed` |
| **RTP** (Regression Test Plan) | `test_plan` | `/test-documentation` (promotion target) | `planning` | first promotion: `designed` → `ready`, then stays `ready`: it is long-lived and is never completed while the product ships | `ready` (long-lived) |
| **MTP** (Master Test Plan) | `epic` | `/project-context` mode `test-plan` | n/a | the MTP is the QA Master Test Plan Epic, not a Test Plan item (defect-management-doctrine Part 4); its description is the plan, cached at `.context/PBI/qa-artifacts/master-test-plan.md`. Never moved | n/a |
| **ATR** (Acceptance Test Results) | `test_execution` | `/sprint-testing` Planning (created with its Test Environment) | `active` | Reporting, after every run status is recorded AND the Story is in a `done`-category status (`qa_approved` / `closed`): `complete` → `close`. If the Story ends `blocked` (or any non-`done` status), the ATR stays `active` so the retest appends to it; it closes when the Story reaches `done`, or at the latest in the Sprint close sweep. An ATR waiting for the owner's deferral OK is exempt from the sweep and stays `active` | `close` |
| **STR** (Sprint Test Results) | `test_execution` | sprint close: `/sprint-testing` batch close or `/regression-testing`, whoever arrives first | `active` | after the GO / CAUTION / NO-GO verdict is written: `complete` → `close` | `close` |
| **RTR** (Regression Test Results) | `test_execution` | `/regression-testing` Phase 1, before the CI trigger (created with its Test Environment, assignee self, `testPlan → RTP`) | `active` | after the GO / CAUTION / NO-GO verdict comment is posted on it: `complete` → `close`. One RTR per verdict: an environment re-run before the verdict imports into the same RTR; a re-run after a verdict is a new RTR, never `reactive` | `close` |
| **Re-Test Execution** | `re_test_execution` | `/sprint-testing` bug retest | `active` | after the repro Test's run is recorded PASSED/FAILED: `complete` → `close` | `close` |
| **Later-run Execution** (`ReTest: {STORY-KEY}: {summary}`, the run of shift-right deferred cases) | `test_execution` | `/sprint-testing`, when a deferred precondition arrives (`sprint-testing/references/shift-right-deferral.md` §6; created with its Test Environment, assignee self) | `active` | after its runs are recorded: `complete` → `close`. The closed ATR is not reopened. Modality jira-native has no item: a comment on the Story | `close` |
| **Shift-right test plan** (`Shift-Right Test Plan: {sprint}`) | a plain task-level type, never `test_plan` | `/sprint-testing` Reporting, after a sign-off with deferrals (`shift-right-deferral.md` §5; parent QA Test Artifacts, assignee self) | whatever the instance's `create` lands on | stays open past sprint close while any row is neither `PASSED` nor `WITHDRAWN`; then closed through the §4 fallback | the done status chosen in §4 |
| **ATS** (Acceptance Test Set) | `test_set` | `/sprint-testing` Planning (Set-first order, step ①) | `designing` | `/sprint-testing` Reporting writes the fields it knows and leaves it `designing` on purpose (see below) · `/test-documentation`, after the ROI verdict: `done` → `close` | `close` |
| **TS** (feature Test Set, optional) | `test_set` | `/test-documentation` (lazily, 1:1 with the Epic) | `designing` | stays `designing`: a feature set keeps accepting members for the life of the feature. `done` → `close` only when the Epic itself closes | `close` (at Epic close) |
| **Precondition** | `precondition` | `/test-documentation` | `active` | no transition exists in the catalog (the workflow has `create` and nothing else). It stays `active`, which is correct | `active` |
| **Tech Story / Tech Debt** | `tech_story` / `tech_debt` | dev (external) | `to_do` | dev owns `start_working` / `ready` · `/sprint-testing` Reporting on a coverable tech item: `test_finished` → `automated` (the QA-verified terminal) or `complete` → `completed` when the item carried no test scope. An item with a deferred case has test scope: `test_finished` only, after `sprint-testing/references/shift-right-deferral.md` §2-4 | `completed` / `automated` |
| **Coverage Tech Story** (anchor of a discovery-driven Test, `discovery-driven-doctrine.md` §3) | `tech_story` | QA, after a person approves the gap | `to_do` | QA owns it: `start_working` → `in_progress` when its documentation starts · `ready` → `in_review` once its Tests are documented · `test_finished` → `automated` when they reach `automated`, or `complete` → `completed` when the gap closes with no automated Test (Manual / Deferred) | `automated` / `completed` |
| **`[QA] Shift-Left Review` subtask** | `subtask` | `/shift-left-testing` Phase 1 | `active` | handoff, after the exhaustive session annotations are posted on it: `complete` → `close` | `close` |
A row is where the artifact must end up, which is not a promise that the move is free. A
mapped, available transition can still be refused by the instance's own field validators
(measured on the ATS `done` → `close` row, refused by several project-specific mandatory-field
validators at once). That is §4.2, and it is not a reason to leave the artifact behind.

The ATS is the one Stage-1 artifact that outlives the sprint by design, and the reason is the
hand-off, not the validator. Documenting the Tests that are real automation candidates is
asynchronous work that happens after sprint testing ends, so an ATS left at `designing` after
Reporting is the visible pending item that says Stage 4 is owed: the bridge between
`/sprint-testing` and `/test-documentation`. Do not "fix" it by closing the ATS in Stage 3 or by
writing provisional values into the fields only the ROI verdict can answer. Reporting writes the
fields it really knows (the analysis and the outline it authored); `/test-documentation` writes the
ROI-dependent ones (estimates, automation type, regression flag) and fires `done`. When a validator
refuses that close, §4.2 is the mechanism.

### 1.1 Three edges that do not exist

The catalog is the authority, and it has none of these. Route around them and do not invent an id:

- **`in_review` → `manual` (TC).** A Manual ROI verdict takes `for_manual` straight from
  `ready`, never through `in_review`. From `in_review` the only exits are `approve_to_automate`
  → `candidate` and `back_from_in_review` → `ready`. A TC already in `candidate` demotes via
  `manual_execution_from_candidate` → `manual`.
- **Any transition out of `precondition.active`.** The Precondition workflow has one
  transition (`create`), so a Precondition lives and dies `active`.
- **A `story` transition from `qa_approved` straight to `deployed_to_production`.** The path is
  `include_in_release` → `ready_for_release` → `released`, and the release team owns both. QA
  stops at `qa_approved`.

Transitions the catalog lists but no stage fires (the ones that re-open a closed container, the
automated-plan side path) are legitimate for a project to use; no skill fires them on its own.

---

## 2. Ownership rule: set the assignee at CREATE

When the harness creates any QA artifact (Test Plan ATP / STP / FTP / RTP, Test Execution
ATR / STR / RTR / Re-Test / later-run, Test Set ATS / TS, Precondition, Test (TC), the shift-right test plan,
the `[QA] Shift-Left Review` subtask), it sets `assignee` to the acting QA user, the authenticated session identity.

This is functional, not bookkeeping. Xray refuses membership edits on a Test Plan the calling
user does not own, so a Plan created unassigned cannot have Tests added later, and the skill
hits that as a blocker mid-flow, after the Plan already exists.

On work items (story / tech_story / tech_debt / bug / defect / improvement) the harness also
sets `{{jira.qa_assignee}}` to self per `defect-management-doctrine.md` Part 2, reading before
writing and never overwriting an existing owner. `qa_assignee` records the QA who followed the
work item (filled in Shift-Left, kept for its whole life) and is distinct from the native
`assignee`.

Before editing an artifact that already exists, read its `assignee`. If it is someone else, ask
the user before reassigning; taking ownership silently to make an edit go through is the move
to avoid. If the user declines, report the edit as blocked with the owner named.

The native `assignee` of a work item follows the dev model. When a Story reaches Ready For QA
the dev moves `assignee` to the QA named in `{{jira.qa_assignee}}`, and transitions that put
the QA in `assignee` (`start_testing`, `qa_sign_off`) are expected: the harness does not
restore a previous owner. Canon: `defect-management-doctrine.md` Part 2. None of this relaxes
the artifact rule above: QA artifacts are assigned to the QA self at create time.

## 3. Parenting rule

Every `Test` and every coverage Tech Story (`discovery-driven-doctrine.md` §3) goes under **QA
Test Repository**. Every Test Plan (ATP / STP / FTP / RTP) goes under **QA Master Test Plan**.
Every Test Execution, Test Set and Precondition, and the shift-right test plan, goes under **QA Test Artifacts**. Every bug /
defect / improvement goes under **QA Defect Management**. Never a product or dev epic. Three
axes stay separate: parent = QA bucket, link = source coverable, components = product module.
Canon: `.agents/instructions/agent-local-context-pbi.md` and `defect-management-doctrine.md` Part 4.

---

## 4. Unmapped-status fallback protocol: never strand an artifact

A project that renamed its statuses, uses a synonym, or runs against a stale catalog must not
end up with silently un-transitioned artifacts. When a transition is needed:

1. Resolve `{{jira.transition.<type>.<slug>}}` from `.agents/jira-workflows.json` (via
   `.agents/jira-required.yaml`). Present: fire it by id and move on.
2. Slug absent for that work type: do not skip it silently and do not guess an id. Run
   `[ISSUE_TRACKER_TOOL] Get Transitions: {KEY}` to list the live transitions from the issue's
   current status (syntax and the id-vs-name gotcha: `.agents/skills/acli/references/gotchas.md`
   §9; `acli --status` matches by target status name and has no `--transition-id` flag, so an
   ambiguous target needs the REST escape hatch).
3. Pick the closest candidate by name, using the synonym table in §4.1, and present ONE
   `AskUserQuestion`:

   > `{KEY}` needs to move to **`<intended status>`**, but this project has no mapped
   > transition `<slug>` for work type `<type>`. Live transitions from `<current status>`:
   > **A** `<name>` → `<target>` · **B** `<name>` → `<target>` · **C** `<name>` → `<target>`.
   > Transition via **`<best guess>`**?
   > *yes* / *pick another* / *skip (leave it in `<current status>`)*

4. On yes, execute with the live id (never a name, never a remembered id), record the executed
   transition in the session `progress.md` checkpoint (and in the stage's Transition Trail
   where the skill keeps one), and recommend to the user `bun run jira:sync-workflows` then
   `bun run jira:check`, so the catalog learns the mapping and the next session resolves it at
   step 1. `.agents/jira-workflows.json` is generated; edit it only through those scripts.
5. On skip, the artifact stays where it is, and the stage's light verifier (§5) records that
   line as a stated N/A with the reason. A skip the user chose is fine. A skip nobody saw is
   the bug this file exists to prevent.
6. Slug present but Jira rejects the transition (permission, workflow condition, a validator
   demanding a field): report the exact error text, do not retry blindly, and follow §4.2. This
   differs from steps 2-5: the catalog is right and the instance is gating the move.

### 4.1 Synonym table for step 3's best guess

| Intended slug | Common project names to match against |
|---|---|
| `in_test` | Testing · In QA · QA In Progress · Under Test |
| `ready_for_qa` | QA Ready · To Test · Ready to Test · Awaiting QA |
| `qa_approved` | QA Passed · Verified · Approved · QA Sign-Off · Tested |
| `closed` | Done · Resolved · Complete · Verified |
| `blocked` | BLOCKED · On Hold · Impediment |
| `ready` (test_plan) | READY · Approved · Ready to Execute · Designed |
| `completed` (test_plan) | Completed · Done · Closed · Archived |
| `close` (test_execution / test_set / subtask) | Close · Closed · Done · Finished |
| `designing` (test_set) | Designing · Draft · In Design · Building |
| `candidate` (test_case) | Candidate · Automation Candidate · Approved for Automation |
| `automated` (test_case) | AUTOMATED · Automated · Done |

A match is a suggestion to the user and never an automatic choice. Present it and wait.

### 4.2 Mapped slug, gated by validators: the transition exists and Jira still says no

§4 steps 2-5 cover a slug the catalog does not have. This covers the commoner case: the slug
resolves, the transition is listed as available, and firing it returns a validation error.
Measured on a live project (see ADR-0006): closing a Test Set was refused by several
project-specific mandatory-field validators at once, none of them in the transition catalog,
all added by the project's own screen configuration. A stage that reads that as "transition
unavailable" strands the artifact in `designing` and still reports itself done.

1. Read the error in full. A validator names the fields it wants. A condition failure
   (`you do not have permission`, `the issue is not assigned to you`) is a different thing:
   check §2 first, since an artifact the acting user does not own is the commonest cause, and taking
   ownership to force an edit through needs the user's yes.
2. Fill what the stage legitimately knows, then re-fire once. A mandatory field the stage has
   real content for (the test outline it just authored, the automation type the ROI verdict
   already decided) is written and the transition retried. This is the normal resolution and
   needs no user interaction.
3. Write only values the stage actually knows. A token-usage figure, a risk rating or a
   regression flag invented to satisfy a validator is fabricated data that outlives the session
   and is later read as QA's judgement.
4. Whatever is left goes to ONE `AskUserQuestion` naming the artifact, the target status, the
   exact fields the validator demands and which of them the stage cannot answer: *fill them
   together now* / *leave the artifact at `<current status>`* / *another route the user names*.
5. On leave, the light verifier (§5) takes that line as a stated N/A quoting the validator's
   own words, never a blank and never the misleading "no transition available".
6. Record it once per project, not once per artifact. A validator set this heavy is
   configuration, not an incident: note it in the session `progress.md` checkpoint the first
   time it fires so later stages of the same run expect it, and raise it with the team (five
   mandatory fields on a close transition is friction QA pays every sprint).
   `bun run jira:sync-workflows` will not learn it, because screen configuration is not part
   of the transition catalog.

---

## 5. Light stage verifier: the closing checklist of every stage

Every workflow stage closes with this. "Light" means the agent answers each line from what it
already did or read during the stage, plus at most ONE extra read call (a single
`[ISSUE_TRACKER_TOOL] Get Issue` on the stage's primary key, to confirm status). It is not a
re-audit: it does not re-walk links it just created or re-read every artifact. Its job is to
catch the thing that was silently skipped.

```
Light stage verifier — <Stage name>
[ ] Artifacts exist — every artifact this stage owns, by KEY (not "created OK")
[ ] Links present — three-edge check per traceability-linking.md §10
[ ] Statuses — each artifact in its expected status per artifact-lifecycle.md §1
    (name the transition fired, or the stated reason it was not)
[ ] Assignee set on every artifact CREATED this stage (§2)
[ ] Parent = the right QA process epic; components set (§3)
[ ] Jira fields / comments written (the body actually landed, not just the item)
    (Shift-Left: `{{jira.ai_effort}}` set · the approval stage: `{{jira.quality_token_usage}}`
    written when a figure is available, cumulative across returns to QA (read the current
    value, add this cycle's measured delta, one `QTU cycle N: +x K (total y K) source=<harness|human>`
    comment, never overwrite). Empty is a valid stated N/A and never fails this verifier.
    Tokens are measured, never estimated.)
[ ] progress.md checkpoint appended (session-management.md §7)
[ ] Session footer printed in chat (session-footer-contract.md)
```

Answering rules. Every line is `YES` or a stated `N/A` with its reason; a blank line is a failed
verifier. Any `NO` makes the stage NEEDS REVISION per `stage-gates.md`: fix it or surface it
before advancing. An unmapped status the user chose to skip in §4 is a legitimate stated N/A;
an unmapped status nobody asked about is a `NO`.

A skill lists only its stage-specific lines inline (which artifacts, which statuses) and cites
this template for the rest; the eight lines above are not repeated per skill.

## With nobody at the keyboard

Three steps above wait for a person: asking before reassigning an artifact someone else owns
(§2), the `AskUserQuestion` for an unmapped status (§4 step 3), and the one for validator
fields the stage cannot answer (§4.2 step 4). Whether the question reaches a human at all is
decided by `decision-protocol.md`. When no person is present:

- A supervised worker sends the question to its conductor or launcher, which holds the gate,
  and waits for the answer.
- A routine with nobody: if the delegating brief names the transition or the reassignment, that
  brief is the approval and the step proceeds. Without one, the routine leaves the artifact
  where it is, records a stated N/A in the light verifier (§5) with the live transitions or
  the validator's fields quoted, reports it, and fires no transition and no reassignment.
