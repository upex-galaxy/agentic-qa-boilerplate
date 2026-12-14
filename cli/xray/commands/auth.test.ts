import type { FetchFn } from '../lib/tenant.ts';
import type { Config, TokenData } from '../types/index.js';
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { login, status } from './auth.ts';

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature`;
}

const SITE_A_CLOUD_ID = '11111111-2222-3333-4444-555555555555';
const SITE_B_CLOUD_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const SITE_A_TENANT = `xray-us-${SITE_A_CLOUD_ID}`;

describe('auth commands tenant verification', () => {
  let logLines: string[];
  let errLines: string[];
  let logSpy: ReturnType<typeof spyOn>;
  let errSpy: ReturnType<typeof spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    logLines = [];
    errLines = [];
    originalExitCode = process.exitCode;
    process.exitCode = 0;
    logSpy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logLines.push(args.map(String).join(' '));
    });
    errSpy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errLines.push(args.map(String).join(' '));
    });
  });

  afterEach(() => {
    logSpy.mockRestore();
    errSpy.mockRestore();
    process.exitCode = originalExitCode ?? 0;
  });

  test('status sets exitCode = 1 on tenant mismatch and explains silent total = 0', async () => {
    const config: Config = {
      client_id: '1234567890abcdef',
      client_secret: 'secret',
      jira_base_url: 'https://site-b.atlassian.net',
    };
    const token: TokenData = {
      token: makeJwt({ tenant: SITE_A_TENANT }),
      expires_at: Date.now() + 60 * 60 * 1000,
    };
    const fetchImpl: FetchFn = async () => ({
      ok: true,
      json: async () => ({ cloudId: SITE_B_CLOUD_ID }),
    });

    await status({
      loadConfig: () => config,
      loadToken: () => token,
      readAtlassianUrlFromYaml: () => 'https://site-b.atlassian.net',
      fetchImpl,
    });

    expect(process.exitCode).toBe(1);
    const errors = errLines.join('\n');
    expect(errors).toContain('Tenant mismatch');
    expect(errors).toContain('total = 0');
    expect(errors).toContain(SITE_A_TENANT);
    expect(errors).toContain(SITE_B_CLOUD_ID);
  });

  test('status warns when ~/.xray-cli/config.json differs from .agents/project.yaml', async () => {
    const config: Config = {
      client_id: '1234567890abcdef',
      client_secret: 'secret',
      jira_base_url: 'https://old-site.atlassian.net',
    };
    const token: TokenData = {
      token: makeJwt({ tenant: SITE_A_TENANT }),
      expires_at: Date.now() + 60 * 60 * 1000,
    };
    const requestedUrls: string[] = [];
    const fetchImpl: FetchFn = async (url) => {
      requestedUrls.push(url);
      return {
        ok: true,
        json: async () => ({ cloudId: SITE_B_CLOUD_ID }),
      };
    };

    await status({
      loadConfig: () => config,
      loadToken: () => token,
      readAtlassianUrlFromYaml: () => 'https://new-site.atlassian.net',
      fetchImpl,
    });

    const out = logLines.join('\n');
    expect(out).toContain('https://old-site.atlassian.net');
    expect(out).toContain('https://new-site.atlassian.net');
    expect(requestedUrls).toEqual(['https://new-site.atlassian.net/_edge/tenant_info']);
    expect(process.exitCode).toBe(1);
  });

  test('status confirms match and leaves exitCode unset', async () => {
    const config: Config = {
      client_id: '1234567890abcdef',
      client_secret: 'secret',
      jira_base_url: 'https://site-a.atlassian.net',
    };
    const token: TokenData = {
      token: makeJwt({ tenant: SITE_A_TENANT }),
      expires_at: Date.now() + 60 * 60 * 1000,
    };
    const fetchImpl: FetchFn = async () => ({
      ok: true,
      json: async () => ({ cloudId: SITE_A_CLOUD_ID }),
    });

    await status({
      loadConfig: () => config,
      loadToken: () => token,
      readAtlassianUrlFromYaml: () => 'https://site-a.atlassian.net',
      fetchImpl,
    });

    expect(process.exitCode).toBe(0);
    expect(logLines.join('\n')).toContain('Tenant verified');
    expect(errLines).toEqual([]);
  });

  test('status emits non-fatal warning when _edge/tenant_info is unreachable', async () => {
    const config: Config = {
      client_id: '1234567890abcdef',
      client_secret: 'secret',
      jira_base_url: 'https://site-a.atlassian.net',
    };
    const token: TokenData = {
      token: makeJwt({ tenant: SITE_A_TENANT }),
      expires_at: Date.now() + 60 * 60 * 1000,
    };
    const fetchImpl: FetchFn = async () => {
      throw new Error('network unreachable');
    };

    await status({
      loadConfig: () => config,
      loadToken: () => token,
      readAtlassianUrlFromYaml: () => 'https://site-a.atlassian.net',
      fetchImpl,
    });

    expect(process.exitCode).toBe(0);
    expect(logLines.join('\n')).toContain('Tenant could not be verified');
    expect(errLines).toEqual([]);
  });

  test('login fails loud with exitCode = 1 on tenant mismatch and never reports false green', async () => {
    const fetchImpl: FetchFn = async () => ({
      ok: true,
      json: async () => ({ cloudId: SITE_B_CLOUD_ID }),
    });

    await login(
      { 'client-id': 'cid', 'client-secret': 'csec' },
      {
        authenticate: async () => makeJwt({ tenant: SITE_A_TENANT }),
        saveConfig: () => {},
        saveToken: () => {},
        readAtlassianUrlFromYaml: () => 'https://site-b.atlassian.net',
        fetchImpl,
      },
    );

    expect(process.exitCode).toBe(1);
    expect(logLines.join('\n')).not.toContain('Successfully logged in to Xray Cloud');
    expect(errLines.join('\n')).toContain('Tenant mismatch');
    expect(errLines.join('\n')).toContain('total = 0');
  });

  test('login warns when --jira-url differs from .agents/project.yaml and confirms matching tenant', async () => {
    const fetchImpl: FetchFn = async () => ({
      ok: true,
      json: async () => ({ cloudId: SITE_A_CLOUD_ID }),
    });

    await login(
      {
        'client-id': 'cid',
        'client-secret': 'csec',
        'jira-url': 'https://override-site.atlassian.net',
      },
      {
        authenticate: async () => makeJwt({ tenant: SITE_A_TENANT }),
        saveConfig: () => {},
        saveToken: () => {},
        readAtlassianUrlFromYaml: () => 'https://yaml-site.atlassian.net',
        fetchImpl,
      },
    );

    expect(process.exitCode).toBe(0);
    const out = logLines.join('\n');
    expect(out).toContain('https://override-site.atlassian.net');
    expect(out).toContain('https://yaml-site.atlassian.net');
    expect(out).toContain('Successfully logged in to Xray Cloud');
    expect(out).toContain('Tenant verified');
  });
});
