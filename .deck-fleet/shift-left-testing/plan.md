# Plan: shift-left-testing deck (rebuild)

Source: `.agents/skills/shift-left-testing/` (SKILL.md 455 lines, 6 references, evals). Frontmatter has no `disable-model-invocation`, so the Implicit state is enabled.

## Phases (4, same route in ES and EN)

| # | Phase | Skill part | Tools the frames touch | Carried objects |
|---|---|---|---|---|
| 0 | Preparar / Prepare | Readiness Preflight Gate, Phase 0 (resume, modality, `/acli`, context check, candidates, `plan.md`) | Chat, Terminal, Editor, Jira | `Pedido`, `Mapas`, `Lote`, `batch-id` |
| 1 | Seleccionar / Select | Phase 1 (read, type filter, label freshness, veto and score, ranked table + OK, subtask, PO questionnaire) | Terminal, Jira, Chat, Editor | `Historias`, `DEMO-103`, `Lote OK`, `Preguntas` |
| 2 | Refinar / Refine | Phase 2 (outline-scope playbook, what the Story omits, refined ACs, outlines, interview, summary + OK, fleet seam) | Jira, Editor, Chat, Board | `Preguntas`, `ACs`, `Outlines`, `Resumen` |
| 3 | Entregar / Hand off | Phase 3 (ACs + description, ATP field, AI Effort, comment, labels, transition, subtask close, trace, batch report, footer) | Jira, Terminal, Editor, Chat | `ACs refinados`, `ATP`, `Etiquetas`, `Informe` |

## Cover (section 2.1)
- Explicit: `/shift-left-testing DEMO-101,102,103` (Claude Code, OpenCode), `$shift-left-testing ...` (Codex), `/skill:shift-left-testing ...` (Pi).
- Implicit: "Quiero refinar los criterios de aceptación de unas historias del backlog antes de que entren al sprint" (matches the description: refine ACs on backlog Stories before sprint). Line: the agent matches the description; verified: `/agentic-qa-onboard` and `git-flow-master` route to it (table rows) but no skill runs it automatically.
- Implicit is enabled (no `disable-model-invocation`).

## Entry routes (slide 2)
Person (explicit or by description); `/agentic-qa-onboard` recommends it for pre-sprint refinement; fleet worker per Story launched by a conductor (fleet seam, optional). Upstream artifacts it reads: business context maps, master test plan, Story ACs.
Next skills: `/sprint-testing` (short-circuit only on published ATP body + fresh labels), `/test-documentation`, `/test-automation`, `/regression-testing`, `/project-discovery` + `/project-context` (missing context), `/judgment-day` (optional).

## Coverage: production topic -> phase -> Detail topic
| Production slide | Phase | Detail topic id / label |
|---|---|---|
| 1 Portada | 0 | doc1 Portada |
| 2 Mapa del workflow + contrato agéntico | 0 | doc2 Mapa del workflow |
| 3 Preflight Gate | 0 | doc3 Preflight Gate |
| 4 Phase 0 Session Init | 0 | doc4 Phase 0 · Session Init |
| 16 Cierre (invocation half) | 0 | doc5 Cómo invocarlo (corrected per standard 2.1) |
| 5 Selection embudo | 1 | doc6 Phase 1 · Selection |
| 6 Veto y gate | 1 | doc7 Veto y gate |
| 7 Loop outline | 2 | doc8 Alcance outline |
| 8 El corazón | 2 | doc9 El corazón |
| 9 Buffer y gate | 2 | doc10 Buffer y gate |
| 15 Fleet seam | 2 | doc11 Fleet seam |
| 10 Seis mutaciones | 3 | doc12 Handoff |
| 11 Guardrails | 3 | doc13 Guardrails |
| 12 Light verifier | 3 | doc14 Light verifier |
| 13 Batch report | 3 | doc15 Batch report |
| 14 Session footer | 3 | doc16 Session footer |
| 16 Cierre (next skills half) | 3 | doc17 Qué viene después |

Not in production, added from the skill: AI Effort write (step 2b) note inside doc12.
`shift-left-craft.{es,en}.html` is a separate deck and stays untouched.
