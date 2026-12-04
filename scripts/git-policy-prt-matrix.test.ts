import type { ActionsPolicy, EvidenceContract, GitStrategy, PolicyHost, PullRequestTargetKind } from './git-policy.ts';
import { describe, expect, spyOn, test } from 'bun:test';
import { actionsPolicyStep, apply, buildRules, effectiveForApply, EVIDENCE_ACTIONS_POLICY, pullRequestTargetVerdict, requiredCheckContexts, RULESET_NAME, verify } from './git-policy.ts';

const EVIDENCE: EvidenceContract = { static: [{ id: 'lint', cmd: 'bun run lint', where: ['pre-push', 'ci'] }] };
const OURS = EVIDENCE_ACTIONS_POLICY.name;
const gs = (): GitStrategy => ({ strategy: 'solo-main', branches: { production: 'main', integration: null, ephemeral_pattern: null }, protected: ['main'], decisions: { promote_method: 'n/a', feature_merge: 'n/a', hotfix_policy: 'n/a' }, policy: { direct_push_to_protected: 'forbidden', merge_mode: 'manual', admin_bypass: true, require_pr_reviews: 1 }, meta: { strategy_source: 'chosen' } });
const RULES = buildRules(effectiveForApply(gs()), false, [], requiredCheckContexts(EVIDENCE), null);
const LIST = 'repos/o/r/actions/policies?per_page=100';

function fake(policies: ActionsPolicy[] | null, visibility = 'public') {
  const sent: string[] = [];
  const pols = policies === null ? null : [...policies];
  const host: PolicyHost = {
    read: (path) => {
      if (path === 'repos/o/r') { return { allow_auto_merge: false, allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: true, visibility, default_branch: 'main' }; }
      if (path === 'repos/o/r/rulesets') { return [{ id: 1, name: RULESET_NAME }]; }
      if (path === 'repos/o/r/rulesets/1') { return { id: 1, name: RULESET_NAME, enforcement: 'active', conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } }, rules: RULES, bypass_actors: [{ actor_type: 'OrganizationAdmin', bypass_mode: 'always' }] }; }
      if (path === 'repos/o/r/rules/branches/main') { return RULES; }
      if (path === 'repos/o/r/actions/permissions/workflow') { return { can_approve_pull_request_reviews: false }; }
      if (pols === null) { return null; }
      if (path === LIST) { return { total_count: pols.length, policies: pols.map((p, i) => ({ id: i + 1, name: p.name })) }; }
      const m = /^repos\/o\/r\/actions\/policies\/(\d+)$/.exec(path);
      return m && pols[Number(m[1]) - 1] ? { ...pols[Number(m[1]) - 1], id: Number(m[1]) } : null;
    },
    classic: () => 1,
    send: (method, path, body) => {
      if (path.endsWith('actions/policies')) {
        sent.push(path);
        if (pols?.some(p => p.name === (body as { name: string }).name)) { return { ok: false, error: 'HTTP 422 name must be unique' }; }
      }
      return { ok: true, error: '' };
    },
    codeowners: false,
    evidence: EVIDENCE,
  };
  return { host, sent };
}
function run(fn: () => number) {
  const lines: string[] = [];
  const sp = ['log', 'error', 'warn'].map(k => spyOn(console, k as 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); }));
  try { return { code: fn(), out: Bun.stripANSI(lines.join('\n')) }; }
  finally { sp.forEach(s => s.mockRestore()); }
}

type Enforcement = 'active' | 'evaluate' | 'disabled';
type Cover = 'exact' | 'glob' | 'all' | 'empty' | 'other' | 'excluded';
type Events = 'none' | 'prt' | 'other';
type Source = 'Repository' | 'Organization';
const COVER: Record<Cover, { include: string[], exclude: string[] }> = {
  exact: { include: ['.github/workflows/evidence.yml'], exclude: [] },
  glob: { include: ['.github/workflows/*.yml'], exclude: [] },
  all: { include: ['~ALL'], exclude: [] },
  empty: { include: [], exclude: [] },
  other: { include: ['.github/workflows/ci.yml'], exclude: [] },
  excluded: { include: ['~ALL'], exclude: ['.github/workflows/evid*.yml'] },
};
const EVENTS: Record<Events, ActionsPolicy['rules']> = {
  none: [{ type: 'restrict_actions_actors', parameters: {} }],
  prt: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target', 'push'] } }],
  other: [{ type: 'restrict_action_events', parameters: { allowed_events: ['push', 'pull_request'] } }],
};
const policy = (e: Enforcement, c: Cover, ev: Events, ours: boolean, source: Source = 'Repository', name = 'admin-policy'): ActionsPolicy & { source_type: Source } =>
  ({ name: ours ? OURS : name, enforcement: e, source_type: source, conditions: { workflow_path: COVER[c] }, rules: EVENTS[ev] });

