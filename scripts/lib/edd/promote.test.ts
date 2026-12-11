import type { LoadedContract } from './contract.ts';
import type { Repo } from './fixture.ts';
import type { PromoteInput } from './promote.ts';
import type { ListedCheckRun } from './run-evidence.ts';

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { AGENTIC_SCHEMA, evidenceMessage } from './attest.ts';
import { loadContract, refReader } from './contract.ts';
import { makeRepo } from './fixture.ts';
import { patchId } from './patch-id.ts';
import { judgedHop, verifyPromotion } from './promote.ts';
import { signersAt } from './signers.ts';

const EDD = resolve(import.meta.dir, '..', '..', 'edd.ts');

const EVIDENCE = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: screens, kind: screenshots, tool: playwright-cli, envs: [local], min_depth: light }
  depth:
    default: none
    rules:
      - { paths: ['docs/**'], depth: none }
      - { paths: ['app/**'], depth: light }
`;

const S1 = `  strategy: main-integration
  branches: { production: main, integration: staging }
  protected: [main, staging]
  policy: { direct_push_to_protected: forbidden, merge_mode: auto }
  branch_policy:
    staging: { feeds: main, promote: continuous }
    main: { feeds: null }
`;

const S1_PUSH = S1.replace('staging: { feeds: main', 'staging: { direct_push_to_protected: evidence, feeds: main');

function chain(method: string): string {
  return `  strategy: custom-chain
  branches: { production: main, integration: dev }
  protected: [main, staging, dev]
  policy: { direct_push_to_protected: forbidden, merge_mode: auto }
  branch_policy:
    dev: { feeds: staging, promote: continuous, promote_method: ${method} }
    staging: { feeds: main, promote: continuous }
    main: { feeds: null }
`;
}

const NO_MAP = `  strategy: main-integration
  branches: { production: main, integration: staging }
  protected: [main, staging]
  policy: { direct_push_to_protected: forbidden, merge_mode: auto }
`;

function yaml(gs: string, evidence = EVIDENCE): string {
  return `git_strategy:\n${gs}environments:\n  local:\n    web_url: http://localhost:3000\n${evidence}`;
}

interface Key { priv: string, pub: string }

interface World { r: Repo, key: Key, other: Key, main: string, loaded: LoadedContract }

const repos: Repo[] = [];
afterEach(() => {
  while (repos.length > 0) { repos.pop()?.cleanup(); }
});

function keygen(r: Repo, name: string): Key {
  const dir = join(r.dir, '..', `key-${name}`);
  mkdirSync(dir);
  const p = Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', join(dir, 'k')], { stdout: 'pipe', stderr: 'pipe' });
  if (p.exitCode !== 0) { throw new Error('ssh-keygen failed'); }
  return { priv: join(dir, 'k'), pub: readFileSync(join(dir, 'k.pub'), 'utf8').trim().split(/\s+/).slice(0, 2).join(' ') };
}

function world(gs = S1, extra: string[] = ['staging']): World {
  const r = makeRepo('edd-promote-');
  repos.push(r);
  const key = keygen(r, 'a');
  const other = keygen(r, 'b');
  const main = r.commit('chore: base\n\nSession: author', { '.agents/project.yaml': yaml(gs), '.agents/edd/allowed_signers': `test@example.com namespaces="git" ${key.pub}\n`, 'app/base.ts': '0\n' });
  for (const b of extra) { r.git('branch', b, main); }
  publish(r);
  let loaded: LoadedContract;
  try { loaded = loadContract(refReader(r.dir, main), main); }
  catch { loaded = null as unknown as LoadedContract; }
  return { r, key, other, main, loaded };
}

function publish(r: Repo): void {
  for (const b of r.git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean)) {
    r.git('update-ref', `refs/remotes/origin/${b}`, r.git('rev-parse', b));
  }
}

interface Forge { key?: Key, patchId?: string, digest?: string, depth?: 'none' | 'light' | 'standard' | 'deep', verdictBy?: string, after?: Record<string, string> }

