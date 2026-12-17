# Plan: sprint-conductor deck

Kind: rebuild on the pilot player (sprint-testing ES/EN). Source: `.agents/skills/sprint-conductor/` (SKILL.md, `references/{boot-and-resume,watch-pass,round-close}.md`, `evals/evals.json`). Session id: see trailers.

## Phases (4, 35 slides)

| # | Phase | Tools touched | Carried object | Exits and side routes |
|---|---|---|---|---|
| 0 | Boot (Arrancar) | Chat, VS Code, Sprint Board, Terminal, Orca | `sprint-7`, `run-7`, pre-flight result | State A: one line and stop, nothing written. Failed sibling fetch: escalate, no drift statement. Resume check found: `--resume` path replaces boot steps 2-6. |
| 1 | Watch (Vigilar) | Terminal, GitHub, Sprint Board, Orca, VS Code | `DEMO-12`, build `b30f421` | NEW/RECHECK none: go to the reads. Not deployed: `held`. Fleet full: `held`. No worth: `skipped`. Redeploy with live workers. |
| 2 | Close (Cerrar) | Jira, Chat (subagent), VS Code, Terminal, Orca | final status, `progress.md`, verdict | Poll ends without value: transition did not land. Row fails: ask worker. Waiting owner OK: BLOCKED + hold. |
| 3 | Resume (Retomar) | Orca, Terminal, Chat, Sprint Board, VS Code | new handle, resume message, `compact_rules` | No one at the keyboard (routine): held + needs-you, drafts, skip with reason. |

New frames added to the pilot player: `orca` (Run, workers and mailbox rows) and `sboard` (Sprint Board ticket rows with arrival state). Both reuse the `testrow` styles of the pilot.

## Cover (section 2.1)

- `SKILL.md` frontmatter has no `disable-model-invocation`: Implicit stays enabled.
- Explicit: `/sprint-conductor 7 --cap 3` (Claude Code, OpenCode), `$sprint-conductor 7 --cap 3` (Codex), `/skill:sprint-conductor 7 --cap 3` (Pi). Prompts keyed by host name.
- Implicit: "Arranca el conductor del sprint 7 y deja vigilando el entorno de pruebas" / "Boot the sprint conductor for sprint 7 and keep watching the test environment". Matches the description and `evals.json` (should-trigger-boot).
- Verified callers: none (grep over the repo: `agentic-qa-onboard` only points to it; `sprint-testing` and `fleet-conductor.md` name it as the owner of the maneuver). The Implicit note says so.

## Entry routes and next skills

Entry: direct request, implicit sentence, sentinel wake and `--resume` (same session, not a new invocation). Receivers: `/sprint-testing` workers (fleet mode), `/agent-orchestration` (transport), `/acli` `/xray-cli`, `/evidence-artifact`, `/git-flow-master`.

## Coverage table (production topic -> phase -> Details topic)

| Production slide | Phase | Detail topic |
|---|---|---|
| 1 Portada | 0 | doc1 Portada |
| 2 Mapa del conductor | 0 | doc2 |
| 3 Quien hace que | 0 | doc3 |
| 4 Orca requerido | 0 | doc4 (gate slide) |
| 5 Boot en siete pasos | 0 | doc5 (session, board, Run, status slides) |
| 6 Pre-flight del conductor | 0 | doc6 (pre-flight slide) |
| 7 Watch pass | 1 | doc7 (detect, deploy check, triage, launch, reads, pass line) |
| 8 Redeploy a mitad de ronda | 1 | doc8 (redeploy slide) |
| 9 Cierre de un worker | 2 | doc9 (read-back, subagent, record, verdict, close) |
| 10 Retomar tras un reinicio | 3 | doc10 (find workers, restore, resume message) |
| 11 Lo que nunca hace | 3 | doc11 (nobody at the keyboard, limits) |
| 12 Cierre / Para llevarte | 3 | doc12 (other skills) |
