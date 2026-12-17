# regression-testing: toggle update

Files changed: packages/decks/regression-testing/how-it-works.{es,en}.html (cover toggle CSS/HTML/JS, prompts keyed by host, Detail invocation notes in the invocation table, its source note and the closing card).

Coverage: no topic added or removed; slide order, phase IDs, reveal counts and answers are untouched (30 slides, ES/EN parity true).
Explicit: Claude Code and OpenCode `/regression-testing`, Codex `$regression-testing`, Pi `/skill:regression-testing`. Implicit sentence is the same on every host; the via line names /sprint-testing (its Stage 6 routes to regression-testing).
Checks: review.cjs no errors, 0.55 area / 16.7 px at 1440, 12 px at 768 and 390, no hscroll; hop.cjs unchanged; docs:check pass; prettier pass on the two decks.
Untested: eslint (does not start in the container), E2E suites (not allowed), real browsers other than Chromium.
