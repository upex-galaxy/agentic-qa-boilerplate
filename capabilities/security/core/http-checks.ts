/**
 * @fileoverview The built-in HTTP and API checks. Each one sends its requests and
 * returns findings plus whatever it could not judge, so a wrong path or a 500 is
 * reported as incomplete coverage and never as a pass.
 */

import type { Finding, Severity } from './finding.ts';
import type { HttpMethod, HttpProbe, ProbeResponse } from './http-probe.ts';
import { makeFinding } from './finding.ts';
import { WRITE_METHODS } from './http-probe.ts';

export interface CheckResult {
  findings: Finding[]
  /** Why part of the check could not be judged; empty when all of it was. */
  unjudged: string[]
}

const PROBE_ORIGIN = 'https://security-probe.invalid';
const TRACE_MARKER = 'kata-trace-marker';
const MISSING_PATH = '/kata-security-probe-missing';

function found(response: Pick<ProbeResponse, 'method' | 'url'>, ruleId: string, severity: Severity, title: string, tags: string[]): Finding {
  return makeFinding({ engine: 'http', ruleId, severity, title, url: response.url, method: response.method, tags });
}

function header(response: ProbeResponse, name: string): string {
  const value = response.headers[name];
  return Array.isArray(value) ? value.join(', ') : value ?? '';
}

function serverError(response: ProbeResponse): string[] {
  return response.status >= 500 ? [`${response.method} ${new URL(response.url).pathname} answered ${response.status}`] : [];
}

function merge(results: CheckResult[]): CheckResult {
  return { findings: results.flatMap(r => r.findings), unjudged: results.flatMap(r => r.unjudged) };
}

async function each(paths: readonly string[], check: (path: string) => Promise<CheckResult>): Promise<CheckResult> {
  const results: CheckResult[] = [];
  for (const path of paths) { results.push(await check(path)); }
  return merge(results);
}

export function headerFindings(response: ProbeResponse, secure: boolean): Finding[] {
  const out: Finding[] = [];
  const tags = ['OWASP-A05:2021', 'CWE-693'];
  const csp = header(response, 'content-security-policy');
  const html = header(response, 'content-type').includes('text/html');
  if (secure && !/max-age=[1-9]/.test(header(response, 'strict-transport-security'))) {
    out.push(found(response, 'missing-hsts', 'medium', 'Strict-Transport-Security is missing or disabled', tags));
  }
  if (header(response, 'x-content-type-options').toLowerCase() !== 'nosniff') {
    out.push(found(response, 'missing-nosniff', 'medium', 'X-Content-Type-Options is not nosniff', tags));
  }
  if (html && csp === '') { out.push(found(response, 'missing-csp', 'medium', 'An HTML page has no Content-Security-Policy', tags)); }
  if (html && !/frame-ancestors/i.test(csp) && !/^(?:deny|sameorigin)$/i.test(header(response, 'x-frame-options'))) {
    out.push(found(response, 'missing-frame-protection', 'medium', 'The page can be framed: no frame-ancestors and no X-Frame-Options', ['OWASP-A05:2021', 'CWE-1021']));
  }
  if (html && header(response, 'referrer-policy') === '') { out.push(found(response, 'missing-referrer-policy', 'low', 'Referrer-Policy is missing', tags)); }
  if (header(response, 'x-powered-by') !== '' || /\/\d/.test(header(response, 'server'))) {
    out.push(found(response, 'version-disclosure', 'low', 'Server or X-Powered-By tells the technology or its version', ['OWASP-A05:2021', 'CWE-200']));
  }
  return out;
}

export async function checkSecurityHeaders(probe: HttpProbe, paths: readonly string[]): Promise<CheckResult> {
  return each(paths, async (path) => {
    const response = await probe.send('GET', path);
    return { findings: headerFindings(response, probe.secure), unjudged: serverError(response) };
  });
}

