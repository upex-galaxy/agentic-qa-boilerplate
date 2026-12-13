# What still asks a person

In EDD the evidence approves, not who approves: each session acts as one independent human, and evidence nobody wrote by hand approves the change with no approval label, GitHub review, approver identity, or extra account. By default that evidence is the CI run, judged by default-branch code and posted as `edd/evidence` with standard GitHub Actions (`GITHUB_TOKEN`); a signed evidence commit from a separate tester session covers only the required checks CI cannot run yet (screenshots with no `cmd`, deployed environments) until they get a CI runner, never a check CI can run. Delivery presets place the human: `continuous` (evidence only; the agent merges), `semi-continuous` (stop before production for the owner's OK, then the agent merges), and `team-review` (other humans approve each pull request on GitHub).

EDD removes the per-step OKs: the branch name, the commit set, the PR body, a direct push under `evidence` (which the gate lets through only when the base contract requires no agentic check), a merge under `auto`. No person's machine runs a heavy check: the pre-push gate runs only the static checks the contract marks `pre-push`, and CI runs the rest. What is left is a closed list. An item on it is asked; anything off it is the agent's call, made and reported.

| # | Item | Why it survives EDD |
|---|---|---|
| 1 | Product behaviour: what the expected result is | it is the oracle of every agentic check, and only a person owns it |
| 2 | Force push, `--force-with-lease`, `--no-verify`, a rewrite of pushed history, deleting a remote branch, a repo-wide discard | git invariants; no policy relaxes them |
| 3 | An admin bypass beyond the standing one the project declared (`git_strategy.policy.admin_bypass` with its `accepted_divergences`), including the merge of a change while CI cannot produce `edd/evidence` (CI down, or a judge that refuses a change to its own files): a signed evidence commit never stands in for a check CI can run | outward and irreversible |
| 4 | Applying a schema migration to shared infrastructure when the project keeps migrations on confirm | irreversible, and it hits every concurrent agent |
| 5 | Writing the host's protection or the team's policy: `git:policy apply --yes`, `migrate --yes`, a strategy change, `--allow-loosening`, or the Actions policy fix `bun run edd doctor` (`pr-target`) names when `pull_request_target` is blocked | it changes the rules every later delivery runs under |
| 6 | A final OK the project reserves for a person, such as moving work on as not fully tested | the project said the signature stays with a person |
| 7 | The approval under `human-approves`, and the merge under `manual` | the team declared it wants the last word |
| 8 | A finding the author refutes after `evidence.review.max_rounds`, or a required check that cannot run (environment down, tool missing, no cloud session available for a `local` check) | skipping a check or lowering depth weakens the contract; the agent reports and waits, never downgrades quietly |
| 9 | A new security posture, as opposed to applying a pattern already ratified | it decides what the system is allowed to do |
| 10 | A merge while `git:policy verify --merge` cannot read the host (no GitHub origin, no auth, no network) | nothing shows the checks are green. Checks that are red or pending are not on this list: the agent waits and fixes |

A change that touches the contract or gate itself (workflows, hooks, the evidence script, the contract, the policy keys) is delivered like any other change: it takes depth `standard` or deeper, passes only with CI evidence the judge posts for that head (plus, for the checks CI cannot run yet, a signed evidence commit bound to the diff by patch id), marks `touches_gate` in the record, and needs no approval label or extra account. The review agent's pass is required by the delivery skill at depth `standard` or deeper and whenever the change edits the runner's files; it is not a person and not a status, so it is not on the list above. Under `team-review` (`human-approves`), CODEOWNERS still puts a person on those paths on GitHub.

## How to ask

Ask once, with the options, what each one costs and the one you recommend. The delivery of that change waits for the answer; other work continues. A session launched by another session asks its launcher, never the person directly, and the launcher relays.
