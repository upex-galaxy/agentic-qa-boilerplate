/**
 * @fileoverview MCP servers that run at HARNESS level, not in the project.
 *
 * Principle (ADR-0005, D3): a remote MCP server whose only project-side content
 * was an API key is the harness's business. It is connected once per machine
 * (a claude.ai connector, a user-scope server, the OpenCode / Codex / Pi / Antigravity / Copilot user
 * config), and the skills resolve it by CAPABILITY, whatever prefix the host
 * gives its tools (`agentic-qa-core/references/mcp-capabilities.md`). Only
 * LOCAL (stdio) servers stay in the project MCP files.
 *
 * This module is the ONE list of the harness-level servers the repo
 * recommends (the ones that moved out, plus Exa, which never was committed),
 * in the order a capability prefers them, so the doctor, the
 * installer's closing guidance and the updater's parity row name the same
 * things. It also reads the user-level harness configs, read-only, to tell a
 * developer whether such a server is "provided elsewhere" on this machine. A
 * cloud connector (claude.ai) leaves no file behind and is reported as not
 * detectable, never as absent.
 *
 * Import-closed: node builtins and `Bun.TOML` only (AGENTS.md §4.5).
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type HarnessId = 'claude' | 'opencode' | 'codex' | 'pi' | 'antigravity' | 'copilot';

export interface HarnessLevelMcp {
  /** The server id the boilerplate used to commit. */
  id: string
  /** Capability name from `mcp-capabilities.md`, or null when no skill instructs its use yet. */
  capability: string | null
  /** The `.env` key the committed server used to need, for the migration message only; null when upstream never committed the server. */
  formerEnvVar: string | null
  /** Remote endpoint, so a user-level server named differently still matches. */
  urlHost: string
  /** One line for a human: what the capability is for. */
  purpose: string
  /** The server's MCP endpoint, as its provider documents it. */
  url: string
  /** How a person signs in, as the provider documents it. */
  auth: string
  /** The provider's own setup page. */
  docs: string
}

export const HARNESS_LEVEL_MCPS: readonly HarnessLevelMcp[] = [
  {
    id: 'exa',
    capability: 'web-search',
    formerEnvVar: null,
    urlHost: 'mcp.exa.ai',
    purpose: 'web search, first choice: semantic search and page fetch for spikes, fixes and doc checks ([WEB_SEARCH_TOOL])',
    url: 'https://mcp.exa.ai/mcp',
    auth: 'works with no key at a free rate; sign in with OAuth (the `?login` URL) for team billing and agent tools',
    docs: 'https://exa.ai/docs/get-started/exa-mcp',
  },
  {
    id: 'tavily',
    capability: 'web-search',
    formerEnvVar: 'TAVILY_API_KEY',
    urlHost: 'mcp.tavily.com',
    purpose: 'web search, second choice: community fixes, error lookups, non-doc research ([WEB_SEARCH_TOOL])',
    url: 'https://mcp.tavily.com/mcp/',
    auth: 'OAuth in the browser; no key in the URL',
    docs: 'https://docs.tavily.com/documentation/mcp',
  },
  {
    id: 'postman',
    capability: null,
    formerEnvVar: 'POSTMAN_API_KEY',
    urlHost: 'mcp.postman.com',
    purpose: 'Postman collections (the [API_TOOL] fallback)',
    url: 'https://mcp.postman.com/mcp',
    auth: 'OAuth in the browser on the US server (the EU server needs a Postman API key)',
    docs: 'https://learning.postman.com/docs/reference/postman-api/postman-mcp-server/postman-mcp-remote-server',
  },
  {
    id: 'atlassian',
    capability: null,
    formerEnvVar: null,
    urlHost: 'mcp.atlassian.com',
    purpose: 'Jira and Confluence from the agent, optional (acli and the REST scripts keep their own login)',
    url: 'https://mcp.atlassian.com/v2/mcp',
    auth: 'OAuth 2.1 in the browser; a site admin may have to approve the first connection',
    docs: 'https://developer.atlassian.com/cloud/rovo-mcp/guides/getting-started/',
  },
];

export const HARNESS_LEVEL_MCP_IDS: readonly string[] = HARNESS_LEVEL_MCPS.map(m => m.id);
export const HARNESS_LEVEL_ENV_VARS: readonly string[] = HARNESS_LEVEL_MCPS.flatMap(m => (m.formerEnvVar === null ? [] : [m.formerEnvVar]));

