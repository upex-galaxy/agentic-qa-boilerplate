# Plan: git-flow-master deck

Kind: rebuild on the test-automation pilot player (4 phases, 3 questions per checkpoint). Production deck (19 slides) becomes 19 Detalle/Details topics, copied as is.

## Cover (standard 2.1)
- Explicit: Claude Code and OpenCode `/git-flow-master commit and push DEMO-42`, Codex `$git-flow-master ...`, Pi `/skill:git-flow-master ...`. SKILL.md has no `disable-model-invocation`, so Implicit is enabled.
- Implicit sentence (same on every host, matches the description): "Commit my changes and open a pull request for DEMO-42". Via line names /test-automation, which hands over a clean local review.

## Entry routes
- Direct: a person asks for a branch, commit, push, PR, conflict fix, stacked PRs, worktree or strategy setup.
- By hand-over: /test-automation after ACCEPT, /framework-development after verify, /agentic-qa-onboard for Strategy Setup, /pr-review-lead routes "open the PR, fix conflicts" here.
- Next skills: /edd (doctrine, gate), /judgment-day (big diff), /regression-testing (Sanity CI), /test-documentation post-promotion, /acli.

## Phases and tools
| # | Phase | Tools | Carried object |
|---|---|---|---|
| 0 | Leer (state and strategy) | Terminal, Editor (project.yaml), Chat | `main-integration` |
| 1 | Ramificar (branch and commit) | Terminal, Editor (commit message) | `test/DEMO-42` |
| 2 | Publicar (push and PR) | Terminal, GitHub, Editor (PR body) | `PR #205` |
| 3 | Cerrar y recuperar (watch, conflicts, split, hand off) | GitHub, Terminal, Chat | `PR #205` merged |

Slides (28): 0 cover, 1 invocation, 2 files, 3 map, 4-7 phase 0 tools, 8 quiz, 9 map, 10-13 phase 1, 14 quiz, 15 map, 16-20 phase 2, 21 quiz, 22 map, 23-26 phase 3, 27 quiz.

## Coverage (production topic -> phase -> Detail topic)
| Production slide | Phase | Detail topic |
|---|---|---|
| 1 Portada, 2 Mapa, 3 Deteccion, 4 Catalogo, 5 Strategy Setup, 10 Paridad de rulesets, 11 Divergencias aceptadas | 0 | same order, doc ids 1-5, 10, 11 |
| 7 Invariantes, 8 Forma del commit, 9 Trailers, 15 Worktrees, 16 Ciclo del worktree | 1 | doc ids 7, 8, 9, 15, 16 |
| 6 Push Regla 5, 12 Pull requests, 13 PRs encadenados, 14 Trunk SDET | 2 | doc ids 6, 12, 13, 14 |
| 17 Conflictos, 18 Reglas, 19 Cierre | 3 | doc ids 17, 18, 19 |

Known conflict: production Cierre says OpenCode and Codex "load the skill by name in prose"; standard 2.1 says `/git-flow-master` (OpenCode) and `$git-flow-master` (Codex). Corrected and logged in feedback.md.
