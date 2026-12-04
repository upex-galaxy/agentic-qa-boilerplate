import type { AgenticCheck } from './contract.ts';
import type { DeploymentHost } from './deployment.ts';

import { describe, expect, test } from 'bun:test';

import { deployedEnvs, findDeployment, safeUrl } from './deployment.ts';

const C = 'c'.repeat(40);
const O = 'o'.repeat(40);
const SLUG = 'acme/app';

interface Dep { id: number, sha: string, environment: string, statuses: { state: string, environment_url?: string }[] }

function fake(deps: Dep[], opts: { fail?: RegExp, pageSize?: number } = {}): DeploymentHost & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    get: (path) => {
      calls.push(path);
      if (opts.fail && opts.fail.test(path)) { throw new Error('HTTP 403: Resource not accessible by integration'); }
      const st = /^repos\/acme\/app\/deployments\/(\d+)\/statuses\?per_page=1$/.exec(path);
      if (st) { return (deps.find(d => d.id === Number(st[1]))?.statuses ?? []).slice(0, 1); }
      const u = new URL(`https://x/${path}`);
      const sha = u.searchParams.get('sha');
      const env = u.searchParams.get('environment');
      const per = Number(u.searchParams.get('per_page'));
      const page = Number(u.searchParams.get('page'));
      const all = deps.filter(d => d.sha === sha && d.environment === env).sort((a, b) => b.id - a.id);
      return all.slice((page - 1) * per, page * per).map(d => ({ id: d.id, sha: d.sha, environment: d.environment }));
    },
  };
}

function check(envs: string[]): AgenticCheck {
  return { id: 'promote-regression', kind: 'test-run', tool: 'bun', envs, min_depth: 'deep', stage: ['promote'], cmd: 'bun run test' };
}

describe('which checks need a deployment', () => {
  test('only the envs other than local, in declared order', () => {
    expect(deployedEnvs(check(['local']))).toEqual([]);
    expect(deployedEnvs(check(['staging']))).toEqual(['staging']);
    expect(deployedEnvs(check(['local', 'production', 'staging']))).toEqual(['production', 'staging']);
  });
});

describe('a successful deployment of the candidate (GitHub Deployments)', () => {
  test('no deployment at all fails, naming the env and the candidate and what to do', () => {
    const r = findDeployment(fake([]), SLUG, C, ['staging']);
    expect(r.ok).toBe(false);
    if (r.ok) { return; }
    expect(r.reason).toContain('no successful deployment of the candidate cccccccccccc in staging');
    expect(r.reason).toContain('deploy the candidate to staging');
    expect(r.reason).toContain('envs');
  });

  test('a deployment of another commit does not count', () => {
    const r = findDeployment(fake([{ id: 1, sha: O, environment: 'staging', statuses: [{ state: 'success', environment_url: 'https://s.example' }] }]), SLUG, C, ['staging']);
    expect(r.ok).toBe(false);
  });

  test('a host that ignores the sha filter still does not count another commit', () => {
    const host: DeploymentHost = { get: p => (p.includes('/statuses') ? [{ state: 'success' }] : p.includes('page=1') ? [{ id: 1, sha: O, environment: 'staging' }] : []) };
    expect(findDeployment(host, SLUG, C, ['staging']).ok).toBe(false);
  });

  test('a deployment of the candidate in another environment does not count', () => {
    const r = findDeployment(fake([{ id: 1, sha: C, environment: 'preview', statuses: [{ state: 'success' }] }]), SLUG, C, ['staging']);
    expect(r.ok).toBe(false);
  });

  for (const state of ['failure', 'error', 'inactive', 'in_progress', 'queued', 'pending']) {
    test(`a latest status ${state} does not count, and the reason says so`, () => {
      const r = findDeployment(fake([{ id: 7, sha: C, environment: 'staging', statuses: [{ state }, { state: 'success' }] }]), SLUG, C, ['staging']);
      expect(r.ok).toBe(false);
      if (!r.ok) { expect(r.reason).toContain(`latest status ${state}`); }
    });
  }

  test('a deployment with no status yet does not count', () => {
    const r = findDeployment(fake([{ id: 7, sha: C, environment: 'staging', statuses: [] }]), SLUG, C, ['staging']);
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.reason).toContain('no status'); }
  });

  test('a latest status success passes with its environment_url', () => {
    const r = findDeployment(fake([{ id: 9, sha: C, environment: 'staging', statuses: [{ state: 'success', environment_url: 'https://staging.example.com/' }] }]), SLUG, C, ['staging']);
    expect(r).toEqual({ ok: true, env: 'staging', github: 'staging', id: 9, url: 'https://staging.example.com/', notes: [] });
  });

  test('the newest successful deployment wins over an older failed one', () => {
    const r = findDeployment(fake([
      { id: 3, sha: C, environment: 'staging', statuses: [{ state: 'failure' }] },
      { id: 4, sha: C, environment: 'staging', statuses: [{ state: 'success', environment_url: 'https://new.example' }] },
    ]), SLUG, C, ['staging']);
    expect(r.ok && r.id).toBe(4);
  });

  test('the first declared env with a deployment is the one used', () => {
    const deps = [{ id: 2, sha: C, environment: 'production', statuses: [{ state: 'success', environment_url: 'https://prod.example' }] }];
    const r = findDeployment(fake(deps), SLUG, C, ['staging', 'production']);
    expect(r.ok && r.env).toBe('production');
  });

  test('pagination: a success on the second page is found', () => {
    const deps: Dep[] = Array.from({ length: 100 }, (_, i) => ({ id: 1000 - i, sha: C, environment: 'staging', statuses: [{ state: 'inactive' }] }));
    deps.push({ id: 5, sha: C, environment: 'staging', statuses: [{ state: 'success', environment_url: 'https://p2.example' }] });
    const host = fake(deps);
    const r = findDeployment(host, SLUG, C, ['staging']);
    expect(r.ok && r.id).toBe(5);
    expect(host.calls.some(c => c.includes('page=2'))).toBe(true);
  });

  test('the request names the sha and the environment', () => {
    const host = fake([]);
    findDeployment(host, SLUG, C, ['staging env']);
    expect(host.calls[0]).toBe(`repos/acme/app/deployments?sha=${C}&environment=staging%20env&per_page=100&page=1`);
  });

  test('an API error fails closed: could not read deployments', () => {
    const r = findDeployment(fake([], { fail: /deployments\?/ }), SLUG, C, ['staging']);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain('could not read deployments');
      expect(r.reason).toContain('HTTP 403');
    }
  });

  test('an error reading the statuses fails closed too', () => {
    const r = findDeployment(fake([{ id: 1, sha: C, environment: 'staging', statuses: [{ state: 'success' }] }], { fail: /statuses/ }), SLUG, C, ['staging']);
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.reason).toContain('could not read deployments'); }
  });

  test('a response that is not a list fails closed', () => {
    const r = findDeployment({ get: () => ({ message: 'Not Found' }) }, SLUG, C, ['staging']);
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.reason).toContain('could not read deployments'); }
  });

  test('an error in a later env still fails closed, even when an earlier env had none', () => {
    const r = findDeployment(fake([], { fail: /environment=production/ }), SLUG, C, ['staging', 'production']);
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.reason).toContain('could not read deployments'); }
  });

  test('no envs to look in is refused, never a silent pass', () => {
    expect(findDeployment(fake([]), SLUG, C, []).ok).toBe(false);
  });
});

