import type { AttestedCheck } from './attest.ts';
import type { ProjectFacts } from './contract.ts';
import type { Repo } from './fixture.ts';

import type { EvidenceRecord } from './record.ts';

import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import { AGENTIC_SCHEMA, collectChecks, evidenceMessage, parseEvidenceMessage, readEvidenceMessage, testRunProblems } from './attest.ts';
import { reachedConfigs } from './configs.ts';
import { contractDigest, ContractError, gateKeysTouched, loadContract, PROJECT_YAML, pushPolicyOf, readProjectDoc, refReader, sha256, treeReader } from './contract.ts';
import { changeDepth, gatePathsTouched, globMatch, requiredAgentic, routedTestFiles } from './depth.ts';
import { makeRepo, projectYaml } from './fixture.ts';
import { git, primaryRoot } from './git.ts';
import { patchId } from './patch-id.ts';
import { pruneArtifacts, readRecord, renderMarkdown, writeRecord } from './record.ts';
import { authorSessions, changeDepthWithKeys, checkSignature, gateKeysChanged, reachedScripts, scriptRefs, verifyAgentic } from './verify.ts';

const repos: Repo[] = [];
function repo(): Repo {
  const r = makeRepo();
  repos.push(r);
  return r;
}
afterEach(() => {
  while (repos.length > 0) { repos.pop()?.cleanup(); }
});

const CONTRACT = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: screens, kind: screenshots, tool: playwright-cli, envs: [local, staging], min_depth: light }
    - { id: specs, kind: test-run, tool: playwright, envs: [staging], min_depth: standard }
  depth:
    default: none
    rules:
      - { paths: ['**/*.md'], depth: none }
      - { paths: ['app/**'], depth: light }
      - { paths: ['tests/**'], depth: standard }
      - { paths: ['tests/fixtures/**'], depth: deep }
  human:
    paths: ['.github/workflows/**', 'scripts/edd.ts']
    keys: [evidence, git_strategy.policy]
`;

const VALID = (): { signature: 'valid', signer: string } => ({ signature: 'valid', signer: 'SHA256:test' });

function attestCommit(r: Repo, base: string, opts: { depth: string, checks: AttestedCheck[], digest: string, session?: string }): string {
  const subject = r.git('rev-parse', 'HEAD');
  const msg = evidenceMessage({ schema: AGENTIC_SCHEMA, subject, patch_id: patchId(r.dir, base, subject), depth: opts.depth as 'light', contract_digest: opts.digest, checks: opts.checks }, 'primary', opts.session ?? 'tester-1');
  const file = join(r.dir, '..', 'MSG');
  writeFileSync(file, msg);
  r.git('commit', '-q', '--allow-empty', '-F', file);
  return r.git('rev-parse', 'HEAD');
}

const pass = (id: string, env: string, by = 'tester-1'): AttestedCheck => ({ id, verdict: 'pass', verdict_by: by, env, artifacts: [{ path: 'a.png', sha256: 'x', bytes: 1 }] });

function setup(): { r: Repo, base: string, digest: string } {
  const r = repo();
  const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(CONTRACT), 'README.md': 'x\n' });
  return { r, base, digest: loadContract(treeReader(r.dir), 'wt').digest };
}

describe('contract', () => {
  test('a missing evidence block falls back to the package.json keys that exist and depth none', () => {
    const r = repo();
    r.commit('chore: init', { '.agents/project.yaml': projectYaml(''), 'package.json': JSON.stringify({ scripts: { 'format:check': 'x', 'lint:check': 'y', 'test': 'playwright test' } }) });
    const c = loadContract(treeReader(r.dir), 'wt');
    expect(c.declared).toBe(false);
    expect(c.contract.static.map(s => [s.id, s.cmd])).toEqual([['format', 'bun run format:check'], ['lint', 'bun run lint:check']]);
    expect(c.contract.depth.default).toBe('none');
    expect(c.contract.human.paths).toContain('scripts/edd.ts');
  });

  test('fragments merge in include order, the project wins by id, a missing fragment only warns', () => {
    const r = repo();
    r.commit('chore: init', {
      '.agents/project.yaml': projectYaml(`evidence:
  include: [alpha, ghost]
  static:
    - { id: lint, cmd: project-lint, where: [pre-push] }
  agentic:
    - { id: screens, kind: screenshots, envs: [local], min_depth: light }
  depth:
    rules:
      - { paths: ['a/**'], depth: light }
`),
      '.agents/skills/alpha/evidence.yaml': `static:
  - { id: lint, cmd: fragment-lint, where: [ci] }
  - { id: extra, cmd: fragment-extra, where: [ci] }
depth:
  rules:
    - { paths: ['a/**'], depth: deep }
