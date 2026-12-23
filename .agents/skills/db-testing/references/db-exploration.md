# DB exploration (moved from the Stage 2 playbook)

> Owned by the `db-testing` skill; `sprint-testing` and `exploratory-testing` load it for the DB leg of the Triforce. Section numbers (§1, §2, §3) are kept from `sprint-testing/references/exploration-patterns.md`, where this text lived before the capability skills were split out, so older cites still resolve. Nothing in the text below was changed in the move.

## §3. DB exploration

Query `{{DB_MCP}}` via `[DB_TOOL]`. Goal: confirm data state, constraints, triggers and RLS at SQL level.

### 3.1 Schema discovery

```sql
-- list tables
SELECT table_name FROM information_schema.tables WHERE table_schema='public';

-- describe columns
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns WHERE table_name = '{table}';

-- constraints
SELECT constraint_name, constraint_type
FROM information_schema.table_constraints WHERE table_name = '{table}';

-- foreign keys
SELECT tc.constraint_name, kcu.column_name, ccu.table_name AS fk_table, ccu.column_name AS fk_column
FROM information_schema.table_constraints tc
JOIN information_schema.key_column_usage kcu ON tc.constraint_name=kcu.constraint_name
JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name=tc.constraint_name
WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_name='{table}';
```

### 3.2 State verification (after API / UI action)

| Check | Query pattern |
|-------|---------------|
| Row exists | `SELECT * FROM {table} WHERE id = '{id}'` |
| Relationship | `JOIN` child to parent, compare expected count |
| Trigger executed | compare stored total vs `SUM(items)` |
| Timestamps sane | `created_at` recent, `updated_at >= created_at` |

### 3.3 Constraint probes (negative path)

Every probe should error. A probe that succeeds means the constraint is missing, which is a bug.

| Constraint | Probe |
|------------|-------|
| FK | INSERT child with non-existent parent id |
| CHECK | UPDATE to invalid enum value |
| UNIQUE | INSERT duplicate of unique column |
| NOT NULL | INSERT with NULL in required column |

Wrap probes in transactions and ROLLBACK so staging stays clean.

### 3.4 Integrity sweeps

Run periodically for data-heavy features:

```sql
-- orphans
SELECT c.* FROM {child} c LEFT JOIN {parent} p ON c.{fk}=p.id WHERE p.id IS NULL;

-- calc mismatch
SELECT o.id, o.total, COALESCE(SUM(i.qty*i.unit_price),0) AS calc
FROM orders o LEFT JOIN order_items i ON o.id=i.order_id
GROUP BY o.id, o.total HAVING o.total != COALESCE(SUM(i.qty*i.unit_price),0);

-- invalid domain states
SELECT * FROM orders WHERE status='delivered' AND payment_status!='completed';
```

### 3.5 RLS at SQL level

The `qa_team` role often bypasses RLS. For a true RLS test:

```sql
BEGIN;
SET LOCAL request.jwt.claim.sub = '{user-a-uuid}';
SELECT * FROM {table}; -- should only return A's rows
ROLLBACK;
```

If direct SQL bypasses RLS, fall back to the §2.4 API probe.

### 3.6 Cleanup

After testing CRUD flows, verify cleanup cascades:

- After DELETE on the parent, are the children gone?
- Is the soft-delete flag set with the row still present?

Record: `CLEANUP COMPLETE` / `INCOMPLETE`.
