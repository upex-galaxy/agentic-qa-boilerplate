import type { DoctorFinding, DoctorHost } from './doctor.ts';
import type { Repo } from './fixture.ts';

import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import { SKILLS_ALIAS_DEFERRED_MARKER, SKILLS_ALIAS_MISSING_ERROR } from '../../../cli/lib/agent-compatibility.ts';
import { coreEvidenceBlock } from '../git-policy-setup.ts';
import { ALLOWED_SIGNERS, loadContract, treeReader } from './contract.ts';
import { applyFixes, doctorExitCode, doctorReport, formatDoctor, runDoctor } from './doctor.ts';
import { fakeKey, makeRepo, projectYaml } from './fixture.ts';
import { MAINTAINER_KEYS, SYMLINK_REFUSED } from './signers.ts';

const repos: Repo[] = [];
afterEach(() => {
  while (repos.length > 0) { repos.pop()?.cleanup(); }
});

const CLEAN_CONTRACT = `evidence:
  static:
    - { id: lint, cmd: 'bun run lint:check', where: [ci] }
    - { id: unit, cmd: 'bun test ./scripts', where: [pre-push, ci] }
  agentic:
    - { id: gate-tests, kind: test-run, tool: bun, envs: [local], min_depth: standard, paths: ['scripts/**'], cmd: 'bun test --pass-with-no-tests ./scripts --reporter=junit --reporter-outfile={out}/junit.xml' }
  depth:
    default: none
    rules:
      - { paths: ['scripts/**'], depth: standard }
`;

function cleanRepo(opts: { yaml?: string, policy?: string, files?: Record<string, string>, key?: string | null, harnesses?: string } = {}): { r: Repo, base: string, key: string } {
  const r = makeRepo();
  repos.push(r);
  const key = opts.key === undefined ? fakeKey('doctor-clean') : (opts.key ?? fakeKey('unused'));
  if (opts.key !== null) {
    r.git('config', 'gpg.format', 'ssh');
    r.git('config', 'user.signingkey', `key::${key}`);
  }
  const harnessesLine = opts.harnesses ?? 'harnesses: [codex]\n';
  const yaml = opts.yaml ?? `${harnessesLine}${projectYaml(CLEAN_CONTRACT, opts.policy ?? 'forbidden')}`;
  const files: Record<string, string> = {
    '.gitignore': '.session/\n',
    '.agents/project.yaml': yaml,
    [ALLOWED_SIGNERS]: `test@example.com namespaces="git" ${key}\n`,
    'package.json': JSON.stringify({ scripts: { 'lint:check': 'eslint .' } }),
    'scripts/a.test.ts': 'export {};\n',
    ...(opts.files ?? {}),
  };
  const base = r.commit('chore: init', files);
  r.git('update-ref', 'refs/remotes/origin/main', base);
  mkdirSync(join(r.dir, '.session', 'evidence', 'artifacts'), { recursive: true });
  return { r, base, key };
}

function run(r: Repo, opts: { host?: DoctorHost | null, listTests?: boolean, listPlaywright?: (cmd: string, cwd: string) => number | null } = {}): DoctorFinding[] {
  const loaded = loadContract(treeReader(r.dir), 'working tree');
  return runDoctor({
    cwd: r.dir,
    primary: r.dir,
    loaded,
    host: opts.host ?? null,
    listTests: opts.listTests ?? false,
    listPlaywright: opts.listPlaywright,
  });
}

function withIsolatedGitConfig<T>(dir: string, fn: () => T): T {
  const emptyConfig = join(dir, '..', 'empty-gitconfig');
  writeFileSync(emptyConfig, '');
  const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
  const prevNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
  process.env.GIT_CONFIG_GLOBAL = emptyConfig;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  try { return fn(); }
  finally {
    if (prevGlobal === undefined) { delete process.env.GIT_CONFIG_GLOBAL; }
    else { process.env.GIT_CONFIG_GLOBAL = prevGlobal; }
    if (prevNoSystem === undefined) { delete process.env.GIT_CONFIG_NOSYSTEM; }
    else { process.env.GIT_CONFIG_NOSYSTEM = prevNoSystem; }
  }
}

