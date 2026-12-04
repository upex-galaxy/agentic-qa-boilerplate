import type { EvidenceContract, GitStrategy, PolicyHost } from './git-policy.ts';
import { describe, expect, spyOn, test } from 'bun:test';
import { actionsPolicyStep, apply, buildRules, effectiveForApply, pullRequestTargetVerdict, readActionsPolicies, requiredCheckContexts, RULESET_NAME, verify } from './git-policy.ts';

const EVIDENCE: EvidenceContract = { static: [{ id: 'lint', cmd: 'bun run lint', where: ['pre-push', 'ci'] }] };
const ALLOW = { name: 'edd-evidence-pull-request-target', source_type: 'Repository', enforcement: 'active', conditions: { workflow_path: { include: ['.github/workflows/evidence.yml'], exclude: [] } }, rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }] };
const gs = (): GitStrategy => (({ strategy: 'solo-main', branches: { production: 'main', integration: null, ephemeral_pattern: null }, protected: ['main'], decisions: { promote_method: 'n/a', feature_merge: 'n/a', hotfix_policy: 'n/a' }, policy: { direct_push_to_protected: 'forbidden', merge_mode: 'manual', admin_bypass: true, require_pr_reviews: 1 }, meta: { strategy_source: 'chosen' } }));
const RULES = buildRules(effectiveForApply(gs()), false, [], requiredCheckContexts(EVIDENCE), null);
const LIST = 'repos/o/r/actions/policies?per_page=100';
interface Opts { visibility?: unknown, visibilitySeq?: unknown[], policies: Record<string, unknown>[] | null, total?: number, listed?: number, detailNull?: boolean, postFails?: string, persist?: boolean }
function fake(o: Opts) {
  const sent: { method: string, path: string }[] = [];
  const reads: string[] = [];
  const pols = o.policies === null ? null : [...o.policies];
  let vi = 0;
  const host: PolicyHost = {
    read: (path) => {
      reads.push(path);
      if (path === 'repos/o/r') {
        const v = o.visibilitySeq ? o.visibilitySeq[Math.min(vi++, o.visibilitySeq.length - 1)] : o.visibility;
        return { allow_auto_merge: false, allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: true, ...(v === undefined ? {} : { visibility: v }), default_branch: 'main' };
      }
      if (path === 'repos/o/r/rulesets') { return [{ id: 1, name: RULESET_NAME }]; }
      if (path === 'repos/o/r/rulesets/1') { return { id: 1, name: RULESET_NAME, enforcement: 'active', conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } }, rules: RULES, bypass_actors: [{ actor_type: 'OrganizationAdmin', bypass_mode: 'always' }] }; }
      if (path === 'repos/o/r/rules/branches/main') { return RULES; }
      if (path === 'repos/o/r/actions/permissions/workflow') { return { can_approve_pull_request_reviews: false }; }
      if (pols === null) { return null; }
      if (path === LIST) { const shown = pols.slice(0, o.listed ?? 100); return { total_count: o.total ?? pols.length, policies: shown.map((p, i) => ({ id: i + 1, name: p.name })) }; }
      const m = /^repos\/o\/r\/actions\/policies\/(\d+)$/.exec(path);
      if (m) { if (o.detailNull) { return null; } const p = pols[Number(m[1]) - 1]; return p ? { id: Number(m[1]), ...p } : null; }
      return null;
    },
    classic: () => 1,
    send: (method, path, body) => {
      sent.push({ method, path });
      if (path.endsWith('actions/policies') && o.postFails) { return { ok: false, error: o.postFails }; }
      if (path.endsWith('actions/policies') && o.persist && pols) { pols.push({ source_type: 'Repository', ...(body as object) }); }
      return { ok: true, error: '' };
    },
    codeowners: false,
    evidence: EVIDENCE,
  };
  return { host, sent, reads };
}
function run(fn: () => number) {
  const lines: string[] = []; const s = spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); }); const e = spyOn(console, 'error').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); }); const w = spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); }); try { return { code: fn(), out: Bun.stripANSI(lines.join('\n')) }; }
  finally { s.mockRestore(); e.mockRestore(); w.mockRestore(); }
}
const posts = (sent: { path: string }[]) => sent.filter(s => s.path.endsWith('actions/policies')).length;
const v = (p: Record<string, unknown>[]) => pullRequestTargetVerdict('public', p).allowed;
const pol = (include: string[], events: string[], extra: Record<string, unknown> = {}) => ({ name: 'p', enforcement: 'active', conditions: { workflow_path: { include, exclude: [] } }, rules: [{ type: 'restrict_action_events', parameters: { allowed_events: events } }], ...extra });

