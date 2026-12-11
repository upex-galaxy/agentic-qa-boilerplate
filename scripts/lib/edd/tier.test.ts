import type { LoadedContract } from './contract.ts';
import type { Repo } from './fixture.ts';
import type { LabeledPr } from './tier.ts';

import { resolve } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { ContractError, loadContract, PROJECT_YAML, refReader } from './contract.ts';
import { makeRepo, projectYaml } from './fixture.ts';
import { candidateDeploymentProblems, labeledPrsFrom, prCommitsFrom, promotionTier } from './tier.ts';
import { changeDepthWithKeys } from './verify.ts';

const EDD = resolve(import.meta.dir, '..', '..', 'edd.ts');

const CHECKS = `  agentic:
    - { id: screens, kind: screenshots, tool: playwright-cli, envs: [local], min_depth: light, cmd: 'bun run shoot' }
    - { id: specs, kind: test-run, tool: playwright, envs: [staging], min_depth: standard, paths: ['tests/**'] }
    - { id: e2e-regression, kind: test-run, tool: playwright, envs: [staging], min_depth: deep, stage: [promote], cmd: 'bun run test:e2e' }
    - { id: prod-smoke, kind: test-run, tool: playwright, envs: [production], min_depth: none, stage: [post-deploy], cmd: 'bun run test:smoke' }
`;

const RULES = `  depth:
    default: none
    rules:
      - { paths: ['docs/**'], depth: none }
      - { paths: ['app/**'], depth: light }
      - { paths: ['tests/**'], depth: standard }
      - { paths: ['db/migrations/**'], depth: deep }
`;

const PROMOTE = `  promote:
    regression_at: deep
    unmatched: regression
    regression: [e2e-regression]
    smoke: [prod-smoke]
`;

function evidence(promote: string | null = PROMOTE, checks = CHECKS): string {
  return `evidence:\n  static:\n    - { id: lint, cmd: 'true', where: [pre-push, ci] }\n${checks}${RULES}${promote ?? ''}`;
}

const S1 = `git_strategy:
  strategy: main-integration
  branches: { production: main, integration: staging }
  protected: [main, staging]
  policy: { direct_push_to_protected: forbidden, merge_mode: auto }
  branch_policy:
    staging: { feeds: main, promote: continuous }
    main: { feeds: null }
`;

const NO_MAP = `git_strategy:
  strategy: main-integration
  branches: { production: main, integration: staging }
  protected: [main, staging]
  policy: { direct_push_to_protected: forbidden, merge_mode: auto }
`;

function yaml(gs = S1, ev = evidence()): string {
  return `${gs}environments:\n  local:\n    web_url: http://localhost:3000\n${ev}`;
}

function parse(ev: string): LoadedContract {
  return loadContract(p => (p === PROJECT_YAML ? yaml(S1, ev) : null), 'x');
}

const repos: Repo[] = [];
afterEach(() => {
  while (repos.length > 0) { repos.pop()?.cleanup(); }
});

interface World { r: Repo, main: string, loaded: LoadedContract }

function world(text = yaml()): World {
  const r = makeRepo('edd-tier-');
  repos.push(r);
  const main = r.commit('chore: base\n\nSession: author', { '.agents/project.yaml': text, 'app/base.ts': '0\n' });
  r.git('branch', 'staging', main);
  r.git('checkout', '-q', 'staging');
  publish(r);
  return { r, main, loaded: loadContract(refReader(r.dir, main), main) };
}

function publish(r: Repo): void {
  for (const b of r.git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean)) {
    r.git('update-ref', `refs/remotes/origin/${b}`, r.git('rev-parse', b));
  }
  r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
}

function change(w: World, files: Record<string, string>): string {
  const sha = w.r.commit('feat: change\n\nSession: author', files);
  publish(w.r);
  return sha;
}

