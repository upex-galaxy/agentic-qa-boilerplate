# Plan: framework-development deck

Kind: rebuild on the test-automation pilot player (4 phases, same CSS and engine). Source: `.agents/skills/framework-development/SKILL.md` (no `disable-model-invocation`, so Implicit is enabled).

## Phases

| # | Phase | What the agent does | Tools it touches | Carried object |
| --- | --- | --- | --- | --- |
| 0 | Alcance / Scope | Picks default pipeline or mode `instructions`, clears the toolchain preflight, runs the Phase 0 path self-check and the resume check | Chat, Terminal, VS Code (kata-invariants §10) | `api-retry-fixture` (change name) |
| 1 | Planificar / Plan | One Plan subagent writes `plan.md`, the person approves, an Accepted ADR when the three gates pass | VS Code (plan.md, ADR), Chat | `plan.md` |
| 2 | Programar / Code | Sequential batches, one line per task, stop on failure, optional worker wave | Terminal, VS Code | `batch 1` |
| 3 | Verificar y cerrar / Verify and close | Four parallel verifiers, REJECT path, docs follow-through and V5, Archive with retro, handoff to git | Terminal, VS Code diff, Chat | `4 × exit 0`, `archive path` |

## Cover

- Explicit prompts keyed by host: Claude Code `/framework-development api-retry-fixture`, Codex `$framework-development api-retry-fixture`, OpenCode `/framework-development api-retry-fixture`, Pi `/skill:framework-development api-retry-fixture`.
- Implicit sentence (matches the description): "Agregá un método de reintento a la fixture de API del boilerplate y dejá los docs al día" / "Add a retry helper to the boilerplate's API fixture and keep the docs up to date".
- Verified caller named in the implicit note: `/regression-testing` and `/exploratory-testing` tell the agent to exit and invoke `/framework-development` for framework changes.

## Entry routes

1. Direct: a maintainer asks for a framework change or an instruction edit.
2. Redirect: `/regression-testing`, `/exploratory-testing`, `/pr-review-lead` and `/test-automation` (FORBIDDEN path rows) send framework work here. Upstream artifact, not a caller: `skill-improvements.md` input in the fleet profile.
3. Next skills: `/git-flow-master` (commit and PR), `/test-automation` (consumer specs after a split), `/agent-orchestration` (optional wave).

## Slides (28)

0 cover, 1 invocation, 2 files, then per phase: map, tool scenes, checkpoint (3 questions). Phase map slides at 3, 9, 14, 20.

## Coverage: production topic → phase → Detail topic

| Production slide | Phase | Detail topic |
| --- | --- | --- |
| 1 Portada | 0 | doc1 |
| 2 Cuándo sí, cuándo no | 0 | doc2 |
| 3 Mapa del flujo | 0 | doc3 |
| 4 Preflight | 0 | doc4 |
| 5 Fase 0 | 0 | doc5 |
| 6 Fase 1 · Plan | 1 | doc6 |
| 7 ADR | 1 | doc7 |
| 12 Si el cambio es una skill | 1 | doc8 |
| 13 Invariantes KATA | 1 | doc9 |
| 8 Fase 2 · Code | 2 | doc10 |
| 14 cli/ cerrado a imports | 2 | doc11 |
| 15 Rieles de seguridad | 2 | doc12 |
| 9 Fase 3 · Verify | 3 | doc13 |
| 10 Docs follow-through | 3 | doc14 |
| 11 Fase 4 · Archive | 3 | doc15 |
| 16 Entradas y salidas | 3 | doc16 |
| 17 Cierre | 3 | doc17 |
