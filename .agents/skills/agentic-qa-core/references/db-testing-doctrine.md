# DB testing maneuver: doctrine (canonical)

> Load this for any validation that reads the database: the DB leg of the `/sprint-testing`
> trifuerza (UI / API / DB), test-data lookups, and bug evidence that needs a row, not a
> screenshot. Sibling of `api-testing-doctrine.md`.

```
 SCHEMA + QUERY               CONFIG                       CREDENTIALS
 --------------               ------                       -----------
 DBHub MCP  [DB_TOOL]         dbhub.toml (committed)       .env  DBHUB_* (see .env.example)
  search_objects               [[sources]] id = "primary"   -> the .env loader's --filter
  execute_sql                  ${DBHUB_*} interpolation        on every host
```

## The tool: DBHub MCP

`[DB_TOOL]` resolves to the DBHub MCP (`.agents/instructions/agent-tool-resolution.md`); the
Supabase MCP or raw SQL are the fallback. With one `[[sources]]` block DBHub names its tools
plainly; with two or more it suffixes every tool with the source id (`{tool}_{source_id}`).
`dbhub.toml` ships one source (`id = "primary"`), so the tools are:

| Tool | Use |
|---|---|
| `search_objects` | discover schemas, tables, columns before writing a query |
| `execute_sql` | run the query |

A project that adds a second `[[sources]]` block with `id = "reporting"` gets
`execute_sql_primary` and `execute_sql_reporting` instead of `execute_sql`; the suffix is then
the only thing that tells two databases apart. Load the `/dbhub` skill before the first query:
it carries the explore-then-query workflow for these tools.

## Configuration and credentials

`dbhub.toml` is committed and holds no secret. Every connection value is a `${DBHUB_*}`
placeholder: keep literal passwords out of it and keep it out of `.gitignore`, because the file
is shared config and only the values are private.

`dbhub` does the interpolation itself, from the environment of the process it was spawned in,
so the `DBHUB_*` variables `.env.example` declares must reach that process. That is why every
host starts it through the `.env` loader with those six names in its `--filter` (`.mcp.json`,
`opencode.jsonc`, `.codex/config.toml`, `.pi/mcp.json`, `.agents/mcp_config.json`, `.github/mcp.json`): the loader reads `.env` from the
project root at spawn time and hands dbhub exactly those names. Parity is checked
(`mcp-atlassian-optin.md`, MCP parity contract).

