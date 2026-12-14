import { normalizeAtlassianUrl } from '../../lib/atlassian-instance';

export type FetchFn = (input: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'json'>>;

export type TenantVerificationResult
  = | {
    status: 'match'
    tenant: string
    cloudId: string
    siteUrl: string
    reason: string
  }
  | {
    status: 'mismatch'
    tenant: string
    cloudId: string
    siteUrl: string
    reason: string
  }
  | {
    status: 'unknown'
    tenant: string | null
    cloudId: string | null
    siteUrl: string | null
    reason: string
  };

const BASE64URL_RE = /^[\w-]+$/;

export function decodeTenant(jwt: string): string | null {
  if (typeof jwt !== 'string') {
    return null;
  }
  const parts = jwt.trim().split('.');
  if (parts.length !== 3 || !parts[1] || !BASE64URL_RE.test(parts[1])) {
    return null;
  }

  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(json) as unknown;
    if (payload === null || typeof payload !== 'object') {
      return null;
    }
    const tenant = (payload as Record<string, unknown>).tenant;
    return typeof tenant === 'string' && tenant.trim().length > 0 ? tenant.trim() : null;
  }
  catch {
    return null;
  }
}

export async function fetchSiteCloudId(
  siteUrl: string,
  fetchImpl: FetchFn = fetch,
): Promise<string | null> {
  const normalized = normalizeAtlassianUrl(siteUrl);
  if (!normalized) {
    return null;
  }

  try {
    const response = await fetchImpl(`${normalized}/_edge/tenant_info`, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return null;
    }
    const body = (await response.json()) as unknown;
    if (body === null || typeof body !== 'object') {
      return null;
    }
    const cloudId = (body as Record<string, unknown>).cloudId;
    return typeof cloudId === 'string' && cloudId.trim().length > 0 ? cloudId.trim() : null;
  }
  catch {
    return null;
  }
}

export function tenantMatchesSite(tenant: string, cloudId: string): boolean {
  const normalizedTenant = tenant.trim().toLowerCase();
  const normalizedCloudId = cloudId.trim().toLowerCase();
  if (!normalizedTenant || !normalizedCloudId) {
    return false;
  }
  // Xray JWT `tenant` carries an 8-char prefix before the 36-char Jira `cloudId` (44 chars total), so strict === causes false negatives.
  return normalizedTenant.endsWith(normalizedCloudId);
}

export async function verifyTenant(
  token: string,
  siteUrl: string | null | undefined,
  fetchImpl: FetchFn = fetch,
): Promise<TenantVerificationResult> {
  const normalizedSiteUrl = normalizeAtlassianUrl(siteUrl);
  const tenant = decodeTenant(token);

  if (!tenant) {
    return {
      status: 'unknown',
      tenant: null,
      cloudId: null,
      siteUrl: normalizedSiteUrl,
      reason: 'Could not decode tenant claim from Xray JWT.',
    };
  }

  if (!normalizedSiteUrl) {
    return {
      status: 'unknown',
      tenant,
      cloudId: null,
      siteUrl: null,
      reason: 'No Jira site URL configured to verify the Xray tenant against.',
    };
  }

  const cloudId = await fetchSiteCloudId(normalizedSiteUrl, fetchImpl);
  if (!cloudId) {
    return {
      status: 'unknown',
      tenant,
      cloudId: null,
      siteUrl: normalizedSiteUrl,
      reason: `Could not fetch cloudId from ${normalizedSiteUrl}/_edge/tenant_info.`,
    };
  }

  if (tenantMatchesSite(tenant, cloudId)) {
    return {
      status: 'match',
      tenant,
      cloudId,
      siteUrl: normalizedSiteUrl,
      reason: `Xray tenant (${tenant}) matches Jira site ${normalizedSiteUrl} (cloudId ${cloudId}).`,
    };
  }

  return {
    status: 'mismatch',
    tenant,
    cloudId,
    siteUrl: normalizedSiteUrl,
    reason: `Xray JWT tenant (${tenant}) does not match Jira site ${normalizedSiteUrl} (cloudId ${cloudId}).`,
  };
}