/**
 * How to connect one at harness level, per host. Checked against each host's
 * own docs and `--help` (dates in ADR-0006). Windows paths follow the same `~`
 * layout; documented, not measured.
 *
 * Two host-specific traps the strings carry:
 *   - `claude mcp list` does not apply `.claude/settings.local.json`'s `env`
 *     block, so it reports servers as failing that a session connects fine.
 *     `/mcp` inside a session is the real check.
 *   - Codex `--bearer-token-env-var` reads the token from Codex's process
 *     environment, which a Codex Desktop launch does not have. OAuth
 *     (`codex mcp login`) keeps the token in Codex's own store and works for
 *     both the CLI and the desktop app.
 */
export const HARNESS_LEVEL_HOWTO: Record<HarnessId, { where: string, how: string }> = {
  claude: {
    where: '~/.claude.json (user scope) or a claude.ai connector',
    how: 'claude mcp add --scope user --transport http <name> <url>   (or connect it from claude.ai settings). Check it with `/mcp` inside a session: `claude mcp list` ignores the settings env block and can report a working server as failed',
  },
  opencode: {
    where: '~/.config/opencode/opencode.json (global config: key "mcp.servers" on OpenCode 2, "mcp" on OpenCode 1)',
    how: 'OpenCode 2: opencode mcp add <name> --global --url <url> [--header Authorization=...]; OpenCode 1: add it under "mcp" in the global config. A project opencode.jsonc must not re-declare it',
  },
  codex: {
    where: '~/.codex/config.toml ([mcp_servers.<name>]), shared by the Codex CLI and the desktop app',
    how: 'codex mcp add <name> --url <url>, then codex mcp login <name> (OAuth). Avoid --bearer-token-env-var for the desktop app: it reads a process environment a Dock launch does not have',
  },
  pi: {
    where: '~/.pi/agent/mcp.json (key "mcpServers"); claude.ai connectors do not exist on Pi',
    how: 'pi mcp add <name> --url <url>, or pi mcp add <name> -- <command> [args...]. Check it with `pi mcp list` or `/mcp` inside a session. Pi hides tools under its default `codemode` exposure: set `"exposure": "deferred"` so a capability resolves by tool-name suffix, with hyphens as underscores.',
  },
  antigravity: {
    where: '~/.gemini/config/mcp_config.json (key "mcpServers"); claude.ai connectors do not exist on Antigravity',
    how: 'agy mcp add <name> (it writes that global file), or edit the file: {"mcpServers": {"<name>": {"serverUrl": "<url>"}}}. Antigravity reads a remote server as streamable HTTP only, under `serverUrl` (antigravity.google/docs, 2026-12-18; not run against a live Antigravity)',
  },
  copilot: {
    where: '~/.copilot/mcp-config.json (key "mcpServers"); claude.ai connectors do not exist on Copilot CLI',
    how: 'copilot mcp add <name> (or the /mcp add command inside a session), or edit the file: {"mcpServers": {"<name>": {"type": "http", "url": "<url>", "tools": ["*"]}}}. Copilot CLI reads `tools` as required, so always write `"tools": ["*"]` (docs.github.com, 2026-12-18; not run against a live Copilot)',
  },
};

/** CLIs that keep their own session: nothing for `.env`. Commands from each CLI's own docs. */
export const CLI_LOGINS: ReadonlyArray<{ cli: string, login: string, note: string }> = [
  { cli: 'acli', login: 'echo "$ATLASSIAN_API_TOKEN" | acli jira auth login --site "$(bun run --silent jira:url --slug)" --email "$ATLASSIAN_EMAIL" --token', note: 'persistent session under ~/.config/acli/; the ATLASSIAN_* pair stays in .env for the REST scripts' },
  { cli: 'resend', login: 'resend login', note: 'keychain-backed; nothing in this repo reads RESEND_API_KEY' },
];

export interface UserLevelMcpServers {
  /** Server ids (lowercased) plus the host part of every `url` found, per harness. */
  claude: string[]
  opencode: string[]
  codex: string[]
  pi: string[]
  antigravity: string[]
  copilot: string[]
  /** Files that were read, for the report. Never their contents. */
  sources: string[]
}

