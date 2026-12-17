# Plan: test-documentation deck (rebuild)

Base: the approved `sprint-testing` pilot player (CSS, JS, `screenFor`, `transfer`, map, breadcrumb, `#reader`, checkpoints). Only the skill-specific data changes: cover, origin, folder, `slides`, `phases`, icons, the Detail topics, prompts.

## Cover (standard 2.1)

- `disable-model-invocation` is not set in the SKILL.md frontmatter, so the Implicit state is enabled.
- Explicit, keyed by host: Claude Code `/test-documentation DEMO-42`, Codex `$test-documentation DEMO-42`, OpenCode `/test-documentation DEMO-42`, Pi `/skill:test-documentation DEMO-42`.
- Implicit, same on every host (matches the `description`): "Document the test cases for story DEMO-42 and tell me which ones are worth automating". Verified caller named under it: `/git-flow-master` (hands off `/test-documentation post-promotion` after a promotion PR merges).

## Entry routes and next skills

| Kind | Who | Evidence |
|---|---|---|
| Direct | a person | `/test-documentation <KEY>`, `repair-traceability <KEY>`, `post-promotion` |
| Implicit caller | `/git-flow-master` | its SKILL.md "Hand-offs": post-promotion pass after a promotion PR merges |
| Upstream artifact | `/sprint-testing` | Story at QA Approved, open ATS as hand-off marker, sprint outlines or `Test`s |
| Upstream artifact | `/exploratory-testing` | `candidate-scenarios.md` (only `oracle: confirmed` is scored) |
| Upstream artifact | `project-context` mode `coverage` | gap list, discovery-driven scope |
| Next skill | `/test-automation` | Candidate TCs with a `Verdict signed:` line |
| Next skill | `/regression-testing` | runs the RTP membership into an RTR |
| Terminal | manual suite / reports | Manual and Deferred never reach automation |

## Phases (four, like the pilots)

| # | Phase | Tools touched | Carried objects | Exit / stop |
|---|---|---|---|---|
| 0 | Prepare | Chat, Terminal (acli, xray), Jira, Editor (`plan.md`) | DEMO-42, jira-xray, plan.md | RED preflight stops; unknown mode or key asks; unsettled modality fails closed |
| 1 | Analyze | Jira, Terminal (git grep), Editor (`scenarios.md`), Form | DEMO-42, Refinement notes, scenarios | read-only until Phase 3; cross-cutting traits are not TCs |
| 2 | Prioritize | Editor (`PRIORITIZATION`), Jira, Chat | ROI score, DEMO-81, signed verdict | observed oracle gets no verdict; a person signs Candidate and Manual |
| 3 | Document | Jira, Terminal (xray), Editor (`.feature`, reports), Xray, Chat | ATS, TC, RTP, reports | Set-first order; title before label; unattended runs stop before any Jira write |

## Slides (36)

0-2 cover, invocation, folder. Phase 0: map, Modes (chat), Requirements (term), Modality (term), Scope (jira), Session plan (edit), checkpoint. Phase 1: map, Inputs (jira), Source code (term), Sprint drafts (jira), TC identity (edit), Derivation (form), checkpoint. Phase 2: map, ROI (edit), Prior bug (jira), Signature (chat), ROI comment (jira), checkpoint. Phase 3: map, Containers (jira), Create and link (term), Gherkin (edit), Title (jira), States (jira), RTP (xray), Reports (edit), Deferred comment (jira), Verifier (jira), Combinations (chat), Handoff (chat), checkpoint.

## Coverage table (production topic to phase to Detail topic)

| Production slide (ES / EN) | Phase | Detail topic id | Scene that opens it |
|---|---|---|---|
| 1 Portada / Cover | 0 | doc1 | cover (via Details on map) |
| 2 Mapa del workflow / Workflow map | 0 | doc2 | map |
| 3 Modos e invocación / Modes and invocation | 0 | doc3 | Modes |
| 4 Gates de entrada / Entry gates | 0 | doc4 | Requirements |
| 5 Fase 0 · Modalidad TMS | 0 | doc5 | Modality |
| 6 Fase 0 · quién crea los TCs | 0 | doc6 | Session plan |
| 7 Alcances / Scopes | 0 | doc7 | Scope |
| 8 Bug-driven · regla de oro | 2 | doc8 | Prior bug |
| 9 Fase 1 · Analyze: inputs | 1 | doc9 | Inputs, Source code |
| 10 Fase 1 · identidad del TC | 1 | doc10 | Sprint drafts, TC identity |
| 11 Fase 1 · derivación 1:N | 1 | doc11 | Derivation |
| 12 Fase 2 · ROI | 2 | doc12 | ROI |
| 13 Fase 2 · veredictos | 2 | doc13 | Signature, ROI comment |
| 14 Fase 3 · contenedores | 3 | doc14 | Containers |
| 15 Fase 3 · enlazado + naming | 3 | doc15 | Create and link |
| 16 Fase 3 · crear los TCs | 3 | doc16 | (selector) |
| 17 Fase 3 · Gherkin de calidad | 3 | doc17 | Gherkin |
| 18 Fase 3 · veredicto → estado | 3 | doc18 | States |
| 19 Fase 3 · promoción al RTP | 3 | doc19 | Title, RTP |
| 20 Fase 3 · reportes y registro durable | 3 | doc20 | Reports, Deferred comment |
| 21 Cierre del stage · verificador + footer | 3 | doc21 | Verifier |
| 22 Orquestación + herramientas | 3 | doc22 | (selector) |
| 23 Una corrida realista | 3 | doc23 | (selector) |
| 24 Cierre | 3 | doc24 | Combinations, Handoff |

Production text is copied into the topics by script (class names mapped to the player's `ref-*` set, animation hooks and ids removed), then compared against the original text per topic (see `notes.md`).
