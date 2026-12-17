# Notes: git-flow-master deck

## Files changed
- packages/decks/git-flow-master/how-it-works.es.html
- packages/decks/git-flow-master/how-it-works.en.html
- .deck-fleet/git-flow-master/ (evidence, removed by the conductor before merge)

## Structure
28 slides, 4 phases (Leer / Read, Ramificar / Branch, Publicar / Publish, Cerrar / Close), three questions per checkpoint, built on the test-automation pilot player. Tools shown: Terminal, VS Code (project.yaml, COMMIT_EDITMSG, PR body), GitHub (PR), chat. Carried objects: Estado repo, Política, git_strategy, Strategy Setup, DEMO-42, 2 archivos, Worktree:, commit nuevo, direct_push, PR #205, Evidence, gh pr merge, ProfilePage.ts, Chain strategy, worktree, post-promotion. Every example is fictional (DEMO-42, demo / product) and labelled Ejemplo / Example.

## Coverage
All 19 production slides are Detalle/Details topics (7 in phase 1, 5 in phase 2, 4 in phase 3, 3 in phase 4), same text, with production classes remapped to the pilot reader styles (cards, tables, flow nodes and SVG diagrams kept). cover.cjs reports 19/19 templates and a single uncovered production sentence per language: the invocation note on the Closing topic, corrected on purpose (see feedback.md).

## Verification
review.cjs: parity true (28/28), no errors, area 0.55 at 1440, 0.36 at 768, 0.40 at 390; minimum font 16.7 px at 1440 and 12 px at 768 and 390; no hscroll; only the known `clip station` finding. hop.cjs: every tool change prints "From cargo To" (Terminal, VS Code, GitHub, chat). All four cover logos, Explicit, Implicit and Codex round trips checked in ES and EN. Detalle checked at 1440 and 390 dark, 768 light. Repo checks: format:check, lint:check, docs:check pass.

## Untested
Real mobile devices, Safari and Firefox (Chromium only). Printed output. A screen reader pass.
