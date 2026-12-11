import type { Repo } from './fixture.ts';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import { contractShape, CORE_GATE_PATHS, DEFAULT_GATE_KEYS, DEFAULT_GATE_PATHS, DEPENDENCY_GATE_PATHS, extrasOn, loadContract, PROJECT_YAML, refReader } from './contract.ts';
import { changeDepth, requiredAgentic } from './depth.ts';
import { makeRepo, projectYaml } from './fixture.ts';
import { changeDepthWithKeys } from './verify.ts';

const repos: Repo[] = [];
afterEach(() => {
  while (repos.length > 0) { repos.pop()?.cleanup(); }
});

function load(evidence: string, files: Record<string, string> = {}): ReturnType<typeof loadContract> {
  return loadContract(p => (p === PROJECT_YAML ? projectYaml(evidence) : (files[p] ?? null)), 'fixture');
}

const CORE = `evidence:
  static:
    - { id: lint, cmd: bun run lint:check }
    - { id: repo-gates, cmd: bun run repo:gates, where: [ci] }
  tests:
    - { id: unit, cmd: 'bun test {changed}', paths: ['src/**'] }
    - { id: e2e, cmd: 'bun run e2e', paths: ['e2e/**', 'src/app/**'], envs: [local, staging], tool: playwright }
`;

describe('the contract shape is detected from the keys the block declares', () => {
  const dir = join(import.meta.dir, '..', 'fixtures', 'edd-digest');

  test('no block is undeclared, tests is core, the old keys are the depth preset', () => {
    expect(contractShape(undefined)).toBe('undeclared');
    expect(contractShape(null)).toBe('undeclared');
    expect(contractShape({ tests: [] })).toBe('core');
    expect(contractShape({ gate_paths: [] })).toBe('core');
    expect(contractShape({ app: [] })).toBe('core');
    expect(contractShape({ agentic: [] })).toBe('depth');
    expect(contractShape({ depth: {} })).toBe('depth');
    expect(contractShape({ human: {} })).toBe('depth');
    expect(load('').shape).toBe('undeclared');
    expect(load(CORE).shape).toBe('core');
  });

  test.each(['dev.project.yaml.txt', 'qa.project.yaml.txt', 'template.project.yaml.txt', 'content-pulse.project.yaml.txt'])('the old-shape fixture %s reads as the depth preset', (file) => {
    const files: Record<string, string> = { [PROJECT_YAML]: readFileSync(join(dir, file), 'utf8'), '.agents/skills/sprint-development/evidence.yaml': readFileSync(join(dir, 'dev.sprint-development.evidence.yaml.txt'), 'utf8') };
    const loaded = loadContract(p => files[p] ?? null, 'fixture');
    expect(loaded.shape).toBe('depth');
  });

  test('a block with core keys and depth preset keys is a contract error', () => {
    expect(() => load(`${CORE}  agentic:\n    - { id: s, kind: screenshots, envs: [local], min_depth: light }\n`)).toThrow('pick core `tests` or the depth preset keys');
    expect(() => load(`${CORE}  depth:\n    default: none\n`)).toThrow('mixes core keys (tests) with depth preset keys (depth)');
    expect(() => load(`${CORE}  human:\n    keys: [evidence]\n`)).toThrow('depth preset keys (human)');
    expect(() => load('evidence:\n  gate_paths: [\'db/**\']\n  agentic: []\n')).toThrow('mixes core keys (gate_paths)');
  });

  test('core plus promote is a contract error', () => {
    expect(() => load(`${CORE}  promote: { regression: [unit], smoke: [unit] }\n`)).toThrow('evidence.promote is the promote-tiers extra');
  });

  test('an empty block is a contract error', () => {
    expect(() => load('evidence: {}\n')).toThrow('evidence is declared but empty');
  });

  test('a core block with a key core does not know is a contract error', () => {
    expect(() => load(`${CORE}  extra_gate_keys: [autonomous_delivery.migrations]\n`)).toThrow('evidence.extra_gate_keys: not a core key');
  });
});

