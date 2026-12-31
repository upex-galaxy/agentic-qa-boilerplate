import type { GitStrategy, Rule } from '../git-policy.ts';
import type { AskQuestion, HostState, SetupDeps, SetupFlags, SetupQuestion } from './git-policy-setup.ts';

import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { format, resolveConfig } from 'prettier';
import { parse as parseYaml } from 'yaml';

import { INSTALL_EXTRA_VALUES, parseGitPolicyQuestions } from '../../cli/install.ts';
import { validateBranchPolicy } from './edd/branch-policy.ts';
import { CORE_GATE_PATHS, defaultStatic, EXTRAS, loadContract } from './edd/contract.ts';
import { globMatch } from './edd/depth.ts';

import {
  assessPreflight,
  codeownersLines,
  CONTINUOUS_DEPLOYMENT_WARNING,
  coreEvidenceBlock,
  coreTestPaths,
  DEPLOYMENTS_NOTE,
  derivePlan,
  EXTRA_PRESETS,
  gatePaths,
  isPlanGate,
  missingCodeownersLines,
  normalizeOwner,
  parseSetupFlags,
  PROMOTE_NEEDS_CHAIN,
  readHostState,
  renderHandoff,
  renderPlan,
  ROOT_SOURCE_GLOB,
  RULESETS_GATED,
  runSetup,
  SETUP_EXTRAS,
  setupDefaults,
  setupEdits,
  setupQuestions,
  STRATEGIES,
  supabaseChosen,
  withAnswers,
} from './git-policy-setup.ts';

const SLUG = 'acme/widgets';
const ROOT = ROOT_SOURCE_GLOB;
const USUAL = [ROOT, 'app/**', 'components/**', 'lib/**', 'pages/**', 'server/**', 'src/**', 'tests/**'];
const USUAL_SUPABASE = [...USUAL, 'supabase/migrations/**'];

function projectYaml(policy: { push?: string, merge?: string, source?: string, strategy?: string, featureMerge?: string, production?: string } = {}): string {
  return [
    'project:',
    '  project_name: Widgets',
    '',
    'git_strategy:',
    `  strategy: ${policy.strategy ?? 'solo-main'} # DEFAULT, not a decision`,
    '  branches:',
    `    production: ${policy.production ?? 'main'} # release / default branch`,
    '    integration: null',
    '    ephemeral_pattern: null',
    '  protected: [main]',
    '  decisions:',
    '    promote_method: n/a',
    `    feature_merge: ${policy.featureMerge ?? 'merge-commit'}`,
    '    hotfix_policy: n/a',
    '  policy:',
    `    direct_push_to_protected: ${policy.push ?? 'confirm'} # forbidden | confirm | allowed | evidence`,
    `    merge_mode: ${policy.merge ?? 'null'}`,
    '    admin_bypass: true',
    '    require_pr_reviews: 0',
    '  meta:',
    '    setup_version: 1',
    `    strategy_source: ${policy.source ?? 'inherited'} # inherited | chosen`,
    '',
    'evidence:',
    '  static:',
    '    - { id: lint, cmd: bun run lint:check, where: [pre-push, ci] }',
    '    - { id: unit, cmd: bun test, where: [pre-push] }',
    '  human:',
    '    paths: [\'.github/workflows/**\', \'scripts/edd.ts\', \'CODEOWNERS\']',
    '',
  ].join('\n');
}

function gsOf(text: string): GitStrategy {
  return (parseYaml(text) as { git_strategy: GitStrategy }).git_strategy;
}

const ACTIONS_RUNS = {
  check_runs: [
    { name: 'edd/evidence', app: { id: 15368, slug: 'github-actions' }, conclusion: 'success', started_at: '2026-11-27T10:00:00Z' },
    { name: 'lint', app: { id: 15368, slug: 'github-actions' }, started_at: '2026-11-27T10:00:00Z' },
  ],
};

const HOST_PR_RULES: Rule[] = [
  { type: 'deletion' },
  { type: 'non_fast_forward' },
  { type: 'required_signatures' },
];

const MAIN_ONLY = { ref_name: { include: ['refs/heads/main'], exclude: [] } };

function hostBodies(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [`repos/${SLUG}`]: { permissions: { admin: true, push: true }, owner: { login: 'acme', type: 'Organization' }, visibility: 'public', allow_auto_merge: false, allow_merge_commit: true, allow_squash_merge: false, allow_rebase_merge: false },
    'user': { login: 'ana' },
    [`repos/${SLUG}/rulesets`]: [{ id: 7, name: 'ProtectPublic' }],
    [`repos/${SLUG}/rulesets/7`]: { rules: HOST_PR_RULES, conditions: MAIN_ONLY },
    [`repos/${SLUG}/rules/branches/main`]: HOST_PR_RULES,
    [`repos/${SLUG}/commits/main/check-runs?per_page=100`]: ACTIONS_RUNS,
    [`repos/${SLUG}/actions/permissions/workflow`]: { default_workflow_permissions: 'write', can_approve_pull_request_reviews: true },
    'orgs/acme/actions/permissions/workflow': null,
    ...over,
  };
}

interface Harness {
  deps: SetupDeps
  printed: string[]
  asked: AskQuestion[]
  written: string[]
  applied: boolean[]
  codeowners: string[]
}

function harness(opts: { text?: string, interactive?: boolean, answers?: (string | boolean | null)[], bodies?: Record<string, unknown>, slug?: string | null, gateReady?: boolean, scopes?: string[] | null, existingCodeowners?: string | null, files?: Record<string, string> } = {}): Harness {
  let project = opts.text ?? projectYaml();
  const answers = [...(opts.answers ?? [])];
  const bodies = opts.bodies ?? hostBodies();
  const h: Harness = { printed: [], asked: [], written: [], applied: [], codeowners: [], deps: undefined as unknown as SetupDeps };
  h.deps = {
    interactive: opts.interactive ?? false,
    lang: 'en',
    ask: async (q) => {
      h.asked.push(q);
      const next = answers.shift();
      if (next === undefined) { throw new Error(`unscripted question: ${q.id}`); }
      return next === null ? q.default : next;
    },
    print: (l) => { h.printed.push(l); },
    readProject: () => project,
    writeProject: (t) => {
      h.written.push(t);
      project = t;
    },
    slug: opts.slug === undefined ? SLUG : opts.slug,
    gh: path => (path in bodies ? bodies[path] ?? null : null),
    scopes: () => (opts.scopes === undefined ? ['repo', 'workflow'] : opts.scopes),
    gateReady: opts.gateReady ?? true,
    codeowners: () => opts.existingCodeowners ?? null,
    writeCodeowners: (t) => { h.codeowners.push(t); },
    applyHost: (write) => {
      h.applied.push(write);
      return 0;
    },
    ...(opts.files
      ? {
          readFile: (path: string) => opts.files?.[path] ?? null,
          exists: (path: string) => Object.keys(opts.files ?? {}).some(f => f === path || f.startsWith(`${path}/`)),
          listFiles: () => Object.keys(opts.files ?? {}),
        }
      : {}),
  };
  return h;
}

const NO_FLAGS: SetupFlags = { planOnly: false, writePolicy: false };
const ENTER = null;

describe('setupDefaults: Enter accepts the EDD defaults', () => {
  test('an inherited policy defaults to forbidden (PR flow) and auto', () => {
    expect(setupDefaults(gsOf(projectYaml()), true)).toEqual({ strategy: 'solo-main', push: 'forbidden', merge: 'auto' });
  });

  test('without the evidence gate, the push default stays forbidden', () => {
    expect(setupDefaults(gsOf(projectYaml()), false).push).toBe('forbidden');
  });

  test('a chosen policy keeps its own values as the defaults', () => {
    const gs = gsOf(projectYaml({ push: 'forbidden', merge: 'manual', source: 'chosen', strategy: 'gitflow' }));
    expect(setupDefaults(gs, true)).toEqual({ strategy: 'gitflow', push: 'forbidden', merge: 'manual' });
  });
});

describe('setupQuestions', () => {
  test('three questions, each choice with a plain-words line, the recommended one marked', () => {
    const qs = setupQuestions(gsOf(projectYaml()), 'en', true);
    expect(qs.map(q => q.id)).toEqual(['strategy', 'push', 'merge']);
    expect(qs[0].choices.map(c => c.value)).toEqual(STRATEGIES);
    expect(qs[1].choices.map(c => c.value)).toEqual(['evidence', 'confirm', 'allowed', 'forbidden']);
    expect(qs[2].choices.map(c => c.value)).toEqual(['auto', 'human-approves', 'manual']);
    for (const q of qs) {
      expect(q.choices.every(c => c.day.length > 20)).toBe(true);
      expect(q.choices.filter(c => c.rec).length).toBe(1);
    }
    expect(qs[2].choices.find(c => c.rec)!.value).toBe('auto');
  });

  test('evidence is not offered when the gate is missing', () => {
    expect(setupQuestions(gsOf(projectYaml()), 'en', false)[1].choices.map(c => c.value)).not.toContain('evidence');
  });

  test('Spanish copy for the installer', () => {
    const [s] = setupQuestions(gsOf(projectYaml()), 'es', true);
    expect(s.title).toBe('Qué estrategia de ramas usa este repositorio?');
  });
});

describe('parseSetupFlags', () => {
  test('reads every flag', () => {
    expect(parseSetupFlags(['--strategy', 'gitflow', '--push', 'confirm', '--merge', 'manual', '--plan-only', '--write-policy', '--codeowner', 'ana'])).toEqual({
      strategy: 'gitflow',
      push: 'confirm',
      merge: 'manual',
      codeowner: 'ana',
      planOnly: true,
      writePolicy: true,
    });
  });

  test('rejects unknown values and flags', () => {
    expect(parseSetupFlags(['--merge', 'squash'])).toHaveProperty('error');
    expect(parseSetupFlags(['--push', 'sometimes'])).toHaveProperty('error');
    expect(parseSetupFlags(['--strategy', 'yolo'])).toHaveProperty('error');
    expect(parseSetupFlags(['--yes'])).toHaveProperty('error');
    expect(parseSetupFlags(['--merge'])).toHaveProperty('error');
  });
});

describe('normalizeOwner', () => {
  test('logins, teams and emails', () => {
    expect(normalizeOwner('ana')).toBe('@ana');
    expect(normalizeOwner('@acme/qa-leads')).toBe('@acme/qa-leads');
    expect(normalizeOwner('ana@acme.io')).toBe('ana@acme.io');
    expect(normalizeOwner('two words')).toBeNull();
  });
});

describe('withAnswers / setupEdits: the keys setup writes', () => {
  test('main-integration gets its integration branch protected', () => {
    const next = withAnswers(gsOf(projectYaml()), { strategy: 'main-integration', push: 'forbidden', merge: 'auto' });
    expect(next.branches.integration).toBe('staging');
    expect(next.protected).toEqual(['main', 'staging']);
    expect(next.meta.strategy_source).toBe('chosen');
  });

  test('human-approves raises require_pr_reviews to at least 1', () => {
    const next = withAnswers(gsOf(projectYaml()), { strategy: 'github-flow', push: 'forbidden', merge: 'human-approves' });
    expect(next.policy.require_pr_reviews).toBe(1);
  });

  test('answers equal to the file produce no edit at all', () => {
    const gs = gsOf(projectYaml({ push: 'evidence', merge: 'auto', source: 'chosen' }));
    expect(setupEdits(gs, { strategy: 'solo-main', push: 'evidence', merge: 'auto' })).toEqual([]);
  });
});