export function corsFindings(response: ProbeResponse, origin: string): Finding[] {
  const allowed = header(response, 'access-control-allow-origin');
  const credentials = header(response, 'access-control-allow-credentials').toLowerCase() === 'true';
  const tags = ['OWASP-A05:2021', 'CWE-942'];
  if (allowed === origin) {
    return credentials
      ? [found(response, 'cors-reflects-origin-with-credentials', 'high', 'Any website can read this response with the user\'s session: the origin is reflected with credentials', tags)]
      : [found(response, 'cors-reflects-origin', 'medium', 'The response allows any origin by reflecting it', tags)];
  }
  if (allowed === '*') {
    return [found(response, 'cors-wildcard', credentials ? 'medium' : 'low', 'The response allows every origin (*)', tags)];
  }
  return [];
}

export async function checkCors(probe: HttpProbe, paths: readonly string[]): Promise<CheckResult> {
  return each(paths, async (path) => {
    const findings: Finding[] = [];
    const unjudged: string[] = [];
    for (const origin of [PROBE_ORIGIN, 'null']) {
      const response = await probe.send('GET', path, { origin });
      unjudged.push(...serverError(response));
      for (const finding of corsFindings(response, origin)) {
        if (!findings.some(f => f.ruleId === finding.ruleId)) { findings.push(finding); }
      }
    }
    return { findings, unjudged };
  });
}

type Access = 'denied' | 'open' | 'unknown';

function access(response: ProbeResponse): Access {
  if (response.status === 401 || response.status === 403) { return 'denied'; }
  if (response.status >= 200 && response.status < 300) { return 'open'; }
  if (response.status >= 300 && response.status < 400 && /log-?in|sign-?in|auth|sso/i.test(header(response, 'location'))) { return 'denied'; }
  return 'unknown';
}

const NO_PROTECTED = 'the target declares no protected_paths, so access control was not checked';

export async function checkAnonymousAccess(probe: HttpProbe, paths: readonly string[]): Promise<CheckResult> {
  if (paths.length === 0) { return { findings: [], unjudged: [NO_PROTECTED] }; }
  const tags = ['OWASP-A01:2021', 'OWASP-API5:2023', 'CWE-306'];
  return each(paths, async (path) => {
    const anonymous = await probe.send('GET', path);
    const state = access(anonymous);
    if (state === 'open') { return { findings: [found(anonymous, 'anonymous-access', 'high', 'A protected route answers without credentials', tags)], unjudged: [] }; }
    if (state === 'unknown') { return { findings: [], unjudged: [`GET ${path} answered ${anonymous.status}, neither a denial nor access`] }; }
    const forged = await probe.send('GET', path, { authorization: 'Bearer kata-invalid-token' });
    return access(forged) === 'open'
      ? { findings: [found(forged, 'invalid-token-accepted', 'critical', 'A protected route accepts a made-up bearer token', ['OWASP-A07:2021', 'OWASP-API2:2023', 'CWE-287'])], unjudged: [] }
      : { findings: [], unjudged: serverError(forged) };
  });
}

const SESSION_COOKIE = /sess|sid|token|auth|jwt/i;
const SCRIPT_READABLE_COOKIE = /csrf|xsrf/i;

export function cookieFindings(response: ProbeResponse, secure: boolean): Finding[] {
  const out: Finding[] = [];
  for (const raw of response.setCookie) {
    const [pair, ...attributes] = raw.split(';').map(part => part.trim());
    const name = pair.split('=')[0];
    const flags = new Map(attributes.map((a) => { const [key, value = ''] = a.split('='); return [key.toLowerCase(), value.toLowerCase()] as const; }));
    const script = SCRIPT_READABLE_COOKIE.test(name);
    const session = SESSION_COOKIE.test(name) && !script;
    const severity: Severity = session ? 'medium' : 'low';
    const label = session ? 'A session cookie' : 'A cookie';
    if (!flags.has('httponly') && !script) { out.push(found(response, 'cookie-no-httponly', severity, `${label} can be read by scripts (no HttpOnly)`, ['OWASP-A05:2021', 'CWE-1004'])); }
    if (secure && !flags.has('secure')) { out.push(found(response, 'cookie-no-secure', severity, `${label} travels over plain HTTP (no Secure)`, ['OWASP-A05:2021', 'CWE-614'])); }
    const sameSite = flags.get('samesite') ?? '';
    if (sameSite === '' || (sameSite === 'none' && !flags.has('secure'))) { out.push(found(response, 'cookie-no-samesite', severity, `${label} has no usable SameSite`, ['OWASP-A01:2021', 'CWE-1275'])); }
  }
  return out;
}

