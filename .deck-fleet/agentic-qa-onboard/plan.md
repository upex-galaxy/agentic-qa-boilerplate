# Plan: agentic-qa-onboard deck (rebuild on the pilot player)

Kind: rebuild. The 14-slide production deck becomes 14 Detalle/Details topics; the narrative is new, on the pilot player.

## Cover (standard §2.1)
- `SKILL.md` has no `disable-model-invocation`, so Implicit stays enabled.
- Explicit, keyed by host: Claude Code `/agentic-qa-onboard I am new to this repo`, Codex `$agentic-qa-onboard ...`, OpenCode `/agentic-qa-onboard ...`, Pi `/skill:agentic-qa-onboard ...` (same fictional argument).
- Implicit (same on every host): "I'm new to this QA repo and I don't know where to start" (matches the description: "someone is new or lost"). Line under it: recognized from the skill description; the repo router (`agent-context-map.md`, row "Learn the repo, or you are lost") also routes to it.

## Entry routes (slide 2) and next skills
- Direct: person types `/agentic-qa-onboard` or says they are lost.
- Implicit: the router row in `.agents/instructions/agent-context-map.md` and the "First-time orientation" row of `git-flow-master/SKILL.md` point to it. No skill calls it as a sub-step.
- Upstream artifact (not a caller): `bun setup` / `create-agentic-qa` print `/agentic-qa-onboard` as the next step.
- Next skills (handoff, never executed here): `/shift-left-testing`, `/sprint-testing`, `/sprint-conductor`, `/exploratory-testing`, `/test-documentation`, `/test-automation`, `/regression-testing`, `/project-discovery`, `/test-framework-adaptation`, `/framework-development`, `/agent-orchestration`.

## Folder (slide 3)
`.agents/skills/agentic-qa-onboard/`: `SKILL.md`, `evals/`, `evals.json`. No `references/` folder, so no file-list dialog.

## Phases (4), carried objects, tools
| # | Phase | Tools (frames) | Carried object |
|---|---|---|---|
| 0 | Ubicar / Locate | Chat x3: single question, teaching mode, four paths | (none) |
| 1 | Explicar / Explain | VS Code (project.yaml, package.json), Jira (stages, artifacts), Terminal (jira-workflows, tests:map), Chat (executors) | Stack, Etapas, jira-workflows, Orquestación |
| 2 | Preparar / Prepare | Terminal (bun setup, doctor), Chat (tools), Terminal (Jira catalogs), Chat (discovery, adaptation), VS Code (git_strategy), Terminal (checklist) | Base en verde, Catálogos, Jira listo, project.yaml, git_strategy |
| 3 | Derivar / Hand off | Chat (offer a deck), Terminal (open the deck), Chat (handoff), Chat (safeguards) | sprint-testing, Orientación |

29 slides: cover, invocation, folder, then per phase map + tool scenes + checkpoint (3 questions each).

## Coverage: production topic -> phase -> Detail topic
| Production slide | Phase | Detail topic |
|---|---|---|
| 1 Portada | 0 | doc1 Portada |
| 2 Cuándo usarla | 0 | doc2 Cuándo usarla |
| 3 Mapa | 0 | doc3 Mapa |
| 4 Modo enseñanza | 0 | doc4 Modo enseñanza |
| 6 El tour (stack) | 1 | doc5 Stack |
| 8 El pipeline | 1 | doc6 Pipeline |
| 9 Artefactos | 1 | doc7 Artefactos |
| 10 Varias sesiones | 1 | doc8 Varias sesiones |
| 7 Proyecto nuevo | 2 | doc9 Proyecto nuevo |
| 11 MCPs y variables | 2 | doc10 MCPs y variables |
| 12 Checklist | 2 | doc11 Checklist |
| 5 Protocolo de apertura | 3 | doc12 Decks |
| 13 Salvaguardas | 3 | doc13 Salvaguardas |
| 14 Cierre | 3 | doc14 Cierre |

Production text is converted programmatically (tags only), not retyped; changes limited to contradictions with the skill or the new player, listed in `feedback.md`.
