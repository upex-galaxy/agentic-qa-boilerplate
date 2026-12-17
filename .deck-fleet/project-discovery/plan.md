# Plan: /project-discovery deck

## Phases (4, the skill's own four phases; Phase 0 resume + repo + scope is the opening of phase 1)

| # | Phase | Subtitle | Slides | Tools touched | Carried objects |
|---|---|---|---|---|---|
| 1 | Constitución / Constitution | Repo, alcance y dominio | 4 to 13 | Terminal, QA Chat, VS Code | session, repo, plan.md, project-config, risk row, term-customer |
| 2 | Arquitectura / Architecture | Cómo está construido | 15 to 21 | VS Code, Terminal | architecture, nfr, ADR-0003 |
| 3 | Infraestructura / Infrastructure | Para que corra y se testee | 23 to 29 | Browser, VS Code, Terminal | build, compose, login contract, CI command |
| 4 | Especificación / Specification | Backlog y entrega | 31 to 35 | Jira, Terminal, QA Chat | SHOP-1, jira:check, refresh-all |

Slides 0 to 2: cover, invocation, folder tree. Map slides at 3, 14, 22, 30. Checkpoints (3 questions each) at 13, 21, 29, 35. 36 slides.

## Cover (§2.1)

- Explicit: `/project-discovery ../shop` (Claude Code, OpenCode), `$project-discovery ../shop` (Codex), `/skill:project-discovery ../shop` (Pi). Prompts keyed by the host name of each logo button (LESSON 6).
- Implicit: a sentence matching the description ("Onboard a project by reverse-engineering its code..."), same on every host. Caller named: `/agentic-qa-onboard`.
- `disable-model-invocation` is not set in the SKILL.md frontmatter, so Implicit is enabled.

## Entry routes and next skills (verified by grep)

- Direct: a person asks to onboard a repo.
- Derivation: `/agentic-qa-onboard` recommends it for a new repo; `/shift-left-testing` and `/sprint-testing` stop and hand off to it when project context is missing (they never run it themselves).
- Next: `project-context` mode `refresh-all` (clean session), then `/test-framework-adaptation`. Consumers of the maps: `/sprint-testing`, `/test-documentation`, `/shift-left-testing`.

## Coverage table (production topic -> phase -> Detail topic)

| Production slide | Phase | Detail topic |
|---|---|---|
| 1 Portada | 1 | Portada |
| 2 Cuándo usarla | 1 | Cuándo usarla |
| 3 Mapa de la skill | 1 | Mapa de la skill |
| 4 Antes de empezar | 1 | Antes de empezar |
| 5 Elegir el alcance | 1 | Elegir el alcance |
| 6 Fase 1 Constitución | 1 | Fase 1 · Constitución |
| 7 El mapa de dominio | 1 | El mapa de dominio |
| 13 Lo que lee y escribe | 1 | Lee y escribe |
| 8 Fase 2 Arquitectura | 2 | Fase 2 · Arquitectura |
| 11 Cómo vive un mapa | 2 | Cómo vive un mapa |
| 12 Salvaguardas | 2 | Salvaguardas |
| 9 Fase 3 Infraestructura | 3 | Fase 3 · Infraestructura |
| 10 Fase 4 Especificación | 4 | Fase 4 · Especificación |
| 14 Al terminar | 4 | Al terminar |
| 15 Invocación y handoffs | 4 | Invocación y handoffs |

Added from SKILL.md (not in production): "Quién espera a una persona" (phase 1) for the worker / routine table.

## Method

The player, CSS, icons, `screenFor` frames and `transfer` are copied from the test-automation pilot by a generator script that swaps only the data (slides, phases, prompts, tree, files, topics). Production text is converted to Detail topics by script from the production DOM (text not retyped).
