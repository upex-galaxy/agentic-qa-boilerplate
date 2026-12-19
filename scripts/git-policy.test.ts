/**
 * Regression tests for `scripts/git-policy.ts`.
 *
 * Two defects, one test file:
 *
 * 1. ACCEPTED DIVERGENCES. `.agents/project.yaml` lists
 *    `git_strategy.policy.accepted_divergences`, and `AGENTS.md` → "Git Strategy"
 *    promises that `verify` reports a listed divergence as ACCEPTED and exits 0,
 *    and that `apply` carries the host's side of an accepted field forward
 *    instead of deriving it away. `classifyAccepted` and `buildRules` hold that
 *    promise; until they were tested, nothing did.
 *
 * 2. THE BYPASS READ. GitHub serves `bypass_actors` only to a caller with admin
 *    rights on the repository. A non-admin receives the SAME, unchanged ruleset
 *    with that key omitted. `verify` coerced the missing key to `[]`, concluded
 *    "no admin bypass is configured", and reported `admin_bypass declared: true /
 *    enforced: false` — exit 1, blocking `repo:check` and the pre-push hook on
 *    any machine whose active `gh` account had drifted to a second identity.
 *    Nothing on the host had changed; only the reader had.
 *
 * The bypass fixtures below are TRIMMED COPIES OF REAL RESPONSES, captured on
 * 2026-09-18 from `gh api repos/upex-galaxy/agentic-qa-boilerplate/rulesets/16809531`
 * under two accounts, against one ruleset whose `updated_at` was three days old
 * in both readings. That identity is the entire point: same ruleset, two shapes.
 */

import type { AcceptedDivergence, EvidenceContract, Finding, GitStrategy, HostRuleset, PolicyHost, Rule } from './git-policy.ts';
import { readFileSync } from 'node:fs';

import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, spyOn, test } from 'bun:test';

import { format, resolveConfig } from 'prettier';

import { parse as parseYaml } from 'yaml';

import { applyInsertions, planInsertions } from '../cli/lib/agents-schema.ts';

import {
  acceptedFields,
  actionsApprovalFinding,
  actionsPolicyStep,
  actionsSettingsPatch,
  apply,
  applyJudgeApp,
  approvedFromReviews,
  assessBypass,
  baseStrategy,
  branchStrategy,
  buildRules,
  classifyAccepted,
  detectLoosening,
  DIRECT_PUSH_VALUES,
  directPushDeclared,
  directPushOpen,
  directPushPolicy,
  EDD_CHECK,
  eddGateReady,
  effectiveForApply,
  enforceAdminsFinding,
  EVIDENCE_ACTIONS_POLICY,
  evidenceGuard,
  evidenceWorkflowWarning,
  expectedApprovals,
  headChecksVerdict,
  hostRequiresApproval,
  hostRulesetOf,
  JUDGE_APP_VARIABLE,
  JUDGE_WORKFLOW,
  judgeAppId,
  judgeAppSource,
  judgeVariablesFinding,
  judgeVariablesSet,
  lineDiff,
  MANAGED_RULE_TYPES,
  mapLoosening,
  mapLooseningFinding,
  mapLooseningLine,
  MERGE_MODES,
  mergeContractRef,
  mergeDecision,
  mergeGuard,
  mergeMethodWidening,
  mergeMode,
  mergeModeDeclared,
  mergeModeFor,
  migrationFor,
  missingCheckRuns,
  missingRequiredChecks,
  planRefInclude,
  policyGroups,
  prHeadCheckRuns,
  protectedBranches,
  pullRequestModeParams,
  pullRequestTargetFinding,
  pullRequestTargetVerdict,
  refCoverageFinding,
  refLoosening,
  repoSettingsPatch,
  requiredCheckContexts,
  requiredChecksFinding,
  resolveIntegrationId,
  RULESET_NAME,
  rulesetBody,
  rulesetCovers,
  rulesetCoversBranch,
  rulesetIncludeOf,
  slugFromRemote,
  softenUndeclared,
  spliceKeys,
  spliceListItems,
  spliceMigration,
  statusChecksManaged,
  strategyForVerify,
  strictestRules,
  tipCheckRuns,
  verify,
  verifyExitCode,
} from './git-policy.ts';

import { BranchPolicyError } from './lib/edd/branch-policy.ts';

const ACCEPTED_DIRECT_PUSH: AcceptedDivergence = {
  field: 'main.direct_push_to_protected',
  enforced: 'blocked (pull_request rule)',
  accepted: '2026-08-21',
  reason: 'Admin credential pushes directly; the host rule protects everyone else.',
};

function strategy(overrides: Partial<GitStrategy['policy']> = {}): GitStrategy {
  return {
    strategy: 'solo-main',
    branches: { production: 'main', integration: null, ephemeral_pattern: null },
    protected: ['main'],
    decisions: { promote_method: 'n/a', feature_merge: 'n/a', hotfix_policy: 'n/a' },
    policy: { direct_push_to_protected: 'allowed', admin_bypass: true, require_pr_reviews: 1, ...overrides },
    meta: {},
  };
}

function directPushDrift(): Finding {
  return {
    severity: 'drift',
    field: 'main.direct_push_to_protected',
    declared: 'allowed',
    enforced: 'blocked (a pull_request rule covers this branch)',
  };
}

const HOST_PR_RULE: Rule = {
  type: 'pull_request',
  parameters: { required_approving_review_count: 1, allowed_merge_methods: ['merge'] },
};