It fails late and quietly. A missing variable does not stop startup: `dbhub` substitutes the
literal `${DBHUB_HOST}` and the connection fails on the first query, which reads like a
database problem. To see which `DBHUB_*` variables are set, run
`bunx varlock load --agent --filter 'DBHUB_*'` (redacted; `.env` stays unopened). Once the
human fixes `.env`, restart the agent session, since the env is read at spawn time (Critical
Rule #10).

The database user is read-only by default. Validation needs `SELECT`; ask for write grants only
on a non-production environment and only when a test must seed data directly.

## Validation cookbook

Queries are Postgres-flavoured. Dialect notes: `NOW() - INTERVAL '1 minute'` is
`DATEADD(minute, -1, SYSDATETIME())` on SQL Server and `NOW() - INTERVAL 1 MINUTE` on MySQL;
`LIMIT n` is `TOP n` on SQL Server; placeholders are `$1` (Postgres), `@p1` (SQL Server),
`?` (MySQL). `DBHUB_TYPE` says which one you are on.

### Five things to validate

| Kind | Question | Expected |
|---|---|---|
| Existence | did the row get created? | `SELECT COUNT(*) FROM users WHERE email = $1` → 1 |
| Values | is the stored value right? | stored total = `SUM(price * quantity)` of its items |
| Integrity | do the relations hold? | zero orphans (below) |
| Timestamps | are the times plausible? | `created_at` within the last minute; `updated_at >= created_at` |
| Side effects | did triggers / cascades run? | after deleting a user, zero rows in its dependent tables |

### Orphans (broken foreign keys)

```sql
SELECT oi.*
FROM order_items oi
LEFT JOIN orders o ON oi.order_id = o.id
WHERE o.id IS NULL;
```

Prefer `LEFT JOIN ... IS NULL` over `NOT IN (SELECT ...)`, because `NOT IN` returns no rows at
all when the subquery contains a `NULL`.

### Duplicates

```sql
SELECT email, COUNT(*) FROM users GROUP BY email HAVING COUNT(*) > 1;

-- same user, same day, same total
SELECT user_id, CAST(created_at AS DATE), total, COUNT(*)
FROM orders
GROUP BY user_id, CAST(created_at AS DATE), total
HAVING COUNT(*) > 1;
```

### Numeric mismatch

```sql
SELECT o.id, o.total, SUM(oi.price * oi.quantity) AS calculated
FROM orders o
JOIN order_items oi ON o.id = oi.order_id
GROUP BY o.id, o.total
HAVING o.total <> SUM(oi.price * oi.quantity);
```

Money in floating-point columns will not compare exactly; compare with a tolerance or cast to
the column's decimal type.

### Timestamp windows

```sql
SELECT * FROM users WHERE created_at > NOW();          -- in the future
SELECT * FROM products WHERE updated_at < created_at;  -- updated before created
SELECT * FROM orders WHERE created_at IS NULL;         -- missing where required
```

Server and database clocks can disagree by seconds; widen a "last minute" window before calling
a miss a bug.

### Four strategies

1. Snapshot before and after. Read the value, perform the action through UI or API, read it
   again, assert the delta (stock went down by the ordered quantity).
2. Compare against the source of truth. Recompute what the row should hold (sum of items,
   subtotal minus discount) and compare with what was stored.
3. Business constraints. Query for rows that must not exist (`balance < 0`, an active order
   with no items); the expected count is zero.
4. Cross-table. Validate that several tables agree after one action (order, items,
   inventory, notification).

### By test level

- **Integration (API):** the API stored what it returned; side effects ran; a failed call rolled
  back.
- **E2E (UI):** the whole flow left the expected rows in every table it touches.
- **DB-level:** triggers fire, constraints reject bad data, defaults are set.

### Checklist

```
[ ] Rows exist in the right tables
[ ] Numeric values correct (totals, quantities)
[ ] Foreign keys valid, no orphans
[ ] No unexpected duplicates
[ ] Timestamps plausible
[ ] Business constraints hold
[ ] Side effects (triggers, cascades) ran
[ ] Transactions committed or rolled back as expected
```

## Connection troubleshooting

| Symptom | Likely cause | Check |
|---|---|---|
| `Connection refused` | database not running, wrong port, firewall | `DBHUB_HOST` / `DBHUB_PORT`; `pg_isready -h <host> -p <port>` on Postgres |
| `password authentication failed` / login failed | wrong password or user, or a literal `${DBHUB_PASSWORD}` reached the server | `bunx varlock load --agent --filter 'DBHUB_*'` (redacted) to see which are set; the human corrects the value in `.env`; then restart the session |
| `too many connections` | parallel sessions not closing connections | fewer parallel workers; a pooler |
| `SSL connection is required` / SSL errors | server and `sslmode` disagree | check the `sslmode` value in `dbhub.toml`; a local database without TLS needs that line changed in the project's copy |

## Anti-patterns

- Never run `UPDATE` / `DELETE` against a shared environment to "fix" test data without the
  owner's OK. Seed through the API or a fixture instead.
- Never paste a connection string with a password into a command, artifact or chat.
- Never use the database to log in as someone: no session or refresh-token row is written or
  read to obtain a session. Seeding the rows a scenario needs is this doctrine; the session it
  runs in comes from the real login (`browser-sessions.md` §4).
- Rule out replication lag and clock skew before reporting a data mismatch as a bug.
