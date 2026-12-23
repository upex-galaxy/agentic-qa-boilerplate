import type { GitStrategy } from './git-policy.ts';
import { existsSync, readFileSync } from 'node:fs';

import { join, resolve } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { parse as parseYaml } from 'yaml';

import { eddGateReady, migrationFor } from './git-policy.ts';
import { loadContract, PROJECT_YAML, treeReader } from './lib/edd/contract.ts';
import { changeDepth, fileDepth, gatePathsTouched, requiredAgentic } from './lib/edd/depth.ts';

const ROOT = resolve(import.meta.dir, '..');

describe('git:policy migrate sees the evidence gate of this repo', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const gate = eddGateReady({ hasScript: existsSync(join(ROOT, 'scripts', 'edd.ts')), hasPackageScript: 'edd' in pkg.scripts });

  test('scripts/edd.ts and the edd script exist, so the gate reads as ready', () => {
    expect(pkg.scripts.edd).toBe('bun scripts/edd.ts');
    expect(gate).toEqual({ ready: true, missing: [] });
  });

  test('so this repo\'s declared policy is no longer blocked by a missing gate', () => {
    const gs = (parseYaml(readFileSync(join(ROOT, '.agents', 'project.yaml'), 'utf8')) as { git_strategy: GitStrategy }).git_strategy;
    expect(migrationFor(gs, gate).action).not.toBe('blocked');
    expect(migrationFor({ ...gs, policy: { ...gs.policy, direct_push_to_protected: 'allowed' } }, gate)).toMatchObject({ action: 'rewrite', direct_push_to_protected: 'evidence' });
  });
});

describe('this repo\'s contract and the shipped schema cover what only this repo has', () => {
  const schema = readFileSync(join(ROOT, '.agents', 'project.schema.yaml'), 'utf8');
  test.each([
    ['this repo', loadContract(treeReader(ROOT), 'working tree')],
    ['the shipped schema', loadContract(p => (p === PROJECT_YAML ? schema : null), 'schema')],
  ] as const)('%s', (_, loaded) => {
    const { agentic, depth, human } = loaded.contract;
    expect(changeDepth(['kata-eslint-plugin.js'], depth).depth).toBe('standard');
    expect(gatePathsTouched(['kata-eslint-plugin.js'], human.paths)).toEqual(['kata-eslint-plugin.js']);
    for (const file of ['bun.lock', 'node_modules/.bin/prettier', 'scripts/lint-docs.ts']) {
      expect(changeDepth([file], depth).depth, file).toBe('none');
    }
    expect(requiredAgentic(agentic, 'light', ['cli/evidence-page/x.ts']).map(c => c.id)).not.toContain('board-screens');
    expect(requiredAgentic(agentic, 'light', ['cli/sprint-board/app/x.ts']).map(c => c.id)).toContain('board-screens');
    for (const file of ['api/x.ts', 'cli/evidence-page/x.ts']) {
      const d = changeDepth([file], depth).depth;
      expect(d, file).not.toBe('none');
      expect(requiredAgentic(agentic, d, [file]).length, file).toBeGreaterThan(0);
    }
    for (const file of ['tests/utils/xrayResults.test.ts', 'tests/utils/new/a.test.ts']) { expect(changeDepth([file], depth).depth, file).toBe('none'); }
    for (const file of ['tests/e2e/dashboard/dashboard.test.ts', 'tests/integration/auth/user-session.test.ts', 'tests/components/e2e/a.test.ts', 'tests/components/x.test.ts', 'tests/smoke/x.test.ts', 'tests/utils/stepReport.ts']) {
      expect(requiredAgentic(agentic, changeDepth([file], depth).depth, [file]).map(c => c.id), file).toContain('changed-specs');
    }
  });
});

describe('every depth rule of this repo and the shipped schema is reachable', () => {
  const schema = readFileSync(join(ROOT, '.agents', 'project.schema.yaml'), 'utf8');
  const pins: [string, string][] = [
    ['.husky/pre-push', 'standard'],
    ['docs/guide.md', 'none'],
    ['capabilities/_contract/junit.ts', 'standard'],
    ['.agents/skills/edd/references/flows.ts', 'none'],
    ['cli/sprint-board/app/page.tsx', 'light'],
    ['tests/components/api/UsersApi.ts', 'deep'],
    ['tests/fixtures/users.ts', 'deep'],
    ['playwright.config.ts', 'deep'],
    ['tests/specs/e2e/login.spec.ts', 'standard'],
    ['tests/utils/date.test.ts', 'none'],
    ['tests/specs/users.spec.ts', 'standard'],
    ['api/schemas/users.ts', 'standard'],
    ['src/app.ts', 'none'],
  ];
  test.each([
    ['this repo', loadContract(treeReader(ROOT), 'working tree')],
    ['the shipped schema', loadContract(p => (p === PROJECT_YAML ? schema : null), 'schema')],
  ] as const)('%s', (_, loaded) => {
    const { depth } = loaded.contract;
    expect(pins.map(([f]) => [f, fileDepth(f, depth).depth])).toEqual(pins);
    const hit = new Set(pins.map(([f]) => fileDepth(f, depth).rule));
    depth.rules.forEach((_r, i) => expect(hit.has(i + 1), `rule ${i + 1}`).toBe(true));
  });
});
