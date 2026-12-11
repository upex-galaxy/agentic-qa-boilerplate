# The record and the signature

Two artifacts carry a delivery's evidence. The **record** is the gate's full account of one push, kept on the machine. The agentic part comes from CI by default: EDD Run executes the required checks on the head and the judge posts `edd/evidence` with the judge's GitHub App (CI run evidence, below). The **evidence commit** is the signed, permanent record kept in git history; it now covers only the required checks CI cannot run yet, and never a check CI can run. This file says what each holds, what they prove and what they cannot.

## The record

| Property | Value |
|---|---|
| File | `<primary-root>/.session/evidence/<head-sha>.json`. The primary root is the parent of `git rev-parse --path-format=absolute --git-common-dir`, so a worktree session writes where durable state lives |
| Artifacts | `<primary-root>/.session/evidence/artifacts/<subject-sha>/<check-id>/<env>/`: traces, screenshots, transcripts, plus one `verdict.json` per folder |
| In git | never; `.session/` is ignored |
| Writer | `bun run edd gate` (pre-push hook) and `bun run edd verify --ci` (CI). The agent never writes it |
| When | every gate run of the pre-push hook and every CI run of the verifier. One file per gate run: a later hook gate can still refuse the push. The CI copy goes to the job summary and an Actions artifact |

The schema is `edd-evidence/1`. Its sections, in order:

| Section | Says |
|---|---|
| `subject` | the code commit, its tree, the patch-id of `base...sha`, the merge base, branch and repository |
| `push` | the remote ref, the flow (`direct`, `pr`, `chain`) and where the gate ran (`pre-push`, `ci`) |
| `contract` | digest of the merged contract, the ref it was read from, its shape (`core`, `depth` or `undeclared`, outside the digest), the computed depth and why |
| `static` | per check: command, exit code, duration, hash of the output |
| `agentic` | the evidence commit, its signature status and signer, and per check the verdict, who gave it, the environment, each artifact's hash and size, and the tester's free-text claim, marked as a claim |
| `ready` | CI only: open review threads, review-bot state, assignee, tracker link, title |
| `touches_gate` | whether the change touches `evidence.human` paths or keys, and which |
| `producer` | hash of the gate script that wrote it, worktree and session |
| `result` | `pass` or `fail` |

How a person sees it: in a PR, the body's evidence section is a fresh verification against the merge base (`bun run edd render --pr` never reads a local record), and the CI verifier keeps one sticky comment with the verified copy. After a direct push the hook prints the record path and a one-line verdict, and `git log --format='%(trailers:key=Evidence-Digest)'` lists every attested push. Heavy artifacts are published for a person separately; the record holds only their hashes.

## The evidence commit

After the agentic run, the author or tester session runs `bun run edd attest`. The script, not the agent, hashes every artifact, checks that each required agentic check left at least one artifact of its `kind`, that traces and screenshots are newer than the code commit, that traces hit the host of the declared environment, and that a `test-run` check's JUnit XML or Playwright JSON report ran at least one test with none failing (zero tests and none failing pass only where the check sets `allow_empty`). Then it creates an empty, signed commit on top of the code.

The layout `attest` reads: one folder per required check and environment, `.session/evidence/artifacts/<subject-sha>/<check-id>/<env>/`, holding the artifact files and a `verdict.json` with `verdict` (`pass` to deliver), an optional `verdict_by` and an optional `claim`. At depth `deep` every environment of the check needs its folder; below it, one is enough. The tester passes its own label with `bun run edd attest --tester <label>` (or `EDD_TESTER`): it becomes the `verdict_by` of every folder whose `verdict.json` names none, a different `verdict_by` in the file is refused, and at depth `standard` or deeper it must differ from the `Session:` trailer of every code commit. A subagent tester uses `<author label>/tester`. A tester never writes `verdict.json` by hand: `bun run edd attest --tester <label> --verdict pass` writes it in each `test-run` and `screenshots` folder that has none, with verdict `pass` and the tester as `verdict_by`. For a `test-run` folder it reads the `junit.xml`: the `claim` is the report's counts and the check's contract `cmd`, or `no tests found by <cmd>` when the report has zero test cases, no failure or error, and the check sets `allow_empty`. For a `screenshots` folder the `claim` is a manifest: the check id, the env, and each image file (`png`, `jpg`, `jpeg`, `webp`) with its sha256. It refuses with nothing written when a `junit.xml` is missing, cannot be parsed, ran no test (outside `allow_empty`) or reports a failure or error, when a `screenshots` folder holds no image or any symbolic link (a link is never followed), or when a folder that lacks `verdict.json` belongs to a check of another kind (`exploratory`, `api-calls`, `smoke`). Files are written only after the evidence commit succeeds, and an existing `verdict.json` is never overwritten:

