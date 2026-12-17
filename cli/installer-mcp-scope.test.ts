import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { discoverRequiredEnvVars, isUndistributedMcpVar, MCP_SERVER_SECRETS } from './install.ts';
import { VAR_MANIFEST } from './lib/variables-manifest.ts';

const REPO_ROOT = resolve(import.meta.dir, '..');
const DEV_ONLY = /supabase|n8n|NEXT_PUBLIC_/i;
const SHIPPED_IDS = ['context7', 'dbhub', 'openapi', 'slack-aurora'];

describe('the installer asks only for what the QA boilerplate uses', () => {
  test('MCP_SERVER_SECRETS names exactly the servers .mcp.json ships', () => {
    const mcp = JSON.parse(readFileSync(join(REPO_ROOT, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> };
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(SHIPPED_IDS);
    expect(Object.keys(MCP_SERVER_SECRETS).sort()).toEqual(SHIPPED_IDS);
  });

  test('no shipped MCP config, secret map or variable manifest entry is Dev-only', () => {
    for (const file of ['.mcp.json', 'opencode.jsonc', '.codex/config.toml', '.pi/mcp.json']) {
      expect(readFileSync(join(REPO_ROOT, file), 'utf8')).not.toMatch(DEV_ONLY);
    }
    expect(JSON.stringify(MCP_SERVER_SECRETS)).not.toMatch(DEV_ONLY);
    expect(VAR_MANIFEST.map(s => s.name).filter(n => DEV_ONLY.test(n))).toEqual([]);
  });

  test('the variables discovered from the shipped configs never include a Dev-only name', async () => {
    const names = await discoverRequiredEnvVars(['claude-code', 'opencode', 'codex', 'pi'], REPO_ROOT);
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

  test('shipped and manifest variables are still asked', () => {
    for (const name of ['DBHUB_HOST', 'SLACK_MCP_XOXP_TOKEN', 'API_BASE_URL', 'OPENAPI_SPEC_PATH', 'ATLASSIAN_API_TOKEN']) {
      expect(isUndistributedMcpVar(name)).toBe(false);
    }
    for (const name of ['SUPABASE_ACCESS_TOKEN', 'N8N_API_KEY']) {
      expect(isUndistributedMcpVar(name)).toBe(true);
    }
  });
});
