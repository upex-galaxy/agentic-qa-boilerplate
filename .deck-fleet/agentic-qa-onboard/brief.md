# Brief: agentic-qa-onboard

- Repository: agentic-qa-boilerplate. Branch: `docs/deck-agentic-qa-onboard`.
- Skill source: `.agents/skills/agentic-qa-onboard/` (SKILL.md has 443 lines).
- Deck files: `packages/decks/agentic-qa-onboard/how-it-works.{es,en}.html`.
- **Kind: rebuild.** The current deck is the production reference: its text goes into Detalle/Details topics as is (runbook, What you produce). Build the narrative on the pilot player per the standard.
- Checks to run (step 7): `bun run format:check`, `bun run lint:check`, `bun run docs:check` (if bun fails behind the proxy, `npx prettier --check` on your changed files). Never an E2E suite.
- Evidence and feedback go to `.deck-fleet/agentic-qa-onboard/` on this branch (the conductor removes the folder before merge).
