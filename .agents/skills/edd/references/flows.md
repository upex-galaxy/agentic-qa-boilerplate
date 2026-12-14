# Push and merge flows

Two policy keys decide who lets a change land: `git_strategy.policy.direct_push_to_protected` for a push straight to a protected branch, and `git_strategy.policy.merge_mode` for a PR into one. Both are read from `.agents/project.yaml`. A value the team chose keeps its meaning. When the value or the `git_strategy` block is missing or `null`, a direct push reads as `forbidden` (PR flow; the gate, the hook and `git:policy verify` agree), and `merge_mode` reads as `auto` in `git:policy verify` and as `manual` in `git:policy apply`. `evidence` written explicitly is the declared solo-main exception.

## Policy values

| `direct_push_to_protected` | A direct push to a protected branch |
|---|---|
| `forbidden` | never; the change goes through a PR. The pre-push gate refuses a direct push to an existing protected branch on the remote (it does not apply to the push that creates the branch) |
| `confirm` | ask the user before every push |
| `allowed` | push without asking and without a gate (a standing authorization). After the push the judge posts `edd/evidence (push)` for the pushed range, as under `evidence`: detection only, a red verdict means fix forward |
| `evidence` | declared solo-main exception: push without asking, and only when the pre-push gate passes. The gate passes a direct push only when the base contract requires no agentic check for the pushed range (depth `none`, or a change no agentic check covers, such as docs or skills); otherwise it refuses and the change goes through a PR that auto-merges once `edd/evidence` is green. On fail: no push, no question; fix and retry, or open the PR |

| `merge_mode` | A PR into a protected branch |
|---|---|
| `auto` | the agent runs `bun run git:policy verify --merge <base>` at PR open. Where the host requires the checks (the `forbidden` PR-flow default), it runs `gh pr merge --auto --<method>` and GitHub merges when they pass, `edd/evidence` among them. Where nothing on the host requires a check (the declared `evidence` solo-main exception, a stacked PR, an unprotected trunk) the agent merges the PR itself, with `--match-head-commit` pinned to the head `verify --merge` read, once every contract check is green there; nobody on the host enforces it. No approval required |
| `human-approves` | the same call. Where the host requires the checks and an approval of the last push, GitHub merges after a person approves. Anywhere else `verify --merge` lets the agent merge only after it reads a person's approval of the head commit being merged; an approval of an older commit does not count |
| `manual` | the agent stops after opening the PR and a person merges, whatever the host requires |

`verify --merge` reads the `merge_mode` of `<base>` and the contract from the default branch, where the evidence verifier reads the contract (`origin/HEAD`, else `origin/<production>`, else `origin/<base>`), never from the PR branch, the base's own copy or the working tree, so a change cannot choose its own merge mode. When that ref has no readable `.agents/project.yaml`, it exits 1.

The method is a merge commit unless `git_strategy.decisions.feature_merge` declares another. A squash folds the evidence commit into a message body: the signature and the binding to the diff are lost.

## Flow 1: direct push

For a strategy with one long-lived branch and policy `evidence`.

```
bun run edd plan -> code commits -> does the base contract require an agentic check for the range?
                     | no                                   | yes
                     v                                      v
            git push -> pre-push gate                Flow 2: push a branch, open a PR,
            (statics whose where names pre-push)     EDD Run + judge post edd/evidence, auto-merge on green
                     | fail: push refused, record written, fix forward
                     | pass: record written
                     v
            remote branch updated -> CI on push (statics, EDD Run, judge) --red--> fix-forward commit
```

