# Plan: jira-administration deck (rebuild on the presentation standard)

## Sources read
SKILL.md (42 lines), references/components.md, references/instance-migration.md, evals/evals.json, the production deck pair (15 slides), callers (`/xray-cli` closes a site move with this mode; `agentic-qa-onboard` orders it after the three catalog syncs).
`disable-model-invocation` is not set in the frontmatter, so the Implicit toggle stays enabled.

## Cover (section 2.1)
- Explicit: `/jira-administration components DEMO ../demo-app` (Codex `$jira-administration ...`, Pi `/skill:jira-administration ...`, Claude Code and OpenCode `/jira-administration ...`).
- Implicit: "Reconcile the Jira Components of project DEMO with the real modules of our app" (ES counterpart). Verified caller named in the via line: `/xray-cli` (after an Xray site move).

## Phases (4)
| # | Phase | Tools | Carried object |
|---|---|---|---|
| 0 | Elegir el modo / Pick the mode | chat, terminal, editor (project.yaml) | mode token |
| 1 | Components: plan y aplicar | chat, Jira, terminal, editor (plan JSON) | plan file |
| 2 | Migración: repuntar y verificar | terminal, chat, editor (project.yaml) | target host |
| 3 | Catálogos y cierre | editor (manifest), terminal, chat | catalogs, report |

Only one of phases 1 and 2-3 runs per invocation (one mode per run). Components ends at phase 1; the map caption says so.

## Entry routes and next skills
Entry: direct request, `/xray-cli` (site move), `agentic-qa-onboard` (adoption order). Next: `/git-flow-master` (commits, push per git policy), `/acli` (team re-login), testing skills that fill the component of each issue.

## Coverage table (production topic -> phase -> Detail topic)
| Production slide | Phase | Detail topic |
|---|---|---|
| 1 Portada | 0 | Portada |
| 2 Cuándo usarla | 0 | Cuándo usarla |
| 3 Mapa de la skill | 0 | Mapa de la skill |
| 4 El contrato sellado | 0 | Contrato sellado |
| 13 Salvaguardas | 0 | Salvaguardas |
| 5 Components: qué y por qué | 1 | Components · Qué y por qué |
| 6 Components fases 1 y 2 | 1 | Components · Fases 1 y 2 |
| 7 Components fases 3 y 4 | 1 | Components · Fases 3 y 4 |
| 8 Migración: por qué | 2 | Migración · Por qué |
| 9 Migración fases 0 y 1 | 2 | Migración · Fases 0 y 1 |
| 10 Migración fases 2 y 3 | 2 | Migración · Fases 2 y 3 |
| 11 Migración fase 4 | 3 | Migración · Fase 4 |
| 12 Migración fase 5 y reporte | 3 | Migración · Fase 5 y reporte |
| 14 Qué lee y qué deja | 3 | Qué lee y qué deja |
| 15 Cierre | 3 | Cierre |