describe('classifyAccepted: a signed-off divergence is not drift', () => {
  test('a drift listed in accepted_divergences becomes ACCEPTED', () => {
    const findings = [directPushDrift()];
    const byField = classifyAccepted(findings, [ACCEPTED_DIRECT_PUSH]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe('accepted');
    expect(byField.get('main.direct_push_to_protected')?.reason).toContain('Admin credential');
  });

  test('a drift NOT listed stays a drift', () => {
    const other: Finding = { severity: 'drift', field: 'main.require_pr_reviews', declared: '0', enforced: '1' };
    const findings = [other, directPushDrift()];
    classifyAccepted(findings, [ACCEPTED_DIRECT_PUSH]);
    expect(findings.map(f => f.severity)).toEqual(['drift', 'accepted']);
  });

  test('an entry with no matching drift is reported as a STALE info finding', () => {
    const findings: Finding[] = [];
    classifyAccepted(findings, [ACCEPTED_DIRECT_PUSH]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe('info');
    expect(findings[0]?.field).toBe('main.direct_push_to_protected');
    expect(findings[0]?.enforced).toContain('STALE');
  });

  test('a field whose host side was UNKNOWN cannot prove its acceptance stale', () => {
    const accepted: AcceptedDivergence = { field: 'admin_bypass', reason: 'org policy' };
    const findings: Finding[] = [{ severity: 'info', unknown: true, field: 'admin_bypass', declared: 'true', enforced: 'UNKNOWN' }];
    classifyAccepted(findings, [accepted]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.enforced).toBe('UNKNOWN');
  });

  test('no accepted list leaves every finding untouched', () => {
    const findings = [directPushDrift()];
    classifyAccepted(findings, []);
    expect(findings[0]?.severity).toBe('drift');
  });

  test('entries without a field are ignored, not matched', () => {
    const findings = [directPushDrift()];
    classifyAccepted(findings, [{ field: '' }]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe('drift');
  });
});

describe('acceptedFields', () => {
  test('lists the field of every well-formed entry', () => {
    const gs = strategy({ accepted_divergences: [ACCEPTED_DIRECT_PUSH, { field: '' }] });
    expect(acceptedFields(gs)).toEqual(['main.direct_push_to_protected']);
  });

  test('an absent list is empty', () => {
    expect(acceptedFields(strategy())).toEqual([]);
  });
});

describe('buildRules: apply never bulldozes an accepted divergence', () => {
  test('accepted direct_push_to_protected carries the host pull_request rule forward verbatim', () => {
    const gs = strategy({ accepted_divergences: [ACCEPTED_DIRECT_PUSH] });
    const rules = buildRules(gs, false, [HOST_PR_RULE]);
    expect(rules.find(r => r.type === 'pull_request')).toBe(HOST_PR_RULE);
  });

  test('without the acceptance, `allowed` derives NO pull_request rule', () => {
    const rules = buildRules(strategy(), false, [HOST_PR_RULE]);
    expect(rules.some(r => r.type === 'pull_request')).toBe(false);
  });

  test('under a declared auto merge_mode the carried rule takes the mode approvals (a loosening of the host)', () => {
    const gs = strategy({ accepted_divergences: [ACCEPTED_DIRECT_PUSH], merge_mode: 'auto' });
    const pr = buildRules(gs, false, [HOST_PR_RULE]).find(r => r.type === 'pull_request');
    expect(pr?.parameters).toMatchObject({ ...HOST_PR_RULE.parameters, required_approving_review_count: 0, require_last_push_approval: false });
    expect(detectLoosening([HOST_PR_RULE], [pr!], 'o/r', 'main').join(' ')).toContain('approval');
  });

  test('under a declared human-approves merge_mode the carried rule requires the last-push approval', () => {
    const gs = strategy({ accepted_divergences: [ACCEPTED_DIRECT_PUSH], merge_mode: 'human-approves', require_pr_reviews: 2 });
    const pr = buildRules(gs, false, [HOST_PR_RULE]).find(r => r.type === 'pull_request');
    expect(pr?.parameters).toMatchObject({ required_approving_review_count: 2, require_last_push_approval: true });
  });

  test('accepted with no host rule derives none either', () => {
    const gs = strategy({ accepted_divergences: [ACCEPTED_DIRECT_PUSH] });
    expect(buildRules(gs, false, []).some(r => r.type === 'pull_request')).toBe(false);
  });
});

/** Read by an account WITH admin rights: the key is present and populated. */
const PRIVILEGED = {
  id: 16809531,
  name: 'ProtectPublic',
  enforcement: 'active',
  updated_at: '2026-09-15T16:22:43.134-03:00',
  bypass_actors: [
    { actor_id: null, actor_type: 'OrganizationAdmin', bypass_mode: 'always' },
    { actor_id: 91127281, actor_type: 'User', bypass_mode: 'always' },
  ],
  current_user_can_bypass: 'always',
};

/** Read by an account WITHOUT admin rights: no `bypass_actors` key at all. */
const UNPRIVILEGED = {
  id: 16809531,
  name: 'ProtectPublic',
  enforcement: 'active',
  updated_at: '2026-09-15T16:22:43.134-03:00',
  current_user_can_bypass: 'never',
};

describe('assessBypass — the reader, not the ruleset', () => {
  test('an admin reading a populated bypass list gets a KNOWN answer', () => {
    const r = assessBypass(PRIVILEGED);
    expect(r.known).toBe(true);
    if (!r.known) { return; }
    expect(r.hasAdminBypass).toBe(true);
    expect(r.actors).toHaveLength(2);
  });

  test('a non-admin gets UNKNOWN, never "no bypass actors" — the regression', () => {
    const r = assessBypass(UNPRIVILEGED);
    expect(r.known).toBe(false);
    if (r.known) { return; }
    expect(r.currentUserCanBypass).toBe('never');
    // The message has to name the cause, or the reader re-litigates the host.
    expect(r.reason).toContain('bypass_actors');
    expect(r.reason).toContain('current_user_can_bypass: never');
  });

  test('the discriminator is the SHAPE of the field, not its length', () => {
    // A privileged read of a ruleset with no bypass actors is a present, EMPTY
    // array. Treating that as "unknown" would be the opposite bug: a genuinely
    // removed bypass would stop being reported.
    const empty = assessBypass({ ...PRIVILEGED, bypass_actors: [], current_user_can_bypass: 'always' });
    expect(empty.known).toBe(true);
    if (!empty.known) { return; }
    expect(empty.hasAdminBypass).toBe(false);
  });

  test('an explicit null bypass_actors is unknown, not empty', () => {
    const r = assessBypass({ ...UNPRIVILEGED, bypass_actors: null });
    expect(r.known).toBe(false);
  });

  test('an unreadable ruleset (403 / 404 / offline) is unknown, not empty', () => {
    const r = assessBypass(null);
    expect(r.known).toBe(false);
    if (r.known) { return; }
    expect(r.currentUserCanBypass).toBeNull();
    expect(r.reason).toContain('could not be read');
  });

  test('a repository-role bypass counts as admin bypass', () => {
    const r = assessBypass({ bypass_actors: [{ actor_type: 'RepositoryRole', bypass_mode: 'always' }] });
    expect(r.known).toBe(true);
    if (!r.known) { return; }
    expect(r.hasAdminBypass).toBe(true);
  });

  test('a non-admin actor list does not masquerade as admin bypass', () => {
    const r = assessBypass({ bypass_actors: [{ actor_type: 'User', bypass_mode: 'pull_requests_only' }] });
    expect(r.known).toBe(true);
    if (!r.known) { return; }
    expect(r.hasAdminBypass).toBe(false);
  });

  test('a response with no privilege hint still degrades to unknown', () => {
    const r = assessBypass({ id: 1, name: 'X' } as Record<string, unknown>);
    expect(r.known).toBe(false);
    if (r.known) { return; }
    expect(r.currentUserCanBypass).toBeNull();
  });
});

describe('slugFromRemote: only a GitHub origin has host rules to read', () => {
  test('https and ssh GitHub remotes resolve to owner/repo', () => {
    expect(slugFromRemote('https://github.com/acme/qa.git')).toBe('acme/qa');
    expect(slugFromRemote('git@github.com:acme/qa.git')).toBe('acme/qa');
  });

  test('a local bare repo or another host resolves to nothing (verify then warns and exits 0)', () => {
    expect(slugFromRemote('/tmp/origin.git')).toBeNull();
    expect(slugFromRemote('https://gitlab.com/acme/qa.git')).toBeNull();
  });
});

describe('verifyExitCode: drift blocks only a chosen policy', () => {
  test('a chosen strategy with drift blocks', () => {
    expect(verifyExitCode(2, 'chosen')).toBe(1);
  });

  // A new project ships the inherited default and a repo with no ruleset yet:
  // blocking there refused its first push.
  test('an inherited strategy with drift warns and passes', () => {
    expect(verifyExitCode(2, 'inherited')).toBe(0);
  });

  test('no drift passes whatever the source', () => {
    expect(verifyExitCode(0, 'chosen')).toBe(0);
    expect(verifyExitCode(0, undefined)).toBe(0);
  });

  test('a missing source is not inherited: it keeps blocking', () => {
    expect(verifyExitCode(1, undefined)).toBe(1);
  });
});

function checksRule(checks: { context: string, integration_id?: number }[], strict = false): Rule {
  return { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: strict, required_status_checks: checks } };
}

function checksOf(rules: Rule[]): { context: string, integration_id?: number }[] {
  const rule = rules.find(r => r.type === 'required_status_checks');
  return (rule?.parameters?.required_status_checks ?? []) as { context: string, integration_id?: number }[];
}

function prParams(rules: Rule[]): Record<string, unknown> | undefined {
  return rules.find(r => r.type === 'pull_request')?.parameters;
}

describe('EDD constants', () => {
  test('the check name, push values and merge modes', () => {
    expect(EDD_CHECK).toBe('edd/evidence');
    expect(DIRECT_PUSH_VALUES).toEqual(['forbidden', 'confirm', 'allowed', 'evidence']);
    expect(MERGE_MODES).toEqual(['auto', 'human-approves', 'manual']);
    expect(MANAGED_RULE_TYPES.has('required_status_checks')).toBe(true);
  });
});

describe('directPushPolicy', () => {
  test('returns the declared value', () => {
    expect(directPushPolicy(strategy({ direct_push_to_protected: 'confirm' }))).toBe('confirm');
  });

  test('missing or null reads as forbidden', () => {
    expect(directPushPolicy(strategy({ direct_push_to_protected: null }))).toBe('forbidden');
    expect(directPushPolicy(strategy({ direct_push_to_protected: undefined }))).toBe('forbidden');
    expect(directPushPolicy(null)).toBe('forbidden');
  });
});

describe('directPushOpen: fail closed', () => {
  test('allowed and evidence need no pull_request rule', () => {
    expect(directPushOpen('allowed')).toBe(true);
    expect(directPushOpen('evidence')).toBe(true);
  });

  test('forbidden, confirm and unknown values are closed', () => {
    expect(directPushOpen('forbidden')).toBe(false);
    expect(directPushOpen('confirm')).toBe(false);
    expect(directPushOpen('yolo')).toBe(false);
    expect(directPushOpen('')).toBe(false);
  });
});

describe('mergeMode / mergeModeDeclared', () => {
  test('a declared mode is returned and counts as declared', () => {
    const gs = strategy({ merge_mode: 'manual' });
    expect(mergeMode(gs)).toBe('manual');
    expect(mergeModeDeclared(gs)).toBe(true);
  });

  test('missing or null reads as auto and is not declared', () => {
    expect(mergeMode(strategy())).toBe('auto');
    expect(mergeModeDeclared(strategy())).toBe(false);
    expect(mergeMode(strategy({ merge_mode: null }))).toBe('auto');
    expect(mergeModeDeclared(strategy({ merge_mode: null }))).toBe(false);
  });
});

describe('requiredCheckContexts', () => {
  test('edd/evidence first, then every static check that runs in ci, de-duplicated', () => {
    const contract: EvidenceContract = {
      static: [
        { id: 'format', cmd: 'bun run format:check', where: ['pre-push', 'ci'] },
        { id: 'local-only', where: ['pre-push'] },
        { id: 'repo-gates', where: ['ci'] },
        { id: 'format', where: ['ci'] },
        { id: EDD_CHECK, where: ['ci'] },
        { id: 'no-where' },
      ],
    };
    expect(requiredCheckContexts(contract)).toEqual([EDD_CHECK, 'format', 'repo-gates']);
  });

  test('a null or empty contract requires only edd/evidence', () => {
    expect(requiredCheckContexts(null)).toEqual([EDD_CHECK]);
    expect(requiredCheckContexts({})).toEqual([EDD_CHECK]);
    expect(requiredCheckContexts({ static: null })).toEqual([EDD_CHECK]);
  });
});

describe('statusChecksManaged', () => {
  test('auto on a PR-gated branch is managed', () => {
    expect(statusChecksManaged(strategy({ direct_push_to_protected: 'forbidden', admin_bypass: false }))).toBe(true);
  });

  test('human-approves on a PR-gated branch is managed', () => {
    expect(statusChecksManaged(strategy({ direct_push_to_protected: 'confirm', merge_mode: 'human-approves', admin_bypass: false }))).toBe(true);
  });

  test('a direct-push branch without admin bypass is not managed', () => {
    expect(statusChecksManaged(strategy({ direct_push_to_protected: 'evidence', admin_bypass: false }))).toBe(false);
    expect(statusChecksManaged(strategy({ direct_push_to_protected: 'allowed', admin_bypass: false }))).toBe(false);
  });

  test('a direct-push branch with admin bypass is managed', () => {
    expect(statusChecksManaged(strategy({ direct_push_to_protected: 'allowed', admin_bypass: true }))).toBe(true);
  });

  test('manual is never managed', () => {
    expect(statusChecksManaged(strategy({ direct_push_to_protected: 'forbidden', merge_mode: 'manual' }))).toBe(false);
  });
});

describe('pullRequestModeParams / expectedApprovals', () => {
  test('auto: no approvals, no last-push approval', () => {
    const gs = strategy({ merge_mode: 'auto', require_pr_reviews: 2 });
    expect(pullRequestModeParams(gs)).toEqual({ required_approving_review_count: 0, require_last_push_approval: false });
    expect(expectedApprovals(gs)).toBe(0);
  });

  test('human-approves: at least one approval and a last-push approval', () => {
    expect(pullRequestModeParams(strategy({ merge_mode: 'human-approves', require_pr_reviews: 2 })))
      .toEqual({ required_approving_review_count: 2, require_last_push_approval: true });
    expect(expectedApprovals(strategy({ merge_mode: 'human-approves', require_pr_reviews: 0 }))).toBe(1);
    expect(expectedApprovals(strategy({ merge_mode: 'human-approves', require_pr_reviews: null }))).toBe(1);
  });

  test('manual: as declared, else 0, no last-push approval', () => {
    expect(pullRequestModeParams(strategy({ merge_mode: 'manual', require_pr_reviews: 3 })))
      .toEqual({ required_approving_review_count: 3, require_last_push_approval: false });
    expect(expectedApprovals(strategy({ merge_mode: 'manual', require_pr_reviews: null }))).toBe(0);
  });
});

describe('resolveIntegrationId', () => {
  test('the app id of the most recent edd/evidence run wins', () => {
    const body = {
      check_runs: [
        { name: EDD_CHECK, app: { id: 11, slug: 'github-actions' }, started_at: '2026-11-01T10:00:00Z' },
        { name: EDD_CHECK, app: { id: 22, slug: 'github-actions' }, started_at: '2026-11-02T10:00:00Z' },
        { name: 'lint', app: { id: 33, slug: 'github-actions' }, started_at: '2026-11-03T10:00:00Z' },
      ],
    };
    expect(resolveIntegrationId(body)).toBe(22);
  });

  test('before any edd/evidence run, any GitHub Actions run gives the id', () => {
    const body = { check_runs: [{ name: 'other', app: { id: 9, slug: 'some-bot' } }, { name: 'lint', app: { id: 4242, slug: 'github-actions' } }] };
    expect(resolveIntegrationId(body)).toBe(4242);
  });

  test('an edd/evidence run posted by another app is never chosen', () => {
    const body = {
      check_runs: [
        { name: EDD_CHECK, app: { id: 77, slug: 'some-bot' }, started_at: '2026-11-05T10:00:00Z' },
        { name: 'lint', app: { id: 4242, slug: 'github-actions' }, started_at: '2026-11-01T10:00:00Z' },
      ],
    };
    expect(resolveIntegrationId(body)).toBe(4242);
    expect(resolveIntegrationId({ check_runs: [{ name: EDD_CHECK, app: { id: 77, slug: 'some-bot' } }] })).toBeNull();
  });

  test('no usable run, null or garbage resolves to null', () => {
    expect(resolveIntegrationId({ check_runs: [{ name: 'x', app: { id: 9, slug: 'some-bot' } }] })).toBeNull();
    expect(resolveIntegrationId({ check_runs: [] })).toBeNull();
    expect(resolveIntegrationId(null)).toBeNull();
    expect(resolveIntegrationId('garbage')).toBeNull();
    expect(resolveIntegrationId({ check_runs: 'nope' })).toBeNull();
    expect(resolveIntegrationId({ check_runs: [{ name: EDD_CHECK, app: null }] })).toBeNull();
  });
});

describe('mergeGuard: gh pr merge --auto needs a required, bound check', () => {
  test('ok when edd/evidence is required with a numeric integration_id', () => {
    const r = mergeGuard([{ type: 'deletion' }, checksRule([{ context: EDD_CHECK, integration_id: 4242 }])]);
    expect(r.ok).toBe(true);
    expect(r.reason).toContain('4242');
  });

  test('refuses when edd/evidence has no integration_id', () => {
    const r = mergeGuard([checksRule([{ context: EDD_CHECK }])]);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('integration_id');
  });

  test('refuses when no required check names edd/evidence', () => {
    expect(mergeGuard([checksRule([{ context: 'lint', integration_id: 1 }])]).ok).toBe(false);
    expect(mergeGuard([{ type: 'pull_request' }]).ok).toBe(false);
    expect(mergeGuard([]).ok).toBe(false);
  });

  test('an unreadable host refuses (fail closed)', () => {
    const r = mergeGuard(null);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('could not be read');
  });
});

describe('repoSettingsPatch', () => {
  const withEdd = [checksRule([{ context: EDD_CHECK }])];

  test('auto merge is enabled only when the rules require edd/evidence', () => {
    expect(repoSettingsPatch(strategy({ merge_mode: 'auto' }), withEdd)).toEqual({ allow_auto_merge: true });
    expect(repoSettingsPatch(strategy({ merge_mode: 'human-approves' }), withEdd)).toEqual({ allow_auto_merge: true });
    expect(repoSettingsPatch(strategy({ merge_mode: 'auto' }), [])).toEqual({});
    expect(repoSettingsPatch(strategy({ merge_mode: 'auto' }), [checksRule([{ context: 'lint' }])])).toEqual({});
  });

  test('manual never enables auto merge', () => {
    expect(repoSettingsPatch(strategy({ merge_mode: 'manual' }), withEdd)).toEqual({});
  });

  test('a decided feature_merge sets the repo merge buttons to match', () => {
    const gs = strategy({ merge_mode: 'auto' });
    gs.decisions.feature_merge = 'merge-commit';
    expect(repoSettingsPatch(gs, withEdd)).toEqual({
      allow_auto_merge: true,
      allow_merge_commit: true,
      allow_squash_merge: false,
      allow_rebase_merge: false,
    });
    gs.decisions.feature_merge = 'squash';
    expect(repoSettingsPatch(gs, [])).toEqual({ allow_merge_commit: false, allow_squash_merge: true, allow_rebase_merge: false });
  });
});

describe('eddGateReady: the gate is a script and its package.json key', () => {
  test('ready only when both exist', () => {
    expect(eddGateReady({ hasScript: true, hasPackageScript: true })).toEqual({ ready: true, missing: [] });
  });

  test('names what is missing', () => {
    expect(eddGateReady({ hasScript: false, hasPackageScript: true })).toEqual({ ready: false, missing: ['scripts/edd.ts'] });
    expect(eddGateReady({ hasScript: true, hasPackageScript: false })).toEqual({ ready: false, missing: ['the `edd` script in package.json'] });
    expect(eddGateReady({ hasScript: false, hasPackageScript: false }).missing).toHaveLength(2);
  });
});

describe('migrationFor (spec §5.5)', () => {
  const READY = eddGateReady({ hasScript: true, hasPackageScript: true });
  const NOT_READY = eddGateReady({ hasScript: false, hasPackageScript: false });

  test('a missing block points at Strategy Setup', () => {
    expect(migrationFor(null, READY).action).toBe('setup');
    expect(migrationFor({ ...strategy(), strategy: '' }, READY).action).toBe('setup');
  });

  test('allowed is rewritten to evidence + auto', () => {
    expect(migrationFor(strategy({ direct_push_to_protected: 'allowed' }), READY))
      .toMatchObject({ action: 'rewrite', direct_push_to_protected: 'evidence', merge_mode: 'auto' });
  });

  test('an inherited policy moves to forbidden (PR flow) + auto, whatever its value', () => {
    for (const current of ['confirm', 'evidence', 'allowed', null] as const) {
      const gs = { ...strategy({ direct_push_to_protected: current }), meta: { strategy_source: 'inherited' } };
      const v = migrationFor(gs, NOT_READY);
      expect(v).toMatchObject({ action: 'rewrite', direct_push_to_protected: 'forbidden', merge_mode: 'auto' });
      expect(v.note).toContain('nobody chose');
      expect(v.note).toContain('solo-main exception');
    }
    const already = { ...strategy({ direct_push_to_protected: 'forbidden', merge_mode: 'auto' }), meta: { strategy_source: 'inherited' } };
    expect(migrationFor(already, NOT_READY).action).toBe('none');
  });

  test('without the gate, a rewrite to evidence is blocked and names what is missing', () => {
    const v = migrationFor(strategy({ direct_push_to_protected: 'allowed' }), NOT_READY);
    expect(v.action).toBe('blocked');
    expect(v.note).toContain('scripts/edd.ts');
    expect(v.note).toContain('`edd` script in package.json');
  });

  test('a chosen confirm stays, with an offer', () => {
    const v = migrationFor({ ...strategy({ direct_push_to_protected: 'confirm' }), meta: { strategy_source: 'chosen' } }, READY);
    expect(v.action).toBe('offer');
    expect(v.note).toContain('confirm');
  });

  test('without the gate, the confirm offer says the gate is missing', () => {
    const v = migrationFor({ ...strategy({ direct_push_to_protected: 'confirm' }), meta: { strategy_source: 'chosen' } }, NOT_READY);
    expect(v.action).toBe('offer');
    expect(v.note).toContain('scripts/edd.ts');
  });

  test('forbidden stays, with merge_mode auto offered', () => {
    expect(migrationFor(strategy({ direct_push_to_protected: 'forbidden' }), READY)).toMatchObject({ action: 'offer', merge_mode: 'auto' });
    expect(migrationFor(strategy({ direct_push_to_protected: 'forbidden' }), NOT_READY)).toMatchObject({ action: 'offer', merge_mode: 'auto' });
  });

  test('already evidence needs nothing; missing or null follows forbidden', () => {
    expect(migrationFor(strategy({ direct_push_to_protected: 'evidence' }), READY).action).toBe('none');
    expect(migrationFor(strategy({ direct_push_to_protected: null }), NOT_READY)).toMatchObject({ action: 'offer', merge_mode: 'auto' });
    expect(migrationFor(strategy({ direct_push_to_protected: null, merge_mode: 'auto' }), NOT_READY).action).toBe('none');
  });
});

const POLICY_YAML = [
  'project:',
  '  project_name: Demo',
  '',
  'git_strategy:',
  '  strategy: solo-main',
  '  description: >',
  '    policy: not a key, just prose',
  '  policy:',
  '    direct_push_to_protected: allowed   # forbidden | confirm | allowed',
  '    admin_bypass: true',
  '    require_pr_reviews: 1',
  '  meta:',
  '    strategy_source: chosen',
  '',
  'orchestration:',
  '  policy:',
  '    direct_push_to_protected: untouched',
  '',
].join('\n');

describe('spliceMigration: only the policy lines change', () => {
  const target = { direct_push_to_protected: 'evidence', merge_mode: 'auto' };

  test('replaces the push value, inserts merge_mode after it, keeps every other byte', () => {
    const out = spliceMigration(POLICY_YAML, target);
    const expected = POLICY_YAML
      .replace('direct_push_to_protected: allowed   #', 'direct_push_to_protected: evidence   #')
      .replace('# forbidden | confirm | allowed\n', '# forbidden | confirm | allowed\n    merge_mode: auto\n');
    expect(out).toBe(expected);
    const doc = parseYaml(out) as { git_strategy: { policy: unknown }, orchestration: { policy: Record<string, unknown> } };
    expect(doc.git_strategy.policy).toEqual({ direct_push_to_protected: 'evidence', merge_mode: 'auto', admin_bypass: true, require_pr_reviews: 1 });
    expect(doc.orchestration.policy.direct_push_to_protected).toBe('untouched');
  });

  test('an existing merge_mode is set in place, not duplicated', () => {
    const src = POLICY_YAML.replace('    admin_bypass: true', '    admin_bypass: true\n    merge_mode: manual');
    const out = spliceMigration(src, target);
    expect(out.match(/merge_mode:/g)).toHaveLength(1);
    expect(out).toContain('    admin_bypass: true\n    merge_mode: auto');
  });

  test('CRLF line endings survive', () => {
    const crlf = POLICY_YAML.replace(/\n/g, '\r\n');
    const out = spliceMigration(crlf, target);
    expect(out).toContain('    merge_mode: auto\r\n');
    expect(out.split('\r\n')).toHaveLength(crlf.split('\r\n').length + 1);
  });

  test('refuses when there is nothing to splice', () => {
    expect(() => spliceMigration('project:\n  a: 1\n', target)).toThrow();
    expect(() => spliceMigration('git_strategy:\n  strategy: x\n  policy: { direct_push_to_protected: allowed }\n', target)).toThrow();
    expect(() => spliceMigration('git_strategy:\n  policy:\n    admin_bypass: true\n', target)).toThrow();
  });
});

describe('buildRules: EDD push policy, merge mode and required checks', () => {
  test('auto on a PR-gated branch emits required_status_checks with edd/evidence', () => {
    const rules = buildRules(strategy({ direct_push_to_protected: 'forbidden', admin_bypass: false }), false, [], [EDD_CHECK, 'lint'], 4242);
    expect(checksOf(rules)).toEqual([{ context: EDD_CHECK, integration_id: 4242 }, { context: 'lint', integration_id: 4242 }]);
    const rule = rules.find(r => r.type === 'required_status_checks');
    expect(rule?.parameters?.strict_required_status_checks_policy).toBe(false);
    expect(prParams(rules)).toMatchObject({ required_approving_review_count: 0, require_last_push_approval: false });
  });

  test('no integration id leaves the key off', () => {
    const rules = buildRules(strategy({ direct_push_to_protected: 'forbidden' }), false);
    expect(checksOf(rules)).toEqual([{ context: EDD_CHECK }]);
  });

  test('preserves a host context the contract does not name, and the host strict flag', () => {
    const host = checksRule([{ context: 'security-scan', integration_id: 7 }], true);
    const rules = buildRules(strategy({ direct_push_to_protected: 'forbidden' }), false, [host], [EDD_CHECK], 4242);
    expect(checksOf(rules)).toEqual([{ context: 'security-scan', integration_id: 7 }, { context: EDD_CHECK, integration_id: 4242 }]);
    expect(rules.find(r => r.type === 'required_status_checks')?.parameters?.strict_required_status_checks_policy).toBe(true);
    expect(rules.filter(r => r.type === 'required_status_checks')).toHaveLength(1);
  });

  test('keeps the host integration_id for a contract context', () => {
    const host = checksRule([{ context: EDD_CHECK, integration_id: 42 }]);
    const rules = buildRules(strategy({ direct_push_to_protected: 'forbidden' }), false, [host], [EDD_CHECK], 4242);
    expect(checksOf(rules)).toEqual([{ context: EDD_CHECK, integration_id: 42 }]);
  });

  test('evidence without admin bypass: no pull_request rule and no required checks', () => {
    const rules = buildRules(strategy({ direct_push_to_protected: 'evidence', admin_bypass: false }), false);
    expect(rules.some(r => r.type === 'pull_request')).toBe(false);
    expect(rules.some(r => r.type === 'required_status_checks')).toBe(false);
  });

  test('allowed with admin bypass: required checks, no pull_request rule', () => {
    const rules = buildRules(strategy({ direct_push_to_protected: 'allowed', admin_bypass: true }), false);
    expect(rules.some(r => r.type === 'pull_request')).toBe(false);
    expect(checksOf(rules)).toEqual([{ context: EDD_CHECK }]);
  });

  test('manual carries the host required_status_checks rule forward unchanged', () => {
    const host = checksRule([{ context: 'ci', integration_id: 3 }], true);
    const rules = buildRules(strategy({ direct_push_to_protected: 'forbidden', merge_mode: 'manual', require_pr_reviews: 2 }), false, [host], [EDD_CHECK], 4242);
    expect(rules.find(r => r.type === 'required_status_checks')).toBe(host);
    expect(prParams(rules)).toMatchObject({ required_approving_review_count: 2, require_last_push_approval: false });
  });

  test('manual with no host rule emits none', () => {
    const rules = buildRules(strategy({ direct_push_to_protected: 'forbidden', merge_mode: 'manual' }), false);
    expect(rules.some(r => r.type === 'required_status_checks')).toBe(false);
  });

  test('human-approves derives approvals and a last-push approval', () => {
    const rules = buildRules(strategy({ direct_push_to_protected: 'confirm', merge_mode: 'human-approves', require_pr_reviews: 0 }), true);
    expect(prParams(rules)).toMatchObject({
      required_approving_review_count: 1,
      require_last_push_approval: true,
      require_code_owner_review: true,
      dismiss_stale_reviews_on_push: true,
      required_review_thread_resolution: true,
    });
  });

  test('an unknown direct_push value derives a pull_request rule (fail closed)', () => {
    const rules = buildRules(strategy({ direct_push_to_protected: 'whatever' }), false);
    expect(rules.some(r => r.type === 'pull_request')).toBe(true);
  });

  test('a missing or null direct_push value reads as forbidden: pull_request rule present', () => {
    expect(buildRules(strategy({ direct_push_to_protected: null }), false).some(r => r.type === 'pull_request')).toBe(true);
    expect(buildRules(strategy({ direct_push_to_protected: undefined }), false).some(r => r.type === 'pull_request')).toBe(true);
  });
});

describe('detectLoosening: EDD cases', () => {
  const humanPr: Rule = {
    type: 'pull_request',
    parameters: { required_approving_review_count: 1, require_last_push_approval: true, allowed_merge_methods: ['merge'] },
  };

  test('human-approves -> auto lowers approvals and drops the last-push approval', () => {
    const next = buildRules(strategy({ direct_push_to_protected: 'forbidden', merge_mode: 'auto' }), false, [humanPr]);
    const out = detectLoosening([humanPr], next, 'o/r', 'main');
    expect(out.some(l => l.includes('lowers required approvals 1 -> 0'))).toBe(true);
    expect(out.some(l => l.includes('require_last_push_approval'))).toBe(true);
  });

  test('a removed required context is flagged', () => {
    const current = [checksRule([{ context: EDD_CHECK }, { context: 'lint' }])];
    const out = detectLoosening(current, [checksRule([{ context: EDD_CHECK }])], 'o/r', 'main');
    expect(out).toEqual(['main: stops requiring status check(s): lint']);
  });

  test('a removed required_status_checks rule is flagged', () => {
    const out = detectLoosening([checksRule([{ context: EDD_CHECK }])], [{ type: 'deletion' }], 'o/r', 'main');
    expect(out.some(l => l.includes('removes the required_status_checks rule'))).toBe(true);
  });

  test('strict true -> false is flagged', () => {
    const out = detectLoosening([checksRule([{ context: EDD_CHECK }], true)], [checksRule([{ context: EDD_CHECK }], false)], 'o/r', 'main');
    expect(out).toEqual(['main: turns off strict_required_status_checks_policy']);
  });

  test('adding a context is not loosening', () => {
    expect(detectLoosening([checksRule([{ context: EDD_CHECK }])], [checksRule([{ context: EDD_CHECK }, { context: 'lint' }])], 'o/r', 'main')).toEqual([]);
  });
});

describe('module hygiene', () => {
  // Importing this file must not run the CLI. Without the `import.meta.main`
  // guard, `main()` sees bun test's argv, prints the help text and exits 0 —
  // which ends the whole test process before a single assertion runs.
  test('importing git-policy.ts does not execute its CLI', () => {
    expect(typeof assessBypass).toBe('function');
  });
});

describe('softenUndeclared: a key nobody declared never blocks a push', () => {
  const modeDrift = (): Finding => ({ severity: 'drift', field: 'main.merge_mode', declared: 'allow_auto_merge true', enforced: 'allow_auto_merge false' });

  test('undeclared merge_mode turns its drift into a warning with a note', () => {
    const findings = [modeDrift(), { ...modeDrift(), field: 'main.required_checks' }, { ...modeDrift(), field: 'repo.allowed_merge_methods' }];
    softenUndeclared(strategy(), findings);
    expect(findings.map(f => f.severity)).toEqual(['info', 'info', 'info']);
    expect(findings[0]?.note).toContain('merge_mode is not declared');
  });

  test('declared merge_mode keeps it a drift', () => {
    const findings = [modeDrift()];
    softenUndeclared(strategy({ merge_mode: 'auto' }), findings);
    expect(findings[0]?.severity).toBe('drift');
  });

  test('undeclared direct_push_to_protected turns its drift into a warning with a note', () => {
    const findings = [directPushDrift()];
    softenUndeclared(strategy({ direct_push_to_protected: null, merge_mode: 'auto' }), findings);
    expect(findings[0]?.severity).toBe('info');
    expect(findings[0]?.note).toBe('direct_push_to_protected is not declared; read as forbidden, so this is a warning until it is set');
    const missing = [directPushDrift()];
    softenUndeclared(strategy({ direct_push_to_protected: undefined, merge_mode: 'auto' }), missing);
    expect(missing[0]?.severity).toBe('info');
  });

  test('declared direct_push_to_protected keeps it a drift', () => {
    const findings = [directPushDrift()];
    softenUndeclared(strategy({ direct_push_to_protected: 'allowed', merge_mode: 'auto' }), findings);
    expect(findings[0]?.severity).toBe('drift');
  });

  test('a finding of one key is not softened by the other key being undeclared', () => {
    const findings = [directPushDrift(), modeDrift()];
    softenUndeclared(strategy({ direct_push_to_protected: 'allowed' }), findings);
    expect(findings.map(f => f.severity)).toEqual(['drift', 'info']);
  });

  test('an accepted finding stays accepted', () => {
    const findings: Finding[] = [{ ...modeDrift(), severity: 'accepted' }, { ...directPushDrift(), severity: 'accepted' }];
    softenUndeclared(strategy({ direct_push_to_protected: null }), findings);
    expect(findings.map(f => f.severity)).toEqual(['accepted', 'accepted']);
  });

  test('runs after classifyAccepted: an accepted undeclared direct push stays accepted', () => {
    const gs = strategy({ direct_push_to_protected: null, accepted_divergences: [ACCEPTED_DIRECT_PUSH] });
    const findings = [directPushDrift()];
    classifyAccepted(findings, gs.policy.accepted_divergences ?? []);
    softenUndeclared(gs, findings);
    expect(findings[0]?.severity).toBe('accepted');
  });
});

describe('directPushDeclared', () => {
  test('a value counts as declared; missing or null does not', () => {
    expect(directPushDeclared(strategy({ direct_push_to_protected: 'confirm' }))).toBe(true);
    expect(directPushDeclared(strategy({ direct_push_to_protected: null }))).toBe(false);
    expect(directPushDeclared(strategy({ direct_push_to_protected: undefined }))).toBe(false);
  });
});

describe('effectiveForApply: an undeclared merge_mode derives as manual', () => {
  test('a declared mode is used as it is', () => {
    const gs = strategy({ merge_mode: 'auto' });
    expect(effectiveForApply(gs)).toBe(gs);
  });

  test('undeclared becomes manual, without touching the input', () => {
    const gs = strategy({ direct_push_to_protected: 'forbidden', require_pr_reviews: 2 });
    const eff = effectiveForApply(gs);
    expect(eff.policy.merge_mode).toBe('manual');
    expect(gs.policy.merge_mode).toBeUndefined();
    expect(statusChecksManaged(eff)).toBe(false);
    expect(pullRequestModeParams(eff)).toEqual({ required_approving_review_count: 2, require_last_push_approval: false });
    const rules = buildRules(eff, false, [], [EDD_CHECK], 15368);
    expect(rules.some(r => r.type === 'required_status_checks')).toBe(false);
    expect(repoSettingsPatch(eff, rules).allow_auto_merge).toBeUndefined();
  });

  test('a null require_pr_reviews still derives 0 approvals', () => {
    const eff = effectiveForApply(strategy({ direct_push_to_protected: 'forbidden', require_pr_reviews: null }));
    expect(expectedApprovals(eff)).toBe(0);
  });
});

describe('missingCheckRuns: a required context must have reported at least once', () => {
  test('lists the contexts no check run is named after, de-duplicated', () => {
    const body = { check_runs: [{ name: EDD_CHECK, app: { id: 1, slug: 'github-actions' }, conclusion: 'success' }, { name: 'lint' }] };
    expect(missingCheckRuns([EDD_CHECK, 'lint', 'types', 'types'], body)).toEqual(['types']);
  });

  test('every context reported means nothing is missing', () => {
    expect(missingCheckRuns([EDD_CHECK], { check_runs: [{ name: EDD_CHECK, app: { id: 1, slug: 'github-actions' }, conclusion: 'success' }] })).toEqual([]);
  });

  test('edd/evidence counts only from the GitHub Actions app and only when it concluded success', () => {
    const run = (slug: string, conclusion: string | null): Record<string, unknown> => ({ name: EDD_CHECK, app: { id: 1, slug }, conclusion, status: conclusion === null ? 'queued' : 'completed' });
    for (const r of [run('other-app', 'success'), run('github-actions', 'failure'), run('github-actions', 'cancelled'), run('github-actions', null), { name: EDD_CHECK }]) {
      expect(missingCheckRuns([EDD_CHECK], { check_runs: [r] })).toEqual([EDD_CHECK]);
    }
    expect(missingCheckRuns([EDD_CHECK], { check_runs: [run('other-app', 'success'), run('github-actions', 'success')] })).toEqual([]);
  });

  test('an empty or unreadable body misses every context', () => {
    expect(missingCheckRuns([EDD_CHECK, 'lint'], { check_runs: [] })).toEqual([EDD_CHECK, 'lint']);
    expect(missingCheckRuns([EDD_CHECK], null)).toEqual([EDD_CHECK]);
    expect(missingCheckRuns([EDD_CHECK], { check_runs: 'nope' })).toEqual([EDD_CHECK]);
  });
});

describe('mergeMethodWidening: the repo patch never turns a merge button on silently', () => {
  test('false -> true is a loosening entry per flag', () => {
    const out = mergeMethodWidening(
      { allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: false },
      { allow_merge_commit: true, allow_squash_merge: false, allow_rebase_merge: true },
    );
    expect(out).toEqual(['repo: turns on allow_squash_merge (permits a merge method the repo currently forbids)']);
  });

  test('narrowing, unchanged flags and allow_auto_merge are not merge-method widening', () => {
    expect(mergeMethodWidening({ allow_auto_merge: true, allow_merge_commit: false }, { allow_auto_merge: false, allow_merge_commit: true })).toEqual([]);
    expect(mergeMethodWidening({ allow_squash_merge: true }, { allow_squash_merge: true })).toEqual([]);
  });

  test('a flag the host did not serve is not read as false', () => {
    expect(mergeMethodWidening({ allow_rebase_merge: true }, {})).toEqual([]);
    expect(mergeMethodWidening({ allow_rebase_merge: true }, null)).toEqual([]);
  });
});

describe('schema back-fill of merge_mode never blocks a downstream push', () => {
  const root = join(import.meta.dir, '..');
  const project = readFileSync(join(root, '.agents', 'project.yaml'), 'utf8');
  const schema = readFileSync(join(root, '.agents', 'project.schema.yaml'), 'utf8');

  test('a project without the key gets null from the back-fill, and its merge_mode drift only warns', () => {
    const old = project.replace(/\n {4}merge_mode: .*\n/, '\n');
    expect(old).not.toContain('merge_mode:');
    const { text, error } = applyInsertions(old, planInsertions(old, schema, ['git_strategy.policy.merge_mode']));
    expect(error).toBeNull();
    const gs = (parseYaml(text) as { git_strategy: GitStrategy }).git_strategy;
    expect(gs.policy.merge_mode).toBeNull();
    expect(mergeModeDeclared(gs)).toBe(false);
    const findings: Finding[] = [{ severity: 'drift', field: 'main.merge_mode', declared: 'allow_auto_merge true', enforced: 'allow_auto_merge false' }];
    softenUndeclared(gs, findings);
    expect(findings[0]?.severity).toBe('info');
  });
});

describe('spliceKeys: setup writes only the keys it was given', () => {
  const YAML = [
    'git_strategy:',
    '  strategy: solo-main # DEFAULT, not a decision',
    '  protected: [main]',
    '  policy:',
    '    direct_push_to_protected: confirm # forbidden | confirm | allowed | evidence',
    '    admin_bypass: false',
    '  meta:',
    '    strategy_source: inherited',
    '',
    '# a comment that belongs to the next block',
    'evidence:',
    '  static: []',
    '',
  ].join('\n');

  test('sets scalars in place and keeps their comments', () => {
    const out = spliceKeys(YAML, [
      { path: ['git_strategy', 'strategy'], value: 'github-flow' },
      { path: ['git_strategy', 'protected'], value: '[main, staging]' },
      { path: ['git_strategy', 'policy', 'direct_push_to_protected'], value: 'forbidden' },
    ]);
    expect(out).toContain('  strategy: github-flow # DEFAULT, not a decision');
    expect(out).toContain('  protected: [main, staging]');
    expect(out).toContain('    direct_push_to_protected: forbidden # forbidden | confirm | allowed | evidence');
  });

  test('inserts a missing key at the end of its block, before the next block comment', () => {
    const out = spliceKeys(YAML, [{ path: ['git_strategy', 'meta', 'setup_version'], value: '1' }, { path: ['git_strategy', 'policy', 'merge_mode'], value: 'auto' }]);
    const lines = out.split('\n');
    expect(lines[lines.indexOf('    admin_bypass: false') + 1]).toBe('    merge_mode: auto');
    expect(lines[lines.indexOf('    strategy_source: inherited') + 1]).toBe('    setup_version: 1');
    expect(lines[lines.indexOf('# a comment that belongs to the next block') + 1]).toBe('evidence:');
  });

  test('CRLF line endings survive', () => {
    const out = spliceKeys(YAML.replaceAll('\n', '\r\n'), [{ path: ['git_strategy', 'policy', 'merge_mode'], value: 'manual' }]);
    expect(out).toContain('    merge_mode: manual\r\n');
  });

  test('refuses a block-valued key and a missing parent block', () => {
    expect(() => spliceKeys(YAML, [{ path: ['git_strategy', 'policy'], value: 'x' }])).toThrow('is a block');
    expect(() => spliceKeys(YAML, [{ path: ['git_strategy', 'branches', 'integration'], value: 'staging' }])).toThrow('no block-style git_strategy.branches');
  });
});

describe('protectedBranches: gitlab-flow', () => {
  test('main, pre-production and production are all protected, whatever production is called', () => {
    const base = strategy();
    expect(protectedBranches({ ...base, strategy: 'gitlab-flow', branches: { production: 'production', integration: null, ephemeral_pattern: null }, protected: [] })).toEqual(['production', 'main', 'pre-production']);
    expect(protectedBranches({ ...base, strategy: 'gitlab-flow', branches: { production: 'main', integration: null, ephemeral_pattern: null }, protected: [] })).toEqual(['main', 'pre-production', 'production']);
  });
});

describe('the Actions approval switch (corrections 17)', () => {
  test('auto and human-approves turn it off; manual leaves it alone', () => {
    expect(actionsSettingsPatch(strategy({ merge_mode: 'auto' }))).toEqual({ can_approve_pull_request_reviews: false });
    expect(actionsSettingsPatch(strategy({ merge_mode: 'human-approves' }))).toEqual({ can_approve_pull_request_reviews: false });
    expect(actionsSettingsPatch(strategy({ merge_mode: 'manual' }))).toBeNull();
  });

  test('verify notes it when on, never as drift; off or unreadable is silent', () => {
    expect(actionsApprovalFinding(strategy({ merge_mode: 'auto' }), { can_approve_pull_request_reviews: true })).toMatchObject({ severity: 'info', field: 'repo.actions_can_approve_pull_requests' });
    expect(actionsApprovalFinding(strategy({ merge_mode: 'auto' }), { can_approve_pull_request_reviews: false })).toBeNull();
    expect(actionsApprovalFinding(strategy({ merge_mode: 'auto' }), null)).toBeNull();
    expect(actionsApprovalFinding(strategy({ merge_mode: 'manual' }), { can_approve_pull_request_reviews: true })).toBeNull();
  });
});

describe('rulesetBody: one payload for apply and the hand-off', () => {
  test('an update never carries bypass_actors; a create seeds org-admin bypass only when declared', () => {
    expect(rulesetBody(strategy({ admin_bypass: true }), ['main'], [], true)).not.toHaveProperty('bypass_actors');
    expect(rulesetBody(strategy({ admin_bypass: true }), ['main'], [], false).bypass_actors).toEqual([{ actor_type: 'OrganizationAdmin', bypass_mode: 'always' }]);
    expect(rulesetBody(strategy({ admin_bypass: false }), ['main', 'staging'], [], false)).toMatchObject({ bypass_actors: [], conditions: { ref_name: { include: ['refs/heads/main', 'refs/heads/staging'] } } });
  });
});

describe('the ruleset branch list: apply never narrows what the host protects without saying so', () => {
  const HOST = ['~DEFAULT_BRANCH', 'refs/heads/staging', 'refs/heads/main', 'refs/heads/dev'];

  test('the host covers refs protected does not list: carried forward and named, no loosening', () => {
    const r = planRefInclude(['main'], HOST, false);
    expect(r.include).toEqual(HOST);
    expect(r.carried).toEqual(['~DEFAULT_BRANCH', 'refs/heads/staging', 'refs/heads/dev']);
    expect(r.dropped).toEqual([]);
    expect(refLoosening(r)).toEqual([]);
    expect(refCoverageFinding(r)).toMatchObject({ severity: 'info', field: 'ruleset.ref_include' });
    expect(refCoverageFinding(r)?.enforced).toContain('refs/heads/staging');
  });

  test('the host equals what is declared: nothing carried, added or dropped', () => {
    const r = planRefInclude(['main'], ['refs/heads/main'], false);
    expect(r).toEqual({ include: ['refs/heads/main'], carried: [], added: [], dropped: [] });
    expect(refLoosening(r)).toEqual([]);
    expect(refCoverageFinding(r)).toBeNull();
  });

  test('a declared ref the host lacks is added, and adding is not a loosening', () => {
    const r = planRefInclude(['main', 'staging'], ['refs/heads/main'], false);
    expect(r.include).toEqual(['refs/heads/main', 'refs/heads/staging']);
    expect(r.added).toEqual(['refs/heads/staging']);
    expect(refLoosening(r)).toEqual([]);
  });

  test('narrowing drops the extra refs and each one is a loosening', () => {
    const r = planRefInclude(['main'], HOST, true);
    expect(r.include).toEqual(['refs/heads/main']);
    expect(r.dropped).toEqual(['~DEFAULT_BRANCH', 'refs/heads/staging', 'refs/heads/dev']);
    const out = refLoosening(r);
    expect(out).toHaveLength(3);
    expect(out.join(' ')).toContain('stops covering refs/heads/staging');
  });

  test('a new ruleset sends exactly the declared refs', () => {
    expect(planRefInclude(['main'], [], false)).toEqual({ include: ['refs/heads/main'], carried: [], added: ['refs/heads/main'], dropped: [] });
  });

  test('a declared value already written as a ref is not prefixed twice', () => {
    expect(planRefInclude(['refs/heads/main'], ['refs/heads/main'], true).include).toEqual(['refs/heads/main']);
    expect(planRefInclude(['main', 'refs/heads/main'], [], false).include).toEqual(['refs/heads/main']);
    expect(rulesetBody(strategy(), ['refs/heads/main', '~DEFAULT_BRANCH'], [], true)).toMatchObject({ conditions: { ref_name: { include: ['refs/heads/main', '~DEFAULT_BRANCH'] } } });
  });

  test('the host branch list is read only from a well-formed response', () => {
    expect(rulesetIncludeOf({ conditions: { ref_name: { include: HOST, exclude: [] } } })).toEqual(HOST);
    expect(rulesetIncludeOf({ conditions: { ref_name: { include: [] } } })).toEqual([]);
    expect(rulesetIncludeOf(null)).toBeNull();
    expect(rulesetIncludeOf({ rules: [] })).toBeNull();
    expect(rulesetIncludeOf({ conditions: null })).toBeNull();
    expect(rulesetIncludeOf({ conditions: { ref_name: { include: 'refs/heads/main' } } })).toBeNull();
    expect(rulesetIncludeOf({ conditions: { ref_name: { include: ['refs/heads/main', 7] } } })).toBeNull();
  });
});

describe('the edd/evidence guard reads pull request heads, never the production tip alone', () => {
  const ACTIONS = { app: { id: 15368, slug: 'github-actions' } };
  const tip = { check_runs: [{ name: 'lint', ...ACTIONS }, { name: 'edd/evidence (push)', ...ACTIONS }] };
  const onPr = { check_runs: [{ name: EDD_CHECK, ...ACTIONS, conclusion: 'success' }] };

  test('edd/evidence reported on a PR head is enough, the static ids still need the tip', () => {
    expect(missingRequiredChecks([EDD_CHECK, 'lint'], tip, onPr)).toEqual({ tip: [], pr: [], prUnread: false });
    expect(missingRequiredChecks([EDD_CHECK, 'lint', 'types'], tip, onPr)).toEqual({ tip: ['types'], pr: [], prUnread: false });
  });

  test('no PR has reported it yet: the first pull request is what is missing', () => {
    expect(missingRequiredChecks([EDD_CHECK, 'lint'], tip, { check_runs: [] })).toEqual({ tip: [], pr: [EDD_CHECK], prUnread: false });
  });

  test('an unreadable PR list is reported as unknown, not as a missing first pull request', () => {
    expect(missingRequiredChecks([EDD_CHECK, 'lint'], tip, null)).toEqual({ tip: [], pr: [EDD_CHECK], prUnread: true });
  });

  test('prHeadCheckRuns walks the latest PRs into the base until one head carries the check', () => {
    const calls: string[] = [];
    const read = (path: string): unknown => {
      calls.push(path);
      if (path.startsWith('repos/o/r/pulls')) { return [{ head: { sha: 'a1' } }, { head: { sha: 'b2' } }]; }
      return path.includes('/commits/b2/') ? onPr : { check_runs: [] };
    };
    expect(prHeadCheckRuns(read, 'o/r', 'main')).toBe(onPr);
    expect(calls[0]).toContain('pulls?state=all&base=main');
    expect(calls.some(c => c.includes('check_name=edd%2Fevidence'))).toBe(true);
  });

  test('prHeadCheckRuns returns an empty reading with no PR, and null when the list cannot be read', () => {
    expect(prHeadCheckRuns(() => [], 'o/r', 'main')).toEqual({ check_runs: [] });
    expect(prHeadCheckRuns(() => null, 'o/r', 'main')).toBeNull();
  });
});

describe('the apply guard on a repository whose pull requests land on an integration branch', () => {
  const ACTIONS = { app: { id: 15368, slug: 'github-actions' } };
  const onPr = { check_runs: [{ name: EDD_CHECK, ...ACTIONS, conclusion: 'success' }] };
  const s1: GitStrategy = { ...strategy({ direct_push_to_protected: 'forbidden', merge_mode: 'auto' }), strategy: 'main-integration', branches: { production: 'main', integration: 'staging', ephemeral_pattern: null }, protected: ['main', 'staging'] };
  const solo: GitStrategy = strategy({ direct_push_to_protected: 'forbidden', merge_mode: 'auto' });

  function host(bodies: Record<string, unknown>): (path: string) => unknown {
    return path => (path in bodies ? bodies[path] : null);
  }

  const S1_HOST = {
    'repos/o/r/commits/main/check-runs?per_page=100': { check_runs: [] },
    'repos/o/r/commits/staging/check-runs?per_page=100': { check_runs: [{ name: 'lint', ...ACTIONS }] },
    'repos/o/r/pulls?state=all&base=main&sort=created&direction=desc&per_page=10': [],
    'repos/o/r/pulls?state=all&base=staging&sort=created&direction=desc&per_page=10': [{ head: { sha: 's1' } }],
    [`repos/o/r/commits/s1/check-runs?check_name=${encodeURIComponent(EDD_CHECK)}&per_page=100`]: onPr,
  };

  test('a successful edd/evidence on a pull request into staging and an Actions run on staging clear the guard', () => {
    expect(evidenceGuard(s1, [EDD_CHECK, 'lint'], host(S1_HOST), 'o/r')).toEqual({ integrationId: 15368, eddIntegrationId: 15368, error: null });
  });

  test('with no pull request into either branch the refusal names both branches it looked at', () => {
    const none = { ...S1_HOST, 'repos/o/r/pulls?state=all&base=staging&sort=created&direction=desc&per_page=10': [] };
    const g = evidenceGuard(s1, [EDD_CHECK, 'lint'], host(none), 'o/r');
    expect(g.error).toContain('pull requests into the protected branches main, staging');
    const noRuns = { ...S1_HOST, 'repos/o/r/commits/staging/check-runs?per_page=100': { check_runs: [] } };
    expect(evidenceGuard(s1, [EDD_CHECK, 'lint'], host(noRuns), 'o/r').error).toContain('No GitHub Actions check run exists yet on main or staging');
  });

  test('a check that reports only on the head of a pull request into an unprotected branch does not count', () => {
    const elsewhere = { ...S1_HOST, 'repos/o/r/pulls?state=all&base=staging&sort=created&direction=desc&per_page=10': [], 'repos/o/r/pulls?state=all&base=scratch&sort=created&direction=desc&per_page=10': [{ head: { sha: 's1' } }] };
    expect(evidenceGuard(s1, [EDD_CHECK, 'lint'], host(elsewhere), 'o/r').error).toContain('has not reported');
  });

  test('one branch: the guard reads main only and says what it said before', () => {
    const calls: string[] = [];
    const read = (path: string): unknown => {
      calls.push(path);
      return path === 'repos/o/r/commits/main/check-runs?per_page=100' ? { check_runs: [{ name: 'lint', ...ACTIONS }] } : path.startsWith('repos/o/r/pulls') ? [] : null;
    };
    const g = evidenceGuard(solo, [EDD_CHECK, 'lint'], read, 'o/r');
    expect(g.error).toBe(`${EDD_CHECK} has not reported on any of the latest pull requests into main. The judge (.github/workflows/edd-judge.yml) posts it only on pull request heads, never on main itself, so the first one has to be a pull request into main opened after .github/workflows/edd-judge.yml is on the default branch (a draft is enough, it is never merged for this); its EDD Run wakes the judge, which reports ${EDD_CHECK} on the PR head. Then re-run.`);
    expect(calls.every(c => !c.includes('staging'))).toBe(true);
    expect(evidenceGuard(solo, [EDD_CHECK, 'lint'], () => null, 'o/r').error).toBe('No GitHub Actions check run exists yet on main to read the GitHub Actions app id (integration_id) from. Run any GitHub Actions workflow on main once, then re-run apply.');
  });

  test('tipCheckRuns merges the runs of every branch and is null only when none can be read', () => {
    expect(tipCheckRuns(host(S1_HOST), 'o/r', ['main', 'staging'])).toEqual({ check_runs: [{ name: 'lint', ...ACTIONS }] });
    expect(tipCheckRuns(() => null, 'o/r', ['main', 'staging'])).toBeNull();
  });
});

describe('verify with no git_strategy block reads an inherited forbidden policy', () => {
  test('a missing block becomes the inherited default, whose drift only warns', () => {
    const read = strategyForVerify({ project: {} });
    expect(read.missingBlock).toBe(true);
    expect(directPushPolicy(read.gs)).toBe('forbidden');
    expect(read.gs?.meta.strategy_source).toBe('inherited');
    expect(verifyExitCode(1, 'inherited')).toBe(0);
  });

  test('a declared block is left to readStrategy', () => {
    expect(strategyForVerify({ git_strategy: { strategy: 'solo-main' } })).toEqual({ gs: null, missingBlock: false });
  });
});

describe('verify warns when nothing posts edd/evidence', () => {
  test('a project without the judge workflow gets the warning, this repo does not', () => {
    expect(evidenceWorkflowWarning(join(import.meta.dir, '..'))).toBeNull();
    expect(evidenceWorkflowWarning(join(import.meta.dir, 'no-such-project'))).toContain(`${JUDGE_WORKFLOW} is missing`);
  });
});

describe('edd/evidence is expected from the judge\'s GitHub App', () => {
  const JUDGE_APP = 6133680;
  const judgeRun = (conclusion: string, id = JUDGE_APP, slug = 'upex-edd-judge'): Record<string, unknown> => ({ name: EDD_CHECK, app: { id, slug }, conclusion, status: 'completed', started_at: '2026-12-09T10:00:00Z' });

  test('the id comes from the environment variable first, then the repository variable, never from code', () => {
    const reads: string[] = [];
    const read = (path: string): unknown => {
      reads.push(path);
      return path === `repos/o/r/actions/variables/${JUDGE_APP_VARIABLE}` ? { name: JUDGE_APP_VARIABLE, value: ` ${JUDGE_APP} ` } : null;
    };
    expect(judgeAppId(read, 'o/r', { [JUDGE_APP_VARIABLE]: '42' })).toBe(42);
    expect(reads).toEqual([]);
    expect(judgeAppId(read, 'o/r', {})).toBe(JUDGE_APP);
    expect(reads).toEqual([`repos/o/r/actions/variables/${JUDGE_APP_VARIABLE}`]);
    expect(judgeAppId(() => null, 'o/r', {})).toBeNull();
    expect(judgeAppId(() => ({ value: 'abc' }), 'o/r', { [JUDGE_APP_VARIABLE]: '' })).toBeNull();
    expect(judgeAppId(read, null, {})).toBeNull();
  });

  test('exactly one of EDD_APP_CLIENT_ID and EDD_APP_ID set is reported as drift; both or neither, or unknown, is not', () => {
    const list = (vars: Record<string, string>): ((path: string) => unknown) => (path: string): unknown => (path === 'repos/o/r/actions/variables?per_page=100' ? { variables: Object.entries(vars).map(([name, value]) => ({ name, value })) } : null);
    const clientOnly = judgeVariablesFinding(judgeVariablesSet(list({ EDD_APP_CLIENT_ID: 'Iv1.x' }), 'o/r', {}));
    expect(clientOnly).toMatchObject({ severity: 'drift', field: 'judge_app.variables' });
    expect(clientOnly?.enforced).toContain(`set ${JUDGE_APP_VARIABLE}`);
    const appOnly = judgeVariablesFinding(judgeVariablesSet(() => null, 'o/r', { EDD_APP_CLIENT_ID: '', [JUDGE_APP_VARIABLE]: '7' }));
    expect(appOnly?.enforced).toContain('never counts');
    expect(judgeVariablesFinding(judgeVariablesSet(list({ EDD_APP_CLIENT_ID: 'Iv1.x', [JUDGE_APP_VARIABLE]: '7' }), 'o/r', {}))).toBeNull();
    expect(judgeVariablesFinding(judgeVariablesSet(list({}), 'o/r', {}))).toBeNull();
    expect(judgeVariablesSet(() => null, 'o/r', {})).toEqual({ clientId: null, appId: null });
    expect(judgeVariablesFinding(judgeVariablesSet(() => null, 'o/r', { [JUDGE_APP_VARIABLE]: '7' }))).toBeNull();
  });

  test('apply takes the id from the repository variable, says so, and refuses an environment value that differs from it', () => {
    const read = (path: string): unknown => (path === `repos/o/r/actions/variables/${JUDGE_APP_VARIABLE}` ? { value: ` ${JUDGE_APP} ` } : null);
    expect(applyJudgeApp(read, 'o/r', {})).toEqual({ id: JUDGE_APP, source: `the repository variable ${JUDGE_APP_VARIABLE}` });
    expect(applyJudgeApp(read, 'o/r', { [JUDGE_APP_VARIABLE]: String(JUDGE_APP) })).toMatchObject({ id: JUDGE_APP, source: expect.stringContaining('the environment value agrees') });
    expect(applyJudgeApp(read, 'o/r', { [JUDGE_APP_VARIABLE]: '' })).toMatchObject({ id: JUDGE_APP });
    const differs = applyJudgeApp(read, 'o/r', { [JUDGE_APP_VARIABLE]: '7' });
    expect('problem' in differs ? differs.problem : '').toContain(`${JUDGE_APP_VARIABLE}=7`);
    expect('problem' in differs ? differs.problem : '').toContain('Bun loads .env');
    expect(applyJudgeApp(() => null, 'o/r', { [JUDGE_APP_VARIABLE]: '7' })).toHaveProperty('problem');
    expect(applyJudgeApp(() => null, 'o/r', {})).toEqual({ id: null, source: expect.stringContaining('not set or not readable') });
  });

  test('precedence is explicit: an env value (how CI passes vars.EDD_APP_ID) wins, then the repository variable', () => {
    const read = (path: string): unknown => (path === `repos/o/r/actions/variables/${JUDGE_APP_VARIABLE}` ? { value: String(JUDGE_APP) } : null);
    expect(judgeAppSource(read, 'o/r', { [JUDGE_APP_VARIABLE]: '7' })).toEqual({ id: 7, from: 'env' });
    expect(judgeAppSource(read, 'o/r', { [JUDGE_APP_VARIABLE]: '' })).toEqual({ id: JUDGE_APP, from: 'variable' });
    expect(judgeAppSource(() => null, 'o/r', { [JUDGE_APP_VARIABLE]: String(JUDGE_APP) })).toEqual({ id: JUDGE_APP, from: 'env' });
    expect(judgeAppSource(() => null, 'o/r', {})).toEqual({ id: null, from: null });
  });

  test('with the judge app known, only its successful edd/evidence counts, never the GitHub Actions app', () => {
    expect(missingCheckRuns([EDD_CHECK], { check_runs: [judgeRun('success')] }, JUDGE_APP)).toEqual([]);
    expect(missingCheckRuns([EDD_CHECK], { check_runs: [judgeRun('success', 15368, 'github-actions')] }, JUDGE_APP)).toEqual([EDD_CHECK]);
    expect(missingCheckRuns([EDD_CHECK], { check_runs: [judgeRun('failure')] }, JUDGE_APP)).toEqual([EDD_CHECK]);
    expect(missingCheckRuns([EDD_CHECK], { check_runs: [judgeRun('success')] })).toEqual([EDD_CHECK]);
  });

  test('buildRules binds edd/evidence to the judge app, over a host binding to the Actions app, and the rest to the Actions app', () => {
    const current = [checksRule([{ context: EDD_CHECK, integration_id: 15368 }, { context: 'lint', integration_id: 15368 }])];
    const rules = buildRules(strategy({ merge_mode: 'auto' }), false, current, [EDD_CHECK, 'lint'], 15368, JUDGE_APP);
    const checks = (rules.find(r => r.type === 'required_status_checks')?.parameters as { required_status_checks: unknown[] }).required_status_checks;
    expect(checks).toEqual([{ context: EDD_CHECK, integration_id: JUDGE_APP }, { context: 'lint', integration_id: 15368 }]);
    const unchanged = buildRules(strategy({ merge_mode: 'auto' }), false, current, [EDD_CHECK, 'lint'], 15368);
    expect((unchanged.find(r => r.type === 'required_status_checks')?.parameters as { required_status_checks: unknown[] }).required_status_checks).toEqual([{ context: EDD_CHECK, integration_id: 15368 }, { context: 'lint', integration_id: 15368 }]);
  });

  test('verify reports drift when edd/evidence is bound to another app than the configured judge app', () => {
    const actions = [{ context: EDD_CHECK, integration_id: 15368 }, { context: 'lint', integration_id: 15368 }];
    const drift = requiredChecksFinding('main', [EDD_CHECK, 'lint'], actions, JUDGE_APP);
    expect(drift).toMatchObject({ severity: 'drift', field: 'main.required_checks' });
    expect(drift?.enforced).toContain(`bound to integration_id 15368, not the judge's GitHub App (${JUDGE_APP})`);
    expect(drift?.declared).toContain(`integration_id ${JUDGE_APP}`);
    expect(requiredChecksFinding('main', [EDD_CHECK, 'lint'], [{ context: EDD_CHECK, integration_id: JUDGE_APP }, { context: 'lint', integration_id: 15368 }], JUDGE_APP)).toBeNull();
    expect(requiredChecksFinding('main', [EDD_CHECK, 'lint'], actions, null)).toBeNull();
    expect(requiredChecksFinding('main', [EDD_CHECK], [{ context: EDD_CHECK }], JUDGE_APP)?.enforced).toContain('has no integration_id');
    expect(requiredChecksFinding('main', [EDD_CHECK, 'lint'], [{ context: EDD_CHECK, integration_id: JUDGE_APP }], JUDGE_APP)?.enforced).toContain('missing: lint');
  });

  test('mergeGuard refuses a binding to any app but the judge\'s once the judge app is known', () => {
    const actions = [checksRule([{ context: EDD_CHECK, integration_id: 15368 }])];
    expect(mergeGuard(actions).ok).toBe(true);
    const refused = mergeGuard(actions, JUDGE_APP);
    expect(refused.ok).toBe(false);
    expect(refused.reason).toContain(`not from the judge's GitHub App (${JUDGE_APP})`);
    expect(mergeGuard([checksRule([{ context: EDD_CHECK, integration_id: JUDGE_APP }])], JUDGE_APP).ok).toBe(true);
  });

  test('the head verdict reads edd/evidence from the judge app and the static checks from GitHub Actions', () => {
    const lint = { name: 'lint', app: { id: 15368, slug: 'github-actions' }, conclusion: 'success', status: 'completed', started_at: '2026-12-09T10:00:00Z' };
    expect(headChecksVerdict([EDD_CHECK, 'lint'], { check_runs: [judgeRun('success'), lint] }, JUDGE_APP)).toEqual({ green: [EDD_CHECK, 'lint'], notGreen: [] });
    expect(headChecksVerdict([EDD_CHECK], { check_runs: [judgeRun('success', 15368, 'github-actions')] }, JUDGE_APP).notGreen).toEqual([`${EDD_CHECK} (never ran)`]);
  });

  test('the guard hands apply the judge app id for edd/evidence', () => {
    const read = (path: string): unknown => path.includes('/commits/main/check-runs') ? { check_runs: [{ name: 'lint', app: { id: 15368, slug: 'github-actions' } }, judgeRun('success')] } : null;
    expect(evidenceGuard(strategy({ merge_mode: 'auto' }), [EDD_CHECK, 'lint'], read, 'o/r', JUDGE_APP)).toEqual({ integrationId: 15368, eddIntegrationId: JUDGE_APP, error: null });
  });
});

describe('verify --merge when the host requires no checks: the agent reads the PR head checks', () => {
  const run = (name: string, conclusion: string | null, started: string): Record<string, unknown> => ({ name, conclusion, status: conclusion === null ? 'in_progress' : 'completed', started_at: started, app: { id: 15368, slug: 'github-actions' } });

  test('every contract check green on the head lets the agent merge', () => {
    const body = { check_runs: [run(EDD_CHECK, 'success', '2026-11-28T09:22:00Z'), run('lint', 'success', '2026-11-28T09:20:00Z')] };
    expect(headChecksVerdict([EDD_CHECK, 'lint'], body)).toEqual({ green: [EDD_CHECK, 'lint'], notGreen: [] });
  });

  test('a red, pending or missing check refuses, and the latest run of a name wins', () => {
    const body = { check_runs: [run(EDD_CHECK, 'cancelled', '2026-11-28T09:21:00Z'), run(EDD_CHECK, 'success', '2026-11-28T09:22:00Z'), run('lint', null, '2026-11-28T09:20:00Z'), run('types', 'failure', '2026-11-28T09:20:00Z')] };
    expect(headChecksVerdict([EDD_CHECK, 'lint', 'types', 'unit'], body)).toEqual({ green: [EDD_CHECK], notGreen: ['lint (in_progress)', 'types (failure)', 'unit (never ran)'] });
  });
});

describe('the Actions event policy that lets evidence.yml run on pull_request_target', () => {
  const allow = { name: 'Allow pull_request_target for evidence.yml', enforcement: 'active', conditions: { workflow_path: { include: ['.github/workflows/evidence.yml'], exclude: [] } }, rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }] };

  test('a public repository with the allowing policy (the shape of policy 18068) runs it', () => {
    expect(pullRequestTargetVerdict('public', [allow]).allowed).toBe(true);
    expect(pullRequestTargetFinding(pullRequestTargetVerdict('public', [allow]))).toBeNull();
  });

  test('a public repository with no policy, or one that restricts the events without it, is blocked', () => {
    expect(pullRequestTargetVerdict('public', []).allowed).toBe(false);
    const narrow = { ...allow, name: 'push only', rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['push'] } }] };
    expect(pullRequestTargetVerdict('public', [allow, narrow])).toMatchObject({ allowed: false });
    expect(pullRequestTargetFinding(pullRequestTargetVerdict('public', []))?.field).toBe('repo.pull_request_target');
  });

  test('a policy for another workflow or a disabled one does not count; a private repository is not blocked; unreadable is unknown', () => {
    const other = { ...allow, conditions: { workflow_path: { include: ['.github/workflows/other.yml'], exclude: [] } } };
    expect(pullRequestTargetVerdict('public', [other, { ...allow, enforcement: 'disabled' }]).allowed).toBe(false);
    expect(pullRequestTargetVerdict('private', []).allowed).toBe(true);
    expect(pullRequestTargetVerdict('public', null).allowed).toBeNull();
  });
});

