# Data quality (opt-in capability)

Great Expectations rules that watch a database over time and answer one question: is anything new or growing? Rules are config-driven KATA components, accepted defects live in a ledger with an owner and an expiry, and every result is a count, never a data value. The workflow and the rules of the road are in the `data-quality-testing` skill (`.agents/skills/data-quality-testing/`).

## Try it with no database and no secrets

```bash
bun capabilities/data-quality/cli.ts selftest
```

This builds a SQLite database from `fixtures/`, proves every rule passes on good data and fails on its own bad fixture, proves a dead connection is a `tool-error`, and writes `capability-run.json` and `junit.xml` (C0, `capabilities/_contract/`). It needs `uv` and nothing else.

## Layout

| Path | Owner | Holds |
|---|---|---|
| `core/` | Synced | Engine, rule actions, dialects, offline tests |
| `project/` | You | `dq.config.yaml`, components, suites, registry, ledger, audits, plugins |
| `fixtures/` | You | `schema.sql`, `good/*.csv`, `bad/<RULE-ID>.sql` |
| `manifest.json` | Generated | One row per rule: id, purpose, grounding, fingerprint |
| `cli.ts` | Synced | The bun door: runs the engine through `uv` and writes `junit.xml` |

The example project is a fictional stay-booking product ("Sapphire") with a `bookings` and a `users` table. Replace `project/` and `fixtures/` with your own; keep `core/`. The self-test loads `fixtures/good/<table>.csv` for every table your components name, plus any other CSV in that folder (a parent table, for example). The engine tests use their own copy in `core/tests/sample/`, so your changes do not touch them.

## Run it for real

```bash
export STAGING_DQ_DATABASE_URL=...   # a read-only role, session pooler on Supabase
bun capabilities/data-quality/cli.ts doctor
bun capabilities/data-quality/cli.ts run --scope full --env staging
```

Without `--out`, results go to `node_modules/.cache/data-quality/out/`, and the Python environment is created next to them.

## Engine tests

```bash
cd capabilities/data-quality
UV_PROJECT_ENVIRONMENT=../../node_modules/.cache/data-quality/venv uv run python -m pytest
```

The pytest suite covers every rule on good and bad data, the ledger, the verdicts, the diff, the alert gate, the baseline store, the privacy guard and the audit guard. `bun test capabilities` runs the contract tests and, when `uv` is installed, the self-test through the bun door.
