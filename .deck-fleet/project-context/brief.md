# Brief: project-context

- Repository: agentic-qa-boilerplate. Branch: `docs/deck-project-context`.
- Skill source: `.agents/skills/project-context/` (SKILL.md has 73 lines).
- Deck files: `packages/decks/project-context/how-it-works.{es,en}.html`.
- **Kind: toggle update.** This deck was already rebuilt and approved in the first batch (see the earlier commits on this branch). Change only what is needed: the cover gets the Explicit / Implicit toggle of standard §2.1, copied from the pilots in /tmp/kit; the explicit prompts follow §2.1 (Codex `$`, Pi `/skill:`, every other host `/`); any Detail invocation note agrees with §2.1; and every lesson in LESSONS.md that applies. Keep everything else as it is. Skip steps 1-2 except reading the cover and the SKILL.md frontmatter.
- A sibling worker rebuilds the `project-context` deck of agentic-dev-boilerplate at the same time. The two skills differ; build yours from your repo's sources.
- Checks to run (step 7): `bun run format:check`, `bun run lint:check`, `bun run docs:check` (if bun fails behind the proxy, `npx prettier --check` on your changed files). Never an E2E suite.
- Evidence and feedback go to `.deck-fleet/project-context/` on this branch (the conductor removes the folder before merge).
