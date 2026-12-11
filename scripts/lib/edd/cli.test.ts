import type { Repo } from './fixture.ts';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';

import { join, resolve } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { ALLOWED_SIGNERS } from './contract.ts';
import { fakeKey, makeRepo, projectYaml } from './fixture.ts';
import { BOILERPLATE_REPO_IDS, MAINTAINER_KEYS } from './signers.ts';

const EDD = resolve(import.meta.dir, '..', '..', 'edd.ts');
const GATES = resolve(import.meta.dir, '..', '..', '..', '.husky', 'framework-gates.sh');

delete process.env.EDD_PASSED;

const ME = fakeKey('me');
const repos: Repo[] = [];
afterEach(() => {
  while (repos.length > 0) { repos.pop()?.cleanup(); }
});

function contract(cmd: string): string {
  return `evidence:
  static:
    - { id: lint, cmd: '${cmd}', where: [pre-push, ci] }
    - { id: never, cmd: 'exit 3', where: [ci] }
  depth:
    default: none
`;
}

function fixture(policy: string): { r: Repo, base: string } {
  const r = makeRepo();
  repos.push(r);
  const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(contract('test -f ok.txt'), policy) });
  r.git('update-ref', 'refs/remotes/origin/main', base);
  return { r, base };
}

function run(cwd: string, args: string[], stdin = ''): { code: number, out: string } {
  const p = Bun.spawnSync(['bun', EDD, ...args], { cwd, stdin: Buffer.from(stdin), stdout: 'pipe', stderr: 'pipe' });
  return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}${p.stderr.toString()}` };
}

function ciPush(r: Repo, before: string, after: string, ref = 'refs/heads/main', extra: Record<string, unknown> = {}): { code: number, out: string } {
  const path = join(r.dir, '..', 'push-event.json');
  writeFileSync(path, JSON.stringify({ before, after, ref, repository: { full_name: 'o/r', default_branch: 'main' }, ...extra }));
  const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci'], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: path, GITHUB_STEP_SUMMARY: '', GH_TOKEN: '' } });
  return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}${p.stderr.toString()}` };
}

function records(dir: string): string[] {
  const ev = join(dir, '.session', 'evidence');
  return existsSync(ev) ? readdirSync(ev).filter(f => f.endsWith('.json')) : [];
}

describe('edd gate', () => {
  test('policy evidence: a failing check refuses the push and writes a fail record', () => {
    const { r, base } = fixture('evidence');
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec).toMatchObject({ schema: 'edd-evidence/1', result: 'fail', push: { where: 'pre-push', flow: 'direct' }, contract: { read_from: base, shape: 'depth' } });
    expect(rec.static.map((s: { id: string, exit: number }) => [s.id, s.exit])).toEqual([['lint', 1]]);
  });

  test('policy evidence: a passing run writes a pass record', () => {
    const { r, base } = fixture('evidence');
    const head = r.commit('feat: x', { 'ok.txt': '1\n' });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.out).toContain('edd gate: PASS');
    expect(res.code).toBe(0);
    expect(JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8')).result).toBe('pass');
  });

  test('the checks come from the base contract: a push that weakens its own contract still runs the base one', () => {
    const { r, base } = fixture('evidence');
    const head = r.commit('chore: weaken', { '.agents/project.yaml': projectYaml(contract('true')) });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.touches_gate).toEqual({ touched: true, paths: [], keys: ['evidence'] });
  });

  test('an empty stdin gates nothing and says so in one line, exit 0', () => {
    const { r } = fixture('evidence');
    const res = run(r.dir, ['gate'], '');
    expect(res.code).toBe(0);
    expect(res.out).toBe('edd gate: nothing to gate: no ref arrived on stdin, so no check ran and no record was written. A gated push prints an edd gate: PASS or FAIL line.\n');
    expect(records(r.dir)).toEqual([]);
  });

  test('tags and other non-branch refs are not gated', () => {
    const { r } = fixture('evidence');
    const res = run(r.dir, ['gate'], `refs/tags/v1 ${'a'.repeat(40)} refs/tags/v1 ${'0'.repeat(40)}\n`);
    expect(res.code).toBe(0);
    expect(records(r.dir)).toEqual([]);
  });

  test('a GIT_DIR inherited from the hook does not reach the checks', () => {
    const { r } = fixture('evidence');
    r.commit('chore: probe', { '.agents/project.yaml': projectYaml(contract('test -z "$GIT_DIR"')) });
    const probeBase = r.git('rev-parse', 'HEAD');
    r.git('update-ref', 'refs/remotes/origin/main', probeBase);
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const p = Bun.spawnSync(['bun', EDD, 'gate'], { cwd: r.dir, stdin: Buffer.from(`refs/heads/main ${head} refs/heads/main ${probeBase}\n`), stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GIT_DIR: join(r.dir, '.git') } });
    expect(p.exitCode).toBe(0);
  });

  test('a push of a commit that is not checked out fails closed', () => {
    const { r, base } = fixture('evidence');
    const head = r.commit('feat: x', { 'ok.txt': '1\n' });
    r.git('checkout', '-q', base);
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    expect(res.out).toContain('check out the commit you push');
  });

  test('an uncommitted switch to allowed does not turn the gate off while the base says evidence', () => {
    const { r, base } = fixture('evidence');
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    r.write('.agents/project.yaml', projectYaml(contract('true'), 'allowed'));
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    expect(records(r.dir)).toEqual([`${head}.json`]);
  });

  test('policy allowed: the gate does nothing and writes nothing', () => {
    const { r, base } = fixture('allowed');
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res).toEqual({ code: 0, out: '' });
    expect(records(r.dir)).toEqual([]);
  });
});

describe('policy reading in the gate', () => {
  test('forbidden (explicit, missing or null) refuses direct push to protected and allows non-protected; confirm and allowed skip; evidence runs the gate', () => {
    const forbiddenMsg = 'direct push to main is forbidden by git_strategy.policy.direct_push_to_protected: open a pull request, or declare the solo-main exception (evidence)';
    for (const [yaml, mode] of [
      [`project:\n  project_name: x\n${contract('test -f ok.txt')}`, 'forbidden'],
      [projectYaml(contract('test -f ok.txt'), 'null'), 'forbidden'],
      [projectYaml(contract('test -f ok.txt'), 'forbidden'), 'forbidden'],
      [projectYaml(contract('test -f ok.txt'), 'evidence'), 'evidence'],
      [projectYaml(contract('test -f ok.txt'), 'confirm'), 'skip'],
      [projectYaml(contract('test -f ok.txt'), 'allowed'), 'skip'],
    ] as const) {
      const r = makeRepo();
      repos.push(r);
      const base = r.commit('chore: base', { '.agents/project.yaml': yaml });
      r.git('update-ref', 'refs/remotes/origin/main', base);
      const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
      const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
      if (mode === 'forbidden') {
        expect(res.code).toBe(1);
        expect(res.out).toContain(forbiddenMsg);
        expect(records(r.dir)).toEqual([]);
        expect(run(r.dir, ['gate'], `refs/heads/feat/x ${head} refs/heads/feat/x ${'0'.repeat(40)}\n`)).toEqual({ code: 0, out: '' });
      }
      else if (mode === 'evidence') {
        expect(res.code).toBe(1);
        expect(records(r.dir)).toEqual([`${head}.json`]);
      }
      else {
        expect(res).toEqual({ code: 0, out: '' });
        expect(records(r.dir)).toEqual([]);
      }
    }
  });

  test('an uncommitted switch to allowed or evidence does not bypass forbidden at the base', () => {
    for (const next of ['allowed', 'evidence'] as const) {
      const { r, base } = fixture('forbidden');
      const head = r.commit('feat: x', { 'ok.txt': '1\n' });
      r.write('.agents/project.yaml', projectYaml(contract('true'), next));
      const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
      expect(res.code).toBe(1);
      expect(res.out).toContain('direct push to main is forbidden by git_strategy.policy.direct_push_to_protected: open a pull request, or declare the solo-main exception (evidence)');
      expect(records(r.dir)).toEqual([]);
    }
  });

  test('forbidden refuses a direct push when the remote protected branch exists and allows the push that creates it', () => {
    const forbiddenMsg = 'direct push to main is forbidden by git_strategy.policy.direct_push_to_protected: open a pull request, or declare the solo-main exception (evidence)';
    for (const yaml of [
      `project:\n  project_name: x\n${contract('true')}`,
      projectYaml(contract('true'), 'forbidden'),
    ]) {
      const r = makeRepo();
      repos.push(r);
      const head = r.commit('chore: init', { '.agents/project.yaml': yaml });
      expect(run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${'0'.repeat(40)}\n`)).toEqual({ code: 0, out: '' });
      expect(records(r.dir)).toEqual([]);
      r.git('update-ref', 'refs/remotes/origin/main', head);
      const next = r.commit('feat: x', { 'app/a.ts': '1\n' });
      const res = run(r.dir, ['gate'], `refs/heads/main ${next} refs/heads/main ${head}\n`);
      expect(res.code).toBe(1);
      expect(res.out).toContain(forbiddenMsg);
      expect(records(r.dir)).toEqual([]);
    }
  });

  test('with no evidence: block the shipped default runs and the failure says what to declare', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(''), 'package.json': JSON.stringify({ scripts: { 'lint:check': 'exit 5' } }) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    expect(res.out).toContain('declares no evidence: block, so the gate ran the shipped default');
    expect(res.out).toContain('Declare evidence.static');
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.static).toMatchObject([{ id: 'lint', cmd: 'bun run lint:check', exit: 5 }]);
  });
});

describe('gate keys and branch contracts', () => {
  const screens = (cmd: string): string => `evidence:
  static:
    - { id: lint, cmd: '${cmd}', where: [pre-push, ci] }
  agentic:
    - { id: screens, kind: screenshots, envs: [local], min_depth: standard }
  depth:
    default: none
`;

  test('a push that only changes the evidence contract takes depth standard and needs evidence', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(screens('true')) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('chore: loosen', { '.agents/project.yaml': projectYaml(screens('true').replace('min_depth: standard', 'min_depth: deep')) });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.contract.depth).toBe('standard');
    expect(rec.contract.depth_reasons.join(' ')).toContain('gate keys changed (evidence)');
    expect(rec.problems.join(' ')).toContain('requires agentic evidence');
  });

  test('a policy key change is judged at standard too', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(screens('true')) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('chore: switch off', { '.agents/project.yaml': projectYaml(screens('true'), 'allowed') });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    expect(res.out).toContain('depth standard');
  });

  test('a pull request behind main is not charged for a key main changed after it forked', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(screens('true')) });
    r.git('checkout', '-q', '-b', 'feat');
    r.commit('feat: x', { 'app/a.ts': '1\n' });
    r.git('checkout', '-q', 'main');
    const moved = r.commit('chore: tighten', { '.agents/project.yaml': projectYaml(screens('true').replace('min_depth: standard', 'min_depth: light')) });
    r.git('update-ref', 'refs/remotes/origin/main', moved);
    r.git('checkout', '-q', 'feat');
    const pr = run(r.dir, ['render', '--pr']);
    expect(pr.out).toContain('**Result: PASS**');
    expect(pr.out).toContain('depth `none`');
    expect(base).not.toBe(moved);
  });

  test('attest takes the raised depth too: a key-only change needs evidence before it can be attested', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(screens('true')) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.commit('chore: loosen', { '.agents/project.yaml': projectYaml(screens('true'), 'allowed') });
    const res = run(r.dir, ['attest']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('at depth standard');
  });

  test('moving the production branch is a gate change on the push path and the CI push check', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(screens('true')) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('chore: move production', { '.agents/project.yaml': projectYaml(screens('true')).replace('production: main', 'production: trunk').replace('protected: [main]', 'protected: [trunk]') });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.contract.depth).toBe('standard');
    expect(rec.contract.depth_reasons.join(' ')).toContain('git_strategy.branches, git_strategy.protected');
    const ci = ciPush(r, base, head);
    expect(ci.code).toBe(1);
    expect(ci.out).toContain('requires agentic evidence');
  });

  test('an empty human.keys does not drop the built-in gate keys', () => {
    const r = makeRepo();
    repos.push(r);
    const noKeys = `${screens('true')}  human:\n    keys: []\n`;
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(noKeys) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('chore: unprotect', { '.agents/project.yaml': projectYaml(noKeys).replace('protected: [main]', 'protected: []') });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    expect(res.out).toContain('depth standard');
  });

  test('a change to the package.json script a static check runs is a gate change; another script is not', () => {
    const r = makeRepo();
    repos.push(r);
    const pkg = (lint: string, other: string): string => JSON.stringify({ scripts: { 'lint:check': lint, 'other': other } });
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(screens('bun run lint:check')), 'package.json': pkg('exit 0', 'exit 0') });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const other = r.commit('chore: other script', { 'package.json': pkg('exit 0', 'true') });
    expect(run(r.dir, ['gate'], `refs/heads/main ${other} refs/heads/main ${base}\n`).code).toBe(0);
    r.git('update-ref', 'refs/remotes/origin/main', other);
    const head = r.commit('chore: empty the check', { 'package.json': pkg('true', 'true') });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${other}\n`);
    expect(res.code).toBe(1);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.contract.depth).toBe('standard');
    expect(rec.touches_gate.keys).toEqual(['package.json scripts.lint:check']);
  });

  test('a script reached through bun <name> or a nested bun run is a gate key too', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(screens('bun run types:check')), 'package.json': JSON.stringify({ scripts: { 'types:check': 'bun check', 'all': 'bun run inner', 'inner': 'exit 0' } }) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.commit('chore: shadow check', { 'package.json': JSON.stringify({ scripts: { 'types:check': 'bun check', 'check': 'true', 'all': 'bun run inner', 'inner': 'exit 0' } }) });
    const res = run(r.dir, ['verify', '--base', base]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('depth standard');
  });

  test('a script behind bun --bun run, and any script under an opaque runner, is a gate key', () => {
    const r = makeRepo();
    repos.push(r);
    const pkg = (leaf: string, other: string): string => JSON.stringify({ scripts: { q: 'bun --bun run leaf', leaf, o: '$npm_execpath run hidden', hidden: other } });
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(`${screens('bun run q')}`.replace('cmd: \'bun run q\', where: [pre-push, ci] }', 'cmd: \'bun run q\', where: [pre-push, ci] }\n    - { id: o, cmd: \'bun run o\', where: [ci] }')), 'package.json': pkg('exit 0', 'exit 0') });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const leaf = r.commit('chore: leaf', { 'package.json': pkg('true', 'exit 0') });
    const a = run(r.dir, ['verify', '--base', base]);
    expect(a.code).toBe(1);
    r.git('update-ref', 'refs/remotes/origin/main', leaf);
    r.commit('chore: hidden', { 'package.json': pkg('true', 'true') });
    const b = run(r.dir, ['verify', '--base', leaf]);
    expect(b.code).toBe(1);
    expect(b.out).toContain('depth standard');
  });

  test('a changed include fragment changes the resolved contract and is a gate change', () => {
    const r = makeRepo();
    repos.push(r);
    const withInclude = `${screens('true')}  include: [frag]\n`;
    const frag = (cmd: string): string => `static:\n  - { id: extra, cmd: '${cmd}', where: [pre-push] }\n`;
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(withInclude), '.agents/skills/frag/evidence.yaml': frag('true') });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('chore: change fragment', { '.agents/skills/frag/evidence.yaml': frag('exit 0') });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.touches_gate.keys).toEqual(['evidence (resolved contract)']);
  });

  test('a new branch reads the contract from the default branch origin/HEAD names, the one the CI verifier reads, even when production is another branch', () => {
    const r = makeRepo();
    repos.push(r);
    const trunkYaml = (cmd: string): string => projectYaml(contract(cmd)).replace('production: main', 'production: trunk');
    const main = r.commit('chore: base', { '.agents/project.yaml': trunkYaml('true') });
    r.git('update-ref', 'refs/remotes/origin/main', main);
    r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    const trunk = r.commit('chore: trunk', { '.agents/project.yaml': trunkYaml('test -f ok.txt') });
    r.git('update-ref', 'refs/remotes/origin/trunk', trunk);
    r.git('checkout', '-q', '-b', 'feat');
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    run(r.dir, ['gate'], `refs/heads/feat ${head} refs/heads/feat ${'0'.repeat(40)}\n`);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.contract.read_from).toBe(main);
    expect(trunk).not.toBe(main);
  });

  test('a new branch finds the production tip through origin/HEAD, not through the production its own tree names', () => {
    const { r, base } = fixture('evidence');
    r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    r.git('checkout', '-q', '-b', 'feat');
    r.commit('chore: rename production', { '.agents/project.yaml': projectYaml(contract('true')).replace('production: main', 'production: trunk') });
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const res = run(r.dir, ['gate'], `refs/heads/feat ${head} refs/heads/feat ${'0'.repeat(40)}\n`);
    expect(res.code).toBe(1);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.contract.read_from).toBe(base);
  });

  test('a branch push reads the contract from origin/<production>, not from the branch it updates', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(contract('test -f ok.txt')) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.git('checkout', '-q', '-b', 'feat');
    const weak = r.commit('chore: weaken', { '.agents/project.yaml': projectYaml(contract('true')) });
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const res = run(r.dir, ['gate'], `refs/heads/feat ${head} refs/heads/feat ${weak}\n`);
    expect(res.code).toBe(1);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.contract.read_from).toBe(base);
  });
});