describe('mergeContractRef: verify --merge reads the contract where the evidence verifier reads it', () => {
  const yamls: Record<string, string> = {
    'origin/main': 'git_strategy:\n  branches: { production: main, integration: staging }\n  protected: [main, staging]\n  policy: { direct_push_to_protected: forbidden, merge_mode: auto }\n  branch_policy:\n    staging: { merge_mode: human-approves }\n',
    'origin/staging': 'git_strategy:\n  branches: { production: main, integration: staging }\n  protected: [main, staging]\n  policy: { direct_push_to_protected: forbidden, merge_mode: auto }\n',
  };
  const exists = (ref: string): boolean => ref in yamls;
  const modeAt = (ref: string, base: string): string => mergeModeFor(baseStrategy(yamls[ref] ?? null) as GitStrategy, base);

  test('a base whose own yaml declares a looser merge_mode than the default branch takes the default branch contract', () => {
    const ref = mergeContractRef('staging', 'refs/remotes/origin/main', 'main', exists);
    expect(ref).toBe('origin/main');
    expect(modeAt(ref, 'staging')).toBe('human-approves');
    expect(modeAt('origin/staging', 'staging')).toBe('auto');
  });

  test('without origin/HEAD it reads origin/<production>, and only when neither resolves the base itself', () => {
    expect(mergeContractRef('staging', null, 'main', exists)).toBe('origin/main');
    expect(mergeContractRef('staging', null, 'trunk', exists)).toBe('origin/staging');
    expect(mergeContractRef('staging', null, null, exists)).toBe('origin/staging');
    expect(mergeContractRef('staging', 'refs/remotes/origin/gone', 'main', exists)).toBe('origin/staging');
  });
});

