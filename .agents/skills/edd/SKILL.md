---
name: edd
description: "Evidence-Driven Delivery doctrine: the agent commits, pushes and merges on its own once the project's required evidence passes. Use when delivering a change by direct push or pull request; waiting on a PR until it merges; deciding what still needs a person."
license: MIT
compatibility: [claude-code, codex, opencode, pi]
metadata:
  kind: core
---

# EDD: Evidence-Driven Delivery

In EDD the evidence approves, not who approves. Each session acts as one independent human, so a separate tester session's irrefutable evidence approves the change. No approval label, GitHub review, approver identity, or extra account is required by EDD itself. The agent delivers a change by itself, from commit to merge, once the checks the project requires have passed; a person reads the evidence those checks produced, not the diff. Delivery presets place the human: `continuous` (evidence only; the agent merges), `semi-continuous` (stop before production for the owner's OK, then the agent merges), and `team-review` (other humans approve each pull request on GitHub).

This file is the doctrine and fits any repository, application code or test code: the project's contract decides which checks exist. The operations (branch, commit, push, open a PR) belong to the repo's git skill, which loads this one. The gate is the `bun run edd` command; this skill describes what it decides, never how it is coded.

## Vocabulary

| Term | Meaning |
|---|---|
| check | one verification a tool runs, with an outcome a machine reads (exit code, conclusion) |
| static level | checks on the code alone: format, lint, types, unit and integration tests, scans. Re-runnable anywhere, authoritative in CI |
| agentic level | an agent exercises the behaviour end to end against a real environment with real tools, like a tester would. Runs where the branch lives and produces artifacts |
| depth | how much agentic checking a change needs, computed from the paths it touches: `none`, `light`, `standard`, `deep` |
| evidence | what the checks leave for a person: outcomes plus artifacts (logs, traces, screenshots, transcripts) |
| contract | the `evidence:` block of `.agents/project.yaml`: which checks, at which depth, where they run. Core (`tests`) or the depth preset (`agentic`, `depth`, `human`), detected from its keys |
| record | one JSON file per gate run, written by the gate, never by the agent; a later hook gate can still refuse the push |
| evidence commit | an empty signed commit that `bun run edd attest` puts on top of the code; its message carries the agentic results and binds them to the exact diff |
| author session | the session that wrote the change, named by the `Session:` trailer of its commits |
| reviewer session | any other session that reads the evidence and gives a verdict. Never the author |

## Compact Rules

- Start every change with `bun run edd plan`, before its first commit. It prints the depth, each agentic check the change needs with the command CI runs for it, and the next command to run.
- Deliver on evidence: under `git_strategy.policy.direct_push_to_protected: evidence` (the declared solo-main exception), push without asking when the pre-push gate passes, which it does only when the base contract requires no agentic check for the pushed range (otherwise open a pull request that auto-merges on green); the gate runs only the static checks the contract marks `pre-push` and never an agentic check; under `merge_mode` `auto` or `human-approves`, merge on green: host auto-merge where the host requires the checks (the `forbidden` PR-flow default), the agent's own merge where it does not. The gate's verdict is the decision. A failed gate means no push and no question: fix forward and retry.
- Only the gate writes the record (`bun run edd gate` before a push, the judge in CI), and only `bun run edd attest` creates the evidence commit. Never write either by hand, never edit one after the fact.
- Depth may be raised (`--depth`), never lowered, and no required check is skipped. A check that cannot run (environment down, tool missing) is reported and the delivery waits; lowering depth means editing the contract, which is a change like any other.
- A changed test file that a `test-run` check routes (its `paths` match the file) asks for that test run instead of the app evidence its path would ask; any other file under app paths still needs that evidence, and a test file no `test-run` check routes keeps it too (`bun run edd doctor` warns; `references/gotchas.md`).
- The contract has one of two shapes, read from its keys: core (`evidence.tests`, with optional `app` and `gate_paths`) asks each test whose `paths` the change touches at depth `standard` with a separate tester, and only the static checks for a change no test or app path covers; the depth preset (the older `agentic`, `depth` and `human` keys) works as before, with the same digest. Mixing the two is a contract error. `bun run edd plan` and `bun run edd doctor` name the shape and the extras it turns on (`references/contract.md`).
- Run `local` checks (screenshots, test runs, app screens) on the localhost of the cloud session or VM where the branch lives. Work starts in a cloud session on its own branch whenever the harness allows it. When the harness cannot start one, do not start apps or heavy test runs on the person's own machine. Report the check as one that cannot run and hand it off to whoever launched the session, as a question with options, and the delivery waits.
- At depth `standard` or deeper, the agentic verdict comes from a session other than the author: a subagent with fresh context or another session, under a label that differs from the author's `Session:` trailer. The label is self-declared, so this guards against honest mistakes, not against a dishonest agent. The author reading its own evidence is not a review.
- CI evidence is the default: EDD Run executes the required agentic checks on the head and the judge posts `edd/evidence` using standard GitHub Actions (`GITHUB_TOKEN`). A signed evidence commit covers only the required checks CI cannot run yet (no `cmd`, a deployed environment) until they get a CI runner, and never a check CI can run. A tester session making one follows `references/review-recipe.md`: it runs each check as `bun run edd plan` prints it, attests `test-run` and `screenshots` checks with `bun run edd attest --tester <label> --verdict pass`, reports any other check kind to its launcher as one the tool cannot attest yet, and on any harness denial stops and reports it. It never stashes, restores old code, fakes CI events or writes evidence files.
- The review is required by this skill, not by a status. Before merging a change at depth `standard` or deeper, and any change that edits the CI runner's files (the judge's `edd/evidence` output lists them and says `review: required`), a reviewer session other than the author reads the diff and the contract block and passes it; a finding is fixed or refuted before the merge. No commit status (`edd/review` or any other) gates the merge or the judge, because any account with push access can post one.
- Before any merge, run `bun run git:policy verify --merge <base>`. Exit 0 names the merge: the host requires `edd/evidence`, so `gh pr merge --auto` is safe; or nothing on the host requires a check (the declared `evidence` solo-main exception, a stacked PR, an unprotected trunk) and every contract check is green on the PR head, so the agent merges now with `gh pr merge --<method> --match-head-commit <sha>` (the sha it read) and no `--auto`. Nobody on the host enforces those checks then: the agent does. Under `human-approves` that merge also waits for a person's approval of the head commit, and under `manual` a person merges whatever the host requires. Exit 1 with checks red or pending: wait through the watcher, fix, run it again.
- Merge with a merge commit unless the repo declares another method in `git_strategy.decisions.feature_merge`. A squash folds the evidence commit into a message body and loses its signature.
- Watch your own PR from the moment it opens until it merges, with the bundled watcher (`references/waiting.md`). It ends itself on MERGED or CLOSED after one last event; then confirm the merge commit is an ancestor of the base.
- A change to the contract or gate (workflows, hooks, the evidence script, the contract, the policy) is delivered like any other change: it passes only with the CI evidence the judge posts for that head (plus, for the checks CI cannot run yet, signed evidence from a separate tester session, bound to the diff by patch id), with no approval label or extra account. The judge runs from the default branch and reads the contract and `allowed_signers` from the PR base commit when the default-branch contract protects that base branch, else from the default branch; `references/contract.md` and `references/record-and-signature.md` state the rules.
- People hear from you two ways: the PR announcement posts on its own from the announcement template, wherever `notify.provider` in `.agents/project.yaml` points (`none` posts nothing); every other message to a person is a Slack draft the owner reviews and sends.
- Ask a person only for the closed list in `references/human-gates.md`. Everything outside it is the agent's call.
- No policy relaxes the git invariants: no force push, no `--no-verify`, no rewrite of pushed history, no remote branch deletion without confirmation.

