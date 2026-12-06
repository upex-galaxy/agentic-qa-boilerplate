import type { Repo } from './fixture.ts';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import { parse as parseYaml } from 'yaml';

import { BranchPolicyError, protectedOf, resolveBranchPolicy, validateBranchPolicy } from './branch-policy.ts';
import { ALWAYS_GATE_KEYS, ContractError, DEFAULT_GATE_KEYS, loadContract, refReader, treeReader } from './contract.ts';
import { makeRepo, projectYaml } from './fixture.ts';
import { gateKeysChanged } from './verify.ts';

const FIXTURES = join(import.meta.dir, '..', 'fixtures', 'git-policy-plan');

function fixture(name: string): Record<string, unknown> {
  return (parseYaml(readFileSync(join(FIXTURES, `${name}.project.yaml`), 'utf8')) as { git_strategy: Record<string, unknown> }).git_strategy;
}

function chain(map: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    strategy: 'custom-chain',
    branches: { production: 'main', integration: 'dev' },
    protected: ['main', 'staging', 'dev'],
    policy: { direct_push_to_protected: 'forbidden', merge_mode: 'auto', admin_bypass: true, require_pr_reviews: 0 },
    branch_policy: map,
    ...extra,
  };
}

const repos: Repo[] = [];
afterEach(() => {
  while (repos.length > 0) { repos.pop()?.cleanup(); }
});

describe('a project with no branch_policy map resolves every branch to git_strategy.policy', () => {
  for (const name of ['qa-boilerplate', 'dev-boilerplate', 'bunkai-qa-engineering']) {
    test(name, () => {
      const gs = fixture(name);
      const policy = gs.policy as Record<string, unknown>;
      expect(validateBranchPolicy(gs)).toEqual([]);
      for (const branch of [...protectedOf(gs), 'feature/x']) {
        expect(resolveBranchPolicy(gs, branch)).toEqual({
          direct_push_to_protected: (policy.direct_push_to_protected as string | undefined) ?? 'forbidden',
          merge_mode: (policy.merge_mode as string | undefined) ?? null,
          require_pr_reviews: (policy.require_pr_reviews as number | undefined) ?? null,
          feeds: null,
          promote: 'none',
          promote_method: 'merge-commit',
        });
      }
    });
  }

  test('a missing git_strategy reads as a forbidden push policy, with nothing declared', () => {
    expect(resolveBranchPolicy(undefined, 'main')).toEqual({ direct_push_to_protected: 'forbidden', merge_mode: null, require_pr_reviews: null, feeds: null, promote: 'none', promote_method: 'merge-commit' });
  });
});

describe('a branch entry overrides only the keys it names', () => {
  const gs = chain({
    dev: { feeds: 'staging', promote: 'continuous', promote_method: 'ff-only' },
    staging: { feeds: 'main' },
    main: { merge_mode: 'human-approves', require_pr_reviews: 1, feeds: null },
  }, { decisions: { promote_method: 'merge-commit' } });

  test('main takes its own merge mode and approvals, the push policy from git_strategy.policy', () => {
    expect(validateBranchPolicy(gs)).toEqual([]);
    expect(resolveBranchPolicy(gs, 'main')).toEqual({ direct_push_to_protected: 'forbidden', merge_mode: 'human-approves', require_pr_reviews: 1, feeds: null, promote: 'none', promote_method: 'merge-commit' });
  });

  test('a feeding branch with no promote defaults to on-demand; promote_method falls back to decisions', () => {
    expect(resolveBranchPolicy(gs, 'staging')).toMatchObject({ merge_mode: 'auto', feeds: 'main', promote: 'on-demand', promote_method: 'merge-commit' });
    expect(resolveBranchPolicy(gs, 'dev')).toMatchObject({ feeds: 'staging', promote: 'continuous', promote_method: 'ff-only' });
    const inherited = chain({ dev: { feeds: 'staging' }, staging: { feeds: 'main', promote_method: 'merge-commit' } }, { decisions: { promote_method: 'ff-only' } });
    expect(validateBranchPolicy(inherited)).toEqual([]);
    expect(resolveBranchPolicy(inherited, 'dev').promote_method).toBe('ff-only');
  });

  test('a branch the map does not list falls back to git_strategy.policy', () => {
    expect(resolveBranchPolicy(gs, 'feature/x')).toMatchObject({ direct_push_to_protected: 'forbidden', merge_mode: 'auto', require_pr_reviews: 0 });
  });

  test('a branch named after an Object property resolves to the default, never to the prototype', () => {
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(resolveBranchPolicy(gs, name)).toMatchObject({ direct_push_to_protected: 'forbidden', merge_mode: 'auto' });
    }
    expect(protectedOf({ strategy: 'constructor', branches: { production: 'main' } })).toEqual(['main']);
  });

  test('a null entry is an empty entry', () => {
    const g = chain({ main: null });
    expect(validateBranchPolicy(g)).toEqual([]);
    expect(resolveBranchPolicy(g, 'main')).toMatchObject({ direct_push_to_protected: 'forbidden' });
  });
});

