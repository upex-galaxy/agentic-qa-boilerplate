# Notes: edd

Files changed: `packages/decks/edd/how-it-works.{es,en}.html` (new), `packages/pages-home/index.html` (one card, ES with an EN link), `.deck-fleet/edd/*`.

Build: both files are generated from one ES/EN data set on top of the kit's `test-automation` pilot (current CSS), with every substitution asserted. 26 slides, 4 phases (Planear/Plan, Probar/Prove, Entregar/Deliver, Cerrar/Close), 15 tool slides (chat, VS Code, Terminal, GitHub), 4 checkpoints of 3 questions.

Coverage: every source reference (SKILL.md, contract, review-recipe, record-and-signature, flows, waiting, human-gates, gotchas, evals) maps to one of 18 Detalle/Details topics (see plan.md). Long reference tables are condensed but keep identifiers, thresholds and rules; contract.md's per-key prose for `evidence.agentic` and `evidence.promote` is summarised, not copied verbatim.

Verified: ES/EN parity, no page errors, pane area 0.55 at 1440, min font 16.7 px at 1440 and 12 px at 768/390, no hscroll, cover prompts per host (Codex `$`, Pi `/skill:`), every phone hop (token `PR #210`, `attest`, `9f3c2a1`, `Gate 1`, `5d1e9aa` fit), Detail panel at 390.

Untested: real devices, Safari/Firefox, a screen reader, the pre-push hook of a non-cloud machine.
