# Optional Enterprise Hardening: Dedicated GitHub App for EDD Judge

> **Optional opt-in guide.** The default EDD baseline runs purely on standard GitHub Actions with the built-in `GITHUB_TOKEN` and a simple Branch Ruleset requiring `edd/evidence`. You do **not** need a GitHub App, custom secrets, or an `edd-judge` environment to use EDD or any of the three delivery presets (`continuous`, `semi-continuous`, `team-review`).

## When to opt in

With standard GitHub Actions (`GITHUB_TOKEN`), `edd-judge.yml` posts `edd/evidence` as the `github-actions` app. Because any workflow committed in a same-repository pull request also runs under `github-actions`, a malicious contributor with push access to a branch could theoretically add a workflow that posts a check run named `edd/evidence`.

For most repositories and teams, standard GitHub Actions plus `team-review` or `semi-continuous` (or trusted contributors under `continuous`) is the right simplicity balance. Opt into a dedicated GitHub App only when your threat model requires cryptographic separation between the check-posting identity and `github-actions`.

## What this hardening adds (and what it does not)

- **Adds**: `edd/evidence` is posted by a dedicated GitHub App whose private key lives in a protected `edd-judge` GitHub Environment restricted to the default branch. The Branch Ruleset pins `edd/evidence` to that App's `integration_id`, so no pull-request workflow can imitate it.
- **Does not add**: Protection against a pull request forging its own test output (JUnit XML) during `edd-run.yml`, or against someone who already has direct push or admin bypass on the default branch.

## Setup steps

### 1. Create and install a GitHub App

Create a GitHub App in your organization or personal account with:

- **Permissions**: Repository `Checks: Read and write` (no other write permissions needed).
- **Webhooks**: Disabled.
- **Private key**: Generate and download a `.pem` private key.
- **Install** the App on the target repository (or organization).

Note the App's **App ID** (numeric) and **Client ID** (`Iv...`).

### 2. Create the protected `edd-judge` environment

In your repository settings under **Environments**:

1. Create an environment named `edd-judge`.
2. Under **Deployment branches and tags**, restrict deployments to **Selected branches** and add only your default branch (for example `main`).
3. Add the environment secret `EDD_APP_PRIVATE_KEY` containing the App's `.pem` private key.

### 3. Add repository variables

In **Settings → Secrets and variables → Actions → Variables**:

- `EDD_APP_CLIENT_ID`: the App's Client ID.
- `EDD_APP_ID`: the App's numeric App ID.

### 4. Customize `.github/workflows/edd-judge.yml` and protect it from `bun sync`

1. Add `.github/workflows/edd-judge.yml` to `updater.protected_paths` in `.agents/project.yaml` so `bun sync` keeps your hardened workflow.
2. In `.github/workflows/edd-judge.yml`, on the `Judge` job:
   - Add `environment: edd-judge`.
   - Remove `checks: write` from `permissions:`.
   - Add a first step using a pinned `actions/create-github-app-token` action:

```yaml
- name: Mint the judge's GitHub App token
  id: app
  uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc # v3.4.0
  with:
    client-id: ${{ vars.EDD_APP_CLIENT_ID }}
    private-key: ${{ secrets.EDD_APP_PRIVATE_KEY }}
    repositories: ${{ github.event.repository.name }}
    permission-checks: write
```

   - In the `Judge the run` step, replace `EDD_CHECK_TOKEN`, `EDD_JUDGE_IDENTITY`, and add `EDD_APP_ID` / `EDD_APP_CLIENT_ID`:

```yaml
env:
  GH_TOKEN: ${{ github.token }}
  EDD_CHECK_TOKEN: ${{ steps.app.outputs.token }}
  EDD_JUDGE_IDENTITY: app
  EDD_APP_ID: ${{ vars.EDD_APP_ID }}
  EDD_APP_CLIENT_ID: ${{ vars.EDD_APP_CLIENT_ID }}
  EDD_JUDGE_DONE: ${{ runner.temp }}/edd-judge-done
```

   - In the `Fail the check when the judge did not finish` step, set `GH_TOKEN: ${{ steps.app.outputs.token || github.token }}`.

### 5. Re-apply the Branch Ruleset

Once the hardened workflow is on the default branch and has posted `edd/evidence` on a pull request head, run:

```bash
bun run git:policy apply --yes
```

`git:policy` detects `EDD_APP_ID` from the repository variables and pins `edd/evidence` in the Branch Ruleset to your GitHub App's `integration_id`.
