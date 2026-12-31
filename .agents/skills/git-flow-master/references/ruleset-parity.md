# Ruleset parity: the declared strategy and the enforced host, in one shape

`git_strategy` in `.agents/project.yaml` says what the team decided. The host says what is actually enforced. This file owns the mapping between them and the tool that reconciles it: `bun run git:policy`.

> Why a tool and not a procedure: a script performs every query on every run, which prose cannot guarantee.


## 1. Commands

| Command | Reads host | Writes host | Writes yaml | Exit |
| --- | --- | --- | --- | --- |
| `bun run git:policy plan` | no | no | no | 0 |
| `bun run git:policy verify` | yes | no | no | 1 on unaccepted drift; 0 in parity, when every drift is ACCEPTED (§2b), when the host is unreachable or there is no GitHub origin (warned, not verified), or while `meta.strategy_source` is `inherited` (drift printed as warnings) |
| `bun run git:policy verify --merge <base>` | yes | no | no | 0 when `<base>` requires `edd/evidence` with an `integration_id` (§2c), or when every contract check is green on the head; 1 otherwise, always under `manual`, and under `human-approves` without an approval of the last push or of the head. `merge_mode` comes from the default branch's contract, as the evidence verifier reads it. Fail-closed: an unreachable host is not a pass |
| `bun run git:policy verify --stamp` | yes | no | `meta.policy_verified` + `policy_source` (`verified`, or `accepted` when accepted divergences exist) when clean | same |
| `bun run git:policy apply` | yes | no (dry run) | no | 0, or 1 on a refusal: an unreachable host (an empty reading would derive a payload that drops every host rule), a ruleset whose branch list or a protected branch's rules cannot be read, no GitHub Actions check run to read the `integration_id` from, a required context with no check run (§2c), or a loosening without `--allow-loosening` (§4) |
| `bun run git:policy apply --yes` | yes | yes | no | 0, or 1 on the same refusals or a failed write |
| `bun run git:policy migrate` | no | no | no (dry run) | 1 on the `setup` verdict or when the splice fails; 0 otherwise, `blocked` included (§2d) |
| `bun run git:policy migrate --yes` | no | no | `git_strategy.policy` only (§2d) | 1 on `setup`, `blocked`, a failed splice or a failed read-back; 0 otherwise |
| `bun run git:policy setup` | yes (GET only, for the plan and the admin preflight) | only through `apply --yes`, after an admin's explicit yes at a terminal; never with `--plan-only`, never non-interactive | `git_strategy` strategy, branches, `protected`, push and merge policy, `decisions.feature_merge` (merge commit while undecided), `meta.strategy_source: chosen`, after a confirm (or `--write-policy`) | 0 when it finished, including the non-admin hand-off; 1 on a bad flag, a failed write or read-back, or a failed apply |

`apply` is a dry run by default. `--yes` is what writes. `--allow-loosening` is additionally required for any change that removes a guard or lowers the bar (see §4).

`verify` runs inside `bun run repo:check`, never in the pre-push hook: a fresh project declares a policy before anyone applies it on the host, and that must not block its pushes. An unreachable host (offline, no `gh`, no auth) warns and exits 0: absence of data is not drift.


## 2. The mapping from `git_strategy` to ruleset

### Which branches the ruleset covers

Derived from the strategy shape, then unioned with whatever `protected:` already lists. An operator may protect more than the strategy implies; narrowing that silently would itself be a loosening.

| Strategy | Branches covered |
| --- | --- |
| `solo-main`, `github-flow`, `trunk-based` | `branches.production` |
| `main-integration`, `enterprise` | `branches.production` + `branches.integration` |
| `gitflow` | `branches.production` + `branches.integration` (default `develop`) |
| `gitlab-flow` | `branches.production` + `branches.integration` + `pre-production` |
| `sdet` | `branches.production` only: the per-suite trunk is ephemeral (`branches.ephemeral_pattern`) and `integration` is `null`. Protecting it would put ruleset friction on exactly the intermediate merges the strategy exists to keep frictionless. |

### One ruleset per policy group (`git_strategy.branch_policy`)

