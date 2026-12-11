import type { Repo } from './fixture.ts';

import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import { makeRepo } from './fixture.ts';
import { bunTestFilePattern, covered, isTestFile, parseTestCmd, parseTestSegments, readPackageScripts, testFiles } from './test-discovery.ts';

const repos: Repo[] = [];
afterEach(() => {
  while (repos.length > 0) { repos.pop()?.cleanup(); }
});

describe('bunTestFilePattern', () => {
  test('matches Bun test file naming variants and rejects plain source files', () => {
    for (const f of ['a.test.ts', 'dir/b_test.tsx', 'c.spec.js', 'd_spec.jsx', 'e.test.mjs', 'f_spec.cjs']) {
      expect(bunTestFilePattern.test(f), f).toBe(true);
    }
    for (const f of ['a.ts', 'test.ts', 'contest.ts', 'specs.ts', 'README.md', 'a.test.json']) {
      expect(bunTestFilePattern.test(f), f).toBe(false);
    }
  });

  test('isTestFile is the one test-file rule, built on bunTestFilePattern', () => {
    for (const f of ['src/a.test.ts', 'tests/e2e/login.spec.ts', 'cli/x_test.tsx', 'src/page.test.tsx']) {
      expect(isTestFile(f), f).toBe(true);
    }
    for (const f of ['src/a.ts', 'tests/fixtures/x.ts', 'src/test-utils.ts', 'docs/a.test.md']) {
      expect(isTestFile(f), f).toBe(false);
    }
  });
});

describe('parseTestCmd and parseTestSegments', () => {
  test('parses bun test with directory filters and junit reporter flags', () => {
    expect(parseTestCmd('bun test ./scripts ./cli --reporter=junit --reporter-outfile=x')).toEqual({
      runner: 'bun',
      cwd: null,
      filters: ['./scripts', './cli'],
      changed: false,
    });
  });

  test('resolves bun run scripts through package.json scripts map', () => {
    expect(parseTestCmd('bun run test', { test: 'bun test --pass-with-no-tests cli/ scripts/' })).toEqual({
      runner: 'bun',
      cwd: null,
      filters: ['cli/', 'scripts/'],
      changed: false,
    });
  });

  test('handles && chains with same or distinct --cwd', () => {
    expect(parseTestCmd('bun test ./scripts && bun test ./cli')).toEqual({
      runner: 'bun',
      cwd: null,
      filters: ['./scripts', './cli'],
      changed: false,
    });
    const segs = parseTestSegments('bun run test', {
      test: 'bun test --pass-with-no-tests cli/ scripts/ && bun test --pass-with-no-tests --cwd .agents/skills/acli/scripts',
    });
    expect(segs).toEqual([
      { runner: 'bun', cwd: null, filters: ['cli/', 'scripts/'], changed: false },
      { runner: 'bun', cwd: '.agents/skills/acli/scripts', filters: [], changed: false },
    ]);
  });

  test('honours --cwd before or after test', () => {
    expect(parseTestCmd('bun --cwd packages/web test ./src')).toEqual({
      runner: 'bun',
      cwd: 'packages/web',
      filters: ['./src'],
      changed: false,
    });
    expect(parseTestCmd('bun test --cwd=packages/web auth')).toEqual({
      runner: 'bun',
      cwd: 'packages/web',
      filters: ['auth'],
      changed: false,
    });
  });

  test('detects {changed} placeholder', () => {
    expect(parseTestCmd('bun test {changed} --reporter=junit --reporter-outfile={out}/junit.xml')).toEqual({
      runner: 'bun',
      cwd: null,
      filters: [],
      changed: true,
    });
  });

  test('parses playwright runner', () => {
    expect(parseTestCmd('bunx playwright test tests/e2e --reporter=json')).toEqual({
      runner: 'playwright',
      cwd: null,
      filters: ['tests/e2e'],
      changed: false,
    });
  });

  test('returns null on env prefix, pipe, semicolon, sh -c, or unknown script', () => {
    expect(parseTestCmd('FOO=1 bun test ./scripts')).toBeNull();
    expect(parseTestCmd('env FOO=1 bun test ./scripts')).toBeNull();
    expect(parseTestCmd('bun test ./scripts | tee out.log')).toBeNull();
    expect(parseTestCmd('bun test ./scripts; echo ok')).toBeNull();
    expect(parseTestCmd('sh -c "bun test"')).toBeNull();
    expect(parseTestCmd('bun run missing', {})).toBeNull();
  });

  test('ignores non-test static segments inside && chains', () => {
    const scripts = {
      'repo:gates': 'bun scripts/tooling-check.ts gates && bun run skills:test',
      'skills:test': 'bun test --pass-with-no-tests ./.agents/skills',
    };
    expect(parseTestSegments('bun run repo:gates', scripts)).toEqual([
      { runner: 'bun', cwd: null, filters: ['./.agents/skills'], changed: false },
    ]);
    expect(parseTestSegments('eslint .', scripts)).toEqual([]);
  });
});

