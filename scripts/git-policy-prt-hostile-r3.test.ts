import type { EvidenceContract, GitStrategy, PolicyHost } from './git-policy.ts';
import { describe, expect, spyOn, test } from 'bun:test';
import { actionsPolicyStep, apply, buildRules, effectiveForApply, EVIDENCE_ACTIONS_POLICY, planReport, pullRequestTargetVerdict, readActionsPolicies, requiredCheckContexts, RULESET_NAME, verify } from './git-policy.ts';

const EVIDENCE: EvidenceContract = { static: [{ id: 'lint', cmd: 'bun run lint', where: ['pre-push', 'ci'] }] };
const ALLOW = { ...EVIDENCE_ACTIONS_POLICY, source_type: 'Repository' };
const gs = (mm = 'manual'): GitStrategy => (({ strategy: 'solo-main', branches: { production: 'main', integration: null, ephemeral_pattern: null }, protected: ['main'], decisions: { promote_method: 'n/a', feature_merge: 'n/a', hotfix_policy: 'n/a' }, policy: { direct_push_to_protected: 'forbidden', merge_mode: mm, admin_bypass: true, require_pr_reviews: 1 }, meta: { strategy_source: 'chosen' } }));
const RULES = buildRules(effectiveForApply(gs()), false, [], requiredCheckContexts(EVIDENCE), null);
const LIST = 'repos/o/r/actions/policies?per_page=100';
interface Opts { visibility?: unknown, policies: Record<string, unknown>[] | null, evidence?: EvidenceContract | null, noRuleset?: boolean, uniqueNames?: boolean, listIdString?: boolean, detailNullFor?: number[] }
function fake(o: Opts) {
  const sent: { method: string, path: string }[] = [];
  const reads: string[] = [];
  const pols = o.policies === null ? null : [...o.policies];
  const host: PolicyHost = {
    read: (path) => {
      reads.push(path);
      if (path === 'repos/o/r') { return { allow_auto_merge: false, allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: true, ...(o.visibility === undefined ? {} : { visibility: o.visibility }), default_branch: 'main' }; }
      if (path === 'repos/o/r/rulesets') { return o.noRuleset ? [] : [{ id: 1, name: RULESET_NAME }]; }
      if (path === 'repos/o/r/rulesets/1' && !o.noRuleset) { return { id: 1, name: RULESET_NAME, enforcement: 'active', conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } }, rules: RULES, bypass_actors: [{ actor_type: 'OrganizationAdmin', bypass_mode: 'always' }] }; }
      if (path === 'repos/o/r/rules/branches/main') { return o.noRuleset ? [] : RULES; }
      if (path === 'repos/o/r/actions/permissions/workflow') { return { can_approve_pull_request_reviews: false }; }
      if (pols === null) { return null; }
      if (path === LIST) { return { total_count: pols.length, policies: pols.map((p, i) => ({ id: o.listIdString ? String(i + 1) : i + 1, name: p.name })) }; }
      const m = /^repos\/o\/r\/actions\/policies\/(\d+)$/.exec(path);
      if (m) { const n = Number(m[1]); if (o.detailNullFor?.includes(n)) { return null; } const p = pols[n - 1]; return p ? { id: n, ...p } : null; }
      return null;
    },
    classic: () => 1,
    send: (method, path, body) => {
      sent.push({ method, path });
      if (path.endsWith('actions/policies')) {
        if (o.uniqueNames && pols?.some(p => p.name === (body as { name: string }).name)) { return { ok: false, error: 'gh: Validation Failed: Name must be unique (HTTP 422)' }; }
        pols?.push({ source_type: 'Repository', ...(body as object) });
      }
      return { ok: true, error: '' };
    },
    codeowners: false,
    evidence: o.evidence === undefined ? EVIDENCE : o.evidence,
  };
  return { host, sent, reads };
}
function run(fn: () => number) {
  const lines: string[] = []; const sp = ['log', 'error', 'warn'].map(k => spyOn(console, k as 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); }));
  try { return { code: fn(), out: Bun.stripANSI(lines.join('\n')) }; }
  finally { sp.forEach(s => s.mockRestore()); }
}
const posts = (s: { path: string }[]) => s.filter(x => x.path.endsWith('actions/policies')).length;
const rs = (s: { path: string }[]) => s.filter(x => x.path.includes('rulesets')).length;
const v = (p: unknown[]) => pullRequestTargetVerdict('public', p as never).allowed;
const pol = (include: string[], events: string[], exclude: string[] = [], extra: Record<string, unknown> = {}) => ({ name: 'p', enforcement: 'active', conditions: { workflow_path: { include, exclude } }, rules: [{ type: 'restrict_action_events', parameters: { allowed_events: events } }], ...extra });