```
test(evidence): attest 1a2b3c4 standard

{"schema":"edd-agentic/1","subject":"1a2b3c4...","patch_id":"9f..","depth":"standard",
 "contract_digest":"sha256:..","checks":[{"id":"changed-specs","verdict":"pass","verdict_by":"<tester label>",
 "env":"staging","artifacts":[{"path":"trace.zip","sha256":"..","bytes":40211}]}]}

Evidence-Subject: 1a2b3c4...
Evidence-Patch-Id: 9f...
Evidence-Digest: sha256:<of the JSON line above>
Worktree: <name|primary>
Session: <label>
```

Normal hooks run on it. The forensic trailers stay last.

## What CI verifies

CI evidence posted by the judge's GitHub App is the default and the only source of the required `edd/evidence` (CI run evidence, below). No shipped workflow runs the legacy verifier (`bun run edd verify --ci`) any more: `evidence-push.yml` is retired, and `evidence.yml` only refreshes the ready snapshot in the sticky comment (`edd/ready`) and posts no `edd/evidence` check. Signed evidence commits stay accepted, as legacy history and as the break-glass for the required checks CI cannot run yet: the judge verifies them for exactly those checks (split coverage, below). The rules below are the ones a signed evidence commit must pass, wherever it is judged. When CI itself is down, a signed commit does not stand in for a check CI can run; the only break-glass for the required check is the admin bypass the project declares (`git_strategy.policy.admin_bypass`), which a person owns (`human-gates.md`).

The legacy verifier ran from the **default** branch's code (`pull_request_target`). It decided whether `pull_request.base.ref` is protected from the trusted **default-branch** contract: when protected there, it reads the contract and allowed signers from the **PR's base commit** (`pull_request.base.sha`); when not protected there, it judges the PR by the **default-branch** contract and allowed signers. It reads the PR's commits as data and never runs them, so a PR cannot edit the verifier or weaken the contract that judges it. A PR can add a workflow of its own with a job of the same name, and it would come from the same Actions app; that is why the required `edd/evidence` now comes only from the judge's GitHub App. When the legacy verifier runs, it enforces:

