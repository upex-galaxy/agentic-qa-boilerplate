# Sprint Orchestration — Sprint-Wide Mode

Use this reference when iterating over several issues in a sprint. It covers the sprint session pair (`plan.md` + `progress.md`) and the STP that mirrors it, the per-issue loop, stop, pause and resume, the `continue-from` parameter, and the four sub-agent briefings. Single-issue mode is described in `session-entry-points.md`.

> "Issue", not "story": every coverable work type that `.agents/jira-required.yaml` declares (`work_types.*.coverable`) is in scope, and the sprint queue holds whichever of them the project declares (see §Part 1 Step 1).

> Everything here describes the default of **one executor**. When the run has more than one (fleet mode, `SKILL.md` §"Executors: the second axis"), read `fleet-conductor.md` alongside this file. It owns what the fan-out adds and repeats nothing this file already says.

---

## Parameters

| Parameter | Required | Meaning |
|-----------|----------|---------|
| `sprint` | YES | Sprint number `N`. Resolved from the issue's Sprint field when only an issue key was given. When the issue carries no sprint, ask the user; a guessed sprint number is wrong more often than it is right. |
| `continue-from` | NO | Issue key (e.g. `{{PROJECT_KEY}}-277`) to resume from. |

If a parameter is missing, ask the user before proceeding. Before starting, verify:

1. `.session/sprint-testing/sprint-<N>/plan.md` exists and is readable. If not, build it (§Part 1).
2. Its `## Phase breakdown` queue contains at least one row with a recognizable status (`PENDING`, `PASSED`, `FAILED`, `BLOCKED`, `DEFERRED`, `SKIPPED`, `WAITING FOR OWNER OK`).
3. If `continue-from` was provided, the issue key exists in the queue. If not, list the queued issues and ask.

---

## Orchestrator ground rules

You are the orchestrator for in-sprint QA on `{{PROJECT_NAME}}`. You dispatch a sub-agent per stage, keep the shared memory, and talk to the user at the defined checkpoints.

1. Delegate every testing stage to a sub-agent through the Agent tool (sequential fallback when sub-agents are unavailable). The orchestrator coordinates and never executes a stage itself.
2. Sub-agents run one stage at a time, and each finishes before the next is dispatched. This holds for the stages of one issue, including in fleet mode (N>1 executors), where issues run concurrently but each worker runs its own four stages in sequence.
3. After every sub-agent finishes, re-read `test-session-memory.md` and give the user a brief summary.
4. A tool failure stops the run: surface the error, do not dispatch the next sub-agent, and wait for the user's instructions.
5. A **blocking** BUG_FOUND (smoke or environment down, data integrity, security-exploitable) pauses the run: present the bug to the user and wait for a decision. A **non-blocking** finding does not pause anything. The Execution subagent logs it and finishes the pass, and you surface it at Stage 2 close. Classify by the "Finding triage" table in `exploration-patterns.md`; a FAIL is not automatically Critical.

---

## With nobody at the keyboard

Several gates below wait for a person. What reaches a person at all is decided by `agentic-qa-core/references/decision-protocol.md`. For the rest:

- A person is present: the gate works as written.
- A supervised worker: the conductor or launcher holds the gate. The worker sends the question through its mailbox (`ask`, `escalation`; see `fleet-conductor.md`) and continues with whatever does not depend on the answer.
- A routine with nobody: the delegating brief is the approval when it covers the decision. Otherwise do the reversible work (reads, local session files, evidence), stop before the first outward or irreversible action, and report where you stopped. Every Jira write is outward: the STP, ATP, ATS and ATR, comments, transitions, bug filing.

| Gate | Worker | Routine without a covering brief |
|------|--------|-----------------------------------|
| Missing `sprint`, unknown `continue-from` key | The launch brief names both; if not, report to the conductor | Build nothing, report the gap |
| Story Explanation, per-issue and round summary | Goes into the worker's report; nothing waits for an OK | Goes into the report; nothing waits for an OK |
| Blocking BUG_FOUND, tool failure | Escalate to the conductor and stop the pass | Stop the pass, record the finding in memory, report |
| Precondition request (Briefing 2 step 5c) | Post it on its own Story; an unknown name goes to the conductor | Post only when the brief covers Jira writes; otherwise note `not requested` and report |
| Recalibration gate (Briefing 4 step 5) | The conductor confirms with the user | No recalibration and no transition; report |
| Deferral OK (Briefing 4 step 2-bis, a Story, Tech Story or Tech Debt with any `DEFERRED (execution)` case) | Ask through the conductor, which asks the owner and returns the pointer to their comment or board answer, never answering itself; until it opens, waiting for owner OK | Only an OK it can open through a pointer the brief carries; otherwise waiting for owner OK; report |
| Unmapped slug (Briefing 2 step 5b, Briefing 4 step 3b), artifact owned by someone else (Briefing 2 step 5a) | Ask through the conductor | Report it (`unmapped_slugs` with `asked: false`, then `bun run jira:sync-workflows`) and leave the artifact as it is |

---

## Part 1 — Sprint plan + STP

Use this when the user answers `sprint-wide` to the mode question and no sprint session pair exists yet. `SKILL.md` §Session Start step 0.5 invokes it automatically. It is a precondition of the skill, never a standalone command.

It produces exactly two things, and neither is a bespoke tracker file:

| Artifact | Address | Schema | Write mode |
|---|---|---|---|
| Sprint plan | `.session/sprint-testing/sprint-<N>/plan.md` | `agentic-qa-core/references/session-management.md` §6 | rewritten wholesale, ONE writer |
| Sprint log | `.session/sprint-testing/sprint-<N>/progress.md` | same doc §7 | append-only |

and mirrors them onto the **STP** issue (`STP: Sprint#{N}: {objective}`, a Test Plan parented to the QA Master Test Plan epic): `plan.md` goes to its **description**, `progress.md` to its **comments**. The parity is the point (see §"STP parity" below).

### Inputs

| Parameter | Required | Description | Example |
|-----------|----------|-------------|---------|
| `sprint_number` | YES | Sprint to plan | `10` |
| `qa_lead` | NO | Defaults to `git config user.name`, ask if missing | `Jane Doe` |
| `previous_sprint` | NO | Prior sprint number, for carryover detection | `9` |

> **Prerequisite**: the sprint roster query in Step 1 is a bulk read, so use `bun run jira:sync-issues jql "<query>"` (it resolves every slug and materializes a per-issue `.md`). Load `/acli` only for the later writes (the STP, transitions). Part 1 runs before per-issue Session Start, so §0.1 has not yet executed: load `/acli` explicitly when a write is reached.

### Steps

1. **Resolve the scope by query, never from a hardcoded issue-type list.** The work types in scope come from the project's own declaration, so a Jira with only `Story` and one with every declared coverable type both work:

   | Step | Source | Rule |
   |---|---|---|
   | a. Declared | `.agents/jira-required.yaml` | every work type with `coverable: true` |
   | b. Named | that work type's `jira_issue_type` | `A \| B \| C` = ORDERED alternatives; the first name the instance actually has wins (the `subtask` entry documents this pattern) |
   | c. Present | `.agents/jira-workflows.json` | the synced catalog of what the instance really exposes; a work type absent here does not exist |
   | d. Missing | none | skip it with a note in `plan.md` §"Risks & open questions". It is not a blocker and not a stop |

   Build the JQL from the surviving names plus the sprint filter. *Illustrative only, do not copy this list anywhere:* an instance exposing every declared coverable type yields `sprint = {N} AND project = {{PROJECT_KEY}} AND issuetype in (Story, Bug, Defect, Improvement, "Tech Story", "Tech Debt")`; an instance with only `Story` yields `issuetype = Story`, a complete run.

2. **Query the roster** via `bun run jira:sync-issues jql "<the query from Step 1>"`: Issue key, Type, Title, Priority, Status, QA Assignee, Developer, Project/Epic, Platform, all read from the synced `.md`. A trivial `[ISSUE_TRACKER_TOOL]` search is enough only when you need nothing beyond key, summary and status; any custom field requires the sync. Sort by Priority DESC, Status ASC.
3. **Classify** each issue's board status (resolve canonical slugs via `.agents/jira-workflows.json`):

   | Canonical Status (Story) | QA Category | Wave |
   |---|---|---|
   | `{{jira.status.story.in_test}}` | Active testing (resume in progress) | Wave 1 |
   | `{{jira.status.story.ready_for_qa}}` | Ready to test | Wave 1 |
   | `{{jira.status.story.qa_approved}}` *with no ATP/ATR linked* | Missing formal testing (retroactive) | Wave 1 (priority) |
   | `{{jira.status.story.in_review}}` | Dev Complete, PR open | Wave 2 |
   | `{{jira.status.story.in_progress}}` | Still in development | Pipeline |
   | `{{jira.status.story.blocked}}` | Defect blocking release (monitor) | Pipeline |
   | `{{jira.status.story.shift_left_qa}}` / `ready_for_dev` / `{{jira.status.story.backlog}}` | Not started | Backlog |
   | `{{jira.status.story.qa_approved}}` *with artifacts* / `ready_for_release` / `deployed_to_production` | Verified / released | Done |
   | `{{jira.status.story.aborted}}` | Cancelled (terminal) | Cancelled |

   Issues already mid-test or queued for QA go to Wave 1, and previously approved issues missing an ATP/ATR get retroactive Wave-1-priority treatment. The slugs above are for the `story` work type; resolve the equivalent slug per work type for the other coverable types (`{{jira.status.<work_type>.<slug>}}`). If the project's substrate lacks a slug (for example no `blocked` status), drop that row and continue.

