# Feedback: sprint-conductor

LESSON: Reading the production source with `git show HEAD:` after my own rebuild commit returns my output; pin the production commit (`f9819d9`) in the generator from the start (extends lesson 26).
LESSON: A global string replace in the content data overwrote one slide title with a bubble string (title became `/`). After any bulk replace, print every title from the generated JSON.
LESSON: Cargo labels that look short in Spanish still ellipsize on 390 when they contain two words (`Estado inicial`, `worker cerrado`, `listen --since`); one word or about 11 characters is the safe length (extends lesson 1).
LESSON: Two new frames were needed (`orca`, `sboard`); keeping their rows on the existing `.testrow` markup with a padding override is enough, no new engine layout.
LESSON: A 4-row triage frame overflows the caption at 1440x900 unless the row padding is reduced; check the tallest frame of the deck first.
CONFLICT: Production slide text carried old-player hints ("← → navegar · S presentador · O overview", "→ para avanzar, S modo presentador...", and the EN equivalents). The new player has no such shortcuts, so I removed those fragments in the Detail topics; nothing else was changed in the production text.
CONFLICT: The production cover note said the skill is only reached by name; the Detail text now says other skills can trigger it the same way and that `/agentic-qa-onboard` only points to it. Reason: grep of the skills shows no skill calls `/sprint-conductor`, and the skill has no `disable-model-invocation`, so Implicit stays enabled.
STANDARD: The origin slide of a skill with two entry paths (person and sentinel) needs three reveals; the standard could list the `data-step='2'` CSS as part of the origin slide recipe (lesson 28 covers it).
STANDARD: Detail topics converted from old decks use many `ref-*` classes the reader does not style (`ref-row`, `ref-wmap`, `ref-grid`, `ref-small`); lesson 14 could name which ones need a minimal rule. I added `ref-row` and `ref-wmap`; the rest degrade to stacked blocks and read fine.
DOUBT: The brief's "solo pregunta dos cosas" (the conductor only asks two questions) versus compact rule 3 (a gating question can also be deferred to the board): I kept the production wording because both are true for the owner-facing screen; worth a human check against the skill text.
DOUBT: `/agentic-qa-onboard` only points to this skill; I did not label it as a caller. Confirm if the maintainers want it named in the invocation slide.