/** Where each harness keeps its user-level config. `home` is injectable for tests. */
export function userLevelConfigPaths(home = homedir(), env: NodeJS.ProcessEnv = process.env): Record<HarnessId, string[]> {
  const xdg = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() !== '' ? env.XDG_CONFIG_HOME : join(home, '.config');
  return {
    claude: [join(home, '.claude.json')],
    opencode: [join(xdg, 'opencode', 'opencode.json'), join(xdg, 'opencode', 'opencode.jsonc')],
    codex: [join(home, '.codex', 'config.toml')],
    pi: [join(env.PI_CODING_AGENT_DIR && env.PI_CODING_AGENT_DIR.trim() !== '' ? env.PI_CODING_AGENT_DIR : join(home, '.pi', 'agent'), 'mcp.json')],
    antigravity: [join(home, '.gemini', 'config', 'mcp_config.json')],
    copilot: [join(home, '.copilot', 'mcp-config.json')],
  };
}

function urlHost(value: unknown): string | null {
  if (typeof value !== 'string') { return null; }
  try { return new URL(value).host.toLowerCase(); }
  catch { return null; }
}

/** Ids and url hosts of one `mcpServers`-shaped registry object. */
function collectRegistry(registry: unknown, out: Set<string>): void {
  if (typeof registry !== 'object' || registry === null || Array.isArray(registry)) { return; }
  for (const [id, server] of Object.entries(registry as Record<string, unknown>)) {
    out.add(id.toLowerCase());
    if (typeof server === 'object' && server !== null && !Array.isArray(server)) {
      for (const key of ['url', 'serverUrl']) {
        const host = urlHost((server as Record<string, unknown>)[key]);
        if (host !== null) { out.add(host); }
      }
    }
  }
}

/** Same JSONC stripper the compatibility contracts use; local copy keeps this module import-closed to builtins. */
function stripJsonComments(source: string): string {
  let result = '';
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < source.length; index++) {
    const current = source[index];
    const next = source[index + 1];
    if (lineComment) { if (current === '\n') { lineComment = false; result += current; } continue; }
    if (blockComment) { if (current === '*' && next === '/') { blockComment = false; index++; } continue; }
    if (inString) {
      result += current;
      if (escaped) { escaped = false; }
      else if (current === '\\') { escaped = true; }
      else if (current === '"') { inString = false; }
      continue;
    }
    if (current === '"') { inString = true; result += current; continue; }
    if (current === '/' && next === '/') { lineComment = true; index++; continue; }
    if (current === '/' && next === '*') { blockComment = true; index++; continue; }
    if (current === ',' && /^\s*[}\]]/.test(source.slice(index + 1))) { continue; }
    result += current;
  }
  return result;
}

/**
 * Read the user-level MCP registries of every harness. Read-only, never
 * throws: an unreadable or unparseable file contributes nothing. Values (a
 * bearer token in a header) are never returned: ids and url hosts only.
 *
 *   - Claude Code: `~/.claude.json` -> `mcpServers` (user scope) and
 *     `projects.<path>.mcpServers` (local scope, any project).
 *   - OpenCode: the global config -> `mcp.servers` (V2) or `mcp` (V1).
 *   - Codex: `~/.codex/config.toml` -> `mcp_servers`.
 *   - Pi: `~/.pi/agent/mcp.json` -> `mcpServers`.
 *   - Antigravity: `~/.gemini/config/mcp_config.json` -> `mcpServers`.
 *   - Copilot CLI: `~/.copilot/mcp-config.json` -> `mcpServers`.
 */
