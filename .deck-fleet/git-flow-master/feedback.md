# Feedback: git-flow-master

## LESSON
- LESSON: the production decks use a different design system (kicker, h2, card, tt, wf-node, SVG classes dg/bx/ln). To move them into Detalle, prefix every class with `ref-`, drop `data-anim` and inline `style`, turn the first `<tr>` with `<th>` into `<thead>` (so the pilot reader labels stacked cells on phones), and add scoped `#reading .ref-*` rules for what the pilot reader lacks (grid, tt, wf-row, `.ref-dg` SVG classes). Detect: after conversion, list `ref-*` classes used in templates and not defined in the stylesheet. Fix: add rules mapped to the pilot variables (`--ink`, `--tint`, `--edge`). Also close the converted `h1` (rename the closing tag, not only the opening one).
- LESSON: do not add the pre-converted heading class and then prefix again (`ref-ref-h2`). Convert headings first to the source class name, then prefix once.
- LESSON: a diagram inside a two-column `ref-g2` renders at about 7 px in the 51 rem reader. Force a single column when the grid holds an SVG (`.ref-grid:has(> svg.ref-dg)`).
- LESSON: the Spanish narrative must not carry the opening `¿` (pilot register). Strip `¿` and `¡` from the generated ES strings, never from copied production text.
- LESSON: in a fresh cloud checkout the pre-push hook fails with `Claude skills alias missing: .claude/skills` (script agents:compat:check). Detect it in the push output; fix with `bun run agents:compat` (creates the gitignored symlink), then push again. Never `--no-verify`. Run it after `bun install` and before the first push.

## CONFLICT
- CONFLICT: production "Cierre" topic said "OpenCode y Codex: cargá la skill git-flow-master" (EN: "OpenCode and Codex: load the git-flow-master skill"). Standard 2.1 and the cover say OpenCode uses `/git-flow-master` and Codex uses `$git-flow-master`. Replaced that sentence in both languages with two lines, one per host. The rest of the topic is untouched.

## STANDARD
- STANDARD: the skill has no modes and no sub-skills of its own, so the four phases follow the skill's own flow (read state and strategy, branch and commit, push and PR, watch and recover) instead of its six operations. Side routes (Strategy Setup, chained PRs, worktrees, conflicts) are shown as scenes inside the phase where they diverge, and the long-form rules stay in Detalle.
- STANDARD: no existing frame covers a commit message, so the commit-message and PR-body scenes reuse the `edit` frame with a file name and a highlighted line.

## DOUBT
- DOUBT: the production Detalle topics keep voseo (`por vos`, `abrí`, `cargá`) and the page counter "3 de 19" in the kicker. LESSON 9 says copied text keeps its wording, so both stay; Ely may want a later pass to move them to tuteo and drop the counter.
- DOUBT: the Closing topic says `/agent-orchestration` cites this skill for the trailers; I could not verify that caller in the repo (the verified callers are /test-automation, /framework-development, /agentic-qa-onboard and /pr-review-lead routing). Left as is.
