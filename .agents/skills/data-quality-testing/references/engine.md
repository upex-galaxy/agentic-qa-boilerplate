# Engine: layout, config and verdicts

## Layout

```text
capabilities/data-quality/
├── pyproject.toml, uv.lock       isolated Python project (uv), Great Expectations pinned
├── cli.ts                        bun door: runs the engine through uv, writes junit.xml
├── core/                         synced: engine, actions, dialects, tests
│   ├── context.py                ephemeral GX context, analytics off, reference date
│   ├── component_base.py         DataComponent (table, columns, population)
│   ├── actions/rules.py          the seven rule builders
│   ├── actions/dialects/         postgres.py, sqlite.py: the only place SQL dialects differ
│   ├── engine/                   runner, verdicts, ledger, record, state, diff, alert, report, audit, selftest
│   ├── plugins.py                interface for extra measurements
│   └── tests/                    offline pytest suite
├── project/                      yours: dq.config.yaml, components/, suites/, registry.py, ledger/, audits/, plugins/
├── fixtures/                     schema.sql, good/*.csv, bad/<RULE-ID>.sql
└── manifest.json                 generated from the rules; checked by selftest
```

Adding a table takes one component, one suite, one registry entry and their fixture rows. The runner, the report and the workflow do not change.

## Config (`project/dq.config.yaml`)

| Key | Holds |
|---|---|
| `envs` | Per env: `url_env` (a variable NAME, never a URL) and `dialect` (`postgres` or `sqlite`) |
| `scopes` | A closed list; each names its suites and has its own baseline |
| `schedules` | Cron string to scope, so the workflow maps a trigger and fails on an unknown one |
| `privacy.words` | Column-name words that audits refuse |
| `notifier.provider` | `none` by default; there is no sender yet, so read `alert.md` |
| `state` | Baseline branch, folder and the maximum age of a run |

## Rule actions

| Action | Checks | Count when it fails |
|---|---|---|
| `has_rows(at_least)` | The population is not empty | 1 |
| `not_null(column)` | Completeness | Rows with a null |
| `between(column, min, max)` | Valid range | Rows outside |
| `unique_pair(a, b)` | No duplicates of the pair | Duplicate rows |
| `referential_holds(child, parent)` | Every child has a parent (`users.id`) | Orphan rows |
| `fresh_within(column, days)` | Newest value is recent, measured from the reference date | 1 |
| `rows_violating(sql)` | Any business rule: the query returns the bad rows, zero rows is a pass | Rows returned |

`rows_violating` must read `FROM {batch}` so the component's population applies, must be a `SELECT`, and may declare `dialects=(...)`. An alias is fine with or without a `JOIN` (`FROM {batch} AS b`). A dialect outside the list gives `unsupported`.

## Verdicts

| Suite | Meaning | Exit |
|---|---|---|
| `PASS` | Every rule holds | 0 |
| `KNOWN` | Fails only on accepted defects, at or under the count, none expired | 0 |
| `FAIL` | New, grown, expired or retriaged defect | 1 |
| `ERROR` | The suite did not run (connection, missing URL, a SQLite file that does not exist, tool error) | 2 |

Per rule: `PASS`, `KNOWN`, `NEW`, `GROWN`, `EXPIRED`, `RETRIAGED`, `STALE`. C0 outcome: `passed` for PASS and STALE, `known`, `violation` for NEW, GROWN, EXPIRED and RETRIAGED, `tool-error` for a rule that did not run. Expiry wins over growth, and a changed rule is `RETRIAGED` before expiry or growth is looked at.

## Reference date

The run date is one value (`--reference-date YYYY-MM-DD`, default the UTC day). Rolling windows and the ledger expiry read it. A fixed date marks the run, and `state write|push` records nothing for it.