describe('the core reader', () => {
  test('tests become standard test-run checks, the depth rule is the union of their paths, gates use the defaults', () => {
    const { contract } = load(CORE);
    expect(contract.agentic).toEqual([
      { id: 'unit', kind: 'test-run', tool: null, envs: ['local'], min_depth: 'standard', paths: ['src/**'], cmd: 'bun test {changed}' },
      { id: 'e2e', kind: 'test-run', tool: 'playwright', envs: ['local', 'staging'], min_depth: 'standard', paths: ['e2e/**', 'src/app/**'], cmd: 'bun run e2e' },
    ]);
    expect(contract.depth).toEqual({ default: 'none', rules: [{ paths: ['src/**', 'e2e/**', 'src/app/**'], depth: 'standard' }] });
    expect(contract.human).toEqual({ paths: CORE_GATE_PATHS, keys: DEFAULT_GATE_KEYS });
    expect(contract.review).toEqual({ bot: null, max_rounds: 2 });
    expect(contract.record).toEqual({ artifact_retention_days: 30 });
    expect('promote' in contract).toBe(false);
  });

  test('a missing where means pre-push and ci in core; the depth preset keeps an empty list', () => {
    expect(load(CORE).contract.static).toEqual([
      { id: 'lint', cmd: 'bun run lint:check', where: ['pre-push', 'ci'] },
      { id: 'repo-gates', cmd: 'bun run repo:gates', where: ['ci'] },
    ]);
    const old = load('evidence:\n  static:\n    - { id: lint, cmd: x }\n  agentic:\n    - { id: any, kind: exploratory, envs: [local], min_depth: light }\n');
    expect(old.contract.static).toEqual([{ id: 'lint', cmd: 'x', where: [] }]);
  });

  test('core gate paths add the dependency manifests and lockfiles and both eslint plugins; the depth preset keeps the old defaults', () => {
    expect(CORE_GATE_PATHS).toEqual([...DEFAULT_GATE_PATHS, ...DEPENDENCY_GATE_PATHS]);
    expect(DEFAULT_GATE_PATHS).toEqual(expect.arrayContaining(['kata-eslint-plugin.js', 'guard-eslint-plugin.js']));
    expect(DEFAULT_GATE_PATHS).not.toContain('**/package.json');
    const old = load('evidence:\n  static:\n    - { id: lint, cmd: x }\n  agentic:\n    - { id: any, kind: exploratory, envs: [local], min_depth: light }\n');
    expect(old.contract.human.paths).toEqual(DEFAULT_GATE_PATHS);
  });

  test('gate_paths replaces the default gate paths', () => {
    expect(load(`${CORE}  gate_paths: ['db/migrations/**']\n`).contract.human.paths).toEqual(['db/migrations/**']);
  });

  test('a test needs paths, a cmd and core keys only', () => {
    expect(() => load('evidence:\n  tests:\n    - { id: unit, cmd: x }\n')).toThrow('evidence.tests[0].paths must name at least one glob');
    expect(() => load('evidence:\n  tests:\n    - { id: unit, cmd: x, paths: [] }\n')).toThrow('paths must name at least one glob');
    expect(() => load('evidence:\n  tests:\n    - { id: unit, paths: [\'src/**\'] }\n')).toThrow('needs a string id and a non-empty cmd');
    expect(() => load('evidence:\n  tests:\n    - { id: unit, cmd: x, paths: [\'src/**\'], min_depth: light }\n')).toThrow('kind, min_depth and stage belong to the depth preset');
    expect(() => load('evidence:\n  tests:\n    - { id: unit, cmd: x, paths: [\'src/**\'], envs: [] }\n')).toThrow('envs must name at least one environment');
    expect(() => load('evidence:\n  tests: []\n')).toThrow('evidence.tests must name at least one test');
  });

  test('allow_empty is kept on a test, and only true is kept', () => {
    expect(load('evidence:\n  tests:\n    - { id: unit, cmd: x, paths: [\'src/**\'], allow_empty: true }\n').contract.agentic[0].allow_empty).toBe(true);
    expect('allow_empty' in load('evidence:\n  tests:\n    - { id: unit, cmd: x, paths: [\'src/**\'], allow_empty: false }\n').contract.agentic[0]).toBe(false);
    expect(() => load('evidence:\n  tests:\n    - { id: unit, cmd: x, paths: [\'src/**\'], allow_empty: \'yes\' }\n')).toThrow('allow_empty must be true or false');
  });

  test('ci_env is kept on a test or an app check when it names one of its deployed envs', () => {
    expect(load('evidence:\n  tests:\n    - { id: e2e, cmd: x, paths: [\'e2e/**\'], envs: [local, staging], ci_env: staging }\n').contract.agentic[0].ci_env).toBe('staging');
    expect(load('evidence:\n  tests:\n    - { id: unit, cmd: x, paths: [\'src/**\'] }\n  app:\n    - { id: shots, kind: screenshots, paths: [\'src/**\'], envs: [staging], ci_env: staging }\n').contract.agentic[1].ci_env).toBe('staging');
    expect(() => load('evidence:\n  tests:\n    - { id: unit, cmd: x, paths: [\'src/**\'], ci_env: staging }\n')).toThrow('ci_env must name one of its envs');
  });

  test('a fragment adds static and tests under core, and its depth preset keys are a contract error', () => {
    const frag = 'static:\n  - { id: fmt, cmd: bun run format:check }\ntests:\n  - { id: skill-unit, cmd: bun test x, paths: [\'skill/**\'] }\n';
    const { contract } = load(`evidence:\n  include: [s]\n${CORE.slice('evidence:\n'.length)}`, { '.agents/skills/s/evidence.yaml': frag });
    expect(contract.static.map(s => [s.id, s.where])).toEqual([['fmt', ['pre-push', 'ci']], ['lint', ['pre-push', 'ci']], ['repo-gates', ['ci']]]);
    expect(contract.agentic.map(c => c.id)).toEqual(['skill-unit', 'unit', 'e2e']);
    expect(() => load(`evidence:\n  include: [s]\n${CORE.slice('evidence:\n'.length)}`, { '.agents/skills/s/evidence.yaml': 'agentic:\n  - { id: s, kind: screenshots, envs: [local], min_depth: light }\n' })).toThrow('.agents/skills/s/evidence.yaml carries agentic, which only the depth preset reads');
  });

  test('under core, a fragment that carries gate_paths, promote or an unknown key is a contract error, like the main block', () => {
    const main = `evidence:\n  include: [s]\n${CORE.slice('evidence:\n'.length)}`;
    const frag = (text: string): Record<string, string> => ({ '.agents/skills/s/evidence.yaml': text });
    expect(() => load(main, frag('gate_paths: [\'db/**\']\n'))).toThrow('.agents/skills/s/evidence.yaml carries gate_paths: not a fragment key; under a core contract a fragment adds static, tests, app');
    expect(() => load(main, frag('promote: { regression: [unit], smoke: [unit] }\n'))).toThrow('.agents/skills/s/evidence.yaml carries promote, the promote-tiers extra');
    expect(() => load(main, frag('extra_gate_keys: [x]\n'))).toThrow('carries extra_gate_keys: not a fragment key');
  });

  test('under the depth preset, a fragment that carries tests, app or gate_paths is a contract error instead of being dropped', () => {
    const main = 'evidence:\n  include: [s]\n  agentic:\n    - { id: unit, kind: test-run, envs: [local], min_depth: standard }\n  depth:\n    default: standard\n';
    expect(() => load(main, { '.agents/skills/s/evidence.yaml': 'tests:\n  - { id: skill-unit, cmd: bun test x, paths: [\'skill/**\'] }\n' })).toThrow('.agents/skills/s/evidence.yaml carries tests, which only a core contract reads');
    expect(() => load(main, { '.agents/skills/s/evidence.yaml': 'tests: []\n' })).toThrow('move the main evidence block to core');
    expect(() => load(main, { '.agents/skills/s/evidence.yaml': 'app: []\ngate_paths: []\n' })).toThrow('carries gate_paths, app, which only a core contract reads');
    expect(load(main, { '.agents/skills/s/evidence.yaml': 'static:\n  - { id: fmt, cmd: x }\n' }).contract.static.map(c => c.id)).toEqual(['fmt']);
  });
});