const ORG_EVAL_PUSH = { name: 'org-rollout', source_type: 'Organization', enforcement: 'evaluate', conditions: { workflow_path: { include: ['~ALL'], exclude: [] } }, rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['push', 'pull_request'] } }] };
describe('hostile round 3', () => {
  test('H1 org evaluate ~ALL push-only (no prt), nothing else: apply step is create', () => {
    expect(actionsPolicyStep('public', EVIDENCE, () => [ORG_EVAL_PUSH] as never).action).toBe('create');
  });
  test('H2 disabled repo policy, empty include (all workflows), push-only: apply step is create', () => {
    expect(actionsPolicyStep('public', EVIDENCE, () => [pol([], ['push'], [], { name: 'old', enforcement: 'disabled' })] as never).action).toBe('create');
  });
  test('H3 verify with org evaluate push-only: note must not tell an admin to enable it', () => {
    const r = run(() => verify(gs(), 'o/r', false, fake({ visibility: 'public', policies: [ORG_EVAL_PUSH] }).host));
    expect(r.out).not.toContain('An admin enables the policy');
  });
  test('H4 apply --yes with org evaluate push-only: POSTs the policy', () => {
    const f = fake({ visibility: 'public', policies: [ORG_EVAL_PUSH], noRuleset: true });
    run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect(posts(f.sent)).toBe(1);
  });
  test('H5 ours disabled + active org ~ALL allowing prt: allowed, no POST', () => {
    const f = fake({ visibility: 'public', policies: [{ ...ALLOW, enforcement: 'disabled' }, pol(['~ALL'], ['pull_request_target', 'push'], [], { name: 'org', source_type: 'Organization' })] });
    run(() => apply(gs(), 'o/r', true, false, false, f.host)); expect(posts(f.sent)).toBe(0);
  });
  test('H6 allowing first, blocking second: blocked', () => { expect(v([ALLOW, pol(['~ALL'], ['push'])])).toBe(false); });
  test('H7 150 policies listed 100: unknown, no POST, verify exit 0', () => {
    const many = Array.from({ length: 150 }, (_, i) => pol([`.github/workflows/x${i}.yml`], ['push'], [], { name: `p${i}` }));
    const f = fake({ visibility: 'public', policies: many });
    const orig = f.host.read; f.host.read = (p, a) => { const r = orig(p, a) as { policies?: unknown[] } | null; if (p === LIST && r?.policies) { return { ...r, policies: r.policies.slice(0, 100) }; } return r; };
    expect(readActionsPolicies(f.host.read, 'o/r')).toBeNull();
    run(() => apply(gs(), 'o/r', true, false, false, f.host)); expect(posts(f.sent)).toBe(0);
    expect(run(() => verify(gs(), 'o/r', false, f.host)).code).toBe(0);
  });
  test('H8 POST 422: exit 1, no ruleset write', () => {
    const f = fake({ visibility: 'public', policies: [], noRuleset: true });
    f.host.send = (m, p) => { f.sent.push({ method: m, path: p }); return p.endsWith('actions/policies') ? { ok: false, error: 'HTTP 422' } : { ok: true, error: '' }; };
    const a = run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect({ code: a.code, rs: rs(f.sent) }).toEqual({ code: 1, rs: 0 });
    expect(a.out).toContain('No ruleset written');
  });
  test('H9 detail null only: verify exit 0 with info, apply no POST', () => {
    const f = fake({ visibility: 'public', policies: [ALLOW], detailNullFor: [1] });
    expect(run(() => verify(gs(), 'o/r', false, f.host)).code).toBe(0);
    run(() => apply(gs(), 'o/r', true, false, false, f.host)); expect(posts(f.sent)).toBe(0);
  });
  test('H10 second --yes with unique names creates nothing and exits 0', () => {
    const f = fake({ visibility: 'public', policies: [], uniqueNames: true, noRuleset: true });
    expect(run(() => apply(gs(), 'o/r', true, false, false, f.host)).code).toBe(0);
    const before = posts(f.sent);
    expect(run(() => apply(gs(), 'o/r', true, false, false, f.host)).code).toBe(0);
    expect({ before, after: posts(f.sent) }).toEqual({ before: 1, after: 1 });
  });
  test('H11 verify exit codes: public none=1, private=0, allowed=0', () => {
    expect(run(() => verify(gs(), 'o/r', false, fake({ visibility: 'public', policies: [] }).host)).code).toBe(1);
    expect(run(() => verify(gs(), 'o/r', false, fake({ visibility: 'private', policies: [] }).host)).code).toBe(0);
    expect(run(() => verify(gs(), 'o/r', false, fake({ visibility: 'public', policies: [ALLOW] }).host)).code).toBe(0);
  });
  test('H12 ours renamed target (active, include ci.yml): apply sends no POST and says the name is taken', () => {
    const f = fake({ visibility: 'public', policies: [{ ...ALLOW, conditions: { workflow_path: { include: ['.github/workflows/ci.yml'], exclude: [] } } }], uniqueNames: true, noRuleset: true });
    const a = run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect({ code: a.code, posts: posts(f.sent), rulesetWrites: rs(f.sent) }).toEqual({ code: 0, posts: 0, rulesetWrites: 1 });
    expect(a.out).toContain('is taken by a policy that does not cover');
    const v = run(() => verify(gs(), 'o/r', false, f.host));
    expect(v.out).toContain('is taken by a policy that does not cover');
    expect(v.out).not.toContain('apply --yes creates');
  });
  test('H13 dry run with policy to create: nothing sent, payload printed', () => {
    const f = fake({ visibility: 'public', policies: [], noRuleset: true });
    const a = run(() => apply(gs(), 'o/r', false, false, false, f.host));
    expect(f.sent).toEqual([]); expect(a.out).toContain('"pull_request_target"');
  });
  test('H14 active policy, prt allowed, exclude has evidence.yml (via glob): does not apply -> create', () => {
    expect(actionsPolicyStep('public', EVIDENCE, () => [pol(['~ALL'], ['pull_request_target'], ['.github/workflows/evid*.yml'])] as never).action).toBe('create');
  });
  test('H15 plan output names the public condition and the payload agrees with apply', () => {
    const p = JSON.parse(planReport(gs(), EVIDENCE, requiredCheckContexts(EVIDENCE) as never));
    expect(p.actions_policy.send).toContain('actions/policies');
    expect(JSON.parse(planReport(gs(), null, [] as never)).actions_policy).toContain('none');
  });
});
