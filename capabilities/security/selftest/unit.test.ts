import type { Finding, Severity } from '../core/finding.ts';
import type { Target } from '../core/guard.ts';
import type { AcceptedRisk } from '../core/policy.ts';
import type { ScanResult } from '../core/runners.ts';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import { TOOLS } from '../../../scripts/capability-tools.ts';
import { main, parseFlags, selectEngines } from '../core/cli.ts';
import { ready, runDoctor } from '../core/doctor.ts';
import { cleanUrl, makeFinding, severityFromScore } from '../core/finding.ts';
import { evaluateGuard, isLoopbackHost, isThirdPartyHost, loadTargets, validateTargets } from '../core/guard.ts';
import { engineEntry, ENGINES } from '../core/manifest.ts';
import { judge, loadPolicy, staleRisks, validatePolicy } from '../core/policy.ts';
import { holdsSecret, redactText } from '../core/redact.ts';
import { atcCase, buildRecord, scanCases, writeSecurityArtifacts } from '../core/results.ts';
import { runCode } from '../core/run.ts';
import { activeTemplates, parseGitleaks, parseNuclei, parseOsv, parseSemgrep, parseZap, PROJECT_ROOT, scan } from '../core/runners.ts';
import { buildSarif } from '../core/sarif.ts';
import { fakeToken, testPolicy } from './fixtures.ts';

const TODAY = '2026-12-24';
const scratch = mkdtempSync(join(tmpdir(), 'kata-security-unit-'));
afterAll(() => { rmSync(scratch, { recursive: true, force: true }); });

const staging: Target = { base_url: 'https://staging.shop.test', kind: 'staging', authorized: true, authorized_by: 'A Person', authorized_on: '2026-12-01' };
const reasons = (target: Partial<Target>, active = false) => evaluateGuard({ targets: { t: { ...staging, ...target } }, target: 't', active }).reasons.join('\n');

describe('guard', () => {
  test('an unlisted target is refused, also when its name exists on Object', () => {
    for (const name of ['nope', 'constructor', 'https://staging.shop.test']) { expect(evaluateGuard({ targets: { t: staging }, target: name }).allowed).toBe(false); }
  });

  test('a remote host needs the flag, a name and a date', () => {
    expect(reasons({})).toBe('');
    for (const gap of [{ authorized: false }, { authorized_by: null }, { authorized_by: ' ' }, { authorized_on: null }, { authorized_on: '2026-02-31' }]) {
      expect(reasons(gap)).toContain('a person must set authorized: true');
    }
  });

  test('a third party is refused even when authorized; a project on a platform is not one', () => {
    for (const host of ['github.com', 'api.github.com', 'GITHUB.com.', 'vercel.app']) { expect(reasons({ base_url: `https://${host}` })).toContain('third party'); }
    expect(isThirdPartyHost('my-shop.vercel.app')).toBe(false);
    expect(isThirdPartyHost('notgithub.com')).toBe(false);
  });

  test('look-alike hosts are not loopback', () => {
    for (const host of ['localhost', 'app.localhost', '127.0.0.1', '[::1]']) { expect(isLoopbackHost(host)).toBe(true); }
    for (const host of ['localhost.evil.test', '127.0.0.1.evil.test', '0.0.0.0', '10.0.0.1']) { expect(isLoopbackHost(host)).toBe(false); }
    expect(reasons({ kind: 'local' })).toContain('cannot be "local"');
  });

  test('production needs its own flag and is never attacked', () => {
    expect(reasons({ kind: 'production' })).toContain('allow_production');
    expect(reasons({ kind: 'production', allow_production: true })).toBe('');
    expect(reasons({ kind: 'production', allow_production: true, allow_active: true }, true)).toContain('never run against production');
  });

  test('active needs the target to allow it', () => {
    expect(reasons({}, true)).toContain('allow_active');
    expect(reasons({ allow_active: true }, true)).toBe('');
  });

  test('a malformed entry is refused: string flags, credentials, paths that leave the host', () => {
    const errors = (extra: object) => validateTargets({ t: { ...staging, ...extra } }).join('\n');
    expect(errors({ authorized: 'false' })).toContain('authorized');
    expect(errors({ allow_active: 'no' })).toContain('allow_active');
    expect(errors({ base_url: 'https://user:pw@staging.shop.test' })).toContain('no credentials');
    expect(errors({ protected_paths: ['//evil.test'] })).toContain('protected_paths');
    expect(errors({ url: 'x' })).toContain('unknown key');
  });

  test('the shipped targets load, and only the local one is allowed', () => {
    const targets = loadTargets(join(PROJECT_ROOT, 'targets.yaml'));
    expect(evaluateGuard({ targets, target: 'local' }).allowed).toBe(true);
    expect(evaluateGuard({ targets, target: 'local', active: true }).allowed).toBe(false);
    expect(evaluateGuard({ targets, target: 'staging' }).allowed).toBe(false);
  });
});