function signEvidence(w: World, base: string, forge: Forge = {}): string {
  const { r } = w;
  const subject = r.git('rev-parse', 'HEAD');
  const payload = { schema: AGENTIC_SCHEMA, subject, patch_id: forge.patchId ?? patchId(r.dir, base, subject), depth: forge.depth ?? ('light' as const), contract_digest: forge.digest ?? w.loaded.digest, checks: [{ id: 'screens', verdict: 'pass', verdict_by: forge.verdictBy ?? 'tester', env: 'local', artifacts: [{ path: 'a.png', sha256: 'x', bytes: 1 }] }] };
  const msg = join(r.dir, '..', 'EVMSG');
  writeFileSync(msg, evidenceMessage(payload, 'primary', 'tester'));
  r.git('-c', 'gpg.format=ssh', '-c', `user.signingkey=${(forge.key ?? w.key).priv}`, 'commit', '-q', '--allow-empty', '-S', '-F', msg);
  return r.git('rev-parse', 'HEAD');
}

function pr(w: World, into: string, name: string, files: Record<string, string>, opts: { evidence?: boolean, forge?: Forge } = {}): string {
  const { r } = w;
  r.git('checkout', '-q', into);
  const base = r.git('rev-parse', 'HEAD');
  r.git('checkout', '-q', '-b', name);
  r.commit(`feat: ${name}\n\nSession: author`, files);
  if (opts.evidence !== false) { signEvidence(w, base, opts.forge); }
  if (opts.forge?.after) { r.commit(`fix: ${name} after attest\n\nSession: author`, opts.forge.after); }
  r.git('checkout', '-q', into);
  r.git('merge', '-q', '--no-ff', '--no-edit', '-m', `Merge pull request from ${name}`, name);
  return r.git('rev-parse', 'HEAD');
}

function directPush(w: World, onto: string, files: Record<string, string>): string {
  const { r } = w;
  r.git('checkout', '-q', onto);
  const base = r.git('rev-parse', 'HEAD');
  r.commit('feat: direct\n\nSession: author', files);
  return signEvidence(w, base);
}

function input(w: World, over: Partial<PromoteInput> = {}): PromoteInput {
  publish(w.r);
  const at = over.contractAt ?? w.main;
  return { cwd: w.r.dir, source: 'staging', target: 'main', candidate: w.r.git('rev-parse', 'staging'), targetTip: w.r.git('rev-parse', 'main'), loaded: w.loaded, contractAt: at, allowedSigners: signersAt(w.r.dir, at), ...over };
}

function threePrs(w: World, forged: Forge | null = null, evidence = true): string[] {
  return [
    pr(w, 'staging', 'one', { 'app/one.ts': '1\n' }),
    pr(w, 'staging', 'two', { 'app/two.ts': '2\n' }, { forge: forged ?? undefined, evidence }),
    pr(w, 'staging', 'three', { 'app/three.ts': '3\n' }),
  ];
}

