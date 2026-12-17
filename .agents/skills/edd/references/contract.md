# The evidence contract

The contract says which checks a delivery needs, how deep the agentic part goes and where each check runs. It lives in the `evidence:` block of `.agents/project.yaml`, next to the push and merge policy in `git_strategy.policy`. Values live only in that file; the keys are documented in the project's schema file beside it. On a pull request, the CI verifier (`bun run edd verify --ci`, running code from the default branch under `pull_request_target`) decides whether `pull_request.base.ref` is protected from the trusted default-branch contract: when protected there, it reads the contract and `.agents/edd/allowed_signers` from `pull_request.base.sha`, so a PR targeting an integration branch uses that branch's contract and cannot weaken the contract that judges it; when not protected there, it judges the PR by the default-branch contract and `allowed_signers`. `bun run edd plan`, `attest`, local `verify` and `render` measure the change against the branch it targets (the base of its open pull request, else its upstream, else `git_strategy.branches.integration`, else production; `--base` overrides, and `edd plan` prints the base it used) and follow the same protected-base rule. On a push (`edd gate` and CI push), protection is decided from the default-branch contract and a protected branch with a known previous tip is judged by its own previous tip (else the default branch). On a promotion (`verify --promote`, `plan --promote`, `promote`, and CI promotion), range topology and branch policy come from the default-branch contract, while each verified hop is judged by the contract and `allowed_signers` at its own base commit so a contract change that landed on integration with separate-tester evidence can be promoted.

## Core contract and the depth preset

A contract has one of two shapes, and the reader detects which from the keys the `evidence:` block declares; there is no key that names the shape.

- **Core**: the block declares `tests` (or `app`, `gate_paths`). Each test is a `test-run` check asked at depth `standard`, with a tester other than the author, when the change touches its `paths`. A change that touches no test or app path needs the static checks only, so `bun run edd doctor` warns about source files no path covers (`core-coverage`). A change to a gate path that no test covers asks every test. The gate keys are the fixed list in the gate script; core has no key that adds one.
- **Depth preset**: the block declares the older keys `agentic`, `depth` or `human`. It reads them exactly as before, levels `none < light < standard < deep` included, so the contract's digest does not change. Everything under "Keys" and "Depth" below describes this shape.

A block that mixes core keys with depth preset keys, a core block with `promote` or any key outside the table below, and an empty block are contract errors. A block with neither (only `static`, say) reads as the depth preset, as it always has.

| Core key | Holds | Notes |
|---|---|---|
| `evidence.include`, `evidence.record`, `evidence.review` | as in "Keys" below | under core, a fragment may add `static`, `tests` and `app`; one that carries `agentic`, `depth` or `human` is a contract error |
| `evidence.static` | `{id, cmd, where}` rows | `where` missing means `pre-push` and `ci` (the depth preset keeps an empty list there) |
| `evidence.tests` | `{id, cmd, paths, envs, tool, allow_empty, ci_env}` rows | at least one; `cmd` and `paths` required; `envs` defaults to `[local]`; `allow_empty` and `ci_env` as for an agentic check; `kind`, `min_depth` and `stage` are depth preset keys and an error here |
| `evidence.app` | `{id, kind, tool, envs, paths, cmd, ci_env}` rows | evidence a test run cannot give (`screenshots`, `api-calls`); asked at `standard` when the change touches `paths` (required); never `test-run` (declare it under `tests`) and no `allow_empty`. A test file that a test routes still asks that test instead (gotcha 7) |
| `evidence.gate_paths` | the gate paths | absent: `CORE_GATE_PATHS` in the gate script, which is `DEFAULT_GATE_PATHS` plus the dependency manifests, lockfiles and package-manager configs (`DEPENDENCY_GATE_PATHS`), so a dependency bump with no test covering it asks every test; the depth preset's `human.paths` default stays `DEFAULT_GATE_PATHS`. A change to one is marked in the record and, when no test covers it, asks every test |
| `evidence.github_environments` | as in "Keys" below | turns on the `deployments` extra |