function tier(w: World, over: Partial<Parameters<typeof promotionTier>[0]> = {}): ReturnType<typeof promotionTier> {
  return promotionTier({ cwd: w.r.dir, targetTip: w.main, candidate: w.r.git('rev-parse', 'staging'), loaded: w.loaded, ...over });
}

const ids = (cs: { id: string }[]): string[] => cs.map(c => c.id);

describe('the contract: stage on agentic checks and the evidence.promote block', () => {
  test('absent, the contract is exactly what it was: no stage on a check, no promote block', () => {
    const loaded = loadContract(p => (p === PROJECT_YAML ? projectYaml('evidence:\n  agentic:\n    - { id: s, kind: screenshots, envs: [local], min_depth: light }\n  depth:\n    default: light\n') : null), 'x');
    expect('stage' in loaded.contract.agentic[0]).toBe(false);
    expect('promote' in loaded.contract).toBe(false);
  });

  test('a declared stage and promote block are read, with the defaults filled', () => {
    const loaded = parse(evidence());
    expect(loaded.contract.agentic.find(c => c.id === 'e2e-regression')?.stage).toEqual(['promote']);
    expect('stage' in loaded.contract.agentic[0]).toBe(false);
    expect(loaded.contract.promote).toEqual({ regression_at: 'deep', unmatched: 'regression', labels: [], regression: ['e2e-regression'], smoke: ['prod-smoke'] });
    expect(parse(evidence('  promote:\n    regression: [e2e-regression]\n    smoke: [prod-smoke]\n')).contract.promote).toEqual({ regression_at: 'deep', unmatched: 'regression', labels: [], regression: ['e2e-regression'], smoke: ['prod-smoke'] });
  });

  test.each([
    ['an unknown stage', evidence(PROMOTE, CHECKS.replace('stage: [promote]', 'stage: [release]')), 'stage'],
    ['an empty stage list', evidence(PROMOTE, CHECKS.replace('stage: [promote]', 'stage: []')), 'stage'],
    ['a promote block that is not a map', evidence('  promote: deep\n'), 'evidence.promote'],
    ['an unknown promote key', evidence(`${PROMOTE}    regresion: [x]\n`), 'evidence.promote.regresion'],
    ['a regression_at that is not a depth', evidence(PROMOTE.replace('regression_at: deep', 'regression_at: high')), 'evidence.promote.regression_at'],
    ['an unmatched value outside regression, default', evidence(PROMOTE.replace('unmatched: regression', 'unmatched: ignore')), 'evidence.promote.unmatched'],
    ['no regression check', evidence(PROMOTE.replace('regression: [e2e-regression]', 'regression: []')), 'evidence.promote.regression'],
    ['no smoke check', evidence(PROMOTE.replace('smoke: [prod-smoke]', 'smoke: []')), 'evidence.promote.smoke'],
    ['a regression id no check has', evidence(PROMOTE.replace('regression: [e2e-regression]', 'regression: [nope]')), 'nope'],
    ['a regression check without stage promote', evidence(PROMOTE.replace('regression: [e2e-regression]', 'regression: [specs]')), 'specs'],
    ['a regression check that is not a test-run', evidence(PROMOTE, CHECKS.replace('kind: test-run, tool: playwright, envs: [staging], min_depth: deep', 'kind: screenshots, tool: playwright, envs: [staging], min_depth: deep')), 'e2e-regression'],
    ['a smoke check without stage post-deploy', evidence(PROMOTE.replace('smoke: [prod-smoke]', 'smoke: [e2e-regression]')), 'e2e-regression'],
    ['labels that are not strings', evidence(`${PROMOTE}    labels: [1]\n`), 'evidence.promote.labels'],
  ])('a contract error: %s', (_name, ev, names) => {
    expect(() => parse(ev)).toThrow(ContractError);
    expect(() => parse(ev)).toThrow(names);
  });

  test('a check staged only for promote or post-deploy never covers a depth of a change', () => {
    const only = '  agentic:\n    - { id: reg, kind: test-run, envs: [staging], min_depth: light, stage: [promote] }\n    - { id: smoke, kind: test-run, envs: [production], min_depth: none, stage: [post-deploy] }\n';
    expect(() => parse(evidence('  promote:\n    regression: [reg]\n    smoke: [smoke]\n', only))).toThrow('no agentic check');
  });

  test('a change never requires a promote or post-deploy check, at any depth', () => {
    const w = world();
    const head = change(w, { 'db/migrations/001.sql': 'create table t();\n', 'tests/a.spec.ts': 'x\n' });
    const req = changeDepthWithKeys(w.r.dir, w.main, ['db/migrations/001.sql', 'tests/a.spec.ts'], head, w.loaded);
    expect(req.depth).toBe('deep');
    expect(ids(req.required)).toEqual(['screens', 'specs']);
  });

  test('a gate change no check covers asks for every change check, never a promote or post-deploy one', () => {
    const scoped = evidence(PROMOTE, CHECKS.replace('min_depth: light, cmd: \'bun run shoot\'', 'min_depth: light, paths: [\'app/**\', \'db/migrations/**\'], cmd: \'bun run shoot\''));
    const w = world(yaml(S1, scoped));
    const head = change(w, { '.agents/project.yaml': yaml(S1, scoped.replace('cmd: \'bun run shoot\'', 'cmd: \'bun run shoot2\'')) });
    const req = changeDepthWithKeys(w.r.dir, w.main, ['.agents/project.yaml'], head, w.loaded);
    expect(req.depth).toBe('standard');
    expect(ids(req.required)).toEqual(['screens', 'specs']);
  });
});