describe('verify --promote: composed evidence over a promotion range', () => {
  test('three merged PRs, each with its own signed evidence, verify', () => {
    const w = world();
    const merges = threePrs(w);
    const v = verifyPromotion(input(w));
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.hops.map(h => [h.sha, h.kind, h.ok])).toEqual(merges.map(m => [m, 'pr', true]));
  });

  test.each([
    ['a signer the base does not list', (w: World): Forge => ({ key: w.other }), /signature is invalid/],
    ['a patch id that is not the diff', (): Forge => ({ patchId: 'f'.repeat(40) }), /patch id/],
    ['another contract', (): Forge => ({ digest: `sha256:${'0'.repeat(64)}` }), /attested against contract/],
    ['evidence for a different diff (a commit after attest)', (): Forge => ({ after: { 'app/two.ts': 'changed\n' } }), /patch id/],
  ] as const)('a forged hop is refused and named: %s', (_name, forge, why) => {
    const w = world();
    const merges = threePrs(w, forge(w));
    const v = verifyPromotion(input(w));
    expect(v.ok).toBe(false);
    const bad = v.hops.filter(h => !h.ok);
    expect(bad.map(h => h.sha)).toEqual([merges[1]]);
    expect(v.problems.some(p => p.includes(merges[1].slice(0, 12)) && why.test(p))).toBe(true);
  });

  test('a hop with no evidence is refused and named', () => {
    const w = world();
    const merges = threePrs(w, null, false);
    const v = verifyPromotion(input(w));
    expect(v.ok).toBe(false);
    expect(v.hops.filter(h => !h.ok).map(h => h.sha)).toEqual([merges[1]]);
    expect(v.problems.join('\n')).toContain('no evidence commit');
  });

  test('a docs-only hop needs no evidence, as on its own PR', () => {
    const w = world();
    pr(w, 'staging', 'docs', { 'docs/a.md': 'x\n' }, { evidence: false });
    expect(verifyPromotion(input(w)).ok).toBe(true);
  });

  test('a direct push inside the range is refused where the source policy forbids it, even with evidence', () => {
    const w = world();
    pr(w, 'staging', 'one', { 'app/one.ts': '1\n' });
    const ev = directPush(w, 'staging', { 'app/direct.ts': '1\n' });
    const v = verifyPromotion(input(w));
    expect(v.ok).toBe(false);
    expect(v.problems.some(p => p.includes(ev.slice(0, 12)) && p.includes('forbidden'))).toBe(true);
  });

  test('a direct push with its own evidence verifies where the source policy is evidence', () => {
    const w = world(S1_PUSH);
    pr(w, 'staging', 'one', { 'app/one.ts': '1\n' });
    directPush(w, 'staging', { 'app/direct.ts': '1\n' });
    const v = verifyPromotion(input(w));
    expect(v.problems).toEqual([]);
    expect(v.hops.map(h => h.kind)).toEqual(['pr', 'direct']);
  });

  test('a direct push with no evidence is refused even where the policy is evidence', () => {
    const w = world(S1_PUSH);
    w.r.git('checkout', '-q', 'staging');
    w.r.commit('feat: sneak\n\nSession: author', { 'app/sneak.ts': '1\n' });
    expect(verifyPromotion(input(w)).ok).toBe(false);
  });

  test('a merge commit that adds content of its own (an evil merge) is refused', () => {
    const w = world();
    pr(w, 'staging', 'one', { 'app/one.ts': '1\n' });
    w.r.write('app/evil.ts', 'x\n');
    w.r.git('add', '-A');
    w.r.git('commit', '-q', '--amend', '--no-edit');
    const m = w.r.git('rev-parse', 'HEAD');
    const v = verifyPromotion(input(w));
    expect(v.ok).toBe(false);
    expect(v.problems.some(p => p.includes(m.slice(0, 12)) && p.includes('beyond'))).toBe(true);
  });

  test('the range bound: more hops than the cap are refused', () => {
    const w = world();
    threePrs(w);
    const v = verifyPromotion(input(w, { limits: { hops: 2 } }));
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('cap');
  });

  test('the range bound: more commits than the cap are refused', () => {
    const w = world();
    threePrs(w);
    expect(verifyPromotion(input(w, { limits: { commits: 3 } })).ok).toBe(false);
  });

  test('the range bound: a target tip that is not an ancestor of the candidate is refused', () => {
    const w = world(S1_PUSH);
    pr(w, 'staging', 'one', { 'app/one.ts': '1\n' });
    w.r.git('checkout', '-q', 'main');
    w.r.commit('fix: hotfix on main\n\nSession: author', { 'app/hot.ts': '1\n' });
    const v = verifyPromotion(input(w));
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('back-merge');
  });

  test('a clean back-merge of the target into the source brings nothing unverified', () => {
    const w = world();
    pr(w, 'staging', 'one', { 'app/one.ts': '1\n' });
    w.r.git('checkout', '-q', 'main');
    w.r.commit('fix: hotfix on main\n\nSession: author', { 'app/hot.ts': '1\n' });
    w.r.git('checkout', '-q', 'staging');
    w.r.git('merge', '-q', '--no-ff', '--no-edit', '-m', 'Merge main into staging', 'main');
    const v = verifyPromotion(input(w));
    expect(v.problems).toEqual([]);
    expect(v.hops.map(h => h.kind)).toEqual(['pr', 'back-merge']);
  });

  test('an empty range verifies with nothing to promote', () => {
    const w = world();
    const v = verifyPromotion(input(w));
    expect(v).toMatchObject({ ok: true, empty: true, hops: [] });
  });

  test('a source that does not feed the target is refused', () => {
    const w = world();
    expect(verifyPromotion(input(w, { source: 'main', target: 'staging' })).problems.join('\n')).toContain('not in the feeds chain');
    const c = world(chain('merge-commit'), ['staging', 'dev']);
    const v = verifyPromotion(input(c, { source: 'dev', target: 'main', candidate: c.r.git('rev-parse', 'dev') }));
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('dev does not feed main');
  });

  test('a target not in the chain is refused', () => {
    const w = world();
    const v = verifyPromotion(input(w, { target: 'release' }));
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('not in the feeds chain');
  });

  test('a contract commit inside the promoted range is refused: the candidate never judges itself', () => {
    const w = world();
    pr(w, 'staging', 'one', { 'app/one.ts': '1\n' });
    const tip = w.r.git('rev-parse', 'staging');
    const v = verifyPromotion(input(w, { contractAt: tip, loaded: loadContract(refReader(w.r.dir, tip), tip) }));
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('inside the promoted range');
  });

  test('a contract commit that descends from the range (a newer source tip) is refused too', () => {
    const w = world();
    pr(w, 'staging', 'one', { 'app/one.ts': '1\n' });
    const candidate = w.r.git('rev-parse', 'staging');
    pr(w, 'staging', 'two', { 'app/two.ts': '2\n' });
    const tip = w.r.git('rev-parse', 'staging');
    const v = verifyPromotion(input(w, { candidate, contractAt: tip, loaded: loadContract(refReader(w.r.dir, tip), tip) }));
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('inside the promoted range');
  });

  test('a project with no map has no promotion chain', () => {
    const w = world(NO_MAP);
    expect(verifyPromotion(input(w))).toMatchObject({ ok: false, noMap: true });
  });

  test('a contract-change hop with separate-tester evidence and a follow-up hop attested against the new contract promote cleanly', () => {
    const w = world();
    const v2 = EVIDENCE.replace('where: [pre-push, ci] }', 'where: [pre-push, ci] }\n    - { id: fmt, cmd: \'true\', where: [ci] }');
    const hop1 = pr(w, 'staging', 'contract-v2', { '.agents/project.yaml': yaml(S1, v2) }, { forge: { depth: 'standard' } });
    const d2 = loadContract(refReader(w.r.dir, hop1), hop1).digest;
    expect(d2).not.toBe(w.loaded.digest);
    const hop2 = pr(w, 'staging', 'after-contract', { 'app/after.ts': '1\n' }, { forge: { digest: d2 } });
    const v = verifyPromotion(input(w));
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.hops.map(h => [h.sha, h.ok])).toEqual([[hop1, true], [hop2, true]]);
  });

  test('an unverified contract-weakening hop fails both itself and any subsequent unattested hop', () => {
    const w = world();
    const weakened = EVIDENCE.replace('depth: light }', 'depth: none }');
    const hop1 = pr(w, 'staging', 'weaken', { '.agents/project.yaml': yaml(S1, weakened) }, { forge: { depth: 'standard', verdictBy: 'author' } });
    const hop2 = pr(w, 'staging', 'sneak', { 'app/sneak.ts': '1\n' }, { evidence: false });
    const v = verifyPromotion(input(w));
    expect(v.ok).toBe(false);
    expect(v.hops.map(h => [h.sha, h.ok])).toEqual([[hop1, false], [hop2, false]]);
  });
});

