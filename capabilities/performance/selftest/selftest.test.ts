/**
 * @fileoverview Self-test of the whole chain against a throwaway local server:
 * guard, k6, summary, run record, JUnit. It needs a real k6 and skips without one
 * (the `capability-performance` workflow installs it). A scaled smoke run, a few seconds each.
 */

import type { TargetsFile } from '../core/guard.ts';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { validateRunRecord } from '../../_contract/index.ts';
import { GuardRefusal, loadObjectives, PERFORMANCE_ROOT, runPerformance } from '../core/runner.ts';

const k6Bin = process.env.K6_BIN ?? 'k6';
const hasK6 = (() => {
  try { return Bun.spawnSync([k6Bin, 'version']).exitCode === 0; }
  catch { return false; }
})();

const objectivesPath = join(PERFORMANCE_ROOT, 'project', 'objectives.yaml');
let server: ReturnType<typeof Bun.serve>;
let targets: TargetsFile;
let scratch: string;

beforeAll(() => {
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
  targets = { selftest: { base_url: `http://127.0.0.1:${server.port}`, kind: 'ephemeral', max_profile: 'smoke', authorised_by: 'selftest' } };
  scratch = mkdtempSync(join(tmpdir(), 'perf-selftest-'));
});

afterAll(() => {
  void server.stop(true);
  rmSync(scratch, { recursive: true, force: true });
});

const common = () => ({ target: 'selftest', profile: 'smoke' as const, targets, timeScale: 0.1, thinkTime: 0.2, k6Bin, ci: true });

describe('guard before k6', () => {
  test('a refused run starts nothing and writes nothing', async () => {
    const outDir = join(scratch, 'refused');
    const refusing: TargetsFile = { vercel: { base_url: 'https://x-staging.vercel.app', kind: 'staging', max_profile: 'smoke', authorised_by: null } };
    const attempt = await runPerformance({ ...common(), target: 'vercel', targets: refusing, outDir }).catch((error: unknown) => error);
    expect(attempt).toBeInstanceOf(GuardRefusal);
    expect(existsSync(outDir)).toBe(false);
  });
});

describe.skipIf(!hasK6)('k6 chain', () => {
  test('a healthy smoke run is green, with a valid record, JUnit and HTML report', async () => {
    const outDir = join(scratch, 'green');
    const result = await runPerformance({ ...common(), outDir });
    expect(result.breaks).toBe(false);
    expect(result.exitCode).toBe(0);
    expect(validateRunRecord(JSON.parse(readFileSync(result.files.json, 'utf8')))).toEqual([]);
    expect(readFileSync(result.files.junit, 'utf8')).toContain('<testsuite name="performance"');
    expect(result.files.report).not.toBeNull();
    expect(result.record.engine).toBe('k6');
  }, 60_000);

  test('an iteration that throws is red even though k6 exits 0 on it', async () => {
    const result = await runPerformance({ ...common(), outDir: join(scratch, 'throws'), scenarioPath: join(PERFORMANCE_ROOT, 'selftest', 'throws.perf.ts') });
    expect(result.breaks).toBe(true);
    expect(result.record.cases.find(c => c.id === 'PERF-MANDATORY-iteration_errors')?.outcome).toBe('violation');
    expect(readFileSync(result.files.junit, 'utf8')).toContain('<failure');
  }, 60_000);

  test('a crossed objective is a violation that names the objective', async () => {
    const objectives = loadObjectives(objectivesPath);
    objectives.objectives = [{ id: 'PERF-IMPOSSIBLE', metric: 'http_req_duration', threshold: 'p(95)<0.0001', source: 'selftest' }];
    const result = await runPerformance({ ...common(), outDir: join(scratch, 'crossed'), objectives });
    expect(result.exitCode).toBe(99);
    expect(result.record.cases.find(c => c.id === 'PERF-IMPOSSIBLE')?.outcome).toBe('violation');
  }, 60_000);

  test('a script that cannot load is a tool-error, not a violation', async () => {
    const broken = join(scratch, 'broken.perf.ts');
    await Bun.write(broken, 'export default function () { this is not valid }');
    const result = await runPerformance({ ...common(), outDir: join(scratch, 'broken'), scenarioPath: broken });
    expect(result.record.cases[0]).toMatchObject({ outcome: 'tool-error' });
    expect(result.breaks).toBe(true);
  }, 60_000);
});