| Rule | Why |
|---|---|
| the evidence commit changes no file (its tree equals its parent's) | evidence never smuggles code |
| its subject is the commit below it, or the patch-id still matches | a clean merge of the base keeps the evidence; any change to the PR's own diff voids it |
| the signature is valid against the allowed-signers list read from the protected PR base (else the default branch) | a PR cannot add its own key once a signer is listed, nor bypass signers via an unprotected base |
| the contract digest matches the protected PR base's contract (else the default branch's) | a PR cannot weaken its own contract, an integration-branch PR uses that branch's contract, and an unprotected base falls back to the default branch |
| recomputed depth is not above the attested depth | the attest cannot under-declare |
| at depth `standard` or deeper, every `verdict_by` differs from the `Session:` trailer of the code commits | in EDD the evidence approves and each session acts as one independent human, so the author is never its own tester |
| a change to the contract or gate (gate paths, reached tool configs, or gate keys) passes only with normal signed evidence from a separate tester session at depth `standard` or deeper, bound to the diff by patch id | contract and gate changes need separate-tester evidence like any change, with no approval label, review, approver identity, or extra account |
| a promotion (a same-repository PR whose head is the integration branch and whose base is the production branch, as `git_strategy.branches` names them, or the merge commit that lands one on production) is verified per hop with the logic of `edd verify --promote` (each hop against its own base commit's contract and `allowed_signers` once prior hops pass), and an empty range fails | a promotion holds many attested changes, including contract changes landed on integration, so one patch-id or static digest over the whole range could never match |

Static checks run as ordinary required CI jobs next to it.

**The first signer is trusted on first use.** The installer and `bun run agents:setup` write the user's own public signing key (`git config user.signingkey`) to `.agents/edd/allowed_signers` with `bun run edd signers`, and say what to configure when there is none. While the base lists no signer, the change that adds the file needs no signature for it; anything else in that change that needs agentic evidence still needs evidence signed by a key the base lists, so the first signer lands in a change of its own. From then on only a key already listed at the base can add another. `bun sync` never writes the file.

A line counts as a signer only when it parses as `principal [options] keytype base64` and the base64 key names its own key type, so a file with only its comment header, blank lines or a malformed line lists no signer, and the next change can still seat the first one. The verifier never follows a symlink at that path: at the base a symlink lists no signer, and in a change it fails the verification with the fix (`git rm` the link, run `bun run edd signers`, commit the file it writes on its own). `bun run edd signers` refuses to write through one.

**A copy seats its own first signer too.** A fork, a clone or an old template copy carries the boilerplate's committed `allowed_signers`, which lists only the maintainer's key, so nobody in the copy could ever sign. The verifier treats such a base as listing no signer when it is an untouched copy: its `allowed_signers`, at the base and in every earlier version of the file, lists only boilerplate maintainer keys; every evidence commit in its history verifies against those keys alone; and the repository is not one of the boilerplates themselves (in CI, by the repository name or the numeric repository id GitHub reports, so a renamed or transferred boilerplate is still itself; on the local gate, by the `origin` remote). A project that ever seated a signer of its own, or delivered under evidence with one, is not an untouched copy, and getting back to a maintainer-only file takes evidence signed by its own key, which that history then shows. `bun run edd signers` and `bun run agents:setup` replace the maintainer key with the user's in an untouched copy and commit the file on its own, in a commit whose message says it seats the project's first signer and, when a session identity exists (`EDD_SESSION`, with `EDD_WORKTREE`), ends with the `Worktree:` and `Session:` trailers; the boilerplates keep the maintainer's key.

Trust is per key, not per committer. Git finds the principal by the key that signed, so the principal in `allowed_signers` is a label and never binds to the commit's author, and the record's `signer` is the key fingerprint. `bun run edd signers` resolves a relative `user.signingkey` from the top of the worktree, the way git does when it runs `ssh-keygen` to sign, and prints the key's SHA256 fingerprint and the file it read it from, so the user can check that the key is their own.

## CI run evidence (the default)

CI produces the agentic evidence; no person's machine runs the heavy checks. Two workflows split the work by trust:

| Workflow | Trigger and code | Does |
|---|---|---|
| `edd-run.yml`, job `edd/run` | `pull_request` and `push`; the PR's code, a read-only token, no secrets | `bun scripts/edd.ts plan --json --base <base>` lists the checks the base contract's `evidence.agentic` requires and which of them CI can run (a local `test-run` or `screenshots` check with a `cmd`); the job runs those on the head commit and uploads their output with `plan.json` and `run-manifest.json` as the artifact `edd-run-<head sha>`. It decides nothing |
| `edd-judge.yml`, job `edd/judge` | `workflow_run` of EDD Run, on `requested` and on `completed`; the default branch's code, no `ref:` checkout, environment `edd-judge` | on `requested`, marks `edd/evidence` in progress on the head of a pull request into a protected branch and reads nothing else; on `completed`, downloads the artifact of the exact run that woke it, by run id, and reads it as data with `bun scripts/edd.ts verify --ci --run <dir>`; posts the verdict through the Checks API on the head sha with a token of the judge's GitHub App, minted in the `edd-judge` environment, which only the default branch may use. The workflow's own token only reads. A project without the app (no `EDD_APP_CLIENT_ID` variable) runs the job `edd/judge (without app)` instead, exactly one of the two runs: it names no environment, posts the same names with the workflow's `GITHUB_TOKEN` (the GitHub Actions app) and says in the check output that this is not forgery-proof, which matches what `git:policy` expects when no judge app id is configured |

The judge recomputes from the base contract (the same source rules as the legacy verifier above) the depth, the required checks and the patch id, and reads the junit counts and screenshot hashes itself with the rules `edd attest --verdict pass` uses. It refuses a run of any workflow file other than `edd-run.yml`, an artifact with a symbolic link or over its size caps (per file, file count and total, checked before any file is read), and a manifest that names another head, run, patch id or contract digest. Coverage is split. CI covers every required check it can run. A required check CI cannot run yet (no `cmd`, a deployed environment, a kind no tool attests) needs a signed evidence commit in the range, signed with a key in `allowed_signers` read from the base and bound to the patch id, and that commit covers exactly those checks: whatever else it attests is ignored, so CI must still cover its part. The verdict passes only when both parts do, and the check output lists which checks came from CI and which from the signed commit. Those checks keep needing the signed commit until they get a CI runner (phase 2 of the CI evidence plan). For a check whose `cmd` takes `{changed}`, the plan and the judge agree on one of three outcomes from the changed files under the check's `paths` that no depth rule puts at `none`: only existing test files changed, so `{changed}` lists them; a file that is not a test changed (a helper, a fixture) or a test file was deleted, so the whole `cmd` runs with `{changed}` empty, and the judge fails the check when the run did not run exactly that; nothing that could affect it changed, so both skip it with the same reason. The check output lists skips and full runs.

| Case | What the judge does |
|---|---|
| pull request | `edd/evidence` belongs to the head commit, so the judge lists every open pull request with that head. It posts `edd/evidence` only from judgements against pull requests whose base the default-branch contract protects, one judgement per protected base branch against that branch's current tip (pull requests into the same branch with the same head are one judgement, whatever base sha each recorded), and only `success` when every one passes; the ruleset requires it from the judge's GitHub App. EDD Run plans a pull request against the current tip of its base branch. A run planned against the base of a pull request into an unprotected branch judges no protected one (their own run does). A run planned against a base that is no longer the tip fails with `base moved: push again or re-run EDD Run on the new base`, and a re-run plans against the tip of that time. Pull requests into different protected branches at different tips cannot share one passing check: it fails until all but one are closed or retargeted |
| pull request into a branch the default-branch contract does not protect | judged for the advisory `edd/evidence (advisory)` only, never for `edd/evidence` |
| push to a protected branch whose base policy is `evidence` or `allowed` | posts `edd/evidence (push)`, detection after the push, never a gate. The range starts at the push's `before`, read from the repository activity (trusted data, never the run's manifest), so the whole pushed range is judged; an unreadable or non-fast-forward push is refused |
| a change to the runner's own files (the runner, `bunfig.toml`, the root `package.json`, lockfiles, `tsconfig*.json`) | the run executed the change's own runner, so the check output lists the files and says `review: required`; the delivery skill requires the review agent's pass before merge. No commit status gates it |
| depth `standard` or deeper | the check output says `review: required`, for the same skill rule |
| a signed evidence commit in the range | counts only for the required checks CI cannot run, never for a check CI can run, whether or not the run left its artifact. With no such check it does not count at all |
| a retarget, a reopen into another base, a refused, failed or cancelled judgement | no earlier result stands: the judge posts the check in progress as soon as EDD Run is requested, every refusal posts failure with its reason, and the judge job's last step posts failure when the job failed or was cancelled before the judge finished. Each EDD Run gets its own judge, so no newer judge cancels a queued one, and the judge of an older run posts nothing once a newer run of the same head has completed its check |
| a run that ends without a verdict: cancelled, timed out, every job skipped, or planned against the base of a pull request into an unprotected branch | the judge posts failure, unless a newer run already judged the head or is the latest to mark it in progress (a newer pull request edit that judges nothing never counts), or an older run or its judge is still running and will post (its in-progress mark is posted again so it is the latest; once that run and its judge finished, the mark is not posted again and the judge restores or fails instead). With exactly one protected base and the judge's app id known, the latest earlier verdict on the head that was judged for that base branch at its current tip is restored instead, so a duplicate pull request into an unprotected base never wipes a pass that still holds, and a cancelled run never leaves a pass judged against another base. A pull request edit that kept the base (every job skipped) restores the latest earlier verdict for that base branch even after the tip moved, as on a pull request nobody edited |
| an `edited` pull request event | a base retarget re-runs EDD Run and the judge; an edit that keeps the base skips the run, and the judge restores the verdict that stood or fails as above |