describe('verify --promote: promote_method of a lower hop', () => {
  function devChain(method: string): World {
    const w = world(chain(method), ['staging', 'dev']);
    pr(w, 'dev', 'one', { 'app/one.ts': '1\n' });
    pr(w, 'dev', 'two', { 'app/two.ts': '2\n' });
    return w;
  }

  test('merge-commit: a promotion merge of dev into staging composes the dev hops', () => {
    const w = devChain('merge-commit');
    publish(w.r);
    w.r.git('checkout', '-q', 'staging');
    w.r.git('merge', '-q', '--no-ff', '--no-edit', '-m', 'Merge promotion dev into staging', 'dev');
    const v = verifyPromotion(input(w));
    expect(v.problems).toEqual([]);
    expect(v.hops.map(h => [h.kind, h.branch])).toEqual([['pr', 'dev'], ['pr', 'dev'], ['promotion', 'staging']]);
  });

  test('ff-only: staging fast-forwarded to dev verifies the dev hops inline', () => {
    const w = devChain('ff-only');
    w.r.git('checkout', '-q', 'staging');
    w.r.git('merge', '-q', '--ff-only', 'dev');
    const v = verifyPromotion(input(w));
    expect(v.problems).toEqual([]);
    expect(v.hops.map(h => h.kind)).toEqual(['pr', 'pr']);
  });

  test('ff-only declared but a merge commit of dev landed: refused and named', () => {
    const w = devChain('ff-only');
    publish(w.r);
    w.r.git('checkout', '-q', 'staging');
    w.r.git('merge', '-q', '--no-ff', '--no-edit', '-m', 'Merge dev into staging', 'dev');
    const m = w.r.git('rev-parse', 'HEAD');
    const v = verifyPromotion(input(w));
    expect(v.ok).toBe(false);
    expect(v.problems.some(p => p.includes(m.slice(0, 12)) && p.includes('ff-only'))).toBe(true);
  });

  test('merge-commit: a forged hop deep in dev is named through the promotion merge', () => {
    const w = world(chain('merge-commit'), ['staging', 'dev']);
    pr(w, 'dev', 'one', { 'app/one.ts': '1\n' });
    const bad = pr(w, 'dev', 'two', { 'app/two.ts': '2\n' }, { forge: { key: w.other } });
    publish(w.r);
    w.r.git('checkout', '-q', 'staging');
    w.r.git('merge', '-q', '--no-ff', '--no-edit', '-m', 'Merge promotion dev into staging', 'dev');
    const promotion = w.r.git('rev-parse', 'HEAD');
    const v = verifyPromotion(input(w));
    expect(v.ok).toBe(false);
    expect(v.hops.filter(h => !h.ok).map(h => h.sha)).toEqual([bad, promotion]);
    expect(v.problems[0]).toContain(bad.slice(0, 12));
  });
});

