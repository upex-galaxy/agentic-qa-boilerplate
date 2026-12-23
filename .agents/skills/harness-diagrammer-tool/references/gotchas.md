# Gotchas

| # | Gotcha | Symptom | Fix | Measured | Verified against |
|---|---|---|---|---|---|
| 1 | Evidence is regex over lines, so a reworded comment drops its arrow | a node or arrow vanishes and a `pattern-not-found` gap appears | update the pattern in `scripts/extract.ts`, keep the gap visible until then | 2026-12-22 | `agentic-qa-boilerplate` at `5b33acaf` |
| 2 | A linked worktree has a random directory name | output folder named after the worktree | the CLI names the repo from the git common dir, so the folder stays stable | 2026-12-22 | `scripts/source.ts` |
| 3 | `settings.json` permission entries such as `mcp__dbhub__*` are not calls | a server looks connected | only a skill or agent tool list counts as a call | 2026-12-22 | `.claude/settings.json` |
| 4 | Whether `edd/evidence` is a required check is a host setting | the merge gate looks certain | the arrow is `documented` and the gap `not-inspected:host-ruleset` stays in the report | 2026-12-22 | `scripts/git-policy.ts` |

## No longer true

Nothing yet.