describe('merge method (owner decision E3)', () => {
  test('an undecided project gets the merge commit, written with the other keys', () => {
    const gs = gsOf(projectYaml({ featureMerge: 'n/a' }));
    const edits = setupEdits(gs, { strategy: 'solo-main', push: 'evidence', merge: 'auto' });
    expect(edits.find(e => e.path.at(-1) === 'feature_merge')?.value).toBe('merge-commit');
  });

  test('a project that already chose keeps its own method (D4); a flag overrides', () => {
    const gs = gsOf(projectYaml({ featureMerge: 'squash' }));
    expect(withAnswers(gs, { strategy: 'github-flow', push: 'forbidden', merge: 'auto' }).decisions.feature_merge).toBe('squash');
    expect(withAnswers(gs, { strategy: 'github-flow', push: 'forbidden', merge: 'auto', featureMerge: 'rebase-merge' }).decisions.feature_merge).toBe('rebase-merge');
    expect(parseSetupFlags(['--feature-merge', 'fast-forward'])).toHaveProperty('error');
  });

  test('Enter on the three questions ends on the merge commit; the plan and hand-off name it', async () => {
    const bodies = hostBodies({ [`repos/${SLUG}`]: { permissions: { admin: false, push: true }, owner: { login: 'acme', type: 'Organization' }, allow_merge_commit: true, allow_squash_merge: false, allow_rebase_merge: false } });
    const h = harness({ text: projectYaml({ featureMerge: 'n/a', push: 'forbidden', source: 'chosen', merge: 'auto' }), interactive: true, answers: [ENTER, ENTER, ENTER, true], bodies });
    expect(await runSetup(h.deps, NO_FLAGS)).toBe(0);
    expect(h.asked.map(q => q.id)).toEqual(['strategy', 'push', 'merge', 'write']);
    expect(gsOf(h.written[0]).decisions.feature_merge).toBe('merge-commit');
    const out = h.printed.join('\n');
    expect(out).toContain('merge method: merge (decisions.feature_merge: merge-commit)');
    expect(out).toContain('"allowed_merge_methods": [');
    expect(out).toContain('merge method: merge;');
  });
});

describe('gitlab-flow protects production', () => {
  test('an unchosen production becomes production, and main, pre-production and production are protected', () => {
    const next = withAnswers(gsOf(projectYaml()), { strategy: 'gitlab-flow', push: 'forbidden', merge: 'auto' });
    expect(next.branches.production).toBe('production');
    expect(next.protected).toEqual(['production', 'main', 'pre-production']);
    const edits = setupEdits(gsOf(projectYaml()), { strategy: 'gitlab-flow', push: 'forbidden', merge: 'auto' });
    expect(edits.find(e => e.path.at(-1) === 'production')?.value).toBe('production');
  });

  test('a gitlab-flow project that chose its production branch keeps it', () => {
    const gs = gsOf(projectYaml({ strategy: 'gitlab-flow', source: 'chosen', production: 'live' }));
    expect(withAnswers(gs, { strategy: 'gitlab-flow', push: 'forbidden', merge: 'auto' }).branches.production).toBe('live');
    const kept = gsOf(projectYaml({ strategy: 'gitlab-flow', source: 'chosen' }));
    expect(withAnswers(kept, { strategy: 'gitlab-flow', push: 'forbidden', merge: 'auto' }).branches.production).toBe('main');
  });
});

describe('codeowners', () => {
  test('one anchored line per gate path, minus the ones already owned', () => {
    const lines = codeownersLines(['.github/workflows/**', 'scripts/edd.ts'], '@ana');
    expect(lines).toEqual(['/.github/workflows/** @ana', '/scripts/edd.ts @ana']);
    expect(missingCodeownersLines('/scripts/edd.ts @bob\n', lines)).toEqual(['/.github/workflows/** @ana']);
  });
});

function hostState(over: Partial<HostState> = {}): HostState {
  return {
    repo: { permissions: { admin: true, push: true }, owner: { login: 'acme', type: 'Organization' }, visibility: 'public' },
    login: 'ana',
    scopes: ['repo'],
    checkRuns: ACTIONS_RUNS,
    actions: { can_approve_pull_request_reviews: false },
    orgActionsReadable: true,
    rulesetId: 7,
    rulesetRules: HOST_PR_RULES,
    rulesetInclude: ['refs/heads/main'],
    branchRules: { main: HOST_PR_RULES },
    ...over,
  };
}

const AUTO_FORBIDDEN = (): GitStrategy => withAnswers(gsOf(projectYaml()), { strategy: 'solo-main', push: 'forbidden', merge: 'auto' });