With no `git_strategy.branch_policy` map every protected branch shares `git_strategy.policy`, and the tool manages the one ruleset `ProtectPublic`, exactly as below. With a map, each protected branch gets its effective policy (its map entry over `git_strategy.policy`), and branches with the same effective `direct_push_to_protected`, `merge_mode` and `require_pr_reviews` form one group with one ruleset. The group that holds `branches.production` keeps the name `ProtectPublic` and updates in place; every other group is named `EDD <branch>[,<branch>]`. An invalid map stops `plan`, `verify` and `apply` with exit 1 and names the key.

| Command | With the map |
| --- | --- |
| `plan` | one block per group (refs, rules, approvals), then the repo and Actions patches, then `loosening`: every branch the map gives a looser policy than `git_strategy.policy`, as `<branch>.<field>`. With no map the output is byte for byte the one-ruleset plan. |
| `apply` | creates or updates the ruleset of each group. GitHub applies the strictest rule where rulesets overlap, so a branch that moves to another group leaves the ruleset it was in. When that makes the branch lighter than the rules the host enforces on it before the apply, the move is a narrowing and a loosening: `apply` refuses it unless both `--narrow-refs` and `--allow-loosening` are passed. A move to a stricter group, or to a group with the same rules, needs no flag. Rulesets that add coverage are written before the ones that drop a ref. |
| `verify` | per branch, per field, against `rules/branches/<branch>` and that branch's effective policy; a NOTE when a branch is covered by more than one managed ruleset, a NOTE when a managed ruleset includes `~DEFAULT_BRANCH` and the default branch belongs to another group, and a NOTE per branch the map makes looser than `git_strategy.policy` (`branch_policy.<branch>.<field>`). |

A ruleset named `EDD ...` that no group names any more (a renamed or removed group) stays on the host: `apply` lists it, counts its rules when it checks for loosening (only while it is active and does not exclude the branch), and never deletes it. Two groups that would get the same name (a branch name holding a comma) stop the run. A repository admin removes it on the host once nothing needs it. Bypass actors are global: an update never sends them, and a new group's ruleset is seeded as a new `ProtectPublic` would be. A new group's ruleset also starts from the rules of `ProtectPublic`, so rules the tool does not model (`required_signatures` and the like) follow the branches that leave it.

### Which rules get written

| Rule | Source | Notes |
| --- | --- | --- |
| `deletion` | always | every strategy protects against branch deletion |
| `non_fast_forward` | always | blocks force-push |
| `creation` | always | |
| `pull_request` | omitted when `policy.direct_push_to_protected` is `allowed` or `evidence` | the `pull_request` rule is what blocks a direct push. `evidence` maps to the host exactly like `allowed`: the gate that lets the push through is the pre-push evidence gate, not the host. A missing or null value reads as `forbidden` (PR flow), and `verify` reports the `<branch>.direct_push_to_protected` finding as a warning until the key is declared. Declaring either value while shipping the rule is the contradiction this tool exists to catch, unless that exact divergence is listed in `policy.accepted_divergences` (§2b): then the host's rule is carried forward as-is. |
| `pull_request.required_approving_review_count` | `policy.merge_mode`: `auto` → `0`; `human-approves` → `policy.require_pr_reviews` (at least `1`); `manual` → `policy.require_pr_reviews` (`null` → `0`) | see §2c |
| `pull_request.require_last_push_approval` | `human-approves` → `true`; `auto` and `manual` → `false` | in `human-approves` the agent cannot push after the approval |
| `pull_request.require_code_owner_review` | derived from whether a `CODEOWNERS` file exists | never declared, see §3 |
| `pull_request.allowed_merge_methods` | `decisions.feature_merge` | `merge-commit`→`[merge]`, `squash`→`[squash]`, `rebase-merge`→`[rebase]`. On `n/a` the host's current value is preserved, because a non-decision must not widen what the repo permits. |
| `required_status_checks` | managed, see §2c | contexts the contract names are written; host contexts the contract does not name are preserved |
| `required_signatures`, anything else | preserved from the existing ruleset | not derivable from `git_strategy`; dropping a guard the tool has no opinion about is a silent loosening |

### 2b. Accepted divergences: intended disagreement, formally declared

Sometimes both sides are right on purpose: a repo can declare `direct_push_to_protected: evidence` (the declared solo-main exception, how work actually lands: the admin credential is on the bypass list and pushes once the pre-push evidence gate passes) while the host keeps a `pull_request` rule (protecting every non-bypass contributor). The pair is a decision to record, and there is no drift to fix.