describe('validation names the key', () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ['an unknown value', chain({ main: { direct_push_to_protected: 'Forbidden' } }), 'git_strategy.branch_policy.main.direct_push_to_protected must be one of forbidden, confirm, allowed, evidence, got "Forbidden"'],
    ['an unknown merge mode', chain({ main: { merge_mode: 'auto-merge' } }), 'git_strategy.branch_policy.main.merge_mode must be one of auto, human-approves, manual'],
    ['an unknown key', chain({ main: { merge: 'auto' } }), 'git_strategy.branch_policy.main.merge is not a branch policy key'],
    ['a negative approval count', chain({ main: { require_pr_reviews: -1 } }), 'git_strategy.branch_policy.main.require_pr_reviews must be a whole number'],
    ['a map entry that is not a map', chain({ main: 'strict' }), 'git_strategy.branch_policy.main must be a map of policy keys'],
    ['a map that is not a map', chain({}, { branch_policy: ['main'] }), 'git_strategy.branch_policy must be a map'],
    ['a map key that is not protected', chain({ release: { merge_mode: 'auto' } }), 'git_strategy.branch_policy.release: release is not a protected branch'],
    ['a cycle', chain({ dev: { feeds: 'staging' }, staging: { feeds: 'dev' } }), 'git_strategy.branch_policy: the feeds chain dev -> staging -> dev has a cycle'],
    ['a branch that feeds itself', chain({ dev: { feeds: 'dev' } }), 'git_strategy.branch_policy.dev.feeds names dev itself'],
    ['a branch that feeds an unprotected branch', chain({ dev: { feeds: 'qa' } }, { branches: { production: 'main', integration: 'qa' }, protected: ['main', 'dev'] }), 'git_strategy.branch_policy.dev.feeds names qa, which is not a protected branch'],
    ['a branch that feeds an unknown branch', chain({ dev: { feeds: 'stagign' } }), 'git_strategy.branch_policy.dev.feeds names stagign, an unknown branch'],
    ['two branches feeding production', chain({ dev: { feeds: 'main' }, staging: { feeds: 'main' } }), 'git_strategy.branch_policy: dev and staging all feed the production branch main'],
    ['production feeding another branch', chain({ main: { feeds: 'staging' }, staging: { feeds: 'main' } }), 'git_strategy.branch_policy.main.feeds: the production branch main ends the chain'],
    ['a chain that stops short of production', chain({ dev: { feeds: 'staging' } }), 'the feeds chain from dev ends at staging, not at the production branch main'],
    ['promote without feeds', chain({ staging: { promote: 'continuous' } }), 'git_strategy.branch_policy.staging.promote is "continuous", but staging feeds no branch'],
    ['an unknown promote method', chain({ staging: { feeds: 'main', promote_method: 'squash' } }), 'git_strategy.branch_policy.staging.promote_method must be one of merge-commit, ff-only'],
    ['ff-only on the hop into production', chain({ staging: { feeds: 'main', promote_method: 'ff-only' } }), 'git_strategy.branch_policy.staging.promote_method is ff-only, but staging feeds the production branch main'],
    ['ff-only inherited from decisions on the hop into production', chain({ dev: { feeds: 'staging' }, staging: { feeds: 'main' } }, { decisions: { promote_method: 'ff-only' } }), 'git_strategy.decisions.promote_method is ff-only and staging inherits it, but staging feeds the production branch main'],
    ['an unknown delivery key', chain({}, { delivery: { presets: 'x' } }), 'git_strategy.delivery.presets is not a delivery key'],
    ['an unknown migrations value', chain({}, { delivery: { migrations: 'auto' } }), 'git_strategy.delivery.migrations must be one of evidence, review, confirm'],
    ['an unknown notice', chain({}, { delivery: { notify_on: ['release', 'deploy'] } }), 'git_strategy.delivery.notify_on[1] must be one of release, incident'],
  ];
  for (const [what, gs, message] of cases) {
    test(what, () => {
      const errors = validateBranchPolicy(gs);
      expect(errors.some(e => e.includes(message))).toBe(true);
      expect(() => resolveBranchPolicy(gs, 'main')).toThrow(BranchPolicyError);
    });
  }

  test('ff-only on a hop that does not reach production is valid; with no map, decisions.promote_method ff-only reaches no hop', () => {
    expect(validateBranchPolicy(chain({ dev: { feeds: 'staging', promote_method: 'ff-only' }, staging: { feeds: 'main' } }))).toEqual([]);
    const { branch_policy: _, ...noMap } = chain({}, { decisions: { promote_method: 'ff-only' } });
    expect(validateBranchPolicy(noMap)).toEqual([]);
  });

  test('delivery.preset is a free label', () => {
    expect(validateBranchPolicy(chain({}, { delivery: { preset: 'anything-the-project-calls-it', migrations: 'review', incidents: 'team', notify_on: ['release', 'incident'] } }))).toEqual([]);
    expect(validateBranchPolicy(chain({}, { delivery: { preset: 3 } }))[0]).toContain('git_strategy.delivery.preset must be a string label');
  });

  test('the worked examples of the spec are valid', () => {
    const s1 = { strategy: 'main-integration', branches: { production: 'main', integration: 'staging' }, protected: ['main', 'staging'], policy: { direct_push_to_protected: 'forbidden', merge_mode: 'auto' }, branch_policy: { staging: { feeds: 'main', promote: 'continuous', promote_method: 'merge-commit' }, main: { merge_mode: 'human-approves', require_pr_reviews: 1, feeds: null } } };
    const s2 = chain({ dev: { feeds: 'staging', promote: 'continuous' }, staging: { feeds: 'main', promote: 'continuous' }, main: { feeds: null } });
    expect(validateBranchPolicy(s1)).toEqual([]);
    expect(validateBranchPolicy(s2)).toEqual([]);
  });
});