describe('mergeModeFor: verify --merge reads the merge_mode of its base branch', () => {
  const s1 = (map: unknown, policy: Record<string, unknown> = { direct_push_to_protected: 'forbidden', merge_mode: 'auto' }): GitStrategy => ({ strategy: 'main-integration', branches: { production: 'main', integration: 'staging' }, protected: ['main', 'staging'], policy, ...(map === undefined ? {} : { branch_policy: map }) }) as unknown as GitStrategy;

  test('with no map every branch reads mergeMode, a malformed value included', () => {
    for (const policy of [{ merge_mode: 'auto' }, { merge_mode: 'human-approves' }, { merge_mode: 'manual' }, {}, { merge_mode: null }, { merge_mode: 5 }, { merge_mode: 'Auto' }]) {
      const gs = s1(undefined, policy);
      for (const b of ['main', 'staging', 'feat/x']) { expect(mergeModeFor(gs, b)).toEqual(mergeMode(gs)); }
    }
  });

  test('S1: staging merges on auto, main waits for a person', () => {
    const gs = s1({ staging: { feeds: 'main', promote: 'continuous' }, main: { merge_mode: 'human-approves', require_pr_reviews: 1, feeds: null } });
    expect(mergeModeFor(gs, 'staging')).toBe('auto');
    expect(mergeModeFor(gs, 'main')).toBe('human-approves');
    expect(mergeModeFor(gs, 'feat/x')).toBe('auto');
    expect(mergeModeFor(gs, 'constructor')).toBe('auto');
  });

  test('an invalid map throws instead of falling back to the default', () => {
    expect(() => mergeModeFor(s1({ main: { merge_mode: 'automatic' } }), 'main')).toThrow(BranchPolicyError);
    expect(() => mergeModeFor(s1({ qa: { merge_mode: 'auto' } }), 'staging')).toThrow(BranchPolicyError);
  });
});