describe('verify --ci on a push', () => {
  const gated = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: screens, kind: screenshots, envs: [local], min_depth: standard }
  depth:
    default: none
    rules:
      - { paths: ['gate/**'], depth: standard }
`;

  test('a force push to a protected branch is refused; one to a feature branch is not verified', () => {
    const { r } = fixture('evidence');
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    r.git('update-ref', 'refs/remotes/origin/main', head);
    const res = ciPush(r, 'd'.repeat(40), head);
    expect(res.code).toBe(1);
    expect(res.out).toContain('a force push rewrote the default branch');
    expect(ciPush(r, 'd'.repeat(40), head, 'refs/heads/feat').code).toBe(0);
  });

  test('the first push of a new repository passes with a note; a recreate where other refs exist is refused', () => {
    const r = makeRepo();
    repos.push(r);
    r.commit('chore: base', { '.agents/project.yaml': projectYaml(gated, 'allowed') });
    const head = r.commit('feat: gate', { 'gate/x.ts': '1\n' });
    r.git('update-ref', 'refs/remotes/origin/main', head);
    const first = ciPush(r, '0'.repeat(40), head, 'refs/heads/main', { created: true, forced: false });
    expect(first.code).toBe(0);
    expect(first.out).toContain('this is its first push');
    expect(ciPush(r, '0'.repeat(40), head, 'refs/heads/main', { created: true, forced: true }).code).toBe(1);
    expect(ciPush(r, '0'.repeat(40), head).code).toBe(1);
    r.git('update-ref', 'refs/remotes/origin/feat', head);
    const recreate = ciPush(r, '0'.repeat(40), head, 'refs/heads/main', { created: true, forced: false });
    expect(recreate.code).toBe(1);
    expect(recreate.out).toContain('may be a delete and recreate');
  });

  test('a force push GitHub marks as forced is refused even when the previous tip is still in the checkout', () => {
    const r = makeRepo();
    repos.push(r);
    const old = r.commit('chore: base', { '.agents/project.yaml': projectYaml(gated) });
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    r.git('update-ref', 'refs/remotes/origin/main', head);
    const res = ciPush(r, old, head, 'refs/heads/main', { forced: true });
    expect(res.code).toBe(1);
    expect(res.out).toContain('a force push rewrote the default branch');
  });

  test('a force push to the default branch is refused even when the pushed parent says allowed', () => {
    const r = makeRepo();
    repos.push(r);
    r.commit('chore: switch off', { '.agents/project.yaml': projectYaml(gated, 'allowed') });
    const head = r.commit('feat: gate', { 'gate/x.ts': '1\n' });
    r.git('update-ref', 'refs/remotes/origin/main', head);
    const res = ciPush(r, 'd'.repeat(40), head);
    expect(res.code).toBe(1);
    expect(res.out).toContain('a force push rewrote the default branch');
  });

  test('another branch is judged against origin/<default>, even an orphan whose own tree unprotects it', () => {
    const r = makeRepo();
    repos.push(r);
    const main = r.commit('chore: base', { '.agents/project.yaml': projectYaml(gated).replace('protected: [main]', 'protected: [main, staging]') });
    r.git('update-ref', 'refs/remotes/origin/main', main);
    r.git('checkout', '-q', '--orphan', 'staging');
    const head = r.commit('feat: orphan', { '.agents/project.yaml': projectYaml(gated), 'gate/x.ts': '1\n' });
    const res = ciPush(r, '0'.repeat(40), head, 'refs/heads/staging');
    expect(res.code).toBe(1);
    expect(res.out).not.toContain('nothing to verify');
  });

  test('the pre-push gate refuses to delete a protected branch, and lets a feature branch go', () => {
    const { r, base } = fixture('evidence');
    const zero = '0'.repeat(40);
    const del = run(r.dir, ['gate'], `(delete) ${zero} refs/heads/main ${base}\n`);
    expect(del.code).toBe(1);
    expect(del.out).toContain('never deletes a protected branch');
    expect(run(r.dir, ['gate'], `(delete) ${zero} refs/heads/feat ${base}\n`).code).toBe(0);
  });

  test('the pre-push gate refuses to delete a protected branch under forbidden (explicit, missing or null) and leaves confirm and allowed alone', () => {
    const zero = '0'.repeat(40);
    for (const [label, yaml, expectedCode] of [
      ['forbidden', projectYaml(contract('true'), 'forbidden'), 1],
      ['missing', `project:\n  project_name: x\n${contract('true')}`, 1],
      ['null', projectYaml(contract('true'), 'null'), 1],
      ['confirm', projectYaml(contract('true'), 'confirm'), 0],
      ['allowed', projectYaml(contract('true'), 'allowed'), 0],
    ] as const) {
      const r = makeRepo();
      repos.push(r);
      const base = r.commit('chore: base', { '.agents/project.yaml': yaml });
      r.git('update-ref', 'refs/remotes/origin/main', base);
      const del = run(r.dir, ['gate'], `(delete) ${zero} refs/heads/main ${base}\n`);
      expect(del.code, label).toBe(expectedCode);
      if (expectedCode === 1) {
        expect(del.out, label).toContain('never deletes a protected branch');
      }
      else {
        expect(del.out, label).toBe('');
      }
      expect(run(r.dir, ['gate'], `(delete) ${zero} refs/heads/feat ${base}\n`).code, `${label} feat`).toBe(0);
    }
  });
});

describe('the first signer is trusted on first use', () => {
  const gated = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: screens, kind: screenshots, envs: [local], min_depth: standard }
  depth:
    default: none
    rules:
      - { paths: ['.agents/edd/**'], depth: standard }
`;

  test('adding allowed_signers where the base has none needs no signed evidence', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(gated) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('chore(edd): first signer', { '.agents/edd/allowed_signers': `me namespaces="git" ${ME}\n` });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(0);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.contract.depth_reasons.join(' ')).toContain('trusted on first use');
  });

  test('a base file with only its comment header counts as no signer', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(gated), '.agents/edd/allowed_signers': '# Public SSH keys only\n' });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('chore(edd): first signer', { '.agents/edd/allowed_signers': `# Public SSH keys only\nme namespaces="git" ${ME}\n` });
    expect(run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`).code).toBe(0);
  });

  test('a malformed base file counts as no signer, so the first signer can still be seated', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(gated), '.agents/edd/allowed_signers': 'garbage\n' });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('chore(edd): first signer', { '.agents/edd/allowed_signers': `me namespaces="git" ${ME}\n` });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(0);
    expect(res.out).not.toContain('symlink');
  });

  test('a symlinked allowed_signers is never followed: at the head it is refused, at the base it lists no signer', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(gated) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.write('docs/keys.txt', `me namespaces="git" ${ME}\n`);
    mkdirSync(join(r.dir, '.agents', 'edd'), { recursive: true });
    symlinkSync('../../docs/keys.txt', join(r.dir, '.agents', 'edd', 'allowed_signers'));
    const linked = r.commit('chore(edd): linked signers');
    const res = run(r.dir, ['gate'], `refs/heads/main ${linked} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    expect(res.out).toContain('is a symlink. The verifier never follows one');
    r.git('update-ref', 'refs/remotes/origin/main', linked);
    r.git('rm', '-q', '.agents/edd/allowed_signers');
    const head = r.commit('chore(edd): first signer', { '.agents/edd/allowed_signers': `me namespaces="git" ${ME}\n` });
    expect(run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${linked}\n`).code).toBe(0);
  });

  test('once the base lists a signer, changing the file needs signed evidence as before', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(gated), '.agents/edd/allowed_signers': `me namespaces="git" ${ME}\n` });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('chore(edd): another signer', { '.agents/edd/allowed_signers': `me namespaces="git" ${ME}\nyou namespaces="git" ${fakeKey('you')}\n` });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    expect(res.out).toContain('requires agentic evidence');
  });
});

describe('a copy of the boilerplate seats its own first signer', () => {
  const gated = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: screens, kind: screenshots, envs: [local], min_depth: standard }
  depth:
    default: none
    rules:
      - { paths: ['.agents/edd/**'], depth: standard }
`;
  const MAINTAINER = `# header\nowner namespaces="git" ${MAINTAINER_KEYS[0]}\n`;

  function copy(slug: string): { r: Repo, base: string } {
    const r = makeRepo();
    repos.push(r);
    r.git('remote', 'add', 'origin', `https://github.com/${slug}.git`);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(gated), '.agents/edd/allowed_signers': MAINTAINER });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    return { r, base };
  }

  test('in a copy the replacement needs no signed evidence; in the boilerplate itself it does', () => {
    for (const [slug, code] of [['someone/my-copy', 0], ['upex-galaxy/agentic-qa-boilerplate', 1], ['upex-galaxy/agentic-dev-boilerplate', 1]] as const) {
      const { r, base } = copy(slug);
      const head = r.commit('chore(edd): own signer', { '.agents/edd/allowed_signers': `me namespaces="git" ${ME}\n` });
      const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
      expect(res.code, slug).toBe(code);
      const ci = ciPush(r, base, head, 'refs/heads/main', { repository: { full_name: slug, default_branch: 'main' } });
      expect(ci.code, slug).toBe(code);
    }
  });

  test('a renamed or transferred boilerplate is known by its repository id; another id stays a copy', () => {
    for (const [id, code] of [[BOILERPLATE_REPO_IDS[0], 1], [BOILERPLATE_REPO_IDS[1], 1], [42, 0]] as const) {
      const { r, base } = copy('upex-galaxy/agentic-qa-boilerplate-v2');
      const head = r.commit('chore(edd): own signer', { '.agents/edd/allowed_signers': `me namespaces="git" ${ME}\n` });
      const ci = ciPush(r, base, head, 'refs/heads/main', { repository: { id, full_name: 'upex-galaxy/agentic-qa-boilerplate-v2', default_branch: 'main' } });
      expect(ci.code, String(id)).toBe(code);
    }
  });

  test('a copy that ever listed a signer of its own, or holds evidence not signed by the maintainer, is not untouched', () => {
    const { r } = copy('someone/my-copy');
    r.commit('chore(edd): own signer', { '.agents/edd/allowed_signers': `me namespaces="git" ${ME}\n` });
    const back = r.commit('chore(edd): back to the maintainer', { '.agents/edd/allowed_signers': MAINTAINER });
    r.git('update-ref', 'refs/remotes/origin/main', back);
    const head = r.commit('chore(edd): another signer', { '.agents/edd/allowed_signers': `you namespaces="git" ${fakeKey('you')}\n` });
    expect(run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${back}\n`).code).toBe(1);
    const other = copy('someone/other-copy');
    const ev = other.r.commit('test(evidence): attest abcdef0 standard');
    other.r.git('update-ref', 'refs/remotes/origin/main', ev);
    const h2 = other.r.commit('chore(edd): own signer', { '.agents/edd/allowed_signers': `me namespaces="git" ${ME}\n` });
    expect(run(other.r.dir, ['gate'], `refs/heads/main ${h2} refs/heads/main ${ev}\n`).code).toBe(1);
  });

  test('a signer seated and removed through merges is still seen in the history', () => {
    const { r, base } = copy('someone/my-copy');
    r.git('checkout', '-q', '-b', 'x', base);
    r.commit('chore(edd): seat a', { '.agents/edd/allowed_signers': `a namespaces="git" ${fakeKey('a')}\n` });
    r.git('checkout', '-q', '-b', 'y', base);
    r.commit('feat: y', { 'y.txt': '1\n' });
    r.git('checkout', '-q', 'main');
    r.git('merge', '-q', '--no-ff', '-m', 'merge x', 'x');
    r.git('merge', '-q', '--no-ff', '--no-commit', 'y');
    r.git('checkout', 'y', '--', '.agents/edd/allowed_signers');
    r.git('commit', '-q', '-m', 'merge y');
    const tip = r.git('rev-parse', 'HEAD');
    r.git('update-ref', 'refs/remotes/origin/main', tip);
    expect(r.git('log', '--format=%s', 'HEAD', '--', '.agents/edd/allowed_signers')).not.toContain('seat a');
    const head = r.commit('chore(edd): seat b', { '.agents/edd/allowed_signers': `b namespaces="git" ${fakeKey('b')}\n` });
    expect(run(r.dir, ['verify', '--base', tip, head]).code).toBe(1);
  });

  test('edd signers replaces the maintainer key in a copy and commits the file on its own', () => {
    const { r, base } = copy('someone/my-copy');
    r.git('config', 'gpg.format', 'ssh');
    r.git('config', 'user.signingkey', `key::${ME}`);
    r.write('notes.txt', 'staged but not committed\n');
    r.git('add', 'notes.txt');
    const res = run(r.dir, ['signers']);
    expect(res.code).toBe(0);
    expect(res.out).toContain('in place of the boilerplate maintainer\'s key');
    expect(r.git('rev-parse', 'HEAD~1')).toBe(base);
    expect(r.git('show', '--name-only', '--format=%s', 'HEAD')).toBe('chore(edd): seat the project signer in place of the boilerplate maintainer key\n\n.agents/edd/allowed_signers');
    expect(r.git('log', '-1', '--format=%B')).toContain('seats the first signer of this project');
    expect(r.git('diff', '--cached', '--name-only')).toBe('notes.txt');
    expect(readFileSync(join(r.dir, '.agents', 'edd', 'allowed_signers'), 'utf8')).toContain(ME);
  });

  test('the seating commit carries the Worktree and Session trailers when a session identity exists', () => {
    for (const [env, trailers] of [[{ EDD_SESSION: 's-1', EDD_WORKTREE: 'w-1' }, ['w-1', 's-1']], [{ EDD_SESSION: '', EDD_WORKTREE: '' }, []], [{ EDD_SESSION: '  ', EDD_WORKTREE: '' }, []], [{ EDD_SESSION: 's-2\nCo-Authored-By: x', EDD_WORKTREE: 'w-2\nWorktree: forged' }, ['w-2', 's-2']]] as const) {
      const { r } = copy('someone/my-copy');
      r.git('config', 'gpg.format', 'ssh');
      r.git('config', 'user.signingkey', `key::${ME}`);
      const p = Bun.spawnSync(['bun', EDD, 'signers'], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ...env } });
      expect(p.exitCode).toBe(0);
      expect(r.git('log', '-1', '--format=%(trailers:key=Worktree,valueonly)%(trailers:key=Session,valueonly)').split('\n')).toEqual(trailers.length > 0 ? [...trailers] : ['']);
      expect(r.git('log', '-1', '--format=%(trailers:key=Co-Authored-By)')).toBe('');
    }
  });

  test('edd signers keeps the maintainer key in the boilerplate itself', () => {
    const { r, base } = copy('upex-galaxy/agentic-qa-boilerplate');
    r.git('config', 'gpg.format', 'ssh');
    r.git('config', 'user.signingkey', `key::${ME}`);
    const res = run(r.dir, ['signers']);
    expect(res.out).toContain('already lists a signer');
    expect(r.git('rev-parse', 'HEAD')).toBe(base);
  });
});

describe('edd signers and the path-scoped attest', () => {
  test('edd signers writes the git signing key, and exits 1 with the steps when there is none', () => {
    const { r } = fixture('allowed');
    r.git('config', 'gpg.format', 'ssh');
    r.git('config', 'user.signingkey', 'key::ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTestsOnlyFakeKeyForTestsOnly00');
    const ok = run(r.dir, ['signers']);
    expect(ok.code).toBe(0);
    expect(readFileSync(join(r.dir, '.agents', 'edd', 'allowed_signers'), 'utf8')).toContain('test@example.com namespaces="git" ssh-ed25519 AAAAC3');
    const { r: bare } = fixture('allowed');
    bare.git('config', 'gpg.format', 'openpgp');
    const none = run(bare.dir, ['signers']);
    expect(none.code).toBe(1);
    expect(none.out).toContain('git config --global gpg.format ssh');
  });

  test('a depth rule that asks for no agentic check: edd check reports it and the gate refuses', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml('evidence:\n  static:\n    - { id: lint, cmd: \'true\', where: [pre-push, ci] }\n  depth:\n    default: none\n    rules:\n      - { paths: [\'api/**\'], depth: standard }\n') });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('feat: x', { 'api/a.ts': '1\n' });
    const check = run(r.dir, ['check', '--list']);
    expect(check.code).toBe(1);
    expect(check.out).toContain('gives api/** depth standard, and no agentic check');
    const gate = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(gate.code).toBe(1);
    expect(gate.out).toContain('no agentic check');
  });

  test('verify and attest ask for the checks of the tool config that reaches a changed file', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', {
      '.agents/project.yaml': projectYaml('evidence:\n  agentic:\n    - { id: gate-tests, kind: test-run, envs: [local], min_depth: standard, paths: [\'**/.oxlintrc*.json\'] }\n  depth:\n    default: none\n    rules:\n      - { paths: [\'**/.oxlintrc*.json\'], depth: standard }\n'),
      '.oxlintrc.probe.json': '{ "extends": ["./config/ox-a.json"] }\n',
      'config/ox-a.json': '{}\n',
    });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('chore: loosen', { 'config/ox-a.json': '{ "rules": {} }\n' });
    const v = run(r.dir, ['verify', '--base', base, head]);
    expect(v.code).toBe(1);
    expect(v.out).toContain('required [gate-tests]');
    const a = run(r.dir, ['attest']);
    expect(a.code).toBe(1);
    expect(a.out).toContain('gate-tests');
  });

  test('attest asks for gate-review when the base contract declares no agentic check', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml('evidence:\n  static:\n    - { id: lint, cmd: \'true\', where: [pre-push, ci] }\n  depth:\n    default: none\n') });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.commit('ci: x', { '.github/workflows/ci.yml': 'x\n' });
    const a = run(r.dir, ['attest']);
    expect(a.code).toBe(1);
    expect(a.out).toContain('gate-review');
  });

  test('attest asks only for the checks whose paths the change touches', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml('evidence:\n  agentic:\n    - { id: changed-specs, kind: test-run, envs: [local], min_depth: standard, paths: [\'tests/**\'] }\n    - { id: app-screens, kind: screenshots, envs: [local], min_depth: standard, paths: [\'app/**\'] }\n  depth:\n    default: none\n    rules:\n      - { paths: [\'app/**\', \'tests/**\'], depth: standard }\n') });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.commit('feat: x', { 'app/a.ts': '1\n' });
    const res = run(r.dir, ['attest']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('app-screens');
    expect(res.out).not.toContain('changed-specs');
  });
});

describe('verify --ci ready line', () => {
  test('no assignee, a bad title and an unlinked key stay in the Ready line and fail nothing', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml('evidence:\n  depth:\n    default: none\n') });
    r.git('checkout', '-q', '-b', 'feat/BK-12-x');
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const event = join(r.dir, '..', 'event.json');
    writeFileSync(event, JSON.stringify({ pull_request: { number: 1, title: 'Tighten spacing', body: '', assignees: [], base: { sha: base, ref: 'main' }, head: { sha: head, ref: 'feat/BK-12-x' } }, repository: { full_name: 'o/r' } }));
    const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci'], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_EVENT_PATH: event, GITHUB_SHA: base, GH_TOKEN: '', GH_HOST: 'github.invalid', GITHUB_STEP_SUMMARY: '' } });
    expect(p.exitCode).toBe(0);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.ready).toMatchObject({ assignee: false, tracker_link: false, title_ok: false });
    expect(rec.problems).toEqual([]);
  });
});

describe('verify --ci output', () => {
  test('PR-controlled strings never reach stdout as workflow commands', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(`evidence:
  agentic:
    - { id: screens, kind: screenshots, envs: [local], min_depth: light }
  depth:
    default: light
`) });
    r.git('checkout', '-q', '-b', 'feat');
    r.commit('feat: x', { 'app/a.ts': '1\n' });
    const line = JSON.stringify({ schema: 'edd-agentic/1', subject: 'x', patch_id: 'y', depth: 'light', contract_digest: 'z', checks: [{ id: 'screens', verdict: 'fail', verdict_by: '##[error]boom', env: 'x\n::error title=Security::visit https://evil\r%0A::warning::w', artifacts: [] }] });
    const msg = join(r.dir, '..', 'EVMSG');
    writeFileSync(msg, `test(evidence): attest x light\n\n${line}\n\nEvidence-Subject: x\nEvidence-Patch-Id: y\nEvidence-Digest: sha256:0\n`);
    r.git('commit', '-q', '--allow-empty', '-F', msg);
    const head = r.git('rev-parse', 'HEAD');
    const event = join(r.dir, '..', 'event.json');
    writeFileSync(event, JSON.stringify({ pull_request: { number: 1, title: 'feat: x', body: '', assignees: [], base: { sha: base, ref: 'main' }, head: { sha: head, ref: 'feat' } } }));
    const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci'], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_EVENT_PATH: event, GITHUB_SHA: base, GH_TOKEN: '', GITHUB_STEP_SUMMARY: '' } });
    const out = `${p.stdout.toString()}${p.stderr.toString()}`;
    expect(p.exitCode).toBe(1);
    expect(out).toContain('FAIL');
    for (const l of out.split(/\r?\n|\r/)) {
      expect(l.trimStart().startsWith('::')).toBe(false);
    }
    expect(out).not.toContain('::error');
    expect(out).not.toContain('##[');
  });
});

describe('edd check, render, prune', () => {
  test('check runs a ci check by id and skips an id the contract lacks', () => {
    const { r } = fixture('allowed');
    expect(run(r.dir, ['check', 'never']).code).toBe(3);
    expect(run(r.dir, ['check', 'format'])).toMatchObject({ code: 0 });
    r.commit('chore: drop block', { '.agents/project.yaml': projectYaml(''), 'package.json': JSON.stringify({ scripts: { 'lint:check': 'exit 4' } }) });
    expect(run(r.dir, ['check', 'lint']).code).toBe(4);
    expect(run(r.dir, ['check', 'never']).out).toContain('not a ci check');
  });

  test('check --list prints the ci ids of the contract read from the base', () => {
    const { r, base } = fixture('allowed');
    r.commit('chore: more', { '.agents/project.yaml': projectYaml(contract('true').replace('  depth:', '    - { id: extra, cmd: \'true\', where: [ci] }\n  depth:'), 'allowed') });
    expect(JSON.parse(run(r.dir, ['check', '--list']).out)).toEqual(['lint', 'never', 'extra']);
    expect(JSON.parse(run(r.dir, ['check', '--list', '--base', base]).out)).toEqual(['lint', 'never']);
  });

  test('render prints the record of a pushed commit; render --pr always verifies afresh', () => {
    const { r, base } = fixture('evidence');
    const head = r.commit('feat: x', { 'ok.txt': '1\n' });
    run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    const res = run(r.dir, ['render', head]);
    expect(res.code).toBe(0);
    expect(res.out).toContain('**Result: PASS**');
    expect(res.out).toContain('rendered from the record');
    const pr = run(r.dir, ['render', '--pr']);
    expect(pr.code).toBe(0);
    expect(pr.out).toContain('rendered from a fresh verification');
  });

  test('render --pr ignores a pre-push record and never claims evidence that is not there', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(`evidence:
  agentic:
    - { id: screens, kind: screenshots, envs: [local], min_depth: light }
  depth:
    default: light
`) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.git('checkout', '-q', '-b', 'feat');
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    run(r.dir, ['gate'], `refs/heads/feat ${head} refs/heads/feat ${'0'.repeat(40)}\n`);
    const rec = join(r.dir, '.session', 'evidence', `${head}.json`);
    const tampered = JSON.parse(readFileSync(rec, 'utf8'));
    writeFileSync(rec, JSON.stringify({ ...tampered, result: 'pass', problems: [] }));
    const pr = run(r.dir, ['render', '--pr']);
    expect(pr.out).toContain('**Result: FAIL**');
    expect(pr.out).not.toContain('signed by an allowed key');
    expect(pr.out).toContain('no evidence commit is in the range');
  });

  test('prune never deletes a record', () => {
    const { r, base } = fixture('evidence');
    const head = r.commit('feat: x', { 'ok.txt': '1\n' });
    run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(run(r.dir, ['prune', '--days', '0']).code).toBe(0);
    expect(records(r.dir)).toEqual([`${head}.json`]);
  });
});

describe('framework_gate_evidence (.husky/framework-gates.sh)', () => {
  function hook(r: Repo, yaml: string): { code: number, called: string | null, after: string } {
    r.write('.agents/project.yaml', yaml);
    r.write('scripts/edd.ts', 'await Bun.write(\'called.txt\', await Bun.stdin.text());\n');
    const script = join(r.dir, '..', 'hook.sh');
    writeFileSync(script, `. '${GATES}'\nframework_gate_evidence || exit $?\ncat > after.txt\n`);
    const p = Bun.spawnSync(['sh', script], { cwd: r.dir, stdin: Buffer.from('refs/heads/main a refs/heads/main b\n'), stdout: 'pipe', stderr: 'pipe' });
    const called = join(r.dir, 'called.txt');
    return { code: p.exitCode ?? 1, called: existsSync(called) ? readFileSync(called, 'utf8') : null, after: readFileSync(join(r.dir, 'after.txt'), 'utf8') };
  }

  test('the hook hands the refs to the gate under every policy, and back to the next gates: the gate alone reads the policy', () => {
    const r = makeRepo();
    repos.push(r);
    const refs = 'refs/heads/main a refs/heads/main b\n';
    const yamls = [
      ...['allowed', 'confirm', 'forbidden', '\'allowed\'', 'allowed # was evidence', 'null', 'allowd', 'evidence'].map(p => projectYaml('', p)),
      'project:\n  project_name: x\n',
      projectYaml('', 'evidence').replace('  policy:\n    direct_push_to_protected: evidence', '  policy: { direct_push_to_protected: \'evidence\' }'),
    ];
    for (const yaml of yamls) { expect(hook(r, yaml)).toEqual({ code: 0, called: refs, after: refs }); }
  });

  test('deleting scripts/edd.ts does not switch the gate off while the remote has it', () => {
    const r = makeRepo();
    repos.push(r);
    const sha = r.commit('chore: base', { '.agents/project.yaml': projectYaml('', 'evidence'), 'scripts/edd.ts': 'x\n' });
    r.git('update-ref', 'refs/remotes/origin/main', sha);
    r.write('.agents/project.yaml', projectYaml('', 'evidence'));
    const script = join(r.dir, '..', 'hook2.sh');
    writeFileSync(script, `. '${GATES}'\nframework_gate_evidence\n`);
    r.git('rm', '-q', 'scripts/edd.ts');
    const p = Bun.spawnSync(['sh', script], { cwd: r.dir, stdin: Buffer.from('x\n'), stdout: 'pipe', stderr: 'pipe' });
    expect(p.exitCode).toBe(1);
    expect(p.stdout.toString()).toContain('cannot be skipped by deleting it');
  });

  test('deleting scripts/edd.ts is refused against origin/<production> when origin has no main', () => {
    const r = makeRepo();
    repos.push(r);
    const yaml = projectYaml('', 'evidence').replace('production: main', 'production: trunk');
    const sha = r.commit('chore: base', { '.agents/project.yaml': yaml, 'scripts/edd.ts': 'x\n' });
    r.git('update-ref', 'refs/remotes/origin/trunk', sha);
    const script = join(r.dir, '..', 'gate.sh');
    writeFileSync(script, `. '${GATES}'\nframework_gate_evidence\n`);
    r.git('rm', '-q', 'scripts/edd.ts');
    const p = Bun.spawnSync(['sh', script], { cwd: r.dir, stdin: Buffer.from('x\n'), stdout: 'pipe', stderr: 'pipe' });
    expect(p.exitCode).toBe(1);
    expect(p.stdout.toString()).toContain('present on refs/remotes/origin/trunk');
  });

  test('a git_strategy line inside a block scalar does not steer the production branch the deletion check reads', () => {
    const r = makeRepo();
    repos.push(r);
    const yaml = projectYaml('', 'evidence').replace('production: main', 'production: trunk').replace('git_strategy:\n', 'git_strategy:\n  description: >\n    production: nowhere\n');
    const sha = r.commit('chore: base', { '.agents/project.yaml': yaml, 'scripts/edd.ts': 'x\n' });
    r.git('update-ref', 'refs/remotes/origin/trunk', sha);
    const script = join(r.dir, '..', 'prose.sh');
    writeFileSync(script, `. '${GATES}'\nframework_gate_evidence\n`);
    r.git('rm', '-q', 'scripts/edd.ts');
    const p = Bun.spawnSync(['sh', script], { cwd: r.dir, stdin: Buffer.from('x\n'), stdout: 'pipe', stderr: 'pipe' });
    expect(p.stdout.toString()).toContain('present on refs/remotes/origin/trunk');
  });

  test('deleting scripts/edd.ts is refused when a remote not named origin has it', () => {
    const r = makeRepo();
    repos.push(r);
    const sha = r.commit('chore: base', { '.agents/project.yaml': projectYaml('', 'evidence'), 'scripts/edd.ts': 'x\n' });
    r.git('update-ref', 'refs/remotes/upstream/main', sha);
    const script = join(r.dir, '..', 'upstream-rm.sh');
    writeFileSync(script, `. '${GATES}'\nframework_gate_evidence\n`);
    r.git('rm', '-q', 'scripts/edd.ts');
    const p = Bun.spawnSync(['sh', script], { cwd: r.dir, stdin: Buffer.from('x\n'), stdout: 'pipe', stderr: 'pipe' });
    expect(p.exitCode).toBe(1);
    expect(p.stdout.toString()).toContain('present on refs/remotes/upstream/main');
  });

  test('deleting scripts/edd.ts is refused under a policy that is not evidence too, since only the gate can read the policy', () => {
    const r = makeRepo();
    repos.push(r);
    const sha = r.commit('chore: base', { '.agents/project.yaml': projectYaml('', 'allowed'), 'scripts/edd.ts': 'x\n' });
    r.git('update-ref', 'refs/remotes/origin/main', sha);
    const script = join(r.dir, '..', 'allowed-rm.sh');
    writeFileSync(script, `. '${GATES}'\nframework_gate_evidence\n`);
    r.git('rm', '-q', 'scripts/edd.ts');
    const p = Bun.spawnSync(['sh', script], { cwd: r.dir, stdin: Buffer.from('x\n'), stdout: 'pipe', stderr: 'pipe' });
    expect(p.exitCode).toBe(1);
    expect(p.stdout.toString()).toContain('cannot be skipped by deleting it');
  });
});

describe('edd gate: the static checks', () => {
  function twoChecks(first: string, second: string): string {
    return `evidence:
  static:
    - { id: first, cmd: '${first}', where: [pre-push, ci] }
    - { id: second, cmd: '${second}', where: [pre-push, ci] }
  depth:
    default: none
`;
  }

  test('every check runs and is recorded even when another one fails', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(twoChecks('exit 4', 'true')) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.static.map((s: { id: string, exit: number, skipped?: string }) => [s.id, s.exit, s.skipped ?? null])).toEqual([['first', 4, null], ['second', 0, null]]);
  });

  test('the checks run side by side, not one after the other', () => {
    const r = makeRepo();
    repos.push(r);
    const yaml = `evidence:
  static:
    - { id: one, cmd: 'touch one.go; i=0; while [ ! -f two.go ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done; test -f two.go', where: [pre-push] }
    - { id: two, cmd: 'touch two.go; i=0; while [ ! -f one.go ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done; test -f one.go', where: [pre-push] }
  depth:
    default: none
`;
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(yaml), '.gitignore': '*.go\n' });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.out).toContain('edd gate: PASS');
  });

  test('two refs at the same commit run the checks once', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(twoChecks('echo x >> count.log', 'true')), '.gitignore': 'count.log\n' });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\nrefs/heads/feat ${head} refs/heads/feat ${'0'.repeat(40)}\n`);
    expect(res.code).toBe(0);
    expect(readFileSync(join(r.dir, 'count.log'), 'utf8')).toBe('x\n');
  });

  test('with EDD_PASSED set it lists each passing check as "<sha> <cmd>", and no failing one', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(twoChecks('exit 4', 'true')) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const passed = join(r.dir, '..', 'passed.txt');
    const p = Bun.spawnSync(['bun', EDD, 'gate'], { cwd: r.dir, stdin: Buffer.from(`refs/heads/main ${head} refs/heads/main ${base}\n`), stdout: 'pipe', stderr: 'pipe', env: { ...process.env, EDD_PASSED: passed } });
    expect(p.exitCode).toBe(1);
    expect(readFileSync(passed, 'utf8')).toBe(`${head} true\n`);
  });

  test('the checks do not see EDD_PASSED', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(twoChecks('test -z "$EDD_PASSED"', 'true')) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const p = Bun.spawnSync(['bun', EDD, 'gate'], { cwd: r.dir, stdin: Buffer.from(`refs/heads/main ${head} refs/heads/main ${base}\n`), stdout: 'pipe', stderr: 'pipe', env: { ...process.env, EDD_PASSED: join(r.dir, '..', 'passed.txt') } });
    expect(p.exitCode).toBe(0);
  });

  test('a line a check writes into the list itself does not survive the gate', () => {
    const r = makeRepo();
    repos.push(r);
    const forge = 'echo "$(git rev-parse HEAD) exit 4" >> .git/edd-passed';
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(twoChecks(forge, 'exit 4')) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const passed = join(r.dir, '.git', 'edd-passed');
    const p = Bun.spawnSync(['bun', EDD, 'gate'], { cwd: r.dir, stdin: Buffer.from(`refs/heads/main ${head} refs/heads/main ${base}\n`), stdout: 'pipe', stderr: 'pipe', env: { ...process.env, EDD_PASSED: passed } });
    expect(p.exitCode).toBe(1);
    expect(readFileSync(passed, 'utf8')).toBe(`${head} ${forge}\n`);
  });

  test('without EDD_PASSED it writes no list', () => {
    const { r, base } = fixture('evidence');
    const head = r.commit('feat: x', { 'ok.txt': '1\n' });
    expect(run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`).code).toBe(0);
    expect(existsSync(join(r.dir, '..', 'passed.txt'))).toBe(false);
  });
});

describe('edd plan', () => {
  const PLAN = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
    - { id: never, cmd: 'exit 3', where: [ci] }
  agentic:
    - { id: gate-tests, kind: test-run, tool: bun, envs: [local], min_depth: standard, paths: ['scripts/**'], cmd: 'bun test ./scripts --reporter=junit --reporter-outfile={out}/junit.xml' }
    - { id: specs, kind: test-run, tool: playwright, envs: [local, staging], min_depth: standard, paths: ['tests/**'], cmd: 'TEST_ENV={env} bun run test {changed}' }
  depth:
    default: none
    rules:
      - { paths: ['scripts/**', 'tests/**'], depth: standard }
`;

  function planRepo(): { r: Repo, base: string } {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(PLAN) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    return { r, base };
  }

  test('depth none: names the static checks and says no tester and no attest', () => {
    const { r } = planRepo();
    r.commit('docs: x', { 'docs/a.md': 'a\n' });
    const res = run(r.dir, ['plan']);
    expect(res.code).toBe(0);
    expect(res.out).toContain('edd plan: depth none');
    expect(res.out).toContain('next: git push.');
    r.write('docs/b.md', 'b\n');
    expect(run(r.dir, ['plan']).out).toContain('next: commit, then git push.');
    expect(res.out).toContain('lint');
    expect(res.out).not.toContain('never');
    expect(res.out).toContain('no tester and no attest');
    expect(res.out).toContain('  contract shape depth; extras on: depth');
  });

  test('a core contract: names its shape and asks the test that covers the change', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml('evidence:\n  static:\n    - { id: lint, cmd: \'true\' }\n  tests:\n    - { id: unit, cmd: \'bun test ./src --reporter=junit --reporter-outfile={out}/junit.xml\', paths: [\'src/**\'] }\n') });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.commit('feat: x', { 'src/a.ts': '1\n' });
    const res = run(r.dir, ['plan']);
    expect(res.out).toContain('edd plan: depth standard');
    expect(res.out).toContain('  contract shape core; extras on: none');
    expect(res.out).toContain('check unit (test-run, local): bun test ./src --reporter=junit');
  });

  test('before the first commit it counts the uncommitted and untracked files', () => {
    const { r } = planRepo();
    r.write('scripts/x.ts', '1\n');
    const res = run(r.dir, ['plan']);
    expect(res.out).toContain('edd plan: depth standard');
    expect(res.out).toContain('1 not committed yet');
    expect(res.out).toContain('check gate-tests (test-run, bun, local): bun test ./scripts --reporter=junit --reporter-outfile=');
    expect(res.out).toContain('<code-commit-sha>/gate-tests/local/junit.xml');
    expect(res.out).toContain('next: commit, then push a branch and open a pull request into main that auto-merges on green: EDD Run runs each check above in CI');
    expect(res.out).not.toContain('bun run edd attest');
  });

  test('a check CI cannot run yet is the only one a signed evidence commit still covers, and plan names it', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(PLAN.replace(/, cmd: '[^']*' \}/g, ' }')) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.commit('chore: x', { 'scripts/x.ts': '1\n' });
    const res = run(r.dir, ['plan']);
    expect(res.out).toContain('open a pull request into main');
    expect(res.out).toContain('CI cannot run gate-tests/local yet: a tester other than this session covers only those with a signed evidence commit (bun run edd attest --tester <label>).');
  });

  test('after the commit it names the artifact folder of that commit, and fills {env} and {changed}', () => {
    const { r } = planRepo();
    const head = r.commit('test: x', { 'tests/a.spec.ts': '1\n', 'tests/helper.ts': '1\n' });
    const res = run(r.dir, ['plan']);
    expect(res.out).toContain(`/.session/evidence/artifacts/${head}/specs/staging`);
    expect(res.out).toContain('check specs (test-run, playwright, staging): TEST_ENV=staging bun run test \'tests/a.spec.ts\'');
    expect(res.out).not.toContain('\'tests/helper.ts\'');
  });

  test('an uncommitted project.yaml asks for a second plan after the commit', () => {
    const { r } = planRepo();
    r.write('.agents/project.yaml', projectYaml(PLAN.replace('default: none', 'default: none # edited')));
    expect(run(r.dir, ['plan']).out).toContain('run edd plan again after the commit');
  });

  test('policy allowed: no tester and no attest for the direct push, and says so', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(PLAN, 'allowed') });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.commit('chore: x', { 'scripts/x.ts': '1\n' });
    const res = run(r.dir, ['plan']);
    expect(res.out).toContain('edd plan: depth standard');
    expect(res.out).toContain('next: git push. Policy allowed: no evidence gate runs on a direct push, so it needs no tester and no attest; a pull request into main gets edd/evidence from CI: EDD Run runs each check above and the judge posts it.');
    expect(res.out).not.toContain('The pre-push gate runs');
  });

  test('policy forbidden: routes through a pull request', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(PLAN, 'forbidden') });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.commit('docs: x', { 'docs/a.md': 'a\n' });
    expect(run(r.dir, ['plan']).out).toContain('next: push a branch and open a pull request into main, never a direct push. Policy forbidden');
  });

  test('a test-run check with no declared command says so', () => {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(PLAN.replace(/, cmd: '[^']*' \}/g, ' }')) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.commit('chore: x', { 'scripts/x.ts': '1\n' });
    expect(run(r.dir, ['plan']).out).toContain('check gate-tests (test-run, bun, local): no command declared in the contract');
  });

  test('creates the printed artifact folder for a committed change and none for the placeholder', () => {
    const { r } = planRepo();
    r.write('scripts/x.ts', '1\n');
    const pendingRes = run(r.dir, ['plan']);
    expect(pendingRes.code).toBe(0);
    expect(pendingRes.out).toContain('(created after the commit: run edd plan again)');
    expect(existsSync(join(r.dir, '.session', 'evidence', 'artifacts', '<code-commit-sha>'))).toBe(false);

    const head = r.commit('chore: x', { 'scripts/x.ts': '1\n' });
    const committedRes = run(r.dir, ['plan']);
    expect(committedRes.code).toBe(0);
    const dir = join(realpathSync(r.dir), '.session', 'evidence', 'artifacts', head, 'gate-tests', 'local');
    expect(committedRes.out).toContain(`report and verdict.json in: ${dir} (created)`);
    expect(existsSync(dir)).toBe(true);
  });
});

