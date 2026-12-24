/** The HTTP engine against a server that is broken on purpose and one that is not. */
import type { TargetsFile } from '../core/guard.ts';
import type { FixtureServer } from './fixtures.ts';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { validateRunRecord } from '../../_contract/index.ts';
import { atcsOf } from '../core/atc.ts';
import { GuardRefusal } from '../core/guard.ts';
import { checkAnonymousAccess, cookieFindings, corsFindings, headerFindings } from '../core/http-checks.ts';
import { HttpProbe } from '../core/http-probe.ts';
import { CHECKS } from '../core/manifest.ts';
import { loadComponents, runHttp } from '../core/run.ts';
import { cleanServer, testPolicy, vulnerableServer } from './fixtures.ts';

let bad: FixtureServer;
let good: FixtureServer;
let targets: TargetsFile;
let scratch: string;

beforeAll(() => {
  bad = vulnerableServer();
  good = cleanServer();
  scratch = mkdtempSync(join(tmpdir(), 'kata-security-selftest-'));
  const local = { kind: 'local' as const, authorized: true, allow_active: true, public_paths: ['/'] };
  targets = {
    bad: { ...local, base_url: `http://127.0.0.1:${bad.port}`, protected_paths: ['/api/admin', '/api/half-open', '/api/any-token'] },
    good: { ...local, base_url: `http://127.0.0.1:${good.port}`, protected_paths: ['/api/admin'] },
    undeclared: { ...local, base_url: `http://127.0.0.1:${good.port}` },
    typo: { ...local, base_url: `http://127.0.0.1:${good.port}`, protected_paths: ['/not-a-route'] },
    down: { ...local, base_url: 'http://127.0.0.1:1' },
    remote: { base_url: 'https://staging.example.com', kind: 'staging', authorized: false },
  };
});

afterAll(() => {
  void bad.stop(true);
  void good.stop(true);
  rmSync(scratch, { recursive: true, force: true });
});

const run = async (target: string, extra: Partial<Parameters<typeof runHttp>[0]> = {}) =>
  runHttp({ target, targets, policy: testPolicy(), strict: true, outDir: join(scratch, `${target}-${Math.random()}`), ...extra });

describe('vulnerable server', () => {
  test('every planted flaw is found and the run is red', async () => {
    const result = await run('bad');
    const rules = new Set(result.findings.map(f => f.ruleId));
    for (const rule of ['missing-csp', 'missing-nosniff', 'missing-frame-protection', 'version-disclosure', 'cors-reflects-origin-with-credentials', 'anonymous-access', 'invalid-token-accepted', 'cookie-no-httponly', 'cookie-no-samesite', 'stack-trace-leak', 'sql-error-leak', 'trace-enabled', 'method-bypass']) {
      expect(rules).toContain(rule);
    }
    expect(result.breaks).toBe(true);
    expect(result.record.cases).toHaveLength(6);
    expect(result.record.cases.every(c => c.outcome === 'violation')).toBe(true);
    expect(result.record.cases[0].triage).toEqual({ state: 'alert' });
  });

  test('the files are valid C0 and SARIF, and hold no cookie value or response body', async () => {
    const { files } = await run('bad');
    expect(validateRunRecord(JSON.parse(readFileSync(files.json, 'utf8')))).toEqual([]);
    expect(JSON.parse(readFileSync(files.sarif, 'utf8')).version).toBe('2.1.0');
    expect(readFileSync(files.junit, 'utf8')).toContain('<testsuite name="security" tests="6" failures="6"');
    for (const file of [files.json, files.junit, files.sarif]) {
      const text = readFileSync(file, 'utf8');
      expect(text).not.toContain('fixture-cookie-value');
      expect(text).not.toContain('/srv/app');
    }
  });

  test('an active run adds the write check and finds the open write', async () => {
    const result = await run('bad', { active: true });
    expect(result.record.profile).toBe('active');
    expect(result.findings.some(f => f.ruleId === 'anonymous-write' && f.method === 'DELETE')).toBe(true);
  });
});

describe('clean server', () => {
  test('is green, says which active check it skipped and claims no more', async () => {
    const result = await run('good');
    expect(result.findings).toEqual([]);
    expect(result.breaks).toBe(false);
    expect(result.record.coverage).toEqual({ evaluated: 6, total: 7, sampled: false });
    expect(result.record.limitations?.join(' ')).toContain('PROJ-407');
  });

  test('stays green under active checks', async () => {
    expect((await run('good', { active: true })).breaks).toBe(false);
  });
});