## How a delivery runs

Run `bun run edd doctor` after setup or a sync and before the first PR in a repository to verify the contract, test discovery, signers, branches and host policy without blocking a push.

The branching strategy in `git_strategy` picks one of three flows. `references/flows.md` has each one as a sequence, with who acts, what gates it and what happens on failure.

| Strategy shape | Flow | What a person does |
|---|---|---|
| one long-lived branch, direct push | `bun run edd plan`, code commits, push when the base contract requires no agentic check for the range (else the PR flow below); the pre-push gate decides; CI re-checks after the push | reads the record when they want to |
| feature branch, PR into a protected branch | push the branch, open the PR, `verify --merge`, watch; GitHub merges when the required checks pass, or the agent merges once they are green where nothing requires them | approves, only under `human-approves` |
| chained or integration-trunk PRs | each hop has its own evidence; the final PR attests the trunk tip | the same as the PR flow |

## What the evidence proves

The gate catches mistakes and drift: a red check, evidence for another diff, a contract weakened by the change it judges, an author testing its own work. By default, `edd-judge.yml` posts the required `edd/evidence` check using standard GitHub Actions (`GITHUB_TOKEN`) with zero external secrets or environment setup (teams needing optional GitHub App anti-forgery hardening can follow `docs/workflows/edd-github-app-hardening.md`). It does not stop everything a deliberate forger can do: the CI run executes the PR's code, which can forge its own junit, and anyone who can push to the default branch can change the judge. `references/record-and-signature.md` states both halves.

## References

| Read | When |
|---|---|
| `references/contract.md` | declaring or reading checks, depth rules, skill fragments, the `evidence:` keys |
| `references/review-recipe.md` | waiting for `edd/evidence`, reviewing a change, or making the signed evidence commit for the checks CI cannot run |
| `references/record-and-signature.md` | reading a record, attesting, judging what a delivery proves |
| `references/flows.md` | running a direct push, a PR or a chain; the policy values; the auto-merge trap |
| `references/waiting.md` | arming the PR watcher, the tab label, reviewer sessions, waiting on a person in Slack, drafting messages |
| `references/human-gates.md` | before asking a person anything about a delivery |
| `references/gotchas.md` | the watcher or the gate behaves unexpectedly |

## With nobody at the keyboard

A worker, a routine or a cloud session delivers exactly as an attended session does, because the gate is the decision and no step waits for a person. An item on the human-gates list goes to whoever launched the session, as a question with options, and the delivery of that change waits. Other work continues.