describe('D1 tests-found', () => {
  test('errors when a test-run check finds 0 tests without allow_empty', () => {
    const { r } = cleanRepo({
      yaml: `harnesses: [codex]\n${projectYaml(`evidence:
  static:
    - { id: unit, cmd: 'bun test ./src', where: [ci] }
  agentic:
    - { id: gate-tests, kind: test-run, tool: bun, envs: [local], min_depth: standard, paths: ['scripts/**'], cmd: 'bun test --pass-with-no-tests ./scripts ./cli --reporter=junit --reporter-outfile={out}/junit.xml' }
  depth:
    default: none
    rules:
      - { paths: ['scripts/**'], depth: standard }
`, 'forbidden')}`,
      files: { 'src/a.test.ts': 'export {};\n' },
    });
    r.git('rm', '-q', 'scripts/a.test.ts');
    r.commit('chore: drop scripts test');
    const findings = run(r).filter(f => f.id === 'tests-found');
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: 'error' });
    expect(findings[0].message).toContain('gate-tests finds 0 tests: attest will refuse it, and --pass-with-no-tests hides it');
  });

  test('passes when tests exist and emits info when allow_empty is true', () => {
    const { r } = cleanRepo();
    expect(run(r).filter(f => f.id === 'tests-found')).toEqual([]);

    const { r: r2 } = cleanRepo({
      yaml: `harnesses: [codex]\n${projectYaml(`evidence:
  static: []
  agentic:
    - { id: empty-ok, kind: test-run, tool: bun, envs: [local], min_depth: standard, allow_empty: true, cmd: 'bun test ./none' }
  depth:
    default: none
`, 'forbidden')}`,
    });
    const f2 = run(r2).filter(f => f.id === 'tests-found');
    expect(f2).toHaveLength(1);
    expect(f2[0].severity).toBe('info');
  });

  test('warns on {changed} with 0 matching test files and reports info on unparseable or playwright cmds', () => {
    const { r } = cleanRepo({
      yaml: `harnesses: [codex]\n${projectYaml(`evidence:
  static:
    - { id: unit, cmd: 'bun test ./scripts', where: [ci] }
  agentic:
    - { id: changed-only, kind: test-run, tool: bun, envs: [local], min_depth: standard, paths: ['e2e/**'], cmd: 'bun test {changed}' }
    - { id: piped, kind: test-run, tool: bun, envs: [local], min_depth: standard, cmd: 'bun test ./scripts | tee out.log' }
    - { id: pw, kind: test-run, tool: playwright, envs: [local], min_depth: standard, cmd: 'bunx playwright test tests/e2e' }
  depth:
    default: none
`, 'forbidden')}`,
    });
    const findings = run(r).filter(f => f.id === 'tests-found');
    expect(findings.find(f => f.message.includes('changed-only'))?.severity).toBe('warn');
    expect(findings.find(f => f.message.includes('piped'))?.severity).toBe('info');
    expect(findings.find(f => f.message.includes('pw'))?.severity).toBe('info');

    const listed = run(r, { listTests: true, listPlaywright: () => 0 }).filter(f => f.id === 'tests-found');
    expect(listed.find(f => f.message.includes('pw'))?.severity).toBe('error');
  });
});

describe('D2 test-files-uncovered', () => {
  const appOnly = `evidence:
  static:
    - { id: unit, cmd: 'bun test ./scripts ./src', where: [ci] }
  agentic:
    - { id: app-screens, kind: screenshots, tool: playwright-cli, envs: [local], min_depth: light, paths: ['src/**'] }
  depth:
    default: none
    rules:
      - { paths: ['src/**'], depth: light }
`;

  test('warns when test files match a non-test-run check and no test-run check routes them, naming the paths to add', () => {
    const extra: Record<string, string> = {};
    for (let i = 1; i <= 6; i++) { extra[`src/f${i}.test.ts`] = 'export {};\n'; }
    const { r } = cleanRepo({ yaml: `harnesses: [codex]\n${projectYaml(appOnly, 'forbidden')}`, files: extra });
    const findings = run(r).filter(f => f.id === 'test-files-uncovered');
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('warn');
    expect(findings[0].message).toContain('src/**');
    expect(findings[0].message).toContain('app-screens (screenshots)');
    expect(findings[0].message).toContain('(+1 more)');
    expect(findings[0].fix).toContain('src/**/*.test.ts');
    expect(run(r).some(f => f.id === 'app-paths-tests')).toBe(false);
  });

  test('passes when a test-run check routes the test files under app paths', () => {
    const routed = appOnly.replace('  depth:', '    - { id: changed-tests, kind: test-run, tool: bun, envs: [local], min_depth: standard, cmd: \'bun test {changed}\', paths: [\'src/**/*.test.ts\'] }\n  depth:');
    const { r } = cleanRepo({ yaml: `harnesses: [codex]\n${projectYaml(routed, 'forbidden')}`, files: { 'src/f1.test.ts': 'export {};\n' } });
    expect(run(r).filter(f => f.id === 'test-files-uncovered')).toEqual([]);
  });

  test('a pathless non-test check warns for the test files no test-run check routes, at the depth it is asked', () => {
    const pathless = `evidence:
  static:
    - { id: unit, cmd: 'bun test ./scripts ./tools ./other', where: [ci] }
  agentic:
    - { id: gate-tests, kind: test-run, tool: bun, envs: [local], min_depth: standard, paths: ['scripts/**'], cmd: 'bun test --pass-with-no-tests ./scripts --reporter=junit --reporter-outfile={out}/junit.xml' }
    - { id: explore, kind: exploratory, envs: [local], min_depth: standard }
  depth:
    default: none
    rules:
      - { paths: ['scripts/**', 'tools/**'], depth: standard }
`;
    const { r } = cleanRepo({ yaml: `harnesses: [codex]\n${projectYaml(pathless, 'forbidden')}`, files: { 'tools/x_test.ts': 'export {};\n', 'other/y.test.ts': 'export {};\n' } });
    const findings = run(r).filter(f => f.id === 'test-files-uncovered');
    expect(findings).toHaveLength(1);
    expect(findings[0].message).toContain('test files under any path match explore (exploratory, no paths)');
    expect(findings[0].message).toContain('(tools/x_test.ts)');
    expect(findings[0].fix).toContain('tools/**/*_test.ts');
    expect(findings[0].fix).not.toContain('other/');
  });

  test('the suggested glob keeps the real suffix of the test file', () => {
    const { r } = cleanRepo({ yaml: `harnesses: [codex]\n${projectYaml(appOnly, 'forbidden')}`, files: { 'src/a_test.ts': 'export {};\n', 'src/ui/b.spec.tsx': 'export {};\n' } });
    const [f] = run(r).filter(x => x.id === 'test-files-uncovered');
    expect(f.fix).toContain('src/**/*_test.ts, src/ui/**/*.spec.tsx');
    expect(f.fix).not.toContain('*.test.ts');
  });

  test('passes when non-test-run paths match no test files', () => {
    const { r } = cleanRepo({
      yaml: `harnesses: [codex]\n${projectYaml(appOnly.replaceAll('src/**', 'app/**'), 'forbidden')}`,
      files: { 'app/page.tsx': 'export default function Page() { return null; }\n' },
    });
    expect(run(r).filter(f => f.id === 'test-files-uncovered')).toEqual([]);
  });
});