describe('what cannot be judged is never green', () => {
  test('no declared protected route, or one that does not exist, is incomplete', async () => {
    for (const target of ['undeclared', 'typo']) {
      const result = await run(target);
      expect(result.record.cases.find(c => c.id === 'PROJ-403')).toMatchObject({ outcome: 'incomplete', reason: 'missing-data' });
      expect(result.breaks).toBe(true);
    }
  });

  test('a server that is down is a tool error on every case', async () => {
    const result = await run('down');
    expect(new Set(result.record.cases.filter(c => c.id !== 'PROJ-403').map(c => `${c.outcome}/${c.reason}`))).toEqual(new Set(['tool-error/connection']));
    expect(result.breaks).toBe(true);
  });

  test('a server that never answers is a timeout', async () => {
    const silent = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async () => new Promise<Response>(() => {}) });
    try {
      const attempt = await new HttpProbe({ baseUrl: `http://127.0.0.1:${silent.port}`, timeoutMs: 100 }).send('GET', '/').catch((error: unknown) => error);
      expect(attempt).toMatchObject({ reason: 'timeout' });
    }
    finally { void silent.stop(true); }
  });
});

describe('safety', () => {
  test('a refused run sends nothing and writes nothing', async () => {
    const outDir = join(scratch, 'refused');
    expect(await run('remote', { outDir }).catch((error: unknown) => error)).toBeInstanceOf(GuardRefusal);
    expect(await run('unlisted', { outDir }).catch((error: unknown) => error)).toBeInstanceOf(GuardRefusal);
    expect(existsSync(outDir)).toBe(false);
  });

  test('a passive run sends only read methods', async () => {
    const seen = new Set<string>();
    const spy = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (request) => { seen.add(request.method); return new Response('no', { status: 401 }); } });
    try { await run('spy', { targets: { spy: { ...targets.good, base_url: `http://127.0.0.1:${spy.port}` } } }); }
    finally { void spy.stop(true); }
    expect([...seen].sort()).toEqual(['GET', 'HEAD', 'TRACE']);
  });

  test('the probe refuses a write, a foreign host and a redirect', async () => {
    const probe = new HttpProbe({ baseUrl: targets.good.base_url });
    expect(await probe.send('DELETE', '/').catch((e: unknown) => String(e))).toContain('active check');
    for (const path of ['//evil.example/', 'https://evil.example/', '/\\evil.example']) { expect(() => probe.urlFor(path)).toThrow('not a path'); }
    let hits = 0;
    const other = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => { hits += 1; return new Response('x'); } });
    const redirect = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.redirect(`http://127.0.0.1:${other.port}/`) });
    try { expect((await new HttpProbe({ baseUrl: `http://127.0.0.1:${redirect.port}` }).send('GET', '/')).status).toBe(302); }
    finally { void other.stop(true); void redirect.stop(true); }
    expect(hits).toBe(0);
  });
});

describe('single rules', () => {
  const response = (headers: Record<string, string>, setCookie: string[] = []) => ({ method: 'GET' as const, url: 'https://app.test/', status: 200, headers, setCookie, body: '' });

  test('HSTS and Secure matter only over HTTPS', () => {
    expect(headerFindings(response({}), true).map(f => f.ruleId)).toContain('missing-hsts');
    expect(headerFindings(response({}), false).map(f => f.ruleId)).not.toContain('missing-hsts');
    expect(cookieFindings(response({}, ['a=1; HttpOnly; SameSite=Lax']), true).map(f => f.ruleId)).toEqual(['cookie-no-secure']);
    expect(cookieFindings(response({}, ['a=1; HttpOnly; SameSite=Lax']), false)).toEqual([]);
  });

  test('a CSRF cookie may be readable; a session cookie weighs more than another one', () => {
    expect(cookieFindings(response({}, ['csrf_token=1; Secure; SameSite=Lax']), true)).toEqual([]);
    expect(cookieFindings(response({}, ['sid=1; Secure; SameSite=Lax']), true)[0].severity).toBe('medium');
    expect(cookieFindings(response({}, ['theme=1; Secure; SameSite=Lax']), true)[0].severity).toBe('low');
  });

  test('a CORS allowlist passes and a wildcard is only a low finding', () => {
    expect(corsFindings(response({ 'access-control-allow-origin': 'https://app.test' }), 'https://evil.test')).toEqual([]);
    expect(corsFindings(response({ 'access-control-allow-origin': '*' }), 'https://evil.test')[0].severity).toBe('low');
  });

  test('a redirect to the login page is a denial', async () => {
    const app = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(null, { status: 302, headers: { location: '/login' } }) });
    try { expect(await checkAnonymousAccess(new HttpProbe({ baseUrl: `http://127.0.0.1:${app.port}` }), ['/admin'])).toEqual({ findings: [], unjudged: [] }); }
    finally { void app.stop(true); }
  });
});

test('manifest.json lists exactly the ATCs of project/checks', async () => {
  const probe = new HttpProbe({ baseUrl: 'http://127.0.0.1:1' });
  const atcs = (await loadComponents()).flatMap(Component => atcsOf(new Component(probe, { publicPaths: [], protectedPaths: [] })));
  const key = (id: string, method: string, active: boolean) => `${id} ${method} ${active ? 'active' : 'passive'}`;
  expect(CHECKS.map(c => key(c.id, c.method, c.mode === 'active')).sort()).toEqual(atcs.map(a => key(a.id, a.name, a.active)).sort());
});
