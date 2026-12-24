/**
 * The real scanners against a project and a server built for the test. Each block
 * skips without its tool; the `capability-security` workflow sets
 * SECURITY_REQUIRE_SCANNERS so a missing tool there is a failure and not a skip.
 */
import type { EngineId } from '../core/finding.ts';
import type { FixtureServer } from './fixtures.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { runCode, runDast } from '../core/run.ts';
import { findBinary } from '../core/runners.ts';
import { cleanServer, fakeToken, testPolicy, vulnerableServer, writeCleanProject, writeVulnerableProject } from './fixtures.ts';

const required = process.env.SECURITY_REQUIRE_SCANNERS === 'true';
const has = (engine: EngineId) => required || findBinary(engine, b => Bun.which(b), process.env) !== null;
const token = fakeToken();
const LIMIT = 300_000;

let scratch: string;
let bad: FixtureServer;
let good: FixtureServer;

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'kata-security-scan-'));
  writeVulnerableProject(join(scratch, 'bad'), token);
  writeCleanProject(join(scratch, 'good'));
  bad = vulnerableServer();
  good = cleanServer();
});

afterAll(() => {
  void bad.stop(true);
  void good.stop(true);
  rmSync(scratch, { recursive: true, force: true });
});

const code = async (engine: EngineId, project: string) => runCode({ engines: [engine], policy: testPolicy(), root: join(scratch, project), outDir: join(scratch, `${engine}-${project}`), strict: true });
const dast = async (engine: EngineId, server: FixtureServer) => runDast({
  engines: [engine],
  policy: testPolicy({ fail_on: { default: 'medium' } }),
  target: 't',
  targets: { t: { base_url: `http://127.0.0.1:${server.port}`, kind: 'local', authorized: true } },
  outDir: join(scratch, `${engine}-${server.port}`),
  strict: true,
});

describe.each([
  ['semgrep', 'no-dynamic-eval', 'src/calc.ts'],
  ['gitleaks', 'github-pat', 'src/client.ts'],
  ['osv-scanner', 'GHSA-35jh-r3h4-6jhm', 'package-lock.json'],
] as const)('%s', (engine, rule, file) => {
  test.skipIf(!has(engine))('finds the planted flaw, names its place and leaks nothing', async () => {
    const result = await code(engine, 'bad');
    expect(result.findings).toContainEqual(expect.objectContaining({ ruleId: rule, file }));
    expect(result.breaks).toBe(true);
    for (const path of [result.files.json, result.files.junit, result.files.sarif]) {
      const text = readFileSync(path, 'utf8');
      expect(text).not.toContain(token);
      expect(text).not.toContain('kata-code-marker');
    }
  }, LIMIT);

  test.skipIf(!has(engine))('passes on the clean project', async () => {
    const result = await code(engine, 'good');
    expect(result.findings).toEqual([]);
    expect(result.breaks).toBe(false);
  }, LIMIT);
});

describe.each([['nuclei', 'exposed-env-file'], ['zap', 'zap-10038']] as const)('%s', (engine, rule) => {
  test.skipIf(!has(engine))('finds the planted flaw on the vulnerable server', async () => {
    const result = await dast(engine, bad);
    expect(result.findings.map(f => f.ruleId)).toContain(rule);
    expect(result.breaks).toBe(true);
    expect(readFileSync(result.files.sarif, 'utf8')).not.toContain('not-a-real-value');
  }, LIMIT);

  test.skipIf(!has(engine))('passes on the clean server', async () => {
    const result = await dast(engine, good);
    expect(result.record.cases.filter(c => c.outcome !== 'passed')).toEqual([]);
  }, LIMIT);
});
