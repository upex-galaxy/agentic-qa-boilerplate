# Brief: edd

- Repository: agentic-qa-boilerplate. Branch: `docs/deck-edd`.
- Skill source: `.agents/skills/edd/` (SKILL.md has 81 lines).
- Deck files: `packages/decks/edd/how-it-works.{es,en}.html`.
- **Kind: new deck (second wave).** This skill has no deck yet: build the reference from the skill sources (SKILL.md, references, scripts, evals) and put the reference depth in Detalle/Details topics written from those sources. LESSONS.md holds everything the first wave learned: read all of it before you start.
- Add the deck's card to the catalog `packages/pages-home/index.html` the way its neighbors are listed (ES and EN if the catalog has both).
- Checks to run (step 7): `bun run format:check`, `bun run lint:check`, `bun run docs:check` (if bun fails behind the proxy, `npx prettier --check` on your changed files). Never an E2E suite.
- Evidence and feedback go to `.deck-fleet/edd/` on this branch (the conductor removes the folder before merge).
