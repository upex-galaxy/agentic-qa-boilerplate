import type { FetchFn } from './tenant.ts';
import { describe, expect, test } from 'bun:test';
import { decodeTenant, fetchSiteCloudId, tenantMatchesSite, verifyTenant } from './tenant.ts';

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature`;
}

const SITE_A_CLOUD_ID = '11111111-2222-3333-4444-555555555555';
const SITE_B_CLOUD_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const SITE_A_TENANT = `xray-us-${SITE_A_CLOUD_ID}`;

describe('decodeTenant', () => {
  test('extracts a 44-char tenant claim from a valid JWT', () => {
    const jwt = makeJwt({ tenant: SITE_A_TENANT, sub: 'client-1' });

    expect(SITE_A_TENANT).toHaveLength(44);
    expect(decodeTenant(jwt)).toBe(SITE_A_TENANT);
  });

  test('decodes base64url payloads containing - and _ characters', () => {
    const jwt = makeJwt({ tenant: SITE_A_TENANT, note: '>>>???<<<' });

    expect(decodeTenant(jwt)).toBe(SITE_A_TENANT);
  });

  test('returns null when tenant claim is missing or blank', () => {
    expect(decodeTenant(makeJwt({ sub: 'client-1' }))).toBeNull();
    expect(decodeTenant(makeJwt({ tenant: '   ' }))).toBeNull();
    expect(decodeTenant(makeJwt({ tenant: 12345 }))).toBeNull();
  });

  test('returns null for malformed JWTs', () => {
    expect(decodeTenant('')).toBeNull();
    expect(decodeTenant('not-a-jwt')).toBeNull();
    expect(decodeTenant('a.b')).toBeNull();
    expect(decodeTenant('a.!!!.c')).toBeNull();
    expect(decodeTenant(`a.${Buffer.from('not json').toString('base64url')}.c`)).toBeNull();
  });
});

describe('fetchSiteCloudId', () => {
  test('fetches cloudId from normalized /_edge/tenant_info', async () => {
    const calls: string[] = [];
    const fetchImpl: FetchFn = async (url) => {
      calls.push(url);
      return {
        ok: true,
        json: async () => ({ cloudId: SITE_A_CLOUD_ID }),
      };
    };

    const cloudId = await fetchSiteCloudId('acme.atlassian.net///', fetchImpl);

    expect(cloudId).toBe(SITE_A_CLOUD_ID);
    expect(calls).toEqual(['https://acme.atlassian.net/_edge/tenant_info']);
  });

  test('returns null on non-2xx HTTP status', async () => {
    const fetchImpl: FetchFn = async () => ({
      ok: false,
      json: async () => ({ cloudId: SITE_A_CLOUD_ID }),
    });

    expect(await fetchSiteCloudId('https://acme.atlassian.net', fetchImpl)).toBeNull();
  });

  test('returns null on network error', async () => {
    const fetchImpl: FetchFn = async () => {
      throw new Error('ECONNREFUSED');
    };

    expect(await fetchSiteCloudId('https://acme.atlassian.net', fetchImpl)).toBeNull();
  });

  test('returns null on malformed JSON or missing cloudId', async () => {
    const badJson: FetchFn = async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token');
      },
    });
    const missingField: FetchFn = async () => ({
      ok: true,
      json: async () => ({}),
    });

    expect(await fetchSiteCloudId('https://acme.atlassian.net', badJson)).toBeNull();
    expect(await fetchSiteCloudId('https://acme.atlassian.net', missingField)).toBeNull();
  });

  test('returns null without calling fetch when siteUrl is blank', async () => {
    let called = false;
    const fetchImpl: FetchFn = async () => {
      called = true;
      return { ok: true, json: async () => ({ cloudId: SITE_A_CLOUD_ID }) };
    };

    expect(await fetchSiteCloudId('   ', fetchImpl)).toBeNull();
    expect(called).toBe(false);
  });
});

describe('tenantMatchesSite', () => {
  test('matches 44-char prefixed tenant against 36-char cloudId via endsWith (not strict ===)', () => {
    expect(SITE_A_TENANT.length).toBeGreaterThan(SITE_A_CLOUD_ID.length);
    expect(SITE_A_TENANT).not.toBe(SITE_A_CLOUD_ID);
    expect(tenantMatchesSite(SITE_A_TENANT, SITE_A_CLOUD_ID)).toBe(true);
  });

  test('normalizes case and whitespace', () => {
    expect(tenantMatchesSite(`  ${SITE_A_TENANT.toUpperCase()}  `, SITE_A_CLOUD_ID.toLowerCase())).toBe(true);
  });

  test('returns false for a different cloudId or blank inputs', () => {
    expect(tenantMatchesSite(SITE_A_TENANT, SITE_B_CLOUD_ID)).toBe(false);
    expect(tenantMatchesSite('', SITE_A_CLOUD_ID)).toBe(false);
    expect(tenantMatchesSite(SITE_A_TENANT, '')).toBe(false);
  });
});

describe('verifyTenant', () => {
  test('returns match when 44-char JWT tenant ends with 36-char site cloudId', async () => {
    const jwt = makeJwt({ tenant: SITE_A_TENANT });
    const fetchImpl: FetchFn = async () => ({
      ok: true,
      json: async () => ({ cloudId: SITE_A_CLOUD_ID }),
    });

    const result = await verifyTenant(jwt, 'https://site-a.atlassian.net/', fetchImpl);

    expect(result.status).toBe('match');
    expect(result.tenant).toBe(SITE_A_TENANT);
    expect(result.cloudId).toBe(SITE_A_CLOUD_ID);
    expect(result.siteUrl).toBe('https://site-a.atlassian.net');
  });

  test('returns mismatch when JWT tenant belongs to a different cloudId', async () => {
    const jwt = makeJwt({ tenant: SITE_A_TENANT });
    const fetchImpl: FetchFn = async () => ({
      ok: true,
      json: async () => ({ cloudId: SITE_B_CLOUD_ID }),
    });

    const result = await verifyTenant(jwt, 'https://site-b.atlassian.net', fetchImpl);

    expect(result.status).toBe('mismatch');
    expect(result.tenant).toBe(SITE_A_TENANT);
    expect(result.cloudId).toBe(SITE_B_CLOUD_ID);
    expect(result.siteUrl).toBe('https://site-b.atlassian.net');
  });

  test('returns unknown for malformed JWT without calling fetch', async () => {
    let called = false;
    const fetchImpl: FetchFn = async () => {
      called = true;
      return { ok: true, json: async () => ({ cloudId: SITE_A_CLOUD_ID }) };
    };

    const result = await verifyTenant('not.a.valid-jwt', 'https://site-a.atlassian.net', fetchImpl);

    expect(result.status).toBe('unknown');
    expect(result.tenant).toBeNull();
    expect(called).toBe(false);
  });

  test('returns unknown when _edge/tenant_info fails over HTTP or network', async () => {
    const jwt = makeJwt({ tenant: SITE_A_TENANT });
    const httpError: FetchFn = async () => ({ ok: false, json: async () => ({}) });
    const netError: FetchFn = async () => {
      throw new Error('offline');
    };

    const r1 = await verifyTenant(jwt, 'https://site-a.atlassian.net', httpError);
    const r2 = await verifyTenant(jwt, 'https://site-a.atlassian.net', netError);

    expect(r1.status).toBe('unknown');
    expect(r1.cloudId).toBeNull();
    expect(r2.status).toBe('unknown');
    expect(r2.cloudId).toBeNull();
  });

  test('returns unknown when no Jira site URL is configured', async () => {
    const jwt = makeJwt({ tenant: SITE_A_TENANT });

    const result = await verifyTenant(jwt, null);

    expect(result.status).toBe('unknown');
    expect(result.siteUrl).toBeNull();
    expect(result.tenant).toBe(SITE_A_TENANT);
  });
});
