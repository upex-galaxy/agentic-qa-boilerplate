# Exploration Patterns (Stage 2)

> **Subagent context**: this file belongs in the "Context docs" component of the Stage 2 Execution subagent's briefing (see `sprint-testing/SKILL.md` §Subagent Dispatch Strategy and `sprint-orchestration.md` §"Briefing 3 — Stage 2 Execution subagent").

The Stage 2 playbook for in-sprint manual and exploratory QA: a smoke test, then UI, API and DB exploration as the ticket needs. The three legs are capability skills (`ui-testing`, `api-testing`, `db-testing`); this file keeps the Triforce order, finding triage, the smoke test and the session notes that belong to the ticket. Session notes go into the ticket's PBI folder, and bugs are filed through `reporting-templates.md`. Look elsewhere for:
- Stage 1 planning, Discover-Modify-Generate data classification, test-outline naming and traceability checks: `acceptance-test-planning.md`.
- Stage 5 automated-test coding patterns: `test-automation`.
- Stage 6 CI regression-suite execution: `regression-testing`.

---

## Triforce model

Every feature validates through up to three layers. Pick by feature type:

| Feature type | Order |
|--------------|-------|
| UI-focused | UI -> API -> DB |
| API-first | API -> DB -> UI (if any) |
| Data-focused | DB -> API -> UI (if any) |
| Full-stack | All three |

Run the smoke test first (§4). The UI, API and DB deep dives start only after it passes.

---

## Finding triage: blocking vs non-blocking (graduated pause)

A FAIL found during deep exploration is neither automatically Critical nor automatically a reason to halt. Triage first. Pausing the pass on a cosmetic finding wastes the dispatch and loses coverage, while a genuine blocker has to stop it immediately.

| Finding class | Examples | Action |
|---------------|----------|--------|
| Blocking | smoke down, env down, data corruption / integrity loss, security-exploitable (auth bypass, cross-tenant read/write, RLS `VULNERABLE`) | Stop the pass immediately and surface it to the orchestrator or user. Deep exploration does not continue. |
| Non-blocking | cosmetic, minor validation gap, edge-case on a non-critical TC, a security/auth/framework-default finding pending recalibration | Log it and continue. Record it in `test-session-memory.md` Findings, mark the TC FAILED, finish the remaining TCs, and surface all non-blocking findings together at Stage 2 close. |

**Before a finding becomes a bug proposal**, a data-integrity, money or security finding (or any whose mechanism is still a hypothesis) runs the refute mandate of `../../agentic-qa-core/references/adversarial-verification.md`: a verifier tries to explain it away, the row's own invariant is checked, and the competing hypotheses are executed side by side.

Severity is assigned per `reporting-templates.md` §1.4, and security/auth/framework-default findings are recalibrated at Stage 3 per `reporting-templates.md` §5.0, so no Critical bug is filed from inside the pass.

**Visual and positional findings get annotated before filing.** When a confirmed finding is visual or positional (overlapping elements, misalignment, a wrong date or offset on a chart axis, anything a raw screenshot needs a paragraph to explain), load the `bug-screenshot-annotation` skill for a marked-up capture (circles, arrows, callouts, corner badge) before the Stage 3 filing loop. A purely textual finding (an error message, a wrong number in a field) reads clearly in the raw capture and skips it. The annotated PNG is the lead evidence in the bug report and the first defect image of its evidence pack, so it leads the evidence page the Evidence Handoff links.

---

## §1. UI exploration

Moved to the `ui-testing` skill, unchanged: `../../ui-testing/references/ui-exploration.md`. Load it for the UI leg: capture capabilities, the per-AC scenario loop, the edge-case checklist and the DevTools observation rules.

---

## §2. API exploration

Moved to the `api-testing` skill, unchanged: `../../api-testing/references/api-exploration.md`. Load it for the API leg: the three-tool maneuver, endpoint discovery, the status-code matrix, the RLS probe and the scenario record format.

---

## §3. DB exploration

Moved to the `db-testing` skill, unchanged: `../../db-testing/references/db-exploration.md`. Load it for the DB leg: schema discovery, state verification, constraint probes, integrity sweeps, RLS at SQL level and cleanup.

---

## §4. Smoke test (first action of Stage 2)

A 5-10 minute Go / No-Go on `{{WEB_URL}}`. Deep exploration waits until smoke passes.

### 4.1 Input

- Ticket happy path (from Stage-1 outlines or ACs).
- Staging URL, test credentials from `.env`.

