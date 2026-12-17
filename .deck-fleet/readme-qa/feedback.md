LESSON: docs:check fails on a markdown link to packages/decks/presentation-standard.md while that file exists only on the kit branch. Detect with bun run docs:check; fix by naming the path in code instead of linking, or switch to a link once the kit merges.
DOUBT: after the kit merges, turn the code-formatted standard path in packages/decks/README.md into a real link.
DOUBT: bun run format:check fails on packages/pages-home/test-management.es.html independently of this unit.