describe('mergeDecision: which merge verify --merge allows', () => {
  const green = { green: [EDD_CHECK, 'lint'], notGreen: [] };
  const open = { ok: false, reason: 'edd/evidence is not a required status check on the base' };
  const base = { base: 'main', sha: 'a'.repeat(40), guard: open, mode: 'auto', verdict: green, approved: false, hostApproves: false };
  const required = { ok: true, reason: 'required' };

  test('the host enforces: --auto, pinned to the head it read', () => {
    expect(mergeDecision({ ...base, guard: { ok: true, reason: 'required' } })).toMatchObject({ code: 0, message: expect.stringContaining(`--auto --match-head-commit ${'a'.repeat(40)}`) });
  });

  test('nothing required and all green: the agent merges, without --auto', () => {
    const d = mergeDecision(base);
    expect(d.code).toBe(0);
    expect(d.message).toContain('no --auto');
  });

  test('red, pending or unreadable checks refuse', () => {
    expect(mergeDecision({ ...base, verdict: { green: [], notGreen: ['lint (failure)'] } }).code).toBe(1);
    expect(mergeDecision({ ...base, verdict: null }).code).toBe(1);
  });

  test('human-approves needs a read approval where the host does not require one; manual never lets the agent merge', () => {
    expect(mergeDecision({ ...base, mode: 'human-approves' }).code).toBe(1);
    expect(mergeDecision({ ...base, mode: 'human-approves', approved: true }).code).toBe(0);
    expect(mergeDecision({ ...base, mode: 'manual' }).code).toBe(1);
  });

  test('a run from another app does not count as the check', () => {
    const body = { check_runs: [{ name: 'lint', conclusion: 'success', started_at: '2026-11-28T09:30:00Z', app: { id: 9, slug: 'other-app' } }, { name: 'lint', conclusion: 'failure', started_at: '2026-11-28T09:20:00Z', app: { id: 15368, slug: 'github-actions' } }] };
    expect(headChecksVerdict(['lint'], body)).toEqual({ green: [], notGreen: ['lint (failure)'] });
  });

  test('approval: the latest review of each person counts, and a change request blocks', () => {
    const sha = 'a'.repeat(40);
    expect(approvedFromReviews([{ user: { login: 'ana' }, state: 'APPROVED', commit_id: sha }], sha)).toBe(true);
    expect(approvedFromReviews([{ user: { login: 'ana' }, state: 'APPROVED', commit_id: sha }, { user: { login: 'bob' }, state: 'CHANGES_REQUESTED', commit_id: sha }], sha)).toBe(false);
    expect(approvedFromReviews([{ user: { login: 'ana' }, state: 'CHANGES_REQUESTED', commit_id: sha }, { user: { login: 'ana' }, state: 'APPROVED', commit_id: sha }, { user: { login: 'ana' }, state: 'COMMENTED', commit_id: sha }], sha)).toBe(true);
    expect(approvedFromReviews(null, sha)).toBe(false);
  });

  test('approval: only an approval of the head commit being merged counts', () => {
    const sha = 'a'.repeat(40);
    expect(approvedFromReviews([{ user: { login: 'ana' }, state: 'APPROVED', commit_id: 'c'.repeat(40) }], sha)).toBe(false);
    expect(approvedFromReviews([{ user: { login: 'ana' }, state: 'APPROVED', commit_id: 'c'.repeat(40) }, { user: { login: 'bob' }, state: 'APPROVED', commit_id: sha }], sha)).toBe(true);
  });

  test('manual never lets the agent merge, even where the host requires edd/evidence', () => {
    expect(mergeDecision({ ...base, guard: required, mode: 'manual' }).code).toBe(1);
  });

  test('an unknown merge_mode fails closed', () => {
    for (const mode of ['Manual', 'human-approve', '']) {
      expect(mergeDecision({ ...base, mode }).code).toBe(1);
      expect(mergeDecision({ ...base, guard: required, mode }).code).toBe(1);
    }
  });

  test('human-approves on a guarded base needs the host to require a last-push approval, or a read approval of the head', () => {
    expect(mergeDecision({ ...base, guard: required, mode: 'human-approves' }).code).toBe(1);
    expect(mergeDecision({ ...base, guard: required, mode: 'human-approves', hostApproves: true }).code).toBe(0);
    expect(mergeDecision({ ...base, guard: required, mode: 'human-approves', approved: true }).code).toBe(0);
    expect(hostRequiresApproval([{ type: 'pull_request', parameters: { required_approving_review_count: 1, require_last_push_approval: true } }])).toBe(true);
    expect(hostRequiresApproval([{ type: 'pull_request', parameters: { required_approving_review_count: 1, require_last_push_approval: false } }])).toBe(false);
    expect(hostRequiresApproval([{ type: 'pull_request', parameters: { required_approving_review_count: 0, require_last_push_approval: true } }])).toBe(false);
    expect(hostRequiresApproval(null)).toBe(false);
  });

  test('the merge mode is read from the base copy of project.yaml', () => {
    expect(baseStrategy(null)).toBeNull();
    expect(baseStrategy('git_strategy: [')).toBeNull();
    expect(mergeMode(baseStrategy('project:\n  project_name: x\n')!)).toBe('auto');
    expect(mergeMode(baseStrategy('git_strategy:\n  strategy: solo-main\n  policy:\n    merge_mode: manual\n')!)).toBe('manual');
  });
});