describe('core semantics', () => {
  const { contract } = load(CORE);

  test('a docs-only change needs statics only', () => {
    const d = changeDepth(['README.md', 'docs/a.md'], contract.depth);
    expect(d.depth).toBe('none');
    expect(requiredAgentic(contract.agentic, d.depth, ['README.md', 'docs/a.md'])).toEqual([]);
  });

  test('a source change asks the test that covers it, at standard, so a separate tester runs it', () => {
    const d = changeDepth(['src/lib/a.ts'], contract.depth);
    expect(d.depth).toBe('standard');
    expect(requiredAgentic(contract.agentic, d.depth, ['src/lib/a.ts']).map(c => c.id)).toEqual(['unit']);
    expect(requiredAgentic(contract.agentic, 'standard', ['src/app/page.tsx']).map(c => c.id)).toEqual(['unit', 'e2e']);
  });

  test('a gate change no test covers asks every test', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(CORE), 'src/a.ts': '1\n' });
    const head = r.commit('ci: change the workflow', { '.github/workflows/ci.yml': 'on: push\n' });
    const loaded = loadContract(refReader(r.dir, base), base);
    const d = changeDepthWithKeys(r.dir, base, ['.github/workflows/ci.yml'], head, loaded);
    expect(d.depth).toBe('standard');
    expect(d.required.map(c => c.id)).toEqual(['unit', 'e2e']);
  });

  test.each([
    ['package.json', '{"name":"x","dependencies":{"a":"2"}}\n'],
    ['bun.lock', 'lock 2\n'],
    ['packages/ui/package.json', '{"name":"ui","dependencies":{"a":"2"}}\n'],
    ['pnpm-lock.yaml', 'lockfileVersion: 9\n'],
    ['packages/ui/package.yaml', 'name: ui\n'],
    ['pnpm-workspace.yaml', 'packages: [packages/*]\n'],
    ['.npmrc', 'registry=https://registry.example.test/\n'],
    ['.yarnrc.yml', 'nodeLinker: node-modules\n'],
  ])('a dependency change to %s asks every test', (file, body) => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(CORE), 'src/a.ts': '1\n' });
    const head = r.commit('chore(deps): bump a', { [file]: body });
    const loaded = loadContract(refReader(r.dir, base), base);
    const d = changeDepthWithKeys(r.dir, base, [file], head, loaded);
    expect(d.depth).toBe('standard');
    expect(d.required.map(c => c.id)).toEqual(['unit', 'e2e']);
  });

  test('guard-eslint-plugin.js is a gate path, so a change to it no test covers asks every test', () => {
    expect(contract.human.paths).toContain('guard-eslint-plugin.js');
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(CORE), 'src/a.ts': '1\n' });
    const head = r.commit('chore: tighten the guard plugin', { 'guard-eslint-plugin.js': 'export default {};\n' });
    const loaded = loadContract(refReader(r.dir, base), base);
    const d = changeDepthWithKeys(r.dir, base, ['guard-eslint-plugin.js'], head, loaded);
    expect(d.required.map(c => c.id)).toEqual(['unit', 'e2e']);
  });
});