describe('the risk tier of a promotion range', () => {
  test('a bounded low-risk change: base only, no regression; smoke after deploy', () => {
    const w = world();
    change(w, { 'app/a.ts': '1\n', 'docs/a.md': 'x\n' });
    const t = tier(w);
    expect(t.tier).toBe('bounded');
    expect(t.depth).toBe('light');
    expect(ids(t.pertinent)).toEqual([]);
    expect(t.regression).toEqual([]);
    expect(ids(t.smoke)).toEqual(['prod-smoke']);
  });

  test('a migration (a path at regression_at) is critical: regression on top of the pertinent checks', () => {
    const w = world();
    change(w, { 'app/a.ts': '1\n' });
    change(w, { 'db/migrations/001.sql': 'create table t();\n' });
    const t = tier(w);
    expect(t.tier).toBe('critical');
    expect(t.depth).toBe('deep');
    expect(ids(t.pertinent)).toEqual([]);
    expect(ids(t.regression)).toEqual(['e2e-regression']);
    expect(ids(t.smoke)).toEqual(['prod-smoke']);
    expect(t.reasons.join('\n')).toContain('db/migrations/001.sql');
  });

  test('a file no depth rule matches is uncertain: critical under unmatched regression, its default depth under unmatched default', () => {
    const w = world();
    change(w, { 'src/new.ts': '1\n' });
    const t = tier(w);
    expect(t.tier).toBe('critical');
    expect(t.reasons.join('\n')).toContain('src/new.ts');
    const loose = world(yaml(S1, evidence(PROMOTE.replace('unmatched: regression', 'unmatched: default'))));
    change(loose, { 'src/new.ts': '1\n' });
    expect(tier(loose)).toMatchObject({ tier: 'bounded', depth: 'none', regression: [] });
  });

  test('regression_at lowered to standard makes a standard range critical; at deep it stays bounded', () => {
    const w = world();
    change(w, { 'tests/a.spec.ts': '1\n' });
    const t = tier(w);
    expect(t).toMatchObject({ tier: 'bounded', depth: 'standard' });
    expect(ids(t.pertinent)).toEqual([]);
    const tight = world(yaml(S1, evidence(PROMOTE.replace('regression_at: deep', 'regression_at: standard'))));
    change(tight, { 'tests/a.spec.ts': '1\n' });
    expect(ids(tier(tight).regression)).toEqual(['e2e-regression']);
  });

  test('an app hop (src/**) never requires a change-stage check such as screens: those stay on the pull request into the source branch', () => {
    const src = evidence(PROMOTE, CHECKS.replace('min_depth: light, cmd: \'bun run shoot\'', 'min_depth: light, paths: [\'app/**\', \'src/**\', \'db/**\'], cmd: \'bun run shoot\''));
    const w = world(yaml(S1, src.replace('      - { paths: [\'app/**\'], depth: light }', '      - { paths: [\'app/**\', \'src/**\'], depth: light }')));
    change(w, { 'src/page.tsx': '1\n' });
    const t = tier(w);
    expect(t).toMatchObject({ tier: 'bounded', depth: 'light' });
    expect(ids(t.pertinent)).toEqual([]);
    expect(ids([...t.pertinent, ...t.regression])).not.toContain('screens');
    expect(changeDepthWithKeys(w.r.dir, w.main, ['src/page.tsx'], w.r.git('rev-parse', 'staging'), w.loaded).required.map(c => c.id)).toEqual(['screens']);
  });

  test('a check that declares stage promote is pertinent to the promotion it matches', () => {
    const both = evidence(PROMOTE, `${CHECKS}    - { id: api-contract, kind: test-run, tool: bun, envs: [staging], min_depth: light, stage: [change, promote], cmd: 'bun run test:api' }\n`);
    const w = world(yaml(S1, both));
    change(w, { 'app/a.ts': '1\n' });
    expect(ids(tier(w).pertinent)).toEqual(['api-contract']);
  });

  test('--depth raises a promotion, never lowers it', () => {
    const w = world();
    change(w, { 'app/a.ts': '1\n' });
    expect(tier(w, { raise: 'deep' }).tier).toBe('critical');
    const m = world();
    change(m, { 'db/migrations/001.sql': 'x\n' });
    expect(tier(m, { raise: 'none' }).tier).toBe('critical');
  });

  test('a gate key changed in the range takes depth standard', () => {
    const w = world();
    change(w, { '.agents/project.yaml': yaml(S1, evidence().replace('cmd: \'bun run shoot\'', 'cmd: \'bun run shoot2\'')) });
    expect(tier(w).depth).toBe('standard');
  });

  test('a PR in the range with a regression label fires the regression; a labelled PR outside it does not; unreadable labels are critical', () => {
    const ev = yaml(S1, evidence(`${PROMOTE}    labels: [edd:regression]\n`));
    const w = world(ev);
    const inRange = change(w, { 'app/a.ts': '1\n' });
    const prs = (shas: string[]): (() => LabeledPr[]) => () => shas.map((s, i) => ({ number: i + 1, label: 'edd:regression', commits: [s] }));
    expect(tier(w, { labeledPrs: prs([inRange]) }).tier).toBe('critical');
    expect(tier(w, { labeledPrs: prs([w.main]) }).tier).toBe('bounded');
    const mid = change(w, { 'app/b.ts': '1\n' });
    change(w, { 'app/c.ts': '1\n' });
    expect(tier(w, { candidate: mid, labeledPrs: () => [{ number: 9, label: 'edd:regression', commits: [mid, w.r.git('rev-parse', 'staging')] }] }).tier).toBe('critical');
    expect(tier(w, { labeledPrs: () => null }).tier).toBe('critical');
    expect(tier(w).tier).toBe('critical');
    expect(tier(w).reasons.join('\n')).toContain('could not be read');
  });

  test('no labels declared: no host is asked', () => {
    const w = world();
    change(w, { 'app/a.ts': '1\n' });
    expect(tier(w, { labeledPrs: () => { throw new Error('asked the host'); } }).tier).toBe('bounded');
  });
});

