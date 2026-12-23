# Gotchas

| # | Gotcha | Symptom | Fix | Measured | Verified against |
|---|---|---|---|---|---|
| 1 | Evidence is regex over lines, so a reworded comment drops its arrow | a node or arrow vanishes and a `pattern-not-found` gap appears | update the pattern in `scripts/extract.ts`, keep the gap visible until then | 2026-12-22 | `agentic-qa-boilerplate` at `5b33acaf` |
| 5 | Hook and script paths in a command are found by file extension and checked against the tree | a hook that calls a binary or an untracked path has no `invokes` arrow | add the tracked script, or accept the missing arrow | 2026-12-23 | `.claude/settings.json` in both boilerplates |
| 6 | A snippet shows the lines around the evidence, with token-shaped values redacted | a value that does not look like a secret still shows | keep secrets out of tracked manifests; the scan never reads `.env*` | 2026-12-23 | `scripts/source.ts` |
| 2 | A linked worktree has a random directory name | output folder named after the worktree | the CLI names the repo from the git common dir, so the folder stays stable | 2026-12-22 | `scripts/source.ts` |
| 7 | A repo may keep the same skill in one folder per harness | the skill count looks lower than the number of `SKILL.md` files | mirrors with one name become one card, and its note names the other folders | 2026-12-23 | `scripts/extract.ts` |
| 8 | Folders such as `fixtures`, `examples`, `templates` and `tests` are skipped | a sample skill or `AGENTS.md` inside them is missing | that is on purpose: they are not part of the working harness | 2026-12-23 | `scripts/extract.ts` |
| 3 | `settings.json` permission entries such as `mcp__dbhub__*` are not calls | a server looks connected | only a skill or agent tool list counts as a call | 2026-12-22 | `.claude/settings.json` |
| 4 | Whether `edd/evidence` is a required check is a host setting | the merge gate looks certain | the arrow is `documented` and the gap `not-inspected:host-ruleset` stays in the report | 2026-12-22 | `scripts/git-policy.ts` |

## No longer true

Nothing yet.