describe('the gate reads the map', () => {
  test('a malformed map is a contract error naming the key', () => {
    const yaml = projectYaml('').replace('  protected: [main]\n', '  protected: [main]\n  branch_policy:\n    main: { merge_mode: sometimes }\n');
    expect(() => loadContract(treeReader(writeTree(yaml)), 'tree')).toThrow(ContractError);
    expect(() => loadContract(treeReader(writeTree(yaml)), 'tree')).toThrow('git_strategy.branch_policy.main.merge_mode must be one of');
  });

  test('branch_policy and delivery are gate keys even when human.keys leaves them out', () => {
    expect(ALWAYS_GATE_KEYS).toEqual([...DEFAULT_GATE_KEYS, 'git_strategy.branch_policy', 'git_strategy.delivery', 'git_strategy.decisions.promote_method']);
    const r = makeRepo();
    repos.push(r);
    const contract = 'evidence:\n  static: []\n  depth:\n    default: none\n  human:\n    keys: [evidence]\n';
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(contract) });
    const loaded = loadContract(refReader(r.dir, base), base);
    const withMap = r.commit('chore: map', { '.agents/project.yaml': projectYaml(contract).replace('  protected: [main]\n', '  protected: [main]\n  branch_policy:\n    main: { merge_mode: auto }\n') });
    expect(gateKeysChanged(r.dir, base, withMap, loaded)).toEqual(['git_strategy.branch_policy']);
    const withDelivery = r.commit('chore: delivery', { '.agents/project.yaml': projectYaml(contract).replace('  protected: [main]\n', '  protected: [main]\n  delivery:\n    preset: custom\n') });
    expect(gateKeysChanged(r.dir, withMap, withDelivery, loaded)).toEqual(['git_strategy.branch_policy', 'git_strategy.delivery']);
    const withMethod = r.commit('chore: promote method', { '.agents/project.yaml': projectYaml(contract).replace('  protected: [main]\n', '  protected: [main]\n  decisions:\n    promote_method: ff-only\n') });
    expect(gateKeysChanged(r.dir, base, withMethod, loaded)).toEqual(['git_strategy.decisions.promote_method']);
  });

  test('a contract that declares no human.keys keeps its digest', () => {
    const loaded = loadContract(treeReader(writeTree(projectYaml('evidence:\n  static: []\n  depth:\n    default: none\n'))), 'tree');
    expect(loaded.contract.human.keys).toEqual(['evidence', 'git_strategy.strategy', 'git_strategy.branches', 'git_strategy.protected', 'git_strategy.policy']);
  });
});

function writeTree(yaml: string): string {
  const r = makeRepo();
  repos.push(r);
  r.commit('chore: tree', { '.agents/project.yaml': yaml });
  return r.dir;
}
