# Tester recipe

The one recipe a separate tester session follows at depth `standard` or deeper. The tester is a subagent or another session under a label that differs from the author's `Session:` trailer. The author hands it the change and the contract, nothing else.

## Steps

1. Read the diff of the change (`git diff <base>...HEAD`) and the contract block it falls under.
2. Run `bun run edd plan` and copy each agentic check's command exactly as it prints. Run it unchanged, so the runner writes the report into the check's artifact folder. Done when every required check has a folder with its artifacts.
3. A check that fails on a lone timeout (a 5 s limit under machine load) is rerun once, as the whole check. A second failure is a result: report it.
4. Attest with `bun run edd attest --tester <label> --verdict pass`, where `<label>` is `<author label>/tester`. For a `test-run` check the script writes `verdict.json` from the check's `junit.xml` (zero tests pass only where the check sets `allow_empty`). For a `screenshots` check it writes `verdict.json` with a manifest of the images the tool produced and their hashes. For any other kind (exploratory, api-calls), keep the real artifacts the tool produced, write no `verdict.json`, and report the check to the launcher as one the tool cannot attest yet, which decides. Done when attest creates the evidence commit, or the launcher has the report.
5. Run `bun run edd verify`, then `bun run edd gate`. Done when the gate exits 0.
6. Push or open the PR as `git_strategy.policy` says (`references/flows.md`).
7. On a fresh clone, run `bun run agents:compat` before the push. It creates the `.claude/skills` alias the pre-push hook needs.

## Never

- Never use `git stash`, check out old files, or build an old-code clone or worktree to prove red-before-green.
- Never create a fake CI event file or set `GITHUB_*` variables to imitate CI. `bun run edd verify --ci` runs in CI only.
- Never write `junit.xml`, `verdict.json`, a transcript or any other evidence file by hand. A check that cannot produce its own evidence is reported with the reason, and the delivery waits.
- Never rerun, split or route around a command the harness denies. Stop and report the denial verbatim to whoever launched the session.

## Red before green

Optional. Do it only in a throwaway worktree that needs none of the moves in the Never list, to see a new test fail without the fix. When any command there is denied, or the proof needs one of those moves, skip it and say in the report that it was skipped.
