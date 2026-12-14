# Review recipe

CI evidence posted by `edd-judge.yml` using standard GitHub Actions (`GITHUB_TOKEN`, or the opt-in GitHub App if hardened; `docs/workflows/edd-github-app-hardening.md`) is the default. On every pull request and push, EDD Run executes on the head the agentic checks the base contract requires (`bun run edd plan` lists them), and the judge, running the default branch's code, posts `edd/evidence` from that run. A delivery needs no local tester run and no signed commit, and no heavy check runs on a person's machine: the pre-push gate runs only the static checks the contract marks `pre-push`. Contract and gate changes take the same path. Two jobs are left for a session other than the author: the review, which the delivery skill requires, and, rarely, the signed evidence commit for the required checks CI cannot run yet. Delivery presets place the human (`continuous`: evidence only, agent merges; `semi-continuous`: stop before production for the owner's OK, then the agent merges; `team-review`: other humans approve each pull request on GitHub).

## Wait for `edd/evidence`

The author pushes the branch and opens the PR; that is the whole agentic run on its side. Then it waits for `edd/evidence` on the PR head through the watcher (`waiting.md`): in progress while EDD Run runs, then the judge's verdict. A failure lists its problems in the check output: fix forward and push, and the next run is judged. A run that ends without a verdict (cancelled, timed out) leaves a failure too: re-run EDD Run. Under `direct_push_to_protected: evidence` a direct push goes through only when the base contract requires no agentic check for the range (`flows.md`, Flow 1); anything else takes this PR route and merges on green.

## Review (required by the skill, not by a status)

At depth `standard` or deeper, and whenever the change edits the CI runner's files, the judge's `edd/evidence` output says `review: required`. A reviewer session, a subagent or another session under a label that differs from the author's `Session:` trailer, then:

1. Reads the diff of the change (`git diff <base>...HEAD`) and the contract block it falls under. The author hands it the change and the contract, nothing else.
2. Reads the judge's `edd/evidence` output on the head: the depth, the required and skipped checks, the runner files changed.
3. Reports each finding with a pass or fail verdict to the author, who fixes or refutes it before the merge. Done when the verdict is pass. No commit status records it, and none gates the merge.

## A signed evidence commit for the checks CI cannot run

Only when the judge's output lists required checks under `from the signed evidence commit` (no `cmd`, a deployed environment, a kind no tool attests) and the launcher asks for it. Those checks need it until they get a CI runner (phase 2 of the CI evidence plan). The commit covers exactly those checks: whatever else it attests is ignored, and it never stands in for a check CI can run.

1. Run `bun run edd plan` and copy the command of each check CI cannot run exactly as it prints. Run it unchanged, so the runner writes the report into the check's artifact folder. Done when every required check has a folder with its artifacts.
2. A check that fails on a lone timeout (a 5 s limit under machine load) is rerun once, as the whole check. A second failure is a result: report it.
3. Attest with `bun run edd attest --tester <label> --verdict pass`, where `<label>` is `<author label>/tester`. For a `test-run` check the script writes `verdict.json` from the check's `junit.xml` (zero tests pass only where the check sets `allow_empty`). For a `screenshots` check it writes `verdict.json` with a manifest of the images the tool produced and their hashes. For any other kind (exploratory, api-calls), keep the real artifacts the tool produced, write no `verdict.json`, and report the check to the launcher as one the tool cannot attest yet, which decides. Done when attest creates the evidence commit, or the launcher has the report.
4. Run `bun run edd verify`. Done when it names only the checks CI cannot run as covered.
5. Push the branch and open the PR (`flows.md`, Flow 2): the judge reads the signed commit for those checks and CI for the rest.
6. On a fresh clone, run `bun run edd doctor --fix` before the push. It checks EDD readiness and creates the `.claude/skills` alias and `.session/evidence/artifacts/` folder.

## Never

- Never use `git stash`, check out old files, or build an old-code clone or worktree to prove red-before-green.
- Never create a fake CI event file or set `GITHUB_*` variables to imitate CI. `bun run edd verify --ci` runs in CI only.
- Never write `junit.xml`, `verdict.json`, a transcript or any other evidence file by hand. A check that cannot produce its own evidence is reported with the reason, and the delivery waits.
- Never rerun, split or route around a command the harness denies. Stop and report the denial verbatim to whoever launched the session.

## Red before green

Optional. Do it only in a throwaway worktree that needs none of the moves in the Never list, to see a new test fail without the fix. When any command there is denied, or the proof needs one of those moves, skip it and say in the report that it was skipped.