describe('reading the labels from the pull request list (not the search index)', () => {
  const row = (number: number, labels: string[], merge: string | null, head: string): unknown => ({ number, labels: labels.map(name => ({ name })), mergeCommit: merge === null ? null : { oid: merge }, headRefOid: head });
  test('keeps the pull requests that carry a declared label, with their merge and head commits', () => {
    const json = JSON.stringify([row(1, ['edd:regression', 'x'], 'm1', 'h1'), row(2, ['x'], 'm2', 'h2'), row(3, ['edd:regression'], null, 'h3')]);
    expect(labeledPrsFrom(json, ['edd:regression'], 10)).toEqual([{ number: 1, label: 'edd:regression', commits: ['m1', 'h1'] }, { number: 3, label: 'edd:regression', commits: ['h3'] }]);
  });
  test('label names match without regard to case, as on GitHub', () => {
    const json = JSON.stringify([row(5, ['EDD:Regression'], 'm5', 'h5')]);
    expect(labeledPrsFrom(json, ['edd:regression'], 10)).toEqual([{ number: 5, label: 'edd:regression', commits: ['m5', 'h5'] }]);
  });

  test('a label that is not a {name} object cannot be read', () => {
    expect(labeledPrsFrom(JSON.stringify([{ number: 1, labels: ['edd:regression'], mergeCommit: null, headRefOid: 'h' }]), ['edd:regression'], 10)).toBeNull();
  });

  test('the commits of one pull request: every oid, or unreadable at the limit or on bad output', () => {
    expect(prCommitsFrom(JSON.stringify({ commits: [{ oid: 'a' }, { oid: 'b' }] }), 10)).toEqual(['a', 'b']);
    expect(prCommitsFrom(JSON.stringify({ commits: [{ oid: 'a' }, { oid: 'b' }] }), 2)).toBeNull();
    expect(prCommitsFrom(JSON.stringify({ commits: [{ sha: 'a' }] }), 10)).toBeNull();
    expect(prCommitsFrom('nope', 10)).toBeNull();
  });

  test('a list that reaches the limit, or output that is not a list of pull requests, cannot be read', () => {
    expect(labeledPrsFrom(JSON.stringify([row(1, [], 'm', 'h'), row(2, [], 'm', 'h')]), ['edd:regression'], 2)).toBeNull();
    expect(labeledPrsFrom('not json', ['edd:regression'], 10)).toBeNull();
    expect(labeledPrsFrom('{}', ['edd:regression'], 10)).toBeNull();
    expect(labeledPrsFrom(JSON.stringify([{ labels: [] }]), ['edd:regression'], 10)).toBeNull();
    expect(labeledPrsFrom(JSON.stringify([{ number: 1, labels: 'edd:regression' }]), ['edd:regression'], 10)).toBeNull();
  });
});