describe('D3 tests-outside-ci', () => {
  test('warns when test files under tests/ never run in CI', () => {
    const { r } = cleanRepo({ files: { 'tests/extra.test.ts': 'export {};\n' } });
    const findings = run(r).filter(f => f.id === 'tests-outside-ci');
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('warn');
    expect(findings[0].message).toContain('1 test files under tests/ never run in CI');
  });

  test('passes when all test files are covered by CI static checks', () => {
    const { r } = cleanRepo();
    expect(run(r).filter(f => f.id === 'tests-outside-ci')).toEqual([]);
  });

  test('reports info and skips warning when a CI check cannot be parsed', () => {
    const { r } = cleanRepo({
      yaml: `harnesses: [codex]\n${projectYaml(`evidence:
  static:
    - { id: unit, cmd: 'bun test ./scripts | cat', where: [ci] }
  agentic: []
  depth:
    default: none
`, 'forbidden')}`,
      files: { 'tests/extra.test.ts': 'export {};\n' },
    });
    const findings = run(r).filter(f => f.id === 'tests-outside-ci');
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('info');
  });

  test('counts tests run by CI workflows and root-cwd script-spawned bun test commands while still warning on uncovered dirs', () => {
    const { r } = cleanRepo({
      yaml: `harnesses: [codex]\n${projectYaml(`evidence:
  static:
    - { id: unit, cmd: 'bun test ./scripts', where: [ci] }
    - { id: gates, cmd: 'bun run gates', where: [ci] }
  agentic: []
  depth:
    default: none
`, 'forbidden')}`,
      files: {
        'package.json': JSON.stringify({ scripts: { gates: 'bun scripts/check-example.ts' } }),
        'scripts/check-example.ts': 'import { join } from \'node:path\';\nconst root = join(import.meta.dir, \'..\');\nexport const steps = [{ cwd: root, cmd: [\'bun\', \'test\', \'--preload\', \'./packages/example/setup.ts\', \'packages/example\'] }];\n',
        'packages/example/src/notes.test.ts': 'export {};\n',
        'packages/scaffolder/package.json': JSON.stringify({ scripts: { test: 'bun test' } }),
        'packages/scaffolder/tests/smoke.test.ts': 'export {};\n',
        '.github/workflows/ci.yml': 'name: CI\non:\n  pull_request:\n  push:\njobs:\n  scaffolder:\n    steps:\n      - name: Scaffolder tests\n        run: bun run --cwd packages/scaffolder test\n',
      },
    });
    expect(run(r).filter(f => f.id === 'tests-outside-ci')).toEqual([]);

    r.commit('test: uncovered', { 'tests/stray.test.ts': 'export {};\n' });
    const findings = run(r).filter(f => f.id === 'tests-outside-ci');
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('warn');
    expect(findings[0].message).toContain('1 test files under tests/ never run in CI');
  });

  test('run-leg shape covers nothing so a fake test outside CI is warned, and static or agentic unparseable scripts emit info', () => {
    const runLegSource = 'function run(cwd: string, cmd: string[]) { return { cwd, cmd }; }\nexport function runLeg(consumer: string) { return run(consumer, [\'bun\', \'test\', \'--pass-with-no-tests\']); }\n';
    const { r } = cleanRepo({
      files: {
        'packages/consumer-fixture/run-leg.ts': runLegSource,
        'zz-not-in-ci/foo.test.ts': 'export {};\n',
        '.github/workflows/ci.yml': 'name: CI\non:\n  pull_request:\n  push:\njobs:\n  consumer:\n    steps:\n      - name: Consumer leg\n        run: bun packages/consumer-fixture/run-leg.ts --leg all\n',
      },
    });
    const workflowFindings = run(r).filter(f => f.id === 'tests-outside-ci');
    expect(workflowFindings).toHaveLength(1);
    expect(workflowFindings[0].severity).toBe('warn');
    expect(workflowFindings[0].message).toContain('1 test files under zz-not-in-ci/ never run in CI');

    const { r: r2 } = cleanRepo({
      yaml: `harnesses: [codex]\n${projectYaml(`evidence:
  static:
    - { id: leg, cmd: 'bun packages/consumer-fixture/run-leg.ts --leg x', where: [ci] }
  agentic:
    - { id: leg-check, kind: test-run, tool: bun, envs: [local], min_depth: standard, cmd: 'bun packages/consumer-fixture/run-leg.ts --leg x' }
  depth:
    default: none
`, 'forbidden')}`,
      files: {
        'packages/consumer-fixture/run-leg.ts': runLegSource,
        'zz-not-in-ci/foo.test.ts': 'export {};\n',
      },
    });
    const ciInfo = run(r2).filter(f => f.id === 'tests-outside-ci');
    expect(ciInfo).toHaveLength(1);
    expect(ciInfo[0].severity).toBe('info');
    const foundInfo = run(r2).filter(f => f.id === 'tests-found');
    expect(foundInfo).toHaveLength(1);
    expect(foundInfo[0].severity).toBe('info');
  });
});