function sample(severity: Severity, extra: Partial<Finding> = {}): Finding {
  return makeFinding({ engine: 'semgrep', ruleId: 'no-eval', severity, title: 'Code runs', file: 'src/a.ts', line: 1, ...extra });
}
const risk: AcceptedRisk = { rule: 'semgrep/no-eval', reason: 'legacy', ticket: 'TK-1', accepted: 1, agreed_by: 'A Person', agreed_on: '2026-12-01', expires: '2027-01-31' };

describe('policy', () => {
  test('the threshold decides, per engine', () => {
    expect(judge([sample('medium')], testPolicy(), TODAY)).toMatchObject({ outcome: 'passed', message: expect.stringContaining('1 below') });
    expect(judge([sample('high')], testPolicy(), TODAY).outcome).toBe('violation');
    expect(judge([sample('medium')], testPolicy({ fail_on: { default: 'high', semgrep: 'low' } }), TODAY).outcome).toBe('violation');
    expect([0, 3.9, 4, 7, 9].map(severityFromScore)).toEqual(['info', 'low', 'medium', 'high', 'critical']);
  });

  test('an accepted risk is known; growth, expiry or another path is a violation', () => {
    const policy = testPolicy({ accepted_risks: [risk] });
    expect(judge([sample('high')], policy, TODAY)).toMatchObject({ outcome: 'known', known: { ticket: 'TK-1', accepted: 1, expires: '2027-01-31' } });
    expect(judge([sample('high'), sample('high', { line: 2 })], policy, TODAY).message).toContain('grew from 1 to 2');
    expect(judge([sample('high')], policy, '2027-01-31').outcome).toBe('known');
    expect(judge([sample('high')], policy, '2027-02-01').message).toContain('expired');
    expect(judge([sample('high')], testPolicy({ accepted_risks: [{ ...risk, path: 'src/b.ts' }] }), TODAY).outcome).toBe('violation');
  });

  test('an acceptance that matches nothing is stale, only for engines that ran', () => {
    const policy = testPolicy({ accepted_risks: [risk] });
    expect(staleRisks([], policy, ['semgrep'])).toHaveLength(1);
    expect(staleRisks([], policy, ['gitleaks'])).toEqual([]);
    expect(staleRisks([sample('low')], policy, ['semgrep'])).toEqual([]);
  });

  test('the shipped policy is valid; an entry without a person or beyond 90 days is not', () => {
    expect(loadPolicy(join(PROJECT_ROOT, 'policy.yaml')).accepted_risks).toEqual([]);
    const errors = (extra: object) => validatePolicy(testPolicy({ accepted_risks: [{ ...risk, ...extra }] })).join('\n');
    expect(errors({})).toBe('');
    expect(errors({ agreed_by: '' })).toContain('agreed_by');
    expect(errors({ expires: '2027-06-01' })).toContain('90 days');
    expect(errors({ expires: 'someday' })).toContain('dates');
    expect(errors({ rule: 'no-eval' })).toContain('rule');
    expect(errors({ accepted: 0 })).toContain('accepted');
  });
});