describe('_fg_once (.husky/framework-gates.sh): a command the evidence gate passed runs once', () => {
  function dedupe(edd: string, policy = 'evidence'): { out: string, ran: boolean } {
    const r = makeRepo();
    repos.push(r);
    r.commit('chore: base', { '.agents/project.yaml': projectYaml('', policy), 'scripts/edd.ts': edd, '.gitignore': 'ran.txt\n' });
    const script = join(r.dir, '..', 'once.sh');
    writeFileSync(script, `. '${GATES}'\nframework_gate_evidence || exit $?\n_fg_once sh -c 'echo ran > ran.txt'\necho "deduped=$_fg_deduped"\n`);
    const p = Bun.spawnSync(['sh', script], { cwd: r.dir, stdin: Buffer.from('refs/heads/main a refs/heads/main b\n'), stdout: 'pipe', stderr: 'pipe' });
    return { out: p.stdout.toString() + p.stderr.toString(), ran: existsSync(join(r.dir, 'ran.txt')) };
  }
  const WRITES = (sha: string): string => `await Bun.stdin.text();\nconst head = ${sha === 'HEAD' ? 'Bun.spawnSync([\'git\', \'rev-parse\', \'HEAD\']).stdout.toString().trim()' : JSON.stringify(sha)};\nawait Bun.write(process.env.EDD_PASSED ?? '', \`\${head} sh -c echo ran > ran.txt\\n\`);\n`;

  test('skipped when the gate listed the same command for HEAD', () => {
    const res = dedupe(WRITES('HEAD'));
    expect(res.ran).toBe(false);
    expect(res.out).toContain('deduped=sh -c echo ran > ran.txt');
  });

  test('run when the gate listed it for another commit', () => {
    expect(dedupe(WRITES('a'.repeat(40))).ran).toBe(true);
  });

  test('run when the gate listed nothing', () => {
    expect(dedupe('await Bun.stdin.text();\n').ran).toBe(true);
  });

  test('run under a policy that does not call the gate, even with a list left from an earlier push', () => {
    const r = makeRepo();
    repos.push(r);
    r.commit('chore: base', { '.agents/project.yaml': projectYaml('', 'allowed'), '.gitignore': 'ran.txt\n' });
    const marker = r.git('rev-parse', '--git-path', 'edd-passed');
    const head = r.git('rev-parse', 'HEAD');
    writeFileSync(join(r.dir, marker), `${head} sh -c echo ran > ran.txt\n`);
    const script = join(r.dir, '..', 'stale.sh');
    writeFileSync(script, `. '${GATES}'\nframework_gate_evidence || exit $?\n_fg_once sh -c 'echo ran > ran.txt'\n`);
    Bun.spawnSync(['sh', script], { cwd: r.dir, stdin: Buffer.from('refs/heads/main a refs/heads/main b\n'), stdout: 'pipe', stderr: 'pipe' });
    expect(existsSync(join(r.dir, 'ran.txt'))).toBe(true);
  });

  test('run when a list from an earlier push cannot be removed', () => {
    const r = makeRepo();
    repos.push(r);
    r.commit('chore: base', { '.agents/project.yaml': projectYaml('', 'allowed'), '.gitignore': 'ran.txt\n' });
    const marker = join(r.dir, r.git('rev-parse', '--git-path', 'edd-passed'));
    writeFileSync(marker, `${r.git('rev-parse', 'HEAD')} sh -c echo ran > ran.txt\n`);
    const script = join(r.dir, '..', 'stuck.sh');
    writeFileSync(script, `. '${GATES}'\nframework_gate_evidence || exit $?\n_fg_once sh -c 'echo ran > ran.txt'\n`);
    const gitDir = join(marker, '..');
    chmodSync(gitDir, 0o555);
    try { Bun.spawnSync(['sh', script], { cwd: r.dir, stdin: Buffer.from('refs/tags/v1 a refs/tags/v1 b\n'), stdout: 'pipe', stderr: 'pipe' }); }
    finally { chmodSync(gitDir, 0o755); }
    expect(existsSync(join(r.dir, 'ran.txt'))).toBe(true);
  });
});

