# Plan: pr-review-lead deck (rebuild on the pilot player)

Source: `.agents/skills/pr-review-lead/` (SKILL.md, 3 references, evals). Callers verified: `/test-automation` Phase 3 (required separate verifier, with `/judgment-day`), `agentic-qa-core/references/stage-gates.md`. Siblings: `/judgment-day`, `/code-review`, `/git-flow-master`, `/framework-development`. Frontmatter has no `disable-model-invocation`, so Implicit stays enabled.

## Cover (§2.1)
- Explicit: `/pr-review-lead acme/shop-tests#205 standard` (Codex `$pr-review-lead ...`, OpenCode `/pr-review-lead ...`, Pi `/skill:pr-review-lead ...`), keyed by host name.
- Implicit: "Revisa el PR de automatización acme/shop-tests#205 y dame feedback para quien lo abrió" (same on every host); via-line names `/test-automation` (Review phase) as a verified caller.

## Entry routes
Direct (a person asks for a review of a colleague's PR, this repo or `owner/repo#PR`); by assignment (`/test-automation` Review phase, or a conductor, asks for the required separate verifier). Upstream artifact: the PR that `/git-flow-master` opened.

## Phases (4) and tools
| # | Phase | Steps | Tools (frames) | Carried object |
|---|---|---|---|---|
| 1 | Preparar | 0 strictness, gates, 1 doctrine | Chat, Terminal (gh api probes) | Standard · doctrina |
| 2 | Analizar | 2 gather PR, 3 evidence + two axes + lying tests | GitHub PR page, Terminal, Diff editor, Chat | PR #205, patch, finding |
| 3 | Presentar | 4 checkpoint table + score, 5 triage | Findings report, Chat | Findings, score, scope |
| 4 | Publicar | 6 draft, 7 explicit go + post, handoffs | Editor (draft), Chat, Terminal | Draft, comment URL |

Slides (25): 0 cover, 1 entry routes, 2 folder tree, then per phase map + frames + quiz (3 questions each): P1 3-7, P2 8-13, P3 14-18, P4 19-24.

## Coverage (production topic → phase → Detail topic)
| Production topic | Phase | Detail topic |
|---|---|---|
| 1 Portada | 1 | Portada |
| 2 Cuándo usarla | 1 | Cuándo usarla |
| 3 Dónde vive en el pipeline | 1 | Dónde vive en el pipeline |
| 4 Mapa de la skill | 1 | Mapa de la skill |
| 5 Paso 0 Rigor | 1 | Paso 0 · Rigor |
| 6 Paso 1 Doctrina | 1 | Paso 1 · Doctrina |
| (new, from SKILL.md) Who holds the gates | 1 | Quién decide |
| 7 Paso 2 Reunir el PR | 2 | Paso 2 · Reunir el PR |
| 8 Paso 3 Evidencia | 2 | Paso 3 · Evidencia |
| 9 La nota de 0 a 10 | 3 | La nota de 0 a 10 |
| 10 Pasos 4 y 5 | 3 | Pasos 4 y 5 |
| 11 Pasos 6 y 7 | 4 | Pasos 6 y 7 |
| 12 Salvaguardas | 4 | Salvaguardas |
| 13 Qué lee y qué deja | 4 | Qué lee y qué deja |
| 14 Cierre | 4 | Cierre · invocación y handoffs |

Detail topics are produced by a script that converts each production section to reader markup, so text is copied as is. Known conflict: slide 14 says OpenCode/Codex "load the skill"; fixed to the §2.1 forms.