describe('redaction', () => {
  test('credential shapes are removed and ordinary text is not', () => {
    const token = fakeToken();
    const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0In0', 'c2lnbmF0dXJl'].join('.');
    for (const [text, value] of [[`found ${token} here`, token], [`Bearer ${jwt}`, jwt], ['postgres://admin:hunter22@db/app', 'hunter22'], ['password = "hunter22"', 'hunter22'], [`AKIA${'A1B2C3D4E5F6G7H8'}`, 'A1B2C3D4']]) {
      expect(redactText(text)).not.toContain(value);
      expect(redactText(redactText(text))).toBe(redactText(text));
    }
    expect(holdsSecret(`{"x":"${token}"}`)).toBe(true);
    expect(redactText('A session cookie has no usable SameSite')).toBe('A session cookie has no usable SameSite');
  });

  test('a finding keeps the place and drops the query; the fingerprint ignores the title', () => {
    expect(cleanUrl('https://u:p@app.test/a?token=abc#x')).toBe('https://app.test/a');
    expect(sample('high').fingerprint).toBe(sample('high', { title: 'other' }).fingerprint);
    expect(sample('high').fingerprint).not.toBe(sample('high', { line: 9 }).fingerprint);
  });
});

describe('report parsers', () => {
  test('semgrep: neither the snippet nor the interpolated message is read', () => {
    const text = JSON.stringify({ runs: [{
      tool: { driver: { rules: [{ id: 'rules.no-eval', fullDescription: { text: 'Code is executed' }, defaultConfiguration: { level: 'error' } }] } },
      results: [{ ruleId: 'rules.no-eval', message: { text: 'eval runs "hunter22"' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'src/a.ts' }, region: { startLine: 3, snippet: { text: 'eval("hunter22")' } } } }] }],
    }] });
    const { findings } = parseSemgrep(text, '/repo');
    expect(findings[0]).toMatchObject({ ruleId: 'no-eval', severity: 'high', file: 'src/a.ts', line: 3, title: 'Code is executed' });
    expect(JSON.stringify(findings)).not.toContain('hunter22');
    expect(parseSemgrep(JSON.stringify({ runs: [{ results: [], invocations: [{ executionSuccessful: false }] }] }), '/repo').status).toBe('error');
  });

  test('gitleaks: only the rule and the place survive, even without its own redaction', () => {
    const secret = fakeToken();
    const { findings } = parseGitleaks(JSON.stringify([{ RuleID: 'github-pat', Description: 'A token', File: 'src/b.ts', StartLine: 1, Secret: secret, Match: secret, Email: 'dev@shop.test' }]), '/repo');
    expect(findings[0]).toMatchObject({ ruleId: 'github-pat', severity: 'critical', file: 'src/b.ts', line: 1 });
    expect(JSON.stringify(findings)).not.toContain(secret);
    expect(JSON.stringify(findings)).not.toContain('dev@shop.test');
  });

  test('osv: the CVSS score sets the severity, malware is critical, a missing score is said', () => {
    const group = (id: string, score: string) => ({ ids: [id], aliases: ['CVE-2021-23337'], max_severity: score });
    const report = parseOsv(JSON.stringify({ results: [{ source: { path: '/repo/bun.lock' }, packages: [{ package: { name: 'lodash', version: '4.17.15' }, groups: [group('GHSA-a', '7.2'), group('MAL-1', ''), group('GHSA-b', '')] }] }] }), '/repo');
    expect(report.findings.map(f => f.severity)).toEqual(['high', 'critical', 'medium']);
    expect(report.findings[0]).toMatchObject({ file: 'bun.lock', title: 'lodash 4.17.15 has a known vulnerability (CVE-2021-23337)' });
    expect(report.limitations).toHaveLength(1);
  });

  test('zap: risk codes map, false positives are skipped, the container host is translated', () => {
    const alert = { pluginid: '10038', name: 'CSP not set', riskcode: '2', confidence: '3', cweid: '693', instances: [{ uri: 'http://host.docker.internal:3000/?q=1', method: 'GET' }] };
    const { findings } = parseZap(JSON.stringify({ site: [{ alerts: [alert, { ...alert, confidence: '0' }] }] }), 'http://localhost:3000');
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ ruleId: 'zap-10038', severity: 'medium', url: 'http://localhost:3000/', tags: ['CWE-693'] });
  });

  test('nuclei: extracted values and the curl command are dropped', () => {
    const { findings } = parseNuclei(`${JSON.stringify({ 'template-id': 'exposed-env-file', 'info': { name: 'Env', severity: 'critical' }, 'matched-at': 'http://localhost/.env', 'curl-command': 'curl hunter22', 'extracted-results': ['hunter22'] })}\n`);
    expect(findings[0]).toMatchObject({ ruleId: 'exposed-env-file', severity: 'critical', url: 'http://localhost/.env' });
    expect(JSON.stringify(findings)).not.toContain('hunter22');
  });
});

