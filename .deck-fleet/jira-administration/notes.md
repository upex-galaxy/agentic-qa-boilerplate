# Notes: jira-administration deck

## Files changed
- `packages/decks/jira-administration/how-it-works.es.html`
- `packages/decks/jira-administration/how-it-works.en.html`
- `.deck-fleet/jira-administration/` (plan, log, grids, notes, feedback, delivery)

## Shape
35 slides in both languages (3 opening, 4 maps, 4 checkpoints, 24 tool scenes). Phases: 01 Elegir/Pick, 02 Components, 03 Migración/Migration, 04 Catálogos/Catalogs. One mode per run: phase 02 or phases 03 and 04. Tools: chat, terminal, Jira, editor. 15 Detail topics copied from the 15 production slides (coverage table in plan.md).

## Coverage
All 15 production slides map to one Detail topic each (Portada, Cuándo usarla, Mapa, Contrato sellado, Salvaguardas in phase 1; the three Components slides in phase 2; Migración por qué, fases 0 y 1, fases 2 y 3 in phase 3 ... see plan.md for the exact phase of each; the Detail panel lists the topics per phase). Diagrams (contract, 200 OK failure) kept as inline SVG with styles scoped to the reader. Production text copied as is except the items under CONFLICT in feedback.md.

## Verified
- review.cjs: ES/EN parity true, no page errors, pane area 0.55 at 1440 (min font 16.7 px), 0.36 at 768 and 0.40 at 390 (min font 12 px), no hscroll. Only `clip station` (known false positive) and one `clip drill` at 390 on the "Siguientes skills" crumb: looked at in the screenshot, the crumb reads in full.
- hop.cjs: every tool change prints "From cargo To" (chat to terminal, terminal to Jira, Jira to editor, editor to terminal, terminal to chat, terminal to editor); same-app neighbours print "same".
- mid.cjs at 390 for hops arriving at slides 5, 11, 14, 23: token travels, no ellipsis.
- Cover: every logo in Explicit, Codex to Implicit to Explicit, Pi, read in ES and EN at 1440 and 390 (typed text keyed by host).
- Screenshots viewed at 1440, 768 and 390 in dark; 1440 and 390 in light; Detail panels for docs 4, 5, 7, 9, 12, 15 at 1440 and 390.
- Repo checks: format:check, lint:check, docs:check pass.

## Untested
Safari and Firefox; real devices; reduced-motion hop sampling beyond the static label check; EN Detail panels were checked by structure (same generator) and not opened one by one visually; the Detail panel at 768 was not screenshotted.