describe('policy groups: one ruleset per distinct effective policy', () => {
  const ACTIONS = { app: { id: 15368, slug: 'github-actions' } };
  const base = (policy: Record<string, unknown>, map?: unknown, protectedList: string[] = ['main', 'staging']): GitStrategy => ({
    strategy: 'main-integration',
    branches: { production: 'main', integration: 'staging', ephemeral_pattern: null },
    protected: protectedList,
    decisions: { promote_method: 'merge-commit', feature_merge: 'merge-commit', hotfix_policy: 'n/a' },
    policy: { admin_bypass: true, require_pr_reviews: 0, ...policy },
    meta: { strategy_source: 'chosen' },
    ...(map === undefined ? {} : { branch_policy: map }),
  });
  const S1 = base({ direct_push_to_protected: 'forbidden', merge_mode: 'auto' }, { staging: { feeds: 'main', promote: 'continuous' }, main: { merge_mode: 'human-approves', require_pr_reviews: 1, feeds: null } });

  const STRICT: Rule[] = [
    { type: 'deletion' },
    { type: 'non_fast_forward' },
    { type: 'pull_request', parameters: { required_approving_review_count: 1, require_code_owner_review: false, required_review_thread_resolution: true, dismiss_stale_reviews_on_push: true, require_last_push_approval: true, allowed_merge_methods: ['merge'] } },
    { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: EDD_CHECK, integration_id: 15368 }] } },
  ];
  const LIGHT: Rule[] = STRICT.map(r => r.type === 'pull_request' ? { ...r, parameters: { ...r.parameters, required_approving_review_count: 0, require_last_push_approval: false } } : r);

  interface Sent { method: string, path: string, body: unknown }
  function fakeHost(bodies: Record<string, unknown>): { host: PolicyHost, sent: Sent[] } {
    const sent: Sent[] = [];
    const tip = { check_runs: [{ name: EDD_CHECK, ...ACTIONS, conclusion: 'success' }] };
    const all: Record<string, unknown> = {
      'repos/o/r': { allow_auto_merge: true, allow_merge_commit: true, allow_squash_merge: false, allow_rebase_merge: false, visibility: 'private', default_branch: 'main' },
      'repos/o/r/commits/main/check-runs?per_page=100': tip,
      'repos/o/r/commits/staging/check-runs?per_page=100': tip,
      'repos/o/r/actions/permissions/workflow': { can_approve_pull_request_reviews: false },
      ...bodies,
    };
    return {
      sent,
      host: {
        read: path => (Object.hasOwn(all, path) ? all[path] : null),
        classic: () => 1,
        send: (method, path, body) => {
          sent.push({ method, path, body });
          return { ok: true, error: '' };
        },
        codeowners: false,
        evidence: null,
      },
    };
  }
  function captured(fn: () => number): { code: number, out: string } {
    const lines: string[] = [];
    const spy = spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
    try { return { code: fn(), out: Bun.stripANSI(lines.join('\n')) }; }
    finally { spy.mockRestore(); }
  }
  const ruleset = (id: number, name: string, include: string[], rules: Rule[]): Record<string, unknown> => ({ [`repos/o/r/rulesets/${id}`]: { id, name, conditions: { ref_name: { include, exclude: [] } }, rules, bypass_actors: [{ actor_type: 'OrganizationAdmin', bypass_mode: 'always' }] } });

  test('no map: one group named ProtectPublic over every protected branch, holding the strategy itself', () => {
    const gs = base({ direct_push_to_protected: 'forbidden', merge_mode: 'auto' });
    const groups = policyGroups(gs);
    expect(groups).toEqual([{ name: RULESET_NAME, branches: ['main', 'staging'], gs }]);
    expect(groups[0]?.gs).toBe(gs);
    expect(branchStrategy(gs, 'staging')).toBe(gs);
    expect(mapLoosening(gs)).toEqual([]);
  });

  test('S1: the production group keeps ProtectPublic, the other is named EDD <branch>', () => {
    const groups = policyGroups(S1);
    expect(groups.map(g => [g.name, g.branches])).toEqual([[RULESET_NAME, ['main']], ['EDD staging', ['staging']]]);
    expect(mergeMode(groups[0]?.gs)).toBe('human-approves');
    expect(mergeMode(groups[1]?.gs)).toBe('auto');
  });

  test('S2: three branches with one policy are one group, and a stricter production splits the rest into EDD staging,dev', () => {
    const chain = { dev: { feeds: 'staging', promote: 'continuous' }, staging: { feeds: 'main', promote: 'continuous' }, main: { feeds: null } };
    const s2 = { ...base({ direct_push_to_protected: 'forbidden', merge_mode: 'auto' }, chain, ['main', 'staging', 'dev']), strategy: 'custom-chain' };
    expect(policyGroups(s2).map(g => [g.name, g.branches])).toEqual([[RULESET_NAME, ['main', 'staging', 'dev']]]);
    const stricter = { ...s2, branch_policy: { ...chain, main: { feeds: null, merge_mode: 'human-approves', require_pr_reviews: 1 } } } as unknown as GitStrategy;
    expect(policyGroups(stricter).map(g => [g.name, g.branches])).toEqual([[RULESET_NAME, ['main']], ['EDD staging,dev', ['staging', 'dev']]]);
    expect(mapLoosening(stricter)).toEqual([]);
  });

  test('an invalid map throws instead of grouping on the default', () => {
    expect(() => policyGroups(base({ direct_push_to_protected: 'forbidden' }, { staging: { merge_mode: 'automatic' } }))).toThrow(BranchPolicyError);
    expect(() => policyGroups(base({ direct_push_to_protected: 'forbidden' }, { qa: { merge_mode: 'auto' } }))).toThrow(BranchPolicyError);
  });

  test('a valid map that loosens a branch below git_strategy.policy is listed, naming branch and field', () => {
    const gs = base({ direct_push_to_protected: 'forbidden', merge_mode: 'human-approves', require_pr_reviews: 1 }, { main: { direct_push_to_protected: 'evidence' }, staging: { merge_mode: 'auto' } });
    const found = mapLoosening(gs);
    expect(found.map(l => `${l.branch}.${l.field}`)).toEqual(['main.direct_push_to_protected', 'staging.merge_mode']);
    expect(mapLooseningLine(found[0])).toContain('main.direct_push_to_protected: evidence, looser than git_strategy.policy (forbidden)');
    expect(mapLooseningFinding(found[1])).toMatchObject({ severity: 'info', field: 'branch_policy.staging.merge_mode' });
    expect(mapLoosening(base({ direct_push_to_protected: 'evidence', merge_mode: 'auto' }, { main: { direct_push_to_protected: 'forbidden' } }))).toEqual([]);
  });

  test('strictestRules keeps the strictest value of every overlapping ruleset, and one list unchanged', () => {
    expect(strictestRules([LIGHT])).toBe(LIGHT);
    const both = strictestRules([LIGHT, STRICT]);
    expect(detectLoosening(STRICT, both, 'o/r', 'staging')).toEqual([]);
    expect(detectLoosening(STRICT, LIGHT, 'o/r', 'staging')).not.toEqual([]);
  });

  test('rulesetCovers reads explicit refs, ~ALL, ~DEFAULT_BRANCH and fnmatch patterns', () => {
    expect(rulesetCovers(['refs/heads/main'], 'main', null)).toBe(true);
    expect(rulesetCovers(['~DEFAULT_BRANCH'], 'staging', 'staging')).toBe(true);
    expect(rulesetCovers(['~DEFAULT_BRANCH'], 'main', 'staging')).toBe(false);
    expect(rulesetCovers(['~ALL'], 'dev', null)).toBe(true);
    expect(rulesetCovers(['refs/heads/release/*'], 'release/1', null)).toBe(true);
    expect(rulesetCovers(['refs/heads/staging'], 'main', 'main')).toBe(false);
  });

  test('a branch moving to a lighter group: the narrowing is a loosening and apply refuses without both flags', () => {
    const { host, sent } = fakeHost({
      'repos/o/r/rulesets': [{ id: 1, name: RULESET_NAME }],
      ...ruleset(1, RULESET_NAME, ['refs/heads/main', 'refs/heads/staging'], STRICT),
      'repos/o/r/rules/branches/main': STRICT,
      'repos/o/r/rules/branches/staging': STRICT,
    });
    const none = captured(() => apply(S1, 'o/r', true, false, false, host));
    expect(none.code).toBe(1);
    expect(none.out).toContain('ruleset ProtectPublic: stops covering refs/heads/staging, which moves to the lighter ruleset');
    expect(none.out).toContain('staging: lowers required approvals 1 -> 0');
    expect(none.out).toContain('--narrow-refs --allow-loosening');
    expect(captured(() => apply(S1, 'o/r', true, true, false, host)).code).toBe(1);
    expect(captured(() => apply(S1, 'o/r', true, false, true, host)).code).toBe(1);
    expect(sent).toEqual([]);
    const both = captured(() => apply(S1, 'o/r', true, true, true, host));
    expect(both.code).toBe(0);
    expect(sent.filter(s => s.path.includes('rulesets')).map(s => [s.method, s.path, (s.body as { name?: string, conditions?: { ref_name: { include: string[] } } }).name, (s.body as { conditions?: { ref_name: { include: string[] } } }).conditions?.ref_name.include])).toEqual([
      ['POST', 'repos/o/r/rulesets', 'EDD staging', ['refs/heads/staging']],
      ['PUT', 'repos/o/r/rulesets/1', RULESET_NAME, ['refs/heads/main']],
    ]);
    expect(sent[0]?.body).toHaveProperty('bypass_actors');
    expect(sent[1]?.body).not.toHaveProperty('bypass_actors');
  });

  test('a branch moving to a stricter group is a tightening: no extra flag, and the EDD ruleset left behind is kept, never deleted', () => {
    const gs = base({ direct_push_to_protected: 'forbidden', merge_mode: 'human-approves', require_pr_reviews: 1 }, { staging: { feeds: 'main', promote: 'continuous' } });
    const { host, sent } = fakeHost({
      'repos/o/r/rulesets': [{ id: 1, name: RULESET_NAME }, { id: 2, name: 'EDD staging' }],
      ...ruleset(1, RULESET_NAME, ['refs/heads/main'], STRICT),
      ...ruleset(2, 'EDD staging', ['refs/heads/staging'], LIGHT),
      'repos/o/r/rules/branches/main': STRICT,
      'repos/o/r/rules/branches/staging': LIGHT,
    });
    const r = captured(() => apply(gs, 'o/r', true, false, false, host));
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('LOOSEN');
    expect(r.out).toContain('Kept, no group names it: EDD staging (id 2)');
    expect(sent.filter(s => s.path.includes('rulesets')).map(s => [s.method, s.path])).toEqual([['PUT', 'repos/o/r/rulesets/1']]);
    expect(sent.some(s => s.method === 'DELETE')).toBe(false);
    expect((sent[0]?.body as { conditions: { ref_name: { include: string[] } } }).conditions.ref_name.include).toEqual(['refs/heads/main', 'refs/heads/staging']);
  });

  test('a ruleset the yaml no longer names keeps protecting its branch, so dropping that branch from its group is no loosening while it stays', () => {
    const { host, sent } = fakeHost({
      'repos/o/r/rulesets': [{ id: 1, name: RULESET_NAME }, { id: 3, name: 'EDD old' }],
      ...ruleset(1, RULESET_NAME, ['refs/heads/main', 'refs/heads/staging'], STRICT),
      ...ruleset(3, 'EDD old', ['refs/heads/staging'], STRICT),
      'repos/o/r/rules/branches/main': STRICT,
      'repos/o/r/rules/branches/staging': STRICT,
    });
    const r = captured(() => apply(S1, 'o/r', false, false, false, host));
    expect(r.code).toBe(0);
    expect(r.out).toContain('Kept, no group names it: EDD old (id 3), covers refs/heads/staging');
    expect(r.out).toContain('Payload for EDD staging (dry run');
    expect(sent).toEqual([]);
  });

  test('a lighter rule set on a ruleset that also carries refs no protected branch names is a loosening for those refs', () => {
    const gs = base({ direct_push_to_protected: 'forbidden', merge_mode: 'auto' });
    const { host } = fakeHost({
      'repos/o/r/rulesets': [{ id: 1, name: RULESET_NAME }, { id: 4, name: 'Other' }],
      ...ruleset(1, RULESET_NAME, ['refs/heads/main', 'refs/heads/staging', 'refs/heads/dev'], STRICT),
      'repos/o/r/rules/branches/main': STRICT,
      'repos/o/r/rules/branches/staging': STRICT,
    });
    const r = captured(() => apply(gs, 'o/r', false, false, false, host));
    expect(r.code).toBe(1);
    expect(r.out).toContain('ruleset ProtectPublic on refs/heads/dev: lowers required approvals 1 -> 0');
  });

  test('a stale ruleset that is disabled or excludes the branch protects nothing, so the move is still a loosening', () => {
    for (const stale of [
      { id: 3, name: 'EDD old', enforcement: 'disabled', conditions: { ref_name: { include: ['refs/heads/staging'], exclude: [] } }, rules: STRICT },
      { id: 3, name: 'EDD old', enforcement: 'active', conditions: { ref_name: { include: ['~ALL'], exclude: ['refs/heads/staging'] } }, rules: STRICT },
    ]) {
      const { host, sent } = fakeHost({
        'repos/o/r/rulesets': [{ id: 1, name: RULESET_NAME }, { id: 3, name: 'EDD old' }],
        ...ruleset(1, RULESET_NAME, ['refs/heads/main', 'refs/heads/staging'], STRICT),
        'repos/o/r/rulesets/3': stale,
        'repos/o/r/rules/branches/main': STRICT,
        'repos/o/r/rules/branches/staging': STRICT,
      });
      const r = captured(() => apply(S1, 'o/r', true, false, false, host));
      expect(r.code).toBe(1);
      expect(r.out).toContain('staging: lowers required approvals 1 -> 0');
      expect(sent).toEqual([]);
    }
    expect(rulesetCoversBranch(hostRulesetOf('x', { enforcement: 'evaluate', conditions: { ref_name: { include: ['~ALL'] } } }) as HostRuleset, 'main', null)).toBe(false);
  });

  test('two groups that would share one ruleset name are refused', () => {
    const gs = base({ direct_push_to_protected: 'forbidden', merge_mode: 'auto' }, { 'a,b': { merge_mode: 'human-approves' } }, ['main', 'a', 'b', 'a,b']);
    const clash = { ...gs, strategy: 'solo-main', branch_policy: { 'a,b': { merge_mode: 'human-approves' }, 'main': { merge_mode: 'manual' } } } as unknown as GitStrategy;
    expect(policyGroups(gs).map(g => g.name)).toEqual([RULESET_NAME, 'EDD a,b']);
    expect(() => policyGroups(clash)).toThrow(BranchPolicyError);
  });

  test('no map: apply writes one ProtectPublic, as before', () => {
    const gs = base({ direct_push_to_protected: 'forbidden', merge_mode: 'human-approves', require_pr_reviews: 1 });
    const { host, sent } = fakeHost({
      'repos/o/r/rulesets': [{ id: 1, name: RULESET_NAME }],
      ...ruleset(1, RULESET_NAME, ['refs/heads/main', 'refs/heads/staging', '~DEFAULT_BRANCH'], STRICT),
      'repos/o/r/rules/branches/main': STRICT,
      'repos/o/r/rules/branches/staging': STRICT,
    });
    const r = captured(() => apply(gs, 'o/r', false, false, false, host));
    expect(r.code).toBe(0);
    expect(r.out).toContain('Payload (dry run — nothing sent):');
    expect(r.out).toContain('kept from the host ruleset (git_strategy.protected does not list them): ~DEFAULT_BRANCH');
    expect(sent).toEqual([]);
  });

  test('verify works per branch: the drifting branch is named, the other is in parity, and both NOTEs appear', () => {
    const { host } = fakeHost({
      'repos/o/r': { allow_auto_merge: true, allow_merge_commit: true, allow_squash_merge: false, allow_rebase_merge: false, visibility: 'private', default_branch: 'staging' },
      'repos/o/r/rulesets': [{ id: 1, name: RULESET_NAME }, { id: 2, name: 'EDD staging' }],
      ...ruleset(1, RULESET_NAME, ['refs/heads/main', '~DEFAULT_BRANCH'], STRICT),
      ...ruleset(2, 'EDD staging', ['refs/heads/staging'], LIGHT),
      'repos/o/r/rules/branches/main': STRICT,
      'repos/o/r/rules/branches/staging': strictestRules([STRICT, LIGHT]),
    });
    const r = captured(() => verify(S1, 'o/r', false, host));
    expect(r.code).toBe(1);
    expect(r.out).toContain('✖ staging.merge_mode');
    expect(r.out).not.toContain('✖ main.');
    expect(r.out).toContain('staging.rulesets: staging is covered by 2 managed rulesets: ProtectPublic, EDD staging');
    expect(r.out).toContain('ruleset.ProtectPublic.default_branch: ruleset ProtectPublic includes ~DEFAULT_BRANCH, which is staging');
  });

  test('verify in parity with two groups exits 0, and warns about a map that loosens a branch', () => {
    const gs = base({ direct_push_to_protected: 'forbidden', merge_mode: 'human-approves', require_pr_reviews: 1 }, { staging: { merge_mode: 'auto' } });
    const { host } = fakeHost({
      'repos/o/r/rulesets': [{ id: 1, name: RULESET_NAME }, { id: 2, name: 'EDD staging' }],
      ...ruleset(1, RULESET_NAME, ['refs/heads/main'], STRICT),
      ...ruleset(2, 'EDD staging', ['refs/heads/staging'], LIGHT),
      'repos/o/r/rules/branches/main': STRICT,
      'repos/o/r/rules/branches/staging': LIGHT,
    });
    const r = captured(() => verify(gs, 'o/r', false, host));
    expect(r.out).toContain('DRIFT (0)');
    expect(r.out).toContain('branch_policy.staging.merge_mode: staging.merge_mode: approvals 0, looser than git_strategy.policy (approvals 1)');
    expect(r.out).not.toContain('.rulesets:');
    expect(r.code).toBe(0);
  });

  test('softenUndeclared reads the branch entry: a merge_mode the map declares keeps its drift', () => {
    const gs = base({ direct_push_to_protected: 'forbidden', merge_mode: null }, { main: { merge_mode: 'auto' } });
    const findings: Finding[] = [
      { severity: 'drift', field: 'main.merge_mode', declared: 'x', enforced: 'y' },
      { severity: 'drift', field: 'staging.merge_mode', declared: 'x', enforced: 'y' },
    ];
    softenUndeclared(gs, findings);
    expect(findings.map(f => f.severity)).toEqual(['drift', 'info']);
  });
});

