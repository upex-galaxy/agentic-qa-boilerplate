# Plan: judgment-day deck

Base: the test-automation pilot player (CSS, player JS, icons, frames) with new slides, phases, cover, tree and Detail topics. ES and EN built from the matching pilot language file by one script.

## Phases (4, same IDs in ES and EN)
| # | Phase | Tools touched | Carried object |
|---|---|---|---|
| 0 | Preparar / Prepare | chat, GitHub (PR), VS Code (AGENTS.md, REGISTRY.md), Jira (ticket intent) | PR #42 then DEMO-42 |
| 1 | Juzgar / Judge | chat (orchestrator, two judges), VS Code diff (judge A, judge B), VS Code edit (severity rule) | mismo brief |
| 2 | Sintetizar / Synthesize | VS Code edit (verdict table), chat (ask before fixing) | veredicto |
| 3 | Arreglar y re-juzgar / Fix and re-judge | VS Code diff (fix agent), chat (re-judge), GitHub (verdict in PR body), chat (combinations with other skills) | JUDGMENT |

Slides (25): 0 cover, 1 invocation, 2 folder, 3 map, 4-7 phase 0 tools, 8 quiz, 9 map, 10-13 phase 1, 14 quiz, 15 map, 16-17 phase 2, 18 quiz, 19 map, 20-23 phase 3, 24 quiz.

## Cover
- `disable-model-invocation` is not set in SKILL.md, so Implicit is enabled. The skill text says it loads only on an explicit judgment or dual-review request (or when /test-automation Review cites it), so the implicit sentence names a dual adversarial review.
- Explicit: `/judgment-day PR de DEMO-42` (Claude Code, OpenCode), `$judgment-day ...` (Codex), `/skill:judgment-day ...` (Pi). Implicit: "Haz una revisión dual adversarial del PR de DEMO-42" / "Run a dual adversarial review on the PR for DEMO-42"; verified caller named: /test-automation (Review phase).

## Entry routes and next skills
- Direct: a person asks for judgment day, a dual or adversarial review, on a nameable target.
- Cited: /test-automation Review (required separate verifier, with /pr-review-lead as the alternative), /git-flow-master (optional pre-PR gate for large or shared-scaffolding diffs), /shift-left-testing (optional, high-risk refinement), skill-refinement-protocol (optional for compact-rule changes).
- Next: /pr-review-lead (complementary second opinion), /git-flow-master (the verdict goes in the PR body), /test-automation resumes its Review.

## Coverage (production topic -> phase -> Detail topic)
| Production topic | Phase | Detail topic |
|---|---|---|
| Portada (chips, lede) | 0 | doc1 Portada |
| Cuándo usarla | 0 | doc2 |
| De dónde viene | 0 | doc3 |
| Mapa de la skill (diagram) | 0 | doc4 |
| Pasos 1 y 2 (leer y resolver skills) | 0 | doc5 |
| Los jueces | 1 | doc6 |
| Severidades | 1 | doc7 |
| Síntesis | 2 | doc8 |
| Arreglar y re-juzgar | 3 | doc9 |
| Qué entrega | 3 | doc10 |
| Dónde aparece | 3 | doc11 |
| Salvaguardas | 3 | doc12 |
| Cierre | 3 | doc13 |
