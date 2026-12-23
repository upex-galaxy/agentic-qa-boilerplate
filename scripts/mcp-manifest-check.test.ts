import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import { checkMcpManifest } from './mcp-manifest-check.ts';

const REPO_ROOT = resolve(import.meta.dir, '..');
const FILES = ['scripts/mcp-manifest.json', '.mcp.json', 'opencode.jsonc', '.codex/config.toml', '.pi/mcp.json', 'INSTALLER.md'];

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) { rmSync(root, { recursive: true, force: true }); }
});

function copyOfRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcp-manifest-'));
  roots.push(root);
  for (const rel of FILES) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    cpSync(join(REPO_ROOT, rel), join(root, rel));
  }
  return root;
}

function edit(root: string, rel: string, change: (text: string) => string): void {
  writeFileSync(join(root, rel), change(readFileSync(join(root, rel), 'utf8')));
}

describe('mcp-manifest-check', () => {
  test('the shipped configs, installer maps and INSTALLER.md match the manifest', async () => {
    expect(await checkMcpManifest(REPO_ROOT)).toEqual([]);
  });

  test('a server added to one config only is reported', async () => {
    const root = copyOfRepo();
    edit(root, '.mcp.json', t => t.replace('"mcpServers": {', '"mcpServers": {\n    "supabase": { "command": "bun", "args": ["x", "@supabase/mcp-server-supabase"] },'));
    const errors = await checkMcpManifest(root);
    expect(errors.some(e => e.startsWith('.mcp.json declares'))).toBe(true);
    expect(errors.some(e => e.includes('Dev boilerplate'))).toBe(true);
  });

  test('a variable in the manifest that the configs do not ask for is reported', async () => {
    const root = copyOfRepo();
    edit(root, 'scripts/mcp-manifest.json', t => t.replace('"variables": []', '"variables": ["N8N_API_KEY"]'));
    const errors = await checkMcpManifest(root);
    expect(errors.some(e => e.includes('context7: manifest variables'))).toBe(true);
    expect(errors.some(e => e.includes('N8N_API_KEY is not in VAR_MANIFEST'))).toBe(true);
  });

  test('a remote server the docs no longer show is reported', async () => {
    const root = copyOfRepo();
    edit(root, 'INSTALLER.md', t => t.replaceAll('https://mcp.tavily.com/mcp/', 'tavily'));
    expect((await checkMcpManifest(root)).some(e => e.includes('does not show the url of tavily'))).toBe(true);
  });

  test('a remote server declared in a project MCP file is reported', async () => {
    const root = copyOfRepo();
    edit(root, '.pi/mcp.json', t => t.replace('"mcpServers": {', '"mcpServers": {\n    "exa": { "url": "https://mcp.exa.ai/mcp" },'));
    expect((await checkMcpManifest(root)).some(e => e.includes('exa is a remote server'))).toBe(true);
  });
});
