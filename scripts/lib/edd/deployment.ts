import type { AgenticCheck } from './contract.ts';

export interface DeploymentHost { get: (path: string) => unknown }

export type DeploymentLookup
  = | { ok: true, env: string, github: string, id: number, url: string | null, notes: string[] }
    | { ok: false, reason: string };

const PER_PAGE = 100;
const MAX_PAGES = 10;

function short(sha: string): string {
  return sha.slice(0, 12);
}

export function deployedEnvs(check: AgenticCheck): string[] {
  return check.envs.filter(e => e !== 'local');
}

export function githubEnv(env: string, mapping: Record<string, string> = {}): string {
  return Object.hasOwn(mapping, env) ? mapping[env] ?? env : env;
}

export function envLabel(env: string, mapping: Record<string, string> = {}): string {
  const gh = githubEnv(env, mapping);
  return gh === env ? env : `${env} (GitHub environment ${gh})`;
}

export function safeUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !/^https?:\/\/[\w.~:/?#@%+=,-]+$/.test(value)) { return null; }
  return value;
}

class Unreadable extends Error {}

function list(host: DeploymentHost, path: string): unknown[] {
  let body: unknown;
  try { body = host.get(path); }
  catch (e) { throw new Unreadable(e instanceof Error ? e.message.split('\n')[0] ?? '' : String(e)); }
  if (!Array.isArray(body)) { throw new Unreadable(`GET ${path.split('?')[0]} returned no list`); }
  return body;
}

export function findDeployment(host: DeploymentHost, slug: string, sha: string, envs: string[], mapping: Record<string, string> = {}): DeploymentLookup {
  if (envs.length === 0) { return { ok: false, reason: `no environment to look for a deployment of the candidate ${short(sha)} in` }; }
  const seen: string[] = [];
  for (const env of envs) {
    const gh = githubEnv(env, mapping);
    const label = envLabel(env, mapping);
    try {
      const deps: { id: number }[] = [];
      for (let page = 1; ; page++) {
        if (page > MAX_PAGES) { throw new Unreadable(`more than ${MAX_PAGES * PER_PAGE} deployments of ${short(sha)} in ${label}`); }
        const rows = list(host, `repos/${slug}/deployments?sha=${sha}&environment=${encodeURIComponent(gh)}&per_page=${PER_PAGE}&page=${page}`);
        for (const r of rows as { id?: unknown, sha?: unknown, environment?: unknown }[]) {
          if (typeof r?.id === 'number' && r.sha === sha && r.environment === gh) { deps.push({ id: r.id }); }
        }
        if (rows.length < PER_PAGE) { break; }
      }
      deps.sort((a, b) => b.id - a.id);
      for (const d of deps) {
        const latest = list(host, `repos/${slug}/deployments/${d.id}/statuses?per_page=1`)[0] as { state?: unknown, environment_url?: unknown } | undefined;
        const state = typeof latest?.state === 'string' ? latest.state : null;
        if (state === 'success') {
          const url = safeUrl(latest?.environment_url);
          const notes = url === null ? [`deployment ${d.id} has no usable environment_url (an http(s) URL of letters, digits and ._~:/?#@%+=,- only): {url} and EDD_DEPLOYMENT_URL are empty`] : [];
          return { ok: true, env, github: gh, id: d.id, url, notes };
        }
        seen.push(`${label}: deployment ${d.id} has ${state === null ? 'no status' : `latest status ${state}`}`);
      }
      if (deps.length === 0) { seen.push(`${label}: no deployment of the candidate`); }
    }
    catch (e) {
      if (!(e instanceof Unreadable)) { throw e; }
      return { ok: false, reason: `could not read deployments of ${label} for the candidate ${short(sha)} (${e.message}): the check fails closed; give the job deployments: read and run it again` };
    }
  }
  const where = envs.map(e => envLabel(e, mapping)).join(' or ');
  return { ok: false, reason: `no successful deployment of the candidate ${short(sha)} in ${where} (GitHub Deployments; ${seen.join('; ')}): deploy the candidate to ${envLabel(envs[0] ?? '', mapping)} and run this check again, or declare the check's envs as [local] if it does not run against a deployment` };
}