describe('spliceKeys with create, and spliceListItems: the preset writes new blocks in place', () => {
  const YAML = [
    'git_strategy:',
    '  strategy: solo-main # DEFAULT, not a decision',
    '  policy:',
    '    merge_mode: auto # auto | human-approves | manual',
    '  meta:',
    '    strategy_source: inherited',
    '',
    '# a comment that belongs to the next block',
    'evidence:',
    '  static:',
    '    - id: lint',
    '      cmd: bun run lint',
    '  human:',
    '    paths: []',
    '',
  ].join('\n');

  test('create builds a missing parent block at the end of its block, comments kept', () => {
    const out = spliceKeys(YAML, [
      { path: ['git_strategy', 'branch_policy', 'staging'], value: '{ feeds: main }', create: true },
      { path: ['git_strategy', 'branch_policy', 'main'], value: '{ feeds: null }', create: true },
    ]);
    expect(out).toContain('    strategy_source: inherited\n  branch_policy:\n    staging: { feeds: main }\n    main: { feeds: null }\n\n# a comment that belongs to the next block');
    expect(out).toContain('    merge_mode: auto # auto | human-approves | manual');
  });

  test('without create a missing parent block is still refused', () => {
    expect(() => spliceKeys(YAML, [{ path: ['git_strategy', 'branch_policy', 'main'], value: '{}' }])).toThrow('no block-style git_strategy.branch_policy');
  });

  test('appends items to a block sequence, matching its indent', () => {
    const out = spliceListItems(YAML, ['evidence', 'static'], ['{ id: unit, cmd: bun test }']);
    expect(out).toContain('      cmd: bun run lint\n    - { id: unit, cmd: bun test }\n  human:');
  });

  test('creates a missing sequence key with its items', () => {
    const out = spliceListItems(YAML, ['evidence', 'agentic'], ['{ id: a, kind: smoke, envs: [production] }']);
    expect(out.endsWith('    paths: []\n  agentic:\n    - { id: a, kind: smoke, envs: [production] }\n')).toBe(true);
  });

  test('refuses a sequence written inline, and a parse that changes anything else', () => {
    expect(() => spliceListItems(YAML.replace('    paths: []', '    paths: []\n  agentic: []'), ['evidence', 'agentic'], ['{ id: a }'])).toThrow('not a block sequence');
    expect(() => spliceListItems(YAML, ['evidence', 'static'], ['{ id: [unclosed'])).toThrow();
  });
});