Declare it in `.agents/project.yaml`:

```yaml
git_strategy:
  policy:
    accepted_divergences:
      - field: main.direct_push_to_protected   # the verify finding's field, verbatim
        enforced: blocked (pull_request rule)  # what the host does (informational)
        accepted: 2026-08-21                   # when it was signed off
        reason: >
          Why both sides are intentionally different.
```

Effects:

- `verify` reports the matching finding under `ACCEPTED (n)` with its reason and exits 0. `--stamp` records `policy_source: accepted`, a distinct value (`verified` still means "host matches the yaml exactly").
- `verify` flags stale entries: an accepted divergence that no longer matches any drift is reported as a NOTE, so the list cannot accumulate dead exceptions.
- `apply` keeps the host's side only for an accepted `direct_push_to_protected`. It carries the host's `pull_request` rule forward verbatim instead of deriving its own, and `verify` then skips the approval comparison in `<branch>.merge_mode`. An accepted `merge_mode` or `required_checks` entry changes only what `verify` reports: `apply` still derives those settings from the yaml.

Acceptance is per field and needs a reason. It keeps the sign-off in the yaml, where `verify` reads it.


### 2c. Merge mode and required checks

`policy.merge_mode` decides who merges a PR into a protected branch and what the host must require for that to be safe. In `verify`, a missing or null value reads as `auto`, and the findings below are warnings until the key is declared. `apply` and `plan` derive an undeclared mode as `manual`: no `allow_auto_merge`, no managed required checks, and approvals from `policy.require_pr_reviews`. `apply` prints one line saying so; declaring `git_strategy.policy.merge_mode` opts in.

While the mode is undeclared, `verify` also keeps comparing `policy.require_pr_reviews` with the host's approvals (`<branch>.require_pr_reviews`). Once `auto` or `human-approves` is declared, the approval count belongs to `<branch>.merge_mode` and that comparison stops.

| Setting | `auto` | `human-approves` | `manual` |
| --- | --- | --- | --- |
| repo `allow_auto_merge` | `true` | `true` | unchanged |
| `pull_request.required_approving_review_count` | `0` | `policy.require_pr_reviews` (at least `1`) | `policy.require_pr_reviews` (`null` → `0`) |
| `pull_request.require_last_push_approval` | `false` | `true` | `false` |
| `required_status_checks` | managed | managed | preserved |

How the delivery presets map to GitHub ruleset PR settings (GitHub never lets a PR author approve their own pull request):

| Preset | Human placement | Require a pull request before merging | Required approvals | Require approval of the most recent reviewable push |
| --- | --- | --- | --- | --- |
| `continuous` | evidence only; the agent merges | on (`pull_request` rule present) | `0` | off (`require_last_push_approval: false`) |
| `semi-continuous` | stop before production for the owner's OK, then the agent merges | on (`pull_request` rule present) | `0` | off (`require_last_push_approval: false`) |
| `team-review` | other humans approve each pull request on GitHub | on (`pull_request` rule present) | `>= 1` | on (`require_last_push_approval: true`) |

Solo-main exception: `git:policy setup --preset continuous` offers the PR flow (`forbidden` + `merge_mode: auto`, required approvals `0`, last-push approval off) on single-branch repositories as well. A single-branch repository that deliberately opts in by declaring `direct_push_to_protected: evidence` omits the `pull_request` rule on the host and gates direct pushes with the local pre-push gate (`bun run edd gate`).

`required_status_checks` is derived only for `auto` and `human-approves`, and only when the branch is PR-gated or `policy.admin_bypass` is `true`. The contexts are `edd/evidence` plus every contract static check whose `where` includes `ci` (`evidence.static[].id`). Contexts already on the host that the contract does not name are kept. `strict_required_status_checks_policy` stays as the host has it and defaults to `false`.

The repo-settings patch writes `allow_auto_merge` only in the same call that sets `required_status_checks`. Auto-merge on a base that requires no check is the failure mode: `gh pr merge --auto` finds the PR immediately mergeable and merges it at once, red or not.

