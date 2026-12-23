# Backlog selection: Phase 1 triage

> **Subagent context**: this file is part of the "Context docs" briefing component for the Phase 1 Selection subagent (see `shift-left-testing/SKILL.md` §Subagent Dispatch Strategy). It owns the candidate resolution and the triage rubric. Refinement itself lives in `refinement-playbook.md`.

The goal is to decide which Stories waiting in Shift-Left QA deserve a Shift-Left refinement pass and at what depth, so QA time goes where a missing or vague AC costs the most. The output is a ranked, user-facing candidate table that the orchestrator presents before Phase 2 dispatches refinement subagents.

This reference is for pre-sprint batch grooming. In-sprint triage lives in `sprint-testing/references/acceptance-test-planning.md` §Phase 0, and bugs are out of scope for this skill.

---

## Inputs

| Input | Source |
|-------|--------|
| Candidate Story IDs (explicit mode) | User argument: `UPEX-100,101,102` or a natural-language list |
| Candidate Story IDs (JQL mode) | `[ISSUE_TRACKER_TOOL]` search using the query in §JQL Query below (a trivial key, summary, status, type and labels list, so `acli search` is fine here) |
| Story metadata (detailed: description, ACs, comments) | `bun run jira:sync-issues get <STORY_KEY> --include-comments` (batch: `jql "<query>"`), then read the synced `.md`. `acli view` returns `null` for custom fields, so it is no source for ACs. The candidate triage itself (type, labels, priority) needs only the trivial `acli search` list above, and the sync is for when a refined-AC-grade read is needed. |
| Project-wide context | the business context skills (`bun run context:map business-data-context` / `business-e2e-context` / `business-api-context`, `--section <id>` for one entity or endpoint group), `.context/PBI/qa-artifacts/master-test-plan.md` |
| Jira workflow values | `.agents/jira-workflows.json` -> `{{jira.status.story.*}}` |

---

## JQL Query (for "groom the backlog" mode)

```jql
project = {{PROJECT_KEY}}
AND issueType = Story
AND (
  status = "{{jira.status.story.shift_left_qa}}"
  OR (status = "{{jira.status.story.ready_for_dev}}" AND labels = "shift-left-reviewed")
)
ORDER BY priority DESC, created DESC
```

Optional filters the user may layer on:

| Filter | When |
|--------|------|
| `AND sprint in openSprints()` | "Next sprint candidates only" |
| `AND "Epic Link" = <<EPIC_KEY>>` | Grooming one epic at a time (epic key supplied by the user at session start) |
| `AND labels != "shift-left-reviewed"` | "Skip already-refined". Prefer surfacing those separately and letting the user decide (see §Step 2) |
| `AND updated >= -14d` | Recent additions only |

The Selection subagent proposes the JQL, runs it through `[ISSUE_TRACKER_TOOL]`, and tells the user the result count before Phase 1 triage starts. When the result set is above 12 Stories, recommend splitting it into several sessions.

---

## Step 1: type filter (hard)

For each fetched candidate:

| Issue type | Action |
|------------|--------|
| Story | -> Step 1b |
| Bug, Spike, Sub-task, Tech-debt, Task, Epic | REJECT. Surface with a one-line reason, because a silent drop hides a mislabeled item. |

Reason surfaced to the user:

```
Rejected (non-Story):
  - UPEX-115 [Bug] — Shift-Left is reactive-defect-free; this skill only refines forward-looking ACs.
  - UPEX-127 [Spike] — Spikes have no implementable ACs; refine the follow-up Story instead.
  - UPEX-141 [Tech-debt] — No user-facing AC; convert to a Story first if needed.
```

---

## Step 1b: status filter (hard)

Applies to both modes. An explicit ID does not override it.

| Story status | Action |
|--------------|--------|
| `{{jira.status.story.shift_left_qa}}` | Candidate -> Step 2 |
| `{{jira.status.story.ready_for_dev}}` with `shift-left-reviewed` | Refresh of a Story QA already refined -> Step 2 |
| `{{jira.status.story.ready_for_dev}}` without that label | REJECT: QA never refined it, so there is nothing to refresh |
| `{{jira.status.story.backlog}}` | REJECT: not a shift-left candidate. No refinement, no subtask, no Jira write |
| any later status | REJECT in JQL mode. A Story named by ID is surfaced and, on the user's OK, refined with no transition (`handoff-protocol.md` §Step 5) |

A Story in Backlog, including one that was there before this rule, reaches `{{jira.status.story.shift_left_qa}}` through the PO's story refinement (`/product-management` workflow D, in the development repository). Say so next to each rejected key, so the user can hand it to the PO.

---

## Step 2: label freshness check

For each surviving candidate, check the labels:

| Label state | Bucket | Default action |
|-------------|--------|----------------|
| No `shift-left-reviewed` | NEW | -> Step 3 (triage) |
| Has `shift-left-reviewed`, dated label `shift-left-{date}` < 30 days old | RECENTLY REFINED | Surface separately. Default: skip. Ask user: "Refresh anyway?" |
| Has `shift-left-reviewed`, dated label > 30 days OR missing | STALE | Surface separately. Default: re-refine (Story may have drifted). Ask user: "Refresh or skip?" |

This step prevents double work and gives the user explicit control over re-refinement.

---

## Step 3: veto table (beats risk score)

Apply the vetoes before scoring, from `agentic-qa-core/references/triage-veto.md`: its §2 REQUIRE list first, then its §3 SKIP list. The shift-left outcomes are in its §4. When a veto fires, write the reason into the candidate row and skip Step 4.

---

## Step 4: risk score (only if no veto)