describe('the deployment URL handed to the command', () => {
  test('an http(s) URL with no shell or line characters passes; anything else is dropped with a note', () => {
    expect(safeUrl('https://a.example/x?y=1')).toBe('https://a.example/x?y=1');
    expect(safeUrl('http://a.example')).toBe('http://a.example');
    for (const bad of ['', 'ftp://a', 'https://a.example\nEVIL=1', 'https://a.example/$(id)', 'https://a/`x`', 'https://a/"x', 'javascript:alert(1)', 42, null]) {
      expect(safeUrl(bad)).toBeNull();
    }
    const r = findDeployment(fake([{ id: 1, sha: C, environment: 'staging', statuses: [{ state: 'success', environment_url: 'https://a/$(id)' }] }]), SLUG, C, ['staging']);
    expect(r.ok && r.url).toBeNull();
    expect(r.ok && r.notes.join(' ')).toContain('environment_url');
  });
});

describe('evidence.github_environments: an EDD env looked up under its GitHub environment name', () => {
  const ok = [{ state: 'success', environment_url: 'https://p.example' }];

  test('a mapped env is looked up under the mapped name and reported under both', () => {
    const host = fake([{ id: 4, sha: C, environment: 'Preview', statuses: ok }]);
    const r = findDeployment(host, SLUG, C, ['staging'], { staging: 'Preview' });
    expect(r).toEqual({ ok: true, env: 'staging', github: 'Preview', id: 4, url: 'https://p.example', notes: [] });
    expect(host.calls[0]).toContain('environment=Preview&');
  });

  test('an unmapped env keeps its own name', () => {
    const r = findDeployment(fake([{ id: 5, sha: C, environment: 'staging', statuses: ok }]), SLUG, C, ['staging'], { production: 'Production' });
    expect(r).toMatchObject({ ok: true, env: 'staging', github: 'staging', id: 5 });
  });

  test('mapped to an environment with no deployment: a deployment under the EDD name does not count, and the reason names both', () => {
    const r = findDeployment(fake([{ id: 6, sha: C, environment: 'staging', statuses: ok }]), SLUG, C, ['staging'], { staging: 'Preview' });
    expect(r.ok).toBe(false);
    if (r.ok) { return; }
    expect(r.reason).toContain('no successful deployment of the candidate cccccccccccc in staging (GitHub environment Preview)');
    expect(r.reason).toContain('staging (GitHub environment Preview): no deployment of the candidate');
    expect(r.reason).toContain('deploy the candidate to staging (GitHub environment Preview)');
  });

  test('names match exactly: case counts on both sides of the mapping', () => {
    expect(findDeployment(fake([{ id: 7, sha: C, environment: 'preview', statuses: ok }]), SLUG, C, ['staging'], { staging: 'Preview' }).ok).toBe(false);
    const host = fake([{ id: 8, sha: C, environment: 'staging', statuses: ok }]);
    expect(findDeployment(host, SLUG, C, ['staging'], { Staging: 'Preview' })).toMatchObject({ ok: true, github: 'staging' });
  });

  test('an unreadable mapped environment fails closed naming both', () => {
    const r = findDeployment(fake([], { fail: /deployments\?/ }), SLUG, C, ['staging'], { staging: 'Preview' });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.reason).toContain('could not read deployments of staging (GitHub environment Preview)'); }
  });

  test('a key inherited from Object does not map an env', () => {
    const r = findDeployment(fake([{ id: 9, sha: C, environment: 'constructor', statuses: ok }]), SLUG, C, ['constructor'], {});
    expect(r).toMatchObject({ ok: true, github: 'constructor' });
  });
});