describe('runners', () => {
  const context = { policy: testPolicy(), root: scratch, env: {}, which: (b: string) => `/bin/${b}` };
  const answer = (code: number, timedOut = false) => async (command: string[]) => ({ code: command.some(a => /version/.test(a)) ? 0 : code, stdout: '1.2.3', stderr: '', timedOut });

  test('a missing tool, a crash, a timeout and an unread report are four different answers', async () => {
    expect((await scan('gitleaks', { ...context, which: () => null })).status).toBe('missing');
    expect((await scan('semgrep', { ...context, exec: answer(2) })).status).toBe('error');
    expect((await scan('semgrep', { ...context, exec: answer(0, true) })).status).toBe('timeout');
    expect((await scan('semgrep', { ...context, exec: answer(0) })).note).toContain('could not be read');
    expect((await scan('osv-scanner', { ...context, exec: answer(128) })).status).toBe('not-applicable');
  });

  test('a DAST scan of a server that is down never reaches the scanner', async () => {
    const commands: string[][] = [];
    const exec = async (command: string[]) => { commands.push(command); return { code: 0, stdout: '3.11.1', stderr: '', timedOut: false }; };
    const result = await scan('nuclei', { ...context, exec, target: { base_url: 'http://127.0.0.1:1', kind: 'local', authorized: true } });
    expect(result.status).toBe('connection');
    expect(commands).toHaveLength(1);
  });

  test('zap: passive uses the baseline without forms, active uses the API scan', async () => {
    const app = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
    const target: Target = { base_url: `http://127.0.0.1:${app.port}`, kind: 'local', authorized: true, openapi_path: '/openapi.json' };
    const seen: string[] = [];
    const exec = async (command: string[]) => { seen.push(command.join(' ')); return { code: 0, stdout: '', stderr: '', timedOut: false }; };
    try {
      await scan('zap', { ...context, exec, target, platform: 'linux' });
      await scan('zap', { ...context, exec, target, platform: 'darwin', active: true });
    }
    finally { void app.stop(true); }
    expect(seen[0]).toContain('zap-baseline.py');
    expect(seen[0]).toContain('--network host');
    expect(seen[0]).toContain('spider.processform=false');
    expect(seen[1]).toContain('zap-api-scan.py');
    expect(seen[1]).toContain('host.docker.internal');
  });

  test('findings in excluded paths are dropped and counted', async () => {
    const exec = async (command: string[]) => {
      const out = command[command.indexOf('--report-path') + 1];
      if (command.includes('--report-path')) { writeFileSync(out, JSON.stringify([{ RuleID: 'r', File: 'dist/a.js' }, { RuleID: 'r', File: 'distant/a.js' }])); }
      return { code: 10, stdout: '8.30.1', stderr: '', timedOut: false };
    };
    const result = await scan('gitleaks', { ...context, exec, policy: testPolicy({ exclude: ['dist'] }) });
    expect(result.findings.map(f => f.file)).toEqual(['distant/a.js']);
    expect(result.limitations.join()).toContain('1 finding(s) in excluded paths');
  });

  test('a passive run accepts the shipped templates and refuses one that writes', () => {
    const shipped = ['exposed-env-file.yaml', 'exposed-git-config.yaml'].map(f => join(PROJECT_ROOT, 'nuclei', f));
    expect(activeTemplates(shipped)).toEqual([]);
    for (const [name, body] of [['post', 'http:\n  - method: POST\n    path: ["{{BaseURL}}/"]'], ['raw', 'http:\n  - raw: ["DELETE / HTTP/1.1"]'], ['code', 'code:\n  - engine: [sh]']]) {
      const file = join(scratch, `${name}.yaml`);
      writeFileSync(file, `id: ${name}\n${body}\n`);
      expect(activeTemplates([file])).toEqual([file]);
    }
  });
});