Extras are off until their key is declared. `bun run edd plan` and `bun run edd doctor` (`contract-shape`) print the shape and the extras it turns on:

| Extra | Turned on by | Adds |
|---|---|---|
| `depth` | the depth preset keys | the four depth levels, `min_depth`, `depth.rules`, custom `human.keys` |
| `app-evidence` | `evidence.app`, or a non-`test-run` kind in `agentic` | screenshots, api-calls, smoke and review kinds |
| `promote-tiers` | `evidence.promote` (depth preset only) | bounded and critical tiers, `stage`, regression and smoke checks |
| `deployments` | `evidence.github_environments` | the env to GitHub environment map for promotion checks |
| `review-bot` | a non-null `evidence.review.bot` | bot review rounds up to `max_rounds` |
| `branch-policy` | `git_strategy.branch_policy` | per-branch push, merge and promotion policy |
| `delivery` | `git_strategy.delivery` | the delivery preset record |
| `host-divergences` | `git_strategy.policy.accepted_divergences` or `admin_bypass: true` | accepted drift between the contract and the host |
| `host-rulesets` | running `bun run git:policy apply` (setup asks before it applies) | the host rulesets, required checks and Actions policy |

What setup ships. `bun run git:policy setup` on a project whose strategy nobody chose yet writes the core contract in place of an `evidence` block nobody chose (missing, or still the template's as `.agents/project.schema.yaml` ships it): every static check of the block it replaces (the template's, `where` included; with no block, the `package.json` scripts, where a `test` script counts as `unit` unless it is npm's placeholder or runs Playwright, Cypress or an e2e script, itself or through another script), and one `bun test` over every tracked folder that holds source files, the usual app folders (`app`, `src`, `components`, `lib`, `pages`, `server`, `tests`), the root source files and, only when `stack.database.provider` is `supabase`, `middleware.ts` and `supabase/migrations/**` (gate paths stay with their own rule). A Playwright test-run check in the template becomes a second test. A declared or edited contract is never rewritten. Each delivery preset adds its extras: `continuous` adds `delivery`, plus `branch-policy` when an integration branch exists; `custom` adds none. `promote-tiers` and `deployments` are never a default: `--extras promote-tiers,deployments` (the installer's `INSTALL_EXTRAS`) asks for them. `promote-tiers` writes the starter promote block on a repository with an integration branch and keeps the depth preset; `deployments` prints how to map `evidence.github_environments` and writes no mapping. Setup's own list, with how each extra turns on, is `EXTRA_PRESETS` in the setup script.

The shape and the extras are read beside the contract, never inside it: they are not part of `contract_digest`, and the record carries the shape as `contract.shape`.

## Keys

The depth preset's keys, and the keys both shapes share:

| Key | Holds | Notes |
|---|---|---|
| `evidence.include` | skills whose `evidence.yaml` fragment adds checks | merged in list order, then the project's own lists; the same `id` twice keeps the project's |
| `evidence.static` | `{id, cmd, where}` rows | `where` is `pre-push`, `ci` or both. Commands come from `package.json`, never invented. The gate runs the `pre-push` ones side by side, so no check may need another check's output. Keep `pre-push` for light checks (format, lint): no heavy check (a test suite, a type check of the whole repo) runs on a person's machine, so those take `where: [ci]`, as the shipped defaults do |
| `evidence.agentic` | `{id, kind, tool, envs, min_depth, paths, cmd, stage, allow_empty, ci_env, from_static}` rows | `kind` names the artifact the check must leave (`screenshots`, `exploratory`, `test-run`, `api-calls`). `paths` (optional globs) makes the check required only when the change touches one. A `test-run` check leaves a JUnit XML or Playwright JSON report of the changed tests: at least one test, none failing. `allow_empty` (optional, `test-run` only, default `false`): when `true`, a report with zero tests and none failing is an explicit result, and `bun run edd attest --verdict pass` records it as `no tests found by <cmd>`; set it only on a check that may rightly find nothing, since it lets that check pass with no test run. `cmd` (optional) is the command the tester runs, so two testers run the same thing; `bun run edd plan` prints it with `{out}` (the check's artifact folder), `{env}` and `{changed}` (the changed test files under `paths` that no depth rule puts at `none`) filled. A `test-run` check without one leaves the suite to the tester. `stage` (optional) lists where the check can be required: `change` (the default: a change's own evidence), `promote` (on the exact candidate of a promotion), `post-deploy` (on the deployment after a promotion merge); a check whose stage leaves out `change` never counts for a change, nor covers a depth. `envs` names the environment a check runs against, not the machine. `local` means the localhost of the session where the branch lives. When that session is a cloud session or VM, `local` checks run there. See `SKILL.md` for where they run. `ci_env` (optional) names one of the check's `envs` other than `local`: EDD Run then executes the check in CI against that deployed environment, at every depth, and never against `local`. Without it a check is CI-runnable on `local` only, and a deployed env needs a signed evidence commit. The deployed envs CI reaches, the GitHub environment each binds and the secret and variable names it passes (for staging: the secrets `STAGING_USER_EMAIL` and `STAGING_USER_PASSWORD`, the variables `STAGING_BASE_URL` and `STAGING_API_URL`, the job failing closed when either variable is empty) are set in `.github/workflows/edd-run.yml` (its Staging job) and mirrored by `CI_DEPLOYED_ENVS` in `scripts/lib/edd/run-evidence.ts`; the values live only in that GitHub environment. A pull request from a fork gets no secrets, so its run of such a check fails closed. `from_static` (optional, a `test-run` check with `envs: [local]`, no `ci_env` and no `{changed}` in its `cmd`) names a static check whose `where` includes `ci` and whose `cmd` writes `{out}/junit.xml`: EDD Run does not run the agentic check, and the judge reads that static check's junit from the run of `.github/workflows/contract-checks.yml` with the same head sha, head branch and event, pinned by workflow path, run id, head sha, head branch, event, the judged base and the conclusion of the job named by the id (`record-and-signature.md`, CI run evidence). Use it only when the static check runs the same suite or a superset of it on the same code; on a pull request `contract-checks.yml` tests GitHub's merge of the head into the base, not the head. The contract refuses a `from_static` that breaks one of these rules. A project that keeps `ci_env` must create that GitHub environment with those secrets and variables before its first PR touching the check's `paths` (`INSTALLER.md`, Git strategy and GitHub configuration); a project that will not removes `ci_env` from the check. The artifacts of a public repository are public and masking does not reach them: the Staging job strips `<system-out>` and `<system-err>` from its junit and refuses to upload a part in which any file holds the staging password |
| `evidence.promote` | `{regression_at, unmatched, labels, regression, smoke}` | optional; absent, no risk tier is computed and nothing else changes. `bun run edd plan --promote <source> <target>` prints the tier of the range target..candidate: `critical` when its depth reaches `regression_at` (default `deep`), when a file no depth rule matches is in it under `unmatched: regression` (the default; `default` gives such a file `depth.default`), when a pull request whose merge or head commit is in it carries one of `labels` (read from the repository's pull request list, not the search index, and matched without regard to case; a pull request counts when its merge commit, its head or one of its commits is in the range; a list of 1000 or more, more than 50 labelled pull requests or one with 250 commits or more counts as unreadable; a candidate inside a rebase-merged pull request is not recognised), or when those labels cannot be read; else `bounded`. Before the merge, on the candidate (a check that names an env other than `local` runs only against a successful GitHub deployment of the candidate in that env, see Promotion checks in CI): the required checks, the composed evidence (`verify --promote`), the pertinent checks (stage `promote` only, at the range's depth and paths: a `change` check such as screenshots stays on the pull request into the source branch) and, when critical, the `regression` checks (`test-run`, stage `promote`). After the deploy: the `smoke` checks (stage `post-deploy`). Both lists must name at least one check. `--deployment <sha>` checks that a deployment runs the candidate |
| `evidence.github_environments` | `{<env>: <GitHub environment>}` | optional; maps a contract env name to the GitHub Deployments environment a promotion check looks in. An env it does not name keeps its own name; names match exactly, case included. `local` cannot be mapped; a key no agentic check names is a warning |
| `evidence.depth.default` | depth of a file no rule matches | |
| `evidence.depth.rules` | `{paths, depth}` rows | the first matching rule decides a file's depth |
| `evidence.human.paths`, `evidence.human.keys` | paths and `project.yaml` keys that make up the gate itself | a match sets `touches_gate` in the record and adds one line to the PR's evidence block. Like any change, a contract or gate change passes only with normal signed evidence from a separate tester session at depth `standard` or deeper, bound to the diff by patch id (see "What counts as a change to the gate") |
| `evidence.review.bot` | login of a review bot whose findings must be resolved before merge | `null` when there is none |
| `evidence.review.max_rounds` | how many fix rounds the agent runs against the bot | after the cap the finding goes to a person (`human-gates.md`) |
| `evidence.record.artifact_retention_days` | how long local artifacts stay after merge | records themselves are never pruned |
| `git_strategy.policy.direct_push_to_protected` | `forbidden`, `confirm`, `allowed` or `evidence` | `flows.md` |
| `git_strategy.policy.merge_mode` | `auto`, `human-approves` or `manual` | `flows.md` |
| `git_strategy.branch_policy.<branch>` | the policy keys of one protected branch, read over `git_strategy.policy` | the pre-push gate and the CI push check read `direct_push_to_protected` of the pushed branch, `git:policy verify --merge <base>` reads `merge_mode` of the base, and `git:policy plan`, `apply` and `verify` manage one ruleset per group of branches with the same policy; a branch the map does not name keeps `git_strategy.policy`. A pull request is verified whatever its base's policy. A malformed map refuses the push and fails verification, never falling back to the default. `bun run edd verify --promote <source> <target>` reads `feeds` and `promote_method` from the default-branch contract to verify a promotion: every merge commit and direct push the candidate holds over the target needs its own valid evidence, each hop judged by the contract and `allowed_signers` at its own base commit (a merged pull request's hop also passes, with no evidence commit, when the latest `edd/evidence` check run from the judge's configured identity — standard GitHub Actions by default, or the opt-in GitHub App if hardened — on its head succeeded and its output names the branch the hop merges into as its base ref, the hop's patch id and its base contract's digest; the expected app id is read as `edd promote` reads it, and an unknown app id or unreadable check runs refuse the hop) once all prior hops have passed (falling back to the default-branch contract after any failed hop); `bun run edd verify --ci` applies the same per-hop verification to a promotion pull request (same repository, head the integration branch, base the production branch) and to the merge commit that lands one on production (`record-and-signature.md`); `verify --promote` and `plan --promote` refuse when that default branch is not a protected branch of its own contract. `promote_method: ff-only` is a contract error on the branch that feeds production, declared or inherited from `git_strategy.decisions.promote_method`: the hop into production goes by pull request with a merge commit |