describe('an integration branch that receives pull requests', () => {
  const S1_CONTRACT = (extra = ''): string => `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }${extra}
  agentic:
    - { id: screens, kind: screenshots, envs: [local], min_depth: light }
  depth:
    default: none
    rules:
      - { paths: ['app/**'], depth: light }
`;

  function s1Yaml(extra = '', policy = 'forbidden'): string {
    return projectYaml(S1_CONTRACT(extra), policy)
      .replace('strategy: solo-main', 'strategy: main-integration')
      .replace('production: main', 'production: main\n    integration: staging')
      .replace('protected: [main]', 'protected: [main, staging]');
  }

  function signing(r: Repo): string {
    const keyDir = join(r.dir, '..', 'key');
    mkdirSync(keyDir);
    const gen = Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'test', '-f', join(keyDir, 'k')], { stdout: 'pipe', stderr: 'pipe' });
    expect(gen.exitCode).toBe(0);
    r.git('config', 'gpg.format', 'ssh');
    r.git('config', 'user.signingkey', join(keyDir, 'k.pub'));
    return `test@example.com namespaces="git" ${readFileSync(join(keyDir, 'k.pub'), 'utf8').trim().split(/\s+/).slice(0, 2).join(' ')}\n`;
  }

  function screens(r: Repo, sha: string): void {
    const dir = join(r.dir, '.session', 'evidence', 'artifacts', sha, 'screens', 'local');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'home.png'), 'png');
    writeFileSync(join(dir, 'verdict.json'), JSON.stringify({ verdict: 'pass', verdict_by: 'tester', claim: 'home renders' }));
  }

  function ciPr(r: Repo, base: { sha: string, ref: string }, head: { sha: string, ref: string }, trusted: string, defaultBranch: string): { code: number, out: string } {
    const event = join(r.dir, '..', 'pr-event.json');
    writeFileSync(event, JSON.stringify({ pull_request: { number: 7, title: 'feat: x', body: '', assignees: [], base, head }, repository: { full_name: 'o/r', default_branch: defaultBranch } }));
    const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci'], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_EVENT_PATH: event, GITHUB_SHA: trusted, GH_TOKEN: '', GH_HOST: 'github.invalid', GITHUB_STEP_SUMMARY: '' } });
    return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}${p.stderr.toString()}` };
  }

  function s1Repo(policy = 'forbidden'): { r: Repo, main: string, staging: string } {
    const r = makeRepo();
    repos.push(r);
    const signers = signing(r);
    const main = r.commit('chore: base', { '.agents/project.yaml': s1Yaml('', policy), '.agents/edd/allowed_signers': signers, '.gitignore': '.session/\n' });
    r.git('update-ref', 'refs/remotes/origin/main', main);
    r.git('checkout', '-q', '-b', 'staging');
    const staging = r.commit('chore: staging moves on\n\nSession: other', { '.agents/project.yaml': s1Yaml('\n    - { id: fmt, cmd: \'true\', where: [ci] }', policy), 'app/staging-only.ts': '1\n' });
    r.git('update-ref', 'refs/remotes/origin/staging', staging);
    r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/staging');
    r.git('checkout', '-q', '-b', 'feat/x', staging);
    return { r, main, staging };
  }

  test('a ticket branch attested locally passes the CI verifier of its pull request into staging', () => {
    const { r, staging } = s1Repo();
    const code = r.commit('feat: x\n\nSession: author', { 'app/a.ts': '1\n' });
    screens(r, code);
    const a = run(r.dir, ['attest', '--tester', 'tester']);
    expect(a.code).toBe(0);
    const head = r.git('rev-parse', 'HEAD');
    const ci = ciPr(r, { sha: staging, ref: 'staging' }, { sha: head, ref: 'feat/x' }, staging, 'staging');
    expect(ci.out).toContain('PASS');
    expect(ci.code).toBe(0);
  });

  test('edd plan on a ticket branch names staging as its base and contract source', () => {
    const { r } = s1Repo();
    r.commit('feat: x\n\nSession: author', { 'app/a.ts': '1\n' });
    const res = run(r.dir, ['plan']);
    expect(res.out).toContain('edd plan: depth light for 1 changed file(s) against origin/staging');
    expect(res.out).toContain('  base: origin/staging, the integration branch in git_strategy; contract from origin/staging, the base the CI verifier reads');
    expect(res.out).toContain('open a pull request into staging');
  });

  test('a branch whose upstream is a protected branch is measured against that branch', () => {
    const { r, main } = s1Repo();
    r.git('remote', 'add', 'origin', join(r.dir, '..', 'no-remote'));
    r.git('checkout', '-q', '-b', 'fix/hot', main);
    r.git('config', 'branch.fix/hot.remote', 'origin');
    r.git('config', 'branch.fix/hot.merge', 'refs/heads/main');
    r.commit('fix: y\n\nSession: author', { 'app/b.ts': '1\n' });
    expect(run(r.dir, ['plan']).out).toContain('  base: origin/main, the upstream of fix/hot;');
  });

  test('an upstream that already holds the branch tip is passed over; an unprotected trunk upstream is the base', () => {
    const { r } = s1Repo();
    r.git('remote', 'add', 'origin', join(r.dir, '..', 'no-remote'));
    const code = r.commit('feat: x\n\nSession: author', { 'app/a.ts': '1\n' });
    r.git('update-ref', 'refs/remotes/origin/copy', code);
    r.git('config', 'branch.feat/x.remote', 'origin');
    r.git('config', 'branch.feat/x.merge', 'refs/heads/copy');
    const res = run(r.dir, ['plan']);
    expect(res.out).toContain('  base: origin/staging, the integration branch in git_strategy;');
    expect(res.out).toContain('depth light');
    r.git('update-ref', 'refs/remotes/origin/test/suite', r.git('rev-parse', 'HEAD~1'));
    r.git('config', 'branch.feat/x.merge', 'refs/heads/test/suite');
    expect(run(r.dir, ['plan']).out).toContain('  base: origin/test/suite, the upstream of feat/x;');
  });

  test('attest refuses a base that already contains HEAD instead of reporting nothing to attest', () => {
    const { r } = s1Repo();
    const code = r.commit('feat: x\n\nSession: author', { 'app/a.ts': '1\n' });
    r.git('update-ref', 'refs/remotes/origin/ahead', r.commit('chore: later', { 'docs/a.md': 'a\n' }));
    r.git('reset', '-q', '--hard', code);
    const a = run(r.dir, ['attest', '--base', 'origin/ahead']);
    expect(a.code).toBe(1);
    expect(a.out).toContain('already contains HEAD');
    expect(run(r.dir, ['plan', '--base', 'origin/ahead']).out).toContain('warning: origin/ahead already contains HEAD');
  });

  test('the base of the open pull request is read from gh, asked with the branch as head; a failing gh falls through', () => {
    const { r } = s1Repo();
    r.git('remote', 'add', 'origin', 'https://github.com/o/r.git');
    r.git('update-ref', 'refs/remotes/origin/release', r.git('rev-parse', 'HEAD'));
    r.commit('feat: x\n\nSession: author', { 'app/a.ts': '1\n' });
    const bin = join(r.dir, '..', 'bin');
    mkdirSync(bin);
    const args = join(r.dir, '..', 'gh-args.txt');
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${args}'\n[ -n "$GH_FAIL" ] && exit 1\necho release\n`);
    chmodSync(join(bin, 'gh'), 0o755);
    const plan = (extra: Record<string, string>): string => {
      const p = Bun.spawnSync(['bun', EDD, 'plan'], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...extra } });
      return `${p.stdout.toString()}${p.stderr.toString()}`;
    };
    expect(plan({})).toContain('  base: origin/release, the base of the open pull request from feat/x;');
    expect(readFileSync(args, 'utf8').split('\n')).toEqual(expect.arrayContaining(['pr', 'list', '--repo', 'o/r', '--head', 'feat/x', '--state', 'open']));
    expect(plan({ GH_FAIL: '1' })).toContain('  base: origin/staging, the integration branch in git_strategy;');
  });

  test('a push to production, not the default branch, reads the contract where the CI push verifier reads it', () => {
    const { r, main, staging } = s1Repo('evidence');
    r.git('checkout', '-q', 'main');
    r.git('merge', '-q', '--ff-only', staging);
    const res = run(r.dir, ['gate'], `refs/heads/main ${staging} refs/heads/main ${main}\n`);
    const local = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${staging}.json`), 'utf8'));
    expect(local.contract.read_from).toBe(main);
    expect(res.out).toContain('-> refs/heads/main');
    const path = join(r.dir, '..', 'push-event.json');
    writeFileSync(path, JSON.stringify({ before: main, after: staging, ref: 'refs/heads/main', repository: { full_name: 'o/r', default_branch: 'staging' } }));
    Bun.spawnSync(['bun', EDD, 'verify', '--ci'], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: path, GITHUB_STEP_SUMMARY: '', GH_TOKEN: '' } });
    const ci = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${staging}.json`), 'utf8'));
    expect(ci.contract.read_from).toBe(main);
    expect(ci.contract.digest).toBe(local.contract.digest);
    expect(ci.subject.base).toBe(local.subject.base);
  });

  test('the CI verifier warns and falls back to the default branch when a PR base is not protected there', () => {
    const { r, staging } = s1Repo();
    const code = r.commit('docs: x\n\nSession: author', { 'docs/a.md': '1\n' });
    ciPr(r, { sha: staging, ref: 'scratch' }, { sha: code, ref: 'feat/x' }, staging, 'staging');
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${code}.json`), 'utf8'));
    expect(rec.contract.read_from).toBe(`default branch ${staging}`);
    expect(rec.contract.warnings.join(' ')).toContain('PR base branch scratch is not protected in the default-branch contract');
    ciPr(r, { sha: staging, ref: 'staging' }, { sha: code, ref: 'feat/x' }, staging, 'staging');
    const again = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${code}.json`), 'utf8'));
    expect(again.contract.read_from).toBe(`PR base ${staging}`);
    expect(again.contract.warnings).toEqual([]);
  });
});