describe('assessPreflight: what can stop an apply before any write', () => {
  test('an admin with everything in place has no blocker', () => {
    const pre = assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence', 'lint'], hostState());
    expect(pre).toMatchObject({ reachable: true, admin: true, permission: 'admin', blockers: [], integrationId: 15368 });
  });

  test('a write collaborator is not an admin', () => {
    const pre = assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence'], hostState({ repo: { permissions: { admin: false, push: true } } }));
    expect(pre.admin).toBe(false);
    expect(pre.permission).toBe('write');
  });

  test('a required check that never ran blocks (the never-reports trap)', () => {
    const pre = assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence', 'lint', 'types'], hostState());
    expect(pre.blockers.join(' ')).toContain('never reported on main: types');
  });

  test('edd/evidence seen only on a PR head clears the guard; seen nowhere asks for the first pull request', () => {
    const tip = { check_runs: [{ name: 'lint', app: { id: 15368, slug: 'github-actions' } }] };
    const onPr = { check_runs: [{ name: 'edd/evidence', app: { id: 15368, slug: 'github-actions' }, conclusion: 'success' }] };
    expect(assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence', 'lint'], hostState({ checkRuns: tip, prCheckRuns: onPr })).blockers).toEqual([]);
    const first = assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence', 'lint'], hostState({ checkRuns: tip, prCheckRuns: { check_runs: [] } }));
    expect(first.blockers.join(' ')).toContain('the first one has to be a pull request into main');
    expect(first.integrationId).toBe(15368);
    const unread = assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence', 'lint'], hostState({ checkRuns: tip, prCheckRuns: null }));
    expect(unread.blockers.join(' ')).toContain('could not be read');
  });

  test('a public repository where evidence.yml may not run on pull_request_target blocks a managed check', () => {
    const blocked = assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence'], hostState({ pullRequestTarget: { allowed: false, reason: 'no policy' } }));
    expect(blocked.blockers.join(' ')).toContain('edd/evidence would never report: no policy');
    const unknown = assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence'], hostState({ pullRequestTarget: { allowed: null, reason: 'unreadable' } }));
    expect(unknown.notes.join(' ')).toContain('pull_request_target for .github/workflows/evidence.yml: unreadable');
  });

  test('readHostState reads the Actions event policies of a public repository', () => {
    const policy = { name: 'allow', enforcement: 'active', conditions: { workflow_path: { include: ['.github/workflows/evidence.yml'], exclude: [] } }, rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }] };
    const host = (policies: unknown[]): ReturnType<typeof readHostState> => readHostState(AUTO_FORBIDDEN(), 'o/r', {
      gh: (path: string) => {
        if (path === 'repos/o/r') { return { visibility: 'public', permissions: { admin: true }, owner: { login: 'o', type: 'Organization' } }; }
        if (path.startsWith('repos/o/r/actions/policies?')) { return { total_count: policies.length, policies: policies.map((_, i) => ({ id: i + 1 })) }; }
        if (path.startsWith('repos/o/r/actions/policies/')) { return policies[Number(path.split('/').pop()) - 1]; }
        return null;
      },
      scopes: () => ['repo'],
    });
    expect(host([policy]).pullRequestTarget?.allowed).toBe(true);
    expect(host([]).pullRequestTarget?.allowed).toBe(false);
  });

  test('an integration branch: the Actions run and the edd/evidence of a pull request into staging clear setup', () => {
    const s1 = { ...AUTO_FORBIDDEN(), strategy: 'main-integration', branches: { production: 'main', integration: 'staging', ephemeral_pattern: null }, protected: ['main', 'staging'] } as GitStrategy;
    const bodies: Record<string, unknown> = {
      'repos/o/r': { visibility: 'private', permissions: { admin: true }, owner: { login: 'o', type: 'Organization' } },
      'repos/o/r/commits/main/check-runs?per_page=100': { check_runs: [] },
      'repos/o/r/commits/staging/check-runs?per_page=100': { check_runs: [{ name: 'lint', app: { id: 15368, slug: 'github-actions' } }] },
      'repos/o/r/pulls?state=all&base=main&sort=created&direction=desc&per_page=10': [],
      'repos/o/r/pulls?state=all&base=staging&sort=created&direction=desc&per_page=10': [{ head: { sha: 's1' } }],
      'repos/o/r/commits/s1/check-runs?check_name=edd%2Fevidence&per_page=100': { check_runs: [{ name: 'edd/evidence', app: { id: 15368, slug: 'github-actions' }, conclusion: 'success' }] },
    };
    const host = readHostState(s1, 'o/r', { gh: (path: string) => (path in bodies ? bodies[path] : null), scopes: () => ['repo'] });
    const pre = assessPreflight(s1, ['edd/evidence', 'lint'], host);
    expect(pre.integrationId).toBe(15368);
    expect(pre.blockers).toEqual([]);
    const none = assessPreflight(s1, ['edd/evidence', 'lint'], { ...host, prCheckRuns: { check_runs: [] } });
    expect(none.blockers.join(' ')).toContain('into the protected branches main, staging');
  });

  test('no Actions run at all blocks: no integration_id to pin the check to', () => {
    const pre = assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence'], hostState({ checkRuns: { check_runs: [] } }));
    expect(pre.integrationId).toBeNull();
    expect(pre.blockers.join(' ')).toContain('integration_id');
  });

  test('a token without the repo scope blocks; an unreadable scope list is only a note', () => {
    expect(assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence'], hostState({ scopes: ['gist'] })).token.join(' ')).toContain('gh auth refresh -s repo');
    const fine = assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence'], hostState({ scopes: null }));
    expect(fine.blockers).toEqual([]);
    expect(fine.notes.join(' ')).toContain('Administration: write');
  });

  test('a user-owned repo cannot keep direct pushes open behind a required check', () => {
    const gs = withAnswers(gsOf(projectYaml()), { strategy: 'solo-main', push: 'evidence', merge: 'auto' });
    const pre = assessPreflight(gs, ['edd/evidence'], hostState({ repo: { permissions: { admin: true }, owner: { login: 'ana', type: 'User' } } }));
    expect(pre.blockers.join(' ')).toContain('user-owned repository');
  });

  test('the Actions approval switch and an unreadable org setting are reported', () => {
    const pre = assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence'], hostState({ actions: { can_approve_pull_request_reviews: true }, orgActionsReadable: false }));
    expect(pre.notes.join(' ')).toContain('ON today');
    expect(pre.notes.join(' ')).toContain('409');
  });

  test('organization rulesets are named: they stack on the plan', () => {
    expect(assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence'], hostState({ orgRulesets: 2 })).notes.join(' ')).toContain('2 organization-level ruleset(s)');
  });

  test('an unreachable host is not a pass', () => {
    expect(assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence'], hostState({ repo: null })).reachable).toBe(false);
  });
});

describe('the ruleset branch list in the setup plan', () => {
  const gs = AUTO_FORBIDDEN();
  const HOST = ['~DEFAULT_BRANCH', 'refs/heads/staging', 'refs/heads/main', 'refs/heads/dev'];

  test('readHostState reads the host branch list', () => {
    const host = readHostState(gs, SLUG, harness({ bodies: hostBodies({ [`repos/${SLUG}/rulesets/7`]: { rules: HOST_PR_RULES, conditions: { ref_name: { include: HOST, exclude: [] } } } }) }).deps);
    expect(host.rulesetInclude).toEqual(HOST);
  });

  test('extra host refs are sent back, printed, and are not a loosening', () => {
    const host = hostState({ rulesetInclude: HOST });
    const plan = derivePlan(gs, SLUG, ['edd/evidence'], false, host, 15368, []);
    expect(plan.body).toMatchObject({ conditions: { ref_name: { include: HOST } } });
    expect(plan.loosenings.join(' ')).not.toContain('stops covering');
    const text = renderPlan(gs, plan, host).join('\n');
    expect(text).toContain(`ruleset branch list: ${HOST.join(', ')}`);
    expect(text).toContain('kept from the host ruleset (git_strategy.protected does not list them): ~DEFAULT_BRANCH, refs/heads/staging, refs/heads/dev');
  });

  test('a ruleset whose branch list cannot be read stops the plan as a loosening', () => {
    const host = hostState({ rulesetInclude: null });
    const plan = derivePlan(gs, SLUG, ['edd/evidence'], false, host, 15368, []);
    expect(plan.loosenings.join(' ')).toContain('could not be read');
  });

  test('no ruleset yet: the declared refs only', () => {
    const plan = derivePlan(gs, SLUG, ['edd/evidence'], false, hostState({ rulesetId: null, rulesetInclude: null }), 15368, []);
    expect(plan.body).toMatchObject({ conditions: { ref_name: { include: ['refs/heads/main'] } } });
    expect(plan.loosenings.join(' ')).not.toContain('could not be read');
  });
});

describe('renderHandoff: two ready-to-paste forms for an admin', () => {
  const gs = AUTO_FORBIDDEN();
  const host = hostState({ repo: { permissions: { admin: false, push: true } }, actions: null });

  test('a prompt and the gh api commands with this repository filled in', () => {
    const pre = assessPreflight(gs, ['edd/evidence'], host);
    const plan = derivePlan(gs, SLUG, ['edd/evidence'], false, host, pre.integrationId, []);
    const text = renderHandoff(SLUG, gs, plan, pre, host).join('\n');
    expect(text).toContain(`You are helping an admin configure GitHub for ${SLUG}`);
    expect(text).toContain(`gh api -X PUT repos/${SLUG}/rulesets/7 --input - <<'JSON'`);
    expect(text).toContain('"integration_id": 15368');
    expect(text).toContain(`gh api -X PATCH repos/${SLUG} -F allow_auto_merge=true`);
    expect(text).toContain('-F can_approve_pull_request_reviews=false');
    expect(text.indexOf('rulesets/7')).toBeLessThan(text.indexOf('allow_auto_merge=true'));
    expect(text).not.toContain('bypass_actors');
    expect(text).toContain(`gh api -X PUT repos/${SLUG}/rulesets/7 --input - <<'JSON' &&`);
    expect(text.indexOf('index("edd/evidence") != null\' | grep -qx true &&')).toBeLessThan(text.indexOf('-X PATCH'));
    expect(text).toContain('Stop at the first error');
  });

  test('the caller\'s own token problem does not withhold the admin\'s commands', () => {
    const weak = hostState({ repo: { permissions: { admin: false, push: true } }, scopes: ['gist'] });
    const pre = assessPreflight(gs, ['edd/evidence'], weak);
    const plan = derivePlan(gs, SLUG, ['edd/evidence'], false, weak, pre.integrationId, []);
    expect(renderHandoff(SLUG, gs, plan, pre, weak).join('\n')).toContain('-X PUT');
  });

  test('with a blocker, only the read commands are printed', () => {
    const blocked = hostState({ repo: { permissions: { admin: false, push: true } }, checkRuns: { check_runs: [] } });
    const pre = assessPreflight(gs, ['edd/evidence'], blocked);
    const plan = derivePlan(gs, SLUG, ['edd/evidence'], false, blocked, pre.integrationId, []);
    const text = renderHandoff(SLUG, gs, plan, pre, blocked).join('\n');
    expect(text).toContain('Not ready to apply yet');
    expect(text).not.toContain('-X PUT');
    expect(text).not.toContain('-X PATCH');
    expect(text).not.toContain('-X POST');
  });
});

describe('runSetup: the host is written only on a person\'s explicit yes', () => {
  test('non-interactive with no flags writes nothing anywhere', async () => {
    const h = harness();
    expect(await runSetup(h.deps, NO_FLAGS)).toBe(0);
    expect(h.asked).toEqual([]);
    expect(h.written).toEqual([]);
    expect(h.applied).toEqual([]);
    expect(h.printed.join('\n')).toContain('Not written: non-interactive run');
  });

  test('Enter on every question, then no to the host write: dry run only', async () => {
    const h = harness({ interactive: true, answers: ['custom', ENTER, ENTER, ENTER, true, ENTER] });
    expect(await runSetup(h.deps, NO_FLAGS)).toBe(0);
    expect(h.asked.map(q => q.id)).toEqual(['preset', 'strategy', 'push', 'merge', 'write', 'apply']);
    expect(h.asked.at(-1)).toMatchObject({ kind: 'confirm', default: false });
    const after = gsOf(h.written[0]);
    expect(after.policy).toMatchObject({ direct_push_to_protected: 'forbidden', merge_mode: 'auto' });
    expect(after.meta.strategy_source).toBe('chosen');
    expect(h.written[0]).toContain('direct_push_to_protected: forbidden # forbidden | confirm | allowed | evidence');
    expect(h.applied).toEqual([false]);
  });

  test('an explicit yes applies after the dry run', async () => {
    const h = harness({ interactive: true, answers: ['custom', 'solo-main', 'forbidden', 'auto', true, true] });
    expect(await runSetup(h.deps, NO_FLAGS)).toBe(0);
    expect(h.applied).toEqual([false, true]);
  });

  test('--plan-only never reaches the host write, even for an admin at a terminal', async () => {
    const h = harness({ interactive: true, answers: ['custom', ENTER, ENTER, ENTER, true] });
    expect(await runSetup(h.deps, { ...NO_FLAGS, planOnly: true })).toBe(0);
    expect(h.applied).toEqual([]);
    expect(h.printed.join('\n')).toContain('Plan only: nothing was written to GitHub');
  });

  test('the installer path: flags plus --write-policy write the yaml, never the host', async () => {
    const h = harness();
    const flags: SetupFlags = { strategy: 'main-integration', push: 'forbidden', merge: 'auto', planOnly: true, writePolicy: true };
    expect(await runSetup(h.deps, flags)).toBe(0);
    expect(gsOf(h.written[0])).toMatchObject({ strategy: 'main-integration', protected: ['main', 'staging'] });
    expect(h.applied).toEqual([]);
  });

  test('a non-admin gets the hand-off and no write', async () => {
    const bodies = hostBodies({ [`repos/${SLUG}`]: { permissions: { admin: false, push: true }, owner: { login: 'acme', type: 'Organization' } } });
    const h = harness({ interactive: true, answers: ['custom', 'solo-main', 'forbidden', 'auto', true], bodies });
    expect(await runSetup(h.deps, NO_FLAGS)).toBe(0);
    const out = h.printed.join('\n');
    expect(out).toContain('A) Prompt for the admin\'s AI agent');
    expect(out).toContain('Stopped: ana is not an admin');
    expect(h.applied).toEqual([]);
  });

  test('a blocker stops before any host write', async () => {
    const bodies = hostBodies({ [`repos/${SLUG}/commits/main/check-runs?per_page=100`]: { check_runs: [] } });
    const h = harness({ interactive: true, answers: ['custom', 'solo-main', 'forbidden', 'auto', true], bodies });
    await runSetup(h.deps, NO_FLAGS);
    expect(h.applied).toEqual([]);
    expect(h.printed.join('\n')).toContain('Stopped before any GitHub write');
  });

  test('a loosening stops: setup never loosens', async () => {
    const strict: Rule[] = [...HOST_PR_RULES, { type: 'pull_request', parameters: { required_approving_review_count: 2, allowed_merge_methods: ['merge'] } }];
    const bodies = hostBodies({ [`repos/${SLUG}/rules/branches/main`]: strict, [`repos/${SLUG}/rulesets/7`]: { rules: strict, conditions: MAIN_ONLY } });
    const h = harness({ interactive: true, answers: ['custom', 'solo-main', 'forbidden', 'auto', true], bodies });
    await runSetup(h.deps, NO_FLAGS);
    expect(h.printed.join('\n')).toContain('lowers required approvals 2 -> 0');
    expect(h.applied).toEqual([]);
  });

  test('human-approves asks the CODEOWNERS owner and writes the file on yes', async () => {
    const h = harness({ interactive: true, answers: ['custom', 'github-flow', 'forbidden', 'human-approves', 'acme/qa-leads', true, true, false] });
    expect(await runSetup(h.deps, NO_FLAGS)).toBe(0);
    expect(h.asked.map(q => q.id)).toEqual(['preset', 'strategy', 'push', 'merge', 'codeowner', 'write', 'codeowners', 'apply']);
    expect(h.codeowners[0]).toBe('/.github/workflows/** @acme/qa-leads\n/scripts/edd.ts @acme/qa-leads\n/CODEOWNERS @acme/qa-leads\n');
    expect(h.applied).toEqual([false]);
  });

  test('declining the yaml write stops with nothing written', async () => {
    const h = harness({ interactive: true, answers: ['custom', ENTER, ENTER, ENTER, false] });
    expect(await runSetup(h.deps, NO_FLAGS)).toBe(0);
    expect(h.written).toEqual([]);
    expect(h.applied).toEqual([]);
  });

  test('no GitHub origin: plan from the yaml alone', async () => {
    const h = harness({ slug: null, interactive: true, answers: ['custom', ENTER, ENTER, ENTER, true] });
    expect(await runSetup(h.deps, NO_FLAGS)).toBe(0);
    expect(h.printed.join('\n')).toContain('No GitHub origin');
    expect(h.applied).toEqual([]);
  });

  test('--questions-json prints what the installer asks, in a shape it reads', async () => {
    const h = harness();
    expect(await runSetup(h.deps, { ...NO_FLAGS, questionsJson: true })).toBe(0);
    expect(parseGitPolicyQuestions(h.printed.join(''))?.map(q => q.id)).toEqual(['preset', 'strategy', 'push', 'merge']);
    expect(h.written).toEqual([]);
  });

  test('a written policy the host does not enforce yet is said plainly', async () => {
    const h = harness();
    await runSetup(h.deps, { strategy: 'github-flow', push: 'forbidden', merge: 'auto', planOnly: true, writePolicy: true });
    expect(h.printed.join('\n')).toContain('declares push forbidden and merge_mode auto, and GitHub does not enforce that yet');
    const quiet = harness();
    await runSetup(quiet.deps, { ...NO_FLAGS, planOnly: true });
    expect(quiet.printed.join('\n')).not.toContain('does not enforce that yet');
  });

  test('human-approves with an open push policy is refused: it would require no approval', async () => {
    const h = harness();
    expect(await runSetup(h.deps, { ...NO_FLAGS, push: 'evidence', merge: 'human-approves', strategy: 'solo-main', writePolicy: true })).toBe(1);
    expect(h.written).toEqual([]);
    const i = harness({ interactive: true, answers: ['custom', 'solo-main', 'evidence', 'human-approves', 'auto', false] });
    expect(await runSetup(i.deps, NO_FLAGS)).toBe(0);
    expect(i.asked.map(q => q.id)).toEqual(['preset', 'strategy', 'push', 'merge', 'merge', 'write']);
    expect(i.printed.join('\n')).toContain('human-approves needs push forbidden or confirm');
  });

  test('a non-interactive run plans what the yaml holds, not answers it never wrote', async () => {
    const h = harness();
    await runSetup(h.deps, NO_FLAGS);
    expect(h.printed.join('\n')).toContain('strategy solo-main; push confirm; merge manual');
  });

  test('--write-policy without a terminal needs all three answers', async () => {
    const h = harness();
    expect(await runSetup(h.deps, { ...NO_FLAGS, writePolicy: true, merge: 'auto' })).toBe(1);
    expect(h.written).toEqual([]);
  });

  test('declining CODEOWNERS when the host requires code-owner review stops instead of loosening', async () => {
    const owned: Rule[] = [...HOST_PR_RULES, { type: 'pull_request', parameters: { required_approving_review_count: 1, require_code_owner_review: true, allowed_merge_methods: ['merge'] } }];
    const bodies = hostBodies({ [`repos/${SLUG}/rules/branches/main`]: owned, [`repos/${SLUG}/rulesets/7`]: { rules: owned, conditions: MAIN_ONLY } });
    const h = harness({ interactive: true, answers: ['custom', 'github-flow', 'forbidden', 'human-approves', 'ana', true, false], bodies });
    expect(await runSetup(h.deps, NO_FLAGS)).toBe(0);
    expect(h.printed.join('\n')).toContain('without the file this would loosen protection');
    expect(h.applied).toEqual([]);
  });

  test('--push evidence without the gate is refused', async () => {
    const h = harness({ gateReady: false });
    expect(await runSetup(h.deps, { ...NO_FLAGS, push: 'evidence' })).toBe(1);
    expect(h.written).toEqual([]);
  });
});

describe('delivery preset (package 5a): Continuous only, always preselected', () => {
  const PRESET_YAML = (o: Parameters<typeof projectYaml>[0] = {}): string => projectYaml(o).replace('  human:\n', '  depth:\n    default: none\n  human:\n');
  const S1_YAML = PRESET_YAML().replace('  protected: [main]', '  protected: [main, staging]');
  const CHAIN_YAML = PRESET_YAML({ strategy: 'main-integration' }).replace('    integration: null', '    integration: dev').replace('  protected: [main]', '  protected: [main, staging, dev]');
  const PRESET_FLAGS: SetupFlags = { ...NO_FLAGS, preset: 'continuous', planOnly: true, writePolicy: true };
  const reader = (text: string) => (p: string): string | null => (p === '.agents/project.yaml' ? text : null);
  const collaborators = (n: number): Record<string, unknown> => hostBodies({ [`repos/${SLUG}/collaborators?per_page=100`]: Array.from({ length: n }, (_, i) => ({ login: `u${i}` })) });

  test('--questions-json on a fresh project: the preset question comes first, Continuous preselected, the collaborator count shown', async () => {
    const h = harness({ bodies: collaborators(3) });
    expect(await runSetup(h.deps, { ...NO_FLAGS, questionsJson: true })).toBe(0);
    const qs = JSON.parse(h.printed.join('')) as SetupQuestion[];
    expect(qs.map(q => q.id)).toEqual(['preset', 'strategy', 'push', 'merge']);
    expect(qs[0]).toEqual({
      id: 'preset',
      title: 'How do changes reach production? (delivery preset; GitHub collaborators on acme/widgets: 3)',
      choices: [
        { value: 'continuous', label: 'Continuous (continuous)', day: 'Changes reach production on evidence alone: PR + Branch Ruleset with auto-merge on green, zero admin-bypass, and automatic promotion to production. Nobody approves in between.', rec: true },
        { value: 'semi-continuous', label: 'Semi-Continuous (semi-continuous)', day: 'PRs into integration branches auto-merge on green with zero admin-bypass; promotion to production waits for 1 human approval.' },
        { value: 'team-review', label: 'Team Review (team-review)', day: 'Every pull request requires green checks plus 1 human approval in the Branch Ruleset, with zero admin-bypass.' },
        { value: 'custom', label: 'Custom: answer each question (custom)', day: 'The three questions below: you choose who confirms a push and how a pull request is merged. No preset is recorded.' },
      ],
      default: 'continuous',
      collaborators: 3,
      note: 'All three presets run on PR + Branch Ruleset with zero admin-bypass. GitHub collaborators on acme/widgets: 3.',
    });
    expect(parseGitPolicyQuestions(h.printed.join(''))?.map(q => q.id)).toEqual(['preset', 'strategy', 'push', 'merge']);
    expect(h.written).toEqual([]);
  });

  test('the collaborator count: unknown without an origin or an unreadable list, capped at the first page', async () => {
    const none = harness({ slug: null });
    await runSetup(none.deps, { ...NO_FLAGS, questionsJson: true });
    const q0 = (JSON.parse(none.printed.join('')) as SetupQuestion[])[0];
    expect(q0.collaborators).toBeNull();
    expect(q0.title).toBe('How do changes reach production? (delivery preset; GitHub collaborators: not readable)');
    const hidden = harness();
    await runSetup(hidden.deps, { ...NO_FLAGS, questionsJson: true });
    expect((JSON.parse(hidden.printed.join('')) as SetupQuestion[])[0].collaborators).toBeNull();
    const many = harness({ bodies: collaborators(100) });
    await runSetup(many.deps, { ...NO_FLAGS, questionsJson: true });
    expect((JSON.parse(many.printed.join('')) as SetupQuestion[])[0].title).toContain('GitHub collaborators on acme/widgets: 100 or more');
  });

  test('Spanish copy of the preset question', async () => {
    const h = harness({ bodies: collaborators(1) });
    h.deps.lang = 'es';
    await runSetup(h.deps, { ...NO_FLAGS, questionsJson: true });
    const q0 = (JSON.parse(h.printed.join('')) as SetupQuestion[])[0];
    expect(q0.title).toBe('Cómo llegan los cambios a producción? (preset de entrega; colaboradores en GitHub de acme/widgets: 1)');
  });

  test('a project that already chose its strategy is not offered the preset: the questions stay the three of today', async () => {
    const chosen = projectYaml({ push: 'evidence', merge: 'auto', source: 'chosen' });
    const h = harness({ text: chosen });
    await runSetup(h.deps, { ...NO_FLAGS, questionsJson: true });
    expect(h.printed.join('')).toBe(JSON.stringify(setupQuestions(gsOf(chosen), 'en', true)));
  });

  test('S3, one branch: delivery filled, PR flow (forbidden and auto with no approvals), no map, no promote block', async () => {
    const h = harness({ text: PRESET_YAML({ push: 'confirm' }), slug: null });
    expect(await runSetup(h.deps, { ...PRESET_FLAGS, strategy: 'solo-main' })).toBe(0);
    const text = h.written[0];
    const doc = parseYaml(text) as { git_strategy: GitStrategy & { delivery?: unknown, branch_policy?: unknown }, evidence: Record<string, unknown> };
    expect(doc.git_strategy.delivery).toEqual({ preset: 'continuous', migrations: 'evidence', incidents: 'agentic', notify_on: ['release', 'incident'] });
    expect(doc.git_strategy.policy).toMatchObject({ direct_push_to_protected: 'forbidden', merge_mode: 'auto', require_pr_reviews: 0 });
    expect(doc.git_strategy.branch_policy).toBeUndefined();
    expect(doc.evidence.promote).toBeUndefined();
    expect(text).toContain('    direct_push_to_protected: forbidden # forbidden | confirm | allowed | evidence');
    expect(text).toContain('    strategy_source: chosen # inherited | chosen');
    expect(validateBranchPolicy(doc.git_strategy)).toEqual([]);
    expect(() => loadContract(reader(text), 'test')).not.toThrow();
    expect(h.printed.join('\n')).toContain('Answers: strategy solo-main, push forbidden, merge auto, preset continuous');
  });

  test('S1 by default: the map chains staging into main and no starter promote block is written (promote-tiers is opt-in)', async () => {
    const h = harness({ text: S1_YAML, slug: null });
    expect(await runSetup(h.deps, { ...PRESET_FLAGS, strategy: 'main-integration' })).toBe(0);
    const doc = parseYaml(h.written[0]) as { git_strategy: GitStrategy & { branch_policy?: Record<string, unknown> }, evidence: Record<string, unknown> };
    expect(Object.keys(doc.git_strategy.branch_policy ?? {})).toEqual(['staging', 'main']);
    expect(doc.evidence.promote).toBeUndefined();
    expect(doc.evidence.agentic).toBeUndefined();
    const out = h.printed.join('\n');
    expect(out).toContain('Contract: kept as declared; extras: delivery, branch-policy');
    expect(out).not.toContain(CONTINUOUS_DEPLOYMENT_WARNING);
  });

  test('S1 with --extras promote-tiers: the map chains staging into main, the starter promote block validates', async () => {
    const h = harness({ text: S1_YAML, slug: null });
    expect(await runSetup(h.deps, { ...PRESET_FLAGS, strategy: 'main-integration', extras: ['promote-tiers'] })).toBe(0);
    const text = h.written[0];
    expect(text).toContain('  delivery:\n    { preset: continuous, migrations: evidence, incidents: agentic, notify_on: [release, incident] }\n');
    expect(text).toContain('  branch_policy:\n    staging:\n      {\n        direct_push_to_protected: forbidden,\n        merge_mode: auto,\n        require_pr_reviews: 0,\n        feeds: main,\n        promote: continuous,\n      }\n    main:\n      { direct_push_to_protected: forbidden, merge_mode: auto, require_pr_reviews: 0, feeds: null }\n');
    const config = await resolveConfig(join(import.meta.dir, '..', '..', '.agents', 'project.yaml'));
    expect(await format(text, { ...config, parser: 'yaml' })).toBe(text);
    const doc = parseYaml(text) as { git_strategy: GitStrategy, evidence: Record<string, unknown> };
    expect(doc.git_strategy.policy).toMatchObject({ direct_push_to_protected: 'forbidden', merge_mode: 'auto', require_pr_reviews: 0 });
    expect(doc.evidence.promote).toEqual({ regression_at: 'deep', unmatched: 'regression', labels: ['edd:regression'], regression: ['promote-regression'], smoke: ['promote-smoke'] });
    expect(doc.evidence.agentic).toEqual([
      { id: 'promote-regression', kind: 'test-run', tool: 'bun', envs: ['staging'], min_depth: 'deep', stage: ['promote'], cmd: 'bun test' },
      { id: 'promote-smoke', kind: 'smoke', envs: ['production'], min_depth: 'light', stage: ['post-deploy'] },
    ]);
    expect(validateBranchPolicy(doc.git_strategy)).toEqual([]);
    const loaded = loadContract(reader(text), 'test');
    expect(loaded.contract.promote?.regression).toEqual(['promote-regression']);
    const out = h.printed.join('\n');
    expect(out).toContain('ruleset ProtectPublic: CREATE; branches main, staging');
    expect(text).toContain('# forbidden | confirm | allowed | evidence');
  });

  test('a starter promote block warns that promotion waits for a GitHub deployment in staging, and how to map Vercel names; without one there is no warning', async () => {
    const h = harness({ text: S1_YAML, slug: null });
    expect(await runSetup(h.deps, { ...PRESET_FLAGS, strategy: 'main-integration', extras: ['promote-tiers'] })).toBe(0);
    const out = h.printed.join('\n');
    expect(out).toContain(CONTINUOUS_DEPLOYMENT_WARNING);
    expect(CONTINUOUS_DEPLOYMENT_WARNING).toContain('successful GitHub deployment');
    expect(CONTINUOUS_DEPLOYMENT_WARNING).toContain('in staging');
    expect(CONTINUOUS_DEPLOYMENT_WARNING).toContain('evidence.github_environments');
    expect(CONTINUOUS_DEPLOYMENT_WARNING).toContain('{ staging: Preview, production: Production }');
    const custom = harness({ text: S1_YAML, slug: null });
    expect(await runSetup(custom.deps, { ...NO_FLAGS, strategy: 'main-integration', push: 'forbidden', merge: 'auto', planOnly: true, writePolicy: true })).toBe(0);
    expect(custom.printed.join('\n')).not.toContain('evidence.github_environments');
    const one = harness({ text: PRESET_YAML({ push: 'confirm' }), slug: null });
    expect(await runSetup(one.deps, { ...PRESET_FLAGS, strategy: 'solo-main' })).toBe(0);
    expect(one.printed.join('\n')).not.toContain('evidence.github_environments');
  });

  test('a chain of three: dev feeds staging, staging feeds main', async () => {
    const h = harness({ text: CHAIN_YAML, slug: null });
    expect(await runSetup(h.deps, { ...PRESET_FLAGS, strategy: 'main-integration' })).toBe(0);
    const doc = parseYaml(h.written[0]) as { git_strategy: { branch_policy: Record<string, { feeds: string | null, promote?: string }> } };
    const map = doc.git_strategy.branch_policy;
    expect(Object.keys(map)).toEqual(['dev', 'staging', 'main']);
    expect([map.dev.feeds, map.staging.feeds, map.main.feeds]).toEqual(['staging', 'main', null]);
    expect([map.dev.promote, map.staging.promote, map.main.promote]).toEqual(['continuous', 'continuous', undefined]);
    expect(validateBranchPolicy(doc.git_strategy)).toEqual([]);
    expect(() => loadContract(reader(h.written[0]), 'test')).not.toThrow();
  });

  test('a project that never passes --preset gets byte-identical output to before', async () => {
    const chosen = projectYaml({ push: 'evidence', merge: 'auto', source: 'chosen' });
    // eslint-disable-next-line no-control-regex -- CI forces colour on the diff lines; the goldens were captured without it
    const plain = (lines: string[]): string => lines.join('\n').replace(/\x1B\[[0-9;]*m/g, '');
    const a = harness({ text: chosen, slug: null });
    expect(await runSetup(a.deps, { planOnly: true, writePolicy: false })).toBe(0);
    expect(plain(a.printed)).toBe('\nAnswers: strategy solo-main, push evidence, merge auto\n.agents/project.yaml already holds these answers.\n\nPlan\n  strategy solo-main; push evidence; merge auto\n  protected branches: main\n  ruleset branch list: refs/heads/main\n  ruleset ProtectPublic: CREATE\n    deletion\n    non_fast_forward\n    creation\n    required_status_checks  contexts=[edd/evidence, lint] strict=false\n  required checks: edd/evidence, lint (from .agents/project.yaml: edd/evidence plus every evidence.static entry whose where includes ci), pinned to the GitHub Actions app\n  merge method: merge (decisions.feature_merge: merge-commit); the ruleset allows only that method and the repo merge buttons match\n  repo settings: {"allow_auto_merge":true,"allow_merge_commit":true,"allow_squash_merge":false,"allow_rebase_merge":false}\n  Actions: can_approve_pull_request_reviews -> false (now: unknown)\n\nNo GitHub origin: there is no repository to configure yet. Nothing was written to GitHub.');
    const b = harness({ text: chosen });
    expect(await runSetup(b.deps, { strategy: 'github-flow', push: 'forbidden', merge: 'auto', planOnly: true, writePolicy: true })).toBe(0);
    expect(plain(b.printed)).toBe('\nAnswers: strategy github-flow, push forbidden, merge auto\nChange to .agents/project.yaml:\n  -   strategy: solo-main # DEFAULT, not a decision\n  +   strategy: github-flow\n  -     direct_push_to_protected: evidence # forbidden | confirm | allowed | evidence\n  +     direct_push_to_protected: forbidden # forbidden | confirm | allowed | evidence\nWrote .agents/project.yaml (read back).\n\nPlan\n  strategy github-flow; push forbidden; merge auto\n  protected branches: main\n  ruleset branch list: refs/heads/main\n  ruleset ProtectPublic: UPDATE (id 7)\n    deletion\n    non_fast_forward\n    creation\n    pull_request  reviews=0 codeowner=false methods=[merge]\n    required_status_checks  contexts=[edd/evidence@15368, lint@15368] strict=false\n    required_signatures\n  required checks: edd/evidence, lint (from .agents/project.yaml: edd/evidence plus every evidence.static entry whose where includes ci), pinned to the GitHub Actions app\n  merge method: merge (decisions.feature_merge: merge-commit); the ruleset allows only that method and the repo merge buttons match\n  repo settings: {"allow_auto_merge":true,"allow_merge_commit":true,"allow_squash_merge":false,"allow_rebase_merge":false}\n  Actions: can_approve_pull_request_reviews -> false (now: true)\n\nPreflight (read-only)\n  repository: acme/widgets; account: ana; access: admin\n  note: pull_request_target for .github/workflows/evidence.yml: the repository Actions policies could not be read, so whether .github/workflows/evidence.yml may run on pull_request_target is unknown\n  note: "Allow GitHub Actions to create and approve pull requests" is ON today; the plan turns it off\n  note: the organization\'s Actions setting is not readable (needs admin:org); if the organization locks it, turning the switch off fails with 409 and an organization owner must change it\n\nPlan only: nothing was written to GitHub. To apply it, run bun run git:policy setup in a terminal.\n\n.agents/project.yaml now declares push forbidden and merge_mode auto, and GitHub does not enforce that yet.\nUntil the plan is applied, bun run git:policy verify reports every difference, and with strategy_source chosen a difference makes it exit 1 (and blocks any hook that runs it).\nApply the plan (bun run git:policy setup at a terminal, as an admin), or list the difference in git_strategy.policy.accepted_divergences with a reason.');
    expect(b.written).toEqual(['project:\n  project_name: Widgets\n\ngit_strategy:\n  strategy: github-flow\n  branches:\n    production: main # release / default branch\n    integration: null\n    ephemeral_pattern: null\n  protected: [main]\n  decisions:\n    promote_method: n/a\n    feature_merge: merge-commit\n    hotfix_policy: n/a\n  policy:\n    direct_push_to_protected: forbidden # forbidden | confirm | allowed | evidence\n    merge_mode: auto\n    admin_bypass: true\n    require_pr_reviews: 0\n  meta:\n    setup_version: 1\n    strategy_source: chosen # inherited | chosen\n\nevidence:\n  static:\n    - { id: lint, cmd: bun run lint:check, where: [pre-push, ci] }\n    - { id: unit, cmd: bun test, where: [pre-push] }\n  human:\n    paths: [\'.github/workflows/**\', \'scripts/edd.ts\', \'CODEOWNERS\']\n']);
    const d = harness({ text: chosen, interactive: true, answers: [ENTER, ENTER, ENTER, true, ENTER] });
    expect(await runSetup(d.deps, NO_FLAGS)).toBe(0);
    expect(d.asked.map(q => q.id)).toEqual(['strategy', 'push', 'merge', 'apply']);
    expect(plain(d.printed)).toBe('\nAnswers: strategy solo-main, push evidence, merge auto\n.agents/project.yaml already holds these answers.\n\nPlan\n  strategy solo-main; push evidence; merge auto\n  protected branches: main\n  ruleset branch list: refs/heads/main\n  ruleset ProtectPublic: UPDATE (id 7)\n    deletion\n    non_fast_forward\n    creation\n    required_status_checks  contexts=[edd/evidence@15368, lint@15368] strict=false\n    required_signatures\n  required checks: edd/evidence, lint (from .agents/project.yaml: edd/evidence plus every evidence.static entry whose where includes ci), pinned to the GitHub Actions app\n  merge method: merge (decisions.feature_merge: merge-commit); the ruleset allows only that method and the repo merge buttons match\n  repo settings: {"allow_auto_merge":true,"allow_merge_commit":true,"allow_squash_merge":false,"allow_rebase_merge":false}\n  Actions: can_approve_pull_request_reviews -> false (now: true)\n\nPreflight (read-only)\n  repository: acme/widgets; account: ana; access: admin\n  note: pull_request_target for .github/workflows/evidence.yml: the repository Actions policies could not be read, so whether .github/workflows/evidence.yml may run on pull_request_target is unknown\n  note: "Allow GitHub Actions to create and approve pull requests" is ON today; the plan turns it off\n  note: the organization\'s Actions setting is not readable (needs admin:org); if the organization locks it, turning the switch off fails with 409 and an organization owner must change it');
  });

  test('an unknown preset is an error; all three native presets are selectable', () => {
    expect(parseSetupFlags(['--preset', 'yolo'])).toEqual({ error: '--preset must be one of continuous, semi-continuous, team-review' });
    expect(parseSetupFlags(['--preset', 'semi-continuous'])).toMatchObject({ preset: 'semi-continuous' });
    expect(parseSetupFlags(['--preset', 'team-review'])).toMatchObject({ preset: 'team-review' });
    expect(parseSetupFlags(['--preset', 'continuous', '--push', 'forbidden'])).toEqual({ error: '--preset sets the push and merge answers itself: drop --push and --merge, or leave --preset out' });
    expect(parseSetupFlags(['--preset', 'continuous'])).toMatchObject({ preset: 'continuous' });
  });

  test('semi-continuous and team-review work out of the box with PR + Branch Ruleset and zero admin-bypass', async () => {
    const semi = harness({ text: S1_YAML, slug: null });
    expect(await runSetup(semi.deps, { ...NO_FLAGS, preset: 'semi-continuous', strategy: 'main-integration', planOnly: true, writePolicy: true })).toBe(0);
    const semiDoc = parseYaml(semi.written[0]) as { git_strategy: GitStrategy & { delivery?: unknown, branch_policy?: Record<string, unknown> } };
    expect(semiDoc.git_strategy.policy).toMatchObject({ direct_push_to_protected: 'forbidden', merge_mode: 'human-approves', admin_bypass: false, require_pr_reviews: 1 });
    expect(semiDoc.git_strategy.delivery).toEqual({ preset: 'semi-continuous', migrations: 'review', incidents: 'restore-only', notify_on: ['release', 'incident'] });
    expect(semiDoc.git_strategy.branch_policy).toEqual({
      staging: { direct_push_to_protected: 'forbidden', merge_mode: 'auto', require_pr_reviews: 0, feeds: 'main', promote: 'on-demand' },
      main: { direct_push_to_protected: 'forbidden', merge_mode: 'human-approves', require_pr_reviews: 1, feeds: null },
    });
    expect(validateBranchPolicy(semiDoc.git_strategy)).toEqual([]);

    const team = harness({ text: S1_YAML, slug: null });
    expect(await runSetup(team.deps, { ...NO_FLAGS, preset: 'team-review', strategy: 'main-integration', planOnly: true, writePolicy: true })).toBe(0);
    const teamDoc = parseYaml(team.written[0]) as { git_strategy: GitStrategy & { delivery?: unknown, branch_policy?: Record<string, unknown> } };
    expect(teamDoc.git_strategy.policy).toMatchObject({ direct_push_to_protected: 'forbidden', merge_mode: 'human-approves', admin_bypass: false, require_pr_reviews: 1 });
    expect(teamDoc.git_strategy.delivery).toEqual({ preset: 'team-review', migrations: 'confirm', incidents: 'team', notify_on: ['release', 'incident'] });
    expect(teamDoc.git_strategy.branch_policy).toEqual({
      staging: { direct_push_to_protected: 'forbidden', merge_mode: 'human-approves', require_pr_reviews: 1, feeds: 'main', promote: 'on-demand' },
      main: { direct_push_to_protected: 'forbidden', merge_mode: 'human-approves', require_pr_reviews: 1, feeds: null },
    });
    expect(validateBranchPolicy(teamDoc.git_strategy)).toEqual([]);
  });

  test('Continuous on one branch uses PR flow (forbidden) and works even without the local pre-push gate', async () => {
    const h = harness({ text: PRESET_YAML(), gateReady: false, slug: null });
    expect(await runSetup(h.deps, { ...PRESET_FLAGS, strategy: 'solo-main' })).toBe(0);
    const doc = parseYaml(h.written[0]) as { git_strategy: GitStrategy };
    expect(doc.git_strategy.policy).toMatchObject({ direct_push_to_protected: 'forbidden', merge_mode: 'auto', require_pr_reviews: 0 });
  });

  test('without a terminal, --preset with --write-policy needs only --strategy', async () => {
    const h = harness({ text: PRESET_YAML(), slug: null });
    expect(await runSetup(h.deps, { ...NO_FLAGS, preset: 'continuous', writePolicy: true })).toBe(1);
    expect(h.printed.join('\n')).toContain('--write-policy with --preset without a terminal needs --strategy');
  });

  test('a preset that loosens what the yaml declared shows in the loosening list and stops before any host write', async () => {
    const strict = projectYaml({ push: 'forbidden', merge: 'human-approves', source: 'chosen', strategy: 'main-integration' })
      .replace('  protected: [main]', '  protected: [main, staging]')
      .replace('    integration: null', '    integration: staging')
      .replace('    require_pr_reviews: 0', '    require_pr_reviews: 1')
      .replace('  human:\n', '  depth:\n    default: none\n  human:\n');
    const h = harness({ text: strict, interactive: true, answers: ['main-integration', true] });
    expect(await runSetup(h.deps, { ...NO_FLAGS, preset: 'continuous' })).toBe(0);
    const out = h.printed.join('\n');
    expect(out).toContain('main: approvals 1 -> 0 (the preset lowers what .agents/project.yaml declared)');
    expect(out).toContain('staging: approvals 1 -> 0 (the preset lowers what .agents/project.yaml declared)');
    expect(out).toContain('this would LOOSEN protection');
    expect(h.applied).toEqual([]);
    const local = harness({ text: strict, slug: null });
    await runSetup(local.deps, { ...PRESET_FLAGS, strategy: 'main-integration' });
    expect(local.printed.join('\n')).toContain('this would LOOSEN protection');
  });

  test('a map the preset cannot rewrite in place, or would leave invalid, is refused with nothing written', async () => {
    const stale = S1_YAML.replace('  meta:\n', '  branch_policy:\n    qa:\n      feeds: main\n  meta:\n');
    const h = harness({ text: stale, slug: null });
    expect(await runSetup(h.deps, { ...PRESET_FLAGS, strategy: 'main-integration' })).toBe(1);
    expect(h.written).toEqual([]);
    const one = harness({ text: PRESET_YAML().replace('  meta:\n', '  branch_policy:\n    main: { feeds: null }\n  meta:\n'), slug: null });
    expect(await runSetup(one.deps, { ...PRESET_FLAGS, strategy: 'solo-main' })).toBe(1);
    expect(one.printed.join('\n')).toContain('writes no branch_policy on a one-branch repository');
  });

  test('interactive, fresh project: Enter on the preset and the strategy, no push or merge question', async () => {
    const h = harness({ text: PRESET_YAML(), interactive: true, slug: null, answers: [ENTER, ENTER, true] });
    expect(await runSetup(h.deps, NO_FLAGS)).toBe(0);
    expect(h.asked.map(q => q.id)).toEqual(['preset', 'strategy', 'write']);
    expect(h.asked[0]).toMatchObject({ kind: 'select', default: 'continuous' });
    expect((parseYaml(h.written[0]) as { git_strategy: { delivery: { preset: string } } }).git_strategy.delivery.preset).toBe('continuous');
    expect(h.printed.join('\n')).toContain('All three presets run on PR + Branch Ruleset with zero admin-bypass.');
  });

  test('interactive, fresh project: custom keeps the three questions of today and records no preset', async () => {
    const h = harness({ text: PRESET_YAML(), interactive: true, slug: null, answers: ['custom', ENTER, ENTER, ENTER, true] });
    expect(await runSetup(h.deps, NO_FLAGS)).toBe(0);
    expect(h.asked.map(q => q.id)).toEqual(['preset', 'strategy', 'push', 'merge', 'write']);
    expect(h.written[0]).not.toContain('delivery');
  });
});

describe('group-aware setup plan (open item of package 4)', () => {
  test('a map with two policies shows one ruleset per group, and the hand-off sends the admin to git:policy apply', () => {
    const gs = { ...withAnswers(gsOf(projectYaml()), { strategy: 'main-integration', push: 'forbidden', merge: 'auto' }), branch_policy: { staging: { feeds: 'main', promote: 'continuous' }, main: { merge_mode: 'human-approves', require_pr_reviews: 1, feeds: null } } } as GitStrategy;
    const host = hostState({ repo: { permissions: { admin: false, push: true } } });
    const pre = assessPreflight(gs, ['edd/evidence'], host);
    const plan = derivePlan(gs, SLUG, ['edd/evidence'], false, host, pre.integrationId, []);
    expect(plan.groups?.map(g => [g.name, g.branches])).toEqual([['ProtectPublic', ['main']], ['EDD staging', ['staging']]]);
    const text = renderPlan(gs, plan, host).join('\n');
    expect(text).toContain('ruleset ProtectPublic: UPDATE (id 7); branches main');
    expect(text).toContain('ruleset EDD staging: CREATE; branches staging');
    const handoff = renderHandoff(SLUG, gs, plan, pre, host).join('\n');
    expect(handoff).toContain('bun run git:policy apply');
    expect(handoff).not.toContain('-X PUT');
  });
});

describe('--integration names the integration branch (F3 item 3)', () => {
  const STAGED = projectYaml({ strategy: 'main-integration' })
    .replace('    integration: null', '    integration: staging')
    .replace('  protected: [main]', '  protected: [main, staging]')
    .replace('  meta:\n', '  branch_policy:\n    staging: { direct_push_to_protected: forbidden, merge_mode: auto, require_pr_reviews: 0, feeds: main, promote: continuous }\n    main: { direct_push_to_protected: forbidden, merge_mode: auto, require_pr_reviews: 0, feeds: null }\n  meta:\n');

  test('parsed, and refused when it is not a branch name git accepts', () => {
    expect(parseSetupFlags(['--integration', 'dev'])).toMatchObject({ integration: 'dev' });
    expect(parseSetupFlags(['--integration', 'release/next'])).toMatchObject({ integration: 'release/next' });
    for (const bad of ['a..b', '-x', 'a b', 'dev.lock', 'x/', '/x', 'a~b', 'a:b', '@']) {
      expect(parseSetupFlags(['--integration', bad])).toHaveProperty('error');
    }
  });

  test('HEAD is refused, as git check-ref-format --branch refuses it', () => {
    expect(parseSetupFlags(['--integration', 'HEAD'])).toHaveProperty('error');
    expect(parseSetupFlags(['--integration', 'HEADS'])).toMatchObject({ integration: 'HEADS' });
  });

  test('written to branches.integration and protected; the continuous map is keyed by it and validates', async () => {
    const h = harness();
    expect(await runSetup(h.deps, { ...NO_FLAGS, strategy: 'main-integration', push: 'forbidden', merge: 'auto', integration: 'dev', writePolicy: true, planOnly: true })).toBe(0);
    const gs = gsOf(h.written[0]);
    expect(gs.branches.integration).toBe('dev');
    expect(gs.protected).toContain('dev');
    const shaped = withAnswers(gsOf(projectYaml()), { strategy: 'main-integration', push: 'forbidden', merge: 'auto', preset: 'continuous', integration: 'dev' }) as GitStrategy & { branch_policy: Record<string, { feeds: string | null }> };
    expect(Object.keys(shaped.branch_policy)).toEqual(['dev', 'main']);
    expect(shaped.branch_policy.dev.feeds).toBe('main');
    expect(validateBranchPolicy(shaped)).toEqual([]);
  });

  test('refused, with nothing written, where it cannot hold', async () => {
    const cases: [string, SetupFlags][] = [
      [projectYaml(), { ...NO_FLAGS, strategy: 'solo-main', push: 'forbidden', merge: 'auto', integration: 'dev', writePolicy: true }],
      [projectYaml(), { ...NO_FLAGS, strategy: 'main-integration', push: 'forbidden', merge: 'auto', integration: 'main', writePolicy: true }],
      [STAGED, { ...NO_FLAGS, strategy: 'main-integration', push: 'forbidden', merge: 'auto', integration: 'dev', writePolicy: true }],
    ];
    for (const [text, flags] of cases) {
      const h = harness({ text });
      expect(await runSetup(h.deps, flags)).toBe(1);
      expect(h.written).toEqual([]);
      expect(h.printed.join('\n')).toContain('--integration');
    }
  });
});

describe('setup drops or refreshes the comments it made untrue (F3 item 4)', () => {
  test('the DEFAULT note on strategy and the ships-because-inherited note on the push key go; the enumerations stay', async () => {
    const text = projectYaml()
      .replace('# DEFAULT, not a decision', '# DEFAULT, not a decision — see meta.strategy_source. One of: solo-main | github-flow')
      .replace('# forbidden | confirm | allowed | evidence', '# forbidden | confirm | allowed | evidence. The template ships `evidence`: meta.strategy_source is `inherited`, so nobody has authorized a direct push here.');
    const h = harness({ text });
    expect(await runSetup(h.deps, { ...NO_FLAGS, strategy: 'solo-main', push: 'allowed', merge: 'auto', writePolicy: true, planOnly: true })).toBe(0);
    const out = h.written[0];
    expect(out).toContain('  strategy: solo-main # One of: solo-main | github-flow\n');
    expect(out).toContain('    direct_push_to_protected: allowed # forbidden | confirm | allowed | evidence\n');
    expect(out).not.toMatch(/DEFAULT|ships/);
  });

  test('the older wording (Ships confirm because inherited) goes the same way, and a comment of the project\'s own stays', async () => {
    const text = projectYaml({ strategy: 'github-flow' })
      .replace('# DEFAULT, not a decision', '# our team picked this in 2025')
      .replace('# forbidden | confirm | allowed | evidence', '# forbidden | confirm | allowed. Ships `confirm` because meta.strategy_source is `inherited`: until Strategy Setup runs, nobody has authorized a direct push here.');
    const h = harness({ text });
    expect(await runSetup(h.deps, { ...NO_FLAGS, strategy: 'github-flow', push: 'forbidden', merge: 'auto', writePolicy: true, planOnly: true })).toBe(0);
    const out = h.written[0];
    expect(out).toContain('  strategy: github-flow # our team picked this in 2025\n');
    expect(out).toContain('    direct_push_to_protected: forbidden # forbidden | confirm | allowed\n');
  });

  test('a comment of the project\'s own that only shares words with the shipped notes (ships, DEFAULT, decision) stays', async () => {
    const text = projectYaml({ strategy: 'github-flow' })
      .replace('# DEFAULT, not a decision', '# our release train ships weekly from here')
      .replace('# forbidden | confirm | allowed | evidence', '# forbidden | confirm | allowed | evidence. DEFAULT was our decision; Ships confirm to staging');
    const h = harness({ text });
    expect(await runSetup(h.deps, { ...NO_FLAGS, strategy: 'github-flow', push: 'forbidden', merge: 'auto', writePolicy: true, planOnly: true })).toBe(0);
    const out = h.written[0];
    expect(out).toContain('  strategy: github-flow # our release train ships weekly from here\n');
    expect(out).toContain('    direct_push_to_protected: forbidden # forbidden | confirm | allowed | evidence. DEFAULT was our decision; Ships confirm to staging\n');
  });
});

describe('gate paths and extras for setup (EDD step 5, PR C)', () => {
  test('gatePaths reads evidence.gate_paths first, then evidence.human.paths', () => {
    expect(gatePaths({ evidence: { gate_paths: ['db/**'], tests: [] } })).toEqual(['db/**']);
    expect(gatePaths({ evidence: { gate_paths: ['db/**'], human: { paths: ['x/**'] } } })).toEqual(['db/**']);
    expect(gatePaths({ evidence: { human: { paths: ['.github/workflows/**', '', 3] } } })).toEqual(['.github/workflows/**']);
  });

  test('a core contract without gate_paths uses the default gate paths; the depth preset without human.paths and no block give none', () => {
    expect(gatePaths({ evidence: { tests: [{ id: 'unit', cmd: 'bun test', paths: ['src/**'] }] } })).toEqual(CORE_GATE_PATHS);
    expect(gatePaths({ evidence: { agentic: [] } })).toEqual([]);
    expect(gatePaths({ evidence: { tests: [], agentic: [] } })).toEqual([]);
    expect(gatePaths({})).toEqual([]);
    expect(gatePaths(null)).toEqual([]);
  });

  test('EXTRA_PRESETS names every contract extra plus host-rulesets, and says how each turns on', () => {
    expect(Object.keys(EXTRA_PRESETS)).toEqual([...EXTRAS, 'host-rulesets']);
    expect(Object.values(EXTRA_PRESETS).every(how => how.length > 0)).toBe(true);
    expect(SETUP_EXTRAS).toEqual(['promote-tiers', 'deployments']);
  });
});

describe('--extras asks setup for an opt-in extra', () => {
  const DEPTH = (o: Parameters<typeof projectYaml>[0] = {}): string => projectYaml(o).replace('  human:\n', '  depth:\n    default: none\n  human:\n');
  const TWO = DEPTH({ strategy: 'main-integration' }).replace('  protected: [main]', '  protected: [main, staging]');
  const CUSTOM: SetupFlags = { ...NO_FLAGS, strategy: 'main-integration', push: 'forbidden', merge: 'auto', planOnly: true, writePolicy: true };
  const reader = (text: string) => (p: string): string | null => (p === '.agents/project.yaml' ? text : null);

  test('parsed as a comma list of the extras setup writes; others are refused with how they turn on', () => {
    expect(parseSetupFlags(['--extras', 'promote-tiers,deployments'])).toMatchObject({ extras: ['promote-tiers', 'deployments'] });
    expect(parseSetupFlags(['--extras', ' deployments , deployments'])).toMatchObject({ extras: ['deployments'] });
    expect(parseSetupFlags(['--extras'])).toEqual({ error: '--extras needs a value: a comma list such as promote-tiers,deployments' });
    expect(parseSetupFlags(['--extras', ','])).toEqual({ error: '--extras needs at least one extra name' });
    expect((parseSetupFlags(['--extras', 'yolo']) as { error: string }).error).toContain('--extras: yolo is not an extra; extras: depth, app-evidence');
    expect((parseSetupFlags(['--extras', 'delivery']) as { error: string }).error).toContain('--extras delivery: setup does not write it; a delivery preset writes git_strategy.delivery');
    expect((parseSetupFlags(['--extras', 'host-rulesets']) as { error: string }).error).toContain('Setup writes: promote-tiers, deployments');
  });

  test('promote-tiers writes the starter promote block on a custom answer too, and the contract still validates', async () => {
    const h = harness({ text: TWO, slug: null });
    expect(await runSetup(h.deps, { ...CUSTOM, extras: ['promote-tiers'] })).toBe(0);
    const doc = parseYaml(h.written[0]) as { evidence: Record<string, unknown>, git_strategy: Record<string, unknown> };
    expect(doc.evidence.promote).toEqual({ regression_at: 'deep', unmatched: 'regression', labels: ['edd:regression'], regression: ['promote-regression'], smoke: ['promote-smoke'] });
    expect(doc.git_strategy.delivery).toBeUndefined();
    expect(loadContract(reader(h.written[0]), 'test').contract.promote?.smoke).toEqual(['promote-smoke']);
    expect(h.printed.join('\n')).toContain(CONTINUOUS_DEPLOYMENT_WARNING);
  });

  test('promote-tiers on one protected branch, or on a core contract, writes nothing and says why', async () => {
    const one = harness({ text: DEPTH(), slug: null });
    expect(await runSetup(one.deps, { ...CUSTOM, strategy: 'solo-main', extras: ['promote-tiers'] })).toBe(0);
    expect(one.printed.join('\n')).toContain(PROMOTE_NEEDS_CHAIN);
    expect(one.written[0]).not.toContain('promote:');
    const core = TWO.replace(/\nevidence:\n[\s\S]*$/, '\nevidence:\n  tests:\n    - { id: unit, cmd: bun test, paths: [\'src/**\'] }\n');
    const h = harness({ text: core, slug: null });
    expect(await runSetup(h.deps, { ...CUSTOM, extras: ['promote-tiers'] })).toBe(0);
    expect(h.printed.join('\n')).toContain('promote-tiers is read by the depth preset only');
    expect(h.written[0]).not.toContain('promote:');
  });

  test('the installer accepts as INSTALL_EXTRAS exactly the extras setup writes', () => {
    expect(INSTALL_EXTRA_VALUES).toEqual(SETUP_EXTRAS);
  });

  test('deployments prints how to map GitHub environments and writes no mapping', async () => {
    const h = harness({ text: TWO, slug: null });
    expect(await runSetup(h.deps, { ...CUSTOM, extras: ['deployments'] })).toBe(0);
    expect(h.printed.join('\n')).toContain(DEPLOYMENTS_NOTE);
    expect(h.written[0]).not.toContain('github_environments');
  });
});

describe('new projects get the core contract; a chosen contract is kept', () => {
  const SCHEMA_EVIDENCE = 'evidence:\n  include: [sprint-development]\n  static:\n    - { id: lint, cmd: bun run lint:check, where: [pre-push, ci] }\n  human:\n    paths: [\'.github/workflows/**\']\n';
  const SCHEMA = `# template banner\n\nproject:\n  project_name: null # the name\n\n${SCHEMA_EVIDENCE}`;
  const FRESH = projectYaml().replace('admin_bypass: true', 'admin_bypass: false').replace(/\nevidence:\n[\s\S]*$/, `\n${SCHEMA_EVIDENCE}\nchecks:\n  hooks: {}\n`);
  const TWO = FRESH.replace('  protected: [main]', '  protected: [main, staging]');
  const PKG = JSON.stringify({ scripts: { 'format:check': 'prettier --check .', 'lint:check': 'eslint .', 'types:check': 'tsc', 'test': 'bun test' } });
  const FILES = { '.agents/project.schema.yaml': SCHEMA, 'package.json': PKG, 'src/index.ts': '', 'tests/a.test.ts': '' };
  const reader = (text: string) => (p: string): string | null => (p === '.agents/project.yaml' ? text : null);
  const PRESET: SetupFlags = { ...NO_FLAGS, preset: 'continuous', strategy: 'solo-main', planOnly: true, writePolicy: true };

  test('continuous on one branch: the template block becomes core (the template statics, one test over the source dirs), extras delivery', async () => {
    const h = harness({ text: FRESH, slug: null, files: FILES });
    expect(await runSetup(h.deps, PRESET)).toBe(0);
    const text = h.written[0];
    expect(text).toContain('evidence:\n  static:\n    - { id: lint, cmd: bun run lint:check, where: [pre-push, ci] }\n  tests:\n    - id: app-tests\n      tool: bun\n      cmd: bun test --reporter=junit --reporter-outfile={out}/junit.xml\n      paths:\n        - \'*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}\'\n        - \'app/**\'\n        - \'components/**\'\n        - \'lib/**\'\n        - \'pages/**\'\n        - \'server/**\'\n        - \'src/**\'\n        - \'tests/**\'\n\nchecks:\n  hooks: {}\n');
    const loaded = loadContract(reader(text), 'test');
    expect(loaded.shape).toBe('core');
    expect(loaded.extras).toEqual(['delivery']);
    expect(loaded.contract.promote).toBeUndefined();
    const config = await resolveConfig(join(import.meta.dir, '..', '..', '.agents', 'project.yaml'));
    expect(await format(text, { ...config, parser: 'yaml' })).toBe(text);
    expect(h.printed.join('\n')).toContain('Contract: core (a new evidence block: nobody chose the one in .agents/project.yaml); extras: delivery');
  });

  test('continuous with an integration branch adds branch-policy, never promote-tiers or deployments', async () => {
    const h = harness({ text: TWO, slug: null, files: FILES });
    expect(await runSetup(h.deps, { ...PRESET, strategy: 'main-integration' })).toBe(0);
    const loaded = loadContract(reader(h.written[0]), 'test');
    expect(loaded.shape).toBe('core');
    expect(loaded.extras).toEqual(['branch-policy', 'delivery']);
  });

  test('custom ships core only', async () => {
    const h = harness({ text: FRESH, slug: null, files: FILES });
    expect(await runSetup(h.deps, { ...NO_FLAGS, strategy: 'solo-main', push: 'forbidden', merge: 'auto', planOnly: true, writePolicy: true })).toBe(0);
    const loaded = loadContract(reader(h.written[0]), 'test');
    expect(loaded.shape).toBe('core');
    expect(loaded.extras).toEqual([]);
  });

  test('no source file yet: the test covers the root source files and every usual app dir; no evidence block at all gets core with the package.json statics', async () => {
    const h = harness({ text: FRESH.replace(/\nevidence:\n[\s\S]*$/, '\n'), slug: null, files: { 'package.json': PKG } });
    expect(await runSetup(h.deps, PRESET)).toBe(0);
    expect(h.written[0]).toContain('      paths:\n        - \'*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}\'\n        - \'app/**\'\n        - \'components/**\'\n        - \'lib/**\'\n        - \'pages/**\'\n        - \'server/**\'\n        - \'src/**\'\n        - \'tests/**\'\n');
    expect(h.written[0]).toContain('    - { id: format, cmd: bun run format:check, where: [pre-push, ci] }\n    - { id: lint, cmd: bun run lint:check, where: [pre-push, ci] }\n    - { id: types, cmd: bun run types:check, where: [ci] }\n    - { id: unit, cmd: bun run test, where: [ci] }\n');
    expect(loadContract(reader(h.written[0]), 'test').shape).toBe('core');
  });

  test('a contract somebody chose is kept: a chosen strategy, an edited block, or promote-tiers asked', async () => {
    const chosen = harness({ text: FRESH.replace('strategy_source: inherited', 'strategy_source: chosen'), slug: null, files: FILES });
    expect(await runSetup(chosen.deps, PRESET)).toBe(0);
    expect(chosen.written[0]).toContain(SCHEMA_EVIDENCE);
    const edited = harness({ text: FRESH.replace('bun run lint:check', 'bun run lint'), slug: null, files: FILES });
    expect(await runSetup(edited.deps, PRESET)).toBe(0);
    expect(edited.written[0]).toContain('cmd: bun run lint, where');
    expect(edited.written[0]).not.toContain('tests:');
    const tiers = harness({ text: TWO.replace('  human:\n', '  depth:\n    default: none\n  human:\n'), slug: null, files: { ...FILES, '.agents/project.schema.yaml': SCHEMA.replace('  human:\n', '  depth:\n    default: none\n  human:\n') } });
    expect(await runSetup(tiers.deps, { ...PRESET, strategy: 'main-integration', extras: ['promote-tiers'] })).toBe(0);
    const doc = parseYaml(tiers.written[0]) as { evidence: Record<string, unknown> };
    expect(doc.evidence.human).toBeDefined();
    expect(doc.evidence.promote).toBeDefined();
  });

  test('the core block keeps every static check of the template it replaces, with its where', async () => {
    const statics = '  static:\n    - { id: lint, cmd: bun run lint:check, where: [pre-push, ci] }\n    - { id: unit, cmd: bun run test, where: [pre-push, ci] }\n    - { id: repo-gates, cmd: bun run repo:gates, where: [ci] }\n';
    const evidence = SCHEMA_EVIDENCE.replace(/ {2}static:\n.*\n/, statics);
    const fresh = FRESH.replace(SCHEMA_EVIDENCE, evidence);
    const h = harness({ text: fresh, slug: null, files: { ...FILES, '.agents/project.schema.yaml': SCHEMA.replace(SCHEMA_EVIDENCE, evidence) } });
    expect(await runSetup(h.deps, PRESET)).toBe(0);
    expect(h.written[0]).toContain(`evidence:\n${statics}  tests:\n`);
    expect(loadContract(reader(h.written[0]), 'test').contract.static).toEqual([
      { id: 'lint', cmd: 'bun run lint:check', where: ['pre-push', 'ci'] },
      { id: 'unit', cmd: 'bun run test', where: ['pre-push', 'ci'] },
      { id: 'repo-gates', cmd: 'bun run repo:gates', where: ['ci'] },
    ]);
  });

  test('a template playwright test-run check becomes a second core test; a bun-only template adds none', async () => {
    const pw = `${SCHEMA_EVIDENCE}  depth:\n    default: none\n  agentic:\n    - { id: e2e, kind: test-run, tool: playwright, envs: [local], min_depth: standard, cmd: 'bunx playwright test {changed}', paths: ['tests/**'] }\n`;
    const h = harness({ text: FRESH.replace(SCHEMA_EVIDENCE, pw), slug: null, files: { ...FILES, '.agents/project.schema.yaml': SCHEMA.replace(SCHEMA_EVIDENCE, pw) } });
    expect(await runSetup(h.deps, PRESET)).toBe(0);
    const tests = loadContract(reader(h.written[0]), 'test').contract.agentic;
    expect(tests.map(t => [t.id, t.tool, t.cmd, t.paths])).toEqual([
      ['app-tests', 'bun', 'bun test --reporter=junit --reporter-outfile={out}/junit.xml', USUAL],
      ['e2e', 'playwright', 'bunx playwright test {changed}', ['tests/**']],
    ]);
    const bunOnly = harness({ text: FRESH, slug: null, files: FILES });
    expect(await runSetup(bunOnly.deps, PRESET)).toBe(0);
    expect(loadContract(reader(bunOnly.written[0]), 'test').contract.agentic.map(t => t.id)).toEqual(['app-tests']);
  });

  test('a template playwright check keeps its ci_env and allow_empty in the core test', async () => {
    const pw = `${SCHEMA_EVIDENCE}  depth:\n    default: none\n  agentic:\n    - { id: e2e, kind: test-run, tool: playwright, envs: [local, staging], ci_env: staging, allow_empty: true, min_depth: standard, cmd: 'bunx playwright test {changed}', paths: ['tests/**'] }\n`;
    const h = harness({ text: FRESH.replace(SCHEMA_EVIDENCE, pw), slug: null, files: { ...FILES, '.agents/project.schema.yaml': SCHEMA.replace(SCHEMA_EVIDENCE, pw) } });
    expect(await runSetup(h.deps, PRESET)).toBe(0);
    const e2e = loadContract(reader(h.written[0]), 'test').contract.agentic.find(t => t.id === 'e2e');
    expect(e2e?.envs).toEqual(['local', 'staging']);
    expect(e2e?.ci_env).toBe('staging');
    expect(e2e?.allow_empty).toBe(true);
  });
});

describe('supabaseChosen: the Supabase paths are an opt-in of the stack choice', () => {
  test('only stack.database.provider: supabase turns it on', () => {
    expect(supabaseChosen('stack:\n  database:\n    provider: supabase\n')).toBe(true);
    expect(supabaseChosen('stack:\n  database:\n    provider: other\n')).toBe(false);
    expect(supabaseChosen('stack:\n  database:\n    provider: none\n')).toBe(false);
    expect(supabaseChosen('project:\n  project_name: x\n')).toBe(false);
    expect(supabaseChosen(null)).toBe(false);
    expect(supabaseChosen(': not yaml: [')).toBe(false);
  });

  test('the starter block lists supabase/migrations only for a project that chose Supabase', () => {
    const base = projectYaml().replace(/\nevidence:\n[\s\S]*$/, '\n');
    const withDb = (provider: string): string => coreEvidenceBlock({ readFile: () => null, listFiles: () => ['src/a.ts'] }, `${base}\nstack:\n  database:\n    provider: ${provider}\n`);
    expect(withDb('supabase')).toContain('supabase/migrations/**');
    expect(withDb('other')).not.toContain('supabase/migrations');
    expect(withDb('none')).not.toContain('supabase/migrations');
  });
});

describe('coreTestPaths: the core test covers every tracked source directory', () => {
  test('adds the existing source dirs to the root source files and the usual app dirs, leaves gate-only dirs out, and always covers middleware.ts and supabase/migrations', () => {
    const files = ['cli/install.ts', 'scripts/lib/edd/contract.ts', 'scripts/agents-setup.ts', 'kata-eslint-plugin.js', 'packages/ui/src/a.tsx', '.agents/hooks/route.ts', '.agents/skills/acli/scripts/x.test.ts', '.agents/project.yaml', '.husky/pre-push', '.github/workflows/ci.yml', 'eslint.config.js', 'docs/a.md', 'README.md', 'middleware.ts', 'guard-eslint-plugin.js'];
    expect(coreTestPaths(files, true)).toEqual([ROOT, '.agents/hooks/**', '.agents/skills/**', 'app/**', 'cli/**', 'components/**', 'lib/**', 'packages/**', 'pages/**', 'scripts/**', 'server/**', 'src/**', 'tests/**', 'supabase/migrations/**']);
    expect(coreTestPaths(files)).toEqual([ROOT, '.agents/hooks/**', '.agents/skills/**', 'app/**', 'cli/**', 'components/**', 'lib/**', 'packages/**', 'pages/**', 'scripts/**', 'server/**', 'src/**', 'tests/**']);
    expect(coreTestPaths(['src/a.ts', 'supabase/migrations/1_init.sql', 'supabase/seed.sql'], true)).toEqual([ROOT, 'app/**', 'components/**', 'lib/**', 'pages/**', 'server/**', 'src/**', 'supabase/**', 'tests/**']);
  });

  test('no source file at all still gets the root source files and every usual app dir', () => {
    expect(coreTestPaths(['README.md'])).toEqual(USUAL);
    expect(coreTestPaths(['README.md'], true)).toEqual(USUAL_SUPABASE);
    expect(coreTestPaths(null)).toEqual(USUAL);
  });

  test('an app dir or root file created after setup on a copy without one is covered', () => {
    const paths = coreTestPaths(['cli/install.ts', 'scripts/a.ts', 'packages/ui/src/a.tsx'], true);
    for (const later of ['src/app/page.tsx', 'app/layout.tsx', 'components/button.tsx', 'lib/db.ts', 'pages/index.tsx', 'server/api.ts', 'tests/a.test.ts', 'next.config.ts', 'middleware.ts', 'supabase/migrations/2_x.sql']) {
      expect(paths.some(p => globMatch(p, later))).toBe(true);
    }
  });
});

describe('defaultStatic: projects without a template block', () => {
  const read = (scripts: Record<string, string>) => (p: string): string | null => (p === 'package.json' ? JSON.stringify({ scripts }) : null);

  test('a test script maps to unit; test:unit and unit win over it', () => {
    expect(defaultStatic(read({ test: 'bun test' }))).toEqual([{ id: 'unit', cmd: 'bun run test', where: ['ci'] }]);
    expect(defaultStatic(read({ 'test': 'bun test', 'test:unit': 'bun test src' }))).toEqual([{ id: 'unit', cmd: 'bun run test:unit', where: ['ci'] }]);
  });

  test('a test script that runs playwright is not taken as unit', () => {
    expect(defaultStatic(read({ test: 'bunx playwright test' }))).toEqual([]);
  });

  test('npm\'s placeholder test script is not taken as unit', () => {
    expect(defaultStatic(read({ test: 'echo "Error: no test specified" && exit 1' }))).toEqual([]);
  });

  test('a test script that runs e2e or cypress, itself or through another script, is not taken as unit', () => {
    expect(defaultStatic(read({ test: 'cypress run' }))).toEqual([]);
    expect(defaultStatic(read({ 'test': 'bun run test:e2e', 'test:e2e': 'bunx playwright test' }))).toEqual([]);
    expect(defaultStatic(read({ test: 'npm run e2e', e2e: 'start-server-and-test' }))).toEqual([]);
    expect(defaultStatic(read({ test: 'npm run spec', spec: 'bunx playwright test' }))).toEqual([]);
    expect(defaultStatic(read({ test: 'bun run spec', spec: 'vitest run' }))).toEqual([{ id: 'unit', cmd: 'bun run test', where: ['ci'] }]);
  });
});

describe('plan gating: rulesets refused on a private repository', () => {
  const GATE = 'gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)';
  const bodies = hostBodies({ [`repos/${SLUG}/rulesets`]: null });
  const read = (error: string | null) => readHostState(AUTO_FORBIDDEN(), SLUG, { gh: path => bodies[path] ?? null, ghError: () => error, scopes: () => ['repo'] });

  test('a plan 403 becomes a blocker', () => {
    const host = read(GATE);
    expect(host.rulesetsGated).toBe(true);
    expect(assessPreflight(AUTO_FORBIDDEN(), ['edd/evidence'], host).blockers).toContain(RULESETS_GATED);
  });

  test('any other failure is not read as a plan limit', () => {
    expect(isPlanGate('gh: Resource not accessible by personal access token (HTTP 403)')).toBe(false);
    expect(isPlanGate('gh: Not Found (HTTP 404)')).toBe(false);
    expect(read(null).rulesetsGated).toBe(false);
  });
});
