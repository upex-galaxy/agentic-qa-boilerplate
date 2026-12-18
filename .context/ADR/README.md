# `.context/ADR/` — Architecture Decision Records (test architecture)

Append-only log of the **important, hard-to-reverse** test-architecture decisions made on this project. One file per decision. Decisions are never deleted — they are **superseded** by newer ADRs that link back, so the history of _why the test suite is the way it is_ stays intact.

The point: a future human or AI session can read these instead of re-litigating a settled decision or silently violating a test invariant it didn't know existed (e.g. swapping the fixture model in one ticket and breaking isolation everywhere else).

> "Architecture" here means **test architecture**, not product architecture. A wrong test-framework / fixture / isolation decision is among the most expensive things to reverse in all of software — you rewrite the suite. That makes test work an unusually strong fit for ADRs.

---

## What an ADR is (and is not)

An ADR captures a single decision: the context that forced it, the option chosen, the alternatives rejected, and the consequences the team accepted. It is a **source-of-truth document**, not a cache — nothing regenerates it, and it is committed to git like the test code.

It is the right artifact when a decision is about the test suite's structure, a cross-cutting test concern, or an invariant every test must uphold, and it passes all three gates:

| Gate                          | Question                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **1 — Hard to reverse**       | Would changing it later mean rewriting many tests, migrating fixtures/test-data setup, or coordinating across the QA team? |
| **2 — Surprising without context** | Would a future reader wonder why it was done this way?                                                              |
| **3 — A real trade-off**      | Were there genuine alternatives, with a reason the chosen one won?                                                         |

Examples that earn an ADR: test-runner / framework choice with real lock-in (Playwright vs Cypress vs WebdriverIO), Page-Object vs Screenplay vs raw, fixture / test-data strategy (factories vs seeded DB vs API setup vs static fixtures), test-isolation & parallelization model (per-worker DB, transactional rollback, namespacing), auth-in-tests strategy (storageState reuse vs login-per-test vs token injection), the selector / `data-testid` contract with the app, the exploratory-vs-scripted boundary, reporting / CI sharding strategy, flake-retry & timeout policy.

**NOT an ADR** (these have other homes):

- A flaky-test fix or its root cause → engram `mem_save` + the regression report.
- Renaming a test file, a one-off `waitFor`, picking an assertion helper for a single spec → just the commit.
- Single-use test scaffolding → no record needed.
- **Ticket-local test decisions** (which fixture for one ATC, one selector tweak, a one-spec trade-off) → they stay in that ticket's `acceptance-test-planning.md` / automation plan under `## Technical Decisions`. Promote one to an ADR **only** when it passes all three gates above.

---

## Status lifecycle

```
Proposed ──→ Accepted ──→ Superseded   (by ADR-NNNN, which links back)
                   └────→ Deprecated   (no longer applies; nothing replaces it)
```

- **Proposed** — the decision is still open; the ADR names what is unresolved. An ADR that records a decision the human already approved starts as `Accepted`.
- **Accepted** — binding. Downstream test work must honor it.
- **Superseded** — a newer ADR replaces it. Set `Superseded by: ADR-NNNN`; the new ADR sets `Supersedes: ADR-MMMM`. **Do not edit the old decision body** — leave it as the historical record. (Test-architecture decisions evolve as the suite matures, so superseding is the normal, expected path.)
- **Deprecated** — the decision no longer applies and nothing replaces it (e.g. that test surface was removed).

**Append-only.** Never delete an ADR file. Never rewrite a decision after it is Accepted — supersede it with a new one. The only in-place edit allowed on an Accepted ADR is flipping its `Status` line and adding the `Superseded by` / `Deprecated` pointer.

---

## How to write one

1. Copy [`ADR-NNNN-template.md`](./ADR-NNNN-template.md) to `ADR-<NNNN>-<slug>.md`.
   - `<NNNN>` = next free 4-digit number, zero-padded (`0001`, `0002`, …). **Allocate it manually — there is no script:** open this README, read the **Index** table below, take `max(existing NNNN) + 1`, and zero-pad to 4 digits. The Index table is the only allocator. Numbers are never reused, even when an ADR is superseded or deprecated.
   - `<slug>` = short kebab-case summary (`playwright-over-cypress`, `transactional-test-isolation`).
