#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { discoverRequiredEnvVars, MCP_SERVER_SECRETS } from '../cli/install.ts';
import { KNOWN_MCP_IDS } from '../cli/lib/agent-compatibility-contracts.ts';
import { HARNESS_LEVEL_MCPS } from '../cli/lib/harness-level-mcps.ts';
import { VAR_MANIFEST, WHY_MAX_LENGTH } from '../cli/lib/variables-manifest.ts';

interface McpManifest {
  servers: Record<string, { transport: string, reason: string, variables: string[] }>
  remote: string[]
  optionalRecipes: string[]
  forbidden: string[]
}

const CONFIG_FILES = ['.mcp.json', 'opencode.jsonc', '.codex/config.toml', '.pi/mcp.json', '.agents/mcp_config.json', '.github/mcp.json'] as const;

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
}

function serverIdsOf(file: string, text: string): string[] {
  if (file === '.codex/config.toml') {
    return Object.keys((Bun.TOML.parse(text) as { mcp_servers?: Record<string, unknown> }).mcp_servers ?? {});
  }
  if (file === 'opencode.jsonc') {
    const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1');
    return Object.keys((JSON.parse(stripped) as { mcp?: Record<string, unknown> }).mcp ?? {});
  }
  return Object.keys((JSON.parse(text) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {});
}

/** Every disagreement between the MCP manifest, the shipped configs, the installer's maps and the docs. Empty = in step. */
export async function checkMcpManifest(root: string): Promise<string[]> {
  const errors: string[] = [];
  const manifestPath = join(root, 'scripts', 'mcp-manifest.json');
  if (!existsSync(manifestPath)) { return ['scripts/mcp-manifest.json is missing']; }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as McpManifest;
  const ids = Object.keys(manifest.servers);

  const configText: Record<string, string> = {};
  for (const file of CONFIG_FILES) {
    const path = join(root, file);
    if (!existsSync(path)) { errors.push(`${file} is missing`); continue; }
    configText[file] = readFileSync(path, 'utf8');
    const declared = serverIdsOf(file, configText[file]);
    if (!sameSet(declared, ids)) {
      errors.push(`${file} declares [${declared.join(', ')}] but the manifest lists [${ids.join(', ')}]`);
    }
  }

  if (!sameSet(Object.keys(MCP_SERVER_SECRETS), ids)) {
    errors.push(`MCP_SERVER_SECRETS (cli/install.ts) names [${Object.keys(MCP_SERVER_SECRETS).join(', ')}] but the manifest lists [${ids.join(', ')}]`);
  }
  if (!sameSet([...KNOWN_MCP_IDS], ids)) {
    errors.push(`KNOWN_MCP_IDS (cli/lib/agent-compatibility-contracts.ts) names [${KNOWN_MCP_IDS.join(', ')}] but the manifest lists [${ids.join(', ')}]`);
  }

  for (const [id, server] of Object.entries(manifest.servers)) {
    if (server.transport !== 'stdio') { errors.push(`${id}: a shipped server must be stdio; a remote one belongs under "remote" and at harness level`); }
    if (server.reason.trim().length === 0) { errors.push(`${id}: say why it runs locally ("reason")`); }
    const wired = MCP_SERVER_SECRETS[id] ?? [];
    if (!sameSet(server.variables, wired)) {
      errors.push(`${id}: manifest variables [${server.variables.join(', ')}] differ from MCP_SERVER_SECRETS [${wired.join(', ')}]`);
    }
    for (const name of server.variables) {
      const spec = VAR_MANIFEST.find(v => v.name === name);
      if (!spec) { errors.push(`${id}: ${name} is not in VAR_MANIFEST, so the installer cannot say why it asks`); continue; }
      if (spec.why.en.trim().length === 0 || spec.why.en.length > WHY_MAX_LENGTH) { errors.push(`${name}: why.en must be 1 to ${WHY_MAX_LENGTH} characters`); }
    }
  }

  const discovered = await discoverRequiredEnvVars(['claude-code', 'opencode', 'codex', 'pi', 'antigravity', 'copilot'], root);
  const declaredVars = ids.flatMap(id => manifest.servers[id].variables);
  if (!sameSet(discovered, declaredVars)) {
    errors.push(`the configs ask for [${discovered.join(', ')}] but the manifest declares [${declaredVars.join(', ')}]`);
  }

  if (!sameSet(HARNESS_LEVEL_MCPS.map(m => m.id), manifest.remote)) {
    errors.push(`HARNESS_LEVEL_MCPS names [${HARNESS_LEVEL_MCPS.map(m => m.id).join(', ')}] but the manifest lists remote [${manifest.remote.join(', ')}]`);
  }
  const installerDoc = existsSync(join(root, 'INSTALLER.md')) ? readFileSync(join(root, 'INSTALLER.md'), 'utf8') : '';
  for (const m of HARNESS_LEVEL_MCPS) {
    for (const [what, value] of [['url', m.url], ['docs', m.docs]] as const) {
      if (!installerDoc.includes(value)) { errors.push(`INSTALLER.md does not show the ${what} of ${m.id}: ${value}`); }
    }
    if (Object.values(configText).some(text => text.includes(new URL(m.url).host))) {
      errors.push(`${m.id} is a remote server: it must not be declared in a project MCP file`);
    }
  }
  for (const recipe of manifest.optionalRecipes) {
    if (!installerDoc.includes(`Optional recipe: ${recipe}`)) { errors.push(`INSTALLER.md has no "Optional recipe: ${recipe}" section`); }
  }

  const forbidden = manifest.forbidden.map(word => new RegExp(word, 'i'));
  const haystacks: Array<[string, string]> = [
    ...Object.entries(configText),
    ['MCP_SERVER_SECRETS', JSON.stringify(MCP_SERVER_SECRETS)],
    ['VAR_MANIFEST names', VAR_MANIFEST.map(v => v.name).join(' ')],
    ['the MCP manifest servers', JSON.stringify(manifest.servers)],
  ];
  for (const [where, text] of haystacks) {
    for (const re of forbidden) {
      if (re.test(text)) { errors.push(`${where} mentions ${re.source}, which belongs to the Dev boilerplate and never to this one`); }
    }
  }
  return errors;
}

if (import.meta.main) {
  const errors = await checkMcpManifest(resolve(import.meta.dir, '..'));
  if (errors.length > 0) {
    process.stderr.write(`mcp-manifest-check: ${errors.length} problem(s)\n${errors.map(e => `  - ${e}`).join('\n')}\n`);
    process.exit(1);
  }
  process.stdout.write('mcp-manifest-check: the configs, the installer maps and INSTALLER.md match scripts/mcp-manifest.json\n');
}