`,
    });
    const c = loadContract(treeReader(r.dir), 'wt');
    expect(c.contract.static).toEqual([{ id: 'lint', cmd: 'project-lint', where: ['pre-push'] }, { id: 'extra', cmd: 'fragment-extra', where: ['ci'] }]);
    expect(c.contract.depth.rules[0].depth).toBe('light');
    expect(c.warnings.join(' ')).toContain('ghost');
  });

  test('a depth above none that asks for no agentic check is a contract error', () => {
    const load = (evidence: string): (() => unknown) => () => loadContract(p => (p === PROJECT_YAML ? projectYaml(evidence) : null), 'x');
    const checks = '  agentic:\n    - { id: specs, kind: test-run, envs: [local], min_depth: standard, paths: [\'tests/**\'] }\n    - { id: screens, kind: screenshots, envs: [local], min_depth: light, paths: [\'app/**\'] }\n';
    expect(load(`evidence:\n${checks}  depth:\n    default: none\n    rules:\n      - { paths: ['tests/**', 'tests/fixtures/**'], depth: deep }\n      - { paths: ['app/**'], depth: light }\n      - { paths: ['docs/**'], depth: none }\n`)).not.toThrow();
    expect(load(`evidence:\n${checks}  depth:\n    default: none\n    rules:\n      - { paths: ['tests/**', 'api/**'], depth: standard }\n`)).toThrow('evidence.depth.rules[0] gives api/** depth standard');
    expect(load(`evidence:\n${checks}  depth:\n    default: none\n    rules:\n      - { paths: ['tests/**'], depth: light }\n`)).toThrow('gives tests/** depth light');
    expect(load('evidence:\n  agentic:\n    - { id: api, kind: test-run, envs: [local], min_depth: standard, paths: [\'api/*\'] }\n  depth:\n    default: none\n    rules:\n      - { paths: [\'api/**\'], depth: standard }\n')).toThrow('gives api/** depth standard');
    expect(load(`evidence:\n${checks}  depth:\n    default: standard\n`)).toThrow('evidence.depth.default is standard');
    expect(load('evidence:\n  agentic:\n    - { id: any, kind: exploratory, envs: [local], min_depth: light }\n  depth:\n    default: standard\n')).not.toThrow();
    expect(() => loadContract(() => null, 'no project.yaml')).not.toThrow();
  });

  test('an invalid entry is a contract error, never a silent skip', () => {
    const r = repo();
    r.commit('chore: init', { '.agents/project.yaml': projectYaml('evidence:\n  static:\n    - { id: lint }\n') });
    expect(() => loadContract(treeReader(r.dir), 'wt')).toThrow(ContractError);
  });

  test('the digest ignores key order', () => {
    const { contract } = loadContract((p: string) => (p === '.agents/project.yaml' ? projectYaml(CONTRACT) : null), 'x');
    const shuffled = JSON.parse(JSON.stringify({ record: contract.record, review: contract.review, human: contract.human, depth: contract.depth, agentic: contract.agentic, static: contract.static, include: contract.include }));
    expect(contractDigest(shuffled)).toBe(contractDigest(contract));
  });

  test('the contract is read from the base ref, not from the working tree the PR edits', () => {
    const { r, base, digest } = setup();
    r.commit('chore: weaken', { '.agents/project.yaml': projectYaml('evidence:\n  depth:\n    default: none\n') });
    const atBase = loadContract(refReader(r.dir, base), base);
    expect(atBase.digest).toBe(digest);
    expect(loadContract(treeReader(r.dir), 'wt').digest).not.toBe(digest);
  });

  test('a missing block, key, null or unknown value reads as forbidden; explicit values keep their meaning', () => {
    const facts = (yaml: string): string => loadContract(() => yaml, 'x').facts.policy;
    expect(facts('project:\n  x: 1\n')).toBe('forbidden');
    expect(facts(projectYaml('', 'null'))).toBe('forbidden');
    expect(facts(projectYaml('', 'typo'))).toBe('forbidden');
    for (const p of ['forbidden', 'confirm', 'allowed', 'evidence']) { expect(facts(projectYaml('', p))).toBe(p); }
  });

  test('facts give every protected branch its policy: the map entry over git_strategy.policy, the single policy when there is no map', () => {
    const at = (yaml: string): ProjectFacts => loadContract(() => yaml, 'x').facts;
    const s1 = (map: string, policy = 'forbidden'): string => projectYaml('', policy).replace('protected: [main]', `protected: [main, staging]${map}`);
    for (const p of ['evidence', 'forbidden', 'confirm', 'allowed', 'typo']) {
      const f = at(s1('', p));
      expect(Object.keys(f.policies)).toEqual(['main', 'staging']);
      for (const b of ['main', 'staging']) { expect(pushPolicyOf(f, b)).toBe(f.policy); }
      expect(pushPolicyOf(f, 'feat/x')).toBe(f.policy);
    }
    const own = at(readFileSync(join(import.meta.dir, '..', '..', '..', PROJECT_YAML), 'utf8'));
    for (const b of own.protected) { expect(pushPolicyOf(own, b)).toBe(own.policy); }
    const f = at(s1('\n  branch_policy:\n    staging: { feeds: main, promote: continuous }\n    main: { merge_mode: human-approves, require_pr_reviews: 1, direct_push_to_protected: evidence }'));
    expect(f.policies).toEqual({ main: { direct_push_to_protected: 'evidence', merge_mode: 'human-approves', require_pr_reviews: 1 }, staging: { direct_push_to_protected: 'forbidden', merge_mode: null, require_pr_reviews: null } });
    expect(f.policy).toBe('forbidden');
    expect(pushPolicyOf(f, 'constructor')).toBe('forbidden');
    expect(() => at(s1('\n  branch_policy:\n    main: { direct_push_to_protected: evidance }'))).toThrow(ContractError);
    const proto = at(projectYaml('', 'forbidden').replace('protected: [main]', 'protected: [main, __proto__]\n  branch_policy:\n    __proto__: { direct_push_to_protected: evidence }'));
    expect(pushPolicyOf(proto, '__proto__')).toBe('evidence');
  });

  test('gateKeysTouched names the gate keys whose value changed', () => {
    const before = readProjectDoc(() => projectYaml(CONTRACT));
    const after = readProjectDoc(() => projectYaml(CONTRACT, 'allowed'));
    expect(gateKeysTouched(before, after, ['evidence', 'git_strategy.policy'])).toEqual(['git_strategy.policy']);
  });
});

describe('depth', () => {
  const cfg = loadContract(() => projectYaml(CONTRACT), 'x').contract;

  test('each file takes its first matching rule and the change takes the max', () => {
    const d = changeDepth(['README.md', 'app/page.ts', 'tests/e2e/x.spec.ts'], cfg.depth);
    expect(d.depth).toBe('standard');
    expect(d.reasons).toEqual(['tests/e2e/x.spec.ts -> rule 3 (standard)']);
    expect(changeDepth(['tests/fixtures/f.ts'], cfg.depth).depth).toBe('standard');
    expect(changeDepth(['docs/x.md'], cfg.depth).depth).toBe('none');
  });

  test('--depth only raises', () => {
    expect(changeDepth(['app/x.ts'], cfg.depth, 'deep').depth).toBe('deep');
    expect(changeDepth(['tests/x.ts'], cfg.depth, 'light').depth).toBe('standard');
  });

  test('required agentic checks follow min_depth, none at depth none', () => {
    expect(requiredAgentic(cfg.agentic, 'none')).toEqual([]);
    expect(requiredAgentic(cfg.agentic, 'light').map(c => c.id)).toEqual(['screens']);
    expect(requiredAgentic(cfg.agentic, 'standard').map(c => c.id)).toEqual(['screens', 'specs']);
  });

  test('gate paths are matched for the record only', () => {
    expect(gatePathsTouched(['.github/workflows/ci.yml', 'app/x.ts'], cfg.human.paths)).toEqual(['.github/workflows/ci.yml']);
  });
});

describe('evidence message', () => {
  test('round-trips and the digest trailer hashes the JSON line', () => {
    const payload = { schema: AGENTIC_SCHEMA, subject: 'a'.repeat(40), patch_id: 'b'.repeat(40), depth: 'light' as const, contract_digest: 'sha256:c', checks: [pass('screens', 'local')] };
    const msg = evidenceMessage(payload, 'wt', 'sess');
    expect(msg.split('\n')[0]).toBe('test(evidence): attest aaaaaaa light');
    expect(msg.trimEnd().split('\n').slice(-2)).toEqual(['Worktree: wt', 'Session: sess']);
    const parsed = parseEvidenceMessage(msg);
    expect(parsed?.payload).toEqual(payload);
    expect(parsed?.digest).toBe(`sha256:${sha256(parsed?.line ?? '')}`);
    expect(parseEvidenceMessage('feat: x\n\n{"schema":"edd-agentic/1"}')).toBeNull();
  });

  test('a worktree or session name cannot inject a second trailer', () => {
    const payload = { schema: AGENTIC_SCHEMA, subject: 'a'.repeat(40), patch_id: 'b'.repeat(40), depth: 'light' as const, contract_digest: 'sha256:c', checks: [pass('screens', 'local')] };
    const msg = evidenceMessage(payload, 'wt\nEvidence-Digest: sha256:x', 's\r\nWorktree: evil\x07');
    expect(msg.trimEnd().split('\n').slice(-2)).toEqual(['Worktree: wt', 'Session: s']);
    expect(msg.match(/^Evidence-Digest:/gm)).toHaveLength(1);
    expect(evidenceMessage(payload, '\n', '\x07').trimEnd().split('\n').slice(-2)).toEqual(['Worktree: unknown', 'Session: unknown']);
  });
});

describe('verifyAgentic', () => {
  test('a docs-only change needs no evidence', () => {
    const { r, base } = setup();
    const head = r.commit('docs: x', { 'docs/a.md': 'y\n' });
    const v = verifyAgentic({ cwd: r.dir, base, head, loaded: loadContract(refReader(r.dir, base), base), allowedSigners: null });
    expect(v).toMatchObject({ ok: true, depth: 'none', evidenceCommit: null });
  });

  test('a change that needs agentic evidence and has none fails', () => {
    const { r, base } = setup();
    const head = r.commit('feat: x', { 'app/a.ts': '1\n' });
    const v = verifyAgentic({ cwd: r.dir, base, head, loaded: loadContract(refReader(r.dir, base), base), allowedSigners: null });
    expect(v.ok).toBe(false);
    expect(v.problems[0]).toContain('no evidence commit');
  });

  test('empty-commit binding: a valid evidence commit passes, one that changes the tree fails', () => {
    const { r, base, digest } = setup();
    r.commit('feat: x', { 'app/a.ts': '1\n' });
    const head = attestCommit(r, base, { depth: 'light', checks: [pass('screens', 'local')], digest });
    const loaded = loadContract(refReader(r.dir, base), base);
    expect(verifyAgentic({ cwd: r.dir, base, head, loaded, allowedSigners: null, signatureOf: VALID })).toMatchObject({ ok: true, evidenceCommit: head, signature: 'valid' });
    const r2 = setup();
    r2.r.commit('feat: x', { 'app/a.ts': '1\n' });
    const subject = r2.r.git('rev-parse', 'HEAD');
    const msg = evidenceMessage({ schema: AGENTIC_SCHEMA, subject, patch_id: patchId(r2.r.dir, r2.base, subject), depth: 'light', contract_digest: r2.digest, checks: [pass('screens', 'local')] }, 'primary', 'tester-1');
    r2.r.write('app/b.ts', 'smuggled\n');
    r2.r.git('add', '-A');
    writeFileSync(join(r2.r.dir, '..', 'MSG'), msg);
    r2.r.git('commit', '-q', '-F', join(r2.r.dir, '..', 'MSG'));
    const bad = verifyAgentic({ cwd: r2.r.dir, base: r2.base, head: r2.r.git('rev-parse', 'HEAD'), loaded: loadContract(refReader(r2.r.dir, r2.base), r2.base), allowedSigners: null, signatureOf: VALID });
    expect(bad.ok).toBe(false);
    expect(bad.problems.join(' ')).toContain('not empty');
  });

  test('patch-id carry-forward: a rebase onto a moved base keeps the evidence, a code change voids it', () => {
    const { r, base, digest } = setup();
    r.git('checkout', '-q', '-b', 'feat');
    r.commit('feat: x', { 'app/a.ts': '1\n' });
    attestCommit(r, base, { depth: 'light', checks: [pass('screens', 'local')], digest });
    r.git('checkout', '-q', 'main');
    const moved = r.commit('docs: unrelated', { 'docs/z.md': 'z\n' });
    r.git('checkout', '-q', 'feat');
    r.git('rebase', '-q', '--empty=keep', 'main');
    const head = r.git('rev-parse', 'HEAD');
    const loaded = loadContract(refReader(r.dir, moved), moved);
    const ok = verifyAgentic({ cwd: r.dir, base: moved, head, loaded, allowedSigners: null, signatureOf: VALID });
    expect(ok.problems).toEqual([]);
    expect(ok.ok).toBe(true);
    const parsed = parseEvidenceMessage(r.git('log', '-1', '--format=%B', head));
    expect(parsed?.subject).not.toBe(r.git('rev-parse', 'HEAD^'));
    r.commit('fix: later', { 'app/a.ts': '2\n' });
    const voided = verifyAgentic({ cwd: r.dir, base: moved, head: r.git('rev-parse', 'HEAD'), loaded, allowedSigners: null, signatureOf: VALID });
    expect(voided.ok).toBe(false);
    expect(voided.problems.join(' ')).toContain('patch id');
  });

  test('evidence attested against another contract than the base one fails', () => {
    const { r, base } = setup();
    r.commit('feat: x', { 'app/a.ts': '1\n' });
    const head = attestCommit(r, base, { depth: 'light', checks: [pass('screens', 'local')], digest: 'sha256:weaker' });
    const v = verifyAgentic({ cwd: r.dir, base, head, loaded: loadContract(refReader(r.dir, base), base), allowedSigners: null, signatureOf: VALID });
    expect(v.problems.join(' ')).toContain('re-attest');
  });

  test('the attested depth must cover the recomputed depth (depth max)', () => {
    const { r, base, digest } = setup();
    r.commit('test: x', { 'app/a.ts': '1\n', 'tests/x.spec.ts': '1\n' });
    const head = attestCommit(r, base, { depth: 'light', checks: [pass('screens', 'local'), pass('specs', 'staging')], digest });
    const v = verifyAgentic({ cwd: r.dir, base, head, loaded: loadContract(refReader(r.dir, base), base), allowedSigners: null, signatureOf: VALID });
    expect(v.depth).toBe('standard');
    expect(v.problems.join(' ')).toContain('attested depth light is below the change\'s depth standard');
  });

  test('author == tester is rejected at standard, allowed at light', () => {
    const { r, base, digest } = setup();
    r.git('commit', '-q', '--allow-empty', '-m', 'chore: noop\n\nWorktree: primary\nSession: author-7');
    r.commit('test: x\n\nWorktree: primary\nSession: author-7', { 'tests/x.spec.ts': '1\n' });
    const head = attestCommit(r, base, { depth: 'standard', checks: [pass('screens', 'local', 'author-7'), pass('specs', 'staging', 'tester-2')], digest });
    const v = verifyAgentic({ cwd: r.dir, base, head, loaded: loadContract(refReader(r.dir, base), base), allowedSigners: null, signatureOf: VALID });
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain('is the author session author-7');
    const l = setup();
    l.r.commit('feat: x\n\nSession: author-7', { 'app/a.ts': '1\n' });
    const lh = attestCommit(l.r, l.base, { depth: 'light', checks: [pass('screens', 'local', 'author-7')], digest: l.digest });
    expect(verifyAgentic({ cwd: l.r.dir, base: l.base, head: lh, loaded: loadContract(refReader(l.r.dir, l.base), l.base), allowedSigners: null, signatureOf: VALID }).ok).toBe(true);
  });

  test('at standard a code commit without a Session trailer cannot prove the tester differs', () => {
    const { r, base, digest } = setup();
    r.commit('test: x', { 'tests/x.spec.ts': '1\n' });
    const head = attestCommit(r, base, { depth: 'standard', checks: [pass('screens', 'local'), pass('specs', 'staging')], digest });
    const v = verifyAgentic({ cwd: r.dir, base, head, loaded: loadContract(refReader(r.dir, base), base), allowedSigners: null, signatureOf: VALID });
    expect(v.problems.join(' ')).toContain('has no Session trailer');
  });

  test('a GitHub merge commit with no trailer is not an unlabeled author, its ticket commits still count', () => {
    const { r, base } = setup();
    r.git('checkout', '-q', '-b', 'ticket');
    r.commit('test: ticket\n\nWorktree: primary\nSession: author-7', { 'tests/x.spec.ts': '1\n' });
    r.git('checkout', '-q', 'main');
    r.git('merge', '--no-ff', '-q', '-m', 'Merge pull request #1 from x/ticket', 'ticket');
    const a = authorSessions(r.dir, base, 'HEAD');
    expect(a.unlabeled).toEqual([]);
    expect(a.sessions).toEqual(['author-7']);
  });

  test('a merge of a ticket with an unlabeled commit still reports that commit', () => {
    const { r, base } = setup();
    r.git('checkout', '-q', '-b', 'ticket');
    const bare = r.commit('test: ticket', { 'tests/x.spec.ts': '1\n' });
    r.git('checkout', '-q', 'main');
    r.git('merge', '--no-ff', '-q', '-m', 'Merge pull request #1 from x/ticket', 'ticket');
    expect(authorSessions(r.dir, base, 'HEAD').unlabeled).toEqual([bare]);
  });

  test('a clean merge of main into the ticket branch with no trailer is skipped', () => {
    const { r, base } = setup();
    r.git('checkout', '-q', '-b', 'ticket');
    r.commit('test: ticket\n\nWorktree: primary\nSession: author-7', { 'tests/x.spec.ts': '1\n' });
    r.git('checkout', '-q', 'main');
    r.commit('feat: other\n\nWorktree: primary\nSession: author-8', { 'src/y.ts': '1\n' });
    r.git('checkout', '-q', 'ticket');
    r.git('merge', '--no-ff', '-q', '-m', 'Merge main into ticket', 'main');
    expect(authorSessions(r.dir, base, 'HEAD').unlabeled).toEqual([]);
  });

  test('a merge with no trailer that resolves a conflict with new code is an unlabeled code commit', () => {
    const { r, base } = setup();
    r.git('checkout', '-q', '-b', 'ticket');
    r.commit('test: ticket\n\nWorktree: primary\nSession: author-7', { 'tests/x.spec.ts': 'ticket\n' });
    r.git('checkout', '-q', 'main');
    r.commit('test: main\n\nWorktree: primary\nSession: author-8', { 'tests/x.spec.ts': 'main\n' });
    r.git('checkout', '-q', 'ticket');
    expect(git(r.dir, ['merge', '--no-ff', '-q', 'main']).code).not.toBe(0);
    const evil = r.commit('Merge main into ticket', { 'tests/x.spec.ts': 'resolved with new code\n' });
    expect(authorSessions(r.dir, base, 'HEAD').unlabeled).toEqual([evil]);
  });

  test('an octopus merge with no trailer is never treated as clean', () => {
    const { r, base } = setup();
    for (const b of ['one', 'two']) {
      r.git('checkout', '-q', '-b', b, base);
      r.commit(`test: ${b}\n\nWorktree: primary\nSession: author-7`, { [`tests/${b}.spec.ts`]: '1\n' });
    }
    r.git('checkout', '-q', 'main');
    r.git('merge', '--no-ff', '-q', '-m', 'Merge one and two', 'one', 'two');
    expect(authorSessions(r.dir, base, 'HEAD').unlabeled).toEqual([r.git('rev-parse', 'HEAD')]);
  });

  test('a merge whose only trailer is Session: unknown counts as no trailer', () => {
    const { r, base } = setup();
    r.git('checkout', '-q', '-b', 'ticket');
    r.commit('test: ticket\n\nWorktree: primary\nSession: author-7', { 'tests/x.spec.ts': '1\n' });
    r.git('checkout', '-q', 'main');
    r.git('merge', '--no-ff', '-q', '-m', 'Merge ticket\n\nSession: unknown', 'ticket');
    expect(authorSessions(r.dir, base, 'HEAD').unlabeled).toEqual([]);
    r.git('checkout', '-q', '-b', 'more', base);
    r.commit('test: more\n\nWorktree: primary\nSession: author-7', { 'tests/z.spec.ts': '1\n' });
    r.git('checkout', '-q', 'main');
    r.git('merge', '--no-ff', '--no-commit', '-q', 'more');
    const evil = r.commit('Merge more\n\nSession: unknown', { 'src/extra.ts': 'x\n' });
    expect(authorSessions(r.dir, base, 'HEAD').unlabeled).toEqual([evil]);
  });

  test('a tester label that contains the author label is another session', () => {
    const { r, base, digest } = setup();
    r.commit('test: x\n\nSession: author-7', { 'tests/x.spec.ts': '1\n' });
    const head = attestCommit(r, base, { depth: 'standard', checks: [pass('screens', 'local', 'author-7/tester'), pass('specs', 'staging', 'author-7/tester')], digest });
    expect(verifyAgentic({ cwd: r.dir, base, head, loaded: loadContract(refReader(r.dir, base), base), allowedSigners: null, signatureOf: VALID }).ok).toBe(true);
  });

  test('a whitespace-only change after attest voids the evidence (patch-id --verbatim)', () => {
    const { r, base, digest } = setup();
    r.commit('feat: x', { 'app/a.py': 'if ok:\n    go()\n' });
    attestCommit(r, base, { depth: 'light', checks: [pass('screens', 'local')], digest });
    const head = r.commit('style: dedent', { 'app/a.py': 'if ok:\n  pass\ngo()\n'.replace('  pass\n', '    pass\n') });
    const v = verifyAgentic({ cwd: r.dir, base, head, loaded: loadContract(refReader(r.dir, base), base), allowedSigners: null, signatureOf: VALID });
    expect(v.problems.join(' ')).toContain('patch id');
    const ws = setup();
    ws.r.commit('feat: x', { 'app/b.py': 'a = 1\n' });
    attestCommit(ws.r, ws.base, { depth: 'light', checks: [pass('screens', 'local')], digest: ws.digest });
    const wsHead = ws.r.commit('style: spaces', { 'app/b.py': 'a  =  1\n' });
    expect(verifyAgentic({ cwd: ws.r.dir, base: ws.base, head: wsHead, loaded: loadContract(refReader(ws.r.dir, ws.base), ws.base), allowedSigners: null, signatureOf: VALID }).ok).toBe(false);
  });

  test('depth deep needs a pass on every env of the check', () => {
    const { r, base, digest } = setup();
    r.commit('test: x', { 'app/a.ts': '1\n' });
    const head = attestCommit(r, base, { depth: 'deep', checks: [pass('screens', 'local'), pass('specs', 'staging')], digest });
    const v = verifyAgentic({ cwd: r.dir, base, head, loaded: { ...loadContract(refReader(r.dir, base), base) }, allowedSigners: null, signatureOf: VALID });
    expect(v.ok).toBe(true);
    const deepFile = setup();
    deepFile.r.commit('test: f', { 'tests/fixtures/f.ts': '1\n' });
    const loaded = loadContract(refReader(deepFile.r.dir, deepFile.base), deepFile.base);
    loaded.contract.depth.rules = [{ paths: ['tests/fixtures/**'], depth: 'deep' }];
    const dh = attestCommit(deepFile.r, deepFile.base, { depth: 'deep', checks: [pass('screens', 'local'), pass('specs', 'staging')], digest: loaded.digest });
    const dv = verifyAgentic({ cwd: deepFile.r.dir, base: deepFile.base, head: dh, loaded, allowedSigners: null, signatureOf: VALID });
    expect(dv.problems.join(' ')).toContain('depth deep needs a pass on staging');
  });

  test('an unsigned evidence commit is reported against the allowed signers', () => {
    const { r, base, digest } = setup();
    r.commit('feat: x', { 'app/a.ts': '1\n' });
    const head = attestCommit(r, base, { depth: 'light', checks: [pass('screens', 'local')], digest });
    expect(checkSignature(r.dir, head, null).signature).toBe('invalid');
    expect(checkSignature(r.dir, head, 'test@example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGtestkeynotreal\n').signature).toBe('absent');
    const v = verifyAgentic({ cwd: r.dir, base, head, loaded: loadContract(refReader(r.dir, base), base), allowedSigners: 'x' });
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain('signature is absent');
  });

  test('touching a gate path changes no verdict (E4 = C)', () => {
    const { r, base, digest } = setup();
    r.commit('ci: x', { '.github/workflows/ci.yml': 'x\n', 'app/a.ts': '1\n' });
    const head = attestCommit(r, base, { depth: 'light', checks: [pass('screens', 'local')], digest });
    const loaded = loadContract(refReader(r.dir, base), base);
    expect(verifyAgentic({ cwd: r.dir, base, head, loaded, allowedSigners: null, signatureOf: VALID }).ok).toBe(true);
    expect(gatePathsTouched(['.github/workflows/ci.yml'], loaded.contract.human.paths)).toHaveLength(1);
  });
});

describe('a gate change never passes with zero agentic evidence', () => {
  const SCOPED = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: specs, kind: test-run, envs: [local], min_depth: standard, paths: ['tests/**'] }
  depth:
    default: none
    rules:
      - { paths: ['tests/**'], depth: standard }
  human:
    paths: ['.github/workflows/**']
`;
  const BARE = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  depth:
    default: none
