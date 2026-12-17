LESSON: In the pilot, `<` or `>` inside `words` strings (e.g. `gh pr view <N>`) is injected with innerHTML and silently disappears. Detect: grep words for `<`. Fix: escape to `&lt;`/`&gt;` in words only (frames of term/edit/diff are escaped by the player).
LESSON: A converter script from production sections to reader markup (div.card to ref-card, th row to thead, svg replaced by a table, bare chip spans to a list) keeps the copied text identical in ES and EN and avoids hand copying.
CONFLICT: Production slide 14 said OpenCode and Codex "load the skill and name the PR"; replaced with `/pr-review-lead` (OpenCode), `$pr-review-lead` (Codex), `/skill:pr-review-lead` (Pi) per §2.1.
CONFLICT: Production cover note said "press → to advance, S presenter, O overview, F fullscreen" (old player keys); removed, the new player has other shortcuts.
CONFLICT: Production map note said "the yellow boxes are where you decide" (old visual) and slide 14 note said "the map on slide 4"; both sentences removed or reworded.
STANDARD: The findings table and score had no frame; added a `report` kind rendered in the chat window (rows as `.entry`, chip for bucket), no new CSS.
STANDARD: The decision-tree SVG of production slide 6 became a two-row table in the Detail topic.
DOUBT: New Detail topic "Quién decide / Who decides" (gates by person, worker, routine) was added from SKILL.md because production lacked it; remove if not wanted.
