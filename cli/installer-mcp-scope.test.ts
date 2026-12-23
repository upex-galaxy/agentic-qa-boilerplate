import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { discoverRequiredEnvVars, isUndistributedMcpVar, MCP_SERVER_SECRETS } from './install.ts';
import { HARNESS_LEVEL_MCPS } from './lib/harness-level-mcps.ts';
import { validateVarManifest, VAR_MANIFEST, WHY_MAX_LENGTH, whyWeAsk } from './lib/variables-manifest.ts';

const REPO_ROOT = resolve(import.meta.dir, '..');
const DEV_ONLY = /supabase|n8n|NEXT_PUBLIC_/i;
const SHIPPED_IDS = ['context7', 'dbhub', 'openapi'];

describe('the installer asks only for what the QA boilerplate uses', () => {
  test('MCP_SERVER_SECRETS names exactly the servers .mcp.json ships', () => {
    const mcp = JSON.parse(readFileSync(join(REPO_ROOT, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> };
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(SHIPPED_IDS);
    expect(Object.keys(MCP_SERVER_SECRETS).sort()).toEqual(SHIPPED_IDS);
  });

  test('no shipped MCP config, secret map or variable manifest entry is Dev-only', () => {
    for (const file of ['.mcp.json', 'opencode.jsonc', '.codex/config.toml', '.pi/mcp.json', '.agents/mcp_config.json', '.github/mcp.json']) {
      expect(readFileSync(join(REPO_ROOT, file), 'utf8')).not.toMatch(DEV_ONLY);
    }
    expect(JSON.stringify(MCP_SERVER_SECRETS)).not.toMatch(DEV_ONLY);
    expect(VAR_MANIFEST.map(s => s.name).filter(n => DEV_ONLY.test(n))).toEqual([]);
  });

  test('the variables discovered from the shipped configs never include a Dev-only name', async () => {
    const names = await discoverRequiredEnvVars(['claude-code', 'opencode', 'codex', 'pi', 'antigravity', 'copilot'], REPO_ROOT);
    expect(names.filter(n => DEV_ONLY.test(n))).toEqual([]);
    expect(names.filter(isUndistributedMcpVar)).toEqual([]);
  });

  test('a variable of a server the project added is discovered but never asked', async () => {
    const root = mkdtempSync(join(tmpdir(), 'installer-mcp-scope-'));
    try {
      writeFileSync(join(root, '.mcp.json'), JSON.stringify({
        mcpServers: { supabase: { command: 'npx', args: ['-y', '@supabase/mcp-server-supabase@latest'], env: { SUPABASE_ACCESS_TOKEN: ['$', '{SUPABASE_ACCESS_TOKEN}'].join('') } } },
      }));
      const names = await discoverRequiredEnvVars(['claude-code'], root);
      expect(names).toEqual(['SUPABASE_ACCESS_TOKEN']);
      expect(names.every(isUndistributedMcpVar)).toBe(true);
    }
    finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('Slack is no longer shipped: no server, no variable, and only a recipe in INSTALLER.md', () => {
    for (const file of ['.mcp.json', 'opencode.jsonc', '.codex/config.toml', '.pi/mcp.json', '.env.example']) {
      expect(readFileSync(join(REPO_ROOT, file), 'utf8')).not.toMatch(/slack-aurora|SLACK_MCP/);
    }
    expect(VAR_MANIFEST.some(s => s.name.startsWith('SLACK_MCP'))).toBe(false);
    expect(readFileSync(join(REPO_ROOT, 'INSTALLER.md'), 'utf8')).toContain('Optional recipe: Slack');
  });

  test('every variable the installer can ask for says, in both languages, what it is and why', () => {
    expect(() => validateVarManifest()).not.toThrow();
    for (const spec of VAR_MANIFEST) {
      for (const lang of ['en', 'es'] as const) {
        const line = whyWeAsk(spec.name, lang);
        expect(line).not.toBeNull();
        expect(line!.length).toBeGreaterThan(10);
        expect(line!.length).toBeLessThanOrEqual(WHY_MAX_LENGTH);
      }
    }
    expect(whyWeAsk('SUPABASE_ACCESS_TOKEN', 'en')).toBeNull();
  });

  test('a server with a remote endpoint is documented with its url and sign-in, and is not a project server', () => {
    const doc = readFileSync(join(REPO_ROOT, 'INSTALLER.md'), 'utf8');
    for (const m of HARNESS_LEVEL_MCPS) {
      expect(m.url.startsWith('https://')).toBe(true);
      expect(m.auth.length).toBeGreaterThan(0);
      expect(doc).toContain(m.url);
      expect(doc).toContain(m.docs);
      expect(SHIPPED_IDS).not.toContain(m.id);
    }
  });

  test('shipped and manifest variables are still asked', () => {
    for (const name of ['DBHUB_HOST', 'API_BASE_URL', 'OPENAPI_SPEC_PATH', 'ATLASSIAN_API_TOKEN']) {
      expect(isUndistributedMcpVar(name)).toBe(false);
    }
    for (const name of ['SUPABASE_ACCESS_TOKEN', 'N8N_API_KEY']) {
      expect(isUndistributedMcpVar(name)).toBe(true);
    }
  });
});