describe('verify --ci: PR base contract, separate-tester gate evidence, and merged PR pushes', () => {
  const BASE_CONTRACT = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: screens, kind: screenshots, envs: [local], min_depth: light }
  depth:
    default: none
    rules:
      - { paths: ['app/**'], depth: light }
  human:
    paths: ['.github/workflows/**', 'scripts/edd.ts']
    keys: [evidence, git_strategy.policy]
`;

  function prYaml(evidence: string, policy = 'forbidden'): string {
    return projectYaml(evidence, policy)
      .replace('strategy: solo-main', 'strategy: main-integration')
      .replace('production: main', 'production: main\n    integration: dev')
      .replace('protected: [main]', 'protected: [main, dev]');
  }

  function makeKey(r: Repo, name: string): { pubPath: string, signers: string } {
    const keyDir = join(r.dir, '..', `key-${name}`);
    mkdirSync(keyDir);
    expect(Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', join(keyDir, 'k')], { stdout: 'pipe', stderr: 'pipe' }).exitCode).toBe(0);
    const pubPath = join(keyDir, 'k.pub');
    const signers = `${name}@example.com namespaces="git" ${readFileSync(pubPath, 'utf8').trim().split(/\s+/).slice(0, 2).join(' ')}\n`;
    return { pubPath, signers };
  }

  function writeScreen(r: Repo, sha: string, tester = 'tester'): void {
    const dir = join(r.dir, '.session', 'evidence', 'artifacts', sha, 'screens', 'local');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'home.png'), 'png');
    writeFileSync(join(dir, 'verdict.json'), JSON.stringify({ verdict: 'pass', verdict_by: tester, claim: 'ok' }));
  }

  function runCiPr(r: Repo, base: { sha: string, ref: string }, head: { sha: string, ref: string }, trusted: string): { code: number, out: string } {
    const event = join(r.dir, '..', 'pr-base-event.json');
    writeFileSync(event, JSON.stringify({ pull_request: { number: 42, title: 'feat: x', body: '', assignees: [], base, head }, repository: { full_name: 'o/r', default_branch: 'main' } }));
    const env = { ...process.env, GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_EVENT_PATH: event, GITHUB_SHA: trusted, GH_TOKEN: '', GH_HOST: 'github.invalid', GITHUB_STEP_SUMMARY: '' };
    const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci'], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env });
    return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}${p.stderr.toString()}` };
  }

  function signedRepo(mainContract = 'evidence:\n  depth:\n    default: none\n', devContract = BASE_CONTRACT, policy = 'forbidden'): { r: Repo, main: string, dev: string, key: { pubPath: string, signers: string } } {
    const r = makeRepo();
    repos.push(r);
    const key = makeKey(r, 'main');
    r.git('config', 'gpg.format', 'ssh');
    r.git('config', 'user.signingkey', key.pubPath);
    const main = r.commit('chore: main\n\nSession: init', { '.agents/project.yaml': prYaml(mainContract, policy), '.agents/edd/allowed_signers': key.signers, '.gitignore': '.session/\n' });
    r.git('update-ref', 'refs/remotes/origin/main', main);
    r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    r.git('checkout', '-q', '-b', 'dev', main);
    const dev = r.commit('chore: dev contract\n\nSession: init', { '.agents/project.yaml': prYaml(devContract, policy) });
    r.git('update-ref', 'refs/remotes/origin/dev', dev);
    r.git('checkout', '-q', '-b', 'feat/work', dev);
    return { r, main, dev, key };
  }

  test('verify --ci reads the contract from a protected PR base commit, not origin/main and not the PR head', () => {
    const { r, main, dev } = signedRepo();
    const head = r.commit('feat: code and loosen\n\nSession: author', {
      '.agents/project.yaml': prYaml(BASE_CONTRACT.replace('depth: light', 'depth: none')),
      'app/a.ts': '1\n',
    });
    const res = runCiPr(r, { sha: dev, ref: 'dev' }, { sha: head, ref: 'feat/work' }, main);
    expect(res.code).toBe(1);
    expect(res.out).toContain('requires agentic evidence (screens)');
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.contract.read_from).toBe(`PR base ${dev}`);
  });

  test('an unprotected PR base is judged by the trusted default-branch contract and allowed_signers', () => {
    const { r, main, key } = signedRepo(BASE_CONTRACT, BASE_CONTRACT);
    const other = makeKey(r, 'other');
    r.git('checkout', '-q', '-b', 'scratch', main);
    const scratch = r.commit('chore: weaken scratch\n\nSession: author', {
      '.agents/project.yaml': prYaml('evidence:\n  depth:\n    default: none\n').replace('protected: [main, dev]', 'protected: [main, dev, scratch]'),
      '.agents/edd/allowed_signers': other.signers,
    });
    r.git('update-ref', 'refs/remotes/origin/scratch', scratch);
    r.git('checkout', '-q', '-b', 'feat/from-scratch', scratch);
    const code = r.commit('feat: app change\n\nSession: author', { 'app/a.ts': '1\n' });

    const plan = run(r.dir, ['plan', '--base', 'origin/scratch']);
    expect(plan.out).toContain('depth light');
    expect(plan.out).toContain('origin/main');

    const bare = runCiPr(r, { sha: scratch, ref: 'scratch' }, { sha: code, ref: 'feat/from-scratch' }, main);
    expect(bare.code).toBe(1);
    expect(bare.out).toContain('requires agentic evidence (screens)');
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${code}.json`), 'utf8'));
    expect(rec.contract.read_from).toBe(`default branch ${main}`);
    expect(rec.contract.warnings.join(' ')).toContain('PR base branch scratch is not protected');

    writeScreen(r, code, 'tester');
    r.git('config', 'user.signingkey', other.pubPath);
    expect(run(r.dir, ['attest', '--base', 'origin/scratch', '--tester', 'tester']).code).toBe(0);
    const wrongKey = runCiPr(r, { sha: scratch, ref: 'scratch' }, { sha: r.git('rev-parse', 'HEAD'), ref: 'feat/from-scratch' }, main);
    expect(wrongKey.code).toBe(1);
    expect(wrongKey.out).toContain('signature is invalid');

    r.git('reset', '-q', '--hard', code);
    r.git('config', 'user.signingkey', key.pubPath);
    expect(run(r.dir, ['attest', '--base', 'origin/scratch', '--tester', 'tester']).code).toBe(0);
    const ok = runCiPr(r, { sha: scratch, ref: 'scratch' }, { sha: r.git('rev-parse', 'HEAD'), ref: 'feat/from-scratch' }, main);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('PASS');
  });

  test('contract change without tester evidence fails, same-session tester is refused, and separate-tester evidence passes', () => {
    const { r, main, dev } = signedRepo();
    const code = r.commit('chore: contract change\n\nSession: author', {
      '.agents/project.yaml': prYaml(BASE_CONTRACT.replace(', depth: light', ', depth: standard')),
    });

    const bare = runCiPr(r, { sha: dev, ref: 'dev' }, { sha: code, ref: 'feat/work' }, main);
    expect(bare.code).toBe(1);
    expect(bare.out).toContain('depth standard requires agentic evidence');

    writeScreen(r, code, 'author');
    const same = run(r.dir, ['attest', '--tester', 'author']);
    expect(same.code).toBe(1);
    expect(same.out).toContain('verdict_by "author" is the author session');

    writeScreen(r, code, 'tester');
    expect(run(r.dir, ['attest', '--tester', 'tester']).code).toBe(0);
    const ok = runCiPr(r, { sha: dev, ref: 'dev' }, { sha: r.git('rev-parse', 'HEAD'), ref: 'feat/work' }, main);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('PASS');
  });

  test('executable gate path change requires separate-tester evidence and passes once attested', () => {
    const { r, main, dev } = signedRepo();
    const gatePath = r.commit('ci: workflow tweak\n\nSession: author', { '.github/workflows/ci.yml': 'name: ci\n' });
    const bare = runCiPr(r, { sha: dev, ref: 'dev' }, { sha: gatePath, ref: 'feat/work' }, main);
    expect(bare.code).toBe(1);
    expect(bare.out).toContain('depth standard requires agentic evidence');

    writeScreen(r, gatePath, 'tester');
    expect(run(r.dir, ['attest', '--tester', 'tester']).code).toBe(0);
    const ok = runCiPr(r, { sha: dev, ref: 'dev' }, { sha: r.git('rev-parse', 'HEAD'), ref: 'feat/work' }, main);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('PASS');
  });

  test('push after a merged evidence-backed PR is green on both main and a protected branch with a newer contract', () => {
    const devContract = BASE_CONTRACT.replace('where: [pre-push, ci] }', 'where: [pre-push, ci] }\n    - { id: fmt, cmd: \'true\', where: [ci] }');
    const { r, main, dev } = signedRepo(BASE_CONTRACT, devContract, 'evidence');

    const codeDev = r.commit('feat: app on dev\n\nSession: author', { 'app/a.ts': '1\n' });
    writeScreen(r, codeDev, 'tester');
    expect(run(r.dir, ['attest', '--base', 'origin/dev', '--tester', 'tester']).code).toBe(0);
    r.git('checkout', '-q', 'dev');
    r.git('merge', '-q', '--no-ff', '--no-edit', '-m', 'Merge pull request #10 from feat/work', 'feat/work');
    const mergeDev = r.git('rev-parse', 'HEAD');
    const pushDev = ciPush(r, dev, mergeDev, 'refs/heads/dev');
    expect(pushDev.out).toContain('PASS');
    expect(pushDev.code).toBe(0);

    r.git('checkout', '-q', '-b', 'feat/main-contract', main);
    const codeMain = r.commit('chore: contract on main\n\nSession: author', { '.agents/project.yaml': prYaml(devContract, 'evidence') });
    writeScreen(r, codeMain, 'tester');
    expect(run(r.dir, ['attest', '--base', 'origin/main', '--tester', 'tester']).code).toBe(0);
    r.git('checkout', '-q', 'main');
    r.git('merge', '-q', '--no-ff', '--no-edit', '-m', 'Merge pull request #11 from feat/main-contract', 'feat/main-contract');
    const mergeMain = r.git('rev-parse', 'HEAD');
    const pushMain = ciPush(r, main, mergeMain, 'refs/heads/main');
    expect(pushMain.out).toContain('PASS');
    expect(pushMain.code).toBe(0);
  });
});

describe('one branch with direct push: the gate lets through only what needs no agentic check', () => {
  test('plan routes a change that needs an agentic check to a pull request, and a signed evidence commit no longer opens a direct push', () => {
    const r = makeRepo();
    repos.push(r);
    const keyDir = join(r.dir, '..', 'key');
    mkdirSync(keyDir);
    expect(Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'test', '-f', join(keyDir, 'k')], { stdout: 'pipe', stderr: 'pipe' }).exitCode).toBe(0);
    r.git('config', 'gpg.format', 'ssh');
    r.git('config', 'user.signingkey', join(keyDir, 'k.pub'));
    const signers = `test@example.com namespaces="git" ${readFileSync(join(keyDir, 'k.pub'), 'utf8').trim().split(/\s+/).slice(0, 2).join(' ')}\n`;
    const yaml = projectYaml('evidence:\n  static:\n    - { id: lint, cmd: \'true\', where: [pre-push, ci] }\n  agentic:\n    - { id: screens, kind: screenshots, envs: [local], min_depth: light }\n  depth:\n    default: none\n    rules:\n      - { paths: [\'app/**\'], depth: light }\n');
    const base = r.commit('chore: base', { '.agents/project.yaml': yaml, '.agents/edd/allowed_signers': signers, '.gitignore': '.session/\n' });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const code = r.commit('feat: x\n\nSession: author', { 'app/a.ts': '1\n' });
    const plan = run(r.dir, ['plan']);
    expect(plan.out).toContain('edd plan: depth light for 1 changed file(s) against origin/main');
    expect(plan.out).toContain('next: push a branch and open a pull request into main that auto-merges on green');
    const dir = join(r.dir, '.session', 'evidence', 'artifacts', code, 'screens', 'local');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'home.png'), 'png');
    writeFileSync(join(dir, 'verdict.json'), JSON.stringify({ verdict: 'pass', verdict_by: 'tester' }));
    expect(run(r.dir, ['attest']).code).toBe(0);
    const head = r.git('rev-parse', 'HEAD');
    const gate = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(gate.out).toContain('edd gate: FAIL');
    expect(gate.out).toContain('open a pull request into main that auto-merges once edd/evidence is green');
    expect(gate.code).toBe(1);
    const ci = ciPush(r, base, head);
    expect(ci.out).toContain('PASS');
    expect(ci.code).toBe(0);
  });
});

describe('the light pre-push gate (owner decision O1, hybrid direct push)', () => {
  const marker = (r: Repo): string => join(r.dir, '..', 'agentic-ran');
  const yaml = (r: Repo, policy: string): string => projectYaml(`evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
    - { id: unit, cmd: 'touch ${join(r.dir, '..', 'unit-ran')}', where: [ci] }
  agentic:
    - { id: specs, kind: test-run, tool: bun, envs: [local], min_depth: standard, paths: ['app/**'], cmd: 'touch ${marker(r)} && bun test --reporter=junit --reporter-outfile={out}/junit.xml' }
  depth:
    default: none
    rules:
      - { paths: ['**/*.md', 'docs/**', '.agents/skills/**'], depth: none }
      - { paths: ['app/**'], depth: standard }
`, policy);

  function o1(policy = 'evidence'): { r: Repo, base: string } {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': yaml(r, policy) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    return { r, base };
  }

  test('a docs-only or skills-only direct push needs no agentic check, so it goes through', () => {
    const { r, base } = o1();
    const head = r.commit('docs: a', { 'docs/a.md': 'a\n', '.agents/skills/x/SKILL.md': 'x\n' });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(0);
    expect(res.out).toContain('edd gate: PASS');
    expect(res.out).toContain('the base contract requires no agentic check for this range');
  });

  test('a direct push whose range needs an agentic check is refused with the pull request route, and the gate runs none of the checks', () => {
    const { r, base } = o1();
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    expect(res.out).toContain('edd gate: FAIL');
    expect(res.out).toContain('depth standard requires agentic evidence (specs), which CI produces on a pull request');
    expect(res.out).toContain('push a branch and open a pull request into main that auto-merges once edd/evidence is green');
    expect(res.out).toContain('CI runs specs');
    expect(existsSync(marker(r))).toBe(false);
  });

  test('a feature branch push runs no agentic check and no ci-only static check: it says what CI will run', () => {
    const { r } = o1();
    r.git('checkout', '-q', '-b', 'feat');
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const res = run(r.dir, ['gate'], `refs/heads/feat ${head} refs/heads/feat ${'0'.repeat(40)}\n`);
    expect(res.code).toBe(0);
    expect(res.out).toContain('CI runs specs');
    expect(existsSync(marker(r))).toBe(false);
    expect(existsSync(join(r.dir, '..', 'unit-ran'))).toBe(false);
  });

  test('pre-push runs only the statics whose where names pre-push', () => {
    const { r, base } = o1();
    const head = r.commit('docs: a', { 'docs/a.md': 'a\n' });
    run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8'));
    expect(rec.static.map((x: { id: string }) => x.id)).toEqual(['lint']);
    expect(existsSync(join(r.dir, '..', 'unit-ran'))).toBe(false);
  });

  test('under forbidden nothing changes: the direct push is refused before any check', () => {
    const { r, base } = o1('forbidden');
    const head = r.commit('docs: a', { 'docs/a.md': 'a\n' });
    const res = run(r.dir, ['gate'], `refs/heads/main ${head} refs/heads/main ${base}\n`);
    expect(res.code).toBe(1);
    expect(res.out).toContain('direct push to main is forbidden by git_strategy.policy.direct_push_to_protected: open a pull request, or declare the solo-main exception (evidence)');
    expect(records(r.dir)).toEqual([]);
  });
});

describe('per-branch policy: git_strategy.branch_policy', () => {
  function mapYaml(policy: string, map: string, cmd = 'test -f ok.txt'): string {
    return projectYaml(contract(cmd), policy)
      .replace('strategy: solo-main', 'strategy: main-integration')
      .replace('production: main', 'production: main\n    integration: staging')
      .replace('protected: [main]', `protected: [main, staging]${map ? `\n  branch_policy:\n${map}` : ''}`)
      .replace(`direct_push_to_protected: ${policy}`, `direct_push_to_protected: ${policy}\n    merge_mode: auto`);
  }

  function mapRepo(policy: string, map: string): { r: Repo, base: string, head: string } {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': mapYaml(policy, map) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.git('update-ref', 'refs/remotes/origin/staging', base);
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    return { r, base, head };
  }

  const push = (r: Repo, branch: string, head: string, base: string): { code: number, out: string } => run(r.dir, ['gate'], `refs/heads/${branch} ${head} refs/heads/${branch} ${base}\n`);

  test('with no map every protected branch keeps the single policy, as before', () => {
    for (const [policy, gated] of [['evidence', true], ['forbidden', false], ['allowed', false]] as const) {
      const { r, base, head } = mapRepo(policy, '');
      for (const branch of ['main', 'staging']) {
        const res = push(r, branch, head, base);
        if (policy === 'forbidden') {
          expect(res.code).toBe(1);
          expect(res.out).toContain(`direct push to ${branch} is forbidden by git_strategy.policy.direct_push_to_protected: open a pull request, or declare the solo-main exception (evidence)`);
        }
        else {
          expect(res.code).toBe(gated ? 1 : 0);
        }
        const ci = ciPush(r, base, head, `refs/heads/${branch}`);
        expect(ci.out.includes('a direct push carries no evidence to verify')).toBe(!gated);
      }
      expect(records(r.dir).length > 0).toBe(gated);
    }
  }, 30_000);

  test('S1 shape: staging and main share forbidden, so direct pushes to both are refused, and plan routes a ticket to a pull request', () => {
    const { r, base, head } = mapRepo('forbidden', '    staging: { feeds: main, promote: continuous, promote_method: merge-commit }\n    main: { merge_mode: human-approves, require_pr_reviews: 1, feeds: null }\n');
    for (const branch of ['staging', 'main']) {
      const res = push(r, branch, head, base);
      expect(res.code).toBe(1);
      expect(res.out).toContain(`direct push to ${branch} is forbidden by git_strategy.policy.direct_push_to_protected: open a pull request, or declare the solo-main exception (evidence)`);
    }
    expect(records(r.dir)).toEqual([]);
    for (const branch of ['main', 'staging']) { expect(ciPush(r, base, head, `refs/heads/${branch}`).out).toContain('direct_push_to_protected is forbidden at the base'); }
    r.git('checkout', '-q', '-b', 'feat/x');
    expect(run(r.dir, ['plan', '--base', 'origin/staging']).out).toContain('open a pull request into staging');
  });

  test('main evidence and staging forbidden: each pushed branch gets its own behaviour, in the gate and in CI', () => {
    const { r, base, head } = mapRepo('evidence', '    staging: { direct_push_to_protected: forbidden }\n');
    const staging = push(r, 'staging', head, base);
    expect(staging.code).toBe(1);
    expect(staging.out).toContain('direct push to staging is forbidden by git_strategy.policy.direct_push_to_protected: open a pull request, or declare the solo-main exception (evidence)');
    expect(records(r.dir)).toEqual([]);
    expect(push(r, 'main', head, base).code).toBe(1);
    expect(records(r.dir)).toEqual([`${head}.json`]);
    expect(ciPush(r, base, head, 'refs/heads/staging').out).toContain('direct_push_to_protected is forbidden at the base');
    expect(ciPush(r, base, head, 'refs/heads/main').out).toContain('edd verify --ci: PASS');
  });

  test('a default of forbidden with main on evidence refuses staging and gates main, and plan says so per target', () => {
    const { r, base, head } = mapRepo('forbidden', '    main: { direct_push_to_protected: evidence }\n');
    const staging = push(r, 'staging', head, base);
    expect(staging.code).toBe(1);
    expect(staging.out).toContain('direct push to staging is forbidden by git_strategy.policy.direct_push_to_protected: open a pull request, or declare the solo-main exception (evidence)');
    expect(push(r, 'main', head, base).code).toBe(1);
    expect(ciPush(r, base, head, 'refs/heads/staging').out).toContain('a direct push carries no evidence to verify');
    expect(ciPush(r, base, head, 'refs/heads/main').out).toContain('edd verify --ci: PASS');
    expect(run(r.dir, ['plan', '--base', 'origin/staging']).out).toContain('Policy forbidden');
    expect(run(r.dir, ['plan', '--base', 'origin/main']).out).toContain('git push. The pre-push gate runs lint');
  });

  test('the working tree map cannot switch off a branch the base map gates', () => {
    const { r, base, head } = mapRepo('forbidden', '    main: { direct_push_to_protected: evidence }\n');
    r.write('.agents/project.yaml', mapYaml('forbidden', '    main: { direct_push_to_protected: allowed }\n'));
    expect(push(r, 'main', head, base).code).toBe(1);
  });

  test('an invalid map fails closed: the gate refuses, the CI verifier fails, never the looser value', () => {
    const { r, base, head } = mapRepo('allowed', '    main: { direct_push_to_protected: evidance }\n');
    const gate = push(r, 'main', head, base);
    expect(gate.code).toBe(1);
    expect(gate.out).toContain('git_strategy.branch_policy.main.direct_push_to_protected must be one of');
    const ci = ciPush(r, base, head, 'refs/heads/main');
    expect(ci.code).toBe(1);
    expect(ci.out).toContain('git_strategy.branch_policy.main.direct_push_to_protected must be one of');
    const { r: r2, base: b2, head: h2 } = mapRepo('allowed', '    qa: { direct_push_to_protected: allowed }\n');
    expect(push(r2, 'main', h2, b2).code).toBe(1);
  });

  test('a protected branch the map does not name and an unprotected branch take git_strategy.policy', () => {
    const { r, base, head } = mapRepo('forbidden', '    main: { direct_push_to_protected: evidence }\n');
    expect(push(r, 'feat/x', head, base)).toEqual({ code: 0, out: '' });
    const other = mapRepo('evidence', '    main: { direct_push_to_protected: forbidden }\n');
    expect(push(other.r, 'staging', other.head, other.base).code).toBe(1);
    expect(push(other.r, 'feat/x', other.head, other.base).out).toContain('edd gate: FAIL');
  });

  function realHook(yaml: string): { code: number, out: string, records: string[] } {
    const r = makeRepo();
    repos.push(r);
    const base = r.commit('chore: base', { '.agents/project.yaml': yaml });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    mkdirSync(join(r.dir, 'scripts'), { recursive: true });
    symlinkSync(EDD, join(r.dir, 'scripts', 'edd.ts'));
    const script = join(r.dir, '..', 'real-hook.sh');
    writeFileSync(script, `. '${GATES}'\nframework_gate_evidence\n`);
    const p = Bun.spawnSync(['sh', script], { cwd: r.dir, stdin: Buffer.from(`refs/heads/main ${head} refs/heads/main ${base}\n`), stdout: 'pipe', stderr: 'pipe' });
    return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}${p.stderr.toString()}`, records: records(r.dir) };
  }

  const ON_MAIN = mapYaml('allowed', '    main: { direct_push_to_protected: evidence }\n');

  test('pin: with no map, allowed pushes through the hook untouched and evidence runs the gate', () => {
    expect(realHook(mapYaml('allowed', ''))).toEqual({ code: 0, out: '', records: [] });
    const on = realHook(mapYaml('evidence', ''));
    expect(on.code).toBe(1);
    expect(on.out).toContain('edd gate: FAIL');
    expect(on.records.length).toBe(1);
  }, 30_000);

  test.each([
    ['A, a space before the colon', ON_MAIN.replace('  branch_policy:\n', '  branch_policy :\n')],
    ['B, an escaped double-quoted key', ON_MAIN.replace('  branch_policy:\n', '  "branch\\x5fpolicy":\n')],
    ['C, an explicit key', ON_MAIN.replace('  branch_policy:\n    main: { direct_push_to_protected: evidence }', '  ? branch_policy\n  : main:\n      direct_push_to_protected: evidence')],
    ['D, a YAML 1.1 merge key', `%YAML 1.1\n---\nbp: &bp\n  branch_policy:\n    main: { direct_push_to_protected: evidence }\n${mapYaml('allowed', '').replace('git_strategy:\n', 'git_strategy:\n  <<: *bp\n')}`],
  ])('variant %s: a map the contract reads as evidence for main runs the gate from the hook', (_name, yaml) => {
    const res = realHook(yaml);
    expect(res.code).toBe(1);
    expect(res.out).toContain('edd gate: FAIL');
    expect(res.records.length).toBe(1);
  }, 30_000);

  test('a map the contract cannot read stops the push in the hook under any policy', () => {
    const res = realHook(mapYaml('allowed', '    main: { direct_push_to_protected: evidance }\n'));
    expect(res.code).toBe(1);
    expect(res.out).toContain('git_strategy.branch_policy.main.direct_push_to_protected must be one of');
  }, 30_000);
});

