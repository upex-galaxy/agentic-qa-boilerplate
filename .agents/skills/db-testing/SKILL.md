---
name: db-testing
description: "DB leg of the Triforce: read-only schema discovery, state verification after an API or UI action, constraint probes, integrity sweeps and RLS at SQL level, through DBHub. Use when a check needs a row, alone or as the DB leg of sprint-testing or exploratory-testing. Not for data-quality suites (data-quality-testing)."
license: MIT
compatibility: [claude-code, copilot, cursor, codex, opencode, pi, antigravity]
complementary_categories: [testing-api]
metadata:
  kind: core
  requires_capabilities: [db]
compact_rules: |
  - The DB tool is `[DB_TOOL]`: the DBHub MCP on `{{DB_MCP}}` (the Supabase MCP or raw SQL are the fallback). Discover with `search_objects` before writing a query, then run `execute_sql`. Credentials stay in `.env` as `DBHUB_*`, reached through the `.env` loader's `--filter`; never open or print them. A missing value is the human's to type, then restart the session. Canon: `agentic-qa-core/references/db-testing-doctrine.md`.
  - Read first. Mutate only to set up a precondition, within the charter or the ticket's budget, and record every created row the moment it exists. Cleanup re-reads each row; a delete's response code is not proof.
  - Verify state after an API or UI action by reading the row, not by trusting the response. Check a row's own invariant, not only that it differs from another row, and compare at least 2-3 rows plus a control group before calling anything anomalous.
  - Keep data values out of reports: cite counts, ids and the query, not personal data. A finding that needs a row as evidence uses the minimum columns.
  - Seeding test DATA through the DB stays allowed; obtaining a session through a service-role key, a database session row or a signed token does not (`agentic-qa-core/references/browser-sessions.md` §4).
---

# DB testing

The DB leg of the Triforce, as a building block. It owns how to look inside the database safely: discover the schema, verify what an action persisted, probe constraints and integrity, and clean up after itself. It has no ticket pipeline, so workflow skills compose it and it also works on request ("confirm the refund row exists").

## Who loads it

| Caller | Why |
|---|---|
| `sprint-testing` | Stage 2 DB leg, and the test-data lookups of Stage 1. |
| `exploratory-testing` | The DB surface of a charter, one Recon agent per surface. |
| A person, directly | Confirming a row with no ticket and no charter. |

## What it owns

| File | Holds |
|---|---|
| `references/db-exploration.md` | Schema discovery, state verification, constraint probes, integrity sweeps, RLS at SQL level and cleanup. Moved verbatim from the Stage 2 playbook of `sprint-testing`. |

The tool doctrine (DBHub tools, `dbhub.toml`, credentials, troubleshooting) stays in `agentic-qa-core/references/db-testing-doctrine.md`: shared canon, cited from here and not copied. Load the `/dbhub` skill before the first query.

## Not here

- Rules that run on a schedule against populations, with baselines and known defects: `data-quality-testing`. This skill checks one action's effect; that one watches a table over time.
- Smoke Go/No-Go, finding triage, session notes: `sprint-testing/references/exploration-patterns.md`.
