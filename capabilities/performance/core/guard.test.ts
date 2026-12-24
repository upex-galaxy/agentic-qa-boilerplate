import type { TargetsFile } from './guard.ts';
import { describe, expect, test } from 'bun:test';
import { evaluateGuard, isLoopbackHost, isRestrictedHost, parseTargets, validateTargets } from './guard.ts';

const targets: TargetsFile = {
  ephemeral: { base_url: 'http://localhost:8080', kind: 'ephemeral', max_profile: 'breakpoint', authorised_by: 'project' },
  staging: { base_url: 'https://staging.example.com', kind: 'staging', max_profile: 'smoke', authorised_by: null },
  approved: { base_url: 'https://staging.example.com', kind: 'staging', max_profile: 'load', authorised_by: 'Dana', authorised_on: '2026-12-01' },
  vercel: { base_url: 'https://staging-app.vercel.app', kind: 'staging', max_profile: 'smoke', authorised_by: null },
  vercelApproved: { base_url: 'https://staging-app.vercel.app', kind: 'staging', max_profile: 'smoke', authorised_by: 'Dana' },
  prod: { base_url: 'https://www.example.com', kind: 'production', max_profile: 'smoke', authorised_by: null },
  prodOptIn: { base_url: 'https://www.example.com', kind: 'production', max_profile: 'smoke', authorised_by: 'Dana', allow_production: true },
};

const verdict = (target: string, profile: Parameters<typeof evaluateGuard>[0]['profile'], ci: boolean) => evaluateGuard({ targets, target, profile, ci });

describe('guard', () => {
  test('a target that is not listed is refused, so there is no URL override', () => {
    const result = verdict('anywhere', 'smoke', true);
    expect(result.allowed).toBe(false);
    expect(result.reasons[0]).toContain('not listed');
    expect(evaluateGuard({ targets, target: 'constructor', profile: 'smoke', ci: true }).allowed).toBe(false);
  });

  test('a local container may take any profile up to its ceiling, in CI', () => {
    expect(verdict('ephemeral', 'breakpoint', true).allowed).toBe(true);
    expect(verdict('ephemeral', 'soak', true).allowed).toBe(true);
  });

  test('outside CI nothing above smoke runs, whatever the target', () => {
    expect(verdict('ephemeral', 'smoke', false).allowed).toBe(true);
    const result = verdict('ephemeral', 'load', false);
    expect(result.allowed).toBe(false);
    expect(result.reasons.join()).toContain('only in CI');
  });

  test('a deployed environment starts at smoke and a higher profile needs a named person', () => {
    expect(verdict('staging', 'smoke', true).allowed).toBe(true);
    const refused = verdict('staging', 'load', true);
    expect(refused.allowed).toBe(false);
    expect(refused.reasons.join()).toContain('max_profile');
    expect(verdict('approved', 'load', true).allowed).toBe(true);
    expect(verdict('approved', 'stress', true).allowed).toBe(false);
  });

  test('an authorised_by without a date is not enough for a higher profile', () => {
    const open: TargetsFile = { t: { base_url: 'https://s.example.com', kind: 'staging', max_profile: 'load', authorised_by: 'Dana' } };
    expect(evaluateGuard({ targets: open, target: 't', profile: 'load', ci: true }).reasons.join()).toContain('authorised_on');
  });

  test('a Vercel host is refused at every profile until the approval is recorded', () => {
    const refused = verdict('vercel', 'smoke', true);
    expect(refused.allowed).toBe(false);
    expect(refused.reasons.join()).toContain('Vercel');
    expect(verdict('vercelApproved', 'smoke', true).allowed).toBe(true);
  });

  test('a trailing dot in the host does not get past the Vercel rule', () => {
    for (const base_url of ['https://sapphire.vercel.app.', 'https://sapphire.vercel.app./path', 'https://SAPPHIRE.Vercel.App.:443']) {
      const dotted: TargetsFile = { t: { base_url, kind: 'staging', max_profile: 'smoke', authorised_by: null } };
      const refused = evaluateGuard({ targets: dotted, target: 't', profile: 'smoke', ci: true });
      expect(refused.allowed).toBe(false);
      expect(refused.reasons.join()).toContain('Vercel');
    }
  });

  test('production is refused unless the entry opts in and names a person', () => {
    expect(verdict('prod', 'smoke', true).allowed).toBe(false);
    expect(verdict('prodOptIn', 'smoke', true).allowed).toBe(true);
  });

  test('an ephemeral target on a remote host needs a named person too', () => {
    const remote: TargetsFile = { r: { base_url: 'https://copy.example.net', kind: 'ephemeral', max_profile: 'load', authorised_by: null } };
    expect(evaluateGuard({ targets: remote, target: 'r', profile: 'smoke', ci: true }).allowed).toBe(false);
  });
});

describe('hosts', () => {
  test('loopback and restricted hosts are recognised exactly', () => {
    expect(['localhost', '127.0.0.1', '[::1]', 'app.localhost'].every(isLoopbackHost)).toBe(true);
    expect(isLoopbackHost('localhost.evil.com')).toBe(false);
    expect(isRestrictedHost('a-b.vercel.app')).toBe(true);
    expect(isRestrictedHost('notvercel.app')).toBe(false);
    expect(['a.vercel.app.', 'a.vercel.app..', 'vercel.app.', 'a.now.sh.'].every(isRestrictedHost)).toBe(true);
    expect(isRestrictedHost('notvercel.app.')).toBe(false);
    expect(isLoopbackHost('localhost.')).toBe(true);
  });
});

describe('targets file', () => {
  test('an unknown key, a bad URL or credentials in a URL are rejected', () => {
    expect(validateTargets({ a: { base_url: 'https://u:p@x.com', kind: 'staging', max_profile: 'smoke', authorised_by: null } }).join()).toContain('credentials');
    expect(validateTargets({ a: { base_url: 'nope', kind: 'staging', max_profile: 'smoke', authorised_by: null } }).join()).toContain('not a URL');
    expect(validateTargets({ a: { base_url: 'https://x.com', kind: 'staging', max_profile: 'smoke', authorised_by: null, extra: 1 } }).join()).toContain('unknown key');
    expect(validateTargets({ a: { base_url: 'https://x.com', kind: 'staging', max_profile: 'huge', authorised_by: null } }).join()).toContain('max_profile');
  });

  test('the shipped file parses', async () => {
    const text = await Bun.file(new URL('../project/targets.yaml', import.meta.url)).text();
    const parsed = parseTargets(text);
    expect(parsed.ephemeral.kind).toBe('ephemeral');
    expect(parsed.staging.max_profile).toBe('smoke');
  });
});