`;
  const authored = (r: Repo, files: Record<string, string>): string => r.commit('ci: x\n\nSession: author-1', files);

  test('a gate path no check covers takes every agentic check the base declares', () => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(SCOPED) });
    const loaded = loadContract(refReader(r.dir, base), base);
    authored(r, { '.github/workflows/ci.yml': 'x\n' });
    const bare = verifyAgentic({ cwd: r.dir, base, head: r.git('rev-parse', 'HEAD'), loaded, allowedSigners: null, signatureOf: VALID });
    expect(bare).toMatchObject({ ok: false, depth: 'standard', required: ['specs'] });
    const head = attestCommit(r, base, { depth: 'standard', checks: [pass('specs', 'local')], digest: loaded.digest });
    expect(verifyAgentic({ cwd: r.dir, base, head, loaded, allowedSigners: null, signatureOf: VALID }).ok).toBe(true);
  });

  test('a base that declares no agentic check asks for the built-in gate-review verdict', () => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(BARE) });
    const loaded = loadContract(refReader(r.dir, base), base);
    authored(r, { 'scripts/edd.ts': 'x\n' });
    const none = verifyAgentic({ cwd: r.dir, base, head: r.git('rev-parse', 'HEAD'), loaded, allowedSigners: null, signatureOf: VALID });
    expect(none).toMatchObject({ ok: false, depth: 'standard', required: ['gate-review'] });
    const self = attestCommit(r, base, { depth: 'standard', checks: [pass('gate-review', 'local', 'author-1')], digest: loaded.digest });
    expect(verifyAgentic({ cwd: r.dir, base, head: self, loaded, allowedSigners: null, signatureOf: VALID }).ok).toBe(false);
  });

  test('the repair path: such a project lands the change that adds its first agentic check', () => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(BARE) });
    const loaded = loadContract(refReader(r.dir, base), base);
    authored(r, { '.agents/project.yaml': projectYaml(SCOPED) });
    const head = attestCommit(r, base, { depth: 'standard', checks: [pass('gate-review', 'local')], digest: loaded.digest });
    const v = verifyAgentic({ cwd: r.dir, base, head, loaded, allowedSigners: null, signatureOf: VALID });
    expect(v).toMatchObject({ ok: true, required: ['gate-review'] });
    const next = loadContract(refReader(r.dir, head), head);
    authored(r, { '.github/workflows/ci.yml': 'y\n' });
    expect(verifyAgentic({ cwd: r.dir, base: head, head: r.git('rev-parse', 'HEAD'), loaded: next, allowedSigners: null, signatureOf: VALID }).required).toEqual(['specs']);
  });
});

describe('malformed evidence and caps', () => {
  test('a non-string verdict_by is a verification failure, never an exception', () => {
    const { r, base, digest } = setup();
    r.commit('feat: x', { 'app/a.ts': '1\n' });
    const subject = r.git('rev-parse', 'HEAD');
    const line = JSON.stringify({ schema: AGENTIC_SCHEMA, subject, patch_id: patchId(r.dir, base, subject), depth: 'light', contract_digest: digest, checks: [{ id: 'screens', verdict: 'pass', verdict_by: 42, env: 'local', artifacts: [] }] });
    writeFileSync(join(r.dir, '..', 'MSG'), `test(evidence): attest x light\n\n${line}\n`);
    r.git('commit', '-q', '--allow-empty', '-F', join(r.dir, '..', 'MSG'));
    const head = r.git('rev-parse', 'HEAD');
    const v = verifyAgentic({ cwd: r.dir, base, head, loaded: loadContract(refReader(r.dir, base), base), allowedSigners: null, signatureOf: VALID });
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain('checks[0].verdict_by is not a string');
    expect(readEvidenceMessage(`test(evidence): attest x\n\n{"schema":"edd-agentic/1",${'"a":1,'.repeat(20000)}"b":1}`)).toMatchObject({ ok: false });
  });

  test('a range over the commit cap or a diff over the byte cap fails closed', () => {
    const { r, base } = setup();
    r.commit('feat: a', { 'app/a.ts': '1\n' });
    r.commit('feat: b', { 'app/b.ts': 'x'.repeat(1000) });
    const head = r.commit('feat: c', { 'app/c.ts': '3\n' });
    const loaded = loadContract(refReader(r.dir, base), base);
    const many = verifyAgentic({ cwd: r.dir, base, head, loaded, allowedSigners: null, limits: { commits: 2 } });
    expect(many).toMatchObject({ ok: false });
    expect(many.problems[0]).toContain('over the 2-commit cap');
    const big = verifyAgentic({ cwd: r.dir, base, head, loaded, allowedSigners: null, limits: { diffBytes: 100 } });
    expect(big.ok).toBe(false);
    expect(big.problems[0]).toContain('over the 100-byte cap');
  });
});

describe('collectChecks', () => {
  function art(root: string, rel: string, body = 'x'): string {
    const p = join(root, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, body);
    return p;
  }
  const required = loadContract(() => projectYaml(CONTRACT), 'x').contract.agentic;
  const envs = { local: { web_url: 'http://localhost:3000' }, staging: { web_url: 'https://staging.example.com' } };

  test('hashes artifacts of the right kind and reads the verdict', () => {
    const r = repo();
    const root = join(r.dir, '..', 'art');
    art(root, 'screens/local/home.png', 'png');
    art(root, 'screens/local/verdict.json', JSON.stringify({ verdict: 'pass', verdict_by: 'tester-1', claim: 'home renders' }));
    const { checks, problems } = collectChecks({ root, required: [required[0]], depth: 'light', subjectTime: 0, environments: envs });
    expect(problems).toEqual([]);
    expect(checks).toEqual([{ id: 'screens', verdict: 'pass', verdict_by: 'tester-1', env: 'local', claim: 'home renders', artifacts: [{ path: 'home.png', sha256: sha256('png'), bytes: 3 }] }]);
  });

  test('--tester supplies verdict_by when verdict.json names none, and must agree when it does', () => {
    const r = repo();
    const root = join(r.dir, '..', 'art');
    art(root, 'screens/local/home.png', 'png');
    art(root, 'screens/local/verdict.json', JSON.stringify({ verdict: 'pass' }));
    const none = collectChecks({ root, required: [required[0]], depth: 'light', subjectTime: 0, environments: envs });
    expect(none.problems.join(' ')).toContain('unless attest gets --tester');
    const flagged = collectChecks({ root, required: [required[0]], depth: 'light', subjectTime: 0, environments: envs, tester: 'author-7/tester' });
    expect(flagged.problems).toEqual([]);
    expect(flagged.checks[0].verdict_by).toBe('author-7/tester');
    art(root, 'screens/local/verdict.json', JSON.stringify({ verdict: 'pass', verdict_by: 'someone-else' }));
    const clash = collectChecks({ root, required: [required[0]], depth: 'light', subjectTime: 0, environments: envs, tester: 'author-7/tester' });
    expect(clash.problems.join(' ')).toContain('--tester says');
  });

  test('refuses a missing verdict, a wrong kind, a stale file and a trace on another host', () => {
    const r = repo();
    const root = join(r.dir, '..', 'art');
    art(root, 'screens/local/notes.txt');
    const stale = art(root, 'screens/staging/old.png');
    utimesSync(stale, 1, 1);
    art(root, 'screens/staging/verdict.json', JSON.stringify({ verdict: 'pass', verdict_by: 't' }));
    art(root, 'specs/staging/trace.zip');
    art(root, 'specs/staging/verdict.json', JSON.stringify({ verdict: 'pass', verdict_by: 't' }));
    const { problems } = collectChecks({ root, required, depth: 'deep', subjectTime: 1000, environments: envs, hosts: () => ['evil.example.com'] });
    const all = problems.join('\n');
    expect(all).toContain('screens/local: verdict.json is missing');
    expect(all).toContain('old.png is older than the subject commit');
    expect(all).toContain('never calls staging.example.com');
  });
});

describe('record', () => {
  const rec = (sha: string, written = new Date().toISOString()): EvidenceRecord => ({
    schema: 'edd-evidence/1',
    subject: { sha, tree: 't', patch_id: 'p', base: 'b', branch: 'main', repo: null },
    push: { remote_ref: 'refs/heads/main', flow: 'direct', where: 'pre-push' },
    contract: { digest: 'sha256:abc', read_from: 'b', declared: true, depth: 'none', depth_reasons: [], warnings: [] },
    static: [{ id: 'lint', cmd: 'a | b', exit: 1, ms: 10, output_sha256: 'h', ran_at: written }],
    agentic: { required: [], evidence_commit: null, signature: 'absent', signer: null, checks: [] },
    ready: null,
    touches_gate: { touched: true, paths: ['.husky/pre-push'], keys: [] },
    problems: [],
    producer: { script_sha256: null, worktree: 'primary', session: 's' },
    result: 'fail',
    written_at: written,
  });

  test('records land at the primary root, also from a linked worktree', () => {
    const r = repo();
    r.commit('chore: init');
    const wt = join(r.dir, '..', 'wt');
    r.git('worktree', 'add', '-q', wt);
    expect(primaryRoot(wt)).toBe(primaryRoot(r.dir));
    const path = writeRecord(primaryRoot(wt), rec('abc'));
    expect(path.startsWith(join(primaryRoot(r.dir), '.session', 'evidence'))).toBe(true);
  });

  test('a second record for the same sha keeps the first', () => {
    const r = repo();
    writeRecord(r.dir, rec('abc', '2026-01-01T00:00:00.000Z'));
    writeRecord(r.dir, rec('abc', '2026-01-02T00:00:00.000Z'));
    const files = readdirSync(join(r.dir, '.session', 'evidence')).sort();
    expect(files).toEqual(['abc.20260101T000000000Z.json', 'abc.json']);
    expect(readRecord(r.dir, 'abc')?.written_at).toBe('2026-01-02T00:00:00.000Z');
  });

  test('prune deletes old artifact folders and never a record', () => {
    const r = repo();
    const ev = join(r.dir, '.session', 'evidence');
    writeRecord(r.dir, rec('old', '2020-01-01T00:00:00.000Z'));
    mkdirSync(join(ev, 'artifacts', 'old'), { recursive: true });
    writeFileSync(join(ev, 'artifacts', 'old', 'trace.zip'), 'z');
    utimesSync(join(ev, 'artifacts', 'old', 'trace.zip'), 1, 1);
    utimesSync(join(ev, 'artifacts', 'old'), 1, 1);
    mkdirSync(join(ev, 'artifacts', 'new'), { recursive: true });
    const dry = pruneArtifacts(r.dir, 30, Date.now(), true);
    expect(dry.deleted).toEqual(['old']);
    expect(existsSync(join(ev, 'artifacts', 'old'))).toBe(true);
    const done = pruneArtifacts(r.dir, 30, Date.now(), false);
    expect(done).toEqual({ deleted: ['old'], kept: ['new'] });
    expect(existsSync(join(ev, 'artifacts', 'old'))).toBe(false);
    expect(existsSync(join(ev, 'old.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(ev, 'old.json'), 'utf8')).result).toBe('fail');
  });

  test('the rendered block carries the gate line and escapes table cells', () => {
    const md = renderMarkdown(rec('abc'));
    expect(md).toContain('## Evidence');
    expect(md).toContain('Touches gate files: yes (.husky/pre-push). Informational only');
    expect(md).toContain('a &#124; b');
    expect(md).not.toContain('signed by an allowed key');
    expect(md).toContain('No evidence commit with a valid signature is bound to this diff');
  });

  test('the proof sentence appears only over a valid signature', () => {
    const signed = { ...rec('abc'), agentic: { required: ['screens'], evidence_commit: 'e', signature: 'valid' as const, signer: 'SHA256:x', checks: [] } };
    const md = renderMarkdown(signed);
    expect(md).toContain('signed by an allowed key');
    expect(md).toContain('it does not stop an agent that deliberately forges a check');
  });
});

describe('a test-run check asks for a run of the changed tests', () => {
  const specs = { id: 'changed-specs', kind: 'test-run', tool: 'playwright', envs: ['local'], min_depth: 'standard' as const, paths: ['tests/**'] };
  const screens = { id: 'board-screens', kind: 'screenshots', tool: 'playwright-cli', envs: ['local'], min_depth: 'light' as const, paths: ['cli/sprint-board/app/**'] };

  test('a check with paths is required only when the change touches them', () => {
    expect(requiredAgentic([specs, screens], 'standard', ['tests/e2e/login.spec.ts']).map(c => c.id)).toEqual(['changed-specs']);
    expect(requiredAgentic([specs, screens], 'standard', ['cli/sprint-board/app/styles.css']).map(c => c.id)).toEqual(['board-screens']);
    expect(requiredAgentic([specs, screens], 'standard', ['.husky/pre-push'])).toEqual([]);
    expect(requiredAgentic([{ ...specs, paths: undefined }], 'standard', ['.husky/pre-push']).map(c => c.id)).toEqual(['changed-specs']);
  });

  test('paths parse from the contract and stay out of the digest when absent', () => {
    const r = repo();
    r.write('.agents/project.yaml', projectYaml('evidence:\n  agentic:\n    - { id: changed-specs, kind: test-run, envs: [local], paths: [\'tests/**\'] }\n    - { id: screens, kind: screenshots, envs: [local] }\n'));
    const loaded = loadContract(treeReader(r.dir), 'wt');
    expect(loaded.contract.agentic[0].paths).toEqual(['tests/**']);
    expect('paths' in loaded.contract.agentic[1]).toBe(false);
  });

  test('the report must show tests and no failure: JUnit XML or Playwright JSON', () => {
    const r = repo();
    const f = (name: string, text: string): string => { const p = join(r.dir, name); writeFileSync(p, text); return p; };
    expect(testRunProblems([f('ok.xml', '<testsuites><testsuite name="a" tests="3" failures="0" errors="0"></testsuite></testsuites>')])).toEqual([]);
    expect(testRunProblems([f('red.xml', '<testsuite name="a" tests="3" failures="1" errors="0"></testsuite>')])).toEqual(['the test-run report has 1 failing test(s)']);
    expect(testRunProblems([f('ok.json', JSON.stringify({ stats: { expected: 2, unexpected: 0, flaky: 0 } }))])).toEqual([]);
    expect(testRunProblems([f('skipped.xml', '<testsuite tests="3" skipped="3" failures="0"></testsuite>')])).toEqual(['the test-run report ran no test']);
    expect(testRunProblems([f('empty.json', JSON.stringify({ stats: { expected: 0, unexpected: 0 } }))])).toEqual(['the test-run report ran no test']);
    expect(testRunProblems([f('trace.zip', 'zip')])[0]).toContain('no JUnit XML or Playwright JSON report');
  });

  test('attest refuses a test-run folder whose report is red', () => {
    const r = repo();
    const root = join(r.dir, 'art');
    mkdirSync(join(root, 'changed-specs', 'local'), { recursive: true });
    writeFileSync(join(root, 'changed-specs', 'local', 'results.xml'), '<testsuite tests="2" failures="1"></testsuite>');
    writeFileSync(join(root, 'changed-specs', 'local', 'verdict.json'), JSON.stringify({ verdict: 'pass', verdict_by: 't' }));
    const { problems } = collectChecks({ root, required: [specs], depth: 'standard', subjectTime: 0, environments: { local: { web_url: null } } });
    expect(problems).toEqual(['changed-specs/local: the test-run report has 1 failing test(s)']);
  });
});

describe('the first signer never vouches for the rest of its own change', () => {
  test('evidence signed by the key the change itself adds is not trusted', () => {
    const r = repo();
    const keyDir = join(r.dir, '..', 'key');
    mkdirSync(keyDir);
    const gen = Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'test', '-f', join(keyDir, 'k')], { stdout: 'pipe', stderr: 'pipe' });
    expect(gen.exitCode).toBe(0);
    const pub = readFileSync(join(keyDir, 'k.pub'), 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
    const contract = 'evidence:\n  agentic:\n    - { id: screens, kind: screenshots, envs: [local], min_depth: standard }\n  depth:\n    default: none\n    rules:\n      - { paths: [\'.agents/edd/**\', \'app/**\'], depth: standard }\n';
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(contract) });
    const code = r.commit('feat: x\n\nSession: author', { '.agents/edd/allowed_signers': `test@example.com namespaces="git" ${pub}\n`, 'app/a.ts': '1\n' });
    const loaded = loadContract(refReader(r.dir, base), base);
    const payload = { schema: AGENTIC_SCHEMA, subject: code, patch_id: patchId(r.dir, base, code), depth: 'standard' as const, contract_digest: loaded.digest, checks: [{ id: 'screens', verdict: 'pass', verdict_by: 'tester', env: 'local', artifacts: [{ path: 'a.png', sha256: 'x', bytes: 1 }] }] };
    const msg = join(r.dir, '..', 'EVMSG');
    writeFileSync(msg, evidenceMessage(payload, 'wt', 'author'));
    r.git('-c', 'gpg.format=ssh', '-c', `user.signingkey=${join(keyDir, 'k.pub')}`, 'commit', '-q', '--allow-empty', '-S', '-F', msg);
    const head = r.git('rev-parse', 'HEAD');
    const v = verifyAgentic({ cwd: r.dir, base, head, loaded, allowedSigners: null });
    expect(v.signature).not.toBe('valid');
    expect(v.ok).toBe(false);
  });
});

describe('scriptRefs: the package.json scripts a command reaches', () => {
  test.each([
    ['bun run leaf', ['leaf']],
    ['bun --bun run leaf', ['leaf']],
    ['bun --filter=. run leaf', ['leaf']],
    ['bun --filter . run leaf', ['leaf']],
    ['bun run --silent leaf', ['leaf']],
    ['bun run "leaf"', ['leaf']],
    ['bun run \'leaf\'', ['leaf']],
    ['bun leaf', ['leaf']],
    ['npm run leaf', ['leaf']],
    ['npm test', ['test']],
    ['pnpm leaf', ['leaf']],
    ['pnpm run leaf', ['leaf']],
    ['yarn leaf', ['leaf']],
    ['yarn run leaf', ['leaf']],
    ['FOO=1 env BAR=2 bun run leaf', ['leaf']],
    ['sh -c \'bun run leaf\'', ['leaf']],
    ['bun run a && npm run b; yarn c | pnpm d', ['a', 'b', 'c', 'd']],
    ['bun x leaf', []],
    ['bunx --bun leaf', []],
    ['npm install', []],
  ] as const)('%s', (text, names) => {
    expect(scriptRefs(text)).toEqual({ names: [...names], opaque: false });
  });

  test('a runner or a name it cannot read makes the reach opaque', () => {
    expect(scriptRefs('$npm_execpath run leaf').opaque).toBe(true);
    expect(scriptRefs('bun run $NAME').opaque).toBe(true);
    expect(scriptRefs('bun run `echo leaf`').opaque).toBe(true);
  });

  test('the reach follows script to script and reports an opaque body', () => {
    expect(reachedScripts(['bun run a'], { a: 'bun --bun run b', b: 'tsc' })).toEqual({ names: ['a', 'b'], opaque: false });
    expect(reachedScripts(['bun run a'], { a: '$npm_execpath run b' }).opaque).toBe(true);
  });
});

describe('a file a tool config reaches through extends or an import takes its depth', () => {
  const GATED = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: gate-tests, kind: test-run, tool: bun, envs: [local], min_depth: standard, paths: ['**/tsconfig*.json', '**/eslint.config*', '**/.oxlintrc*.json'] }
  depth:
    default: none
    rules:
      - { paths: ['**/tsconfig*.json', '**/eslint.config*', '**/.oxlintrc*.json'], depth: standard }
`;
  test('tsconfig and oxlint extends and eslint imports are followed transitively; node_modules and unreached files are not', () => {
    const r = repo();
    const base = r.commit('chore: base', {
      '.agents/project.yaml': projectYaml(GATED),
      'probe-ts/tsconfig.json': '{\n  // a comment\n  "extends": ["@tsconfig/node20", "../config/ts-extra"],\n}\n',
      'config/ts-extra.json': '{ "extends": "./ts-deeper.json", "compilerOptions": {} }\n',
      'config/ts-deeper.json': '{ "compilerOptions": {} }\n',
      '.oxlintrc.json': '{ "extends": ["./config/ox-extra.json", "./node_modules/x/ox.json"] }\n',
      'config/ox-extra.json': '{}\n',
      'eslint.config.js': 'import base from \'./config/lint-base.js\';\nexport default base;\n',
      'config/lint-base.js': 'import rules from \'./lint-rules\';\nexport default [rules];\n',
      'config/lint-rules.js': 'export default {};\n',
      'config/other.json': '{}\n',
    });
    const loaded = loadContract(refReader(r.dir, base), base);
    expect(Object.fromEntries(reachedConfigs(r.dir, base).reached)).toEqual({
      'config/ts-extra.json': 'probe-ts/tsconfig.json',
      'config/ts-deeper.json': 'probe-ts/tsconfig.json',
      'config/ox-extra.json': '.oxlintrc.json',
      'config/lint-base.js': 'eslint.config.js',
      'config/lint-rules.js': 'eslint.config.js',
    });
    for (const [file, root] of [['config/ts-deeper.json', 'probe-ts/tsconfig.json'], ['config/ox-extra.json', '.oxlintrc.json'], ['config/lint-rules.js', 'eslint.config.js']] as const) {
      const head = r.commit(`chore: ${file}`, { [file]: `${readFileSync(join(r.dir, file), 'utf8')}\n` });
      const d = changeDepthWithKeys(r.dir, base, [file], head, loaded);
      expect(d.depth, file).toBe('standard');
      expect(d.files, file).toEqual([file, root]);
      expect(requiredAgentic(loaded.contract.agentic, d.depth, d.files).map(c => c.id), file).toEqual(['gate-tests']);
    }
    const other = r.commit('chore: other', { 'config/other.json': '{ "a": 1 }\n' });
    expect(changeDepthWithKeys(r.dir, base, ['config/other.json'], other, loaded).depth).toBe('none');
  });

  test('symlinks, comments, escapes, prettier configs and directory imports are followed too', () => {
    const r = repo();
    r.write('config/ts-real.json', '{}\n');
    symlinkSync('ts-real.json', join(r.dir, 'config', 'ts-link.json'));
    const base = r.commit('chore: base', {
      'pc/tsconfig.json': '{ "extends": /* c */ "../config/ts-link.json" }\n',
      'pe/tsconfig.json': '{ "extends": "../config/ts\\u002desc.json" }\n',
      'config/ts-esc.json': '{}\n',
      'f1/.prettierrc': '"../config/fmt.json"\n',
      'config/fmt.json': '{}\n',
      'f2/prettier.config.mjs': 'import base from \'../config/fmt-base.mjs\';\nexport default base;\n',
      'config/fmt-base.mjs': 'export default {};\n',
      'eslint.config.js': 'const rules = require(\'./lint-sub/rules/\');\nmodule.exports = [rules];\n',
      'lint-sub/rules/index.js': 'module.exports = {};\n',
    });
    expect(Object.fromEntries(reachedConfigs(r.dir, base).reached)).toEqual({
      'config/ts-link.json': 'pc/tsconfig.json',
      'config/ts-real.json': 'pc/tsconfig.json',
      'config/ts-esc.json': 'pe/tsconfig.json',
      'config/fmt.json': 'f1/.prettierrc',
      'config/fmt-base.mjs': 'f2/prettier.config.mjs',
      'lint-sub/rules/index.js': 'eslint.config.js',
    });
  });

  test('a reach past the cap takes every changed file to the depth of the config that overflowed', () => {
    const r = repo();
    const many: Record<string, string> = { 'big/tsconfig.json': `{ "extends": [${Array.from({ length: 2001 }, (_, i) => `"./p${i}.json"`).join(', ')}] }\n` };
    for (let i = 0; i <= 2000; i++) { many[`big/p${i}.json`] = '{}\n'; }
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(GATED), ...many, 'app/x.ts': '1\n' });
    const loaded = loadContract(refReader(r.dir, base), base);
    expect(reachedConfigs(r.dir, base).overflow).toBe('big/tsconfig.json');
    const head = r.commit('chore: x', { 'app/x.ts': '2\n' });
    expect(changeDepthWithKeys(r.dir, base, ['app/x.ts'], head, loaded).depth).toBe('standard');
  });
});

