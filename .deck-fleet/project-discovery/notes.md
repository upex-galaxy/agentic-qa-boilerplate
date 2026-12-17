# Notes: project-discovery deck

## Files changed

- `packages/decks/project-discovery/how-it-works.es.html`
- `packages/decks/project-discovery/how-it-works.en.html`
- `.deck-fleet/project-discovery/` (plan, log, grids, feedback, notes, delivery)

## Shape

- 36 slides: cover, invocation, folder tree, 4 map slides, 25 drill-downs in 4 phases, 4 checkpoints of 3 questions.
- Tools shown: Terminal, QA · Chat, VS Code, Browser, Jira. 10 tool-change hops, each with a one-line token of 13 characters or fewer.
- Cover: Explicit / Implicit toggle, four logos keyed by host name. Verified in ES and EN: Claude Code `/project-discovery ../shop`, Codex `$project-discovery ../shop`, OpenCode `/project-discovery ../shop`, Pi `/skill:project-discovery ../shop`; Codex then Implicit then Explicit returns `$project-discovery ../shop`.
- Detail: 16 topics (15 production topics, converted by script from the production DOM, plus one from SKILL.md), grouped by phase.
- Built from the test-automation pilot with a generator that swaps only the data (slides, phases, prompts, tree, file list, topics, icons) and adds a small CSS block (opening title clamp, token guard, select width, reader tweaks).

## Coverage summary

All 15 production slides map to a Detail topic (see plan.md). Production prose is unchanged except the CONFLICT items in feedback.md. The narrative covers: when to use it (cover, invocation), the map (map slides), before starting (session resume, target repo, scope), Phase 1 (connection, assessment, business model, glossary, gate), Phase 2 (code reading, infra map, external services, NFR, ADR, gate), Phase 3 (/qa page, topology, backend, frontend, environments and CI/CD, gate), Phase 4 (tracker, jira:check, pre-adaptation checklist, handoff), safeguards and read/write boundaries (Detail topics).

## Verification

- `review.cjs`: ES/EN parity true (36 slides, same kinds and phases), no page errors, no external requests, no `hscroll`, no `clip` except the known `clip station`. At 1440 pane area 0.55 and minimum font 16.7 px; at 768 and 390 minimum font 12.04 px.
- `hop.cjs`: every app change prints "From cargo To"; `same` only for same-app steps.
- Token check (own script): at 1440, 768 and 390, ES and EN, no hop shows an ellipsis and the token moves more than 40 px between 0.9 s and 2.0 s.
- Looked at with the Read tool: cover (dark and light), every slide at the last step in both languages at the three widths (contact sheets), phone hops (4 captures), Detail panel on desktop and phone, checkpoint questions and score (functional run: 3/3, retry resets to question 1).
- Checks: `bun run format:check`, `bun run lint:check`, `bun run docs:check` all pass.

## Untested

- Real Safari and Firefox (Chromium only). Printing. Screen readers (only `aria-*` attributes and live-region text were read, not announced).
- The ES deck was not run past a native keyboard-only pass beyond ArrowRight/Left (Home, End and `t` unchanged from the pilot).
- Phone hover states.
