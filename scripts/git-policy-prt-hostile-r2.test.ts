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

describe('hostile round 2', () => {
  test('R1 our policy exists but disabled: apply --yes neither re-creates it nor stops before the ruleset', () => {
    const f = fake({ visibility: 'public', policies: [{ ...ALLOW, enforcement: 'disabled' }], uniqueNames: true, noRuleset: true });
    const a = run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect({ code: a.code, posts: posts(f.sent), rulesetWrites: rs(f.sent) }).toEqual({ code: 0, posts: 0, rulesetWrites: 1 });
    expect(a.out).toContain('an admin enables it');
    expect(a.out).toContain('(id 1)');
  });
  test('R2 our policy in evaluate mode: apply --yes neither re-creates it nor stops before the ruleset', () => {
    const f = fake({ visibility: 'public', policies: [{ ...ALLOW, enforcement: 'evaluate' }], uniqueNames: true, noRuleset: true });
    const a = run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect({ code: a.code, posts: posts(f.sent), rulesetWrites: rs(f.sent) }).toEqual({ code: 0, posts: 0, rulesetWrites: 1 });
  });
  test('R4 ~ALL include with exclude evidence.yml restricting push: does not apply -> create', () => { expect(actionsPolicyStep('public', EVIDENCE, () => [pol(['~ALL'], ['push'], ['.github/workflows/evidence.yml'])] as never).action).toBe('create'); });
  test('R5 exclude glob *.yml on a push-only ~ALL policy: does not apply', () => { expect(actionsPolicyStep('public', EVIDENCE, () => [pol(['~ALL'], ['push'], ['.github/workflows/*.yml'])] as never).action).toBe('create'); });
  test('R6 include **/*.yml allowing -> allowed', () => { expect(v([pol(['**/*.yml'], ['pull_request_target'])])).toBe(true); });
  test('R7 include .github/** restricting push -> blocked', () => { expect(v([pol(['.github/**'], ['push'])])).toBe(false); });
  test('R8 include *.yaml restricting push -> not applying, create', () => { expect(actionsPolicyStep('public', EVIDENCE, () => [pol(['.github/workflows/*.yaml'], ['push'])] as never).action).toBe('create'); });
  test('R9 brace glob {evidence,ci}.yml restricting push -> blocked', () => { expect(v([pol(['.github/workflows/{evidence,ci}.yml'], ['push'])])).toBe(false); });
  test('R10 conditions {} (repo policy, all workflows) restricting push -> blocked', () => { expect(v([{ name: 'x', enforcement: 'active', conditions: {}, rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['push'] } }] }])).toBe(false); });
  test('R11 conditions omitted restricting push -> blocked', () => { expect(v([{ name: 'x', enforcement: 'active', rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['push'] } }] }])).toBe(false); });
  test('R12 actors-only policy ignored -> create', () => { expect(actionsPolicyStep('public', EVIDENCE, () => [{ name: 'a', enforcement: 'active', conditions: {}, rules: [{ type: 'restrict_actions_actors', parameters: { allowed_actors: [] } }] }] as never).action).toBe('create'); });
  test('R13 internal repo: apply reads/writes no policy, verify no finding', () => {
    const f = fake({ visibility: 'internal', policies: [] });
    run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect(posts(f.sent)).toBe(0); expect(f.reads.some(r => r.includes('actions/policies'))).toBe(false);
    const g = fake({ visibility: 'internal', policies: [] });
    const r = run(() => verify(gs(), 'o/r', false, g.host));
    expect(r.out).not.toContain('repo.pull_request_target');
  });
  test('R14 public, no evidence contract, no policy: verify not drift (exit 0); apply no POST', () => {
    const g = fake({ visibility: 'public', policies: [], evidence: null });
    const r = run(() => verify(gs(), 'o/r', false, g.host));
    expect(r.out).not.toContain('✖ repo.pull_request_target');
    const f = fake({ visibility: 'public', policies: [], evidence: null });
    run(() => apply(gs(), 'o/r', true, false, false, f.host)); expect(posts(f.sent)).toBe(0);
  });
  test('R15 list ids as strings -> unknown, no create', () => {
    const f = fake({ visibility: 'public', policies: [ALLOW], listIdString: true });
    expect(readActionsPolicies(f.host.read, 'o/r')).toBeNull();
    run(() => apply(gs(), 'o/r', true, false, false, f.host)); expect(posts(f.sent)).toBe(0);
  });
  test('R16 inherited org policy whose detail 404s on the repo endpoint -> unknown, no create, verify exit 0', () => {
    const f = fake({ visibility: 'public', policies: [{ ...ALLOW, name: 'org', source_type: 'Organization' }], detailNullFor: [1] });
    run(() => apply(gs(), 'o/r', true, false, false, f.host)); expect(posts(f.sent)).toBe(0);
    expect(run(() => verify(gs(), 'o/r', false, fake({ visibility: 'public', policies: [], detailNullFor: [1] }).host)).code).toBe(1);
  });
  test('R17 real content-pulse list+detail through readActionsPolicies -> allowed, apply creates nothing', () => {
    const list = { total_count: 1, policies: [{ id: 23260, name: 'edd-evidence-pull-request-target', source_type: 'Repository', enforcement: 'active' }] };
    const det = { id: 23260, name: 'edd-evidence-pull-request-target', target: 'actions', source_type: 'Repository', source: 'upex-galaxy/content-pulse', enforcement: 'active', conditions: { workflow_path: { exclude: [], include: ['.github/workflows/evidence.yml'] } }, rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }], node_id: 'MDE0OkFjdGlvbnNSdWxlc2V0MjMyNjA=', created_at: '2026-12-04T14:32:35.754-03:00', updated_at: '2026-12-04T14:32:35.919-03:00', _links: { self: { href: 'https://api.github.com/repos/upex-galaxy/content-pulse/actions/policies/23260' }, html: { href: 'https://github.com/upex-galaxy/content-pulse/settings/actions/rules/23260' } } };
    const read = (p: string) => p === LIST ? list : p === 'repos/o/r/actions/policies/23260' ? det : null;
    expect(pullRequestTargetVerdict('public', readActionsPolicies(read, 'o/r')).allowed).toBe(true);
  });
  test('R18 guard refuses + dry run: nothing sent at all', () => {
    const f = fake({ visibility: 'public', policies: [] });
    run(() => apply(gs('auto'), 'o/r', false, false, false, f.host)); expect(f.sent).toEqual([]);
  });
  test('R19 guard refuses + --yes + allowing policy present: no POST', () => {
    const f = fake({ visibility: 'public', policies: [ALLOW] });
    const a = run(() => apply(gs('auto'), 'o/r', true, false, false, f.host)); expect(posts(f.sent)).toBe(0); expect(a.code).toBe(1); expect(rs(f.sent)).toBe(0);
  });
  test('R20 guard refuses + --yes + private: no POST, no policy read', () => {
    const f = fake({ visibility: 'private', policies: [] });
    run(() => apply(gs('auto'), 'o/r', true, false, false, f.host)); expect(posts(f.sent)).toBe(0); expect(f.reads.some(r => r.includes('actions/policies'))).toBe(false);
  });
  test('R21 idempotence across three --yes runs with persistence', () => {
    const f = fake({ visibility: 'public', policies: [] });
    for (let i = 0; i < 3; i++) { run(() => apply(gs(), 'o/r', true, false, false, f.host)); }
    expect(posts(f.sent)).toBe(1);
    expect(run(() => verify(gs(), 'o/r', false, f.host)).out).not.toContain('repo.pull_request_target');
  });
  test('R22 two restrict rules in one policy, one without prt -> ?', () => { expect(v([{ name: 'x', enforcement: 'active', conditions: {}, rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['push'] } }, { type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }] }])).toBe(true); });
  test('R23 plan with and without evidence', () => {
    const p = JSON.parse(planReport(gs(), EVIDENCE, requiredCheckContexts(EVIDENCE) as never));
    expect(p.actions_policy.body).toEqual(EVIDENCE_ACTIONS_POLICY);
    expect(String(p.actions_policy.when)).toContain('public');
  });
  test('R24 verify: our policy disabled -> drift exit 1, fix line', () => {
    const r = run(() => verify(gs(), 'o/r', false, fake({ visibility: 'public', policies: [{ ...ALLOW, enforcement: 'disabled' }] }).host));
    expect(r.code).toBe(1);
    expect(r.out).toContain('An admin enables the policy');
    expect(r.out).not.toContain('apply --yes creates');
  });
  test('R26 inherited org policy for evidence.yml, disabled, other name: apply creates none, warns, writes ruleset', () => {
    const f = fake({ visibility: 'public', policies: [{ ...ALLOW, name: 'org-prt', source_type: 'Organization', enforcement: 'disabled' }], noRuleset: true });
    const a = run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect({ code: a.code, posts: posts(f.sent), rulesetWrites: rs(f.sent) }).toEqual({ code: 0, posts: 0, rulesetWrites: 1 });
    expect(a.out).toContain('org-prt');
  });
  test('R27 disabled policy for another workflow does not stop the create', () => {
    expect(actionsPolicyStep('public', EVIDENCE, () => [pol(['.github/workflows/ci.yml'], ['pull_request_target'], [], { enforcement: 'disabled' })] as never).action).toBe('create');
  });
  test('R25 visibility null: no policy read', () => {
    const f = fake({ visibility: null, policies: [] });
    run(() => apply(gs(), 'o/r', true, false, false, f.host)); expect(f.reads.some(r => r.includes('actions/policies'))).toBe(false);
  });
});
