# Feedback for the conductor

## LESSON
- LESSON: Reader dialog wider than the phone. At 390 the Detail panel overflowed to about 424 px (header "Cerrar" cut off) whenever a topic held a wide table or `pre`, because `#reader[open]` is a grid with one auto column and the content sets its min-content. Detect: open topics with tables and measure `#reading.scrollWidth` against `innerWidth` at 390. Fix: add `#reader[open] { grid-template-columns: minmax(0, 1fr) }`.
- LESSON: Self-closing SVG children must keep their slash when converting production pages. A converter that drops attributes and re-emits `<path ...>` without `/>` leaves the path open in foreign content and the arrows and following shapes disappear. Detect: a diagram with missing arrows. Fix: re-emit `/>` when the source tag ended with `/`.
- LESSON: Run the CONFLICT string replacements on the raw production HTML, before the class conversion, or the patterns containing `class="..."` never match.
- LESSON: Chat meta[1] names the agent in the reply bubble. Using the skill name (`/skill`) for later chat slides reads as if the skill answers; use `Agente` / `Agent` like the pilots' later chat slides.

## CONFLICT
- CONFLICT: Production slide 3 and slide 12 said the migration push waits for "tu OK" / "your OK", and slide 13 said "Sin push solo". The current SKILL.md and instance-migration.md say the push follows Critical Rule 5 and `git_strategy.policy.direct_push_to_protected`. Changed the Detail text to "push según la política de git" / "push per the git policy" (three places per language).
- CONFLICT: Production slide 15 said OpenCode and Codex "load the skill" in prose. Replaced with the section 2.1 forms: Claude Code and OpenCode `/jira-administration <mode>`, Codex `$jira-administration <mode>`, Pi `/skill:jira-administration <mode>`, plus an Implicit line.
- CONFLICT: Production slide 10 named a path on the machine (`~/.config/acli`). Replaced with a description ("la configuración global de acli de la máquina").
- CONFLICT: The production cover notes explained the old player shortcuts (S, O, F). Removed that sentence since the new player has other controls.

## STANDARD
- STANDARD: A skill with two alternative modes does not fit a single linear route. Solved with one shared phase (01 Elegir), one phase per mode that diverges (02 Components, 03 Migración) and a final phase that only the migration uses (04 Catálogos). The map overview says one run follows phase 02 or phases 03 and 04, and the last slide of phase 02 says the components mode ends there.
- STANDARD: Production Detail diagrams use SVG classes (`bx`, `t-s`, `ln`...). Scoped equivalents under `#reading .ref-dg` were added, each diagram wrapped in a scrollable `.ref-figure` with a 34rem minimum so text stays readable on phones.

## DOUBT
- DOUBT: Production Detail text is in voseo (cargá, podés, pulsá). Kept as is per lesson 5; the narrative uses tuteo.
- DOUBT: `/agentic-qa-onboard` lists the mode in its adoption order but does not call it. The deck says it "ubica" the mode after the catalogs and does not present it as a caller.
- DOUBT: Terminal outputs (field counts, `varlock load --agent` failure line, HTTP lines) are illustrative and labelled "Ejemplo" in the title bar; the commands are the ones the references use. `GET https://<host>/rest/api/3/myself` stands for the `/acli` authenticated GET and is shown as an operation, not a shell command.