describe('D4 contract-drift', () => {
  function multiBranchRepo(sameContract: boolean, divergeProd: boolean): Repo {
    const baseYaml = `harnesses: [codex]
git_strategy:
  strategy: main-integration
  branches:
    production: main
    integration: dev
  protected: [main, dev]
  policy:
    direct_push_to_protected: forbidden
environments:
  local:
    web_url: http://localhost:3000
${CLEAN_CONTRACT}`;
    const { r, base } = cleanRepo({ yaml: baseYaml });
    r.git('update-ref', 'refs/remotes/origin/dev', base);
    if (!sameContract) {
      r.git('checkout', '-q', '-b', 'dev');
      const devSha = r.commit('chore: raise retention', {
        '.agents/project.yaml': `${baseYaml}  record:\n    artifact_retention_days: 60\n`,
      });
      r.git('update-ref', 'refs/remotes/origin/dev', devSha);
      r.git('checkout', '-q', 'main');
      if (divergeProd) {
        const mainSha = r.commit('chore: change review', {
          '.agents/project.yaml': `${baseYaml}  review:\n    max_rounds: 3\n`,
        });
        r.git('update-ref', 'refs/remotes/origin/main', mainSha);
      }
    }
    return r;
  }

  test('passes when protected branch contracts match', () => {
    const r = multiBranchRepo(true, false);
    expect(run(r).filter(f => f.id === 'contract-drift')).toEqual([]);
  });

  test('emits info pending promotion when integration is ahead with a contract change', () => {
    const r = multiBranchRepo(false, false);
    const findings = run(r).filter(f => f.id === 'contract-drift');
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('info');
    expect(findings[0].message).toContain('pending promotion');
    expect(findings[0].message).toContain('record');
  });

  test('warns when protected branches diverge on contract without pending promotion', () => {
    const r = multiBranchRepo(false, true);
    const findings = run(r).filter(f => f.id === 'contract-drift');
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('warn');
    expect(findings[0].message).toContain('judged by different contracts');
  });

  test('emits info when a protected remote ref is missing locally', () => {
    const { r } = cleanRepo({
      yaml: `harnesses: [codex]
git_strategy:
  strategy: main-integration
  branches:
    production: main
    integration: dev
  protected: [main, dev]
  policy:
    direct_push_to_protected: forbidden
environments:
  local:
    web_url: http://localhost:3000
${CLEAN_CONTRACT}`,
    });
    const findings = run(r).filter(f => f.id === 'contract-drift');
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('info');
    expect(findings[0].message).toContain('fetch dev');
  });
});

