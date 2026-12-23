# MCP Capabilities: Declare by Capability, Resolve by Suffix

> Cited by `AGENTS.md` Critical Rule #10, §5 (MCP table) and §6 (tool resolution), by `./preflight-gate.md` §8 (the point-of-use check), and by every skill whose frontmatter declares `metadata.requires_capabilities`. The vocabulary below is mirrored in `scripts/lint-skills.ts` (`KNOWN_CAPABILITIES`, the `CAPABILITY-VOCAB` check): change both or the gate fails by name.

## 1. Why capabilities, not servers

A tool name has two halves: `mcp__<server>__<tool>`. The **prefix** is the server the host registered; the **suffix** is what the tool does. The same Tavily tool arrives as `mcp__tavily__tavily_search` from the project `.mcp.json`, as `mcp__claude_ai_<connector>__tavily_search` from a claude.ai connector, and under yet another prefix from a user-level server. A worker once concluded "no Tavily" because it matched the prefix. So:

- Skills declare the capability they need, never a server name.
- The AI resolves a capability by looking for any available tool whose name ends in (or, for a multi-source DBHub, starts with) one of the suffixes below, whatever its prefix.
- Nothing alarms at session start when a server is disabled, because people disable MCPs to save tokens. The only alarm is the point-of-use stop in §4.

## 2. Vocabulary

