# API exploration (moved from the Stage 2 playbook)

> Owned by the `api-testing` skill; `sprint-testing` and `exploratory-testing` load it for the API leg of the Triforce. Section numbers (§1, §2, §3) are kept from `sprint-testing/references/exploration-patterns.md`, where this text lived before the capability skills were split out, so older cites still resolve. Nothing in the text below was changed in the move.

## §2. API exploration

Exercise the API with the three-tool maneuver: OpenAPI MCP for the schema (read-only), `bun run api:login` for the token, curl for authenticated execution. The goal is to confirm contracts, auth, error handling and RLS. Load the canonical doctrine, `agentic-qa-core/references/api-testing-doctrine.md`, before exercising any endpoint.

### 2.0 API Testing Maneuver (read first)

| Step | Tool | Job |
|------|------|-----|
| 1. Schema | OpenAPI MCP (`list-api-endpoints`, `get-api-endpoint-schema`) | Discover endpoints and read request/response schemas. Read only. |
| 2. Token | `bun run api:login [<env>] [--role <role>]` | Mint the token into `.auth/tokens.env` (`export API_TOKEN_<ROLE>_<ENV>='…'`) + `.auth/tokens.json`. |
| 3. Execute | `curl` | Run authenticated requests. |

The OpenAPI MCP only reads schemas and never executes authenticated requests. Every request goes through curl, with `source` and `curl` in the same Bash call, because shell env vars do not persist across the agent's separate calls and the file on disk is the source of truth:

```bash
source .auth/tokens.env && \
curl -s -H "Authorization: Bearer $API_TOKEN_<ROLE>_<ENV>" "$API_BASE_URL/<path>"
```

`<ROLE>` defaults to `user`; uppercase role+env (e.g. `API_TOKEN_ADMIN_STAGING`).

**Schema drift.** The schema is typically dev/latest and the target env (e.g. `staging`) may lag, so on an unexpected 4xx or shape mismatch suspect drift before filing a bug. The doctrine has the token-freshness checks and anti-patterns.

### 2.1 Endpoint discovery (OpenAPI MCP, schema read-only)

```
OpenAPI MCP  list-api-endpoints
  - source: {OpenAPI spec — the full spec URL (commonly the localhost backend) or a file path relative to the repo root; never the endpoint route alone}

OpenAPI MCP  get-api-endpoint-schema
  - endpoint: {method + path}
```

Record endpoints relevant to the ticket into a compact table in `test-session-memory.md`:

| Method | Endpoint | Purpose | AC |
|--------|----------|---------|----|

### 2.2 Authenticated setup (token via api:login, execute via curl)

Credentials live in `.env` and are never hardcoded. Mint the token once per role and env, then reuse it across requests:

```bash
# 1. Mint (writes .auth/tokens.env + .auth/tokens.json; no restart needed)
bun run api:login staging                 # role=user  -> $API_TOKEN_USER_STAGING
bun run api:login staging --role admin    # role=admin -> $API_TOKEN_ADMIN_STAGING

# 2. Execute (source + curl in one Bash call)
source .auth/tokens.env && \
curl -s -H "Authorization: Bearer $API_TOKEN_USER_STAGING" "$API_BASE_URL/<path>"
```

**Token-propagation gotcha.** Some backends scope tokens by workspace or tenant. When a request returns 200 for one user and 403 for another with the same role, propagation is the suspect: note it as a discovery, not a bug, until the team confirms.

### 2.3 Status-code matrix (per endpoint)

| Scenario | Expected | What it proves |
|----------|----------|----------------|
| Happy path | 200 / 201 | Contract + happy data |
| Missing required field | 400 | Validation live |
| Empty string in required | 400 | Not silently coerced |
| Over-length input | 400 or 413 | Size guard |
| Missing auth header | 401 | Auth required |
| Expired token | 401 | Token rotation works (see "Time-dependent / TTL test cases" for exercising the expiry boundary) |
| Valid user, other tenant's resource | 403 or empty | RLS / tenant isolation |
| Non-existent resource | 200 + empty (PostgREST) or 404 | Not-found semantics |
| Duplicate unique | 409 | Conflict handling |
| Malformed body | 400 | Parser guards |

### 2.4 RLS / authorization probe

Needed for multi-tenant apps. Take two users (A, B) with the same role:

1. A lists resources: only A's rows come back.
2. A reads `resource?user_id=eq.B`: empty array or 403.
3. A PATCHes B's row: 0 rows affected or 403.

Record the result as `VERIFIED` or `VULNERABLE`. Any `VULNERABLE` is Critical-severity bug territory.

### 2.5 Scenario record format

```
Endpoint: {METHOD} {path}
Request: {headers, body, query}
Expected: {status, key response fields}
Actual: {status, observed body snippet}
Assertions:
  [ ] status matches
  [ ] schema valid (no unexpected fields)
  [ ] data values correct
Outcome: PASSED | FAILED | OBSERVATION
```

### 2.6 Cross-layer handoff

After a successful POST / PATCH, go to §3 DB to confirm persistence and trigger execution. A 201 response does not prove the DB is correct, because triggers can silently no-op.