describe('edd verify --promote (command)', () => {
  function run(cwd: string, args: string[]): { code: number, out: string } {
    const p = Bun.spawnSync(['bun', EDD, ...args], { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}${p.stderr.toString()}` };
  }
  function origin(w: World): void {
    publish(w.r);
    w.r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  }

  test('exit 0 on a verified range, 1 on a forged hop that it names', () => {
    const w = world();
    threePrs(w);
    origin(w);
    const ok = run(w.r.dir, ['verify', '--promote', 'staging', 'main']);
    expect(ok.out).toContain('PASS');
    expect(ok.code).toBe(0);
    const bad = pr(w, 'staging', 'four', { 'app/four.ts': '4\n' }, { forge: { key: w.other } });
    origin(w);
    const no = run(w.r.dir, ['verify', '--promote', 'staging', 'main']);
    expect(no.code).toBe(1);
    expect(no.out).toContain(bad.slice(0, 12));
  });

  test('the contract comes from the default branch, never from the candidate', () => {
    const w = world();
    w.r.git('checkout', '-q', 'staging');
    w.r.commit('chore: loosen\n\nSession: author', { '.agents/project.yaml': yaml(S1_PUSH, EVIDENCE.replace('depth: light }', 'depth: none }')), 'app/x.ts': '1\n' });
    origin(w);
    const res = run(w.r.dir, ['verify', '--promote', 'staging', 'main']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('forbidden');
  });

  test('a default branch whose tip is the candidate is refused', () => {
    const w = world();
    pr(w, 'staging', 'one', { 'app/one.ts': '1\n' });
    publish(w.r);
    w.r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/staging');
    const res = run(w.r.dir, ['verify', '--promote', 'staging', 'main']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('inside the promoted range');
  });

  test('a default branch the contract does not protect supplies no contract: refused', () => {
    const w = world();
    threePrs(w);
    w.r.git('branch', 'other', w.main);
    publish(w.r);
    w.r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/other');
    const res = run(w.r.dir, ['verify', '--promote', 'staging', 'main']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('origin/other');
    expect(res.out).toContain('not a protected branch');
  });

  test('an invalid map fails closed with a contract error', () => {
    const w = world(S1.replace('feeds: main', 'feeds: nowhere'));
    origin(w);
    const res = run(w.r.dir, ['verify', '--promote', 'staging', 'main']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('contract at');
  });

  test('a project with no map: the command says so and exits 2', () => {
    const w = world(NO_MAP);
    origin(w);
    const res = run(w.r.dir, ['verify', '--promote', 'staging', 'main']);
    expect(res.code).toBe(2);
    expect(res.out).toContain('no git_strategy.branch_policy');
  });

  test('missing arguments are a usage error', () => {
    const w = world();
    origin(w);
    expect(run(w.r.dir, ['verify', '--promote', 'staging']).code).toBe(1);
  });
});

describe('edd verify --ci on a promotion (verified per hop)', () => {
  const MAIN_PUSH = S1.replace('main: { feeds: null }', 'main: { feeds: null, direct_push_to_protected: evidence }');
  function ci(w: World, name: string, event: unknown): { code: number, out: string } {
    publish(w.r);
    const path = join(w.r.dir, '..', 'event.json');
    writeFileSync(path, JSON.stringify(event));
    const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci'], { cwd: w.r.dir, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: path, GITHUB_SHA: w.main, GH_TOKEN: '', GH_HOST: 'github.invalid', GITHUB_STEP_SUMMARY: '' } });
    return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}${p.stderr.toString()}` };
  }
  function prEvent(w: World, head: { sha?: string, ref?: string, repo?: string } = {}): { code: number, out: string } {
    const sha = head.sha ?? w.r.git('rev-parse', 'staging');
    return ci(w, 'pull_request_target', { pull_request: { number: 4, title: 'chore: promote staging', body: '', assignees: [], base: { sha: w.main, ref: 'main', repo: { full_name: 'o/r' } }, head: { sha, ref: head.ref ?? 'staging', repo: { full_name: head.repo ?? 'o/r' } } }, repository: { full_name: 'o/r' } });
  }
  function pushMerge(w: World): { code: number, out: string, merge: string } {
    w.r.git('checkout', '-q', 'main');
    w.r.git('merge', '-q', '--no-ff', '--no-edit', '-m', 'Merge staging into main', 'staging');
    const merge = w.r.git('rev-parse', 'HEAD');
    return { ...ci(w, 'push', { before: w.main, after: merge, ref: 'refs/heads/main', repository: { full_name: 'o/r', default_branch: 'main' } }), merge };
  }

  test('one attested hop passes', () => {
    const w = world();
    pr(w, 'staging', 'one', { 'app/one.ts': '1\n' });
    const res = prEvent(w);
    expect(res.out).toContain('verified per hop (1 hop(s))');
    expect(res.out).toContain('edd verify --ci: PASS');
    expect(res.code).toBe(0);
  });

  test('two hops, one at depth none and one attested, pass', () => {
    const w = world();
    pr(w, 'staging', 'docs', { 'docs/a.md': '1\n' }, { evidence: false });
    pr(w, 'staging', 'app', { 'app/one.ts': '1\n' });
    const res = prEvent(w);
    expect(res.out).toContain('verified per hop (2 hop(s))');
    expect(res.code).toBe(0);
  });

  test('several attested hops pass, where the single-change comparison refused them', () => {
    const w = world();
    threePrs(w);
    const res = prEvent(w);
    expect(res.out).toContain('verified per hop (3 hop(s))');
    expect(res.code).toBe(0);
  });

  test('a hop whose diff changed after attest fails and is named', () => {
    const w = world();
    const merges = threePrs(w, { after: { 'app/two.ts': 'changed\n' } });
    const res = prEvent(w);
    expect(res.code).toBe(1);
    expect(res.out).toContain('edd verify --ci: FAIL');
    expect(res.out).toMatch(new RegExp(`hop ${merges[1].slice(0, 12)} .*patch id`));
  });

  test('a depth light hop with no attest fails', () => {
    const w = world();
    pr(w, 'staging', 'one', { 'app/one.ts': '1\n' });
    const bare = pr(w, 'staging', 'two', { 'app/two.ts': '2\n' }, { evidence: false });
    const res = prEvent(w);
    expect(res.code).toBe(1);
    expect(res.out).toContain(`hop ${bare.slice(0, 12)}`);
    expect(res.out).toContain('no evidence commit');
  });

  test('an empty promotion range is not a pass', () => {
    const w = world();
    const res = prEvent(w, { sha: w.main });
    expect(res.code).toBe(1);
    expect(res.out).toContain('the promotion range is empty');
  });

  test('a fork whose head ref is named like the integration branch takes the single-change path', () => {
    const w = world();
    threePrs(w);
    const res = prEvent(w, { repo: 'fork/r' });
    expect(res.out).not.toContain('promotion');
    expect(res.out).toContain('re-attest');
    expect(res.code).toBe(1);
  });

  test('a pull request from another branch into production keeps the single-change path', () => {
    const w = world();
    w.r.git('checkout', '-q', '-b', 'feat/x', w.main);
    w.r.commit('feat: x\n\nSession: author', { 'app/x.ts': '1\n' });
    const head = signEvidence(w, w.main);
    const res = prEvent(w, { sha: head, ref: 'feat/x' });
    expect(res.out).not.toContain('promotion');
    expect(res.out).toContain('edd verify --ci: PASS');
    expect(res.code).toBe(0);
  });

  test('push side: the merge that lands a promotion on production passes per hop', () => {
    const w = world(MAIN_PUSH);
    threePrs(w);
    const res = pushMerge(w);
    expect(res.out).toContain('verified per hop (3 hop(s))');
    expect(res.out).toContain(`edd verify --ci: PASS ${res.merge.slice(0, 12)}`);
    expect(res.code).toBe(0);
  });

  test('push side: a tampered hop fails', () => {
    const w = world(MAIN_PUSH);
    const merges = threePrs(w, { key: w.other });
    const res = pushMerge(w);
    expect(res.code).toBe(1);
    expect(res.out).toContain('edd verify --ci: FAIL');
    expect(res.out).toContain(`hop ${merges[1].slice(0, 12)}`);
  });

  test('a promotion containing a contract-change hop and a follow-up hop passes on both PR and push', () => {
    const w = world(MAIN_PUSH);
    const v2 = EVIDENCE.replace('where: [pre-push, ci] }', 'where: [pre-push, ci] }\n    - { id: fmt, cmd: \'true\', where: [ci] }');
    const hop1 = pr(w, 'staging', 'contract-v2', { '.agents/project.yaml': yaml(MAIN_PUSH, v2) }, { forge: { depth: 'standard' } });
    const d2 = loadContract(refReader(w.r.dir, hop1), hop1).digest;
    pr(w, 'staging', 'after-contract', { 'app/after.ts': '1\n' }, { forge: { digest: d2 } });
    const onPr = prEvent(w);
    expect(onPr.out).toContain('verified per hop (2 hop(s))');
    expect(onPr.out).toContain('edd verify --ci: PASS');
    expect(onPr.code).toBe(0);
    const onPush = pushMerge(w);
    expect(onPush.out).toContain('verified per hop (2 hop(s))');
    expect(onPush.out).toContain('edd verify --ci: PASS');
    expect(onPush.code).toBe(0);
  });
});