describe('app checks in a core contract', () => {
  const APP = `${CORE}  app:
    - { id: app-screens, kind: screenshots, tool: playwright-cli, paths: ['src/app/**', '**/*.css'] }
`;

  test('an app check is a standard check on its paths, and its paths join the depth rule', () => {
    const { contract } = load(APP);
    expect(contract.agentic.at(-1)).toEqual({ id: 'app-screens', kind: 'screenshots', tool: 'playwright-cli', envs: ['local'], min_depth: 'standard', paths: ['src/app/**', '**/*.css'] });
    expect(contract.depth.rules).toEqual([{ paths: ['src/**', 'e2e/**', 'src/app/**', '**/*.css'], depth: 'standard' }]);
    expect(requiredAgentic(contract.agentic, changeDepth(['styles/a.css'], contract.depth).depth, ['styles/a.css']).map(c => c.id)).toEqual(['app-screens']);
  });

  test('a test file under app paths asks the test that routes it, not the app check', () => {
    const { contract } = load(`${CORE}  app:\n    - { id: app-screens, kind: screenshots, paths: ['src/**'] }\n`);
    expect(requiredAgentic(contract.agentic, 'standard', ['src/a.test.ts']).map(c => c.id)).toEqual(['unit']);
    expect(requiredAgentic(contract.agentic, 'standard', ['src/a.ts']).map(c => c.id)).toEqual(['unit', 'app-screens']);
  });

  test('an app check needs paths, is never a test-run and takes no allow_empty or depth keys', () => {
    expect(() => load(`${CORE}  app:\n    - { id: s, kind: screenshots }\n`)).toThrow('evidence.app[0].paths must name at least one glob');
    expect(() => load(`${CORE}  app:\n    - { id: s, kind: test-run, paths: ['a/**'] }\n`)).toThrow('declare it under evidence.tests');
    expect(() => load(`${CORE}  app:\n    - { id: s, kind: screenshots, paths: ['a/**'], allow_empty: true }\n`)).toThrow('allow_empty applies to evidence.tests only');
    expect(() => load(`${CORE}  app:\n    - { id: s, kind: screenshots, paths: ['a/**'], min_depth: light }\n`)).toThrow('min_depth and stage belong to the depth preset');
    expect(() => load(`${CORE}  app:\n    - { id: unit, kind: screenshots, paths: ['a/**'] }\n`)).toThrow('unit: an id names both a test and an app check');
  });

  test('app with the depth preset keys is a contract error', () => {
    expect(() => load('evidence:\n  app:\n    - { id: s, kind: screenshots, paths: [\'a/**\'] }\n  agentic: []\n')).toThrow('mixes core keys (app)');
  });
});

