# Feedback

## LESSON
- LESSON: `build` scripts that read the production deck as source must not write to the same path; the second run read the already rebuilt file and crashed on a section index. Save the production decks outside the repo first (`git show HEAD:<path>`).
- LESSON: a cargo label like `terminal handle` (15 chars) gets an ellipsis at 390 with the 64% guard. Carry the real id (`term_b71c`) or a shorter label. Detect with mid.cjs at 390.
- LESSON: `git` commands in `term` frames only get the prompt arrow after the regex update; check each command prints `❯`, not `•`.

## CONFLICT
- CONFLICT: production cover note said "Pulsá → para avanzar, S para modo presentador, O..." (keys of the old player); removed in ES and EN.
- CONFLICT: production map and safeguards said closing the predecessor terminal is the owner's decision. The skill (successor-launch.md) says the predecessor stops without closing its own terminal and the successor closes it. Changed the map node and the safeguards row accordingly.
- CONFLICT: production "first prompt" was a shortened sentence; replaced with the full one from successor-launch.md and added an "after the successor is up" card in the Launch topic.
- CONFLICT: production invocation card said OpenCode and Codex "cargá/load the skill"; replaced with /session-handoff (OpenCode), $session-handoff (Codex), per section 2.1.
- CONFLICT: removed the "N de 13" counters from kickers and "slide 3" references.

## STANDARD
- STANDARD: the skill has no arguments, so the explicit prompt is the bare name and the highlighted token is `session-handoff`; the implicit prompt highlights `500k tokens`.
- STANDARD: the origin slide has no verified implicit caller; the second source is a conductor brief (an entry route, not a caller) and the third reveal needed `[data-step='2']` CSS.

## DOUBT
- DOUBT: the example `claude -n <name> "<prompt>"` launch line and the `orca terminal close` output `{ "ok": true }` are illustrative; the skill gives no exact launch syntax for Claude Code.
