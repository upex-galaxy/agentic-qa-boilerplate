# Notes: agentic-qa-onboard deck

## Files changed
- `packages/decks/agentic-qa-onboard/how-it-works.es.html`
- `packages/decks/agentic-qa-onboard/how-it-works.en.html`
- `.deck-fleet/agentic-qa-onboard/*` (log, plan, notes, feedback, grids, delivery)

## Result
29 slides (cover, invocation, folder, 4 phases each with map + tool scenes + 3-question checkpoint), 14 Detalle/Details topics. Built from the pilot player; tools used: Chat, VS Code, Jira, Terminal.

## Coverage
All 14 production slides map to the 14 topics (see plan.md). Text was converted programmatically (tags only). `cover.cjs` against the old decks reports only the removed "N de 14 / N of 14" page counters and the corrected invocation note as missing. The map slide's SVG diagram became cards in the Mapa topic.

## Verification
review.cjs: ES/EN parity, no errors or external requests, pane 0.55 at 1440 (min font 16.7), at 768/390 min font 12, no hscroll. hop.cjs: every tool change prints From cargo To. Cover prompts checked per host in ES and EN (Explicit, Codex -> Implicit -> Explicit). Looked at cover (both states, dark/light, 1440/768/390), invocation, folder, map, chat, edit, jira, terminal, phone hops, checkpoint, Detalle panel. Checks: `bun run lint:check` passes, `bun run docs:check` passes, prettier on the two decks passes. `bun run format:check` fails only on `packages/pages-home/test-management.es.html` (not touched by this unit).

## Untested
Real browsers other than Chromium; reduced-motion off was exercised only through hop/mid captures; no screen reader.