describe('D5 env-mapping (offline)', () => {
  test('warns when a non-local env is missing from project.yaml environments and passes when declared', () => {
    const { r: bad } = cleanRepo({
      yaml: `harnesses: [codex]\n${projectYaml(`evidence:
  static:
    - { id: unit, cmd: 'bun test ./scripts', where: [ci] }
  agentic:
    - { id: smoke, kind: test-run, tool: bun, envs: [production], min_depth: standard, cmd: 'bun test ./scripts' }
  depth:
    default: none
`, 'forbidden')}`,
    });
    expect(run(bad).filter(f => f.id === 'env-mapping' && !f.network)).toMatchObject([{ severity: 'warn' }]);

    const { r: ok } = cleanRepo({
      yaml: `harnesses: [codex]\n${projectYaml(`evidence:
  static:
    - { id: unit, cmd: 'bun test ./scripts', where: [ci] }
  agentic:
    - { id: smoke, kind: test-run, tool: bun, envs: [staging], min_depth: standard, cmd: 'bun test ./scripts' }
  depth:
    default: none
`, 'forbidden')}`,
    });
    expect(run(ok).filter(f => f.id === 'env-mapping' && !f.network)).toEqual([]);
  });

  test('online: warns when mapped GitHub environment is absent, passes when present, and skips offline', () => {
    const { r } = cleanRepo({
      yaml: `harnesses: [codex]\n${projectYaml(`evidence:
  static:
    - { id: unit, cmd: 'bun test ./scripts', where: [ci] }
  agentic:
    - { id: smoke, kind: test-run, tool: bun, envs: [staging], min_depth: standard, cmd: 'bun test ./scripts' }
  github_environments:
    staging: Preview
  depth:
    default: none
`, 'forbidden')}`,
    });
    r.git('remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
    const offline = run(r, { host: null }).filter(f => f.id === 'env-mapping' && f.network);
    expect(offline).toMatchObject([{ severity: 'info', network: true, skipped: true }]);

    const absentHost: DoctorHost = {
      read: path => (path === 'repos/acme/widgets/environments' ? { environments: [{ name: 'Production' }] } : null),
    };
    const absent = run(r, { host: absentHost }).filter(f => f.id === 'env-mapping' && f.network);
    expect(absent).toMatchObject([{ severity: 'warn', network: true, skipped: false }]);
    expect(absent[0].message).toContain('will find no deployment in Preview');

    const okHost: DoctorHost = {
      read: path => (path === 'repos/acme/widgets/environments' ? { environments: [{ name: 'Preview' }] } : null),
    };
    expect(run(r, { host: okHost }).filter(f => f.id === 'env-mapping' && f.network)).toEqual([]);
  });
});

describe('D6 pr-target', () => {
  function repoWithWorkflow(): Repo {
    const { r } = cleanRepo({ files: { '.github/workflows/evidence.yml': 'name: EDD\n' } });
    r.git('remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
    return r;
  }

  test('skips as info when offline', () => {
    const r = repoWithWorkflow();
    expect(run(r, { host: null }).filter(f => f.id === 'pr-target')).toMatchObject([{ severity: 'info', network: true, skipped: true }]);
  });

  test('passes on private repo or public repo with active allowing policy', () => {
    const r = repoWithWorkflow();
    const priv: DoctorHost = { read: path => (path === 'repos/acme/widgets' ? { visibility: 'private' } : null) };
    expect(run(r, { host: priv }).filter(f => f.id === 'pr-target')).toEqual([]);

    const allowed: DoctorHost = {
      read: (path) => {
        if (path === 'repos/acme/widgets') { return { visibility: 'public' }; }
        if (path === 'repos/acme/widgets/actions/policies?per_page=100') { return { total_count: 1, policies: [{ id: 1 }] }; }
        if (path === 'repos/acme/widgets/actions/policies/1') {
          return {
            id: 1,
            name: 'edd-evidence-pull-request-target',
            enforcement: 'active',
            conditions: { workflow_path: { include: ['.github/workflows/evidence.yml'] } },
            rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }],
          };
        }
        return null;
      },
    };
    expect(run(r, { host: allowed }).filter(f => f.id === 'pr-target')).toEqual([]);
  });

  test('errors on public repo with missing or blocking policy, and emits info when policies cannot be read', () => {
    const r = repoWithWorkflow();
    const missing: DoctorHost = {
      read: (path) => {
        if (path === 'repos/acme/widgets') { return { visibility: 'public' }; }
        if (path === 'repos/acme/widgets/actions/policies?per_page=100') { return { total_count: 0, policies: [] }; }
        return null;
      },
    };
    const fMissing = run(r, { host: missing }).filter(f => f.id === 'pr-target');
    expect(fMissing).toMatchObject([{ severity: 'error', network: true, skipped: false }]);
    expect(fMissing[0].fix).toContain('git:policy verify');

    const blocked: DoctorHost = {
      read: (path) => {
        if (path === 'repos/acme/widgets') { return { visibility: 'public' }; }
        if (path === 'repos/acme/widgets/actions/policies?per_page=100') { return { total_count: 1, policies: [{ id: 2 }] }; }
        if (path === 'repos/acme/widgets/actions/policies/2') {
          return {
            id: 2,
            name: 'org-lock',
            enforcement: 'active',
            conditions: { workflow_path: { include: ['~ALL'] } },
            rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['push'] } }],
          };
        }
        return null;
      },
    };
    expect(run(r, { host: blocked }).filter(f => f.id === 'pr-target')).toMatchObject([{ severity: 'error', network: true, skipped: false }]);

    const unknown: DoctorHost = {
      read: path => (path === 'repos/acme/widgets' ? { visibility: 'public' } : null),
    };
    expect(run(r, { host: unknown }).filter(f => f.id === 'pr-target')).toMatchObject([{ severity: 'info', network: true, skipped: true }]);
  });
});

