# Brief: test-framework-adaptation

- Repository: agentic-qa-boilerplate. Branch: `docs/deck-test-framework-adaptation`.
- Skill source: `.agents/skills/test-framework-adaptation/` (SKILL.md has 20 lines).
- Deck files: `packages/decks/test-framework-adaptation/how-it-works.{es,en}.html`.
- **Kind: rebuild.** The current deck is the production reference: its text goes into Detalle/Details topics as is (runbook, What you produce). Build the narrative on the pilot player per the standard.
- Checks to run (step 7): `bun run format:check`, `bun run lint:check`, `bun run docs:check` (if bun fails behind the proxy, `npx prettier --check` on your changed files). Never an E2E suite.
- Evidence and feedback go to `.deck-fleet/test-framework-adaptation/` on this branch (the conductor removes the folder before merge).