| Factor | Score | Condition |
|--------|-------|-----------|
| New feature | +3 | New functionality vs modification |
| Dynamic data (API / DB) | +3 | Not hardcoded / static |
| Explicit ACs present | +2 | Acceptance criteria defined in the Story |
| User-facing | +2 | Affects UI or visible behavior |
| High effort | +2 | AI Effort = High OR description >= 600 words |
| High priority | +1 | Priority High or Critical |
| Multi-component | +1 | Multiple codebase areas touched (frontend + backend, multiple services) |
| External dependency | +1 | Mentions third-party API, library upgrade, partner integration |
| AC-light flag | +2 | < 2 ACs present OR ACs are 1-line each (auto-detected) — likely needs the most refinement |
| Comment activity | +1 | > 5 substantive comments — usually means team disagreement still unresolved |

| Score | Level | Recommendation |
|-------|-------|----------------|
| 0-3 | LOW | SKIP — PO / Dev can write ACs without QA refinement |
| 4-7 | MEDIUM | Standard refinement (`acceptance-test-planning.md` §Phases 1-3 + outline-only Phase 4) |
| 8+ | HIGH | Extended refinement — emphasize Phase 2 (ambiguities + edge cases not in story); produce extended PO/Dev question set |

---

## Step 5: data feasibility scan (lightweight, optional)

For HIGH-risk candidates only, the Selection subagent does a quick feasibility probe by reading:

- The data and API maps (`bun run context:map business-data-context`, `bun run context:map business-api-context`): does the data model support the Story's ACs?
- `master-test-plan.md`: are there test-data fixtures for this entity or flow?

If neither answers yes, flag the candidate with a `DATA-FEASIBILITY-RISK` marker. The refinement subagent surfaces it as a critical PO question in Phase 2.

The scan is light on purpose: it makes no DB queries and no API calls, because the skill does not execute anything. Feasibility is established by reading the context docs only.

---

## Output format: candidate table presented to the user

The Selection subagent returns this table verbatim. The orchestrator pastes it into the conversation and waits for the user's OK.

```
# Shift-Left Candidate Triage — {{YYYY-MM-DD}}

## Accepted for refinement ({n})

| # | Story | Title | Priority | Type | Risk | Score | Veto override | Data-feasibility | Notes |
|---|-------|-------|----------|------|------|-------|---------------|------------------|-------|
| 1 | UPEX-100 | Add OTP login | High | Story | HIGH | 11 | auth perimeter | OK | extended scan |
| 2 | UPEX-101 | Refund partial amount | Medium | Story | HIGH | 9 | money | DATA-FEASIBILITY-RISK | flag for PO |
| 3 | UPEX-102 | Filter orders by status | Low | Story | MEDIUM | 6 | — | OK | standard |

## Rejected (non-Story) ({n})

| # | ID | Type | Reason |
|---|----|------|--------|
| 1 | UPEX-115 | Bug | Shift-Left skill scope = Stories only |

## Not candidates by status ({n})

| # | Story | Status | Next step |
|---|-------|--------|-----------|
| 1 | UPEX-120 | Backlog | PO refines it (`/product-management` workflow D), which moves it to Shift-Left QA |

## Skipped — LOW risk ({n})

| # | Story | Title | Score | Reason |
|---|-------|-------|-------|--------|
| 1 | UPEX-117 | Add tooltip to footer | 2 | Pure UI copy — PO can write the AC directly |

## Already Shift-Left Reviewed ({n})

| # | Story | Title | Refined on | Last-updated | Suggested action |
|---|-------|-------|------------|--------------|------------------|
| 1 | UPEX-098 | Search by phone | 2026-04-30 (12d ago) | 2026-05-15 | Refresh? (post-refinement edits detected) |

## Recommended order for refinement

1. UPEX-100 — HIGH risk, auth perimeter, no dependencies
2. UPEX-101 — HIGH risk + data-feasibility flag, surface to PO first
3. UPEX-102 — MEDIUM, can wait

## Open questions before Phase 2 starts

- Confirm rejected set is correct? (1 item)
- Confirm refresh decision on "Already Refined" set? (1 item)
- Confirm refinement order above? (or override)
```

The user replies with OKs or overrides. The orchestrator persists the final accepted list into the session's `progress.md` (`.session/shift-left-testing/<batch-id>/`) before dispatching the Phase 2 refinement subagents.

---

## Gotchas

1. **Non-Story rejection is loud.** Surfacing the rejected items is the value, since the user often discovers that what they took for a Story is a mislabeled Bug or Tech-debt.
2. **Refresh detection.** A Story with `shift-left-reviewed` whose description changed after the dated label has a stale refinement. Surface it.
3. **JQL result-set sanity.** More than 12 Stories in one session burns the user's attention. Suggest splitting by epic, priority or sprint candidate. 1 to 12 is the practical sweet spot.
4. **Data-feasibility risk is a soft flag.** It blocks nothing: it becomes a critical PO question in Phase 2, and the Story still enters refinement.
5. **The score is advisory.** The user can override LOW skips into the refinement set when they smell hidden complexity.
6. **No execution.** The Selection subagent runs no smoke tests, DB queries or API calls. Feasibility comes from the business context maps (read through `bun run context:map`) only.

---

## Checklist before handing the table to the user

- [ ] Candidates resolved (explicit IDs or JQL)
- [ ] Type and status filters applied; rejected sets logged with reasons (no Backlog Story in the accepted set)
- [ ] Label freshness checked; recently-refined and stale-refined surfaced separately
- [ ] Veto applied per surviving candidate (table source of truth)
- [ ] Risk score computed per non-veto candidate
- [ ] Data-feasibility scan run for HIGH-risk candidates (light, doc-only)
- [ ] Output table assembled per §Output format
- [ ] Open questions enumerated at the bottom of the table
