# Plan: evidence-artifact deck (rebuild)

Source: `.agents/skills/evidence-artifact/` (SKILL.md, references/workflow.md, pack-schema.md, privacy.md, scripts/build.py, templates). Production deck: 13 slides, snapshot kept at `/tmp/es_slides.txt` during the build.

## Cover (section 2.1)

- `disable-model-invocation` is not set in the SKILL.md frontmatter, so Implicit stays enabled.
- Explicit prompts keyed by host: Claude Code `/evidence-artifact build PROJ-7420`, Codex `$evidence-artifact build PROJ-7420`, OpenCode `/evidence-artifact build PROJ-7420`, Pi `/skill:evidence-artifact build PROJ-7420`.
- Implicit sentence (same on every host, matches the description): "Build and publish the evidence page for PROJ-7420 from the evidence pack". Line under it names the verified caller `/sprint-testing` (Stage 2 and 3 load it).
- Production closing slide says OpenCode and Codex "cargar la skill"; replaced by the section 2.1 forms (CONFLICT in feedback.md).

## Entry routes and next skills

- Entry: loaded by `/sprint-testing` (Stage 2 capture, Stage 3 publish, bug filing); a person can ask for the page directly (retest, exploratory hand-off); a fleet worker loads it and the conductor publishes when the worker could not.
- Next: `/sprint-testing` Stage 3 report (ATR, QA comment), `/bug-screenshot-annotation` for a lone annotated PNG, `/acli` and `/xray-cli` only when linking or attaching.

## Phases (4) and tools

| # | Phase | Tools | Carried object |
|---|---|---|---|
| 0 | Capturar (Stage 2) | Terminal (playwright-cli), VS Code (pack JSON) | `marca TC1`, `PROJ-7431` bug pack |
| 1 | Construir y publicar (Stage 3) | Terminal (`bun run evidence build`), QA · Chat (Artifact publish), Artifact page | `pack.json`, `index.html` |
| 2 | Registrar y enlazar | Terminal (record, board, link), Jira (ATR, QA comment, TC notes), Terminal (attach) | `url publicada`, `miniatura` |
| 3 | Rondas y entrega | VS Code (retest pack), Artifact (retest, deferral), QA · Chat (hand-off) | `ronda 1`, `url privada` |

New frame: `art` (Artifact page: ticket header, verdict chip, one row per case) added to `screenFor`.

## Slides (24)

0 cover, 1 invocation, 2 folder, then per phase: map, tool scenes, checkpoint (3 questions each). Phase 0: Captura (term), El pack (edit), Bug aparte (edit). Phase 1: Build (term), Publicar (chat), La página (art). Phase 2: Registro (term), Enlaces (jira), Miniatura (term). Phase 3: Retest pack (edit), Retest página (art), Aplazados (art), Entrega (chat).

## Coverage: production topic -> phase -> Detail topic

| Production topic | Phase | Detail topic |
|---|---|---|
| Cuándo usarla | 0 | Cuándo usarla |
| Qué ve quien la abre | 0 | Qué ve quien la abre |
| Por qué privada y local | 0 | Privacidad |
| Mapa de la skill | 0 | Mapa de la skill |
| Captura durante el testing | 0 | Captura durante el testing |
| La estructura del pack | 0 | La estructura del pack |
| Build y publicar | 1 | Build y publicar |
| Registrar y enlazar | 2 | Registrar y enlazar |
| El retest | 3 | El retest |
| Aplazados (new, from SKILL.md and pack-schema.md) | 3 | Aplazados |
| En el flujo de QA | 3 | En el flujo de QA |
| Salvaguardas | 3 | Salvaguardas |
| Cierre | 3 | Cierre |
| Portada (chips, intro) | cover | cover and Cuándo usarla |