describe('D7 signing', () => {
  test('passes when ssh key is configured and present in HEAD and base allowed_signers', () => {
    const { r } = cleanRepo();
    expect(run(r).filter(f => f.id === 'signing')).toEqual([]);
  });

  test('errors on missing signing key, absent allowed_signers, or symlinked allowed_signers', () => {
    const { r: noKey } = cleanRepo({ key: null });
    const noKeyFindings = withIsolatedGitConfig(noKey.dir, () => run(noKey));
    expect(noKeyFindings.some(f => f.id === 'signing' && f.severity === 'error' && f.message.includes('no ssh signing key'))).toBe(true);

    const { r: sym } = cleanRepo();
    sym.git('rm', '-q', ALLOWED_SIGNERS);
    mkdirSync(join(sym.dir, '.agents', 'edd'), { recursive: true });
    symlinkSync('/etc/hosts', join(sym.dir, ALLOWED_SIGNERS));
    sym.git('add', ALLOWED_SIGNERS);
    sym.git('commit', '-q', '-m', 'chore: symlink');
    expect(run(sym).some(f => f.id === 'signing' && f.severity === 'error' && f.message === SYMLINK_REFUSED)).toBe(true);

    const { r: absent } = cleanRepo();
    absent.git('rm', '-q', ALLOWED_SIGNERS);
    absent.git('commit', '-q', '-m', 'chore: drop signers');
    expect(run(absent).some(f => f.id === 'signing' && f.severity === 'error' && f.message.includes('absent'))).toBe(true);
  });

  test('warns when local key is not in allowed_signers and emits info when key is in HEAD but not base', () => {
    const { r } = cleanRepo();
    const other = fakeKey('other-machine');
    r.git('config', 'user.signingkey', `key::${other}`);
    expect(run(r).some(f => f.id === 'signing' && f.severity === 'warn' && f.message.includes('verify invalid'))).toBe(true);

    r.commit('chore: add other key', { [ALLOWED_SIGNERS]: `test@example.com namespaces="git" ${other}\n` });
    expect(run(r).some(f => f.id === 'signing' && f.severity === 'info' && f.message.includes('CI reads the base'))).toBe(true);
  });

  test('warns when allowed_signers lists only the boilerplate maintainer key on a non-untouched repo', () => {
    const { r } = cleanRepo({
      key: MAINTAINER_KEYS[0],
      files: { [ALLOWED_SIGNERS]: `maintainer namespaces="git" ${MAINTAINER_KEYS[0]}\n` },
    });
    const other = fakeKey('someone-else');
    r.commit('chore: had other signer once', { [ALLOWED_SIGNERS]: `other namespaces="git" ${other}\n` });
    const tip = r.commit('chore: back to maintainer', { [ALLOWED_SIGNERS]: `maintainer namespaces="git" ${MAINTAINER_KEYS[0]}\n` });
    r.git('update-ref', 'refs/remotes/origin/main', tip);
    expect(run(r).some(f => f.id === 'signing' && f.severity === 'warn' && f.message.includes('seat the project signer'))).toBe(true);
  });
});

describe('D8 back-merge', () => {
  test('warns when production has commits integration lacks and passes when production is an ancestor', () => {
    const baseYaml = `harnesses: [codex]
git_strategy:
  strategy: main-integration
  branches:
    production: main
    integration: dev
  protected: [main, dev]
  policy:
    direct_push_to_protected: forbidden
environments:
  local:
    web_url: http://localhost:3000
${CLEAN_CONTRACT}`;
    const { r, base } = cleanRepo({ yaml: baseYaml });
    r.git('update-ref', 'refs/remotes/origin/dev', base);
    expect(run(r).filter(f => f.id === 'back-merge')).toEqual([]);

    const hotfix = r.commit('fix: hotfix on main', { 'README.md': 'hotfix\n' });
    r.git('update-ref', 'refs/remotes/origin/main', hotfix);
    const findings = run(r).filter(f => f.id === 'back-merge');
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('warn');
    expect(findings[0].message).toContain('main');
    expect(findings[0].message).toContain('has 1 commits dev');
  });
});