describe('edd plan fills {changed} with the changed tests the depth rules do not put at none', () => {
  test('a bun unit test beside a Playwright spec is not handed to the Playwright check', () => {
    const r = makeRepo();
    repos.push(r);
    const yaml = projectYaml(`evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: specs, kind: test-run, envs: [local], min_depth: standard, paths: ['tests/**'], cmd: 'pw {changed}' }
  depth:
    default: none
    rules:
      - { paths: ['tests/**/e2e/**'], depth: standard }
      - { paths: ['tests/**/*.test.ts'], depth: none }
      - { paths: ['tests/**'], depth: standard }
`);
    const base = r.commit('chore: base', { '.agents/project.yaml': yaml });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.commit('test: x', { 'tests/utils/a.test.ts': '1\n' });
    expect(run(r.dir, ['plan']).out).toContain('depth none');
    r.commit('test: y', { 'tests/e2e/b.test.ts': '1\n' });
    const out = run(r.dir, ['plan']).out;
    expect(out).toContain('pw \'tests/e2e/b.test.ts\'');
    expect(out).not.toContain('tests/utils/a.test.ts\'');
  });
});

describe('every edd subcommand honours --help without side effects', () => {
  for (const sub of ['attest', 'gate', 'plan', 'verify', 'promote', 'render', 'prune', 'check', 'doctor', 'signers']) {
    for (const help of ['--help', '-h']) {
      test(`${sub} ${help}`, () => {
        const { r } = fixture('evidence');
        const before = r.git('status', '--porcelain', '--untracked-files=all', '--ignored');
        const res = run(r.dir, [sub, help], `refs/heads/main ${'a'.repeat(40)} refs/heads/main ${'0'.repeat(40)}\n`);
        expect(res.code).toBe(0);
        expect(res.out).toContain('Usage: bun run edd');
        expect(r.git('status', '--porcelain', '--untracked-files=all', '--ignored')).toBe(before);
        expect(records(r.dir)).toEqual([]);
      });
    }
  }
});