| Step | Actor | Gate | On failure |
|---|---|---|---|
| plan | author | `bun run edd plan` prints the depth, the contract's shape and the extras it turns on, the checks CI runs with their commands and the next step under the resolved push policy | |
| commit | author | the repo's commit hooks | a new commit after the fix, never an amend |
| push | author | the pre-push gate runs only the static checks whose `where` names `pre-push` (the contract's `evidence.static` decides which), side by side, and computes the depth from the base contract. It runs no agentic check and starts no test run: it refuses the direct push when the base contract requires an agentic check for the range, and prints what CI will run. A hook check with the same command on the same commit does not run a second time | push refused: fix forward, or open the PR (Flow 2) |
| after the push | CI | the `ci` static checks and the push workflows | fix forward; pushed history is never rewritten |

The host must allow the direct push: no PR rule on that branch, or a declared bypass. After the push, EDD Run executes on the pushed head whatever the base contract requires and the judge posts `edd/evidence (push)` for the whole pushed range using standard GitHub Actions (`GITHUB_TOKEN`; or the opt-in GitHub App if hardened, `docs/workflows/edd-github-app-hardening.md`); it detects after the fact and never gates. A signed evidence commit in the range no longer opens a direct push that needs an agentic check: it is judged only for the checks CI cannot run, through the PR.

## Flow 2: feature branch and PR

The required `edd/evidence` comes from the judge (`edd-judge.yml`, woken by `workflow_run` of EDD Run), which judges the PR with the default branch's code and posts the check using standard GitHub Actions (`GITHUB_TOKEN`; teams wanting optional GitHub App anti-forgery hardening can follow `docs/workflows/edd-github-app-hardening.md`). It wakes twice per run: when EDD Run is requested it marks `edd/evidence` in progress, so no earlier pass stands while the run is pending, and when the run completes it posts the verdict. A run that ends without one (cancelled, timed out) leaves a failure, unless a newer run already judged the head or the earlier verdict was judged for the one protected base branch at its current tip, which it restores. A pull request edit that kept the base judges nothing and restores the latest earlier verdict for that base branch, as if nobody had edited the pull request. `evidence.yml` judges nothing: on `pull_request_target` it refreshes the ready snapshot in the sticky comment (`edd/ready`). GitHub runs that trigger in a public repository only where an Actions event policy allows it: `bun run git:policy apply --yes` creates that policy for `.github/workflows/evidence.yml` on a public repository (never on a private one), and `bun run git:policy verify` reports its absence as drift. The agent that merges waits for `edd/evidence` on the PR head (`references/waiting.md`).

```
branch -> commits -> push branch -> gh pr create   (EDD Run executes the agentic checks; the judge posts edd/evidence)
  -> bun run git:policy verify --merge <base>
       --host requires the checks--> gh pr merge --auto --<method>   (auto, human-approves)
       --nothing required, all green--> gh pr merge --<method> --match-head-commit <sha>, now
       --red or pending--> wait (watcher), fix, run it again
  -> arm the PR watcher (waiting.md)
  -> CI: static jobs + edd/evidence from the judge (required on the host only under the `forbidden` preset) --red--> wake: fix, push
  -> review agent pass, at depth standard or deeper or when the runner's files change (skill rule, no status)
  -> [human-approves] review --changes requested--> wake: address, push
  -> merged (GitHub under `forbidden`, the agent otherwise) -> wake: WATCH ENDED (MERGED) -> confirm the merge commit is on the base
```

| Step | Actor | Gate | On failure |
|---|---|---|---|
| push the branch | author | the `pre-push` static subset; no agentic requirement on a non-protected branch | push refused |
| open the PR | author | the body carries the rendered evidence (`bun run edd render --pr`); labels and assignee set before review; a reviewer requested only under `human-approves` | |
| merge | author | `bun run git:policy verify --merge <base>` exits 0: auto-merge where the host requires the checks, the agent's own merge where it does not | red or pending: wait and fix. Host unreadable: stop and tell the person (human gate 10) |
| CI | Actions | the static jobs and `edd/evidence`; the host requires them under the `forbidden` push flow, and where nothing on the host requires them `verify --merge` reads them | the watcher wakes the author |
| review bot, when `evidence.review.bot` is set | author | fix and answer each finding, up to `evidence.review.max_rounds` rounds | after the cap the finding goes to a person |
| merge | GitHub under `forbidden` (the ruleset and host auto-merge); the author where nothing on the host requires the checks (the row above) | the ruleset, where the host requires the checks | |
| close-out | author | `git fetch`, then `git merge-base --is-ancestor <merge-commit> origin/<base>` | report the discrepancy |

**CI evidence is the default.** EDD Run executes the base contract's runnable agentic checks on the PR head and the judge posts `edd/evidence` from that run using standard GitHub Actions (`GITHUB_TOKEN`, or the opt-in GitHub App if hardened; `record-and-signature.md`, CI run evidence). A check whose contract sets `ci_env` runs in CI against that deployed environment, in a separate job bound to the GitHub environment `edd-run.yml` names, which alone receives that environment's secrets (`contract.md`, `evidence.agentic`). A signed evidence commit (`bun run edd attest`) covers only the checks CI cannot run yet (screenshots with no `cmd`, deployed environments without `ci_env`) until they get a CI runner, and never a check CI can run. The review agent's pass is required by the delivery skill at depth `standard` or deeper and whenever the change edits the runner's files; the judge marks both in its check output, and no commit status gates them.

**The auto-merge trap.** `gh pr merge --auto` on a PR that GitHub already considers mergeable merges it at once. On a base that requires no check, "auto-merge" means "merge now, red or not". That is why `verify --merge` comes first. A base that requires no check (the declared `evidence` solo-main exception, a stacked PR on another feature branch, an unprotected trunk) never gets `--auto`: the author waits through the watcher until `verify --merge` reads every contract check green on the head, then runs `gh pr merge --<method>`.

## Flow 3: chained or integration-trunk PRs

| Hop | Base | Evidence | Merge |
|---|---|---|---|
| each ticket PR | the integration trunk | its own static CI and its own `edd/evidence` from EDD Run and the judge | `--auto` only when the trunk carries a ruleset with the required checks; otherwise the author merges after green |
| final PR | the protected branch | static CI on the trunk tip and `edd/evidence` judged for the whole range at the tip; a signed evidence commit only for the checks CI cannot run | the protected branch's `merge_mode`, with a merge commit |
| stacked PRs straight to the protected branch | the protected branch, each | each its own `edd/evidence` | in order; open the next one only after the previous one merged |

## Flow 4: promotion (merge_mode auto)

For a protected branch whose `git_strategy.branch_policy.<b>.feeds` names another protected branch. One hop per run: `bun run edd promote <source> <target>`, from the close-out of a merge into `<source>`.

```
git fetch -> contract from the default branch (refused when the contract does not protect it)
  -> no branch_policy map: exit 2 | promote_method ff-only, or merge_mode of <target> human-approves or manual: exit 3 (package 8b), nothing done
  -> candidate C := origin/<source> | already on <target>: nothing to promote, exit 0
  -> edd verify --promote on C --refused--> blocked, no PR, exit 1
  -> risk tier (evidence.promote) -> pause read -> open or update the one PR <source> -> <target> (body: C, tier, required checks, evidence per hop)
  -> wait for the required checks on C (bounded) --failed, timed out, head moved--> blocked, exit 1
  -> pause read -> origin/<target> unchanged -> git:policy verify --merge <target> --head C --exit 1--> blocked
  -> gh pr merge --merge --match-head-commit C -> read back (merge commit on <target>, second parent C, tree of C) -> release notice -> exit 0
```

| Step | Rule |
|---|---|
| evidence per hop | a merged pull request in the range counts with a valid signed evidence commit (an older hop) or with the latest `edd/evidence` check run posted by the judge's configured identity (standard GitHub Actions by default, or the opt-in GitHub App if hardened) on its head: success, and its output names the branch the hop merges into as its base ref, the hop's patch id and the digest of the contract at the hop's base. Anything else refuses the hop: another app, another base ref, patch id or digest, a failed or pending check, no check, check runs that cannot be read, or an unknown app id. The PR body lists each hop with its evidence commit or check run id |
| required checks | `edd/evidence`, every static check whose `where` includes `ci`, and the tier's pertinent and regression checks, each by its id as a GitHub Actions check run on C; the latest run of each name counts. A run on another commit never counts. A check that names an env other than `local` fails unless a GitHub deployment of C in that env reads `success` (`bun run edd deployment`) |
| blocked | a refused range, a failed check, a check not green within `--timeout` (30 minutes), a moved head or target, or `verify --merge` exit 1 blocks this candidate. It never asks a person for an approval: fix forward on `<source>`, which makes the next candidate, or run the command again |
| newer candidate | the same PR: its body is re-rendered for the new C and the wait starts over on C |
| release notice | first line `Automatic EDD notice: release`; with no notify channel it is a comment on the promotion PR; posted once per merge commit (a marker in the comment) |
| resume | state in `.session/edd/promote/<source>--<target>.json`; a run after a host error finds the open PR (no second one), and after a merge that landed it reads the merge back and posts the missing notice once. A blocked candidate that reached `<target>` some other way is reported (exit 1, no notice) until a newer candidate replaces it |
| pause | read before opening and before merging; the `edd:incident` issue read is package 10 |

## When a PR changes under you

| Event | Act |
|---|---|
| a required check fails | fix commit; push; EDD Run and the judge run again on the new head |
| the branch falls behind or conflicts | merge the base in (never rebase a pushed branch); EDD Run and the judge run again on the new head |
| auto-merge was disabled | run `verify --merge` again and merge the way it says |
| someone else pushed | read what they pushed before acting; their commit needs its own evidence |