4. **Detect carryovers** if `previous_sprint` was given. Read the prior sprint's archived log (`.session/.archive/<date>-sprint-testing-sprint-<N-1>/progress.md`) or, when it is gone or was never on this machine, the prior STP's comments via `bun run jira:sync-issues get <STP-KEY> --include-comments`. The STP is the authoritative source; the archive is local and may not exist. For each issue whose last recorded status is not `PASSED` / `CANCELLED` / `Done`: if it appears in the current sprint, mark it a carryover with its prior context; if not, note it as "dropped from sprint" and tell the user.
5. **Organize waves** from the Step 3 table, skipping slugs the project does not expose. Wave 1 is sorted by Priority, then QA assignment; Wave 2 by Priority; Pipeline groups `{{jira.status.story.in_progress}}` and `{{jira.status.story.blocked}}` separately; Backlog, Done and Cancelled follow the table.
6. **Detect QA automation tasks**: `Type = QA Task` or a title containing "E2E Tests" / "Integration Tests", assigned to `qa_lead`. Collect them as their own wave in the queue.
6b. **Assign the executors, and at N>1 the rounds.** The executors answer comes from the second scope question (`SKILL.md` §"Executors: the second axis"), never from a guess.

   | Executors | `Owner` cell | `Pattern` cell | Rounds |
   |---|---|---|---|
   | 1 (default) | `{qa_lead or unassigned}`, exactly as before | `Sequential` | none; the queue is walked in order |
   | N (fleet mode) | the **worker label** that owns the issue (`W1`, `W2`, …) | `Fleet` | inside the current wave, group the `PENDING` rows into rounds of at most `orchestration.max_workers` (`.agents/project.yaml`); record the round number next to the label |

   A **wave** is a Jira-status bucket (Step 3 and Step 5): it decides which issues are eligible and in what order. A **round** is a concurrency group: it decides how many run at the same time. Rounds are numbered inside a wave ("Wave 1, round 2") and restart at 1 when a new wave opens. Wave ordering, wave membership and the Step 3 classification table are identical at N=1 and N>1.

   Two issues whose fixture or data intent would write the same entity never share a round. Split them across rounds (`fleet-conductor.md` §Claims).
7. **Write the sprint session pair** using the two schemas below.
7b. **Resolve the four QA-process epic keys, and cache them back.** Before any sprint-altitude artifact is created, read `.agents/project.yaml` → `qa.qa_epics.*.key`. For every entry still `null` (the shipped state), search the project for an Epic carrying the label in `qa.qa_artifact_label`, matched by the configured `name` (QA Master Test Plan, QA Test Repository, QA Test Artifacts, QA Defect Management). If found, write the key into `qa.qa_epics.<epic>.key` in `.agents/project.yaml` and continue. If absent, create it once per `agentic-qa-core/references/defect-management-doctrine.md` Part 4 "Find-or-create", then cache the key the same way. On one instance (ADR-0006) all four Epics existed in Jira while every `key` was still `null`, so sessions either re-discovered them or proposed duplicates. The cache-back prevents both. This is the conductor's own step: a worker never writes the yaml (`fleet-conductor.md` §2).
8. **Find-or-create the STP** (`SKILL.md` §Session Start 0.7) and seed its description from `plan.md`. If the STP is already present, read it first and update the description in place, so another planner's edit is never overwritten blind.
9. **Report** a short board summary: totals, wave counts, carryovers, and every work type skipped in Step 1d.

### `plan.md` — the sprint's local STP

It follows `agentic-qa-core/references/session-management.md` §6 exactly: the frontmatter below, then the seven H2s in that order. No extra H2s and no substitute file.

```markdown
---
topic_key: session/sprint-testing/sprint-{N}/plan
skill: sprint-testing
scope: sprint-{N}
created_at: {ISO-8601 UTC}
created_by: {model-id}
status: draft
capture_prompt: true
---

## Goal
Run in-sprint QA across the Sprint {N} backlog: {objective}, closing each issue with an ATP, an ATR and a QA verdict.

## Inputs
- JQL scope: `{the query resolved in Step 1}`
- Work types in scope: {resolved names} · SKIPPED (absent from this instance): {names, or "none"}
- Roster: {n} issues · QA lead: {qa_lead} · TMS modality: {jira-xray | jira-native}
- STP: {STP-KEY or "pending creation"}
- Carryovers from Sprint {N-1}: {keys, or "none"}

## Approach
Sprint-wide mode. One nested sub-scope per issue at `.session/sprint-testing/sprint-{N}/<KEY>/`, each running the invariant 4-dispatch cadence (Session Start -> Stage 1 -> Stage 2 -> Stage 3) Sequentially. Waves are executed in order; inside a wave, by the `#` column.