describe('hostile', () => {
  test('H1 visibility missing: nothing read, nothing written, verify no finding', () => {
    const f = fake({ visibility: undefined, policies: [] });
    const a = run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect(posts(f.sent)).toBe(0);
    expect(f.reads.some(r => r.includes('actions/policies'))).toBe(false);
    const g = fake({ visibility: undefined, policies: [] });
    const r = run(() => verify(gs(), 'o/r', false, g.host));
    expect(r.out).not.toContain('repo.pull_request_target');
    expect({ apply: a.code, verify: r.code }).toEqual({ apply: 0, verify: 0 });
  });
  test('H2 public flipped to private between calls: apply reads repo once, consistent', () => {
    const f = fake({ visibilitySeq: ['public', 'private'], policies: [] });
    const a = run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect({ repoReads: f.reads.filter(r => r === 'repos/o/r').length, posts: posts(f.sent), code: a.code }).toEqual({ repoReads: 1, posts: 1, code: 0 });
  });
  test('H3 pagination: 35 policies all listed in one page of 100', () => {
    const many = Array.from({ length: 34 }, (_, i) => pol([`.github/workflows/other${i}.yml`], ['push'])).concat([ALLOW]);
    const f = fake({ visibility: 'public', policies: many });
    expect(pullRequestTargetVerdict('public', readActionsPolicies(f.host.read, 'o/r')).allowed).toBe(true);
  });
  test('H4 pagination: total 150 but 100 listed -> unknown, no create', () => {
    const many = Array.from({ length: 150 }, (_, i) => pol([`x${i}`], ['push']));
    const f = fake({ visibility: 'public', policies: many, listed: 100 });
    const a = run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect(posts(f.sent)).toBe(0); expect(a.code).toBe(0); expect(a.out).toContain('could not be read');
  });
  test('H5 403 on detail call only -> unknown, no create, verify note not drift', () => {
    const f = fake({ visibility: 'public', policies: [ALLOW], detailNull: true });
    const a = run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect(posts(f.sent)).toBe(0); expect(a.code).toBe(0);
    const g = fake({ visibility: 'public', policies: [ALLOW], detailNull: true });
    const r = run(() => verify(gs(), 'o/r', false, g.host));
    expect(r.out).not.toContain('✖ repo.pull_request_target'); expect(r.code).toBe(0);
  });
  test('H6 POST 422 -> exit 1, error shown, no ruleset written after it', () => {
    const f = fake({ visibility: 'public', policies: [], postFails: 'HTTP 422 Validation failed' });
    const a = run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect(a.code).toBe(1); expect(a.out).toContain('422');
    expect(f.sent).toEqual([{ method: 'POST', path: 'repos/o/r/actions/policies' }]);
    expect(a.out).toContain('No ruleset written');
  });
  test('H7 apply re-run idempotent: second --yes creates nothing', () => {
    const f = fake({ visibility: 'public', policies: [], persist: true });
    run(() => apply(gs(), 'o/r', true, false, false, f.host));
    run(() => apply(gs(), 'o/r', true, false, false, f.host));
    expect(posts(f.sent)).toBe(1);
  });
  test('H8 verify exit codes', () => {
    const codes = [fake({ visibility: 'public', policies: [] }), fake({ visibility: 'public', policies: [ALLOW] }), fake({ visibility: 'private', policies: [] }), fake({ visibility: 'public', policies: null })].map(f => run(() => verify(gs(), 'o/r', false, f.host)).code);
    expect(codes).toEqual([1, 0, 0, 0]);
  });
  test('H9 real content-pulse policy 23260 detail -> allowed', () => {
    const real = JSON.parse('{"id":23260,"name":"edd-evidence-pull-request-target","target":"actions","source_type":"Repository","source":"upex-galaxy/content-pulse","enforcement":"active","conditions":{"workflow_path":{"exclude":[],"include":[".github/workflows/evidence.yml"]}},"rules":[{"type":"restrict_action_events","parameters":{"allowed_events":["pull_request_target"]}}],"node_id":"MDE0OkFjdGlvbnNSdWxlc2V0MjMyNjA=","created_at":"2026-12-04T14:32:35.754-03:00","updated_at":"2026-12-04T14:32:35.919-03:00","_links":{"self":{"href":"https://api.github.com/repos/upex-galaxy/content-pulse/actions/policies/23260"},"html":{"href":"https://github.com/upex-galaxy/content-pulse/settings/actions/rules/23260"}}}');
    expect(v([real])).toBe(true);
  });
  test('H10 include glob .github/workflows/*.yml allowing -> allowed', () => { expect(v([pol(['.github/workflows/*.yml'], ['pull_request_target'])])).toBe(true); });
  test('H11 include ~ALL allowing (org, no specific path) -> allowed', () => { expect(v([pol(['~ALL'], ['pull_request_target', 'push'], { source_type: 'Organization' })])).toBe(true); });
  test('H12 include ~ALL restricting to push -> not allowed (blocked)', () => { expect(pullRequestTargetVerdict('public', [pol(['~ALL'], ['push'])] as never).blockedBy).toBeDefined(); });
  test('H13 include ~ALL restricting to push plus our allow -> still blocked', () => { expect(v([pol(['~ALL'], ['push']), ALLOW])).toBe(false); });
  test('H14 exclude evidence.yml on a push-only policy -> does not apply, create', () => { expect(actionsPolicyStep('public', EVIDENCE, () => [{ ...pol([], ['push']), conditions: { workflow_path: { include: [], exclude: ['.github/workflows/evidence.yml'] } } }] as never).action).toBe('create'); });
  test('H15 evaluate-mode allowing policy does not allow, and apply creates none over it -> blocked', () => { expect(actionsPolicyStep('public', EVIDENCE, () => [{ ...ALLOW, enforcement: 'evaluate' }] as never)).toMatchObject({ action: 'blocked', paused: true }); });
  test('H16 disabled allowing policy does not allow, and apply creates none over it -> blocked', () => { expect(actionsPolicyStep('public', EVIDENCE, () => [{ ...ALLOW, enforcement: 'disabled' }] as never)).toMatchObject({ action: 'blocked', paused: true }); });
  test('H17 policy allowing other events but not prt -> blocked, apply creates nothing, verify drift', () => {
    const f = fake({ visibility: 'public', policies: [pol(['.github/workflows/evidence.yml'], ['push', 'pull_request'])] });
    run(() => apply(gs(), 'o/r', true, false, false, f.host)); expect(posts(f.sent)).toBe(0);
    const g = fake({ visibility: 'public', policies: [pol(['.github/workflows/evidence.yml'], ['push', 'pull_request'])] });
    expect(run(() => verify(gs(), 'o/r', false, g.host)).code).toBe(1);
  });
  test('H18 inherited org policy with empty include (all workflows) allowing prt -> allowed', () => { expect(v([pol([], ['pull_request_target'], { source_type: 'Organization' })])).toBe(true); });
  test('H19 dry run sends nothing at all', () => { const f = fake({ visibility: 'public', policies: [] }); run(() => apply(gs(), 'o/r', false, false, false, f.host)); expect(f.sent).toEqual([]); });
});
