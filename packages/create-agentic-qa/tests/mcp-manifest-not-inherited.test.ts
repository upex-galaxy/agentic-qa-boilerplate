import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { isBoilerplateOnlyPath } from '../../../cli/lib/boilerplate-only.ts';
import { pruneBootstrapExcludes } from '../src/prepare.ts';

const REPO_ROOT = resolve(import.meta.dir, '..', '..', '..');
const MAINTENANCE_FILES = ['scripts/mcp-manifest.json', 'scripts/mcp-manifest-check.ts', 'scripts/mcp-manifest-check.test.ts', '.github/workflows/mcp-manifest.yml'];
const ALLOWED_TO_NAME_THEM = new Set(['cli/lib/boilerplate-only.ts']);

describe('the MCP manifest is boilerplate maintenance and never reaches a project', () => {
  test('the updater treats its manifest and check as boilerplate-only', () => {
    expect(isBoilerplateOnlyPath('scripts/mcp-manifest.json')).toBe(true);
    expect(isBoilerplateOnlyPath('scripts/mcp-manifest-check.ts')).toBe(true);
    expect(isBoilerplateOnlyPath('scripts/mcp-manifest-check.test.ts')).toBe(true);
  });

  test('a dry-run scaffold of every tracked file keeps none of them, and nothing left refers to them', async () => {
    const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(f => f.length > 0 && existsSync(join(REPO_ROOT, f)));
    for (const rel of MAINTENANCE_FILES) { expect(tracked).toContain(rel); }

    const project = mkdtempSync(join(tmpdir(), 'scaffold-dry-run-'));
    try {
      for (const rel of tracked) {
        mkdirSync(dirname(join(project, rel)), { recursive: true });
        writeFileSync(join(project, rel), '');
      }
      await pruneBootstrapExcludes(project);

      for (const rel of MAINTENANCE_FILES) { expect(existsSync(join(project, rel))).toBe(false); }
      const survivors = tracked.filter(rel => existsSync(join(project, rel)));
      expect(survivors.length).toBeGreaterThan(100);
      expect(survivors.filter(rel => rel.includes('mcp-manifest'))).toEqual([]);

      const referencing = survivors.filter((rel) => {
        if (ALLOWED_TO_NAME_THEM.has(rel)) { return false; }
        try { return readFileSync(join(REPO_ROOT, rel), 'utf8').includes('mcp-manifest'); }
        catch { return false; }
      });
      expect(referencing).toEqual([]);

      const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
      expect(Object.values(pkg.scripts).some(cmd => cmd.includes('mcp-manifest'))).toBe(false);
    }
    finally { rmSync(project, { recursive: true, force: true }); }
  });
});