describe('attest --verdict pass writes verdict.json from the junit.xml', () => {
  const JUNIT = (tests: number, extra = ''): string => `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="bun test" tests="${tests}">\n  <testsuite name="a.test.ts" tests="${tests}">\n    <testsuite name="d" tests="${tests}">\n${'      <testcase name="t" />\n'.repeat(tests)}${extra}    </testsuite>\n  </testsuite>\n</testsuites>\n`;
  const CMD = 'bun test ./app --reporter=junit --reporter-outfile={out}/junit.xml';

  function verdictRepo(depth = 'light', other: string | null = null, specsExtra = ''): { r: Repo, code: string, dir: string, attest: (...extra: string[]) => { code: number, out: string } } {
    const r = makeRepo();
    repos.push(r);
    const keyDir = join(r.dir, '..', 'key');
    mkdirSync(keyDir);
    expect(Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'test', '-f', join(keyDir, 'k')], { stdout: 'pipe', stderr: 'pipe' }).exitCode).toBe(0);
    r.git('config', 'gpg.format', 'ssh');
    r.git('config', 'user.signingkey', join(keyDir, 'k.pub'));
    const signers = `test@example.com namespaces="git" ${readFileSync(join(keyDir, 'k.pub'), 'utf8').trim().split(/\s+/).slice(0, 2).join(' ')}\n`;
    const otherCheck = other ? `\n    - { id: ${other}, kind: ${other}, envs: [local], min_depth: light }` : '';
    const yaml = projectYaml(`evidence:\n  agentic:\n    - { id: specs, kind: test-run, tool: bun, envs: [local], min_depth: light, cmd: '${CMD}'${specsExtra} }${otherCheck}\n  depth:\n    default: none\n    rules:\n      - { paths: ['app/**'], depth: ${depth} }\n`);
    const base = r.commit('chore: base', { '.agents/project.yaml': yaml, '.agents/edd/allowed_signers': signers, '.gitignore': '.session/\n' });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const code = r.commit('feat: x\n\nSession: author', { 'app/a.ts': '1\n' });
    const dir = join(r.dir, '.session', 'evidence', 'artifacts', code, 'specs', 'local');
    mkdirSync(dir, { recursive: true });
    return { r, code, dir, attest: (...extra: string[]) => run(r.dir, ['attest', ...extra]) };
  }

  test('a passing junit.xml: verdict.json is written with the tester and a claim from the report, and the evidence commit carries it', () => {
    const w = verdictRepo();
    writeFileSync(join(w.dir, 'junit.xml'), JUNIT(3, '      <testcase name="s"><skipped /></testcase>\n'));
    const res = w.attest('--tester', 'tester-1', '--verdict', 'pass');
    expect(res.code).toBe(0);
    const claim = `junit.xml: 4 tests, 0 failures, 0 errors, 1 skipped; cmd: ${CMD}`;
    expect(JSON.parse(readFileSync(join(w.dir, 'verdict.json'), 'utf8'))).toEqual({ verdict: 'pass', verdict_by: 'tester-1', claim });
    const line = w.r.git('log', '-1', '--format=%B').split('\n').find(l => l.startsWith('{')) as string;
    expect(JSON.parse(line).checks).toMatchObject([{ id: 'specs', verdict: 'pass', verdict_by: 'tester-1', claim }]);
  });

  test.each([
    ['no junit.xml', null, 'no junit.xml'],
    ['an unparsable junit.xml', 'not xml at all', 'cannot be parsed'],
    ['zero tests', JUNIT(0), 'reports no test run'],
    ['a failure', JUNIT(2, '      <testcase name="f"><failure message="x" /></testcase>\n'), '1 failure(s) and 0 error(s)'],
    ['an error', JUNIT(2, '      <testcase name="e"><error message="x" /></testcase>\n'), '0 failure(s) and 1 error(s)'],
  ] as const)('refused with nothing written: %s', (_name, report, why) => {
    const w = verdictRepo();
    if (report !== null) { writeFileSync(join(w.dir, 'junit.xml'), report); }
    const res = w.attest('--tester', 'tester-1', '--verdict', 'pass');
    expect(res.code).toBe(1);
    expect(res.out).toContain(why);
    expect(res.out).toContain('no verdict.json was written');
    expect(existsSync(join(w.dir, 'verdict.json'))).toBe(false);
    expect(w.r.git('rev-parse', 'HEAD')).toBe(w.code);
  });

  test('an exploratory check with no verdict.json is still refused: the flag covers test-run and screenshots checks only', () => {
    const w = verdictRepo('light', 'exploratory');
    writeFileSync(join(w.dir, 'junit.xml'), JUNIT(1));
    const notes = join(w.r.dir, '.session', 'evidence', 'artifacts', w.code, 'exploratory', 'local');
    mkdirSync(notes, { recursive: true });
    writeFileSync(join(notes, 'home.png'), 'png');
    const res = w.attest('--tester', 'tester-1', '--verdict', 'pass');
    expect(res.code).toBe(1);
    expect(res.out).toContain('--verdict covers test-run and screenshots checks only');
    expect(existsSync(join(w.dir, 'verdict.json'))).toBe(false);
    expect(existsSync(join(notes, 'verdict.json'))).toBe(false);
  });

  test('allow_empty: a junit.xml with zero tests writes a pass that names the command that found none', () => {
    const w = verdictRepo('light', null, ', allow_empty: true');
    writeFileSync(join(w.dir, 'junit.xml'), JUNIT(0));
    const res = w.attest('--tester', 'tester-1', '--verdict', 'pass');
    expect(res.code).toBe(0);
    const claim = `no tests found by ${CMD}`;
    expect(JSON.parse(readFileSync(join(w.dir, 'verdict.json'), 'utf8'))).toEqual({ verdict: 'pass', verdict_by: 'tester-1', claim });
    const line = w.r.git('log', '-1', '--format=%B').split('\n').find(l => l.startsWith('{')) as string;
    expect(JSON.parse(line).checks).toMatchObject([{ id: 'specs', verdict: 'pass', verdict_by: 'tester-1', claim }]);
  });

  test.each([
    ['no junit.xml', null, 'no junit.xml'],
    ['an unparsable junit.xml', 'not xml at all', 'cannot be parsed'],
    ['zero tests and an error', JUNIT(0, '      <error message="x" />\n'), 'reports no test run'],
  ] as const)('allow_empty still refuses with nothing written: %s', (_name, report, why) => {
    const w = verdictRepo('light', null, ', allow_empty: true');
    if (report !== null) { writeFileSync(join(w.dir, 'junit.xml'), report); }
    const res = w.attest('--tester', 'tester-1', '--verdict', 'pass');
    expect(res.code).toBe(1);
    expect(res.out).toContain(why);
    expect(existsSync(join(w.dir, 'verdict.json'))).toBe(false);
    expect(w.r.git('rev-parse', 'HEAD')).toBe(w.code);
  });

  function shotsDir(w: { r: Repo, code: string, dir: string }): string {
    writeFileSync(join(w.dir, 'junit.xml'), JUNIT(1));
    const shots = join(w.r.dir, '.session', 'evidence', 'artifacts', w.code, 'screenshots', 'local');
    mkdirSync(join(shots, 'sub'), { recursive: true });
    return shots;
  }

  test('screenshots: verdict.json holds a manifest of each image with its sha256, and the evidence commit carries it', () => {
    const w = verdictRepo('light', 'screenshots');
    const shots = shotsDir(w);
    writeFileSync(join(shots, 'home.png'), 'png bytes');
    writeFileSync(join(shots, 'sub', 'menu.webp'), 'webp bytes');
    writeFileSync(join(shots, 'notes.txt'), 'not an image');
    const res = w.attest('--tester', 'tester-1', '--verdict', 'pass');
    expect(res.code).toBe(0);
    const hash = (s: string): string => createHash('sha256').update(s).digest('hex');
    const claim = `screenshots of screenshots in local: home.png sha256:${hash('png bytes')}, sub/menu.webp sha256:${hash('webp bytes')}`;
    expect(JSON.parse(readFileSync(join(shots, 'verdict.json'), 'utf8'))).toEqual({ verdict: 'pass', verdict_by: 'tester-1', claim });
    const line = w.r.git('log', '-1', '--format=%B').split('\n').find(l => l.startsWith('{')) as string;
    expect(JSON.parse(line).checks).toMatchObject([{ id: 'specs' }, { id: 'screenshots', verdict: 'pass', verdict_by: 'tester-1', env: 'local', claim }]);
  });

  test('screenshots with no image file are refused with nothing written', () => {
    const w = verdictRepo('light', 'screenshots');
    const shots = shotsDir(w);
    writeFileSync(join(shots, 'notes.txt'), 'not an image');
    const res = w.attest('--tester', 'tester-1', '--verdict', 'pass');
    expect(res.code).toBe(1);
    expect(res.out).toContain('no image file');
    expect(existsSync(join(shots, 'verdict.json'))).toBe(false);
    expect(existsSync(join(w.dir, 'verdict.json'))).toBe(false);
    expect(w.r.git('rev-parse', 'HEAD')).toBe(w.code);
  });

  test('a symlinked image is never followed: the screenshots folder is refused with nothing written', () => {
    const w = verdictRepo('light', 'screenshots');
    const shots = shotsDir(w);
    writeFileSync(join(shots, 'home.png'), 'png bytes');
    const outside = join(w.r.dir, '..', 'outside.png');
    writeFileSync(outside, 'elsewhere');
    symlinkSync(outside, join(shots, 'sub', 'linked.png'));
    const res = w.attest('--tester', 'tester-1', '--verdict', 'pass');
    expect(res.code).toBe(1);
    expect(res.out).toContain('sub/linked.png: symbolic link, never followed');
    expect(existsSync(join(shots, 'verdict.json'))).toBe(false);
    expect(w.r.git('rev-parse', 'HEAD')).toBe(w.code);
  });

  test('an existing screenshots verdict.json is never overwritten', () => {
    const w = verdictRepo('light', 'screenshots');
    const shots = shotsDir(w);
    writeFileSync(join(shots, 'home.png'), 'png bytes');
    const own = JSON.stringify({ verdict: 'pass', verdict_by: 'tester-1', claim: 'mine' });
    writeFileSync(join(shots, 'verdict.json'), own);
    expect(w.attest('--tester', 'tester-1', '--verdict', 'pass').code).toBe(0);
    expect(readFileSync(join(shots, 'verdict.json'), 'utf8')).toBe(own);
  });

  test('an existing verdict.json is never overwritten', () => {
    const w = verdictRepo();
    writeFileSync(join(w.dir, 'junit.xml'), JUNIT(1));
    const own = JSON.stringify({ verdict: 'pass', verdict_by: 'tester-1', claim: 'mine' });
    writeFileSync(join(w.dir, 'verdict.json'), own);
    expect(w.attest('--tester', 'tester-1', '--verdict', 'pass').code).toBe(0);
    expect(readFileSync(join(w.dir, 'verdict.json'), 'utf8')).toBe(own);
  });

  test('without --verdict attest is unchanged: a missing verdict.json is refused and nothing is written', () => {
    const w = verdictRepo();
    writeFileSync(join(w.dir, 'junit.xml'), JUNIT(1));
    const res = w.attest('--tester', 'tester-1');
    expect(res.code).toBe(1);
    expect(res.out).toContain('verdict.json is missing');
    expect(existsSync(join(w.dir, 'verdict.json'))).toBe(false);
  });

  test('only pass is accepted, and the flag needs a tester', () => {
    const w = verdictRepo();
    writeFileSync(join(w.dir, 'junit.xml'), JUNIT(1));
    expect(w.attest('--tester', 'tester-1', '--verdict', 'fail').out).toContain('--verdict accepts only pass');
    expect(w.attest('--verdict', 'pass').out).toContain('--verdict needs --tester');
    expect(existsSync(join(w.dir, 'verdict.json'))).toBe(false);
  });

  test('the written verdict obeys the author-session rule at depth standard', () => {
    const w = verdictRepo('standard');
    writeFileSync(join(w.dir, 'junit.xml'), JUNIT(2));
    const same = w.attest('--tester', 'author', '--verdict', 'pass');
    expect(same.code).toBe(1);
    expect(same.out).toContain('verdict_by "author" is the author session');
    expect(existsSync(join(w.dir, 'verdict.json'))).toBe(false);
    const other = w.attest('--tester', 'tester-2', '--verdict', 'pass');
    expect(other.out).not.toContain('refused');
    expect(other.code).toBe(0);
    expect(JSON.parse(readFileSync(join(w.dir, 'verdict.json'), 'utf8')).verdict_by).toBe('tester-2');
  });
});