Each required check carries an `integration_id`. By default, `.github/workflows/edd-judge.yml` posts `edd/evidence` with standard GitHub Actions (`GITHUB_TOKEN`), so `apply` binds `edd/evidence` (and every other required check) to the GitHub Actions app's `integration_id`, read from the check runs on `branches.production` (the latest run posted with app slug `github-actions`). With no GitHub Actions run at all, `apply` refuses and says why. Teams that opt into dedicated GitHub App anti-forgery hardening (`docs/workflows/edd-github-app-hardening.md`) configure `EDD_APP_ID` (and `EDD_APP_CLIENT_ID`): `apply`, `setup` and `verify --merge` read `EDD_APP_ID` from the environment variable first, else from the repository Actions variable of the same name (the code holds no id). With `EDD_APP_ID` set, only an `edd/evidence` run posted by that app counts, and `verify --merge` refuses a base whose required `edd/evidence` is bound to any other app. When hardening is enabled, the two repository variables go together (`EDD_APP_CLIENT_ID` configures the hardened judge workflow, `EDD_APP_ID` tells `git:policy` which app to expect); when exactly one of them is set, `verify` reports the drift `judge_app.variables` and the judge says so in its log and its check output.

From the same check runs, `apply` also confirms that every required context has reported at least once. A required check that never reports blocks every merge, so when a context has no check run with its name, `apply` refuses before any write and lists the missing names.

`verify` adds three findings, all warnings while `merge_mode` is undeclared:

| Finding | Compares |
| --- | --- |
| `<branch>.merge_mode` | `allow_auto_merge`, approval count and last-push approval against the mode |
| `<branch>.required_checks` | required contexts and their `integration_id` against the contract |
| `repo.allowed_merge_methods` | the repo's `allow_*_merge` flags against `decisions.feature_merge` |

`verify --merge <base>` is the guard the PR flow calls before every merge. It allows `gh pr merge --auto` only where `<base>` requires `edd/evidence` with an `integration_id` (standard GitHub Actions by default, or the opt-in GitHub App when `EDD_APP_ID` is configured), and the agent's own merge only where every contract check is green on the head. It reads the `merge_mode` of `<base>` from the contract on the default branch (`origin/HEAD`, else `origin/<production>`, else `origin/<base>`), where the evidence verifier reads it: `manual` always exits 1, and `human-approves` also needs an approval of the last push or of the head commit. An unreachable host fails it too, because a missing answer must not enable a merge.

### 2d. Migrating an existing repo

`migrate` rewrites only `git_strategy.policy`, in place. It does not touch the host and it is a dry run until `--yes`. The updater does not edit `.agents/project.yaml`, so this is the one path that moves an existing repo.

| Current declaration | Becomes | Why |
| --- | --- | --- |
| no `git_strategy` block, or no `strategy` | nothing: the `setup` verdict, exit 1 | there is no policy line to rewrite; run Strategy Setup first |
| `direct_push_to_protected` missing or null | unchanged; `merge_mode: auto` is offered if undeclared, else `none` | it reads as `forbidden` (PR flow) |
| `meta.strategy_source: inherited` | `forbidden` + `merge_mode: auto` | nobody chose, so it moves to the default PR flow; the solo-main exception (`evidence`) is a deliberate opt-in |
| `allowed` | `evidence` + `merge_mode: auto` | same no-ask push, plus the gate |
| `confirm` (chosen) | unchanged; a one-line offer to move to `evidence` | never change the meaning of a value a team chose |
| `forbidden` | unchanged; `merge_mode: auto` is offered | auto-merge changes who merges, so ask |

A rewrite to `evidence` needs the evidence gate, `bun run edd`: its script file under `scripts/` and the `edd` key in `package.json`. While either is missing, a rewrite to `evidence` (`allowed`) gets the `blocked` verdict instead, and its note names what is missing. The dry run prints that verdict and exits 0. `--yes` writes nothing and exits 1. The `confirm` offer also says the gate is missing.


## 3. What this does not manage, on purpose

`bypass_actors`: real bypass entries need GitHub actor IDs (an org-admin role, specific user IDs). That is organisation identity, not project configuration, so it does not belong in a versioned per-project file that gets copied between repos. `verify` reports the bypass list; `apply` omits the field on update so the host keeps whatever is configured, and seeds an org-admin entry only when creating a ruleset from scratch on a project that declared `admin_bypass: true`.

`CODEOWNERS`: the tool derives `require_code_owner_review` from whether the file exists rather than reading it from yaml. Turning that flag on without the file produces a requirement nobody outside the bypass list can satisfy. The merge is refused and the only way through is a bypass, which is worse than no rule. `verify` reports that combination as drift with a named remedy.