| Capability | Tool names that provide it (after the `mcp__<server>__` prefix) | Where the server lives | Used for |
|---|---|---|---|
| `web-search` | Exa first: `web_search_exa`, `web_fetch_exa` (plus `web_search_advanced_exa` when the server enables it). Tavily second: `tavily_search`, `tavily_extract`, `tavily_research` | HARNESS level, never `.mcp.json`: a claude.ai connector, a user-scope Claude server, the OpenCode or Codex user config (the list of moved servers: `cli/lib/harness-level-mcps.ts`) | `[WEB_SEARCH_TOOL]`: community fixes, error lookups, non-doc research, spikes. Prefer an Exa tool when both providers are available; Tavily when Exa is absent or the user asks for it |
| `library-docs` | `resolve-library-id`, `query-docs` | committed `context7` (no key) | `[DOCS_TOOL]`: official library / framework / SDK / CLI docs |
| `db` | `execute_sql` + `search_objects` (one `[[sources]]` in `dbhub.toml`), or `execute_sql_<source_id>` + `search_objects_<source_id>` (two or more, e.g. `execute_sql_primary`). A bare `execute_sql` alone does not qualify: the claude.ai Supabase connector ships one too, so the provider is the server that exposes both names | committed `dbhub` (project-scope `DBHUB_*`) | `[DB_TOOL]`: data validation, schema discovery (`./db-testing-doctrine.md`) |
| `api-schema` | `list-api-endpoints`, `get-api-endpoint-schema` (the server also ships `invoke-api-endpoint`, which stays unused: execution is curl's job) | committed `openapi` (project-scope `OPENAPI_SPEC_PATH`, `API_BASE_URL`) | `[API_TOOL]` schema-read leg only (`./api-testing-doctrine.md`) |
| `diagrams` | not an MCP tool: a loadable SKILL named `diagram-design` (a plugin-namespaced `…:diagram-design` counts) | a SKILL, installed at project level by `cli/install.ts` (`PROJECT_LEVEL_SKILLS`); a user-level install or a harness plugin satisfies it too | the figures of the context maps, drawn by `project-context` and `project-discovery` (`./business-context-maps.md` §7) |

Only LOCAL (stdio) servers are committed in the project MCP files. Browser automation is not a capability: `[AUTOMATION_TOOL]` resolves to `/playwright-cli`, a CLI, and no browser MCP is committed or resolved (a downstream project that keeps one keeps it as a project-only server). A remote server whose only project-side content is an API key (web search, Postman) is the harness's business: connected once per machine, resolved here by suffix (ADR-0005). A server no skill instructs gets no capability name; add one here AND in `KNOWN_CAPABILITIES` the day a skill needs it; the lint rejects an undeclared name on purpose.

## 3. Declaring a requirement (skill authors)

The Agent Skills frontmatter spec allows extra keys only inside `metadata`, so the declaration lives there, next to `kind`:

```yaml
metadata:
  kind: workflow
  requires_capabilities: [db, api-schema]
```

**Correspondence rule.** A skill declares a capability when its `SKILL.md` or a reference instructs the AI to use it (a `[DB_TOOL]` / `[API_TOOL]` / `[DOCS_TOOL]` / `[WEB_SEARCH_TOOL]` step, or the tool names above). Naming a server in a table, an env-var checklist or an "N/A here" sentence is not use. Every declared capability is used, and every used capability is declared. The `CAPABILITY-VOCAB` check in `scripts/lint-skills.ts` (ERROR) rejects a name outside §2; `CAPABILITY-UNDECLARED` (WARN) flags a `SKILL.md` body that carries one of the `[…_TOOL]` resolution tags for a capability in §2 without declaring the matching capability. That heuristic reads the `SKILL.md` body only (not `references/`), so a tag in a legend table trips it: treat the WARN as "declare it or drop the row" and leave the script alone.

Each declaring skill cites the point-of-use procedure with one line in its Compact Rules or its preflight section; the procedure itself lives only in `./preflight-gate.md` §8.

## 4. Point-of-use STOP (summary; procedure in `./preflight-gate.md` §8)

Before the step that uses a declared capability, check that at least one available tool provides it (by suffix). With none, stop and tell the user in one message which capability is missing, which server normally provides it (§2) and how to enable it (§5). The user decides what replaces it: built-in `WebSearch` / `WebFetch` are not a silent fallback for `web-search` or `library-docs`, reading route files is not one for `api-schema`, and the user's explicit "use X instead" is what unblocks a substitute.

A user prompt such as "search the web for X", "look up the Prisma docs" or "query the staging DB" needs one capability too, and gets the same one-message stop when no tool provides it.

With nobody at the keyboard, the stop message goes into the run report, the step is skipped and no substitute is used (`./preflight-gate.md` §9).

## 5. Enabling a missing capability

| Host | Where the server lives | How to enable |
|---|---|---|
| Claude Code | `.mcp.json` (project, local servers), `~/.claude.json` (user scope: `claude mcp add --scope user ...`), or a claude.ai connector | `/mcp` inside the session lists every server and lets you enable, authenticate or reconnect one without leaving the session. Project servers read `.env` themselves through the `.env` loader, however the session was launched. A claude.ai connector is connected from claude.ai settings and its tools appear under `mcp__claude_ai_<connector>__`. |
| OpenCode | `opencode.jsonc` → `mcp.<server>` (project), `~/.config/opencode/opencode.json` → `mcp` (user) | Set `enabled: true`; project servers read `.env` through the `.env` loader. Restart the session. |
| Codex CLI / Desktop | `.codex/config.toml` → `[mcp_servers.<server>]` (project), `~/.codex/config.toml` (user: `codex mcp add <name> --url <url>`) | Present in a TRUSTED repository; project servers read `.env` through the `.env` loader, and a user-level server's missing `bearer_token_env_var` fails loudly naming the server. Restart the session. |
| Pi | `.pi/mcp.json` → `mcpServers` (project, read only after project trust), `~/.pi/agent/mcp.json` (user: `pi mcp add <name> --url <url>`); claude.ai connectors do not exist on Pi | `exposure: "deferred"` on the server, so `tool_search` finds it; project servers read `.env` through the `.env` loader. `/reload` after a change. |
| Antigravity | `.agents/mcp_config.json` → `mcpServers` (project, read only in a trusted workspace; no `type` key, a remote server under `serverUrl`), `~/.gemini/config/mcp_config.json` (user: `agy mcp add <name>`); claude.ai connectors do not exist on Antigravity | project servers read `.env` through the `.env` loader. `.mcp.json` is not read. Facts: antigravity.google/docs, 2026-12-18, not run live. |
| Copilot CLI | `.github/mcp.json` → `mcpServers` (project, read only in a trusted folder; each server needs `"tools": ["*"]`), `~/.copilot/mcp-config.json` (user: `copilot mcp add <name>`); claude.ai connectors do not exist on Copilot CLI | project servers read `.env` through the `.env` loader. A root `.mcp.json` server of the same name may take precedence; both run the same loader. Restart the session. |
| any host, capability `diagrams` | `.agents/skills/diagram-design/` (project) or the harness's user skill / plugin store | `bun setup` re-runs the project install; alone: `bunx skills add https://github.com/cathrynlavery/diagram-design --skill diagram-design --agent universal --yes`. Start a new session so the skill list refreshes. |

`bun run setup:doctor` reports which harness-level servers this machine's user configs declare; a cloud connector leaves no file and is reported as not detectable, never as missing.

A server that is enabled but whose first call returns 401/403 or a mystery failure is the credential case of `AGENTS.md` Critical Rule #10: name the env var, point to `.env` / `.env.example`, ask for the fix and a RESTART (values are read at MCP spawn time).