describe('the tool config keys of a package.json are gate keys', () => {
  test('a prettier or eslintConfig key in any package.json raises the change; a dependency does not', () => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(CONTRACT), 'package.json': '{ "name": "a" }\n', 'pkg/x/package.json': '{ "name": "x" }\n' });
    const loaded = loadContract(refReader(r.dir, base), base);
    const dep = r.commit('chore: dep', { 'package.json': '{ "name": "a", "dependencies": { "y": "1" } }\n' });
    expect(gateKeysChanged(r.dir, base, dep, loaded)).toEqual([]);
    const root = r.commit('chore: fmt', { 'package.json': '{ "name": "a", "prettier": { "bracketSpacing": false } }\n' });
    expect(gateKeysChanged(r.dir, dep, root, loaded)).toEqual(['package.json prettier']);
    const sub = r.commit('chore: lint', { 'pkg/x/package.json': '{ "name": "x", "eslintConfig": {} }\n' });
    expect(gateKeysChanged(r.dir, root, sub, loaded)).toEqual(['pkg/x/package.json eslintConfig']);
    const yaml = r.commit('chore: yaml', { 'f3/package.yaml': 'name: f3\nprettier:\n  bracketSpacing: false\n' });
    expect(gateKeysChanged(r.dir, sub, yaml, loaded)).toEqual(['f3/package.yaml prettier']);
  });
});

