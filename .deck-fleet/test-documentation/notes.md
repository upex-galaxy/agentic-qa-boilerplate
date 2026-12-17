# test-documentation deck: notes

## Files changed
- packages/decks/test-documentation/how-it-works.es.html
- packages/decks/test-documentation/how-it-works.en.html
- .deck-fleet/test-documentation/ (plan, cloud-log, notes, feedback, delivery.json, grids)

## What was built
Both decks rebuilt on the presentation standard from the sprint-testing pilot player: 36 slides, 4 phases (Prepare, Analyze, Prioritize, Document), 4 checkpoints (3 questions each), 17 handoff hops with a token, workflow map per phase, cover with Explicit/Implicit toggle and per-host prompts.

## Coverage
The 24 production sections are copied into 24 Detalle/Details topics, mapped to phases as: Prepare 1-7, Analyze 9-11, Prioritize 8, 12, 13, Document 14-24. The kit coverage tool reports 24/24 sections and 24/24 topics; the only differences are the invocation notes corrected on purpose (see feedback.md CONFLICT).

## Checks
- review.cjs: ES/EN parity true (36/36, kinds, phases), no errors. 1440 area 0.55, min font 16.7 px; 768 area 0.36, 390 area 0.40, min font 12 px. No hscroll. Only the known `clip station` false positive.
- hop/token: ES at 390, 768, 1440 and EN at 390: 17 hops each, no ellipsis, token moves at least 40 px.
- cover: all four hosts, Explicit and Implicit, ES and EN, typed text read each time.
- repo: docs:check pass, lint:check pass, format:check fails on one file this unit did not touch (packages/pages-home/test-management.es.html); packages/decks is in .prettierignore.

## Not tested
- EN hop/token run at 768 and 1440 (timed out, same code path as ES).
- Real phones and Safari; only Chromium emulation.
- Light theme was checked on phone and cover only; dark at all widths.