export async function checkCookies(probe: HttpProbe, paths: readonly string[]): Promise<CheckResult> {
  return each(paths, async (path) => {
    const response = await probe.send('GET', path);
    return { findings: cookieFindings(response, probe.secure), unjudged: serverError(response) };
  });
}

const LEAKS: ReadonlyArray<{ rule: string, title: string, pattern: RegExp }> = [
  { rule: 'stack-trace-leak', title: 'An error response shows a stack trace', pattern: /\bat [^\n]{0,200}\.(?:[cm]?[jt]sx?|java|kt|cs|php|rb|go):\d+|Traceback \(most recent call last\)|goroutine \d+ \[/ },
  { rule: 'sql-error-leak', title: 'An error response shows a database error', pattern: /SQLSTATE|syntax error at or near|You have an error in your SQL syntax|ORA-\d{5}|SQLITE_ERROR/ },
  { rule: 'internal-path-leak', title: 'An error response shows a server path', pattern: /\/node_modules\/|\/(?:home|Users|var\/www|usr\/src)\/[\w.-]+\// },
];

export function leakFindings(response: ProbeResponse): Finding[] {
  if (response.status < 400) { return []; }
  return LEAKS.filter(leak => leak.pattern.test(response.body)).map(leak => found(response, leak.rule, 'medium', leak.title, ['OWASP-A05:2021', 'CWE-209']));
}

/** Harmless requests that make a server fail: an unknown path and an undecodable one. */
export async function checkErrorLeakage(probe: HttpProbe, paths: readonly string[]): Promise<CheckResult> {
  return each([MISSING_PATH, '/%ff', ...paths], async path => ({ findings: leakFindings(await probe.send('GET', path)), unjudged: [] }));
}

export async function checkReadMethodTampering(probe: HttpProbe, publicPaths: readonly string[], protectedPaths: readonly string[]): Promise<CheckResult> {
  const trace = await each(publicPaths.slice(0, 1), async (path) => {
    const response = await probe.send('TRACE', path, { 'x-kata-probe': TRACE_MARKER });
    return { findings: response.status === 200 && response.body.includes(TRACE_MARKER) ? [found(response, 'trace-enabled', 'medium', 'TRACE is enabled and echoes request headers', ['OWASP-A05:2021', 'CWE-693'])] : [], unjudged: [] };
  });
  const head = await each(protectedPaths, async (path) => {
    if (access(await probe.send('GET', path)) !== 'denied') { return { findings: [], unjudged: [] }; }
    const response = await probe.send('HEAD', path);
    return { findings: access(response) === 'open' ? [found(response, 'method-bypass', 'high', 'A route that denies GET answers HEAD without credentials', ['OWASP-A01:2021', 'CWE-650'])] : [], unjudged: [] };
  });
  return merge([trace, head]);
}

/** Active: an unprotected route would run the write. Only for data that can be lost. */
export async function checkWriteMethodTampering(probe: HttpProbe, paths: readonly string[]): Promise<CheckResult> {
  if (paths.length === 0) { return { findings: [], unjudged: [NO_PROTECTED] }; }
  return each(paths, async (path) => {
    const findings: Finding[] = [];
    const unjudged: string[] = [];
    for (const method of WRITE_METHODS as readonly HttpMethod[]) {
      const response = await probe.send(method, path);
      if (access(response) === 'open') { findings.push(found(response, 'anonymous-write', 'critical', 'A protected route accepts a write without credentials', ['OWASP-A01:2021', 'OWASP-API5:2023', 'CWE-306'])); }
      unjudged.push(...serverError(response));
    }
    return { findings, unjudged };
  });
}