const okScan = (findings: Finding[]): ScanResult => ({ engine: 'semgrep', tool: 'opengrep', version: '2.2.0', status: 'ok', findings, limitations: [], durationMs: 5 });

describe('results', () => {
  const record = (cases: Parameters<typeof buildRecord>[0]['cases']) => buildRecord({ engine: 'opengrep', engineVersion: '2.2.0', commit: 'abc', environment: 'repository', profile: 'code', scope: 'code', startedAt: new Date(), cases, limitations: [] });

  test('one case per gating rule plus the scan itself', () => {
    const { cases } = scanCases(okScan([sample('high'), sample('low', { ruleId: 'minor' })]), testPolicy(), TODAY);
    expect(cases.map(c => [c.id, c.outcome])).toEqual([['SEC-semgrep-scan', 'passed'], ['SEC-semgrep-no-eval', 'violation']]);
  });

  test('a run where no tool was installed is red, not skipped', () => {
    const { cases } = scanCases({ ...okScan([]), status: 'missing' }, testPolicy(), TODAY);
    expect(cases[0].outcome).toBe('unsupported');
    expect(record(cases).cases.at(-1)).toMatchObject({ id: 'SEC-RUN', outcome: 'incomplete' });
  });

  test('strict turns a tool that did not run into a red run', () => {
    const cases = [...scanCases(okScan([]), testPolicy(), TODAY).cases, ...scanCases({ ...okScan([]), engine: 'gitleaks', status: 'missing' }, testPolicy(), TODAY).cases];
    expect(writeSecurityArtifacts(join(scratch, 'loose'), record(cases), [], false).breaks).toBe(false);
    expect(writeSecurityArtifacts(join(scratch, 'strict'), record(cases), [], true).breaks).toBe(true);
  });

  test('a finding outranks a part that could not be judged', () => {
    const run = { id: 'PROJ-1', findings: [sample('high')], unjudged: ['x'], durationMs: 1 };
    expect(atcCase(run, testPolicy(), TODAY).entry.outcome).toBe('violation');
    expect(atcCase({ ...run, findings: [] }, testPolicy(), TODAY).entry.outcome).toBe('incomplete');
  });

  test('a credential shape in any file stops the write', () => {
    const outDir = join(scratch, 'leak');
    const leaky = { ...sample('high'), title: fakeToken() };
    expect(() => writeSecurityArtifacts(outDir, record([{ id: 'A', outcome: 'passed' }]), [{ tool: 't', version: '1', findings: [leaky], accepted: new Set(), successful: true }], false)).toThrow('nothing was written');
    expect(existsSync(outDir)).toBe(false);
  });

  test('SARIF: every result has a file, a rule and a fingerprint; an accepted one is suppressed', () => {
    const web = makeFinding({ engine: 'http', ruleId: 'missing-csp', severity: 'medium', title: 'No CSP', url: 'http://localhost/', method: 'GET' });
    const log = buildSarif([{ tool: 'x', version: '1', findings: [sample('high'), web], accepted: new Set([web.fingerprint]), successful: true }], 'targets.yaml');
    const [run] = log.runs as Array<{ tool: { driver: { rules: Array<{ id: string }> } }, results: Array<{ ruleIndex: number, level: string, suppressions?: unknown[], locations: Array<{ physicalLocation: { artifactLocation: { uri: string } } }> }> }>;
    expect(log.version).toBe('2.1.0');
    expect(run.results.map(r => run.tool.driver.rules[r.ruleIndex].id)).toEqual(['no-eval', 'missing-csp']);
    expect(run.results.map(r => r.locations[0].physicalLocation.artifactLocation.uri)).toEqual(['src/a.ts', 'targets.yaml']);
    expect(run.results[0].level).toBe('error');
    expect(run.results[0].suppressions).toBeUndefined();
    expect(run.results[1].suppressions).toHaveLength(1);
  });
});