describe('the exact candidate: a run counts only on a deployment of the candidate', () => {
  const c = 'a'.repeat(40);
  test('the deployment of the candidate passes', () => {
    expect(candidateDeploymentProblems(c, c)).toEqual([]);
  });
  test('another commit, or a commit that cannot be read, does not count', () => {
    expect(candidateDeploymentProblems(c, 'b'.repeat(40)).join('\n')).toContain('not the candidate');
    expect(candidateDeploymentProblems(c, null).join('\n')).toContain('could not be read');
  });
});

describe('edd plan --promote (command)', () => {
  function run(cwd: string, args: string[]): { code: number, out: string } {
    const p = Bun.spawnSync(['bun', EDD, ...args], { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}${p.stderr.toString()}` };
  }

  test('a bounded low-risk range prints its tier and checks, exit 0', () => {
    const w = world();
    change(w, { 'app/a.ts': '1\n' });
    const res = run(w.r.dir, ['plan', '--promote', 'staging', 'main']);
    expect(res.code).toBe(0);
    expect(res.out).toContain('tier bounded');
    expect(res.out).not.toContain('pertinent screens');
    expect(res.out).not.toContain('regression e2e-regression');
    expect(res.out).toContain('smoke prod-smoke');
  });

  test('a range with a migration prints the critical tier, the regression and the smoke', () => {
    const w = world();
    change(w, { 'db/migrations/001.sql': 'x\n' });
    const res = run(w.r.dir, ['plan', '--promote', 'staging', 'main']);
    expect(res.code).toBe(0);
    expect(res.out).toContain('tier critical');
    expect(res.out).toContain('regression e2e-regression');
    expect(res.out).toContain('bun run test:e2e');
    expect(res.out).toContain('smoke prod-smoke');
  });

  test('nothing to promote: exit 0 and says so', () => {
    const w = world();
    const res = run(w.r.dir, ['plan', '--promote', 'staging', 'main']);
    expect(res.code).toBe(0);
    expect(res.out).toContain('nothing to promote');
    expect(res.out).not.toMatch(/^ {2}tier /m);
  });

  test('labels declared and no host to read them: critical, and the reason says so', () => {
    const w = world(yaml(S1, evidence(`${PROMOTE}    labels: [edd:regression]\n`)));
    change(w, { 'app/a.ts': '1\n' });
    const res = run(w.r.dir, ['plan', '--promote', 'staging', 'main']);
    expect(res.code).toBe(0);
    expect(res.out).toContain('tier critical');
    expect(res.out).toContain('could not be read');
  });

  test('a project with no map, or no evidence.promote, gets no tier: exit 2; plain plan is unaffected', () => {
    for (const text of [yaml(NO_MAP), yaml(S1, evidence(null))]) {
      const w = world(text);
      change(w, { 'app/a.ts': '1\n' });
      const res = run(w.r.dir, ['plan', '--promote', 'staging', 'main']);
      expect(res.code).toBe(2);
      expect(res.out).not.toMatch(/^ {2}tier /m);
      const plain = run(w.r.dir, ['plan']);
      expect(plain.code).toBe(0);
      expect(plain.out).toContain('edd plan: depth');
      expect(plain.out).not.toMatch(/\btier\b/);
    }
  });

  test('a source that does not feed the target is refused', () => {
    const w = world();
    change(w, { 'app/a.ts': '1\n' });
    const res = run(w.r.dir, ['plan', '--promote', 'main', 'staging']);
    expect(res.code).toBe(1);
  });

  test('a candidate that is not on the source branch is refused', () => {
    const w = world();
    change(w, { 'app/a.ts': '1\n' });
    w.r.git('checkout', '-q', '-b', 'side', w.main);
    const side = w.r.commit('feat: side\n\nSession: author', { 'db/migrations/9.sql': 'x\n' });
    const res = run(w.r.dir, ['plan', '--promote', 'staging', 'main', side]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('not on origin/staging');
  });

  test('--deployment: the candidate passes, another commit fails', () => {
    const w = world();
    const c = change(w, { 'app/a.ts': '1\n' });
    const ok = run(w.r.dir, ['plan', '--promote', 'staging', 'main', '--deployment', c]);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('is the candidate');
    const no = run(w.r.dir, ['plan', '--promote', 'staging', 'main', '--deployment', w.main]);
    expect(no.code).toBe(1);
    expect(no.out).toContain('not the candidate');
  });

  test('a default branch the contract does not protect supplies no contract: refused', () => {
    const w = world();
    change(w, { 'app/a.ts': '1\n' });
    w.r.git('branch', 'other', w.main);
    publish(w.r);
    w.r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/other');
    const res = run(w.r.dir, ['plan', '--promote', 'staging', 'main']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('not a protected branch');
  });
});

describe('evidence.github_environments: an EDD env name mapped to a GitHub environment name', () => {
  const MAP = '  github_environments: { staging: Preview, production: Production }\n';

  test('absent, the contract carries no mapping, so its digest is what it was', () => {
    expect('github_environments' in parse(evidence()).contract).toBe(false);
    expect('github_environments' in parse(`${evidence()}  github_environments: {}\n`).contract).toBe(false);
  });

  test('declared, the mapping is read as written', () => {
    const loaded = parse(`${evidence()}${MAP}`);
    expect(loaded.contract.github_environments).toEqual({ staging: 'Preview', production: 'Production' });
    expect(loaded.warnings).toEqual([]);
  });

  test('a key no agentic check names is a warning, not an error', () => {
    const loaded = parse(`${evidence()}  github_environments: { qa: QA }\n`);
    expect(loaded.warnings.join('\n')).toContain('evidence.github_environments.qa');
  });

  test.each([
    ['a mapping that is not a map', '  github_environments: [staging]\n', 'evidence.github_environments must be a map'],
    ['a value that is not a string', '  github_environments: { staging: 1 }\n', 'evidence.github_environments.staging'],
    ['an empty value', '  github_environments: { staging: \'\' }\n', 'evidence.github_environments.staging'],
    ['a value with surrounding spaces', '  github_environments: { staging: \' Preview\' }\n', 'evidence.github_environments.staging'],
    ['a null value', '  github_environments: { staging: null }\n', 'evidence.github_environments.staging'],
    ['local, which never has a deployment', '  github_environments: { local: Preview }\n', 'evidence.github_environments.local'],
  ])('a contract error: %s', (_name, block, names) => {
    expect(() => parse(`${evidence()}${block}`)).toThrow(ContractError);
    expect(() => parse(`${evidence()}${block}`)).toThrow(names);
  });
});

describe('edd deployment (command): a promotion check against a deployment', () => {
  function run(cwd: string, args: string[], env: Record<string, string> = {}): { code: number, out: string } {
    const p = Bun.spawnSync(['bun', EDD, ...args], { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ...env } });
    return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}${p.stderr.toString()}` };
  }

  test('plan --promote says which check needs a deployment of the candidate and claims no run on one otherwise', () => {
    const w = world();
    change(w, { 'db/migrations/001.sql': 'x\n' });
    const res = run(w.r.dir, ['plan', '--promote', 'staging', 'main']);
    expect(res.code).toBe(0);
    expect(res.out).not.toContain('every run goes against a deployment');
    expect(res.out).toMatch(/^ {4}regression e2e-regression \(.*\): bun run test:e2e; needs a successful GitHub deployment of the candidate in staging$/m);
  });

  test('a check whose envs are only local needs no deployment: exit 0, nothing written', () => {
    const w = world();
    const c = change(w, { 'app/a.ts': '1\n' });
    const file = `${w.r.dir}/.git/edd-env`;
    const res = run(w.r.dir, ['deployment', 'screens', c, '--env-file', file]);
    expect(res.code).toBe(0);
    expect(res.out).toContain('no deployment needed');
    expect(Bun.file(file).size).toBe(0);
  });

  test('a check id the contract does not declare is refused', () => {
    const w = world();
    const c = change(w, { 'app/a.ts': '1\n' });
    const res = run(w.r.dir, ['deployment', 'nope', c]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('nope');
  });

  test('a staging check with no GitHub host to read deployments from fails closed', () => {
    const w = world();
    const c = change(w, { 'app/a.ts': '1\n' });
    const res = run(w.r.dir, ['deployment', 'e2e-regression', c]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('could not read deployments of staging');
  });

  test('a mapped env: plan and deployment name the EDD env and its GitHub environment', () => {
    const w = world(yaml(S1, `${evidence()}  github_environments: { staging: Preview }\n`));
    const c = change(w, { 'db/migrations/001.sql': 'x\n' });
    const plan = run(w.r.dir, ['plan', '--promote', 'staging', 'main']);
    expect(plan.out).toMatch(/^ {4}regression e2e-regression \(.*\): bun run test:e2e; needs a successful GitHub deployment of the candidate in staging \(GitHub environment Preview\)$/m);
    const res = run(w.r.dir, ['deployment', 'e2e-regression', c]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('could not read deployments of staging (GitHub environment Preview)');
  });
});
