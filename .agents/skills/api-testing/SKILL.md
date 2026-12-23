---
name: api-testing
description: "API leg of the Triforce: the three-tool maneuver (OpenAPI MCP for the schema, api:login for the token, curl to execute), status-code matrix and RLS probe. Use when exercising endpoints by hand, alone or as the API leg of sprint-testing or exploratory-testing. Not for KATA Api components (test-automation)."
license: MIT
compatibility: [claude-code, copilot, cursor, codex, opencode, pi, antigravity]
complementary_categories: [testing-api]
metadata:
  kind: core
  requires_capabilities: [api-schema]
compact_rules: |
  - API testing is a three-tool maneuver: the OpenAPI MCP for the schema (read-only), `bun run api:login` for the token (written to `.auth/tokens.env`), and **curl** for authenticated requests. Never execute through the OpenAPI MCP. `source` and `curl` go in the same Bash call, because shell env vars do not persist across the agent's calls. Canon: `agentic-qa-core/references/api-testing-doctrine.md`.
  - On an unexpected 4xx or a shape mismatch, suspect schema drift (the schema is usually dev/latest and the target env may lag) before filing a bug; the doctrine has the token-freshness checks and anti-patterns.
  - Every role signs in through the app's own login only (`bun run api:login --role <role>`, or the UI form). Never obtain a session through a service-role or admin key, an admin user-management API, a server-generated magic link or reset token, a locally signed JWT or a database session row; seeding test DATA through API or DB stays allowed. A check that seems to need a shortcut is a blocker to report. Canon: `agentic-qa-core/references/browser-sessions.md` §4.
  - Never call an endpoint that sends, notifies or pushes downstream; reads and previews are fine. A project's own never-call list (`## Never-call endpoints` in `agent-project.md`) binds this leg.
  - Probe the status-code matrix per endpoint and the RLS / authorization boundary per role; record each scenario in the record format of `references/api-exploration.md` §2.5 and hand cross-layer suspicions to the UI or DB leg (§2.6).
  - Never print, paste or log a token value: reference `$API_TOKEN_<ROLE>_<ENV>` by name only.
---

# API testing

The API leg of the Triforce, as a building block. It owns the maneuver that turns a schema into authenticated, evidenced requests without leaking a token or executing through the wrong tool. It has no ticket pipeline, so workflow skills compose it and it also works on request ("check the orders endpoints for authorization gaps").

## Who loads it

| Caller | Why |
|---|---|
| `sprint-testing` | Stage 2 API leg, when the ticket changes or depends on an endpoint. |
| `exploratory-testing` | The API surface of a charter, one Recon agent per surface. |
| A person, directly | Probing an endpoint with no ticket and no charter. |

`test-automation` reads schemas at plan time and writes KATA `Api` components. That is automation code, so it cites `agentic-qa-core/references/api-testing-doctrine.md` and does not load this skill.

## What it owns

| File | Holds |
|---|---|
| `references/api-exploration.md` | The maneuver table, endpoint discovery, authenticated setup, the status-code matrix, the RLS / authorization probe, the scenario record format and the cross-layer handoff. Moved verbatim from the Stage 2 playbook of `sprint-testing`. |

The tool doctrine (why the MCP does not execute, token freshness, anti-patterns, the Windows recipe) stays in `agentic-qa-core/references/api-testing-doctrine.md`: shared canon, cited from here and not copied.

## Not here

- Smoke Go/No-Go, finding triage, session notes: `sprint-testing/references/exploration-patterns.md`.
- KATA `Api` components and ATCs: `test-automation`.
- Load and latency objectives: `performance-testing`, a separate non-functional capability.