describe('the extras a contract turns on', () => {
  test('a plain core contract turns none on', () => {
    expect(load(CORE).extras).toEqual([]);
  });

  test('core keys turn on app-evidence, deployments and review-bot', () => {
    const loaded = load(`${CORE}  app:\n    - { id: s, kind: screenshots, paths: ['src/**'] }\n  github_environments: { staging: Preview }\n  review: { bot: coderabbitai }\n`);
    expect(loaded.extras).toEqual(['app-evidence', 'deployments', 'review-bot']);
  });

  test('the old shape is the depth preset, and its non-test checks and promote block are extras too', () => {
    const dir = join(import.meta.dir, '..', 'fixtures', 'edd-digest');
    const files: Record<string, string> = { [PROJECT_YAML]: readFileSync(join(dir, 'content-pulse.project.yaml.txt'), 'utf8'), '.agents/skills/sprint-development/evidence.yaml': readFileSync(join(dir, 'dev.sprint-development.evidence.yaml.txt'), 'utf8') };
    expect(loadContract(p => files[p] ?? null, 'fixture').extras).toEqual(['depth', 'app-evidence', 'promote-tiers', 'deployments']);
  });

  test('git_strategy blocks turn on branch-policy, delivery and host-divergences', () => {
    const { contract } = load(CORE);
    const doc = { git_strategy: { branch_policy: { main: { direct_push_to_protected: 'forbidden' } }, delivery: { preset: 'continuous' }, policy: { admin_bypass: true } } };
    expect(extrasOn({ shape: 'core', contract, doc })).toEqual(['branch-policy', 'delivery', 'host-divergences']);
    expect(extrasOn({ shape: 'core', contract, doc: { git_strategy: { branch_policy: {}, policy: { admin_bypass: false, accepted_divergences: [] } } } })).toEqual([]);
    expect(extrasOn({ shape: 'core', contract, doc: { git_strategy: { policy: { accepted_divergences: [{ field: 'x' }] } } } })).toEqual(['host-divergences']);
  });
});