describe('setup writes a block list over, and lines prettier accepts', () => {
  const YAML = [
    'git_strategy:',
    '  strategy: main-integration',
    '  protected:',
    '    - main',
    '    - dev',
    '  policy:',
    '    merge_mode: auto',
    '',
  ].join('\n');
  const DELIVERY = '{ preset: continuous, migrations: evidence, incidents: agentic, notify_on: [release, incident] }';
  const DEV = '{ direct_push_to_protected: forbidden, merge_mode: auto, require_pr_reviews: 0, feeds: main, promote: continuous }';

  async function prettierClean(text: string): Promise<boolean> {
    const config = await resolveConfig(join(import.meta.dir, '..', '.agents', 'project.yaml'));
    return await format(text, { ...config, parser: 'yaml' }) === text;
  }

  test('a block-style list is replaced by the flow list, nothing else moves', () => {
    const out = spliceKeys(YAML, [{ path: ['git_strategy', 'protected'], value: '[main, dev, staging]' }]);
    expect(out).toBe(YAML.replace('  protected:\n    - main\n    - dev\n', '  protected: [main, dev, staging]\n'));
  });

  test('a flow value too long for its line moves to the next one, and breaks one entry per line when that is still too long', async () => {
    const out = spliceKeys(YAML, [
      { path: ['git_strategy', 'delivery'], value: DELIVERY, create: true },
      { path: ['git_strategy', 'branch_policy', 'dev'], value: DEV, create: true },
      { path: ['git_strategy', 'branch_policy', 'main'], value: '{ feeds: null }', create: true },
    ]);
    expect(out).toContain(`  delivery:\n    ${DELIVERY}\n`);
    expect(out).toContain('  branch_policy:\n    dev:\n      {\n        direct_push_to_protected: forbidden,\n        merge_mode: auto,\n        require_pr_reviews: 0,\n        feeds: main,\n        promote: continuous,\n      }\n    main: { feeds: null }\n');
    expect(await prettierClean(out)).toBe(true);
  });

  test('a value prettier wrapped is written over in place on the next run', async () => {
    const wrapped = spliceKeys(YAML, [{ path: ['git_strategy', 'delivery'], value: DELIVERY, create: true }, { path: ['git_strategy', 'branch_policy', 'dev'], value: DEV, create: true }]);
    const out = spliceKeys(wrapped, [{ path: ['git_strategy', 'delivery'], value: '{ preset: continuous }' }, { path: ['git_strategy', 'branch_policy', 'dev'], value: '{ feeds: main }' }]);
    expect(out).toContain('  delivery: { preset: continuous }\n');
    expect(out).toContain('    dev: { feeds: main }\n');
    expect(await prettierClean(out)).toBe(true);
  });

  test('a list item too long for its line breaks the way prettier breaks it', async () => {
    const text = 'evidence:\n  static:\n    - id: lint\n';
    const item = '{ id: promote-regression, kind: test-run, tool: bun, envs: [staging], min_depth: deep, stage: [promote] }';
    const out = spliceListItems(text, ['evidence', 'agentic'], [item]);
    expect(out).toBe('evidence:\n  static:\n    - id: lint\n  agentic:\n    - {\n        id: promote-regression,\n        kind: test-run,\n        tool: bun,\n        envs: [staging],\n        min_depth: deep,\n        stage: [promote],\n      }\n');
    expect(await prettierClean(out)).toBe(true);
  });

  test('the preview shows only the lines that changed, even when several move together', () => {
    const plain = (lines: string[]): string[] => lines.map(l => stripVTControlCharacters(l));
    expect(plain(lineDiff('a\nb\nc\nd\n', 'a\nx\ny\nb\nd\n'))).toEqual(['+ x', '+ y', '- c']);
    expect(plain(lineDiff(YAML, YAML.replace('  protected:\n    - main\n    - dev\n', '  protected: [main, dev]\n')))).toEqual(['-   protected:', '-     - main', '-     - dev', '+   protected: [main, dev]']);
  });
});

describe('the Actions policy that lets evidence.yml run on pull_request_target: apply creates it, verify blocks without it', () => {
  const EVIDENCE: EvidenceContract = { static: [{ id: 'lint', cmd: 'bun run lint', where: ['pre-push', 'ci'] }] };
  const ALLOW = { name: 'edd-evidence-pull-request-target', source_type: 'Repository', enforcement: 'active', conditions: { workflow_path: { include: ['.github/workflows/evidence.yml'], exclude: [] } }, rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }] };
  const gs = (mergeMode = 'manual'): GitStrategy => ({
    strategy: 'solo-main',
    branches: { production: 'main', integration: null, ephemeral_pattern: null },
    protected: ['main'],
    decisions: { promote_method: 'n/a', feature_merge: 'n/a', hotfix_policy: 'n/a' },
    policy: { direct_push_to_protected: 'forbidden', merge_mode: mergeMode, admin_bypass: true, require_pr_reviews: 1 },
    meta: { strategy_source: 'chosen' },
  });
  const RULES = buildRules(effectiveForApply(gs()), false, [], requiredCheckContexts(EVIDENCE), null);
  const POLICIES = 'repos/o/r/actions/policies?per_page=100';

  interface Sent { method: string, path: string, body: unknown, args?: string[] }
  function fake(visibility: string, policies: Record<string, unknown>[] | null, evidence: EvidenceContract | null = EVIDENCE): { host: PolicyHost, sent: Sent[], reads: string[] } {
    const sent: Sent[] = [];
    const reads: string[] = [];
    const all: Record<string, unknown> = {
      'repos/o/r': { allow_auto_merge: false, allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: true, visibility, default_branch: 'main' },
      'repos/o/r/rulesets': [{ id: 1, name: RULESET_NAME }],
      'repos/o/r/rulesets/1': { id: 1, name: RULESET_NAME, enforcement: 'active', conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } }, rules: RULES, bypass_actors: [{ actor_type: 'OrganizationAdmin', bypass_mode: 'always' }] },
      'repos/o/r/rules/branches/main': RULES,
      'repos/o/r/actions/permissions/workflow': { can_approve_pull_request_reviews: false },
      ...(policies === null
        ? {}
        : {
            [POLICIES]: { total_count: policies.length, policies: policies.map((p, i) => ({ id: i + 1, name: p.name, source_type: p.source_type, enforcement: p.enforcement })) },
            ...Object.fromEntries(policies.map((p, i) => [`repos/o/r/actions/policies/${i + 1}`, { id: i + 1, ...p }])),
          }),
    };
    return {
      sent,
      reads,
      host: {
        read: (path) => {
          reads.push(path);
          return Object.hasOwn(all, path) ? all[path] : null;
        },
        classic: () => 1,
        send: (method, path, body, args) => {
          sent.push({ method, path, body, args });
          return { ok: true, error: '' };
        },
        codeowners: false,
        evidence,
      },
    };
  }
  function captured(fn: () => number): { code: number, out: string } {
    const lines: string[] = [];
    const spy = spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
    try { return { code: fn(), out: Bun.stripANSI(lines.join('\n')) }; }
    finally { spy.mockRestore(); }
  }
  const policyWrites = (sent: Sent[]): Sent[] => sent.filter(s => s.path.includes('actions/policies'));

  test('the payload is the one that works on a public repository', () => {
    expect(EVIDENCE_ACTIONS_POLICY).toEqual({ name: 'edd-evidence-pull-request-target', enforcement: 'active', conditions: { workflow_path: { include: ['.github/workflows/evidence.yml'], exclude: [] } }, rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }] });
  });

  test('actionsPolicyStep: create on a public repo without it, nothing on a private one or with no evidence contract', () => {
    expect(actionsPolicyStep('public', EVIDENCE, () => []).action).toBe('create');
    expect(actionsPolicyStep('public', EVIDENCE, () => [ALLOW]).action).toBe('none');
    expect(actionsPolicyStep('public', EVIDENCE, () => null).action).toBe('unknown');
    expect(actionsPolicyStep('public', null, () => []).action).toBe('none');
    let read = false;
    expect(actionsPolicyStep('private', EVIDENCE, () => { read = true; return []; }).action).toBe('none');
    expect(actionsPolicyStep('internal', EVIDENCE, () => { read = true; return []; }).action).toBe('none');
    expect(read).toBe(false);
  });

  test('apply dry run on a public repository shows the policy payload and sends nothing', () => {
    const { host, sent } = fake('public', []);
    const r = captured(() => apply(gs(), 'o/r', false, false, false, host));
    expect(r.code).toBe(0);
    expect(r.out).toContain('Actions policy payload (dry run — nothing sent): POST repos/o/r/actions/policies');
    expect(r.out).toContain('"allowed_events": [');
    expect(sent).toEqual([]);
  });

  test('apply --yes on a public repository creates the policy with the API version header', () => {
    const { host, sent } = fake('public', []);
    const r = captured(() => apply(gs(), 'o/r', true, false, false, host));
    expect(r.code).toBe(0);
    expect(policyWrites(sent)).toEqual([{ method: 'POST', path: 'repos/o/r/actions/policies', body: EVIDENCE_ACTIONS_POLICY, args: ['-H', 'X-GitHub-Api-Version: 2026-03-10'] }]);
    expect(r.out).toContain('POST repos/o/r/actions/policies succeeded.');
  });

  test('apply creates nothing when a repository or an inherited policy already allows it', () => {
    for (const p of [ALLOW, { ...ALLOW, name: 'org-wide', source_type: 'Organization' }]) {
      const { host, sent } = fake('public', [p]);
      const r = captured(() => apply(gs(), 'o/r', true, false, false, host));
      expect(r.code).toBe(0);
      expect(policyWrites(sent)).toEqual([]);
      expect(r.out).toContain('allows pull_request_target for .github/workflows/evidence.yml');
    }
  });

  test('apply never creates, edits or deletes when a policy restricts the workflow without pull_request_target', () => {
    const narrow = { ...ALLOW, name: 'push only', rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['push'] } }] };
    const { host, sent } = fake('public', [narrow]);
    const r = captured(() => apply(gs(), 'o/r', true, false, false, host));
    expect(r.code).toBe(0);
    expect(policyWrites(sent)).toEqual([]);
    expect(r.out).toContain('"push only"');
  });

  test('apply on a private repository neither reads nor writes Actions policies', () => {
    const { host, sent, reads } = fake('private', []);
    const r = captured(() => apply(gs(), 'o/r', true, false, false, host));
    expect(r.code).toBe(0);
    expect(policyWrites(sent)).toEqual([]);
    expect(reads.some(p => p.includes('actions/policies'))).toBe(false);
  });

  test('apply with the policies unreadable (403, 404) warns and creates nothing', () => {
    const { host, sent } = fake('public', null);
    const r = captured(() => apply(gs(), 'o/r', true, false, false, host));
    expect(r.code).toBe(0);
    expect(policyWrites(sent)).toEqual([]);
    expect(r.out).toContain('could not be read');
  });

  test('apply --yes creates the policy even when the edd/evidence guard refuses the ruleset, because the check cannot report without it', () => {
    const { host, sent } = fake('public', []);
    const r = captured(() => apply(gs('auto'), 'o/r', true, false, false, host));
    expect(r.code).toBe(1);
    expect(policyWrites(sent).map(s => [s.method, s.path])).toEqual([['POST', 'repos/o/r/actions/policies']]);
    expect(sent.some(s => s.path.includes('rulesets'))).toBe(false);
  });

  test('verify: a public repository with an evidence contract and no allowing policy is DRIFT with the fix command', () => {
    const { host } = fake('public', []);
    const r = captured(() => verify(gs(), 'o/r', false, host));
    expect(r.code).toBe(1);
    expect(r.out).toContain('✖ repo.pull_request_target');
    expect(r.out).toContain('bun run git:policy apply --yes');
  });

  test('verify: the allowing policy, a private repository or no evidence contract is no drift', () => {
    for (const { host, reads } of [fake('public', [ALLOW]), fake('private', []), fake('public', [], null)]) {
      const r = captured(() => verify(gs(), 'o/r', false, host));
      expect(r.out).not.toContain('✖ repo.pull_request_target');
      if (reads.length > 0 && (host.read('repos/o/r') as { visibility: string }).visibility === 'private') {
        expect(reads.some(p => p.includes('actions/policies'))).toBe(false);
      }
    }
  });

  test('verify: unreadable policies (403, 404) are a note, never drift', () => {
    const { host } = fake('public', null);
    const r = captured(() => verify(gs(), 'o/r', false, host));
    expect(r.out).not.toContain('✖ repo.pull_request_target');
    expect(r.out).toContain('▲ repo.pull_request_target');
  });
});

describe('classic protection: enforce_admins is the admin bypass of a branch no ruleset governs', () => {
  test('a declared bypass that classic protection enforces away is drift on <branch>.enforce_admins', () => {
    expect(enforceAdminsFinding('main', true, { enforce_admins: { enabled: true } })).toEqual({ severity: 'drift', field: 'main.enforce_admins', declared: 'false (admin_bypass: true)', enforced: 'true' });
    expect(enforceAdminsFinding('dev', false, { enforce_admins: { enabled: false } })?.field).toBe('dev.enforce_admins');
  });

  test('a matching value is no finding', () => {
    expect(enforceAdminsFinding('main', true, { enforce_admins: { enabled: false } })).toBeNull();
    expect(enforceAdminsFinding('main', false, { enforce_admins: { enabled: true } })).toBeNull();
  });

  test('an unread value is UNKNOWN, never drift', () => {
    const f = enforceAdminsFinding('main', false, null);
    expect(f?.severity).toBe('info');
    expect(f?.unknown).toBe(true);
  });

  function classicHost(enforceAdmins: boolean, configured = true): PolicyHost {
    const bodies: Record<string, unknown> = {
      'repos/o/r': { allow_auto_merge: false, visibility: 'private', default_branch: 'main' },
      'repos/o/r/branches/main/protection': { enforce_admins: { enabled: enforceAdmins } },
    };
    return {
      read: path => (Object.hasOwn(bodies, path) ? bodies[path] : null),
      classic: () => (configured ? 0 : 1),
      send: () => ({ ok: true, error: '' }),
      codeowners: false,
      evidence: null,
    };
  }
  function captured(fn: () => number): { code: number, out: string } {
    const lines: string[] = [];
    const spy = spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
    try { return { code: fn(), out: stripVTControlCharacters(lines.join('\n')) }; }
    finally { spy.mockRestore(); }
  }

  test('verify on a classic-only repo lists an accepted enforce_admins divergence under ACCEPTED', () => {
    const accepted: AcceptedDivergence = { field: 'main.enforce_admins', reason: 'promotion is a fast-forward mirror push' };
    const gs = strategy({ admin_bypass: false, accepted_divergences: [accepted] });
    const r = captured(() => verify(gs, 'o/r', false, classicHost(false)));
    expect(r.out).toContain('ACCEPTED (1)');
    expect(r.out).toContain('main.enforce_admins');
    expect(r.out).not.toContain('STALE');
  });

  test('verify reports the same divergence as drift until it is accepted', () => {
    const r = captured(() => verify(strategy({ admin_bypass: false }), 'o/r', false, classicHost(false)));
    expect(r.out).toMatch(/DRIFT \(\d+\):[\s\S]*main\.enforce_admins/);
  });

  test('without classic protection there is no enforce_admins finding', () => {
    const r = captured(() => verify(strategy({ admin_bypass: false }), 'o/r', false, classicHost(false, false)));
    expect(r.out).not.toContain('enforce_admins');
  });
});