describe('the tool configs a static check reads are gate paths', () => {
  const root = join(import.meta.dir, '..', '..', '..');
  const schema = readFileSync(join(root, '.agents', 'project.schema.yaml'), 'utf8');
  test.each([
    ['this repo', loadContract(treeReader(root), 'working tree')],
    ['the shipped schema', loadContract(p => (p === PROJECT_YAML ? schema : null), 'schema')],
    ['the shipped default', loadContract(() => null, 'no project.yaml')],
  ] as const)('%s', (_, loaded) => {
    for (const file of ['eslint.config.js', 'eslint.config.base.js', 'tsconfig.json', 'tsconfig.base.json', 'packages/x/tsconfig.json', '.prettierrc', '.prettierignore', 'bunfig.toml', '.oxlintrc.json', '.oxlintrc.base.json', 'scripts/sub/eslint.config.js', 'probe-fmt/.prettierrc', 'pkg/prettier.config.mjs', '.editorconfig', 'pkg/.editorconfig', 'pkg/.oxlintrc.json', 'pkg/bunfig.toml']) {
      expect(changeDepth([file], loaded.contract.depth).depth, file).toBe('standard');
      expect(gatePathsTouched([file], loaded.contract.human.paths), file).toEqual([file]);
    }
  });
});

describe('a gate path never resolves to no agentic check', () => {
  const root = join(import.meta.dir, '..', '..', '..');
  const schema = readFileSync(join(root, '.agents', 'project.schema.yaml'), 'utf8');
  const sample = (glob: string): string => glob.replace(/\*\*/g, 'a/b').replace(/\*/g, 'x');
  test.each([
    ['this repo', loadContract(treeReader(root), 'working tree')],
    ['the shipped schema', loadContract(p => (p === PROJECT_YAML ? schema : null), 'schema')],
  ] as const)('%s', (_, loaded) => {
    const { agentic, depth, human } = loaded.contract;
    for (const glob of human.paths) {
      const file = sample(glob);
      expect(globMatch(glob, file)).toBe(true);
      expect(requiredAgentic(agentic, changeDepth([file], depth).depth, [file]).map(c => c.id), file).toContain('gate-tests');
    }
    for (const file of ['.agents/project.yaml', 'package.json', 'pkg/x/package.json', 'f3/package.yaml']) {
      expect(requiredAgentic(agentic, 'standard', [file]).map(c => c.id), file).toContain('gate-tests');
    }
    for (const file of ['eslint.config.js', 'tsconfig.json', 'tsconfig.base.json', '.prettierrc', '.prettierignore', 'bunfig.toml', '.oxlintrc.json']) {
      expect(changeDepth([file], depth).depth, file).toBe('standard');
    }
  });
});

