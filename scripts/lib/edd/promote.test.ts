import type { LoadedContract } from './contract.ts';
import type { Repo } from './fixture.ts';
import type { PromoteInput } from './promote.ts';

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { AGENTIC_SCHEMA, evidenceMessage } from './attest.ts';
import { loadContract, refReader } from './contract.ts';
import { makeRepo } from './fixture.ts';
import { patchId } from './patch-id.ts';
import { verifyPromotion } from './promote.ts';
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

interface Forge { key?: Key, patchId?: string, digest?: string, after?: Record<string, string> }

function signEvidence(w: World, base: string, forge: Forge = {}): string {
  const { r } = w;
  const subject = r.git('rev-parse', 'HEAD');
  const payload = { schema: AGENTIC_SCHEMA, subject, patch_id: forge.patchId ?? patchId(r.dir, base, subject), depth: 'light' as const, contract_digest: forge.digest ?? w.loaded.digest, checks: [{ id: 'screens', verdict: 'pass', verdict_by: 'tester', env: 'local', artifacts: [{ path: 'a.png', sha256: 'x', bytes: 1 }] }] };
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
