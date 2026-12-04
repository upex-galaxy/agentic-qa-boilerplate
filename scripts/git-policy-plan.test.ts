import type { EvidenceContract, GitStrategy } from './git-policy.ts';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { parse as parseYaml } from 'yaml';

import { EVIDENCE_ACTIONS_POLICY, planReport } from './git-policy.ts';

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
        'actions_policy',
        'integration_id',
      ]);
    }
  });
});

describe('git:policy plan with a branch_policy map: one block per policy group', () => {
  for (const name of ['s1-two-groups', 's2-one-group-three-refs']) {
    test(`${name} prints its golden plan`, () => {
      expect(planOf(name)).toBe(readFileSync(join(FIXTURES, `${name}.plan.txt`), 'utf8'));
    });
  }

  test('S1 has two groups, S2 one group over three refs', () => {
    const groups = (name: string): [string, string[]][] => (JSON.parse(planOf(name)) as { groups: { ruleset: string, ruleset_refs: { send: string[] } }[] }).groups.map(g => [g.ruleset, g.ruleset_refs.send]);
    expect(groups('s1-two-groups')).toEqual([['ProtectPublic', ['refs/heads/main']], ['EDD staging', ['refs/heads/staging']]]);
    expect(groups('s2-one-group-three-refs')).toEqual([['ProtectPublic', ['refs/heads/main', 'refs/heads/staging', 'refs/heads/dev']]]);
  });

  test('S3, no map: the plan of today, with no groups key', () => {
    const s3 = parseYaml('strategy: solo-main\npolicy: { direct_push_to_protected: evidence, merge_mode: auto, admin_bypass: true, require_pr_reviews: 0 }\n') as GitStrategy;
    expect(Object.keys(JSON.parse(planReport(s3, null, false)) as object)).not.toContain('groups');
    expect(planReport({ ...s3, branch_policy: null } as unknown as GitStrategy, null, false)).toBe(planReport(s3, null, false));
  });

  test('a map that loosens a branch below git_strategy.policy is in the loosening list', () => {
    const gs = parseYaml('strategy: main-integration\nbranches: { production: main, integration: staging }\nprotected: [main, staging]\npolicy: { direct_push_to_protected: forbidden, merge_mode: auto, admin_bypass: true }\nbranch_policy: { staging: { direct_push_to_protected: evidence } }\n') as GitStrategy;
    expect((JSON.parse(planReport(gs, null, false)) as { loosening: string[] }).loosening).toEqual([expect.stringContaining('staging.direct_push_to_protected: evidence, looser than git_strategy.policy (forbidden)')]);
  });
});

describe('git:policy plan: the Actions policy a public repository needs for edd/evidence', () => {
  const gs = parseYaml('strategy: solo-main\nprotected: [main]\npolicy: { direct_push_to_protected: evidence, merge_mode: auto, admin_bypass: true, require_pr_reviews: 0 }\n') as GitStrategy;
  const contract = { static: [{ id: 'lint', cmd: 'bun run lint', where: ['ci'] }] } as EvidenceContract;

  test('an evidence contract prints the policy payload, conditioned on a public repository plan cannot see', () => {
    const plan = JSON.parse(planReport(gs, contract, false)) as { actions_policy: { when: string, send: string, body: unknown } };
    expect(plan.actions_policy.when).toContain('public');
    expect(plan.actions_policy.send).toBe('POST repos/{owner}/{repo}/actions/policies');
    expect(plan.actions_policy.body).toEqual(EVIDENCE_ACTIONS_POLICY);
  });

  test('no evidence contract needs no policy', () => {
    expect((JSON.parse(planReport(gs, null, false)) as { actions_policy: unknown }).actions_policy).toBe('none: no evidence contract, so no edd/evidence check runs');
  });
});