describe('an agentic check may declare the deployed env the CI run executes it against', () => {
  const load = (extra: string): ReturnType<typeof loadContract> => {
    const r = repo();
    r.commit('chore: init', { '.agents/project.yaml': projectYaml(`evidence:
  agentic:
    - { id: specs, kind: test-run, tool: playwright, envs: [local, staging], min_depth: standard${extra} }
  depth:
    default: standard
`) });
    return loadContract(treeReader(r.dir), 'wt');
  };

  test('a ci_env that names one of its envs is kept; absent leaves the check, and so its digest, as before', () => {
    expect(load(', ci_env: staging').contract.agentic[0].ci_env).toBe('staging');
    expect('ci_env' in load('').contract.agentic[0]).toBe(false);
    expect(load(', ci_env: staging').digest).not.toBe(load('').digest);
  });

  test('a ci_env outside its envs, local, or not a string is a contract error', () => {
    expect(() => load(', ci_env: production')).toThrow('ci_env must name one of its envs');
    expect(() => load(', ci_env: local')).toThrow('ci_env: local');
    expect(() => load(', ci_env: 3')).toThrow(ContractError);
  });
});

describe('an agentic check may declare the command its tester runs', () => {
  const load = (cmd: string): ReturnType<typeof loadContract> => {
    const r = repo();
    r.commit('chore: init', { '.agents/project.yaml': projectYaml(`evidence:
  agentic:
    - { id: suite, kind: test-run, tool: bun, envs: [local], min_depth: standard${cmd} }
  depth:
    default: standard
`) });
    return loadContract(treeReader(r.dir), 'wt');
  };

  test('a declared cmd is kept', () => {
    expect(load(', cmd: \'bun test ./a\'').contract.agentic[0].cmd).toBe('bun test ./a');
  });

  test('no cmd leaves the check, and so its digest, as before', () => {
    expect('cmd' in load('').contract.agentic[0]).toBe(false);
  });

  test('an empty or non-string cmd is a contract error', () => {
    expect(() => load(', cmd: \'\'')).toThrow(ContractError);
    expect(() => load(', cmd: 3')).toThrow(ContractError);
  });

  test('allow_empty true is kept; absent or false leaves the check, and so its digest, as before', () => {
    expect(load(', allow_empty: true').contract.agentic[0].allow_empty).toBe(true);
    expect('allow_empty' in load('').contract.agentic[0]).toBe(false);
    expect('allow_empty' in load(', allow_empty: false').contract.agentic[0]).toBe(false);
  });

  test('a non-boolean allow_empty, or one on a check that is not test-run, is a contract error', () => {
    expect(() => load(', allow_empty: \'yes\'')).toThrow('allow_empty must be true or false');
    const r = repo();
    r.commit('chore: init', { '.agents/project.yaml': projectYaml('evidence:\n  agentic:\n    - { id: shots, kind: screenshots, envs: [local], min_depth: standard, allow_empty: true }\n  depth:\n    default: standard\n') });
    expect(() => loadContract(treeReader(r.dir), 'wt')).toThrow('allow_empty applies to test-run checks only');
  });
});

