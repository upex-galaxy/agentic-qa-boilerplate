/**
 * @fileoverview The safety guard: runs before any request or scanner and fails closed.
 *
 *  - A target not listed in `targets.yaml` is refused. There is no URL override.
 *  - A host that is not loopback needs `authorized: true`, a name and a date.
 *  - A host owned by a known third party is refused even when authorized.
 *  - Production also needs `allow_production: true`, and is never attacked.
 *  - Active checks need `allow_active: true` on the target and `--active` on the run.
 */

import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

export const TARGET_KINDS = ['local', 'staging', 'production'] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

export interface Target {
  base_url: string
  kind: TargetKind
  authorized: boolean
  authorized_by?: string | null
  authorized_on?: string | null
  reference?: string | null
  allow_active?: boolean
  allow_production?: boolean
  public_paths?: string[]
  protected_paths?: string[]
  /** Path of the OpenAPI document on the same host. ZAP calls every operation in it, so it is active only. */
  openapi_path?: string | null
}

export type TargetsFile = Record<string, Target>;

/** Hosts nobody can authorize from a project file. A project's own subdomain on a hosting platform is not one. */
export const THIRD_PARTY_HOSTS: readonly string[] = [
  'google.com',
  'googleapis.com',
  'github.com',
  'githubusercontent.com',
  'gitlab.com',
  'microsoft.com',
  'microsoftonline.com',
  'apple.com',
  'amazon.com',
  'facebook.com',
  'instagram.com',
  'linkedin.com',
  'x.com',
  'openai.com',
  'anthropic.com',
  'stripe.com',
  'paypal.com',
  'atlassian.com',
  'atlassian.net',
  'slack.com',
  'auth0.com',
  'okta.com',
  'cloudflare.com',
  'npmjs.org',
  'npmjs.com',
];

const PLATFORM_APEXES: readonly string[] = ['vercel.app', 'vercel.com', 'netlify.app', 'netlify.com', 'supabase.co', 'supabase.com', 'github.io', 'pages.dev', 'workers.dev', 'herokuapp.com', 'amazonaws.com'];

const TARGET_KEYS = new Set(['base_url', 'kind', 'authorized', 'authorized_by', 'authorized_on', 'reference', 'allow_active', 'allow_production', 'public_paths', 'protected_paths', 'openapi_path']);
const FLAGS = ['allow_active', 'allow_production'] as const;

function hostOf(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
}

export function isLoopbackHost(hostname: string): boolean {
  const host = hostOf(hostname);
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function isThirdPartyHost(hostname: string): boolean {
  const host = hostOf(hostname);
  return PLATFORM_APEXES.includes(host) || THIRD_PARTY_HOSTS.some(known => host === known || host.endsWith(`.${known}`));
}

function named(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) { return false; }
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

/** A path on the target's own host: `//evil.example` and `https://…` are not paths. */
export function isSafePath(value: unknown): value is string {
  return typeof value === 'string' && /^\/(?![/\\])/.test(value) && !/[\\\s]/.test(value);
}

function checkTarget(where: string, entry: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const key of Object.keys(entry)) { if (!TARGET_KEYS.has(key)) { errors.push(`${where}: unknown key "${key}"`); } }
  if (!named(entry.base_url) || !URL.canParse(entry.base_url)) { errors.push(`${where}.base_url: a URL is required`); }
  else {
    const url = new URL(entry.base_url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') { errors.push(`${where}.base_url: http or https only`); }
    if (url.username !== '' || url.password !== '') { errors.push(`${where}.base_url: no credentials in a URL`); }
    if (url.search !== '' || url.hash !== '') { errors.push(`${where}.base_url: no query or fragment`); }
  }
  if (!(TARGET_KINDS as readonly unknown[]).includes(entry.kind)) { errors.push(`${where}.kind: one of ${TARGET_KINDS.join(', ')}`); }
  if (typeof entry.authorized !== 'boolean') { errors.push(`${where}.authorized: true or false is required`); }
  for (const flag of FLAGS) {
    if (entry[flag] !== undefined && typeof entry[flag] !== 'boolean') { errors.push(`${where}.${flag}: true or false`); }
  }
  for (const key of ['public_paths', 'protected_paths']) {
    const list = entry[key];
    if (list !== undefined && !(Array.isArray(list) && list.every(isSafePath))) { errors.push(`${where}.${key}: a list of paths that start with a single "/"`); }
  }
  if (entry.openapi_path !== undefined && entry.openapi_path !== null && !isSafePath(entry.openapi_path)) { errors.push(`${where}.openapi_path: a path on the same host`); }
  return errors;
}

/** Every problem found in a parsed `targets.yaml`, empty when it is valid. */
export function validateTargets(input: unknown): string[] {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) { return ['targets: must be a map of name to target']; }
  return Object.entries(input).flatMap(([name, raw]) => {
    const where = `targets.${name}`;
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? checkTarget(where, raw as Record<string, unknown>)
      : [`${where}: not an object`];
  });
}

export function parseTargets(text: string): TargetsFile {
  const parsed: unknown = parseYaml(text);
  const errors = validateTargets(parsed);
  if (errors.length > 0) { throw new Error(`invalid targets.yaml:\n${errors.join('\n')}`); }
  return parsed as TargetsFile;
}

export function loadTargets(path: string): TargetsFile {
  return parseTargets(readFileSync(path, 'utf8'));
}

export interface GuardRequest {
  targets: TargetsFile
  target: string
  active?: boolean
}

export interface GuardVerdict {
  allowed: boolean
  /** Why the run was refused; empty when allowed. */
  reasons: string[]
  target?: Target
  host?: string
}

export class GuardRefusal extends Error {
  constructor(readonly verdict: GuardVerdict) {
    super(`refused by the guard:\n${verdict.reasons.map(r => `  - ${r}`).join('\n')}`);
  }
}

export function evaluateGuard(request: GuardRequest): GuardVerdict {
  const { targets, target: name, active = false } = request;
  const entry = Object.hasOwn(targets, name) ? targets[name] : undefined;
  if (entry === undefined) {
    return { allowed: false, reasons: [`target "${name}" is not listed in targets.yaml; a host that is not listed is never scanned`] };
  }
  const invalid = validateTargets({ [name]: entry });
  if (invalid.length > 0) { return { allowed: false, reasons: invalid }; }

  const reasons: string[] = [];
  const host = new URL(entry.base_url).hostname;
  const loopback = isLoopbackHost(host);

  if (isThirdPartyHost(host)) { reasons.push(`${host} belongs to a third party; this capability only scans systems the project owns`); }
  if (entry.kind === 'local' && !loopback) { reasons.push(`${host} is not a loopback host, so its kind cannot be "local"`); }
  if (!loopback && !(entry.authorized && named(entry.authorized_by) && isDate(entry.authorized_on))) {
    reasons.push(`${host} is a remote host: a person must set authorized: true, authorized_by and authorized_on (YYYY-MM-DD)`);
  }
  if (entry.kind === 'production' && !(entry.authorized && entry.allow_production === true)) {
    reasons.push('production needs authorized: true and allow_production: true');
  }
  if (active) {
    if (entry.kind === 'production') { reasons.push('active checks never run against production'); }
    if (entry.allow_active !== true) { reasons.push('active checks need allow_active: true on this target'); }
  }
  return { allowed: reasons.length === 0, reasons, target: entry, host };
}

export function requireAllowed(request: GuardRequest): Target {
  const verdict = evaluateGuard(request);
  if (!verdict.allowed || verdict.target === undefined) { throw new GuardRefusal(verdict); }
  return verdict.target;
}