2. Fill every section. If a decision is still open, set `Status: Proposed` and say what's unresolved.
3. Add a row to the **Index** below.
4. If it supersedes an existing ADR, wire both directions (`Supersedes` / `Superseded by`) and flip the old one's `Status`.

Who authors: a human QA architect / lead directly, **or** an AI workflow that detected an ADR-worthy decision and drafted it for human approval — `/project-discovery` (SRS / infrastructure test-architecture, seeds the first batch), `/framework-development` (when evolving the boilerplate's own KATA layers, fixtures, or runner), and `/sprint-testing` + `/test-automation` (Stage 1 / Phase 1 planning, when a ticket forces a hard-to-reverse test-architecture decision). Either way, the human approves before `Status: Accepted`. The detection + authoring procedure for AI workflows lives in `.agents/skills/agentic-qa-core/references/adr-doctrine.md`.

---

## Index

| ADR | Title | Status | Supersedes | Superseded by |
| --- | ----- | ------ | ---------- | ------------- |
| [ADR-0001](./ADR-0001-artifact-ladder-local-cache.md) | The local cache mirrors the artifact ladder's title grammar | Accepted | — | ADR-0007 (§Consequences MTP follow-up only) |
| [ADR-0002](./ADR-0002-regression-run-record.md) | Every regression verdict gets its own run record: the RTR | Accepted | — | — |
| [ADR-0003](./ADR-0003-env-schema-owner-varlock.md) | varlock owns the env schema; the schema ships in two files | Accepted | — | ADR-0005 (§Decision bullet 3 only) |
| [ADR-0004](./ADR-0004-naming-decisions.md) | Twelve naming conventions for QA artifacts outside the planning ladder | Accepted | — | — |
| [ADR-0005](./ADR-0005-validation-scope.md) | The framework validates only what it owns | Accepted | ADR-0003 §Decision bullet 3 | — |
| [ADR-0006](./ADR-0006-forensic-measurements-ledger.md) | Doctrine keeps the why; the measured figures and dates live here | Accepted | — | — |
| [ADR-0007](./ADR-0007-mtp-in-jira.md) | The Master Test Plan lives in Jira; the local file is a cache | Accepted | ADR-0001 (§Consequences MTP follow-up only) | — |
| [ADR-0008](./ADR-0008-browser-session-isolation.md) | Browser sessions are isolated in memory; persistence and the human's browser are explicit | Accepted | — | — |
| [ADR-0009](./ADR-0009-progressive-disclosure-of-instructions.md) | Progressive disclosure of the project instructions: an always-on L0, routed sections, a hook that names what to read | Accepted | — | — |
| [ADR-0010](./ADR-0010-secret-manager-advanced-option.md) | Secret values live in `.env` by default; a secret manager is the advanced, provider-agnostic opt-in | Accepted | — | — |
| [ADR-0011](./ADR-0011-mcp-env-loader.md) | Every MCP server reads `.env` through one filtered varlock loader; the plaintext harness copies are retired | Accepted | — | — |
| [ADR-0012](./ADR-0012-declared-harnesses.md) | A project declares the harnesses it uses; the gates check only those, the boilerplate checks all three | Accepted | — | ADR-0031 (the `CLAUDE.md` shim) |
| [ADR-0013](./ADR-0013-instructions-maintenance-locks.md) | Progressive disclosure is held in place by a placement doctrine, one edit path (framework-development mode `instructions`), three `instructions:check` locks (router, eval, complete section) and a recall audit | Accepted | — | — |
| [ADR-0014](./ADR-0014-retire-harness-launchers.md) | A harness opens bare; the `claude` / `codex` / `opencode` launch scripts are retired, and the credential proxy is cancelled | Accepted | — | — |
| [ADR-0015](./ADR-0015-no-shell-autoloader.md) | No shell autoloader: each process loads its own `.env`, nothing exports it into a shell (direnv removed) | Accepted | — | — |
| [ADR-0016](./ADR-0016-documentation-contracts.md) | Documentation contracts: `LINT.IfChange` region markers, a push and CI gate with a `Docs-Checked:` escape, an edit-time reminder (maintainers only in v1) | Accepted | — | — |
| [ADR-0017](./ADR-0017-route-adherence.md) | The prompt hook scopes, ranks and caps its `ROUTE:` lines, states when to read them, and re-surfaces an unread one once on Claude Code | Accepted | — | — |
| [ADR-0018](./ADR-0018-sweep-pending-decisions.md) | Sweep Pending Decisions (SPD): the human-facing session asks everything that waits in one structured call, with a prose fallback | Accepted | — | — |
| [ADR-0019](./ADR-0019-board-config-and-source-adapter.md) | The sprint modules read one `board:` block and one `Source` interface; every status passes through the config or the snapshot fails | Accepted | — | — |
| [ADR-0020](./ADR-0020-test-outcome-classes.md) | Every automated test gets one outcome class (`passed`, `failed`, `known-defect`, `unexpected-pass`, `skipped`) in `reports/test-outcomes.json`, and the run headline comes from those records | Accepted | — | — |
| [ADR-0021](./ADR-0021-evidence-pack-and-host-seam.md) | Evidence is a versioned pack (`evidence-pack/1.0`) built into one offline HTML page per ticket and per bug, with burned redactions, refused secrets and a host seam (default: the agent publishes a private Claude artifact; `local` fallback) | Accepted | — | ADR-0022 (in part) |
| [ADR-0022](./ADR-0022-evidence-page-reference-design.md) | The evidence page is the reference implementation's page, copied, built by the reference `build.py` (Python + Pillow) from `evidence-pack/2.0`, with ADR-0021's safety rules moved into it and the workflow as the `evidence-artifact` skill | Accepted | ADR-0021 (in part) | — |
| [ADR-0023](./ADR-0023-sprint-board-store-and-merge-collector.md) | The Sprint Board keeps one append-only log and one tracker read per sprint, and the Merge Line collector is TypeScript with the source's document contract | Accepted | — | ADR-0030 (§Decision points 1, 4 and 8, amended) |
| [ADR-0024](./ADR-0024-agentic-work-profile-and-permission-posture.md) | Agentic work runs in three tiers with one profile in `orchestration:`; a launched session escalates to its launcher, and workers run in bypass | Accepted | — | — |
| [ADR-0025](./ADR-0025-project-yaml-values-only-schema-documents.md) | `.agents/project.yaml` carries values only; `.agents/project.schema.yaml` is the documented template, its values synced down from the yaml | Accepted | — | — |
| [ADR-0026](./ADR-0026-pi-as-a-declared-harness.md) | Pi joins `HARNESSES` under the same gates; its detection reads two files only, a secret-only block stands in for a deny list, and the session-naming claim of ADR-0024 is corrected | Accepted | — | — |
| [ADR-0027](./ADR-0027-kata-rules-as-lint-and-manifest-checks.md) | KATA rules move from prose to an inline `kata` ESLint plugin, `eslint-plugin-playwright` and manifest checks, shipped at `warn` then `error` through one level constant | Accepted | — | — |
| [ADR-0028](./ADR-0028-oxlint-at-commit-eslint-as-gate.md) | Oxlint runs the KATA rules at commit through the shared `kata` plugin file, ESLint stays the CI gate | Accepted | — | — |
| [ADR-0029](./ADR-0029-orchestration-doctrine-as-a-user-level-skill.md) | The orchestration doctrine moves to the user-level skill `agent-orchestration`; `orca-orchestration` becomes a stub and the repo parts live in `agentic-qa-core/references/fleet-*.md` | Accepted | none | none |
| [ADR-0030](./ADR-0030-sprint-board-ask-writer-and-decision-dock.md) | Sprint Board asks have one locked writer, only the page writes as the owner, and the Decision dock publishes nothing | Accepted | ADR-0023 (§Decision points 1, 4 and 8, amended) | — |
| [ADR-0031](./ADR-0031-agents-md-without-claude-md.md) | No `CLAUDE.md`: every harness reads `AGENTS.md` natively; `.agents/skills` is the one skills copy behind a generated link; one shell reader refuses secret reads on every harness | Accepted | ADR-0012 (the `CLAUDE.md` shim) | — |

> Keep this table in sync whenever an ADR is added or its status changes. It is the fast index every session reads first.

---

## References

- Template: [`ADR-NNNN-template.md`](./ADR-NNNN-template.md)
- AI detection + authoring doctrine: `.agents/skills/agentic-qa-core/references/adr-doctrine.md`
- Where this folder sits in the bigger map: `.context/README.md` and root `CONTEXT.md`
- These records cover **test-architecture** decisions — both the boilerplate's own test framework (KATA layers, fixtures, runner — owned by `/framework-development`) and how it is wired to a specific project under test (discovered by `/project-discovery`).