describe('D9 evidence-dir', () => {
  test('errors when .session/evidence/ is not gitignored and reports info when artifacts dir is absent', () => {
    const { r } = cleanRepo({ files: { '.gitignore': 'node_modules/\n' } });
    expect(run(r).some(f => f.id === 'evidence-dir' && f.severity === 'error' && f.message.includes('artifacts would be committed'))).toBe(true);

    const { r: r2 } = cleanRepo();
    const artifacts = join(r2.dir, '.session', 'evidence', 'artifacts');
    rmSync(artifacts, { recursive: true, force: true });
    expect(existsSync(artifacts)).toBe(false);
    const findings = run(r2);
    expect(findings.some(f => f.id === 'evidence-dir' && f.severity === 'info')).toBe(true);
    const applied = applyFixes(findings, { cwd: r2.dir, primary: r2.dir });
    expect(applied.fixed.length).toBe(1);
    expect(existsSync(artifacts)).toBe(true);
  });
});

describe('D10 skills-alias', () => {
  test('warns when claude is declared and .claude/skills is missing, respects deferred marker, and --fix repairs it', () => {
    const { r } = cleanRepo({
      harnesses: 'harnesses: [claude]\n',
      files: {
        'AGENTS.md': '# Agents\n',
        'CLAUDE.md': '@AGENTS.md\n',
        '.agents/skills/edd/SKILL.md': '# edd\n',
      },
    });
    const findings = run(r);
    expect(findings.some(f => f.id === 'skills-alias' && f.severity === 'warn' && f.message.includes(SKILLS_ALIAS_MISSING_ERROR))).toBe(true);

    const marker = join(r.dir, SKILLS_ALIAS_DEFERRED_MARKER);
    mkdirSync(join(marker, '..'), { recursive: true });
    writeFileSync(marker, 'deferred\n');
    expect(run(r).filter(f => f.id === 'skills-alias')).toEqual([]);

    const applied = applyFixes(findings, { cwd: r.dir, primary: r.dir });
    expect(applied.failed).toEqual([]);
    expect(lstatSync(join(r.dir, '.claude', 'skills')).isSymbolicLink()).toBe(true);
    expect(run(r).filter(f => f.id === 'skills-alias')).toEqual([]);
  });
});

describe('D11 pr-flow', () => {
  test('fails with exit 1 on allowed, reports info with exit 0 on explicit evidence, passes on forbidden and confirm', () => {
    const { r: allowed } = cleanRepo({ policy: 'allowed' });
    const fAllowed = run(allowed);
    expect(fAllowed.some(f => f.id === 'pr-flow' && f.severity === 'error' && f.message === 'EDD does not support direct push without evidence to a protected branch: use a PR flow (forbidden) or declare the solo-main exception (evidence)')).toBe(true);
    expect(doctorExitCode(fAllowed)).toBe(1);

    const { r: ev } = cleanRepo({ policy: 'evidence' });
    const fEv = run(ev);
    expect(fEv.some(f => f.id === 'pr-flow' && f.severity === 'info' && f.message.includes('declared solo-main exception'))).toBe(true);
    expect(doctorExitCode(fEv)).toBe(0);

    const { r: forb } = cleanRepo({ policy: 'forbidden' });
    expect(run(forb).filter(f => f.id === 'pr-flow')).toEqual([]);
    expect(doctorExitCode(run(forb))).toBe(0);

    const { r: conf } = cleanRepo({ policy: 'confirm' });
    expect(run(conf).filter(f => f.id === 'pr-flow')).toEqual([]);
    expect(doctorExitCode(run(conf))).toBe(0);
  });

  test('formats report and JSON schema cleanly without modifying allowed_signers during applyFixes', () => {
    const { r } = cleanRepo({ policy: 'evidence' });
    const signersBefore = readFileSync(join(r.dir, ALLOWED_SIGNERS), 'utf8');
    const findings = run(r);
    const report = doctorReport(findings);
    expect(report.schema).toBe('edd-doctor/1');
    expect(report.counts).toEqual({ error: 0, warn: 0, info: 2 });
    expect(formatDoctor(findings)).toContain('edd doctor: 0 error(s), 0 warning(s), 2 info');
    applyFixes(findings, { cwd: r.dir, primary: r.dir });
    expect(readFileSync(join(r.dir, ALLOWED_SIGNERS), 'utf8')).toBe(signersBefore);
  });
});

const CORE_CONTRACT = `evidence:
  static:
    - { id: unit, cmd: 'bun test ./scripts ./src', where: [ci] }
  tests:
    - { id: changed-tests, cmd: 'bun test {changed} --reporter=junit --reporter-outfile={out}/junit.xml', paths: ['scripts/**', 'src/**'] }
`;