The record gains `agentic.source` (`ci-run`, or `ci-run+evidence-commit` when a signed commit covered the checks CI cannot run) and `agentic.run` (run id, attempt, workflow path, event), and the judge's log names the posted check run's app, the judged run and its timings. No other workflow posts a check whose name starts with `edd/evidence`.

What it changes in the table below: PR code can still forge its own junit, as an agent with the tools could before, but the verdict, the list of required checks and the run they came from are fixed by code the PR cannot edit, and the check that carries them is posted by an app a PR cannot act as. Nobody writes a verdict by hand.

## What this can and cannot guarantee

The gate protects against mistakes and drift, not against an agent that deliberately forges a check. An agent that follows this doctrine cannot push red code, attest the wrong diff or test its own work without the gate noticing. An agent that sets out to cheat, using the owner's identity, can.

| Caught: mistakes and drift | Not caught: an agent that deliberately forges |
|---|---|
| a static check that fails: the pre-push gate runs the ones whose `where` names `pre-push` and CI runs every `ci` one | junit forged by the PR's own code during the CI run: the judge counts what the run wrote, and the run executed the PR's code |
| a green `edd/evidence` posted by a workflow the PR itself adds: the ruleset requires it from the judge's GitHub App, whose key only the default branch's `edd-judge` environment can use | a change to the judge by anyone who can push to the default branch or bypass the ruleset: they can already skip the ruleset |
| evidence attested for another diff, or left stale by a later code change (patch-id) | a weakened static level below the script a contract `cmd` names: the static jobs run the PR's own workflow files, tool configs and the files that script runs, so a PR that edits them is judged by its edited checks (a changed `package.json` script itself is a gate key, `contract.md`) |
| a contract, signer list or verifier weakened by the change it judges, when the real verifier runs | that the agentic test happened as claimed: an agent holding the signing key and the tools can fabricate artifacts and the tester's claim |
| the author giving its own agentic verdict (`verdict_by` against the `Session:` trailer) | that session labels are real: they are self-declared and as honest as the harness's identity hook |
| a status posted with a personal token | a direct push beyond the local hook: the agent controls that machine, and CI on the pushed branch catches a problem only after the fact. A force push to the default branch fails that CI run, and so does a push that recreates it while the repository holds other branches or tags, because no previous tip and no base contract remain to verify against. The first push of a new repository, with no other branch or tag, passes with a note. A limit: a pusher who deletes every other branch and tag first, then deletes and recreates the default branch, sends a push the check cannot tell from a first push (the event carries the same `before`, `created` and `forced`, and the check never reads the pushed tree to decide), so it passes with that note and verifies nothing; the next push is judged against the recreated tree. A host ruleset that forbids deleting the protected branch closes it, and the EDD rollout sets one. A push to any other branch is judged against the contract of `origin/<default>`, and the pre-push gate refuses to delete a protected branch |
| every attested delivery stays in git history with its digests | the artifacts themselves after the retention window |