const JUDGE_APP = 4242;

interface Judged { app?: number, conclusion?: string, status?: string, patch?: string, digest?: string, id?: number, name?: string, baseRef?: string }

function judgeRun(w: World, merge: string, over: Judged = {}): ListedCheckRun {
  const [p1, p2] = w.r.git('rev-list', '--parents', '-n', '1', merge).split(/\s+/).slice(1);
  const summary = [`Result: PASS for ${p2}`, '', `- base: ${p1}`, `- base ref: ${over.baseRef ?? 'staging'}`, `- patch id: ${over.patch ?? patchId(w.r.dir, p1, p2)}`, `- contract: ${over.digest ?? w.loaded.digest} read from main tip ${p1}`].join('\n');
  return { id: over.id ?? 10, name: over.name ?? 'edd/evidence', app: { id: over.app ?? JUDGE_APP, slug: 'upex-edd-judge' }, status: over.status ?? 'completed', conclusion: over.conclusion ?? 'success', output: { title: 'PASS', summary, text: '' } };
}

function headOf(w: World, merge: string): string {
  return w.r.git('rev-list', '--parents', '-n', '1', merge).split(/\s+/)[2];
}

function judged(w: World, merge: string, runs: ListedCheckRun[] | null): Partial<PromoteInput> {
  const head = headOf(w, merge);
  return { judgeApp: JUDGE_APP, judgeChecks: sha => (sha === head ? runs : []) };
}