Organisation-level rulesets: org-level rulesets may be unavailable on the repo's plan (`GET /orgs/{org}/rulesets` answers `403` there), so the unit of configuration here is the repository. A team that later gets org rulesets should treat this tool as the per-repo layer beneath them.

Classic branch protection: `verify` reads it, because a `404` on `branches/{b}/protection` means "not configured through that mechanism", never "unprotected". `apply` does not write it, because mixing both mechanisms on one branch produces a union nobody can reason about. Where classic protection is configured, `verify` compares its `enforce_admins` with `policy.admin_bypass` as `<branch>.enforce_admins` (`enforce_admins: false` is the admin bypass), so a classic-only repo can accept that divergence like any other field.


## 4. The loosening guard

`apply` refuses, unless `--allow-loosening` is passed, any change that:

- removes a `deletion`, `non_fast_forward`, or `required_signatures` rule;
- removes the `pull_request` rule entirely (direct pushes become possible);
- lowers `required_approving_review_count`, including the move from `human-approves` to `auto`;
- removes a required status check, or a context from `required_status_checks`;
- turns off `require_last_push_approval`;
- turns off `require_code_owner_review`;
- permits a merge method the ruleset forbids;
- turns on a repo merge setting (`allow_merge_commit`, `allow_squash_merge`, `allow_rebase_merge`) that is off on the repo now;
- moves a branch out of a ruleset to a group whose rules are lighter than the rules the host enforces on it before the apply (needs `--narrow-refs` as well, §2);
- lowers the rules of a ruleset that also covers refs no protected branch names (the carried refs below), since those refs are compared nowhere else;
- stops covering a ref the host ruleset includes (`conditions.ref_name.include`) and `git_strategy.protected` does not list. By default `apply` keeps those refs and sends the union of the host list and the declared branches; only `--narrow-refs` drops them, and that drop is this loosening. `verify` names the extra refs as a NOTE.

A tool that can silently open `main` is a worse problem than the drift it fixes. Some of these changes are legitimate (turning off an unsatisfiable code-owner requirement, for instance), so the flag exists, and each one has to be asked for.


## 5. When to run which

`verify` on the first push, PR or merge intent of a session. This is Step 1b, executable. It is read-only and cheap. `--stamp` records the reconciliation so later operations know how far the yaml can be trusted.

`apply` right after Strategy Setup, and after any deliberate change to `git_strategy.policy`. Always read the dry run before passing `--yes`.

`verify` also runs automatically inside `bun run repo:check`, so unaccepted drift fails that run. No git hook invokes it. An unreachable host warns and exits 0 there (§1).

Read a `verify` failure before running `apply`. Drift has three resolutions and only one of them changes the host: the yaml may be the wrong side, or the divergence may be intended, in which case record it in `git_strategy.policy.accepted_divergences` (§2b) with a reason, and summarize the WHY in the project's own `.agents/instructions/agent-project.md` → `## Git Strategy (this repository)` if it needs prose context.

`apply --yes` writes to the host, an outward action. Writing host protection is a human gate (`.agents/skills/edd/references/human-gates.md`): with a person present, show the dry run and get a yes. A supervised worker sends the question, with the dry run, to its launcher. A routine runs `verify` and the dry run, then stops and reports unless the delegating brief names the `apply`; `--allow-loosening` always needs a person or a brief that names it (`agentic-qa-core/references/decision-protocol.md`).


## 6. Worked example: the drift this tool was built from

The boilerplate declared, and the host enforced:

```
require_pr_reviews:         declared 0        enforced 1
direct_push_to_protected:   declared allowed  enforced blocked (pull_request rule)
require_code_owner_review:  n/a               enforced true, with no CODEOWNERS anywhere
```

The first was fixed in the yaml (the host was right). The second is INTENDED on both sides and was later formalized as an accepted divergence (§2b): the declared push value (then `allowed`) described how work lands via the bypass list, the host rule protects everyone else. The third was fixed on the host: with no `CODEOWNERS` file the requirement was unsatisfiable, so every merge had to bypass the ruleset. With no flag, `apply` refused the change until `--allow-loosening` was passed, printed the payload first, preserved `required_signatures` and the `[merge]`-only method list, and left the bypass list untouched.
