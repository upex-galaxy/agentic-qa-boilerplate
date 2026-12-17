# Notes
Files changed: packages/decks/bug-screenshot-annotation/how-it-works.{es,en}.html
- Cover: Explicit / Implicit toggle (CSS, markup, JS) copied from the sprint-testing pilot. Prompts keyed by host (Codex `$`, Pi `/skill:`, others `/`). Implicit sentence plus the one-line note naming /sprint-testing as verified caller (Stage 2).
- Detail "Cómo se invoca / How to invoke it": rewritten to agree with §2.1 (old text said OpenCode and Codex "load the skill").
Skill has no `disable-model-invocation`, so Implicit is enabled.
Evidence: grid-{es,en}-{1440,768,390}.jpg show the cover (dark/light x Explicit/Implicit). Slides other than the cover were not touched; review.cjs/hop.cjs pass as before.
Untested: real devices; `bun run lint:check` (no node_modules).