type Apply = 'none' | 'create' | 'warn';
type Message = 'none' | 'apply-creates' | 'admin-enables' | 'admin-adds-event' | 'name-taken' | 'unknown';
const OUTCOME: Record<PullRequestTargetKind, { apply: Apply, exit: 0 | 1, message: Message }> = {
  'allowed': { apply: 'none', exit: 0, message: 'none' },
  'missing': { apply: 'create', exit: 1, message: 'apply-creates' },
  'blocked': { apply: 'warn', exit: 1, message: 'admin-adds-event' },
  'paused': { apply: 'warn', exit: 1, message: 'admin-enables' },
  'name-taken': { apply: 'warn', exit: 1, message: 'name-taken' },
  'unknown': { apply: 'warn', exit: 0, message: 'unknown' },
};
const MESSAGE_TEXT: Record<Exclude<Message, 'none' | 'unknown'>, string> = {
  'apply-creates': 'apply --yes creates',
  'admin-enables': 'An admin enables the policy',
  'admin-adds-event': 'adds pull_request_target to the allowed events',
  'name-taken': 'is taken by a policy that',
};

// One policy on a public repository. "yes" expands to exact, glob, ~ALL and empty include; "no" to another workflow and an exclude match.
// Every row also runs with source Repository and Organization: the source never changes the verdict.
const SINGLE: [Enforcement, 'yes' | 'no', Events, boolean, PullRequestTargetKind][] = [
  ['active', 'yes', 'none', false, 'missing'],
  ['active', 'yes', 'none', true, 'name-taken'],
  ['active', 'yes', 'prt', false, 'allowed'],
  ['active', 'yes', 'prt', true, 'allowed'],
  ['active', 'yes', 'other', false, 'blocked'],
  ['active', 'yes', 'other', true, 'blocked'],
  ['active', 'no', 'none', false, 'missing'],
  ['active', 'no', 'none', true, 'name-taken'],
  ['active', 'no', 'prt', false, 'missing'],
  ['active', 'no', 'prt', true, 'name-taken'],
  ['active', 'no', 'other', false, 'missing'],
  ['active', 'no', 'other', true, 'name-taken'],
  ...(['evaluate', 'disabled'] as const).flatMap((e): [Enforcement, 'yes' | 'no', Events, boolean, PullRequestTargetKind][] => [
    [e, 'yes', 'none', false, 'missing'],
    [e, 'yes', 'none', true, 'paused'],
    [e, 'yes', 'prt', false, 'paused'],
    [e, 'yes', 'prt', true, 'paused'],
    [e, 'yes', 'other', false, 'missing'],
    [e, 'yes', 'other', true, 'paused'],
    [e, 'no', 'none', false, 'missing'],
    [e, 'no', 'none', true, 'name-taken'],
    [e, 'no', 'prt', false, 'missing'],
    [e, 'no', 'prt', true, 'name-taken'],
    [e, 'no', 'other', false, 'missing'],
    [e, 'no', 'other', true, 'name-taken'],
  ]),
];
const COVERS: Record<'yes' | 'no', Cover[]> = { yes: ['exact', 'glob', 'all', 'empty'], no: ['other', 'excluded'] };

const PAIRS: [string, ActionsPolicy[], PullRequestTargetKind][] = [
  ['active allowing + active blocking', [policy('active', 'exact', 'prt', false), policy('active', 'all', 'other', false, 'Organization', 'org')], 'blocked'],
  ['active blocking + active allowing', [policy('active', 'all', 'other', false, 'Organization', 'org'), policy('active', 'exact', 'prt', true)], 'blocked'],
  ['ours paused + another active allowing', [policy('disabled', 'exact', 'prt', true), policy('active', 'all', 'prt', false, 'Organization', 'org')], 'allowed'],
  ['ours paused + another active blocking', [policy('evaluate', 'exact', 'prt', true), policy('active', 'all', 'other', false)], 'blocked'],
  ['ours active allowing + unrelated disabled push-only', [policy('active', 'exact', 'prt', true), policy('disabled', 'all', 'other', false)], 'allowed'],
  ['ours elsewhere + another active allowing', [policy('active', 'other', 'prt', true), policy('active', 'all', 'prt', false)], 'allowed'],
  ['ours elsewhere + a paused prt policy', [policy('active', 'other', 'prt', true), policy('disabled', 'exact', 'prt', false)], 'name-taken'],
  ['org evaluate push-only + paused prt policy', [policy('evaluate', 'all', 'other', false, 'Organization', 'org'), policy('disabled', 'exact', 'prt', false)], 'paused'],
  ['active allowing + active blocking that excludes evidence.yml', [policy('active', 'exact', 'prt', false), policy('active', 'excluded', 'other', false)], 'allowed'],
  ['active no events rule + evaluate push-only', [policy('active', 'all', 'none', false), policy('evaluate', 'all', 'other', false)], 'missing'],
];