### 4.2 Checklist (execute in order)

1. Basic access: the app loads, no 500, assets render, the console has no red errors (yellow warnings are acceptable).
2. Authentication: login works, the session persists on refresh, logout works (skip when the ticket is pre-auth).
3. Happy path: run the ticket's primary flow end to end, 3-5 steps, ticking each as it works.
4. Backend integration: with the DevTools Network tab open during the happy path, all `/api/*` calls return 2xx and data persists after F5.

### 4.3 Verdict

| Result | Action |
|--------|--------|
| PASS | Record `Smoke: PASSED` in `test-session-memory.md`, continue §1 / §2 / §3 |
| FAIL | Stop: a smoke failure is an env-level blocker. Triage first and assign severity per `reporting-templates.md` §1.4 (no automatic Critical bug). Surface it to the user and do not continue deep exploration. |

### 4.4 Restrictions

- Happy path only: edge cases and negative tests come later.
- Open bugs only for blockers, not minor-severity ones.
- Stay within 10 minutes.
- Check the Network tab even when the UI looks fine, since the UI can render cached or mock data.

---

## Time-dependent / TTL test cases (playbook)

TTL, expiry and rotation cases recur across auth (magic links, OTPs), tokens (access/refresh), sessions and caches. Example: a link clicked at 14:59 (within a 15-min TTL) succeeds, at 15:01 it fails, and an already-expired link fails. Clicking faster does not reach the boundary; you need a way to control or compress time. Pick the highest option the stack allows, so the TC never ends as a bare `BLOCKED`.

Options, in priority order:

1. Testability fixture or short-TTL env config. This is the best option because it exercises the real expiry code path. If the env exposes a configurable TTL (env var, feature flag, test-only config), set it to a few seconds so the boundary is reachable in real time, then test the 14:59/15:01 equivalents directly.
2. Clock-mock. If the stack supports injecting or freezing time (test hooks, a mockable clock, `sinon`-style fake timers on the backend, or a DB-side `now()` override in a transaction), advance the clock past the TTL and assert the expiry. Use it when option 1 is unavailable and the mock drives the production expiry logic, not a parallel test-only branch.
3. Explicit manual-defer with a written follow-up. This is the last resort. Document the boundary you could not exercise, why (no fixture, no clock-mock), and the concrete follow-up (e.g. "add a `MAGIC_LINK_TTL` test override" or "automate with fake timers in Stage 5"), and file it so the coverage gap stays visible.

**Rule.** While option 1 or 2 is still being tried, the TC is NOT RUN: note the option and a one-line rationale in `test-session-memory.md`. Option 3 goes through the unblock preflight (`preflight-gate.md`): with an external cause (someone else owes the fixture or the clock) it becomes `DEFERRED (execution) <date> by QA decision: <reason>; follow-up <KEY>`, the line the results carry, and a Story's move then needs the owner's OK (`shift-right-deferral.md` §3). Without one the verdict is `BLOCKED — needs time fixture`, with its preflight record. A bare `BLOCKED` with no decision path loses coverage silently, so it is never recorded. The §5.4 observation rule applies: until a fixture or clock-mock lets the case be observed, the TC is NOT RUN. With that external cause, option 3 is the ladder's QA deferral (`DEFERRED (execution)` with the follow-up named), and its reason goes into the Findings list for Stage 3.

---

## §5. Session notes / observation log

Stage 2 updates two places: `test-session-memory.md` (live log, in the SESSION dir) and `evidence/` (screenshots, in the PBI folder).

### 5.1 Layout

```
.context/PBI/epics/EPIC-<KEY>-<slug>/stories/STORY-{{PROJECT_KEY}}-{number}-{brief-title}/
  context.md                  # hand-authored (NON-Jira, local-only)
  acceptance-test-plan.md     # Stage 1 — Jira-synced read-only cache
  acceptance-test-results.md  # Stage 3 — Jira-synced read-only cache (later)
  evidence/                   # NON-Jira, local-only
    {{PROJECT_KEY}}-{number}-smoke-{desc}.png
    {{PROJECT_KEY}}-{number}-ac{N}-{desc}.png

.session/sprint-testing/<scope>/
  test-session-memory.md      # Stage 2 live log (hand-authored)
```

The PBI tree is a gitignored Jira cache (`.agents/instructions/agent-local-context-pbi.md`). The live log sits in `.session/` so a re-sync cannot clobber it mid-execution.

