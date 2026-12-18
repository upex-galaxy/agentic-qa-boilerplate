LESSON: Generating both decks from the pilot with one script (regions replaced by marker, per-language content dict, production text converted by an HTML parser) gave ES/EN parity and zero review errors on the first run. Detect: review.cjs parity line. Keep the production HTML outside the output path or the script overwrites its own source.
LESSON: A cover title longer than the pilot's (`/agentic-qa-onboard`) overflows at 768 with the pilot's `min(6.4rem, 12vw)`. Fix: `.opening h1 { font-size: min(6.4rem, 9vw) }`. Detect: screenshot at 768 and 390.
LESSON: The invocation slide's fork CSS only knows `data-step` 0 and 1. With a third reveal add `[data-step='2']` rules or the fork draws nothing. Detect: step through every reveal.
LESSON: `#sample` in the header needs `min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap` for long skill names on phones.
CONFLICT: Production "Cierre" said OpenCode and Codex "cargá la skill"; changed to Claude Code and OpenCode `/agentic-qa-onboard`, Codex `$agentic-qa-onboard`, Pi `/skill:agentic-qa-onboard` (standard §2.1).
CONFLICT: Removed the "N de 14 / N of 14" counters from the topic kickers (old player pagination, no longer true).
CONFLICT: Production slide 3 (map) was an SVG diagram; its text is now cards in the Mapa topic, joined with " · ".
DOUBT: Production pipeline and "Cuándo usarla" tables omit `/sprint-conductor` and `/exploratory-testing` (the current SKILL.md lists them). Left unchanged since this is an omission, not a contradiction; the narrative mentions both. Decide whether to add rows.
DOUBT: Production omits the current SKILL.md sections on Engram memory, RTK token savings and the community user-level skills table. Not added to Detalle.
DOUBT: The cover keyboard note in the Cover topic ("S presentador, O overview, F pantalla completa") describes the old player; the pilots keep the same sentence, so it was left as is.
DOUBT: Production Detalle text is in voseo (sabés, decís); narrative text is tuteo. Left per LESSONS 5 and 9.
STANDARD: Skill has no `references/` folder, so the folder slide has four nodes and no file-list dialog (the dialog and its button were removed).
STANDARD: The invocation slide shows three reveals: direct, implicit via the repo router, and the installer's next-step notice as an upstream artifact (not a caller). No skill calls this one as a sub-step.
LESSON: Rebuilding from the refreshed pilot picked up the header-gap fix (separate .nm/.ct spans, margin-right .9rem) and the --len cover title with no own CSS; assert each substitution matched when regenerating.
