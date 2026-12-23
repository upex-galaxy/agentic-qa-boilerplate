# CI and operations

## The workflow

`.github/workflows/capability-data-quality.yml` is opt-in and separate from the EDD staging job.

| Job | Trigger | Database credential | Repository write | Does |
|---|---|---|---|---|
| `selftest` | Manual (run it before merging a change to the capability) | No | No | Engine tests and the fixture self-test, strict |
| `plan` | Manual, schedule with `DQ_ENABLED=true` | No | No | Maps the trigger to a scope; an unknown one fails |
| `validate` | After `plan`, environment `data-quality` | Yes | No | Runs, compares with `dq-state`, writes summary and alert, uploads rule ids and counts |
| `record-state` | Main only, no fixed date | No | Yes | Commits the baseline to `dq-state` |
| `freshness` | Daily schedule with `DQ_ENABLED=true` | No | No | Fails when the last run is older than `state.max_age_hours` |

Every job is inert when `capabilities/data-quality/` is not in the checkout. Scheduled runs need the repository variable `DQ_ENABLED=true`; a manual run always works.

## One-time setup

1. Create the GitHub environment `data-quality` and store `STAGING_DQ_DATABASE_URL` there as a secret (a person types it, never the chat).
2. Set the repository variable `DQ_ENABLED=true` when the schedules should run.
3. Run `doctor`, then `selftest`, then a manual `run` and read the first summary: the first run is a `notice`.
4. Decide where the alert text goes. CI computes the text and never posts to a chat; delivery goes through the `notifier`, off by default.

## Commands locally

```bash
bun capabilities/data-quality/cli.ts doctor
bun capabilities/data-quality/cli.ts selftest
STAGING_DQ_DATABASE_URL=... bun capabilities/data-quality/cli.ts run --scope full --env staging --reference-date 2026-12-01
bun capabilities/data-quality/cli.ts diff|summary|alert --run-dir <dir> --state-dir <dir>
bun capabilities/data-quality/cli.ts ledger check [--base <old ledger>]
```

The first `uv` call creates the environment under `node_modules/.cache/data-quality/`, so lint and format never read it. Without `--out`, results go to `node_modules/.cache/data-quality/out/`.

## Limits worth knowing

- A workflow that never started cannot report itself. The `freshness` reader is a separate schedule, and GitHub disables schedules in a repository with no activity for 60 days: someone has to look at the last baseline date now and then.
- A scheduled run reads the workflow from the default branch.
- A public repository makes the artifacts and `dq-state` public. They hold rule ids and counts only.
- The EDD evidence judge gates the capability through the self-test (`bun test capabilities`), not through the live database.
