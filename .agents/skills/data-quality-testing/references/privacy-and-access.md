# Privacy and database access

## What a result may carry

Measured on GX Core 1.25.0 with pandas-free SQL sources:

| `result_format` | Leaks raw values? |
|---|---|
| `BOOLEAN_ONLY` | No |
| `SUMMARY` with `partial_unexpected_count: 0` | No: counts and percents only |
| `BASIC`, plain `SUMMARY` | Yes (`partial_unexpected_list`) |
| `COMPLETE` | Yes (`unexpected_list`, `unexpected_index_list`) |

The default is `SUMMARY` with zero samples, because the ledger needs counts and `BOOLEAN_ONLY` has none. `COMPLETE` is a per-suite opt-in guarded by a test that the rules select only ids, dates and numbers.

Defense in depth in the adapter: it keeps only numeric values under a fixed list of keys (`unexpected_count`, `element_count`, `observed_value` and the percent fields), copies the rule id and a short sentence it builds itself, and never copies an exception message (it may carry SQL or credentials). `capability-run/1` has no field for data values and its validator rejects unknown keys.

## Queries and audits

- Queries name their columns. `SELECT *` is refused in rules and audits, and a test scans `project/`.
- An audit is one `SELECT` in `project/audits/<name>.sql` with a header: `-- purpose:`, `-- columns:`, `-- limit:` (at most 500). It refuses write statements, a second statement and any column on the privacy word list. Audits print to the terminal for sizing a rule; their output is never committed.
- `GX_ANALYTICS_ENABLED=False` is set before Great Expectations is imported.

## Database access

- The variable is `STAGING_DQ_DATABASE_URL`, separate from the `DBHUB_*` variables of the MCP. It is a name in `dq.config.yaml` and a secret in the GitHub environment `data-quality`; never a value in a file or the chat. A missing value is the human's to type.
- The role has `USAGE` and `SELECT` on named tables only.
- On Supabase use the session pooler on port 5432: the direct host is IPv6 unless the IPv4 add-on is paid. A role limited by row-level security may see zero rows, which `has_rows` catches.
- The Postgres URL scheme `postgresql://` is rewritten to the `psycopg` driver; SQLite is for the self-test only.
- The live URL never goes into the EDD staging job, which runs pull request code and publishes public artifacts on a public repository.
