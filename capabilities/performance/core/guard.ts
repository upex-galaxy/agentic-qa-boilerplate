/**
 * @fileoverview The safety guard: runs in Bun, before k6 starts, and refuses a
 * run the target does not allow. Load against a host nobody authorised is the
 * one mistake this capability must make impossible, so every rule fails closed.
 *
 *  - A target not listed in `targets.yaml` is refused. There is no URL override.
 *  - A deployed environment starts at `smoke`; a higher profile needs a named
 *    person (`authorised_by`) and a date (`authorised_on`).
 *  - A host whose terms forbid load tests (Vercel outside Enterprise) is refused
 *    at every profile until a person records the approval.
 *  - Outside CI any profile above `smoke` is refused, whatever the target.
 *  - Production is refused unless the entry opts in explicitly.
 */

import type { ProfileName } from './profiles.ts';
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { isProfile, PROFILE_ORDER, profileWithin } from './profiles.ts';

export const TARGET_KINDS = ['ephemeral', 'staging', 'production'] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

export interface Target {
  base_url: string
  kind: TargetKind
  max_profile: ProfileName
  authorised_by: string | null
  authorised_on?: string | null
  reference?: string | null
  allow_production?: boolean
}

export type TargetsFile = Record<string, Target>;

/** Host suffixes whose terms forbid load tests without prior approval. */
export const RESTRICTED_HOST_SUFFIXES: readonly string[] = ['.vercel.app', '.vercel.sh', '.now.sh'];

const TARGET_KEYS = new Set(['base_url', 'kind', 'max_profile', 'authorised_by', 'authorised_on', 'reference', 'allow_production']);

function canonicalHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.+$/, '');
}

export function isLoopbackHost(hostname: string): boolean {
  const host = canonicalHost(hostname).replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function isRestrictedHost(hostname: string): boolean {
  const host = canonicalHost(hostname);
  return RESTRICTED_HOST_SUFFIXES.some(suffix => host.endsWith(suffix) || host === suffix.slice(1));
}

function named(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Every problem found in a parsed `targets.yaml`, empty when it is valid. */
export function validateTargets(input: unknown): string[] {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) { return ['targets: must be a map of name to target']; }
  const errors: string[] = [];
  for (const [name, raw] of Object.entries(input)) {
    const where = `targets.${name}`;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) { errors.push(`${where}: not an object`); continue; }
    const entry = raw as Record<string, unknown>;
    for (const key of Object.keys(entry)) { if (!TARGET_KEYS.has(key)) { errors.push(`${where}: unknown key "${key}"`); } }
    if (!named(entry.base_url)) { errors.push(`${where}.base_url: required`); }
    else {
      try {
        const url = new URL(entry.base_url);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') { errors.push(`${where}.base_url: http or https only`); }
        if (url.username !== '' || url.password !== '') { errors.push(`${where}.base_url: no credentials in a URL`); }
      }
      catch { errors.push(`${where}.base_url: not a URL`); }
    }
    if (!(TARGET_KINDS as readonly unknown[]).includes(entry.kind)) { errors.push(`${where}.kind: one of ${TARGET_KINDS.join(', ')}`); }
    if (!isProfile(entry.max_profile)) { errors.push(`${where}.max_profile: one of ${PROFILE_ORDER.join(', ')}`); }
    if (entry.authorised_by !== null && !named(entry.authorised_by)) { errors.push(`${where}.authorised_by: a name, or null when nobody authorised more than smoke`); }
  }
  return errors;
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
  profile: ProfileName
  /** Whether the run happens in CI. Defaults to `process.env.CI === 'true'`. */
  ci?: boolean
}

export interface GuardVerdict {
  allowed: boolean
  /** Why the run was refused; empty when allowed. */
  reasons: string[]
  target?: Target
  host?: string
}

export function evaluateGuard(request: GuardRequest): GuardVerdict {
  const { targets, target: name, profile } = request;
  const ci = request.ci ?? process.env.CI === 'true';
  const entry = Object.hasOwn(targets, name) ? targets[name] : undefined;
  if (entry === undefined) {
    return { allowed: false, reasons: [`target "${name}" is not listed in targets.yaml; a host that is not listed is never loaded`] };
  }
  const reasons: string[] = [];
  const host = new URL(entry.base_url).hostname;
  const loopback = isLoopbackHost(host);
  const authorised = named(entry.authorised_by);

  if (entry.kind === 'production' && !(entry.allow_production === true && authorised)) {
    reasons.push('production is refused at every profile unless the entry sets allow_production: true and names authorised_by');
  }
  if (isRestrictedHost(host) && !authorised) {
    reasons.push(`${host} is hosted where load tests need prior approval (Vercel does outside Enterprise); record who got that approval in authorised_by, or point the target at a dedicated copy`);
  }
  if (!loopback && entry.kind === 'ephemeral' && !authorised) {
    reasons.push(`${host} is not a loopback host, so an "ephemeral" target there needs authorised_by`);
  }
  if (!profileWithin(profile, entry.max_profile)) {
    reasons.push(`profile "${profile}" is above this target's max_profile "${entry.max_profile}"`);
  }
  if (profile !== 'smoke') {
    if (!ci) { reasons.push(`profile "${profile}" runs only in CI; outside CI the ceiling is smoke`); }
    if (!loopback && !(authorised && named(entry.authorised_on))) {
      reasons.push(`profile "${profile}" on a deployed host needs authorised_by and authorised_on (a person approved the workload budget)`);
    }
  }
  return { allowed: reasons.length === 0, reasons, target: entry, host };
}