function expectOutcome(policies: ActionsPolicy[], kind: PullRequestTargetKind): void {
  const want = OUTCOME[kind];
  expect(pullRequestTargetVerdict('public', policies).kind).toBe(kind);
  const step = actionsPolicyStep('public', EVIDENCE, () => policies);
  expect(step.action === 'blocked' || step.action === 'unknown' ? 'warn' : step.action).toBe(want.apply);
  const f = fake(policies);
  const a = run(() => apply(gs(), 'o/r', true, false, false, f.host));
  expect(f.sent.length).toBe(want.apply === 'create' ? 1 : 0);
  expect(a.code).toBe(0);
  const v = run(() => verify(gs(), 'o/r', false, f.host));
  expect(v.code).toBe(want.exit);
  for (const [message, text] of Object.entries(MESSAGE_TEXT)) { expect(v.out.includes(text)).toBe(message === want.message); }
  if (want.message === 'name-taken') { expect(a.out).toContain(MESSAGE_TEXT['name-taken']); }
}

describe('pull_request_target decision table: one policy', () => {
  for (const [e, cover, ev, ours, kind] of SINGLE) {
    for (const c of COVERS[cover]) {
      for (const source of ['Repository', 'Organization'] as const) {
        test(`${e} ${c} events:${ev} ours:${ours} ${source} -> ${kind}`, () => { expectOutcome([policy(e, c, ev, ours, source)], kind); });
      }
    }
  }
});

describe('pull_request_target decision table: two policies and edges', () => {
  for (const [label, policies, kind] of PAIRS) { test(`${label} -> ${kind}`, () => { expectOutcome(policies, kind); }); }
  test('no policy -> missing', () => { expectOutcome([], 'missing'); });
  test('a private repository is allowed and reads no policy', () => { expect(pullRequestTargetVerdict('private', null).kind).toBe('allowed'); });
  test('unreadable policies -> unknown: no POST, verify exit 0', () => {
    expect(pullRequestTargetVerdict('public', null).kind).toBe('unknown');
    const f = fake(null);
    run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect(f.sent.length).toBe(0);
    expect(run(() => verify(gs(), 'o/r', false, f.host)).code).toBe(0);
  });
});

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = <T>(rand: () => number, xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
const coversEvidence = (c: Cover) => COVERS.yes.includes(c);

describe('pull_request_target invariants over random policy sets', () => {
  for (const seed of [1, 7, 42, 2026]) {
    test(`seed ${seed}`, () => {
      const rand = mulberry32(seed);
      for (let i = 0; i < 60; i++) {
        const specs = Array.from({ length: Math.floor(rand() * 4) }, () => ({ e: pick(rand, ['active', 'evaluate', 'disabled'] as const), c: pick(rand, Object.keys(COVER) as Cover[]), ev: pick(rand, ['none', 'prt', 'other'] as const), ours: rand() < 0.3, source: pick(rand, ['Repository', 'Organization'] as const) }));
        const policies = specs.map((s, j) => policy(s.e, s.c, s.ev, s.ours, s.source, `p${j}`));
        const ctx = JSON.stringify(specs);
        const verdict = pullRequestTargetVerdict('public', policies);
        const activeOnly = pullRequestTargetVerdict('public', policies.filter(p => p.enforcement === 'active'));
        expect(verdict.allowed, `non-active policies never block or allow: ${ctx}`).toBe(activeOnly.allowed);
        const f = fake(policies);
        const a = run(() => apply(gs(), 'o/r', true, false, false, f.host));
        if (specs.some(s => s.e === 'active' && coversEvidence(s.c) && s.ev === 'prt')) { expect(f.sent.length, `an active covering policy allows: ${ctx}`).toBe(0); }
        if (specs.some(s => s.ours)) { expect(f.sent.length, `ours exists: ${ctx}`).toBe(0); }
        expect(a.code, ctx).toBe(0);
        const v = run(() => verify(gs(), 'o/r', false, f.host));
        expect(v.code, `verify exit: ${ctx}`).toBe(verdict.kind === 'allowed' ? 0 : 1);
        expect(v.out.includes(MESSAGE_TEXT['apply-creates']), `apply and verify agree on create: ${ctx}`).toBe(f.sent.length === 1);
      }
    });
  }
});
