# notes pr-review-lead
Files changed: `packages/decks/pr-review-lead/how-it-works.{es,en}.html` (rebuilt on the test-automation pilot player; 25 slides, 4 phases, 4 checkpoints, new `report` frame for the findings table and score).
- Cover: Explicit/Implicit toggle, prompts keyed by host (Claude Code `/`, Codex `$`, OpenCode `/`, Pi `/skill:`), implicit sentence names `/test-automation` as verified caller. Implicit stays enabled (no `disable-model-invocation`).
- Coverage: all 14 production slides map to Detail topics (15 topics; "Quién decide / Who decides" is new, from SKILL.md "Who holds the gates"). Detail text was converted by script from the production sections, so wording is copied as is.
- Verification: review.cjs parity true, no errors, 1440 pane area 0.55 / min font 16.7, 768 and 390 min font 12, no hscroll; only the known `clip station` plus a `clip` on the long code line of slide 11 at 390 (it wraps visibly, no content lost). Hops checked with hop.cjs and mid.cjs. Cover prompts checked for all four hosts in both states and languages. No external requests, no page errors.
- Checks: format:check, lint:check, docs:check pass.
- Untested: real devices, browsers other than Chromium, light-theme grids (light theme spot-checked only via the shared pilot CSS).
- Known cosmetic: in reduced motion, the hop path text in the title bar can wrap at 390 (same behavior as the pilots).