describe('D12 contract-shape', () => {
  test('reports the depth preset and the extras it turns on', () => {
    const { r } = cleanRepo();
    const findings = run(r).filter(f => f.id === 'contract-shape');
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('info');
    expect(findings[0].message).toBe('contract shape: depth preset (evidence.agentic, depth, human); extras on: depth');
  });

  test('reports a core contract with no extras', () => {
    const { r } = cleanRepo({ yaml: `harnesses: [codex]\n${projectYaml(CORE_CONTRACT, 'forbidden')}`, files: { 'src/a.ts': 'export {};\n' } });
    expect(run(r).filter(f => f.id === 'contract-shape').map(f => f.message)).toEqual(['contract shape: core (evidence.tests); extras on: none']);
  });
});

describe('D13 core-coverage', () => {
  test('warns on tracked source files no test or app check covers, only for a core contract', () => {
    const { r } = cleanRepo({ yaml: `harnesses: [codex]\n${projectYaml(CORE_CONTRACT, 'forbidden')}`, files: { 'src/a.ts': 'export {};\n', 'lib/b.ts': 'export {};\n', 'lib/c.tsx': 'export {};\n', 'docs/x.md': '# x\n', '.github/workflows/ci.yml': 'on: push\n' } });
    const findings = run(r).filter(f => f.id === 'core-coverage');
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('warn');
    expect(findings[0].message).toBe('2 tracked source files under lib/ match no evidence.tests or evidence.app paths, so a change there needs the static checks only');
  });

  test('passes when every source file is covered or a gate path, and never runs for the depth preset', () => {
    const { r } = cleanRepo({ yaml: `harnesses: [codex]\n${projectYaml(CORE_CONTRACT, 'forbidden')}`, files: { 'src/a.ts': 'export {};\n', 'eslint.config.js': 'export default [];\n' } });
    expect(run(r).filter(f => f.id === 'core-coverage')).toEqual([]);
    const { r: old } = cleanRepo({ files: { 'lib/b.ts': 'export {};\n' } });
    expect(run(old).filter(f => f.id === 'core-coverage')).toEqual([]);
  });

  test('the core block setup writes for a DEV-shaped scaffold leaves no source file uncovered', () => {
    const files: Record<string, string> = {
      'cli/install.ts': 'export {};\n',
      'cli/lib/x.test.ts': 'export {};\n',
      'scripts/agents-setup.ts': 'export {};\n',
      'scripts/lib/edd/contract.ts': 'export {};\n',
      'packages/ui/src/a.tsx': 'export {};\n',
      '.agents/hooks/route.ts': 'export {};\n',
      '.agents/skills/acli/scripts/run.sh': 'echo\n',
      '.opencode/plugins/p.ts': 'export {};\n',
      'docs/index.html': '<p></p>\n',
      'guard-eslint-plugin.js': 'export {};\n',
      'eslint.config.js': 'export default [];\n',
      'middleware.ts': 'export {};\n',
      'supabase/migrations/1_init.sql': 'select 1;\n',
    };
    const block = coreEvidenceBlock({ readFile: () => null, listFiles: () => Object.keys(files) });
    const { r } = cleanRepo({ yaml: `harnesses: [codex]\n${projectYaml(`${block}\n`, 'forbidden')}`, files });
    expect(loadContract(treeReader(r.dir), 'test').shape).toBe('core');
    expect(run(r).filter(f => f.id === 'core-coverage')).toEqual([]);
  });

  test('counts shell, css and html files as source', () => {
    const { r } = cleanRepo({ yaml: `harnesses: [codex]\n${projectYaml(CORE_CONTRACT, 'forbidden')}`, files: { 'src/a.ts': 'export {};\n', 'web/page.html': '<p></p>\n', 'web/site.css': 'p {}\n', 'bin/run.sh': 'echo\n', 'docs/x.md': '# x\n' } });
    expect(run(r).filter(f => f.id === 'core-coverage').map(f => f.message)).toEqual(['3 tracked source files under bin/, web/ match no evidence.tests or evidence.app paths, so a change there needs the static checks only']);
  });

  test('counts scss, sass and less files as source', () => {
    const { r } = cleanRepo({ yaml: `harnesses: [codex]\n${projectYaml(CORE_CONTRACT, 'forbidden')}`, files: { 'src/a.ts': 'export {};\n', 'styles/a.scss': 'p {}\n', 'styles/b.sass': 'p\n', 'styles/c.less': 'p {}\n' } });
    expect(run(r).filter(f => f.id === 'core-coverage').map(f => f.message)).toEqual(['3 tracked source files under styles/ match no evidence.tests or evidence.app paths, so a change there needs the static checks only']);
  });
});
