# Brief: bug-screenshot-annotation

- Repository: agentic-qa-boilerplate. Branch: `docs/deck-bug-screenshot-annotation`.
- Skill source: `.agents/skills/bug-screenshot-annotation/` (SKILL.md has 108 lines).
- Deck files: `packages/decks/bug-screenshot-annotation/how-it-works.{es,en}.html`.
- **Kind: toggle update.** This deck was already rebuilt and approved in the first batch (see the earlier commits on this branch). Change only what is needed: the cover gets the Explicit / Implicit toggle of standard §2.1, copied from the pilots in /tmp/kit; the explicit prompts follow §2.1 (Codex `$`, Pi `/skill:`, every other host `/`); any Detail invocation note agrees with §2.1; and every lesson in LESSONS.md that applies. Keep everything else as it is. Skip steps 1-2 except reading the cover and the SKILL.md frontmatter.
- Checks to run (step 7): `bun run format:check`, `bun run lint:check`, `bun run docs:check` (if bun fails behind the proxy, `npx prettier --check` on your changed files). Never an E2E suite.
- Evidence and feedback go to `.deck-fleet/bug-screenshot-annotation/` on this branch (the conductor removes the folder before merge).