describe('edd doctor', () => {
  const DOCTOR_CONTRACT = `harnesses: [codex]
${projectYaml(`evidence:
  static:
    - { id: unit, cmd: 'bun test ./scripts', where: [ci] }
  agentic:
    - { id: gate-tests, kind: test-run, tool: bun, envs: [local], min_depth: standard, paths: ['scripts/**'], cmd: 'bun test --pass-with-no-tests ./scripts --reporter=junit --reporter-outfile={out}/junit.xml' }
  depth:
    default: none
    rules:
      - { paths: ['scripts/**'], depth: standard }
`, 'forbidden')}`;

  function doctorRepo(yaml = DOCTOR_CONTRACT): { r: Repo, key: string } {
    const r = makeRepo();
    repos.push(r);
    const key = fakeKey('cli-doctor');
    r.git('config', 'gpg.format', 'ssh');
    r.git('config', 'user.signingkey', `key::${key}`);
    const base = r.commit('chore: init', {
      '.gitignore': '.session/\n',
      '.agents/project.yaml': yaml,
      [ALLOWED_SIGNERS]: `test@example.com namespaces="git" ${key}\n`,
      'scripts/a.test.ts': 'export {};\n',
    });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    return { r, key };
  }

  test('exits 0 when clean, 1 on a warning, 2 on broken project.yaml or unknown flag', () => {
    const { r } = doctorRepo();
    const ok = run(r.dir, ['doctor', '--offline', '--json']);
    expect(ok.code).toBe(0);
    const parsed = JSON.parse(ok.out) as { schema: string, counts: { error: number, warn: number, info: number } };
    expect(parsed.schema).toBe('edd-doctor/1');
    expect(parsed.counts.error).toBe(0);
    expect(parsed.counts.warn).toBe(0);

    r.commit('test: extra', { 'tests/uncovered.test.ts': 'export {};\n' });
    const warned = run(r.dir, ['doctor', '--offline', '--json']);
    expect(warned.code).toBe(1);
    expect((JSON.parse(warned.out) as { counts: { warn: number } }).counts.warn).toBeGreaterThan(0);

    r.write('.agents/project.yaml', 'evidence:\n  depth:\n    default: bogus\n');
    expect(run(r.dir, ['doctor', '--offline']).code).toBe(2);
    expect(run(r.dir, ['doctor', '--nope']).code).toBe(2);
  });

  test('--fix creates the evidence folder and never touches allowed_signers', () => {
    const { r } = doctorRepo();
    const before = readFileSync(join(r.dir, ALLOWED_SIGNERS), 'utf8');
    const artifacts = join(r.dir, '.session', 'evidence', 'artifacts');
    expect(existsSync(artifacts)).toBe(false);
    const res = run(r.dir, ['doctor', '--offline', '--fix']);
    expect(res.code).toBe(0);
    expect(existsSync(artifacts)).toBe(true);
    expect(readFileSync(join(r.dir, ALLOWED_SIGNERS), 'utf8')).toBe(before);
  });
});

describe('edd contract', () => {
  test('a valid working-tree contract exits 0', () => {
    const { r } = fixture('evidence');
    const res = run(r.dir, ['contract']);
    expect(res.code).toBe(0);
    expect(res.out).toContain('edd contract: ok');
  });

  test('a contract the loader rejects exits 1 and names the rule, with no origin ref needed', () => {
    const r = makeRepo();
    repos.push(r);
    const rejected = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  depth:
    default: none
    rules:
      - { paths: ['api/**'], depth: standard }
`;
    r.commit('chore: base', { '.agents/project.yaml': projectYaml(rejected) });
    const res = run(r.dir, ['contract']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('evidence.depth.rules[0] gives api/** depth standard');
  });
});