export function readUserLevelMcpServers(home = homedir(), env: NodeJS.ProcessEnv = process.env): UserLevelMcpServers {
  const paths = userLevelConfigPaths(home, env);
  const found: Record<HarnessId, Set<string>> = { claude: new Set(), opencode: new Set(), codex: new Set(), pi: new Set(), antigravity: new Set(), copilot: new Set() };
  const sources: string[] = [];

  for (const file of paths.claude) {
    if (!existsSync(file)) { continue; }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      sources.push(file);
      collectRegistry(parsed.mcpServers, found.claude);
      const projects = parsed.projects;
      if (typeof projects === 'object' && projects !== null) {
        for (const project of Object.values(projects as Record<string, unknown>)) {
          if (typeof project === 'object' && project !== null) { collectRegistry((project as Record<string, unknown>).mcpServers, found.claude); }
        }
      }
    }
    catch { /* unreadable or not JSON: contributes nothing */ }
  }
  for (const file of paths.opencode) {
    if (!existsSync(file)) { continue; }
    try {
      const parsed = JSON.parse(stripJsonComments(readFileSync(file, 'utf8'))) as Record<string, unknown>;
      sources.push(file);
      // OpenCode 2 nests servers under `mcp.servers`; OpenCode 1 lists them
      // directly under `mcp`. Without this a V2 config reads as one server
      // named "servers".
      const mcp = parsed.mcp;
      const v2Servers = typeof mcp === 'object' && mcp !== null ? (mcp as Record<string, unknown>).servers : undefined;
      collectRegistry(typeof v2Servers === 'object' && v2Servers !== null ? v2Servers : mcp, found.opencode);
    }
    catch { /* contributes nothing */ }
  }
  for (const file of paths.codex) {
    if (!existsSync(file)) { continue; }
    try {
      const parsed = Bun.TOML.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      sources.push(file);
      collectRegistry(parsed.mcp_servers, found.codex);
    }
    catch { /* contributes nothing */ }
  }
  for (const file of paths.pi) {
    if (!existsSync(file)) { continue; }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      sources.push(file);
      collectRegistry(parsed.mcpServers, found.pi);
    }
    catch { /* contributes nothing */ }
  }
  for (const file of paths.antigravity) {
    if (!existsSync(file)) { continue; }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      sources.push(file);
      collectRegistry(parsed.mcpServers, found.antigravity);
    }
    catch { /* contributes nothing */ }
  }
  for (const file of paths.copilot) {
    if (!existsSync(file)) { continue; }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      sources.push(file);
      collectRegistry(parsed.mcpServers, found.copilot);
    }
    catch { /* contributes nothing */ }
  }
  return {
    claude: [...found.claude].sort(),
    opencode: [...found.opencode].sort(),
    codex: [...found.codex].sort(),
    pi: [...found.pi].sort(),
    antigravity: [...found.antigravity].sort(),
    copilot: [...found.copilot].sort(),
    sources,
  };
}

export type HarnessLevelState = 'provided elsewhere' | 'not detectable';

export interface HarnessLevelVerdict {
  id: string
  capability: string | null
  state: HarnessLevelState
  /** Harnesses whose user-level config declares the server (by id or by url host). */
  hosts: HarnessId[]
  /** One line for the report. */
  detail: string
}

/**
 * Pure classifier: is `entry` declared in any user-level config? A hit by id
 * OR by url host counts (a user may have named the server differently). No hit
 * is "not detectable", never "missing": a claude.ai connector, the most common
 * route on Claude Code, writes no file this can read.
 */
export function classifyHarnessLevelMcp(entry: HarnessLevelMcp, servers: Pick<UserLevelMcpServers, HarnessId>): HarnessLevelVerdict {
  const hosts = (['claude', 'opencode', 'codex', 'pi', 'antigravity', 'copilot'] as const).filter(h =>
    servers[h].includes(entry.id.toLowerCase()) || servers[h].includes(entry.urlHost.toLowerCase()));
  if (hosts.length > 0) {
    return { id: entry.id, capability: entry.capability, state: 'provided elsewhere', hosts, detail: `declared in the user-level config of: ${hosts.join(', ')}` };
  }
  return {
    id: entry.id,
    capability: entry.capability,
    state: 'not detectable',
    hosts: [],
    detail: 'not in any user-level config this machine exposes; a claude.ai connector leaves no file behind, so absence here proves nothing. '
      + `Connect it per host: ${(['claude', 'opencode', 'codex', 'pi', 'antigravity', 'copilot'] as const).map(h => `${h}: ${HARNESS_LEVEL_HOWTO[h].where}`).join('; ')}`,
  };
}

/** Every moved server, classified against this machine's user-level configs. */
export function harnessLevelMcpReport(home = homedir(), env: NodeJS.ProcessEnv = process.env): { verdicts: HarnessLevelVerdict[], sources: string[] } {
  const servers = readUserLevelMcpServers(home, env);
  return { verdicts: HARNESS_LEVEL_MCPS.map(m => classifyHarnessLevelMcp(m, servers)), sources: servers.sources };
}