describe('the contract digest of the boilerplates stays the same', () => {
  const dir = join(import.meta.dir, '..', 'fixtures', 'edd-digest');
  const reader = (files: Record<string, string>) => (p: string): string | null => (p in files ? readFileSync(join(dir, files[p]), 'utf8') : null);

  test.each([
    ['dev', { [PROJECT_YAML]: 'dev.project.yaml.txt', '.agents/skills/sprint-development/evidence.yaml': 'dev.sprint-development.evidence.yaml.txt' }, 'sha256:996af655ec062575b38851b7e9eeaa3706ff4ad6fcf3222d4ad994400861f7e1'],
    ['qa', { [PROJECT_YAML]: 'qa.project.yaml.txt' }, 'sha256:07157d24f97dde0b41e6c0e2ee734018c9d79936f2341f98a99b86b86ef6e104'],
    ['template', { [PROJECT_YAML]: 'template.project.yaml.txt', '.agents/skills/sprint-development/evidence.yaml': 'dev.sprint-development.evidence.yaml.txt' }, 'sha256:996af655ec062575b38851b7e9eeaa3706ff4ad6fcf3222d4ad994400861f7e1'],
    ['content-pulse b50c0fc', { [PROJECT_YAML]: 'content-pulse.project.yaml.txt', '.agents/skills/sprint-development/evidence.yaml': 'dev.sprint-development.evidence.yaml.txt' }, 'sha256:7ba6ab221a25e81a198b2cec00168846c1525dfe7ab750c76dc50fa6782b61e1'],
  ] as const)('%s', (_, files, digest) => {
    const loaded = loadContract(reader(files), 'fixture');
    expect(loaded.digest).toBe(digest);
    expect(contractDigest(loaded.contract)).toBe(digest);
  });
});