describe('testFiles and covered on a fixture repo', () => {
  test('counts 0 tests when a directory has none, dir prefix, substring filter, and absolute path', () => {
    const r = makeRepo();
    repos.push(r);
    r.commit('chore: init', {
      'src/auth/login.test.ts': 'export {};\n',
      'src/app_test.tsx': 'export {};\n',
      'tests/e2e.spec.ts': 'export {};\n',
      'src/helper.ts': 'export {};\n',
      '.agents/skills/edd/pr.test.ts': 'export {};\n',
      'package.json': JSON.stringify({ scripts: { unit: 'bun test ./src' } }),
    });
    const files = testFiles(r.dir);
    expect(files).toEqual([
      '.agents/skills/edd/pr.test.ts',
      'src/app_test.tsx',
      'src/auth/login.test.ts',
      'tests/e2e.spec.ts',
    ]);
    expect(readPackageScripts(r.dir)).toEqual({ unit: 'bun test ./src' });
    expect(covered(files, parseTestCmd('bun test ./scripts ./cli')!, r.dir)).toEqual([]);
    expect(covered(files, parseTestCmd('bun test ./src')!, r.dir)).toEqual(['src/app_test.tsx', 'src/auth/login.test.ts']);
    expect(covered(files, parseTestCmd('bun test auth')!, r.dir)).toEqual(['src/auth/login.test.ts']);
    expect(covered(files, parseTestCmd('bun test')!, r.dir)).toEqual(['src/app_test.tsx', 'src/auth/login.test.ts', 'tests/e2e.spec.ts']);
    expect(covered(files, parseTestCmd(`bun test ${join(r.dir, 'tests')}`)!, r.dir)).toEqual(['tests/e2e.spec.ts']);
    expect(covered(files, parseTestCmd('bun test ./.agents/skills')!, r.dir)).toEqual(['.agents/skills/edd/pr.test.ts']);
  });

  test('respects bunfig.toml [test] root and ignore', () => {
    const r = makeRepo();
    repos.push(r);
    r.commit('chore: bunfig', {
      'bunfig.toml': '[test]\nroot = "./src"\nignore = ["src/ignored/**"]\n',
      'src/ok.test.ts': 'export {};\n',
      'src/ignored/skip.test.ts': 'export {};\n',
      'tests/outside.test.ts': 'export {};\n',
    });
    expect(testFiles(r.dir)).toEqual(['src/ok.test.ts']);
  });

  test('resolves --cwd sub-package scripts and root-cwd script-spawned bun test calls', () => {
    const r = makeRepo();
    repos.push(r);
    r.commit('chore: packages', {
      'package.json': JSON.stringify({ scripts: { 'check:example': 'bun scripts/check-example.ts' } }),
      'packages/scaffolder/package.json': JSON.stringify({ scripts: { test: 'bun test' } }),
      'packages/scaffolder/tests/smoke.test.ts': 'export {};\n',
      'packages/example/src/notes.test.ts': 'export {};\n',
      'scripts/check-example.ts': 'import { join } from \'node:path\';\nconst root = join(import.meta.dir, \'..\');\nconst steps = [{ cwd: root, cmd: [\'bun\', \'test\', \'--preload\', \'./packages/example/setup.ts\', \'packages/example\'] }];\nexport { steps };\n',
    });
    const files = testFiles(r.dir);
    const pkgSegs = parseTestSegments('bun run --cwd packages/scaffolder test', readPackageScripts(r.dir), r.dir);
    expect(pkgSegs).toEqual([{ runner: 'bun', cwd: 'packages/scaffolder', filters: [], changed: false }]);
    expect(covered(files, pkgSegs!, r.dir)).toEqual(['packages/scaffolder/tests/smoke.test.ts']);

    const scriptSegs = parseTestSegments('bun run check:example', readPackageScripts(r.dir), r.dir);
    expect(scriptSegs).toEqual([{ runner: 'bun', cwd: null, filters: ['packages/example'], changed: false }]);
    expect(covered(files, scriptSegs!, r.dir)).toEqual(['packages/example/src/notes.test.ts']);
  });

  test('treats script-spawned bun test calls as unparseable when cwd is not provably repo root or args are not static', () => {
    const r = makeRepo();
    repos.push(r);
    r.commit('chore: script spawns', {
      'packages/example/src/notes.test.ts': 'export {};\n',
      'zz-not-in-ci/foo.test.ts': 'export {};\n',
      'packages/consumer-fixture/run-leg.ts': 'function run(cwd: string, cmd: string[]) { return { cwd, cmd }; }\nexport function runLeg(consumer: string) { return run(consumer, [\'bun\', \'test\', \'--pass-with-no-tests\']); }\n',
      'scripts/non-root.ts': 'import { join } from \'node:path\';\nconst root = join(import.meta.dir, \'..\');\nconst example = join(root, \'packages\', \'example\');\nexport const steps = [{ cwd: example, cmd: [\'bun\', \'test\'] }];\n',
      'scripts/spawn-non-root.ts': 'export function go(consumer: string) { return Bun.spawnSync([\'bun\', \'test\'], { cwd: consumer }); }\n',
      'scripts/dynamic-args.ts': 'import { join } from \'node:path\';\nconst root = join(import.meta.dir, \'..\');\nexport function go(target: string) { return [{ cwd: root, cmd: [\'bun\', \'test\', target] }]; }\n',
      'scripts/spread-args.ts': 'import { join } from \'node:path\';\nconst root = join(import.meta.dir, \'..\');\nexport function go(extra: string[]) { return [{ cwd: root, cmd: [\'bun\', \'test\', ...extra] }]; }\n',
      'scripts/spawn-root.ts': 'import { join } from \'node:path\';\nconst root = join(import.meta.dir, \'..\');\nexport function go() { return Bun.spawnSync([\'bun\', \'test\', \'packages/example\'], { cwd: root }); }\n',
    });
    const files = testFiles(r.dir);
    expect(parseTestSegments('bun packages/consumer-fixture/run-leg.ts --leg x', {}, r.dir)).toBeNull();
    expect(parseTestSegments('bun scripts/non-root.ts', {}, r.dir)).toBeNull();
    expect(parseTestSegments('bun scripts/spawn-non-root.ts', {}, r.dir)).toBeNull();
    expect(parseTestSegments('bun scripts/dynamic-args.ts', {}, r.dir)).toBeNull();
    expect(parseTestSegments('bun scripts/spread-args.ts', {}, r.dir)).toBeNull();

    const rootSpawn = parseTestSegments('bun scripts/spawn-root.ts', {}, r.dir);
    expect(rootSpawn).toEqual([{ runner: 'bun', cwd: null, filters: ['packages/example'], changed: false }]);
    expect(covered(files, rootSpawn!, r.dir)).toEqual(['packages/example/src/notes.test.ts']);
  });
});
