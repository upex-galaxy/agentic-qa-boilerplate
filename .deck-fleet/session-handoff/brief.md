# Brief: session-handoff

- Repository: agentic-qa-boilerplate. Branch: `docs/deck-session-handoff`.
- Skill source: `.agents/skills/session-handoff/` (SKILL.md has 95 lines).
- Deck files: `packages/decks/session-handoff/how-it-works.{es,en}.html`.
- **Kind: rebuild.** The current deck is the production reference: its text goes into Detalle/Details topics as is (runbook, What you produce). Build the narrative on the pilot player per the standard.
- A sibling worker rebuilds the `session-handoff` deck of agentic-dev-boilerplate at the same time. The two skills differ; build yours from your repo's sources.
- Checks to run (step 7): `bun run format:check`, `bun run lint:check`, `bun run docs:check` (if bun fails behind the proxy, `npx prettier --check` on your changed files). Never an E2E suite.
- Evidence and feedback go to `.deck-fleet/session-handoff/` on this branch (the conductor removes the folder before merge).
