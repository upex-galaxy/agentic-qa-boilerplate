import type { Policy } from '../core/policy.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type FixtureServer = ReturnType<typeof Bun.serve>;

const HTML = '<!doctype html><title>fixture</title><h1>Fixture</h1>';

/** Broken on purpose: loopback only, and it holds nothing real. */
export function vulnerableServer(port = 0): FixtureServer {
  return Bun.serve({
    port,
    hostname: '127.0.0.1',
    fetch(request) {
      const { pathname } = new URL(request.url);
      const headers = new Headers({ 'content-type': 'text/html', 'x-powered-by': 'Fixture/1.0' });
      const origin = request.headers.get('origin');
      if (origin !== null) {
        headers.set('access-control-allow-origin', origin);
        headers.set('access-control-allow-credentials', 'true');
      }
      if (request.method === 'TRACE') { return new Response(JSON.stringify(request.headers.toJSON()), { headers }); }
      if (pathname === '/') {
        headers.append('set-cookie', 'session_id=fixture-cookie-value; Path=/');
        return new Response(HTML, { headers });
      }
      if (pathname === '/api/admin') { return Response.json({ users: ['fixture'] }, { headers }); }
      if (pathname === '/api/half-open') { return new Response(null, { status: request.method === 'HEAD' ? 200 : 401, headers }); }
      if (pathname === '/api/any-token') { return new Response(null, { status: request.headers.has('authorization') ? 200 : 401, headers }); }
      if (pathname === '/.env') { return new Response('FIXTURE_SETTING=not-a-real-value\n', { headers }); }
      return new Response('Error: lookup failed\n    at handler (/srv/app/routes/item.ts:42:7)\nSQLSTATE[42601]', { status: 500, headers });
    },
  });
}

export function cleanServer(port = 0): FixtureServer {
  return Bun.serve({
    port,
    hostname: '127.0.0.1',
    fetch(request) {
      const { pathname } = new URL(request.url);
      const headers = new Headers({
        'content-type': 'text/html',
        'content-security-policy': 'default-src \'self\'; frame-ancestors \'none\'; form-action \'self\'; base-uri \'self\'',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        'permissions-policy': 'camera=(), microphone=(), geolocation=()',
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
        'cross-origin-resource-policy': 'same-origin',
        'cache-control': 'no-store',
      });
      if (pathname.startsWith('/api/')) { return new Response('Unauthorized', { status: 401, headers }); }
      if (!['GET', 'HEAD'].includes(request.method)) { return new Response('Method not allowed', { status: 405, headers }); }
      if (pathname === '/') {
        headers.append('set-cookie', 'session_id=fixture-cookie-value; Path=/; HttpOnly; Secure; SameSite=Lax');
        return new Response(HTML, { headers });
      }
      return new Response('Not found', { status: 404, headers });
    },
  });
}

export function testPolicy(overrides: Partial<Policy> = {}): Policy {
  return {
    engines: ['http'],
    fail_on: { default: 'high', http: 'medium' },
    exclude: [],
    semgrep: { configs: ['rules'] },
    nuclei: { templates: ['nuclei'], rate_limit: 10 },
    accepted_risks: [],
    ...overrides,
  };
}

/** Built at run time so no credential shape is ever committed. */
export function fakeToken(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789';
  return `ghp_${Array.from(crypto.getRandomValues(new Uint8Array(36)), byte => alphabet[byte % alphabet.length]).join('')}`;
}

function lockfile(dependencies: Record<string, string>): string {
  const packages = Object.fromEntries(Object.entries(dependencies).map(([name, version]) => [`node_modules/${name}`, { version }]));
  return JSON.stringify({ name: 'fixture', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'fixture', version: '1.0.0', dependencies }, ...packages } });
}

/** A project with one code flaw, one committed token and one dependency with known advisories. */
export function writeVulnerableProject(dir: string, token: string): void {
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'calc.ts'), 'export function calc(input: string): unknown {\n  return eval(input + "kata-code-marker");\n}\n');
  writeFileSync(join(dir, 'src', 'client.ts'), `export const token = '${token}';\n`);
  writeFileSync(join(dir, 'package-lock.json'), lockfile({ lodash: '4.17.15' }));
}

export function writeCleanProject(dir: string): void {
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'calc.ts'), 'export function calc(input: string): number {\n  return Number(input);\n}\n');
  writeFileSync(join(dir, 'package-lock.json'), lockfile({ picocolors: '1.1.1' }));
}
