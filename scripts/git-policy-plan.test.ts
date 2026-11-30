import type { EvidenceContract, GitStrategy } from './git-policy.ts';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { parse as parseYaml } from 'yaml';

import { planReport } from './git-policy.ts';

const FIXTURES = join(import.meta.dir, 'lib', 'fixtures', 'git-policy-plan');
const PROJECTS = ['qa-boilerplate', 'dev-boilerplate', 'bunkai-qa-engineering'];

function planOf(name: string): string {
  const doc = parseYaml(readFileSync(join(FIXTURES, `${name}.project.yaml`), 'utf8')) as { git_strategy: GitStrategy, evidence?: unknown };
  const evidence = doc.evidence !== null && typeof doc.evidence === 'object' ? doc.evidence as EvidenceContract : null;
  return `${planReport(doc.git_strategy, evidence, false)}\n`;
}

describe('git:policy plan on real project files with no branch_policy map', () => {
  for (const name of PROJECTS) {
    test(`${name} prints byte for byte what it printed before the map existed`, () => {
      expect(planOf(name)).toBe(readFileSync(join(FIXTURES, `${name}.plan.txt`), 'utf8'));
    });
  }

  test('the plan keeps its shape: the same top-level keys in the same order', () => {
    for (const name of PROJECTS) {
      expect(Object.keys(JSON.parse(planOf(name)) as object)).toEqual([
        'strategy',
        'branches',
        'codeowners',
        'policy',
        'ruleset_refs',
        'rules',
        'repo_settings',
        'actions_settings',
        'integration_id',
      ]);
    }
  });
});
