# Plan: test-framework-adaptation (rebuild)

Skill: `/test-framework-adaptation` (kind workflow, one mode `adapt`, `$ARGUMENTS` forwarded). `disable-model-invocation` is not set, so Implicit is enabled. No project-level caller runs it: `/project-discovery` closes with "invoke test-framework-adaptation", and the `/test-automation` readiness gate stops and tells the person to run it (the gate never auto-runs it). Implicit note therefore names those two as the skills that ask for it, never as automatic callers.

## Cover
- Explicit: `/test-framework-adaptation adapt booking` (Claude Code, OpenCode), `$test-framework-adaptation adapt booking` (Codex), `/skill:test-framework-adaptation adapt booking` (Pi). Keyed by host name.
- Implicit (same on every host): "Adapta el framework a mi proyecto: conecta el login, las variables y los fixtures con el stack real" / "Adapt the framework to my project: wire the login, the variables and the fixtures to the real stack". Via line: the agent recognizes it from the description; `/project-discovery` and the `/test-automation` readiness gate point the person at it.

## Entry routes
Person invokes directly (after `/project-discovery` and, ideally, `/project-context refresh-all`). Upstream artifacts: discovery maps, `.context/project-config.md`, `.env.example`. Never an automatic caller. A repo already adapted gets a report and stops.

## Folder
`SKILL.md`, `references/adaptation-workflow.md` (the whole Phase 0-9 workflow), `evals/evals.json` (7 trigger evals).

## Phases (4, map grid is 4 wide)
| # | Phase | Skill phases | Tools | Carried object | Gate |
|---|---|---|---|---|---|
| 0 | Analizar / Analyze | 0-2, no writes | chat, terminal, editor | `GENERIC` table, then `plan.md` | explicit plan approval (person, conductor, or stop for a routine) |
| 1 | Cablear / Wire | 3-5 | editor, terminal | `ACME` identity, token | missing secret: stop, human types it |
| 2 | Construir / Build | 6-7 | editor, diff, terminal, chat | `Order` entity, `ACME-101` | CI secrets: ask first |
| 3 | Validar / Validate | 8-9 | terminal, editor, chat | `repo:check`, `ADAPTED` table | gate stops at first failure |

Checkpoint after every phase (3 questions each). Example project is fictional: key `ACME`, entity `Order`, host `shop.example.test`.

## Coverage (production topic -> phase -> Detail topic)
| Production topic | Phase | Detail topic |
|---|---|---|
| Portada | 0 | Portada |
| Cuándo usarla | 0 | Cuándo usarla |
| Mapa de la skill | 0 | Mapa de la skill |
| Re-ejecutable | 0 | Re-ejecutable |
| Fase 0 · Prerrequisitos | 0 | Fase 0 · Prerrequisitos |
| Fase 1 · Análisis | 0 | Fase 1 · Análisis |
| Estrategia de auth | 0 | Estrategia de auth |
| Fase 2 · El plan | 0 | Fase 2 · El plan |
| Fase 3 · Identidad | 1 | Fase 3 · Identidad |
| Fase 4 · OpenAPI | 1 | Fase 4 · OpenAPI |
| Fase 5 · Auth | 1 | Fase 5 · Auth |
| Fase 6 · Primera entidad | 2 | Fase 6 · Primera entidad |
| Fase 7 · CI y MCP | 2 | Fase 7 · CI y MCP |
| Fase 8 · Validación | 3 | Fase 8 · Validación |
| Fase 9 · Cierre | 3 | Fase 9 · Cierre |
| Salvaguardas | 3 | Salvaguardas |
| Cierre (invocación y handoffs) | 3 | Cierre |