describe('verify --promote: a hop judged in CI counts through the judge app\'s check run', () => {
  test('mixed hops: an old evidence commit, a hop judged by the app, and another evidence commit verify', () => {
    const w = world();
    const merges = threePrs(w, null, false);
    const v = verifyPromotion(input(w, judged(w, merges[1], [judgeRun(w, merges[1], { id: 77 })])));
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.hops.map(h => [h.sha, h.ok, h.evidenceCommit !== null, h.checkRun ?? null])).toEqual([[merges[0], true, true, null], [merges[1], true, false, 77], [merges[2], true, true, null]]);
  });

  test.each([
    ['posted by another app', { app: 15368 }, /no edd\/evidence check run of the judge's app 4242/],
    ['a contract digest that is not the hop base\'s', { digest: `sha256:${'0'.repeat(64)}` }, /judged contract sha256:0+/],
    ['a patch id that is not the hop\'s diff', { patch: 'f'.repeat(40) }, /judged patch id f+/],
    ['a failed verdict', { conclusion: 'failure' }, /is failure, not success/],
    ['a check still in progress', { status: 'in_progress', conclusion: '' }, /is in_progress, not success/],
    ['a check of another name', { name: 'edd/evidence (push)' }, /no edd\/evidence check run/],
    ['judged for another base branch', { baseRef: 'main' }, /was judged for the base main, the hop merges into staging/],
  ] as const)('a hop with no evidence commit is refused when its check run is %s', (_name, over, why) => {
    const w = world();
    const merges = threePrs(w, null, false);
    const v = verifyPromotion(input(w, judged(w, merges[1], [judgeRun(w, merges[1], over)])));
    expect(v.ok).toBe(false);
    expect(v.hops.filter(h => !h.ok).map(h => h.sha)).toEqual([merges[1]]);
    const text = v.problems.join('\n');
    expect(text).toContain('no evidence commit');
    expect(why.test(text)).toBe(true);
  });

  test('a hop with neither an evidence commit nor a check run is refused', () => {
    const w = world();
    const merges = threePrs(w, null, false);
    const v = verifyPromotion(input(w, judged(w, merges[1], [])));
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('no edd/evidence check run of the judge\'s app 4242');
  });

  test('unreadable check runs or an unknown judge app fail closed', () => {
    const w = world();
    const merges = threePrs(w, null, false);
    expect(verifyPromotion(input(w, judged(w, merges[1], null))).problems.join('\n')).toContain('could not be read');
    const noApp = verifyPromotion(input(w, { ...judged(w, merges[1], [judgeRun(w, merges[1])]), judgeApp: null }));
    expect(noApp.ok).toBe(false);
    expect(noApp.problems.join('\n')).toContain('is unknown');
  });

  test('the latest check run of the app decides: a newer failure beats an older pass', () => {
    const w = world();
    const merges = threePrs(w, null, false);
    const runs = [judgeRun(w, merges[1], { id: 5 }), judgeRun(w, merges[1], { id: 9, conclusion: 'failure' })];
    expect(verifyPromotion(input(w, judged(w, merges[1], runs))).ok).toBe(false);
    expect(verifyPromotion(input(w, judged(w, merges[1], [...runs].reverse().map((r, i) => ({ ...r, id: i === 0 ? 5 : 9 }))))).ok).toBe(true);
  });

  test('judgedHop refuses a check run that names no base ref', () => {
    const w = world();
    const merges = threePrs(w, null, false);
    const run = judgeRun(w, merges[1]);
    const bare = { ...run, output: { ...run.output, summary: (run.output?.summary ?? '').replace(/^- base ref: .*\n/m, '') } };
    const v = verifyPromotion(input(w, judged(w, merges[1], [bare])));
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('was judged for the base none');
  });

  test('judgedHop refuses a hop whose patch id is not a sha', () => {
    expect(judgedHop([], JUDGE_APP, 'a'.repeat(40), 'staging', 'unknown', 'sha256:x')).toEqual({ problem: expect.stringContaining('patch id of the hop is unknown') });
  });
});