## Phase breakdown
{The QUEUE. One row per issue, in execution order. The four required columns of
 session-management.md §6 plus its standard queue columns (# / Wave / Priority / Owner);
 this table is the assignment board as well as the plan.}

| # | Wave | Phase | Pattern | Dispatch payload pointer | Priority | Owner | Exit condition |
|---|------|-------|---------|--------------------------|----------|-------|----------------|
| 1 | 1 | {KEY} — {title} | Sequential | `.session/sprint-testing/sprint-{N}/{KEY}/` | {priority} | {qa_lead or unassigned} | PENDING |

{Status lives in "Exit condition": PENDING while queued, then PASSED / FAILED / BLOCKED /
 DEFERRED / SKIPPED once Stage 3 closed the issue, or WAITING FOR OWNER OK (shift-right-deferral.md
 §3). These are issue-level queue states, not case
 outcomes (`agentic-qa-core/references/discovery-driven-doctrine.md` §5), and never the ROI verdict. The orchestrator scans for the
 lowest-numbered PENDING to pick the next issue.}

{`Pattern` = `Sequential` at one executor (the default). In fleet mode (N>1 executors) it
 reads `Fleet` and `Owner` carries the worker label plus its round (`W2 (r1)`) per Step 6b.
 Both columns already existed; fleet mode only gives them a second legal value.}

## Risks & open questions
- {risk} — mitigation: {…}
- Work types declared coverable but absent from this instance: {names} — skipped, not blocking.

## Verification checklist
- [ ] Every Wave-1 row reached a terminal status (not PENDING), or reads WAITING FOR OWNER OK and is listed
- [ ] Every closed issue has an ATP, an ATR carrying the Test Environment, and a QA comment
- [ ] Every closed issue appended one `progress.md` entry AND one STP comment
- [ ] STP description reflects the final queue; STP transitioned to its terminal state
- [ ] `STR: Sprint#{N}: Regression Testing` found-or-created at sprint close

## Cross-references
- STP: {STP-KEY}
- Per-issue sub-scopes: `.session/sprint-testing/sprint-{N}/<KEY>/{plan.md, progress.md, test-session-memory.md}`
- `.context/PBI/qa-artifacts/master-test-plan.md`, `business-e2e-context` (journeys + feature catalog)
```

`plan.md` is rewritten wholesale, so it has exactly one writer: whoever plans the sprint. Mid-sprint changes (an issue arrives, a wave is promoted, an owner changes) are appended under `## Changelog` per §6, which is append-only. The body sections above it stay as written, because they record the agreement the sprint started from.

### `progress.md` — the append-only sprint log

It follows `agentic-qa-core/references/session-management.md` §7 exactly. The orchestrator appends one entry per issue close, after Stage 3 is verified. At sprint altitude a "phase" is one issue.

```markdown
---
topic_key: session/sprint-testing/sprint-{N}/progress
skill: sprint-testing
scope: sprint-{N}
---

## Phase {n} — {KEY} {title} — {ISO-8601 UTC}
- status: completed | failed | skipped
- dispatched_as: Sequential
- subagent_report: {verdict} · TCs {passed}/{total} ({rate}) · bugs: {keys or none}
- artifacts_touched: [{ATP-KEY}, {ATS-KEY}, {ATR-KEY}, {bug keys}]
- next: {next KEY | stop}
- notes: {one line — AC gaps, recalibrations, blockers}
```

The log is append-only in both directions, so an entry is never rewritten. A correction is a new entry, exactly as a retry after a failure is (§7 "Why append-only"). The resulting log is the sprint's execution audit.

### STP parity — why the split is exactly this

The sprint pair and the STP issue are one artifact at two addresses:

| Local file | STP surface | Write mode | Writers | Failure mode it avoids |
|---|---|---|---|---|
| `plan.md` | issue **description** | rewritten wholesale | **ONE** (the planner) | two people editing a description overwrite each other |
| `progress.md` | issue **comments** | **append-only, both sides** | every tester | none, because appends never collide |

So each issue close adds one comment carrying the same content as that issue's `progress.md` entry. Two testers closing two issues at once each add a comment and nothing is lost.

When the comment log and a Story's ATR disagree, the ATR wins: it is the artifact of record, and the STP comment is a running log that can lag. Read the log back with `bun run jira:sync-issues get <STP-KEY> --include-comments`.

### Nothing local is a deliverable

`.session/` is gitignored and lives only on the machine that wrote it. The sprint's shareable record is the **STP in Jira** plus the per-issue ATP / ATS / ATR items, so no downstream step may depend on a local file existing.

---

## Part 2 — The per-issue loop

```
ORCHESTRATOR                           SUB-AGENTS
    |
    |-> Read sprint plan.md queue + tail of sprint progress.md
    |-> Pick next issue (see STEP 1)
    |
    |-> Dispatch SESSION START ------> Creates PBI + context.md · session dir + test-session-memory.md
    |-> Report the Story Explanation (no OK awaited)
    |
    |-> Dispatch PLANNING ----------> Updates memory (artifacts, test data)
    |-> Brief user (1-2 lines)
    |
    |-> Dispatch EXECUTION ---------> Updates memory (TC statuses, findings)
    |-> If blocking BUG_FOUND: present, WAIT for user decision
    |   (non-blocking finding: subagent finished the pass; present at Stage 2 close)
    |
    |-> Dispatch REPORTING ---------> Updates memory (final status)
    |-> Verify Checklist
    |-> APPEND one entry to sprint progress.md + one comment to the STP
    |-> Archive the issue sub-scope
    |-> Report the per-issue summary (no OK awaited)
    |-> Loop to next issue
```

This is the loop at one executor, and it is the default.

### The fleet loop (N>1 executors only)

At more than one executor the loop iterates over **rounds** instead of single issues. Everything inside an issue is identical (the same four dispatches, artifacts and gates); it happens inside a launched worker session instead of here.

```
CONDUCTOR                                   WORKERS (one per issue of the round)
    |
    |-> Read plan.md queue + tail of sprint progress.md
    |-> Form the round: current wave, <= max_workers PENDING rows,
    |   no two write-claims on the same entity           (Part 1 Step 6b)
    |-> Conductor-only prep: mint tokens, bulk tracker pull      (fleet-conductor.md §2/§7)
    |-> Seed one brief.md per issue + regenerate launch.txt WHOLE (fleet-conductor.md §4/§5)
    |-> Syntax-check every launch line, then launch the round
    |                                       --> each worker: Session Start -> Stage 1
    |                                           -> Stage 2 -> Stage 3, no checkpoints
    |-> WAIT on the mailbox (end the turn, Orca wakes the conductor; no polling, no monitor)
    |   `ask` -> answer it · `escalation` -> decide · `claim` -> arbitrate + broadcast
    |-> A worker reports done:
    |     verify its checklist (STEP 5)
    |     append ONE sprint progress.md entry + ONE STP comment   (STEP 4, unchanged)
    |     move the queue row off PENDING · archive the sub-scope
    |     release/close that worker IN THE ACT
    |-> Round drained -> present the round summary + dashboard (rows waiting for owner OK listed), no OK awaited
    |-> Next round; wave advances only when its rounds are exhausted
```

Four things hold in the fleet loop:

- STP parity is untouched, and the conductor makes both sprint-altitude writes (`fleet-conductor.md` §10 explains why one writer is kept although appends cannot collide).
- STEP 4, STEP 5, STEP 6 and STEP 7 below are unchanged. They run per closed issue and at sprint close, whoever executed the issue.
- A worker never talks to the user. Per-issue detail goes into the round summary, which is reported and does not stop the next round.
- A finished worker is closed immediately, not at the end of the round.

### STEP 1 — Auto-detect the next issue

Read the sprint `plan.md` queue (`## Phase breakdown`) and the tail of the sprint `progress.md`, in this order:

1. If `continue-from` was provided, jump directly to that issue.
2. Retroactive rows: issues in a tested state with no ATP/ATR (Wave 1 priority per Part 1 Step 3). Process these first.
3. Current wave (Wave 1 by default): the lowest-numbered row still `PENDING` in its Exit condition.
4. If the current wave is done, check whether a new wave has formed and repeat.

`progress.md` is the authority on what actually closed. A row still reading `PENDING` whose key already has a `completed` entry means the queue was not updated: trust the log and say so.

Once chosen, note key, type, title and priority, check for an existing `test-session-memory.md` (an interrupted session), and tell the user which issue was chosen and why.

### STEP 2 — Dispatch sub-agents per workflow

| Issue Type | Sub-agent 1 | Sub-agent 2 | Sub-agent 3 | Sub-agent 4 |
|-------------|-------------|-------------|-------------|-------------|
| Any coverable non-Bug work type | Session Start | Stage 1 Planning (Feature) | Stage 2 Execution | Stage 3 Reporting |
| Bug | Session Start | Bug Planning (Phase 1: Triage + Planning) | Bug Execution (Phase 2) | Bug Reporting (Phase 3) |

---

## Sub-agent prompt templates

Every dispatch uses the **7-component briefing format** defined in `.agents/skills/agentic-qa-core/references/briefing-template.md` (Goal / Context docs / Project Standards (auto-resolved) / Skills to load / Exact instructions / Report format / Rules). The four briefings below cover the per-issue cadence (Session Start -> Stage 1 -> Stage 2 -> Stage 3) and are used verbatim in both modes: single-issue runs them once, sprint-wide loops them per Wave 1 PENDING row. The detailed steps live in the stage-specific references.

> **Variable resolution**: `<TICKET_KEY>`, `<EPIC_KEY>`, `<EPIC_SLUG>`, `<STORY_SLUG>`, `<PBI_FOLDER>`, `<SESSION_DIR>`, `<ENV>` are session variables the orchestrator fills before dispatch. `{{PROJECT_KEY}}`, `{{WEB_URL}}`, `{{API_URL}}`, `{{API_MCP}}`, `{{DB_MCP}}` resolve from `.agents/project.yaml` per `AGENTS.md` §"Project Variables".
>
> | Variable | Resolves to | Holds |
> |---|---|---|
> | `<PBI_FOLDER>` | `.context/PBI/epics/EPIC-<EPIC_KEY>-<EPIC_SLUG>/stories/STORY-<TICKET_KEY>-<STORY_SLUG>/` (module = Epic, 1:1) | The Jira cache for this ticket, plus local-only `context.md` and `evidence/`. Regenerable with `bun run jira:sync-issues`. |
> | `<SESSION_DIR>` | `.session/sprint-testing/<scope>/` where `<scope>` is `<TICKET_KEY>` (single-issue) or `sprint-<N>/<TICKET_KEY>` (sprint-wide) | Session state: `plan.md`, `progress.md`, and `test-session-memory.md`. In sprint-wide mode the parent directory `.session/sprint-testing/sprint-<N>/` holds the sprint's own `plan.md` + `progress.md`, which the orchestrator owns and no sub-agent writes. |
>
> The table shows them relative. The orchestrator resolves both to absolute paths under `<<PRIMARY_ROOT>>` (`.agents/README.md` §"Checkout roots") before dispatch, so a worker in a worktree still writes to the primary checkout. They are separate on purpose: `<PBI_FOLDER>` is a cache that a re-sync overwrites wholesale, so anything a resume depends on lives in `<SESSION_DIR>`.

> **Environment override**: every briefing resolves `{{WEB_URL}}` / `{{API_URL}}` through `test-session-memory.md` §Environment first. If `WEB_URL_OVERRIDE` / `API_URL_OVERRIDE` is set there (not `none`), use it instead of the `project.yaml` active-env value. It is a session-only ad-hoc URL (broken staging, preview deploy, hotfix branch) the user authorized, never written to `.agents/project.yaml`, and distinct from `active_env` switching, which picks a *named* env. Session Start records it once and all four dispatches read it.

> **Skill-loading invariant**: every briefing that writes via `[ISSUE_TRACKER_TOOL]` requires `/acli`, and every briefing that touches `[TMS_TOOL]` in Modality jira-xray also requires `/xray-cli`. Detailed reads (ticket detail, ACs, ATP/ATR, comments) use `bun run jira:sync-issues get <KEY> --include-comments` and the synced `.md`, not `/acli`. The orchestrator loads `/acli` once at Session Start §0.1 and sub-agents inherit its registry, but each briefing's "Skills to load" line still lists it so the dispatch is self-contained.

> **Bug-vs-Feature divergence**: the Stage 1 briefing applies the veto + risk-score decision tree only when `<TICKET_TYPE>` is `Bug`; for Feature/Story tickets it produces the full ATP per `acceptance-test-planning.md` Phases 1-7. The Stage 2 and Stage 3 briefings keep the same shape, and their internal step list adapts (smoke + reproduce + regression vs smoke + triforce; Template C/D vs PASSED/FAILED comment).

### Briefing 1 — Session Start subagent

```
Goal: Fetch ticket <TICKET_KEY> from the issue tracker, load relevant context, create the PBI folder, and return a session-start report.

Context docs:
  - <<REPO_ROOT>>/AGENTS.md (§"Local Context (PBI)" folder convention)
  - <<REPO_ROOT>>/.context/PBI/qa-artifacts/master-test-plan.md
  - `bun run context:map business-data-context` / `business-e2e-context` / `business-api-context` (the business maps, through the reader)
  - <<REPO_ROOT>>/.agents/skills/sprint-testing/references/session-entry-points.md
  - <<REPO_ROOT>>/.agents/project.yaml (project metadata + active env)

Skills to load: none required for the read (detailed fetch uses bun run jira:sync-issues, not /acli)

Exact instructions:
  1. Fetch detail: `bun run jira:sync-issues get <TICKET_KEY> --include-comments`, then read the synced `.md` files (story.md, acceptance-criteria.md, comments.md, etc.) to capture: type, summary, AC list, status, components, fix-version, comments. Never use `acli workitem view` for custom fields.
  2. Determine <EPIC_KEY> / <EPIC_SLUG> (module = Epic, 1:1) from the parent epic + components/labels per session-entry-points.md §"Step 4 — Module context".
  3. Generate <STORY_SLUG> (max 5 words, kebab-case) from the ticket summary.
  4. Create <PBI_FOLDER> with the hand-authored (non-Jira) files only:
       - context.md (session notes + "Open questions" section, populated per session-entry-points.md §"Step 7")
       - evidence/ (empty directory)
     The Jira-mirrored files (story.md, acceptance-criteria.md, acceptance-test-plan.md, comments.md, ...) are materialized by the sync in Step 1. Never hand-write them.
     Create <SESSION_DIR> with:
       - test-session-memory.md (template from this reference §"test-session-memory.md template")
     It belongs in <SESSION_DIR>, not in <PBI_FOLDER>: a re-sync overwrites the PBI cache
     wholesale, and this file is the payload every resume and every sub-agent reads.
  5. Extract Team Discussion from the synced comments.md per session-entry-points.md §"Step 1b" rules.
  6. For Bug tickets: include the bug-specific fields (steps to reproduce, expected vs actual) in context.md.
  7. Write the Story Explanation into test-session-memory.md (the orchestrator reports it to the user without waiting for a reply).

Report format:
  {
    "ticket_key": "<TICKET_KEY>",
    "type": "Story | Bug | Task | ...",
    "epic_key": "<EPIC_KEY>",
    "epic_slug": "<EPIC_SLUG>",
    "pbi_folder": "<absolute path>",
    "memory_path": "<SESSION_DIR>/test-session-memory.md",
    "ac_count": <int>,
    "open_questions": [...],
    "ticket_summary": "...",
    "story_explanation": "<verbatim text written to memory>",
    "readiness": "READY | BLOCKED",
    "inbox_check_required": true|false,
    "checklist": "X/Y"
  }

Rules:
  - Do not modify the issue in the issue tracker. This is a read-only operation: no comments, no transitions.
  - Load only the docs listed above, not all of .context/.
  - Session Start §0.6 already gated environment reachability on the orchestrator side before this dispatch, so do not re-probe the env. If the ticket depends on email, a magic link or an auth token, set inbox_check_required=true so the orchestrator runs (or has run) the inbox receive-check before Stage 1.
  - Critical Rule #1 (credentials by NAME, never by value): if any tool needs auth, reference the variable name; never open .env, print or hardcode a value.
  - Never ask the user for confirmation. The orchestrator handles user interaction.
```

### Briefing 2 — Stage 1 Planning subagent

```
Goal: Produce ATP, risk-triage, and draft TCs for <TICKET_KEY> in <PBI_FOLDER>; for Bug tickets, apply the veto + risk-score decision tree before producing the ATP.

Context docs:
  - <PBI_FOLDER>/context.md (output of Session Start)
  - <SESSION_DIR>/test-session-memory.md (READ FIRST, shared memory)
  - <<REPO_ROOT>>/.agents/skills/sprint-testing/references/acceptance-test-planning.md
  - `bun run context:map business-e2e-context --section <journey-id>` (the journey this story sits in)
  - `bun run context:map business-api-context` (if API-affecting; `--section <group-id>` for one endpoint group)
  - <<REPO_ROOT>>/.context/PBI/epics/EPIC-<EPIC_KEY>-<EPIC_SLUG>/module-context.md (if it exists)

Skills to load: /acli (for ATP/ATR WRITE + Story link); in Modality jira-xray also /xray-cli (for [TMS_TOOL] Test Plan / Test Execution issues). Detailed reads (ACs, parent feature plan) use bun run jira:sync-issues, not /acli.

Exact instructions:
  1. Bug branch: run the veto decision tree per acceptance-test-planning.md §"Phase 0 — Triage" (SKIP -> emit veto_outcome=skip, write minimal Bug Analysis, exit; REQUIRE -> continue).
  2. Risk triage per acceptance-test-planning.md §"0.2 Risk score" (LOW / MEDIUM / HIGH); each outline carries its Phase 3 Priority (Critical / High / Medium / Low).
  3. Translate ACs into ATP rows (one row per testable behavior); apply Phases 1-4 of acceptance-test-planning.md (Critical Analysis, Story Quality, Refined ACs, Test Outlines).
  4. Draft TC outlines (summary + steps + expected). TC work items follow SKILL.md §"TC creation timing" (step 5 + Rules); persistent regression TCs are formalized in Stage 4 (test-documentation).
  5. Create ATP + ATS + ATR per the modality branch in acceptance-test-planning.md §"Phase 6 — Traceability + Ticket updates":
       - Modality jira-xray, Set-first order (AUTHORITATIVE):
           ① Create the sprint Test issues per the TC-timing rule, then [TMS_TOOL] Find-or-create TestSet `ATS: <TICKET_KEY>: {title}` (parent QA Test Artifacts, components inherited from the Story, mandatory) holding ALL of them (Xray-internal membership PLUS one TC->ATS `test` link per TC, traceability-linking.md §9). Link ATS->Story via the `test` slug: this is THE coverage link (it fills the Xray coverage panel).
           ② [TMS_TOOL] Find-or-create TestPlan `ATP: <TICKET_KEY>: {title}` (parent QA Master Test Plan) FROM the {{jira.acceptance_test_plan}} field content the shift-left pass left (pre-sprint the ATP lives ONLY in the field; author fresh, item + field, when the field is empty).
           ③ Derive the ATP's and the ATR Execution's test lists FROM the ATS membership, never as three independent id lists.
           ④ [TMS_TOOL] Create Execution `ATR: <TICKET_KEY>: Story Testing` (parent QA Test Artifacts), always carrying the Test Environment from `active_env` in .agents/project.yaml (or the session env switch). No ATR without an environment (hard gate: agentic-qa-core/references/stage-gates.md §Stage 1).
           ATP->Story and ATR->Story links stay administrative ([ISSUE_TRACKER_TOOL] Link Issues; zero coverage).
       - Modality jira-native: [ISSUE_TRACKER_TOOL] Update Issue with {{jira.acceptance_test_plan}} field (or `## Acceptance Test Plan (ATP)` fallback comment when the field is absent).
  5a. Assignee = self on every artifact created in step 5 (ATP, ATS, ATR, each `Test`), set at create time: `agentic-qa-core/references/artifact-lifecycle.md` §2. Xray refuses membership edits on a Test Plan the caller does not own, so an unassigned ATP cannot have its test list updated later. If a find-or-create returns an artifact owned by someone else, do not reassign it: surface it and ask.
  5b. Leave every artifact in its Stage-1 status (`agentic-qa-core/references/artifact-lifecycle.md` §1). An artifact frozen where `create` dropped it is the defect this step exists to prevent:
       - each sprint `Test`: `{{jira.transition.test_case.start_design}}` then `{{jira.transition.test_case.ready_to_run}}` -> `{{jira.status.test_case.ready}}`, parented to the **QA Test Repository** epic (`qa.qa_epics.test_repository_epic`).
       - ATP: `{{jira.transition.test_plan.designed}}` -> `{{jira.status.test_plan.ready}}`.
       - STP (sprint altitude, once the sprint scope is set): `{{jira.transition.test_plan.designed}}` -> `{{jira.status.test_plan.ready}}`.
       - ATS stays `{{jira.status.test_set.designing}}` (it stays open through Stage 3 as the hand-off marker to Stage 4); ATR stays `{{jira.status.test_execution.active}}` (the run has not happened yet). Both are deliberate: state them, do not "fix" them.
       On an unmapped slug run the fallback in `agentic-qa-core/references/artifact-lifecycle.md` §4 (list the live transitions, ask ONE AskUserQuestion, fire the live id, recommend `bun run jira:sync-workflows`). Never skip silently.
  5c. Request every precondition another person owes, per acceptance-test-planning.md §"Request the preconditions other people owe": one comment on the Story naming the cases, the person and the date needed, read back, then noted under each case.
  6. Materialize the local cache per modality (a read-only cache, never hand-written), then read it back to confirm:
       - Modality jira-native: `bun run jira:sync-issues get <TICKET_KEY> --include-comments` -> <PBI_FOLDER>/acceptance-test-plan.md
       - Modality jira-xray: `bun run jira:sync-issues get <ATP_KEY>` -> .context/PBI/test-plans/ATP-<ATP_KEY>-<slug>.md (the Test Plan issue; its description holds the ATP body)
         Filename note: the acronym prefix comes from a conforming ladder title; a Plan or Execution whose title does not follow the grammar keeps the legacy TESTPLAN- / TESTEXEC- / RETESTEXEC- prefix.
  7. Update <SESSION_DIR>/test-session-memory.md sections: TMS Artifacts, Test Data, Stage Results > Planning, Checklist > Planning.

Report format:
  {
    "atp_path": "<PBI_FOLDER>/acceptance-test-plan.md (jira-native) | .context/PBI/test-plans/ATP-<ATP_KEY>-<slug>.md (jira-xray)",
    "atp_id": "<TMS issue key | story-field>",
    "ats_id": "<TMS issue key | null (jira-native without Test Set work type)>",
    "atr_id": "<TMS issue key | story-field>",
    "atr_environment": "<active_env value set on the Execution, MANDATORY in jira-xray>",
    "statuses": { "tests": "ready|<actual>", "atp": "ready|<actual>", "ats": "designing", "atr": "active", "stp": "ready|n/a" },
    "assignees_set": true|false,
    "unmapped_slugs": [{ "slug": "...", "asked": true|false, "resolution": "live id <n> | skipped by user" }],
    "light_verifier": "8/8 (N/A: <stated reasons>)",
    "atc_drafts": [{ "title": "...", "type": "Positive|Negative|Boundary|Edge", "priority": "Critical|High|Medium|Low" }],
    "risk_level": "LOW|MEDIUM|HIGH",
    "veto_outcome": "proceed | skip | require | escalate",
    "ac_gaps": [...],
    "precondition_requests": [{ "cases": [...], "what": "...", "from": "<person>", "needed_by": "<date>", "record": "<comment link> | not requested: <why>" }],
    "open_questions": [...],
    "checklist": "X/Y"
  }

Rules:
  - Do not execute any test; Stage 2 owns execution.
  - A case that needs a precondition another person owes is requested in this stage (step 5c); a routine whose brief does not cover Jira writes posts nothing and reports it as not requested.
  - TC timing depends on the modality (SKILL.md §"TC creation timing"). Modality jira-native: outlines only, no `Test` work items (Stage 4 / test-documentation owns those). Modality jira-xray: create the sprint Test issues and the ATS in the Set-first order (promoting persistent regression tests still belongs to Stage 4).
  - Never create the ATR without its Test Environment (`active_env`): an environment-less Execution fails the Stage-1 DoD gate.
  - Never leave a created artifact in its `create` status or without an assignee (artifact-lifecycle.md §1 + §2); close the stage with the light stage verifier (§5).
  - Critical Rule #2 (Plan Before Coding): the outputs are plans and outlines, no test code.
  - Surface open_questions to the orchestrator instead of guessing AC behavior.
  - Source order: the Jira field (or the `## Acceptance Test Plan (ATP)` fallback comment) is canonical. <PBI_FOLDER>/acceptance-test-plan.md is a read-only cache emitted by bun run jira:sync-issues and is never hand-written.
```

### Briefing 3 — Stage 2 Execution subagent

```
Goal: Run smoke pass + triforce exploration (UI / API / DB) for <TICKET_KEY> against the <ENV> environment; capture evidence; surface any BUG_FOUND.

Context docs:
  - <PBI_FOLDER>/acceptance-test-plan.md (the ATP from Stage 1, a Jira-synced cache; Modality jira-xray: .context/PBI/test-plans/ATP-<ATP_KEY>-<slug>.md)
  - <SESSION_DIR>/test-session-memory.md (READ FIRST, shared memory)
  - <PBI_FOLDER>/context.md
  - <<REPO_ROOT>>/.agents/skills/sprint-testing/references/exploration-patterns.md
  - <<REPO_ROOT>>/.agents/skills/ui-testing/references/ui-exploration.md (only if the UI surface is in scope)
  - <<REPO_ROOT>>/.agents/skills/api-testing/references/api-exploration.md (only if the API surface is in scope)
  - <<REPO_ROOT>>/.agents/skills/db-testing/references/db-exploration.md (only if the DB surface is in scope)
  - <<REPO_ROOT>>/.agents/skills/sprint-testing/references/preflight-gate.md
  - <<REPO_ROOT>>/.agents/project.yaml (active env URLs and MCP names)
  - `bun run context:map business-data-context --section <id>` (entity flows for DB exploration)

Skills to load: `ui-testing` (with /playwright-cli) for the UI leg, `api-testing` for the API leg and `db-testing` for the DB leg, each only if Stage 1 selected that surface (a full-stack ticket loads all three); the active environment's API and DB MCPs ({{API_MCP}} and {{DB_MCP}} from project.yaml). For Bug tickets in Modality jira-xray: also /xray-cli (repro-Test creation at fix-verification time, step 7) + /acli (the Bug<->Test link).

Exact instructions:
  1. Mark the ticket as actively testing (driven by the substrate, idempotent, non-blocking). Resolve `{{jira.transition.<work_type>.start_testing}}` and `{{jira.status.<work_type>.in_test}}` from `.agents/jira-workflows.json` (per AGENTS.md §"Project Variables"). Call `[ISSUE_TRACKER_TOOL] Get Transitions` for `<TICKET_KEY>`. Skip, and emit `skipped_reason`, if any of these hold:
       - the current status already equals `{{jira.status.<work_type>.in_test}}`: `"already_in_test"`
       - the substrate slug is undefined for `<work_type>` (e.g. Bug work types without an intermediate in-testing state): `"no_in_test_state_for_<work_type>"`
       - the resolved transition id is not available from the current status: `"transition_not_available_from_<current_status>"`
     Otherwise execute `[ISSUE_TRACKER_TOOL] Transition Issue` with the resolved transition id and append `{ when: "pre-smoke", from, to, transition_id }` to `Stage Results > Execution > Transition Trail` in `test-session-memory.md`. Never abort Stage 2 on this step: surface the skip reason in the report and proceed.
  1a. Record QA ownership when the Story is taken into testing (per `agentic-qa-core/references/defect-management-doctrine.md` Part 2). `{{jira.qa_assignee}}` is the record of the QA who followed the Story, normally filled in Shift-Left and kept for its whole life. Read the current value first (from the synced `.md` or a GET). If it is empty, set it to the authenticated session user (the same identity that becomes `reporter`). Never overwrite an existing owner except on an explicit, justified handover. Customfield write mechanics (REST `PUT`, read-before-write) are in doctrine Part 6 + `/acli`. This step is non-blocking: if the owner cannot be set, surface a skip reason in the report and proceed.
  1b. The native `assignee` follows the dev model: the dev moves it to the QA when the Story reaches Ready For QA, and a transition that puts the QA in `assignee` is expected, so do not restore a previous owner. If the Story is in testing and `assignee` is still someone else, say so in the report and ask before reassigning. Full rule: `agentic-qa-core/references/defect-management-doctrine.md` Part 2 §"Native `assignee` follows the dev model".
  2. Configure evidence. Leave the shared `.playwright/cli.config.json` alone: its `outputDir` stays at the tool-owned directory it ships with (`agentic-qa-core/references/evidence-conventions.md` §1 Bucket A + §5). Every capture carries its full destination path into <PBI_FOLDER>/evidence/, which is mandatory anyway because `outputDir` does not apply to `.png`. For the browser, use a named session per ticket (`-s=<KEY>`, in memory under the shipped config, so the name is the isolation) that `state-load`s `<repo>/.auth/<env>-<role>.json` for each role. Canon: `agentic-qa-core/references/browser-sessions.md`.
  3. Smoke (5-10 min, always first): validate the happy path of every Critical-priority outline. If smoke fails, emit smoke_result=fail and stop; do not proceed to deep exploration.
  4. Triforce UI: explore edge cases, empty states, validation errors per `ui-testing/references/ui-exploration.md` §1.
  5. Triforce API: hit the relevant endpoints with valid + invalid + boundary payloads via the API MCP per `api-testing/references/api-exploration.md` §2.
  6. Triforce DB: verify state changes via the DB MCP for write-side ATCs per `db-testing/references/db-exploration.md` §3.
  7. Bug branch: replace steps 4-6 with reproduce-original, then verify-fix, then (Modality jira-xray) create the repro `Test` now, at fix-verification time (ONE by default, 1:N only if the scope genuinely covers distinct conditions), link it Bug<->Test via the `test` slug, add it to the retest Execution and record its run PASSED/FAILED, then a regression pass on adjacent areas, then DB cross-validation if it is a data-integrity bug (per session-entry-points.md §"Bug workflow Phase 2").
  8. Capture evidence (screenshots, traces, response samples) under <PBI_FOLDER>/evidence/ using the naming rule from exploration-patterns.md.
  9. For each defect found, build a BUG_FOUND entry with severity, repro steps and evidence paths, and classify it `blocking` or `non-blocking` per the "Finding triage" table in exploration-patterns.md. A FAIL is not automatically Critical: assign severity per reporting-templates.md §1.4. A **blocking** finding (smoke/env down, data integrity, security-exploitable) stops the pass: emit it and stop. A **non-blocking** finding is logged and the pass continues to completion; report all of them together.
  10. Update <SESSION_DIR>/test-session-memory.md sections: Stage Results > Execution, Bugs Found, Observations, Checklist > Execution.

Report format:
  {
    "start_test_transition": { "executed": true|false, "from": "<status>", "to": "<status>", "transition_id": "<id|null>", "skipped_reason": null|"<reason>" },
    "smoke_result": "pass | fail | partial",
    "triforce": {
      "ui": [{ "atc": "...", "result": "PASSED|FAILED", "evidence": [...] }],
      "api": [{ "endpoint": "...", "result": "PASSED|FAILED", "evidence": [...] }],
      "db": [{ "query": "...", "result": "PASSED|FAILED", "evidence": [...] }]
    },
    "tc_results": { "passed": <int>, "failed": <int>, "blocked": <int>, "deferred": <int>, "dropped": <int>, "total": <int> },
    "pass_completed": true|false,
    "bugs_found": [{ "summary": "...", "severity": "critica|mayor|moderada|menor|trivial", "blocking": true|false, "evidence_paths": [...], "repro_steps": "..." }],
    "blockers": [...],
    "checklist": "X/Y"
  }

Rules:
  - `severity` is an option slug of `{{jira.severity}}` (the five impact levels of `agentic-qa-core/references/defect-management-doctrine.md` Part 5.1), never a Priority word: Priority is derived from it at filing time.
  - Do not file the bug in the issue tracker yet. Stage 3 handles filing per the bug-report template in reporting-templates.md.
  - Mark PASSED or FAILED only on observation in the environment the case's precondition names; otherwise the case is NOT RUN through the blocking ladder (`agentic-qa-core/references/discovery-driven-doctrine.md` §5), never FAILED.
  - Before writing a case BLOCKED or DEFERRED (execution), run the unblock preflight and put its record under the case in test-session-memory.md.
  - A precondition nobody requested and nothing shows as due is posted on the Story with a needed-by date (the date this Story's execution must finish); the case stays BLOCKED until that date passes. Not posted means it stays BLOCKED.
  - Do not modify production data. For write-side checks use staging entities flagged in the ATP.
  - Critical Rule #1 (credentials by NAME, never by value): use each credential through its variable name; never open .env, print or hardcode a value.
  - Identity: every role signs in through the app's own login only (UI form -> `.auth/<env>-<role>.json`, or `bun run api:login --role <role>`). Never obtain a session through a service-role / admin key, an admin user-management API, a server-generated magic link or reset token, a locally signed JWT or a database session row. Seeding test DATA through API / DB stays allowed. An auth story runs end to end through a real inbox (`/resend-cli`). A check that seems to need a shortcut is a blocker to report, not a step to take (`agentic-qa-core/references/browser-sessions.md` §4).
  - A blocking finding (env down, auth failure, infra issue, data corruption, security-exploitable) stops the pass: surface it to the orchestrator and do not auto-retry. A non-blocking one is logged and the pass finishes (pass_completed=true), per step 9.
```

### Briefing 4 — Stage 3 Reporting subagent

Before this dispatch, rerun the preflight on every case `BLOCKED` on a late precondition request whose needed-by date has passed (`preflight-gate.md` §3).

```
Goal: Fill the ATR, post the QA comment, transition the issue, and file bug reports for <TICKET_KEY>.

Context docs:
  - <PBI_FOLDER>/acceptance-test-plan.md (ATP, a Jira-synced cache; Modality jira-xray: .context/PBI/test-plans/ATP-<ATP_KEY>-<slug>.md)
  - <SESSION_DIR>/test-session-memory.md (READ FIRST, shared memory; contains Stage 2 results)
  - <PBI_FOLDER>/evidence/ (Stage 2 evidence)
  - <PBI_FOLDER>/context.md (ticket summary)
  - <<REPO_ROOT>>/.agents/skills/sprint-testing/references/reporting-templates.md
  - <<REPO_ROOT>>/.agents/skills/sprint-testing/references/shift-right-deferral.md (only when a case of a Story, Tech Story or Tech Debt is DEFERRED (execution))
  - <<REPO_ROOT>>/.agents/skills/sprint-testing/references/preflight-gate.md (only when a case is BLOCKED or DEFERRED (execution))
  - <<REPO_ROOT>>/.agents/jira-fields.json (custom field IDs for ATR/ATP, Modality jira-native only)

Skills to load: /acli (issue updates + comments + transitions + bug creation); in Modality jira-xray also /xray-cli (only when ATR is an Xray Test Execution and Test Run statuses must be updated).

Exact instructions:
  1. Compile the TC summary from test-session-memory.md (total, PASSED, FAILED, pass rate).
  2. Author the ATR body from the template in reporting-templates.md §"ATR Test Report body". Do not hand-write a local file: it is materialized from the sync in step 3a.
  2-bis. Deferral branch, run before step 3 when a Story, Tech Story or Tech Debt has any case `DEFERRED (execution)` and no confirmed FAIL (settle a recalibration, step 5, first). Per shift-right-deferral.md:
        a. Post the notice comment on <TICKET_KEY> (reporting-templates.md §3.6) and read it back; reuse one already posted for the same case ids. A routine whose brief does not cover it posts nothing.
        b. Look for the owner's OK (the owner signs the transition: whoever launched the session, or whom the brief names), given after the notice and covering the listed case ids. With the owner at the keyboard of the session running this stage, their own answer there counts, typed in its chat or picked in the harness's structured-question tool on a question listing the case ids (never a default or timed-out prompt): record it with its timestamp and the words `owner OK given in session` (your briefing quotes it only in that case, with the time; the record is the agent's and no verifier can open it, so the guarantee is the owner's presence). With nobody at that keyboard (a fleet worker, a conductor relaying, a routine) only their comment on the item or their answer on the Sprint Board counts: your briefing or launcher only carries its pointer, never stands in for the owner's words. Open the pointer and record what you read (shift-right-deferral.md §3 "Checking the OK and the record": for a comment, id, author and timestamp from Jira; for a board answer, the event and who wrote it; it proves the record did not come through the board CLI, not who typed it, so prefer the comment when both exist), and check each deferred case's preflight record names what was tried with its evidence pointer. Neither an in-session answer nor a pointer that opens means pending. A comment an agent session posted never counts, even from the owner's account. You never write or grant it.
        c. OK pending: the item is waiting for owner OK (shift-right-deferral.md §3). Update the ATR body (result `WAITING FOR OWNER OK`) and run statuses but do NOT complete it, SKIP step 3b (ATP and ATS stay as they are), do NOT post the pass result comment (step 4), do NOT transition (step 5). A Story stays in `{{jira.status.story.in_test}}`, a tech item in review. On the Sprint Board: `needs-you` with the case ids and `--by <writer>`, `verdict` BLOCKED with `--by <writer>` (`worker` in a fleet, else `conductor`), and `hold --reason other --on` the owner, never PASSED. Emit `transition_skipped: "deferral_ok_pending"` and report the pending cases.
        c-bis. OK refused: the deferral is not accepted (shift-right-deferral.md §3 "A refused OK"). The listed cases return to `BLOCKED` with the owner's answer recorded, the result is `BLOCKED`, and step 3 completion, step 3b, the pass comment and the transition do not run. The item stays in test and keeps waiting on the precondition like any block. Emit `transition_skipped: "deferral_refused"`.
        d. OK verified (in session, or pointer opened): apply the `qa.deferral.label` label, read it back, cite in the ATR body the pointer and what you read, or the in-session record, set result `PASSED WITH DEFERRALS`, on a Sprint Board record, each with `--by conductor|worker`, `bun run board unhold <TICKET_KEY>`, `bun run board verdict <TICKET_KEY> "PASSED WITH DEFERRALS"` and `bun run board deferral-ok <TICKET_KEY> --cases <ids> --pointer "<pointer>"` (`unhold` clears the hold, and the verdict and the OK decide the lane; an open `needs-you`: shift-right-deferral.md §4 step 3; no board record stands in for opening the pointer), and continue with step 3. After the sign-off (`qa_sign_off`, or `test_finished` for a tech item), write the shift-right plan rows (shift-right-deferral.md §5); a fleet worker sends them to the conductor instead.
  3. Update the ATR in TMS:
       - Modality jira-xray: [TMS_TOOL] Update Test Execution / Run statuses, then transition the Execution: `[ISSUE_TRACKER_TOOL] Transition: {{jira.transition.test_execution.complete}}` (`active` -> `close`). "Mark complete" is the transition: an ATR left at `{{jira.status.test_execution.active}}` reads as a run still in progress.
  3-bis. Run statuses are per-project vocabulary, so read them and do not assume them. One instance (ADR-0006) accepted only `TODO`, `EXECUTING`, `PASSED`, `FAILED` and rejected `BLOCKED` and `ABORTED` with a bare validation error and no list of accepted values. On the first status write of the session, use the project's own vocabulary (the TMS skill's status list for this instance, or one probe). When a value is rejected, do not retry variants: leave an unexecuted run `TODO` (never `FAILED`, because FAILED claims an observation) and write the ladder reason into the ATR body (`DEFERRED (execution) <date> by QA decision: <reason>; follow-up <KEY>`) per `reporting-templates.md` §2.4, plus the same reason in the Findings list. The reason text is what the reader needs; the enum value is only a filter, and a blocked case is never dropped silently because its status would not fit.
       - Modality jira-native: [ISSUE_TRACKER_TOOL] Update Issue with {{jira.acceptance_test_results}} field (or `## Acceptance Test Results (ATR)` fallback comment when the field is absent).
  3b. Close the ATP and hand the ATS to Stage 4 (`agentic-qa-core/references/artifact-lifecycle.md` §1), Modality jira-xray:
        - ATS: write the fields Stage 3 knows (the analysis and the outline it authored), leave the ROI-dependent ones empty and do NOT fire `{{jira.transition.test_set.done}}`. The ATS stays `designing` as the hand-off marker to `/test-documentation`, which closes it after the ROI verdict.
        - ATP: results are in, so `[ISSUE_TRACKER_TOOL] Transition: {{jira.transition.test_plan.complete}}` (`ready` -> `completed`). If the ATP is still at `{{jira.status.test_plan.planning}}` (Stage 1 skipped its transition), fire `{{jira.transition.test_plan.designed}}` first, because `complete` is only available from `ready`.
        On any unmapped slug run the `artifact-lifecycle.md` §4 fallback: list the live transitions, ask ONE AskUserQuestion, fire the live id on yes, and recommend `bun run jira:sync-workflows`. Never skip silently. Modality jira-native has no items at this altitude: state N/A.
  3a. Materialize the local cache per modality (a read-only cache, never hand-written), then read it back to confirm:
        - Modality jira-native: `bun run jira:sync-issues get <TICKET_KEY> --include-comments` -> <PBI_FOLDER>/acceptance-test-results.md
        - Modality jira-xray: `bun run jira:sync-issues get <ATR_KEY>` -> .context/PBI/test-executions/ATR-<ATR_KEY>-<slug>.md (the Test Execution issue; its description holds the ATR body)
  4. Post the QA comment on <TICKET_KEY> via [ISSUE_TRACKER_TOOL] Add Comment using the matching template from reporting-templates.md (Story PASSED/FAILED, or Bug Template C/D).
  5. Transition <TICKET_KEY> via [ISSUE_TRACKER_TOOL] Transition Issue, resolved from the substrate:
       - A Story, Tech Story or Tech Debt with any `DEFERRED (execution)` case takes its PASSED transition (`qa_sign_off`, or `test_finished` for the tech types; a recalibrated one included) only after step 2-bis d: notice posted, the owner's OK opened and cited in the ATR, label read back.
       - Tech Story / Tech Debt PASSED: `{{jira.transition.tech_story.test_finished}}` / `{{jira.transition.tech_debt.test_finished}}` (`in_review` -> `automated`).
       - Story PASSED: `{{jira.transition.story.qa_sign_off}}` (`in_test` -> `qa_approved`).
       - Bug PASSED, the repro case observed `PASSED`: `{{jira.transition.bug.retest_passed}}` (`ready_for_qa` -> `closed`). A bug retest never closes on a deferral: otherwise leave it in `{{jira.status.bug.ready_for_qa}}`.
       - Story FAILED, recalibration gate first. When the failing TC is security/auth/framework-default class, run the §5.0 recalibration gate (`reporting-templates.md`) before transitioning: state the mitigation hypothesis, cite one verification fact, and surface it to the user. If the finding is recalibrated to a non-defect (hypothesis confirmed, fact cited, user OK), treat it as GO-with-debt: set `result = "PASSED WITH ISSUES"` (with any deferral the result is `PASSED WITH DEFERRALS` and the recalibration goes in Observations), take the Story PASSED transition (`qa_sign_off`, `in_test` -> `qa_approved`), do not fire `defect_reported`, and record the gate outcome in the ATR (file a low-priority follow-up if it is genuine pre-prod debt and not a blocker). Only when the defect is confirmed real, continue to the formal-vs-non-strict branch below.
       - Story FAILED (confirmed defect): the formal-vs-non-strict branch is driven by `{{FORMAL_BLOCKED_GATE}}` from `.agents/project.yaml`:
           - If `qa.formal_blocked_gate == true` AND `{{jira.status.story.blocked}}` resolves AND `{{jira.transition.story.defect_reported}}` is available from the current status, execute `defect_reported` (`in_test` -> `blocked`). The bug filed in step 6 belongs to the dev who picks it up via `{{jira.transition.story.fix_defect}}` (`blocked` -> `in_progress`).
           - Otherwise (the flag is false, or the substrate lacks `blocked` / `defect_reported`), use the non-strict fallback: leave the story in `{{jira.status.story.in_test}}` with the linked bug and emit `transition_skipped: "non_strict_failed_left_in_test"`. The dev fixes the underlying bug, and QA re-tests once it is redeployed.
       - Bug FAILED: non-strict fallback. Leave the bug in `{{jira.status.bug.ready_for_qa}}` with the QA comment surfacing the failure. If the bug is already `{{jira.status.bug.closed}}` (a regression caught after sign-off), use `{{jira.transition.bug.back}}` (`closed` -> `ready_for_qa`) or `{{jira.transition.bug.re_open}}` (any -> `open`) per project policy.
     Append the executed transition (or the skip reason) to `Stage Results > Reporting > Transition Trail` in `test-session-memory.md`. Never bypass the substrate slug.
  5a. No assignee restore after the transition: same rule as Stage 2 step 1b. The native `assignee` follows the dev model, so a `qa_sign_off` that leaves the QA in `assignee` is expected. `{{jira.qa_assignee}}` stays as the record of the QA who followed the Story.
  5b. Quality Token Usage (an optional audit aid; Story PASSED, or a recalibrated GO-with-debt). QTU (`{{jira.quality_token_usage}}`, thousands of tokens) helps judge harness choices and is not a duty. After `qa_sign_off` lands, if the harness shows the tokens, write this cycle's measured consumption (exploration, test design, execution, retests); otherwise a human may enter them. K = input plus output tokens; cache reads are reported separately. QTU is cumulative: when the Story returned to QA (retest, `back_from_qa_approved`, a fix loop), read the current value and add this cycle's measured delta; if it is empty, write just the delta. Post one short comment per cycle: `QTU cycle N: +x K (total y K) source=<harness|human>`; when the field is absent from `.agents/jira-fields.json`, that comment is the record. With no figure available, leave QTU empty: that is a stated N/A and never fails the light stage verifier. Never estimate or invent a number. Record the value (or the N/A) in `Stage Results > Reporting` of `test-session-memory.md`.
  6. For each BUG_FOUND from Stage 2, file the quality report per `agentic-qa-core/references/defect-management-doctrine.md` (and reporting-templates.md §1):
       a. Classify the issue type by the FEATURE's lifecycle stage, not by where it was found (Part 1): **Bug** (feature already live above Staging, end-user visible), **Defect** (feature still pre-release, Staging or below, the normal sprint-testing case) or **Improvement** (not a broken AC). The create call uses this type; do not hardcode `--type Bug`.
       b. [ISSUE_TRACKER_TOOL] Create Issue --type <Bug|Defect|Improvement> with the summary format `<EPIC>: <COMPONENT>: <ISSUE_SUMMARY>` from reporting-templates.md §1.2; populate description, repro steps, evidence links, and the §1.10 field set.
       c. Components (native, mandatory) = the affected product module/Epic, which must pre-exist in the Jira Components module (Part 3).
       d. Priority = derived from Severity (critica to Highest ... trivial to Lowest) and written to native `priority`; override with a one-line justification (Part 5.1).
       e. QA Assignee = self (the authenticated session user), the record of the QA who answers for the issue. Read before writing, and never overwrite an existing owner (Part 2).
       f. Parent the issue to the **QA Defect Management** process epic (`qa.qa_epics.defect_epic`, found-or-created; never the Story and never a product/dev epic), and keep the source-Story link for traceability (the Story `causes` the issue via `{{jira.link_types.problem_incident.name}}`, per reporting-templates.md §1.13). Three axes: parent = QA epic, link = Story, components = product module (Part 4).
     Create-time customfields and native `components` go via acli `workitem create --from-json`; customfield/component edits on an existing issue go via REST `PUT`. The mechanics are in doctrine Part 6 + `/acli`.
  7. Update <SESSION_DIR>/test-session-memory.md sections: TMS Artifacts (final IDs), Stage Results > Reporting, Checklist > Reporting.
  8. Run the light stage verifier (`agentic-qa-core/references/artifact-lifecycle.md` §5). Stage-specific lines (OK pending or refused, the expected state is ATR `active`, ATP unchanged, ATS `designing` and Story `in_test`, stated): ATR at `{{jira.status.test_execution.close}}` · ATS at `{{jira.status.test_set.designing}}` (hand-off to Stage 4) · ATP at `{{jira.status.test_plan.completed}}` · Story at `{{jira.status.story.qa_approved}}` or `{{jira.status.story.blocked}}` · every filed issue parented to **QA Defect Management** with components + `{{jira.qa_assignee}}` set · every unmapped slug asked, never silently skipped.

Report format:
  {
    "atr_path": "<PBI_FOLDER>/acceptance-test-results.md (jira-native) | .context/PBI/test-executions/ATR-<ATR_KEY>-<slug>.md (jira-xray)",
    "atr_id": "<TMS issue key | story-field>",
    "result": "PASSED | FAILED | BLOCKED | PASSED WITH ISSUES | PASSED WITH DEFERRALS | WAITING FOR OWNER OK",
    "tc_summary": { "total": <int>, "passed": <int>, "failed": <int>, "deferred": <int>, "pass_rate": "<percent>" },
    "recalibration": { "applied": true|false, "hypothesis": "...", "verification_fact": "...", "outcome": "confirmed_defect | go_with_debt", "user_confirmed": true|false },
    "qa_comment_id": "<comment id or 'posted' | n/a (deferral OK pending)>",
    "transition": "<from_status> -> <to_status>",
    "deferral": { "cases": [...], "notice_comment_id": "<id | not posted>", "owner_ok": "<who, when, where> | pending | n/a", "label_read_back": true|false, "plan_rows": "<PLAN-KEY | sent to conductor | pending>" },
    "artifact_closures": { "atr": "close|<actual>", "ats": "designing|<actual>|n/a", "atp": "completed|<actual>|n/a" },
    "unmapped_slugs": [{ "slug": "...", "asked": true|false, "resolution": "live id <n> | skipped by user" }],
    "light_verifier": "8/8 (N/A: <stated reasons>)",
    "bugs_filed": [{ "key": "<TMS_KEY>", "summary": "..." }],
    "evidence_paths_for_user": [...],
    "errors": [...],
    "checklist": "X/Y"
  }

Rules:
  - Do not edit ACs on the parent ticket. Do not close the ticket; only transition it to the QA-defined state.
  - A bug retest never closes on a deferral: `retest_passed` requires the repro case observed `PASSED`.
  - Sign off only with no open `BLOCKED`. A confirmed FAIL is reported at once, with the `BLOCKED` cases listed and the ATR left `active`. List every `DEFERRED (execution)` in the QA comment so the signer sees it.
  - Write `DEFERRED (execution)` only for a case whose preflight record (preflight-gate.md) says `DEFER`; an open `BLOCKED` is never turned into a deferral to finish this stage.
  - Close the QA artifacts: an ATR left `active` (outside a pending or refused deferral OK, steps 2-bis c and c-bis) or an ATP left `planning` after this stage is a Reporting DoD failure (artifact-lifecycle.md §1, sprint-testing anti-pattern S18). The ATS stays `designing` on purpose, as the hand-off to Stage 4.
  - Apply the bug summary format from reporting-templates.md §1.2 verbatim, without improvisation.
  - On 4xx/5xx from any [ISSUE_TRACKER_TOOL] / [TMS_TOOL] call: stop, report the partial state, and do not auto-retry the transition.
  - Critical Rule #3 (No AI Attribution): the QA comment must look human-authored.
  - Write all TMS content in English (Critical Rule from AGENTS.md §"Language").
```

### Sub-agent memory contract

Every sub-agent honors the memory-update and checklist-tick contract below, and each briefing's "Exact instructions" references it.

```
MEMORY UPDATE: before finishing, update the relevant section of test-session-memory.md
  (Stage Results > {Stage}; TMS Artifacts; Test Data; Bugs Found; Observations).

EXIT CHECKLIST: in memory.md > Checklist > {Stage}, mark [x] every completed item.
  Leave [ ] + explanation in Observations for any uncompleted item.

IMPORTANT: credentials by NAME, never by value. Never hardcode. Never ask the user for
  confirmation: the orchestrator handles user interaction.
```

---

## test-session-memory.md template

The orchestrator creates the file at `<SESSION_DIR>/test-session-memory.md`: `.session/sprint-testing/<TICKET_KEY>/test-session-memory.md`, or `.session/sprint-testing/sprint-<N>/<TICKET_KEY>/test-session-memory.md` in sprint-wide mode. It exists at issue altitude only. The sprint scope has no `test-session-memory.md`, because sub-agents share nothing at that altitude. It is hand-authored memory (not a Jira item) that the sub-agents share, and it is gitignored with the rest of `.session/`.

```markdown
# Test Session Memory: {{PROJECT_KEY}}-{number}

> Shared memory across sub-agents. Each stage updates its section.
> Last updated: {YYYY-MM-DD HH:MM} by Session Start

## Ticket
- ID / Title / Type / Priority / Dev / Project / Platform / Sprint / Status

## Story Explanation
{2-3 paragraphs written for the QA lead to read + confirm before proceeding}

## Acceptance Criteria
{Numbered list from the ticket}

## Team Discussion
{Key points from ticket comments — chronological; skip bot / social noise}

## Environment
- Web: {{WEB_URL}} | API: {{API_URL}}
- WEB_URL_OVERRIDE: {none | ad-hoc URL}   # session-only; when set, beats {{WEB_URL}} for every stage; NEVER written to .agents/project.yaml
- API_URL_OVERRIDE: {none | ad-hoc URL}   # session-only; when set, beats {{API_URL}} for every stage; NEVER persisted
- DB MCP: {{DB_MCP}} | API MCP: {{API_MCP}}

## Test Data
{Entities / IDs / owners from DB exploration}

## Repositories
- Backend: {{BACKEND_REPO}} ({{BACKEND_STACK}}, entry {{BACKEND_ENTRY}})
- Frontend: {{FRONTEND_REPO}} ({{FRONTEND_STACK}}, entry {{FRONTEND_ENTRY}})

## Code Locations
### Backend ({{BACKEND_REPO}})
### Frontend ({{FRONTEND_REPO}})
### Database ({{DB_TYPE}})

## TMS Artifacts
| Type | ID | Name | Status |
|------|----|------|--------|
| ATP  | -  | -    | -      |
| ATS  | -  | -    | -      |
| ATR  | -  | -    | -      | <!-- record the Test Environment (active_env) set at creation -->
| TC   | -  | -    | -      |
| STP  | -  | -    | -      | <!-- sprint-level, shared across tickets (Session Start §0.7) -->

## Paths
- PBI: .context/PBI/epics/EPIC-<KEY>-<slug>/stories/STORY-{{PROJECT_KEY}}-{number}-{brief-title}/
- Module Context: .context/PBI/epics/EPIC-<KEY>-<slug>/module-context.md

## Stage Results
### Session Start
### Planning
### Execution
{Stage 2 subagent fills this with smoke / triforce / bug findings. MUST include a `#### Transition Trail` sub-block recording every status change driven by this stage (typically one row: the pre-smoke `start_testing` transition):}

#### Transition Trail
| When | From | To | Transition ID | Notes |
|------|------|----|---------------|-------|
| Pre-smoke | {{jira.status.<work_type>.ready_for_qa}} | {{jira.status.<work_type>.in_test}} | <id> | start_testing |

### Reporting
{Stage 3 subagent fills this with the closing-transition outcome. Pick the row that matches the verdict; only one applies per session:}

#### Transition Trail
| Scenario | From | To | Transition ID | Notes |
|----------|------|----|---------------|-------|
| Story PASSED | {{jira.status.story.in_test}} | {{jira.status.story.qa_approved}} | <id> | qa_sign_off |
| Story FAILED → recalibrated (GO-with-debt, §5.0) | {{jira.status.story.in_test}} | {{jira.status.story.qa_approved}} | <id> | qa_sign_off; result PASSED WITH ISSUES, gate outcome in ATR |
| Story FAILED (formal, `{{FORMAL_BLOCKED_GATE}}=true`) | {{jira.status.story.in_test}} | {{jira.status.story.blocked}} | <id> | defect_reported |
| Story FAILED (non-strict) | — | — | — | transition_skipped: non_strict_failed_left_in_test |
| Bug PASSED | {{jira.status.bug.ready_for_qa}} | {{jira.status.bug.closed}} | <id> | retest_passed |
| Bug FAILED | — | — | — | left in ready_for_qa with FAILED comment (or back / re_open if previously closed) |

## Bugs Found
{append when found}

## Observations
{non-blocking findings}

## Checklist

### Session Start
- [ ] Ticket + comments fetched
- [ ] Project context loaded
- [ ] Module context loaded or created
- [ ] Code explored (backend + frontend as applicable)
- [ ] Test data candidates identified
- [ ] PBI folder + context.md · session dir + test-session-memory.md created
- [ ] Story Explanation written
- [ ] Playwright config set (if UI test)

### Planning (Feature)
- [ ] Triage completed (veto or risk score)
- [ ] Test data discovered via DB
- [ ] ATP item find-or-created FROM the {{jira.acceptance_test_plan}} field (xray) / field written (native); ATP linked to ATR
- [ ] [xray] ATS created/updated with ALL the Story's TCs; ATS→Story linked via the `test` slug (coverage link); components inherited
- [ ] [xray] ATP + ATR test lists derived FROM the ATS membership (no independent id lists)
- [ ] [xray] ATR created WITH the Test Environment (active_env) — no environment, no ATR
- [ ] Test Analysis filled in ATP
- [ ] AC Gaps written (or confirmed: none)
- [ ] TCs created with full traceability
- [ ] Every created TC's summary matches the canonical form `{US_ID}: TC#: should <expected outcome> [<connector> <condition>] [given <precondition>]` — `#` is a stable per-Story index, never renumbered (Stage 4 re-verifies it on promotion)
- [ ] Three-edge traceability check passed (Story↔ATS coverage + ATP↔Story + ATR↔Story administrative + lists match)
- [ ] ATP transitioned planning -> ready (designed); it is COMPLETED at Stage 3, not here
- [ ] TCs transitioned draft -> in_design -> ready (start_design, ready_to_run), parented to QA Test Repository
- [ ] ATS left designing + ATR left active (deliberate — the ATR closes at Stage 3, the ATS at Stage 4)
- [ ] Assignee = self on ATP / ATS / ATR / every Test, set at create time
- [ ] Light stage verifier run (artifact-lifecycle.md §5) — every line YES or a stated N/A
- [ ] acceptance-test-plan.md materialized via bun run jira:sync-issues in PBI

### Planning (Bug)
- [ ] Veto check completed
- [ ] Bug Analysis written in ATP
- [ ] ATP + ATR created and linked (retest Execution WITH Test Environment from active_env)
- [ ] [xray] ONE repro Test planned by default (1:N only if the scope genuinely covers distinct conditions — test-design-doctrine); created at fix-verification time (Stage 2)
- [ ] Test data discovered
- [ ] ATP transitioned planning -> ready (designed); COMPLETED at Stage 3, not here
- [ ] Assignee = self on ATP + retest Execution, set at create time
- [ ] Light stage verifier run (artifact-lifecycle.md §5)

### Execution
- [ ] Ticket transitioned to in-test (or skipped per substrate)
- [ ] Smoke test passed (Go/No-Go)
- [Feature] Every TC observed in its precondition's environment, or NOT RUN with its ladder reason
- [Feature] TCs marked PASSED / FAILED (observed) or left NOT RUN with the reason in [TMS_TOOL]
- [Feature] Edge cases explored beyond TCs
- [Bug] Fix verified against original bug ACs
- [Bug] Regression check on adjacent areas
- [ ] DB cross-validation performed (if applicable)
- [ ] Evidence screenshots saved
- [ ] Bugs documented (if found)

### Reporting
- [ ] ATR report filled, then transitioned active -> close (complete)
- [ ] ATS left designing with the fields Stage 3 knows written — hand-off to Stage 4, which closes it
- [ ] ATP transitioned ready -> completed (complete)
- [ ] [Bug] Re-Test Execution transitioned active -> close (complete) after the repro run is recorded
- [ ] Every unmapped slug ASKED per artifact-lifecycle.md §4, never silently skipped
- [ ] Light stage verifier run (artifact-lifecycle.md §5)
- [ ] acceptance-test-results.md materialized via bun run jira:sync-issues in PBI
- [ ] QA comment posted
- [ ] Ticket transitioned to the work-type terminal QA state via substrate (or skipped on FAILED)
```

---

## STEP 4 — Post-issue actions (orchestrator-owned)

The orchestrator runs these after Sub-agent 4 finishes.

1. Read the final `test-session-memory.md`.
1b. A Story signed off with deferrals: write its shift-right plan rows (a fleet worker sends them) and read them back (`shift-right-deferral.md` §5). At one executor, confirm Reporting wrote them. One write of a plan description at a time.
2. Verify the Checklist (STEP 5 below). Nothing after this point runs until it passes.
3. Append one entry to the sprint `progress.md` (`.session/sprint-testing/sprint-{N}/progress.md`) in the §7 block shape: `## Phase {n} — {KEY} {title} — {ts}`, `status`, `dispatched_as: Sequential`, `subagent_report` (verdict, TC pass rate, bug keys), `artifacts_touched` (ATP / ATS / ATR / bug keys), `next`, `notes`. The log is append-only, so an earlier entry is never rewritten.
3b. Mirror the entry as one comment on the sprint STP (`STP: Sprint#{N}: {objective}`, the Test Plan item found or created at Session Start §0.7), with the same content. Comments are append-only on both sides, so several testers can close issues at once without overwriting each other. The STP description mirrors `plan.md` and belongs to the sprint's single planner, so leave it alone here. When the Test Plan work type is absent (no sprint-altitude field fallback), skip this with a note; it does not block.
3c. Update the queue row in `plan.md` `## Phase breakdown`: change `PENDING` to `PASSED`, `FAILED`, `BLOCKED`, `DEFERRED`, `SKIPPED` or `WAITING FOR OWNER OK` in its Exit-condition cell. This is the one in-place edit the plan takes during a sprint. Anything larger (a new issue, a promoted wave, a changed owner) goes under `## Changelog`.
3d. Archive the issue sub-scope per `agentic-qa-core/references/session-management.md` §8: move `.session/sprint-testing/sprint-{N}/{KEY}/` to `.session/.archive/{YYYY-MM-DD}-sprint-testing-sprint-{N}-{KEY}/`. A FAILED issue stays where it is, because its artifacts are needed to debug it, and so does one waiting for owner OK or blocked on a refused OK, which resumes from them. The sprint pair itself stays until sprint close.
4. Present a per-issue summary:

   ```
   ISSUE: {{PROJECT_KEY}}-{XXX} -- {title}
   TYPE: {type} | PRIORITY: {priority} | RESULT: {PASSED/FAILED/WAITING FOR OWNER OK}
   ARTIFACTS: ATP-{N}, ATR-{N}, TCs: {list}
   BUGS: {count or none} | AC GAPS: {count or none}
   OBSERVATIONS: {if any}

   Remaining queue:
   {list remaining PENDING issues with priority}

   Next: {{PROJECT_KEY}}-{YYY}
   ```
5. Go on to the next issue without waiting for an OK; the summary is part of the report. A project that wants a pause here declares it as a standing instruction in `.agents/instructions/agent-project.md`.

---

## STEP 5 — Final verification (orchestrator)

Inspect `test-session-memory.md > Checklist`.

1. Count `[x]` and `[ ]` across all stages, filtering by issue type (Feature or Bug).
2. All applicable items are `[x]`: continue with STEP 4's log, STP and queue updates.
3. An applicable item is still `[ ]`: check Observations for the reason (the items a pending deferral OK holds are a valid one: log the row as waiting for owner OK). A valid reason (for example "N/A — no UI changes") lets you proceed. A missing or unclear reason goes to the user, who answers before you mark the issue done. A worker or a routine reports the open item to its conductor or launcher instead and does not mark the issue done.
4. Orchestrator-only items:
   - [ ] Story explained and reported
   - [ ] Sprint `progress.md` entry appended + mirrored as one STP comment
   - [ ] Queue row moved off `PENDING`
   - [ ] Final summary presented to user

---

## STEP 6 — Interrupted session recovery

When `test-session-memory.md` already exists for the next ticket:

1. Read it to find the last completed stage.
2. Say in the report: "Found interrupted session for `{{PROJECT_KEY}}-{XXX}`. Last completed: {stage}. Resumed from {next stage}."
3. Skip the completed stages and dispatch the next sub-agent in sequence.
4. The sub-agent reads the existing memory and continues from there.
5. At sprint altitude the sprint `progress.md` gets its entry only when Stage 3 finally closes the issue, so a resumed issue produces one sprint-level entry, not one per resume.

The same procedure applies when `continue-from` is given. Resuming needs no confirmation in any mode, since it only reads and re-dispatches.

---

## STEP 7 — Session summary (before wrapping up)

When the user says they are done or wrapping up, present:

```markdown
## Sprint {N} -- Session Summary ({date})

| # | Issue | Type | Priority | Title | Result | Board Status | Dev | TCs | AC Gaps | Bugs | Artifacts |
|---|--------|------|----------|-------|--------|--------------|-----|-----|---------|------|-----------|
| 1 | {{PROJECT_KEY}}-{X} | {type} | {priority} | {title} | {PASSED/FAILED/SKIPPED/WAITING FOR OWNER OK} | {board status} | {dev} | {X/Y (rate%)} | {count or None} | {count or None} | ATP-{N}, ATR-{N}, TCs {list} |
```

Column definitions: Type is the issue's work type, Priority uses the instance's priority names, Result is PASSED, FAILED, SKIPPED plus the reason, or WAITING FOR OWNER OK, Board Status is the current status on `{{ISSUE_TRACKER}}`, Dev is the implementer. TCs is pass/total and the rate (for bugs, "DB verified" or "N/A"). AC Gaps and Bugs say None when clean. Artifacts lists the IDs.

After the table:

```
Session stats: {X} issues tested, {Y} TCs executed, {Z}% pass rate
Remaining queue: {list remaining PENDING issues with priority}
```

The table is a chat rendering derived from the sprint `progress.md`. Do not keep a second copy of it on disk.

**Sprint close** (the last issue of the sprint is done and no PENDING is left):

1. Find or create the sprint recap Execution `STR: Sprint#{N}: Regression Testing`, unless `/regression-testing` already created it (whichever skill arrives first creates it and the other completes it). It is a Test Execution with parent QA Test Artifacts, and it always carries the Test Environment from `active_env`. Fill it as the recap of the sprint's results and link it to both plans: `testPlan` to the STP and `testPlan` to the RTP (dual membership). The RTRs that `/regression-testing` recorded during the sprint (one per regression verdict) stay as they are. The STR is the sprint-close run only and does not contain them.
2. Close the sprint STP (`STP: Sprint#{N}: {objective}`): update its description a last time from `plan.md` (read first) and move it to its terminal state.
2b. Check the open rows of every open shift-right test plan, whatever its sprint (`shift-right-deferral.md` §5): run §6 for each case whose precondition arrived. A plan with a row that is neither `PASSED` nor `WITHDRAWN` stays open.
3. Archive the sprint session pair per `agentic-qa-core/references/session-management.md` §8: move `.session/sprint-testing/sprint-{N}/` to `.session/.archive/{YYYY-MM-DD}-sprint-testing-sprint-{N}/`, then call `mem_session_summary` with the archive path. Moving the parent also moves any sub-scope still inside it, so first verify that the queue holds no PENDING and no in-flight issue. If any issue failed or waits for owner OK, leave the pair in place; the sprint still closes with it listed.
4. Steps 1 and 2 are skipped with a note when the respective work type is absent (jira-native without the Test Plan or Test Execution work types). That does not block.

Steps 1, 2 and 2b write to Jira, so they are outward actions. A routine with nobody runs them only when its delegating brief covers sprint close; otherwise it stops after the chat summary and reports.

---

## Error protocol recap

| Signal | Action |
|--------|--------|
| Sub-agent returns `Status: BLOCKED` | Do not advance. Show the reason and wait for the user. |
| Sub-agent reports TOOL FAILURE (MCP / `[AUTOMATION_TOOL]` / `[TMS_TOOL]` / `[ISSUE_TRACKER_TOOL]`) | Stop, surface the error, wait for the user's instructions. |
| Sub-agent reports a **blocking** BUG_FOUND (smoke or env down, data integrity, security-exploitable) | Pause, present the bug, wait for the user's decision. |
| Sub-agent reports a **non-blocking** finding | Do not pause. The sub-agent finished the pass, so surface the finding at Stage 2 close and continue. |
| Sprint `plan.md` missing or malformed | Offer to build it via Part 1. A queue is never reconstructed from memory. |
| Sprint `plan.md` and `progress.md` disagree on an issue's status | `progress.md` wins (append-only audit). Fix the queue row and say so. |
| STP comment log and a Story's ATR disagree | The ATR wins, as the artifact of record. Append a correcting comment and leave the posted one as it is. |
| `continue-from` issue not in the queue | List the queued issues and ask the user to confirm. |

Never proceed silently past an error. "Wait for the user" here follows "With nobody at the keyboard": a worker escalates to its conductor, and a routine stops, records the finding and reports.