describe('a test-only change asks for the test run that routes it, not for app evidence', () => {
  const dir = join(import.meta.dir, '..', 'fixtures', 'edd-digest');
  const qa = loadContract(p => (p === PROJECT_YAML ? readFileSync(join(dir, 'qa.project.yaml.txt'), 'utf8') : null), 'fixture').contract;
  const cliUnit = { id: 'cli-unit', kind: 'test-run', tool: 'bun', envs: ['local'], min_depth: 'light' as const, cmd: 'bun test {changed}', paths: ['cli/**/*.test.ts'] };
  const ids = (agentic: Parameters<typeof requiredAgentic>[0], files: string[], depth = changeDepth(files, qa.depth).depth): string[] => requiredAgentic(agentic, depth, files).map(c => c.id);

  test('QA before a cli-unit check: an unrouted test file keeps its screenshots (fail closed)', () => {
    expect(changeDepth(['cli/evidence-page/index.test.ts'], qa.depth).depth).toBe('light');
    expect(ids(qa.agentic, ['cli/evidence-page/index.test.ts'])).toEqual(['evidence-page-screens']);
  });

  test('QA after a cli-unit check: the test edit asks cli-unit, the app edit still asks screenshots', () => {
    const agentic = [...qa.agentic, cliUnit];
    expect(ids(agentic, ['cli/evidence-page/index.test.ts'])).toEqual(['cli-unit']);
    expect(ids(agentic, ['cli/evidence-page/index.ts'])).toEqual(['evidence-page-screens']);
    expect(ids(agentic, ['cli/evidence-page/index.ts', 'cli/evidence-page/index.test.ts'])).toEqual(['evidence-page-screens', 'cli-unit']);
  });

  const appScreens = { id: 'app-screens', kind: 'screenshots', tool: 'playwright-cli', envs: ['local'], min_depth: 'light' as const, paths: ['src/**'] };
  const changedTests = { id: 'changed-tests', kind: 'test-run', tool: 'bun', envs: ['local'], min_depth: 'standard' as const, cmd: 'bun test {changed}', paths: ['**/*.test.ts'] };

  test('content-pulse: a test under src asks changed-tests, even below its min_depth, and drops app-screens', () => {
    const file = 'src/adapters/mock-data/prng.test.ts';
    expect(requiredAgentic([appScreens, changedTests], 'standard', [file]).map(c => c.id)).toEqual(['changed-tests']);
    expect(requiredAgentic([appScreens, changedTests], 'light', [file]).map(c => c.id)).toEqual(['changed-tests']);
  });

  test('a mixed change keeps the app evidence and adds the test run', () => {
    expect(requiredAgentic([appScreens, changedTests], 'standard', ['src/a.ts', 'src/a.test.ts']).map(c => c.id)).toEqual(['app-screens', 'changed-tests']);
    expect(requiredAgentic([appScreens, changedTests], 'light', ['src/a.css', 'src/a.test.ts']).map(c => c.id)).toEqual(['app-screens', 'changed-tests']);
  });

  test('a pathless app check drops only when every changed file is a routed test file', () => {
    const screens = { id: 'screens', kind: 'screenshots', tool: 'playwright-cli', envs: ['local'], min_depth: 'light' as const };
    const specs = { id: 'specs', kind: 'test-run', tool: 'playwright', envs: ['staging'], min_depth: 'standard' as const, paths: ['tests/**'] };
    expect(requiredAgentic([screens, specs], 'standard', ['tests/x.spec.ts']).map(c => c.id)).toEqual(['specs']);
    expect(requiredAgentic([screens, specs], 'standard', ['tests/x.spec.ts', 'app/a.ts']).map(c => c.id)).toEqual(['screens', 'specs']);
    expect(requiredAgentic([screens, specs], 'standard', ['tests/helper.ts']).map(c => c.id)).toEqual(['screens', 'specs']);
    expect(requiredAgentic([screens, specs], 'light', ['tests/x.spec.ts']).map(c => c.id)).toEqual(['specs']);
    expect(requiredAgentic([screens, specs], 'standard', null).map(c => c.id)).toEqual(['screens', 'specs']);
  });

  test('an app check the depth does not reach swaps nothing in', () => {
    const deepOnly = { ...appScreens, min_depth: 'deep' as const };
    expect(requiredAgentic([deepOnly, changedTests], 'light', ['src/a.test.ts'])).toEqual([]);
  });

  test('depth none still requires nothing', () => {
    expect(requiredAgentic([appScreens, changedTests], 'none', ['src/a.test.ts'])).toEqual([]);
    expect(requiredAgentic([...qa.agentic, cliUnit], 'none', ['cli/evidence-page/index.test.ts'])).toEqual([]);
  });

  test('routedTestFiles keeps only test files a test-run check routes', () => {
    expect(routedTestFiles(['src/a.test.ts', 'src/a.ts', 'cli/b.test.ts'], [appScreens, changedTests])).toEqual(['src/a.test.ts', 'cli/b.test.ts']);
    expect(routedTestFiles(['src/a.test.ts'], [appScreens])).toEqual([]);
  });

  test('a file named *.test.ts that runs zero tests is refused by the test run', () => {
    const r = repo();
    const p = join(r.dir, 'junit.xml');
    writeFileSync(p, '<testsuites><testsuite name="prng" tests="0" failures="0" errors="0"></testsuite></testsuites>');
    expect(testRunProblems([p])).toEqual(['the test-run report ran no test']);
  });
});