### 5.2 `test-session-memory.md` stage 2 block

```markdown
## Stage 2 — Execution

**Env:** {Staging | Local}
**Started:** {timestamp}

### Smoke
- Result: PASSED | FAILED
- Evidence: evidence/{{PROJECT_KEY}}-{number}-smoke-home.png
- Notes: {console-clean / 1 warn / ...}

### UI Exploration
| AC | Scenario | Result | Evidence | Notes |
|----|----------|--------|----------|-------|
| AC1 | {short} | PASSED | evidence/...ac1-xxx.png | - |
| AC2 | {short} | FAILED | evidence/...ac2-yyy.png | Modal closes on Esc, should persist |

### API Exploration
| Endpoint | Scenario | Expected | Actual | Result |
|----------|----------|----------|--------|--------|
| POST /orders | happy | 201 | 201 | PASSED |
| POST /orders | missing qty | 400 | 500 | FAILED |

### DB Exploration
| Check | Expected | Actual | Result |
|-------|----------|--------|--------|
| order row exists | 1 | 1 | PASSED |
| trigger total | 150 | 140 | FAILED |

### Findings (carry to Stage 3)
- Bug 1: {one-line title} — severity Major
- Obs: {edge case worth documenting but not a bug}
```

### 5.3 Evidence naming rules

- Start every name with `{{PROJECT_KEY}}-{number}-`.
- Smoke: `{{PROJECT_KEY}}-{number}-smoke-{area}.png`.
- AC-tied: `{{PROJECT_KEY}}-{number}-ac{N}-{short-desc}.png`.
- Bugs: `{{PROJECT_KEY}}-{number}-bug-{short-desc}.png`.
- `evidence/` stays gitignored, so screenshots are not committed.
- Capture at the failing state, not during navigation to it.
- The shared bucket model (auto-logs / real evidence / annotation intermediates), the annotated-image suffix and the verify-on-disk discipline live in `../../agentic-qa-core/references/evidence-conventions.md`. Annotation working files (crops, overlay HTML) go to the session scratchpad, not to `evidence/`.

### 5.4 Status propagation

At the end of Stage 2, each Stage-1 test outline / TC is PASSED or FAILED only when it was observed in the environment its precondition names. Anything else is NOT RUN, whatever indirect evidence exists (a unit test, green CI, reading code, a local or lower environment). A NOT RUN case runs the unblock preflight (`preflight-gate.md`) and the blocking ladder (`../../agentic-qa-core/references/discovery-driven-doctrine.md` §5) and ends Stage 2 with its reason recorded: `BLOCKED` while the ladder is open, `DEFERRED (execution)` once the preflight finds an external cause and QA defers it with a follow-up (a Story's move then needs the owner's OK, `shift-right-deferral.md`). An out-of-scope case is `DROPPED` with its one line, not NOT RUN.

### 5.5 Handoff to Stage 3

The Stage-2 block of `test-session-memory.md` is the input Stage 3 consumes. The Findings list feeds the bug-filing loop in `reporting-templates.md`; the pass/fail tables feed the ATR Test Cases section.

---

## §6. Pre-flight checklist

- [ ] Each capture has an explicit full destination path in the ticket's `evidence/` folder, and the shared `.playwright/cli.config.json` `outputDir` is untouched (§1.1)
- [ ] Credentials come from `.env`
- [ ] Smoke ran first and produced a Go decision
- [ ] Triforce layers chosen by feature type, and every AC mapped to at least one scenario row in `test-session-memory.md`
- [ ] RLS / authorization probes run when the feature is multi-tenant or role-sensitive; DB constraint probes wrapped in transactions and rolled back
- [ ] Evidence named per §5.3
- [ ] Every TC / outline ended Stage 2 PASSED or FAILED on observation in its precondition's environment, or NOT RUN with its ladder reason (`BLOCKED` / `DEFERRED (execution)`) recorded
- [ ] Findings list populated for the Stage 3 handoff

---

## With nobody at the keyboard

A blocking finding and a smoke FAIL both hand a decision to a person (`agentic-qa-core/references/decision-protocol.md`). With a person present, surface it and wait. A supervised worker reports the blocker to its conductor or launcher, which holds the gate. A routine with nobody stops deep exploration, records the blocker in Findings and reports, and files no bug, Jira comment or message unless a delegating brief covers it. For `testing.browser.pair_mode: null`, the routine assumes a single non-paired session and says so in the report.
