# Brief: kit-pilots (pilot unit of the fleet)

- Repository: agentic-qa-boilerplate. Branch: `skill-presentation-lead` (this is the kit branch itself; push here, it is the exception to the `docs/deck-<skill>` rule).
- Skills: `sprint-testing` and `test-automation`. Decks: `packages/decks/sprint-testing/how-it-works.{es,en}.html` and `packages/decks/test-automation/how-it-works.{es,en}.html`. Sources: `.agents/skills/sprint-testing/`, `.agents/skills/test-automation/`.
- Task: these are the approved pilots. Change ONLY the cover: add the Explicit / Implicit toggle of standard §2.1, and fix the explicit prompts so every host uses `/skill-name` except Codex (`$skill-name`) and Pi (`/skill:skill-name`). Then correct the Detail invocation note ("Cómo lo invocas · cada host" / its EN counterpart) that says OpenCode and Codex name the skill in prose, so it agrees with §2.1. Everything else stays byte for byte.
- Implicit examples (fictional, matching each description): sprint-testing "Necesito probar la historia DEMO-42 de este sprint antes de que pase a release" / "I need to test story DEMO-42 from this sprint before it moves to release"; test-automation "Automatizá con Playwright el flujo de login que ya probamos en DEMO-42" / "Automate the login flow we already tested in DEMO-42 with Playwright". Callers to name: sprint-testing is called by sprint-conductor; test-automation receives work after test-documentation.
- Build this toggle cleanly: every other worker in the fleet will copy it from these two files.
- Checks: `bun run format:check` and `bun run lint:check` only if bun works; otherwise `npx prettier --check` on the changed files.
- Do not touch `.deck-fleet/` except your own `kit-pilots/` folder. Skip step 8's grids for widths you could not render; say so.