describe('cli and doctor', () => {
  test('tools are chosen from the policy, by name or all, within the command\'s kind', () => {
    expect(selectEngines(undefined, ['http', 'gitleaks', 'zap'], ['code'])).toEqual(['gitleaks']);
    expect(selectEngines('all', [], ['dast'])).toEqual(['zap', 'nuclei']);
    expect(() => selectEngines('zap', [], ['code'])).toThrow('zap not one of');
    expect(() => parseFlags(['--url', 'https://x.test'])).toThrow('unknown argument');
    expect(parseFlags(['--active', '--target', 'local'])).toEqual({ flags: new Map([['target', 'local']]), bools: new Set(['active']) });
  });

  test('exit codes: 0 allowed, 2 refused, 64 usage', async () => {
    expect(await main(['check', '--target', 'local'])).toBe(0);
    expect(await main(['check', '--target', 'staging'])).toBe(2);
    expect(await main(['http', '--target', 'https://github.com'])).toBe(2);
    expect(await main(['http'])).toBe(64);
    expect(await main(['scan'])).toBe(64);
  });

  test('doctor separates missing from another version, and the HTTP engine is always ready', async () => {
    const exec = async () => ({ code: 0, stdout: 'v8.0.0', stderr: '', timedOut: false });
    const checks = await runDoctor(['http', 'gitleaks', 'nuclei'], { env: {}, exec, which: b => b === 'gitleaks' ? '/bin/gitleaks' : null });
    expect(checks.map(c => c.status)).toEqual(['ok', 'other-version', 'missing']);
    expect(ready(checks)).toBe(false);
    expect(ready(checks.slice(0, 2))).toBe(true);
  });

  test('the manifest and the CI pins name the same versions', () => {
    for (const [engine, tool] of [['semgrep', 'opengrep'], ['gitleaks', 'gitleaks'], ['osv-scanner', 'osv-scanner'], ['nuclei', 'nuclei']] as const) {
      expect(engineEntry(engine).testedVersion).toBe(TOOLS[tool].version);
    }
    expect(engineEntry('zap').image).toMatch(/:2\.17\.1@sha256:[0-9a-f]{64}$/);
    expect(ENGINES).toHaveLength(6);
  });

  test('a code run with no tool installed writes a red record', async () => {
    const result = await runCode({ engines: ['gitleaks'], policy: testPolicy(), root: scratch, which: () => null, outDir: join(scratch, 'none'), strict: false });
    expect(result.breaks).toBe(true);
    expect(readFileSync(result.files.junit, 'utf8')).toContain('type="incomplete"');
  });
});
