# Plan: session-handoff deck (QA boilerplate)

Kind: rebuild on the pilot player. Base: `sprint-testing` pilot (player, CSS, icons, `screenFor`, `transfer`, map, `#reader`, checkpoints). Source: `.agents/skills/session-handoff/` (SKILL.md, references x3, templates/handoff.md, evals).

## Cover (section 2.1)
- `SKILL.md` has no `disable-model-invocation`, so Implicit is enabled.
- Explicit: Claude Code `/session-handoff`, Codex `$session-handoff`, OpenCode `/session-handoff`, Pi `/skill:session-handoff` (the skill takes no arguments; the skill name is the highlighted token).
- Implicit: "The context is already at 500k tokens, hand this session over to a fresh one so we continue where we stopped" (same on every host). Verified callers: none (the repo search found only the onboarding deck pointer and a settings allow-rule); the note says so.

## Entry routes (slide 2)
- Direct: the owner asks (`/session-handoff`, "hagamos el handoff").
- Implicit: the agent matches the description (window filling, work must outlive the session).
- Brief of a conductor or routine: writes the file, launches only when the brief names handoff and launch.
- Not a caller: `/agent-orchestration` (task handoff, other family), Engram (durable facts).

## Folder tree (slide 3)
`session-handoff/` > `SKILL.md`, `references/` (capture-contract.md, successor-launch.md, auto-trigger.md), `templates/` (handoff.md), `evals/` (evals.json).

## Phases (4)
| # | Phase | Tools | Carried object |
|---|---|---|---|
| 1 | Decidir | Chat, Terminal | `500k tokens` |
| 2 | Capturar | VS Code, Terminal | `estado vivo` |
| 3 | Escribir | Terminal, VS Code | `handoff-02.md` |
| 4 | Lanzar | Terminal, Chat, Terminal, Chat | `handoff-02.md`, `primer prompt`, `terminal handle` |

## Coverage table (production topic -> phase -> Detail topic)
| Production slide | Phase | Detail topic |
|---|---|---|
| 1 Portada | 1 | Portada |
| 2 Que es y que no | 1 | Que es y que no |
| 3 Mapa | 1 | Mapa de la skill |
| 4 Disparo manual | 1 | Disparo manual |
| 5 Disparo automatico | 1 | Disparo automatico |
| 6 Secciones 0 a 4 | 2 | Las secciones §0 a §4 |
| 7 Secciones 5 a 9 | 2 | Las secciones §5 a §9 |
| 8 Reglas de captura | 2 | Reglas de captura |
| 9 Escribir y nombrar | 3 | Escribir y nombrar |
| 10 Lanzar | 4 | Lanzar la sucesora |
| 11 Limites | 4 | Limites |
| 12 Salvaguardas | 4 | Salvaguardas |
| 13 Cierre | 4 | Invocacion y canon |

Stage slide list (21): 0 cover, 1 entry routes, 2 folder, 3 map, 4-5 Decidir (chat, terminal), 6 checkpoint, 7 map, 8-9 Capturar (editor, terminal), 10 checkpoint, 11 map, 12-13 Escribir (terminal, editor), 14 checkpoint, 15 map, 16-19 Lanzar (terminal, chat, terminal, chat), 20 checkpoint.