In EDD the evidence approves, not who approves: each session acts as one independent human, and a separate tester session's signed evidence approves the change without an approval label, GitHub review, approver identity, or extra account. A change to the contract or gate itself therefore follows the same rule on pull requests, pushes, and promotions: it takes depth `standard` or deeper, needs signed evidence from a separate tester session bound to the diff by patch id, and flags `touches_gate` in the record. Delivery presets place the human (`continuous`: evidence only, agent merges; `semi-continuous`: stop before production for the owner's OK, then the agent merges; `team-review`: other humans approve each PR on GitHub, with gate paths in CODEOWNERS). Agents push with the owner's own GitHub identity, so the host cannot tell the owner from the agent on a direct push, and the owner accepted this residual risk for their repositories.

Other cheap mitigations: a reader who opens every record flagged `touches_gate`, a tester session separate from the author, artifacts a reader can open from the PR, an optional reviewer session (`waiting.md`), post-merge detection (CI on push, regression runs), and `human-approves` for a team that wants a person on every merge.

**The judge's GitHub App.** The judge is the only source of `edd/evidence`, and it posts with its own GitHub App; the ruleset pins the check to that app's `integration_id`, which `bun run git:policy apply` reads from the `EDD_APP_ID` variable. A workflow a PR adds cannot mint the app's token, because its private key lives in the `edd-judge` environment that only the default branch may use.

## Why not something simpler

| Mechanism | Why it falls short alone |
|---|---|
| a trailer on the code commit (`Evidence: pass`) | the agent writes it while composing the message, before any check runs; it proves nothing |
| git notes | bound to a SHA but carry no origin, and two sessions pushing notes at once reject each other |
| a committed attestation file | changes the tree on every push, so format and lint see it |
| a commit status posted by the agent | any account with push access can post one |
| artifact attestation from CI | does not fit a check that runs on a local machine |