Promotion checks in CI. `bun run edd promote` merges only when every check id the tier requires (the pertinent checks and, on a critical tier, the `evidence.promote` regression checks) has a successful GitHub Actions check run on the candidate, the promotion pull request's head. So each of those ids needs a CI job named after it that runs on that pull request. The shipped `.github/workflows/edd-promotion.yml` does this: on a pull request whose body carries the `<!-- edd:promotion` marker, it reads the ids from `bun run edd plan --promote` and runs each check's `cmd` in a job named by the id. A check without a `cmd` fails there, so give it one or post that id from your own job. A check whose `envs` name an environment other than `local` runs against a deployment, never against the runner: first `bun run edd deployment <id> <candidate>` reads the GitHub Deployments of each such env, in declared order, for one whose sha is the candidate and whose latest status is `success`. None, or the deployments cannot be read: the check fails with that reason (deploy the candidate there, or declare the check's `envs` as `[local]` when it does not need a deployment). Found: `{env}` is that env and `{url}` (and `EDD_DEPLOYMENT_URL`) its `environment_url`. A check whose `envs` are only `local` runs on the runner. The deployment's environment name must equal the env name in the contract, unless `evidence.github_environments` maps it (Vercel: `{ staging: Preview, production: Production }`); the lookup then uses the mapped name and its messages show both. When it writes the starter promote block, `bun run git:policy setup` warns that promotion stays blocked until the candidate has a successful deployment in `staging` or its mapped environment. The promotion pull request must be opened with a credential whose events start workflows (not `GITHUB_TOKEN`). `bun run git:policy setup --extras promote-tiers` writes a starter block on a repository with an integration branch under the depth preset: `promote-regression` (stage `promote`, the contract's `unit` command) and `promote-smoke` (stage `post-deploy`, no command; smoke is not required on the candidate).

A missing `evidence:` block does not mean "no gate". The gate falls back to the static checks whose `package.json` scripts exist and to depth `none`, so a fresh project has a working gate before it declares anything. The exact fallback is the gate script's, read it there.

## Depth

The gate computes depth from the files the change touches (`git diff --name-only <base>...<head>`). Each file takes the depth of the first rule that matches it, else the default, and the change takes the highest. The order is `none < light < standard < deep`.

| Depth | Agentic requirement |
|---|---|
| `none` | static checks only |
| `light` | screenshots on one environment: `attest` needs at least one, and the tester covers every top-level page or view the app exposes |
| `standard` | every agentic check with `min_depth` up to `standard`, run against the change's acceptance criteria |
| `deep` | `standard`, plus the flows next to the touched ones (the smoke of the touched modules), on every environment the check lists |

The paths in `evidence.human.paths` (the gate itself) need a rule of their own placed before any rule that would give them `none`, so a change that replaces the verifier or the signers still carries evidence.

A depth above `none` must ask for at least one agentic check. In a declared contract, every glob of a rule at `light` or deeper needs a check whose `min_depth` is at most that depth and whose `paths` are absent, name the same glob, or hold a `<dir>/**` glob whose directory contains it (`tests/**` covers `tests/fixtures/**`, `api/*` does not cover `api/**`), and a default above `none` needs such a check with no `paths`. A contract that breaks this is a contract error: `bun run edd check` reports it and the gate refuses, so a path cannot take a depth and still pass with no evidence. Give the path a check of its own or set its depth to `none`.

After a sync, `bun run edd contract` loads the working-tree `.agents/project.yaml` and names the first rule the synced loader rejects; the updater runs it and warns, because `.agents/project.yaml` is frozen and a tightened loader can reject a block that was valid before.

Run `bun run edd doctor` to check a contract before delivering: `tests-found` catches `test-run` commands that find zero tests without `allow_empty`, `test-files-uncovered` warns when a non-`test-run` check (one with `paths` that match, or one with no `paths`) would still be asked for test files that no `test-run` check routes, at a depth that asks it, and names the paths to add with each file's own suffix, `contract-shape` names the shape and its extras, `core-coverage` (core only) warns about source files no test or app path covers, `tests-outside-ci` warns when test files are missed by `ci` static checks, and `pr-flow` reports explicit `evidence` as the declared solo-main exception and fails on `allowed`. For `tests-outside-ci`, "runs in CI" means a `push` or `pull_request` workflow or `ci` static check reaches those tests (ignoring `if:`, `continue-on-error` and path filters), not that the check is required.

## What counts as a change to the gate

A change to a gate key takes depth `standard` or deeper on every path: the pre-push gate, the PR check and the CI push check. The verifier compares the key at the fork point of the change with the key at its head. These are gate keys:

- the keys that decide which branch is protected and which policy applies: `evidence`, `git_strategy.strategy`, `git_strategy.branches`, `git_strategy.protected`, `git_strategy.policy`, the per-branch map `git_strategy.branch_policy`, the `git_strategy.delivery` block and `git_strategy.decisions.promote_method` (the default promotion method of every branch in the map). They count whatever `evidence.human.keys` lists, and that list can only add keys. A malformed map or delivery block (an unknown key or value, a `feeds` chain with a cycle, a branch that feeds an unprotected or unknown branch, two branches feeding one branch, a chain that does not end at `git_strategy.branches.production`) is a contract error that names the key;
- the resolved contract: a change that leaves the `evidence:` block alone but changes what the contract resolves to (an included fragment, the shipped default set a project with no block gets from `package.json`);
- each `package.json` script a static `cmd` of the base contract reaches, followed from script to script and reported as `package.json scripts.<name>`. The verifier splits each command at `;`, `&&`, `||`, `|` and newlines, drops leading `NAME=value` and `env`, reads inside `sh -c`, `bash -c` and `zsh -c`, strips quotes, and skips flags on both sides of `run`. It reads a script name from `bun run <name>`, `bun <name>` (so `types:check` running `bun check` makes a `check` script a gate key), `npm run <name>` and `npm test`, `pnpm [run] <name>` and `yarn [run] <name>`. `bun x` and `bunx` run a package binary, not a script, so they reach nothing;
- the `prettier` and `eslintConfig` keys of every `package.json` or `package.yaml` the change touches, at any level, reported as `<path> prettier` or `<path> eslintConfig`: prettier reads the nearest such key ahead of `.prettierrc`;
- the whole `scripts` block of `package.json`, when a reached command runs a script whose name it cannot read: a runner or a name built from a variable or a command substitution (`$npm_execpath run <name>`, `bun run $NAME`), or when the reach passes the verifier's cap on reached names. Any change to any script is then a gate key, reported as `package.json scripts (a reached script runs a script whose name cannot be read)`.

The following reads the text of `package.json` scripts and nothing else. It also watches a name Bun resolves to a built-in (`bun test`) or to a file as a script name.

The configuration files of the lint, type and format tools are gate paths of their own, in any directory, because eslint and prettier read the config nearest to each file: the eslint config and the KATA eslint plugin, `tsconfig*.json`, the prettier config, `.prettierignore` and `.editorconfig` (prettier reads it), `bunfig.toml` and the oxlint config. The shipped contract lists them in `evidence.human.paths` and in its first depth rule, so a change to one takes depth `standard`. A file one of those configs reaches inside the repository, through `extends` (a tsconfig, an oxlint config) or a relative import (an eslint config), followed from file to file, takes the depth and the checks of the config that reaches it; a package in `node_modules` stays ordinary code.

The owner decided where this stops: `bun.lock`, `node_modules/`, the `dependencies` and `devDependencies` of `package.json`, and the script files a static check executes (`scripts/*.ts`, at any level) stay ordinary code, at the depth their paths take. So does the root `.gitignore`, which the shipped eslint config reads: it changes for many other reasons, so it is not a gate path, and a limit follows in plain words: an ignore entry can take a file out of lint at depth `none`. The reason is that the gate catches mistakes and drift, not a deliberate weakening. With `depth.default: none` and no rule for those paths, such a change needs no agentic evidence, and the static checks run on the pushed tree with it in place.

In EDD the evidence approves, not who approves: each session acts as one independent human, and a separate tester session's irrefutable evidence approves the change with no approval label, GitHub review, approver identity, or extra account. Delivery presets place the human (`continuous`: evidence only, agent merges; `semi-continuous`: stop before production for the owner's OK, then the agent merges; `team-review`: other humans approve each PR on GitHub). A contract or gate change (data or executable) therefore follows the same rule on pull requests, pushes, and promotions: it passes only with normal signed evidence from a separate tester session (`verdict_by` differing from the author's `Session:` trailer at depth `standard` or deeper), bound to the diff by patch id.

A gate change never passes with zero agentic evidence. When no agentic check of the base contract covers a changed gate path or gate key (a key counts as its file: `.agents/project.yaml`, or the `package.json` or `package.yaml` it sits in), every agentic check the base contract declares applies to the change, at depth `standard` or deeper. When the base contract declares no agentic check at all, the gate asks for the built-in `gate-review` check instead: artifacts under `gate-review/<env>/` with a `verdict.json` from a tester other than the author session, in a signed evidence commit. A project with a thin contract can therefore still land the change that repairs it.

The shipped contract scopes a `test-run` check to the gate paths, `.agents/project.yaml` and `package.json`, so a change to the gate asks for a report of the gate's own test suites as its agentic evidence, and its `cmd` names those suites. A test in `scripts/lib/edd` fails when a gate path of the shipped contract, or of this repo's, would require no agentic check.

The agent may raise depth for one delivery with `--depth` when it judges the change riskier than its paths say. It never lowers it. A rule that sets the wrong depth is fixed in the contract, in its own change, so the reader sees the correction.

## Skill fragments

A workflow skill that knows its own risk ships an `evidence.yaml` with the same `static`, `agentic` and `depth.rules` shape (under a core contract: `static`, `tests` and `app`). The project opts in by naming the skill in `evidence.include`. A fragment can only add checks or rules; the project's own list wins on a clash.

## Two shapes of contract

These are examples of shape, not this project's values. A repository of application code and a repository of test code differ in what their agentic checks exercise, not in how the contract works.

```yaml
# A core contract
evidence:
  static:
    - { id: lint, cmd: bun run lint:check }
    - { id: unit, cmd: bun run test }
  tests:
    - { id: unit-run, cmd: 'bun test ./src ./tests --reporter=junit --reporter-outfile={out}/junit.xml', paths: ['src/**', 'tests/**'] }
  app:
    - { id: app-screens, kind: screenshots, tool: playwright-cli, paths: ['src/app/**', '**/*.css'] }

# A web application
evidence:
  include: [<the repo's development skill>]
  static:
    - { id: lint, cmd: bun run lint:check, where: [pre-push, ci] }
    - { id: types, cmd: bun run types:check, where: [ci] }
    - { id: unit, cmd: bun run test, where: [ci] }
  agentic:
    - { id: app-screens, kind: screenshots, tool: playwright-cli, envs: [local], min_depth: light }
    - { id: api-contract, kind: api-calls, tool: openapi, envs: [local], min_depth: standard }
  depth:
    default: standard
    rules:
      - { paths: ['.github/workflows/**', '.husky/**', '.agents/edd/**'], depth: standard }
      - { paths: ['**/*.md', 'docs/**'], depth: none }
      - { paths: ['**/*.css', 'styles/**'], depth: light }
      - { paths: ['db/migrations/**', 'middleware.ts'], depth: deep }

# A test-automation repository
evidence:
  include: [<the repo's test-writing skill>, <the repo's manual-testing skill>]
  static:
    - { id: lint, cmd: bun run lint:check, where: [pre-push, ci] }
    - { id: unit, cmd: bun test, where: [ci] }
  agentic:
    - { id: changed-specs, kind: test-run, tool: playwright, envs: [local, staging], min_depth: standard }
  depth:
    default: none
    rules:
      - { paths: ['.github/workflows/**', '.husky/**', '.agents/edd/**'], depth: standard }
      - { paths: ['tests/**'], depth: standard }
      - { paths: ['tests/fixtures/**', 'playwright.config.ts'], depth: deep }
```
