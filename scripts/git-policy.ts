#!/usr/bin/env bun
/**
 * git-policy.ts — parity between the DECLARED git strategy and the ENFORCED host rules.
 *
 * `.agents/project.yaml` -> `git_strategy` records what the team decided.
 * The hosting platform records what is actually enforced. These drift, and the
 * drift is only discovered at the worst moment: a merge that stalls on an
 * approval nobody expected, or a "protected" branch that was never protected.
 *
 * `git-flow-master`'s Step 1b already specified this reconciliation in prose,
 * for an agent to perform by hand. That is exactly why it kept not happening —
 * this repo shipped `require_pr_reviews: 0` against a host demanding 1 approval
 * plus a code-owner review, and the mismatch surfaced as a refused merge.
 * A script performs every query every time, which is the property the prose
 * could not guarantee.
 *
 * COMMANDS
 *   verify   Read the host, diff against git_strategy, report. Read-only.
 *            `--stamp` writes meta.policy_verified / policy_source when clean.
 *            `--merge <base> [--head <sha>]` exits 0 when `edd/evidence` is a
 *            required check carrying an integration_id on <base> (the host
 *            enforces, `gh pr merge --auto` is safe), or else when every
 *            contract check is green on <sha> (default HEAD), so the agent
 *            merges without --auto; exit 1 otherwise, including an
 *            unreadable host or no GitHub origin. The merge_mode of <base>
 *            and its contract checks come from the default branch, where the
 *            evidence verifier reads the contract (origin/HEAD, else
 *            origin/<production>, else origin/<base>): `manual` always exits 1, and `human-approves`
 *            also needs a host rule that requires an approval of the last
 *            push, or a person's approval of <sha> itself.
 *            Exit 1 on UNACCEPTED drift; 0 in parity, when every drift is listed
 *            in `policy.accepted_divergences`, when the host is unreachable or
 *            there is no GitHub origin (warned, not verified — absence of data
 *            is not drift), or while `meta.strategy_source` is `inherited`
 *            (drift printed as warnings: nobody chose that policy). Hook-safe.
 *   apply    Derive a ruleset and the repo merge settings from git_strategy
 *            and the `evidence:` contract, and write them to the host.
 *            Dry-run by DEFAULT; `--yes` performs the write.
 *            Refuses to LOOSEN protection unless `--allow-loosening`.
 *            Keeps every ref the host ruleset already covers; `--narrow-refs`
 *            drops the ones git_strategy.protected does not list (a loosening).
 *            With git_strategy.branch_policy, one ruleset per policy group.
 *   plan     Print the ruleset and repo settings git_strategy implies, and exit.
 *            No host calls.
 *   migrate  Move git_strategy.policy to `evidence` where the migration table
 *            says so. Dry-run by DEFAULT; `--yes` rewrites only the policy lines.
 *   setup    Ask strategy, push confirmation and merge mode, write those keys,
 *            print the plan and a read-only preflight, then either apply on a
 *            person's explicit yes (admins) or print a hand-off for an admin.
 *            `--plan-only` and a non-interactive run never write to the host.
 *
 * WHY RULESETS AND NOT CLASSIC BRANCH PROTECTION
 * `branches/{b}/protection` returns 404 on a repo governed by rulesets while
 * every rule still binds. `verify` therefore queries BOTH and treats a classic
 * 404 as "not configured through that mechanism", never as "unprotected".
 * `apply` only ever writes rulesets: mixing the two mechanisms on one branch
 * produces a union nobody can reason about.
 *
 * WHAT THIS DELIBERATELY DOES NOT MANAGE
 *   - `bypass_actors` beyond the org-admin role. Real actor IDs are org
 *     identity, not project config, and must not live in a versioned per-project
 *     file. `verify` reports them; `apply` preserves whatever is already there.
 *     A caller without admin rights on the repository is not served that field
 *     AT ALL: the key is omitted and `current_user_can_bypass` reads `never`.
 *     That is a permissions artifact, not an empty bypass list, so `verify`
 *     reports UNKNOWN and never drift — the same law as the classic-404 case
 *     above, which `/git-flow-master` Step 1b states outright: absence of data
 *     is not data.
 *   - CODEOWNERS. `require_code_owner_review` is derived from whether the file
 *     actually exists, because turning it on without one produces a requirement
 *     nobody outside the bypass list can ever satisfy.
 */

import type { SetupDeps } from './lib/git-policy-setup.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import process from 'node:process';
import pc from 'picocolors';

import { parse as parseYaml } from 'yaml';
import { pickLang } from '../cli/lib/ui/strings.ts';
import { BranchPolicyError, DIRECT_PUSH_VALUES, MERGE_MODES, protectedOf, validateBranchPolicy } from './lib/edd/branch-policy.ts';
import { JUDGE_CLIENT_ENV, judgeVariablesProblem } from './lib/edd/run-evidence.ts';
import { parseSetupFlags, promptAsk, runSetup } from './lib/git-policy-setup.ts';

const REPO_ROOT = join(import.meta.dir, '..');
const PROJECT_YAML = join(REPO_ROOT, '.agents', 'project.yaml');
export const RULESET_NAME = 'ProtectPublic';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AcceptedDivergence {
  field: string
  enforced?: string
  reason?: string
  accepted?: string
}

export interface GitStrategy {
  strategy: string
  branches: { production: string | null, integration: string | null, ephemeral_pattern: string | null }
  protected: string[]
  decisions: { promote_method: string, feature_merge: string, hotfix_policy: string }
  policy: {
    direct_push_to_protected?: string | null
    merge_mode?: string | null
    admin_bypass: boolean
    require_pr_reviews: number | null
    accepted_divergences?: AcceptedDivergence[]
  }
  meta: Record<string, unknown>
}

interface PullRequestParams {
  required_approving_review_count: number
  require_code_owner_review: boolean
  required_review_thread_resolution: boolean
  dismiss_stale_reviews_on_push: boolean
  require_last_push_approval: boolean
  allowed_merge_methods: string[]
}

export interface Rule { type: string, parameters?: Record<string, unknown> }

export interface EvidenceCheck { id: string, cmd?: string, where?: string[] }

export interface EvidenceContract { static?: EvidenceCheck[] | null }

export interface StatusCheck { context: string, integration_id?: number }

interface CheckRun {
  name?: string
  app?: { id?: number, slug?: string } | null
  started_at?: string | null
  completed_at?: string | null
}

export interface RepoSettingsPatch {
  allow_auto_merge?: boolean
  allow_merge_commit?: boolean
  allow_squash_merge?: boolean
  allow_rebase_merge?: boolean
}

export interface MigrationTarget { direct_push_to_protected: string, merge_mode: string }

export interface YamlEdit { path: string[], value: string, create?: boolean, refreshComment?: (comment: string) => string }

export interface ActionsWorkflowPermissions {
  default_workflow_permissions?: string
  can_approve_pull_request_reviews?: boolean
}

export type Migration
  = | { action: 'setup', note: string }
    | ({ action: 'rewrite', note: string } & MigrationTarget)
    | { action: 'offer', note: string, direct_push_to_protected?: string, merge_mode?: string }
    | { action: 'blocked', note: string }
    | { action: 'none', note: string };

export interface EddGate { ready: boolean, missing: string[] }

interface BypassActor { actor_type: string, bypass_mode: string }

/** The subset of `GET /repos/{owner}/{repo}/rulesets/{id}` this tool reads. */
interface RulesetDetail {
  bypass_actors?: BypassActor[] | null
  current_user_can_bypass?: string
}

/**
 * Whether the bypass list was READ, or merely not served. Two different facts,
 * and collapsing them is the defect this type exists to make unrepresentable.
 */
export type BypassAssessment
  = | { known: true, actors: BypassActor[], hasAdminBypass: boolean }
    | { known: false, reason: string, currentUserCanBypass: string | null };

export interface Finding {
  severity: 'drift' | 'accepted' | 'info'
  field: string
  declared: string
  enforced: string
  note?: string
  /** The host's side of this field could not be read. Not parity, not drift. */
  unknown?: boolean
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const log = {
  info: (m: string) => console.log(`${pc.blue('i')} ${m}`),
  ok: (m: string) => console.log(`${pc.green('✔')} ${m}`),
  warn: (m: string) => console.log(`${pc.yellow('▲')} ${m}`),
  err: (m: string) => console.log(`${pc.red('✖')} ${m}`),
  dim: (m: string) => console.log(pc.dim(`  ${m}`)),
};

function fail(msg: string): never {
  log.err(msg);
  process.exit(1);
}

/** `gh api` wrapper. Returns null on any non-zero exit (404 / 403 / no network / no gh binary). */
function gh(path: string, args: string[] = []): unknown | null {
  try {
    const p = Bun.spawnSync(['gh', 'api', path, ...args], { stdout: 'pipe', stderr: 'pipe' });
    if (p.exitCode !== 0) { return null; }
    const out = p.stdout.toString().trim();
    if (out === '') { return null; }
    return JSON.parse(out);
  }
  catch { return null; } // gh binary absent, or non-JSON output
}

function ghError(path: string): string | null {
  try {
    const p = Bun.spawnSync(['gh', 'api', path], { stdout: 'pipe', stderr: 'pipe' });
    return p.exitCode === 0 ? null : p.stderr.toString();
  }
  catch { return null; }
}

function ghExitCode(path: string): number {
  try { return Bun.spawnSync(['gh', 'api', path], { stdout: 'pipe', stderr: 'pipe' }).exitCode ?? 1; }
  catch { return 1; }
}

function readStrategy(): GitStrategy {
  if (!existsSync(PROJECT_YAML)) { fail(`.agents/project.yaml not found at ${PROJECT_YAML}`); }
  const doc = parseYaml(readFileSync(PROJECT_YAML, 'utf8')) as Record<string, unknown>;
  const gs = doc?.git_strategy as GitStrategy | undefined;
  // Teach, don't just refuse: a missing block means this project never ran its
  // Git Strategy Setup. Nothing is auto-generated here on purpose — branch
  // policy is a per-project decision, and a silently appended default would
  // record a strategy nobody chose.
  if (!gs) {
    fail([
      '`git_strategy:` block missing from .agents/project.yaml — this project has not run its Git Strategy Setup.',
      '  Branch policy is a per-project decision; this script never invents one, so the block is not auto-created.',
      '  Fix: ask your AI agent to "set up our git strategy" — git-flow-master\'s Strategy Setup questionnaire',
      '  writes the `git_strategy:` block (strategy, branches, protection policy) into .agents/project.yaml.',
      '  Until then, this check keeps failing, and so does every hook that runs it.',
    ].join('\n'));
  }
  if (!gs.strategy || gs.strategy === 'null') {
    fail([
      '`git_strategy.strategy` is unset in .agents/project.yaml — the block exists but no strategy was ever chosen.',
      '  Fix: ask your AI agent to "set up our git strategy" (git-flow-master Strategy Setup) to fill it in.',
      '  Until then, this check keeps failing, and so does every hook that runs it.',
    ].join('\n'));
  }
  return gs;
}

export const INHERITED_DEFAULT_STRATEGY: GitStrategy = {
  strategy: 'solo-main',
  branches: { production: 'main', integration: null, ephemeral_pattern: null },
  protected: ['main'],
  decisions: { promote_method: 'n/a', feature_merge: 'n/a', hotfix_policy: 'n/a' },
  policy: { direct_push_to_protected: 'forbidden', admin_bypass: false, require_pr_reviews: null },
  meta: { strategy_source: 'inherited' },
};

export function strategyForVerify(doc: unknown): { gs: GitStrategy | null, missingBlock: boolean } {
  const gs = (doc as { git_strategy?: unknown } | null)?.git_strategy;
  if (gs === undefined || gs === null) { return { gs: INHERITED_DEFAULT_STRATEGY, missingBlock: true }; }
  return { gs: null, missingBlock: false };
}

function readEvidence(): EvidenceContract | null {
  const doc = parseYaml(readFileSync(PROJECT_YAML, 'utf8')) as Record<string, unknown> | null;
  const block = doc?.evidence;
  return block !== null && typeof block === 'object' ? block : null;
}

/** `owner/repo` of a GitHub remote URL; null for any other remote. */
export function slugFromRemote(url: string): string | null {
  const m = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

/** The origin remote's URL, or null when there is no origin. */
function originUrl(): string | null {
  const p = Bun.spawnSync(['git', '-C', REPO_ROOT, 'remote', 'get-url', 'origin'], { stdout: 'pipe', stderr: 'pipe' });
  return p.exitCode === 0 ? p.stdout.toString().trim() : null;
}

/** `owner/repo` from the origin remote. */
function readSlug(): string {
  const url = originUrl();
  if (url === null) { fail('No `origin` remote — cannot resolve the repository.'); }
  const slug = slugFromRemote(url);
  if (slug === null) { fail(`origin is not a GitHub remote: ${url}`); }
  return slug;
}

/**
 * verify's exit code. Unaccepted drift blocks only a policy somebody CHOSE:
 * while `meta.strategy_source` is `inherited` the yaml holds the shipped default,
 * not a decision, and a fresh repository has no ruleset yet, so every finding is
 * a warning that points at Strategy Setup. Blocking there refused the first push
 * of every new project with a host to compare against.
 */
export function verifyExitCode(drifts: number, strategySource: unknown): number {
  return drifts > 0 && strategySource !== 'inherited' ? 1 : 0;
}

function hasCodeowners(): boolean {
  return ['CODEOWNERS', '.github/CODEOWNERS', 'docs/CODEOWNERS']
    .some(p => existsSync(join(REPO_ROOT, p)));
}

// ---------------------------------------------------------------------------
// The mapping: git_strategy -> ruleset
// ---------------------------------------------------------------------------

/**
 * Branches a strategy protects. Derived from the strategy shape, then unioned
 * with whatever `protected:` already lists — an operator may protect more than
 * the strategy implies, and narrowing that silently would be a loosening.
 */
export function protectedBranches(gs: GitStrategy): string[] {
  return protectedOf(gs);
}

/** `feature_merge` decides which merge button the host offers. */
export function allowedMergeMethods(gs: GitStrategy): string[] | null {
  switch (gs.decisions?.feature_merge) {
    case 'squash': return ['squash'];
    case 'rebase-merge': return ['rebase'];
    case 'merge-commit': return ['merge'];
    default: return null; // `n/a` — no decision; the caller preserves the host value
  }
}

/**
 * The ruleset `git_strategy` implies.
 *
 * `direct_push_to_protected: allowed` and `evidence` omit the `pull_request`
 * rule entirely — that rule IS what blocks a direct push. Declaring either while
 * shipping the rule is the contradiction this whole script exists to catch.
 */
export const MANAGED_RULE_TYPES = new Set(['deletion', 'non_fast_forward', 'creation', 'pull_request', 'required_status_checks']);

export const EDD_CHECK = 'edd/evidence';
export const JUDGE_APP_VARIABLE = 'EDD_APP_ID';
export const JUDGE_WORKFLOW = '.github/workflows/edd-judge.yml';
export { DIRECT_PUSH_VALUES, MERGE_MODES };

const MERGE_MODE_UNDECLARED_NOTE = 'merge_mode is not declared; defaulted to auto, so this is a warning until git_strategy.policy.merge_mode is set';
const DIRECT_PUSH_UNDECLARED_NOTE = 'direct_push_to_protected is not declared; read as forbidden, so this is a warning until it is set';
const REPO_MERGE_FLAGS = ['allow_merge_commit', 'allow_squash_merge', 'allow_rebase_merge'] as const;

export function directPushPolicy(gs: GitStrategy | null | undefined): string {
  return gs?.policy?.direct_push_to_protected ?? 'forbidden';
}

export function directPushOpen(policy: string): boolean {
  return policy === 'allowed' || policy === 'evidence';
}

export function mergeMode(gs: GitStrategy): string {
  return gs.policy?.merge_mode ?? 'auto';
}

export function mergeContractRef(base: string, originHead: string | null, production: string | null, exists: (ref: string) => boolean): string {
  const name = originHead?.startsWith('refs/remotes/origin/') ? originHead.slice('refs/remotes/origin/'.length) : production;
  return name && exists(`origin/${name}`) ? `origin/${name}` : `origin/${base}`;
}

const BRANCH_POLICY_FIELDS = ['direct_push_to_protected', 'merge_mode', 'require_pr_reviews'] as const;

export interface PolicyGroup { name: string, branches: string[], gs: GitStrategy }

export function branchPolicyDeclared(gs: GitStrategy): boolean {
  const map = (gs as { branch_policy?: unknown } | null)?.branch_policy;
  return map !== null && map !== undefined;
}

function branchPolicyEntry(gs: GitStrategy, branch: string): Record<string, unknown> | null {
  const map = (gs as { branch_policy?: unknown } | null)?.branch_policy;
  if (map === null || typeof map !== 'object' || Array.isArray(map) || !Object.hasOwn(map, branch)) { return null; }
  const entry = (map as Record<string, unknown>)[branch];
  return entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : null;
}

export function branchStrategy(gs: GitStrategy, branch: string): GitStrategy {
  const entry = branchPolicyEntry(gs, branch);
  if (entry === null) { return gs; }
  const over = Object.fromEntries(BRANCH_POLICY_FIELDS.filter(k => entry[k] !== null && entry[k] !== undefined).map(k => [k, entry[k]]));
  return Object.keys(over).length === 0 ? gs : { ...gs, policy: { ...gs.policy, ...over } };
}

export function isManagedRuleset(name: unknown): boolean {
  return name === RULESET_NAME || (typeof name === 'string' && name.startsWith('EDD '));
}

export function policyGroups(gs: GitStrategy): PolicyGroup[] {
  const errors = validateBranchPolicy(gs);
  if (errors.length > 0) { throw new BranchPolicyError(errors.join('\n')); }
  const branches = protectedBranches(gs);
  if (!branchPolicyDeclared(gs)) { return [{ name: RULESET_NAME, branches, gs }]; }
  const prod = gs.branches?.production;
  const production = typeof prod === 'string' && prod.length > 0 ? prod : 'main';
  const byPolicy = new Map<string, string[]>();
  for (const b of branches) {
    const policy = branchStrategy(gs, b).policy as Record<string, unknown> | undefined;
    const key = JSON.stringify(BRANCH_POLICY_FIELDS.map(k => policy?.[k] ?? null));
    byPolicy.set(key, [...(byPolicy.get(key) ?? []), b]);
  }
  const groups = [...byPolicy.values()].map(list => ({
    name: list.includes(production) ? RULESET_NAME : `EDD ${list.join(',')}`,
    branches: list,
    gs: branchStrategy(gs, list[0] ?? production),
  }));
  const names = groups.map(g => g.name);
  const clash = names.find((n, i) => names.indexOf(n) !== i);
  if (clash !== undefined) { throw new BranchPolicyError(`git_strategy.branch_policy: two policy groups would share the ruleset name ${JSON.stringify(clash)}; rename a branch so the names differ`); }
  return groups.sort((a, b) => Number(b.name === RULESET_NAME) - Number(a.name === RULESET_NAME));
}

const PUSH_RANK: Record<string, number> = { allowed: 0, evidence: 1, confirm: 2, forbidden: 3 };

function pushRank(policy: string): number {
  return Object.hasOwn(PUSH_RANK, policy) ? PUSH_RANK[policy] : 3;
}

export interface MapLoosening { branch: string, field: string, declared: string, effective: string }

export function mapLoosening(gs: GitStrategy): MapLoosening[] {
  const out: MapLoosening[] = [];
  const base = effectiveForApply(gs);
  const approvals = (g: GitStrategy): number => (directPushOpen(directPushPolicy(g)) ? 0 : expectedApprovals(g));
  const lastPush = (g: GitStrategy): boolean => !directPushOpen(directPushPolicy(g)) && pullRequestModeParams(g).require_last_push_approval;
  for (const branch of protectedBranches(gs)) {
    const bg = branchStrategy(gs, branch);
    if (bg === gs) { continue; }
    const eff = effectiveForApply(bg);
    const push = directPushPolicy(bg);
    if (pushRank(push) < pushRank(directPushPolicy(gs))) {
      out.push({ branch, field: 'direct_push_to_protected', declared: directPushPolicy(gs), effective: push });
    }
    else if (approvals(eff) < approvals(base)) {
      out.push({ branch, field: bg.policy?.merge_mode === gs.policy?.merge_mode ? 'require_pr_reviews' : 'merge_mode', declared: `approvals ${approvals(base)}`, effective: `approvals ${approvals(eff)}` });
    }
    else if (lastPush(base) && !lastPush(eff)) {
      out.push({ branch, field: 'merge_mode', declared: 'require_last_push_approval true', effective: 'require_last_push_approval false' });
    }
    if (statusChecksManaged(base) && !statusChecksManaged(eff)) {
      out.push({ branch, field: 'required_checks', declared: `required: ${EDD_CHECK} and the contract checks`, effective: 'none managed' });
    }
  }
  return out;
}

export function mapLooseningLine(l: MapLoosening): string {
  return `${l.branch}.${l.field}: ${l.effective}, looser than git_strategy.policy (${l.declared}); git_strategy.branch_policy.${l.branch} declares it`;
}

export function mapLooseningFinding(l: MapLoosening): Finding {
  return {
    severity: 'info',
    field: `branch_policy.${l.branch}.${l.field}`,
    declared: l.declared,
    enforced: mapLooseningLine(l),
    note: 'A valid map may loosen a branch on purpose; apply asks --allow-loosening before the host follows it.',
  };
}

export function mergeModeFor(gs: GitStrategy, branch: string): string {
  const errors = validateBranchPolicy(gs);
  if (errors.length > 0) { throw new BranchPolicyError(errors.join('\n')); }
  const map = (gs as { branch_policy?: unknown }).branch_policy;
  const entry = map !== null && typeof map === 'object' && Object.hasOwn(map, branch) ? (map as Record<string, unknown>)[branch] : null;
  const mode = entry !== null && typeof entry === 'object' ? (entry as { merge_mode?: unknown }).merge_mode : undefined;
  return typeof mode === 'string' ? mode : mergeMode(gs);
}

function isMergeModeField(field: string): boolean {
  return field === 'repo.allowed_merge_methods' || field.endsWith('.merge_mode') || field.endsWith('.required_checks');
}

export function softenUndeclared(gs: GitStrategy, findings: Finding[]): void {
  for (const f of findings) {
    if (f.severity !== 'drift') { continue; }
    const dot = f.field.lastIndexOf('.');
    const g = dot > 0 ? branchStrategy(gs, f.field.slice(0, dot)) : gs;
    const pushDeclared = directPushDeclared(g);
    const modeDeclared = mergeModeDeclared(g);
    if (!pushDeclared && f.field.endsWith('.direct_push_to_protected')) {
      f.severity = 'info';
      f.note = DIRECT_PUSH_UNDECLARED_NOTE;
    }
    else if (!modeDeclared && isMergeModeField(f.field)) {
      f.severity = 'info';
      f.note = MERGE_MODE_UNDECLARED_NOTE;
    }
  }
}

export function directPushDeclared(gs: GitStrategy): boolean {
  return gs.policy?.direct_push_to_protected !== null && gs.policy?.direct_push_to_protected !== undefined;
}

export function mergeModeDeclared(gs: GitStrategy): boolean {
  return gs.policy?.merge_mode !== null && gs.policy?.merge_mode !== undefined;
}

export function effectiveForApply(gs: GitStrategy): GitStrategy {
  if (mergeModeDeclared(gs)) { return gs; }
  return { ...gs, policy: { ...gs.policy, merge_mode: 'manual' } };
}

export function mergesOnChecks(gs: GitStrategy): boolean {
  const mode = mergeMode(gs);
  return mode === 'auto' || mode === 'human-approves';
}

export function requiredCheckContexts(contract: EvidenceContract | null | undefined): string[] {
  const checks = Array.isArray(contract?.static) ? contract.static : [];
  const ci = checks
    .filter(c => Array.isArray(c?.where) && c.where.includes('ci'))
    .map(c => c.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  return [...new Set([EDD_CHECK, ...ci])];
}

export function statusChecksManaged(gs: GitStrategy): boolean {
  // A required check on a branch meant to take direct pushes refuses every direct push unless the credential bypasses.
  return mergesOnChecks(gs) && (!directPushOpen(directPushPolicy(gs)) || gs.policy?.admin_bypass === true);
}

export function pullRequestModeParams(gs: GitStrategy): Pick<PullRequestParams, 'required_approving_review_count' | 'require_last_push_approval'> {
  const declared = gs.policy?.require_pr_reviews;
  switch (mergeMode(gs)) {
    case 'auto': return { required_approving_review_count: 0, require_last_push_approval: false };
    case 'human-approves': return { required_approving_review_count: Math.max(1, declared ?? 1), require_last_push_approval: true };
    default: return { required_approving_review_count: declared ?? 0, require_last_push_approval: false };
  }
}

export function expectedApprovals(gs: GitStrategy): number {
  return pullRequestModeParams(gs).required_approving_review_count;
}

function statusChecksOf(rules: Rule[]): StatusCheck[] {
  return rules
    .filter(r => r?.type === 'required_status_checks')
    .flatMap((r) => {
      const list = r.parameters?.required_status_checks;
      return Array.isArray(list) ? list.filter((c): c is StatusCheck => typeof c?.context === 'string') : [];
    });
}

function runStartedAt(run: CheckRun): number {
  const t = Date.parse(run.started_at ?? run.completed_at ?? '');
  return Number.isNaN(t) ? 0 : t;
}

export interface JudgeAppSource { id: number | null, from: 'env' | 'variable' | null }

export function judgeAppSource(read: (path: string) => unknown | null, slug: string | null, env: Record<string, string | undefined> = process.env): JudgeAppSource {
  const fromEnv = Number((env[JUDGE_APP_VARIABLE] ?? '').trim());
  if (Number.isInteger(fromEnv) && fromEnv > 0) { return { id: fromEnv, from: 'env' }; }
  if (slug === null) { return { id: null, from: null }; }
  const v = read(`repos/${slug}/actions/variables/${JUDGE_APP_VARIABLE}`) as { value?: unknown } | null;
  const n = Number(typeof v?.value === 'string' ? v.value.trim() : Number.NaN);
  return Number.isInteger(n) && n > 0 ? { id: n, from: 'variable' } : { id: null, from: null };
}

export type ApplyJudgeApp = { id: number | null, source: string } | { problem: string };

export function applyJudgeApp(read: (path: string) => unknown | null, slug: string, env: Record<string, string | undefined> = process.env): ApplyJudgeApp {
  const given = (env[JUDGE_APP_VARIABLE] ?? '').trim();
  const v = read(`repos/${slug}/actions/variables/${JUDGE_APP_VARIABLE}`) as { value?: unknown } | null;
  const n = Number(typeof v?.value === 'string' ? v.value.trim() : Number.NaN);
  const variable = Number.isInteger(n) && n > 0 ? n : null;
  if (given !== '') {
    if (variable === null || Number(given) !== variable) {
      return { problem: `the environment sets ${JUDGE_APP_VARIABLE}=${given} (Bun loads .env from the current folder on its own), and the repository variable ${JUDGE_APP_VARIABLE} is ${variable ?? 'not set or not readable with this token'}: apply binds ${EDD_CHECK} only to the app the repository variable names, so it refuses. Unset ${JUDGE_APP_VARIABLE} in the environment (and in any .env here), or set the repository variable` };
    }
    return { id: variable, source: `the repository variable ${JUDGE_APP_VARIABLE} (the environment value agrees)` };
  }
  return variable !== null
    ? { id: variable, source: `the repository variable ${JUDGE_APP_VARIABLE}` }
    : { id: null, source: `nowhere: the repository variable ${JUDGE_APP_VARIABLE} is not set or not readable with this token` };
}

export function judgeVariablesSet(read: (path: string) => unknown | null, slug: string | null, env: Record<string, string | undefined> = process.env): { clientId: boolean | null, appId: boolean | null } {
  const fromEnv = (name: string): boolean | null => (env[name] === undefined ? null : (env[name] ?? '').trim() !== '');
  let clientId = fromEnv(JUDGE_CLIENT_ENV);
  let appId = fromEnv(JUDGE_APP_VARIABLE);
  if ((clientId === null || appId === null) && slug !== null) {
    const list = read(`repos/${slug}/actions/variables?per_page=100`) as { variables?: { name?: unknown, value?: unknown }[] } | null;
    if (list !== null && Array.isArray(list?.variables)) {
      const vars = list.variables;
      const has = (name: string): boolean => vars.some(v => v?.name === name && typeof v.value === 'string' && v.value.trim() !== '');
      clientId ??= has(JUDGE_CLIENT_ENV);
      appId ??= has(JUDGE_APP_VARIABLE);
    }
  }
  return { clientId, appId };
}

export function judgeVariablesFinding(vars: { clientId: boolean | null, appId: boolean | null }): Finding | null {
  const problem = judgeVariablesProblem(vars.clientId, vars.appId);
  if (problem === null) { return null; }
  return { severity: 'drift', field: 'judge_app.variables', declared: `${JUDGE_CLIENT_ENV} and ${JUDGE_APP_VARIABLE} both set (the judge posts as its GitHub App) or both empty (it posts as the GitHub Actions app)`, enforced: problem };
}

export function judgeAppId(read: (path: string) => unknown | null, slug: string | null, env: Record<string, string | undefined> = process.env): number | null {
  return judgeAppSource(read, slug, env).id;
}

export function noJudgeAppNote(): string {
  return `using standard GitHub Actions (GITHUB_TOKEN) for ${EDD_CHECK} (default; optional GitHub App hardening: docs/workflows/edd-github-app-hardening.md)`;
}

function eddFromJudge(run: CheckRun | null, judgeApp: number | null): boolean {
  return judgeApp === null ? run?.app?.slug === 'github-actions' : run?.app?.id === judgeApp;
}

export function requiredChecksFinding(branch: string, contexts: string[], hostChecks: StatusCheck[], judgeApp: number | null): Finding | null {
  const missing = contexts.filter(c => !hostChecks.some(h => h.context === c));
  const edd = hostChecks.find(h => h.context === EDD_CHECK);
  const eddBound = typeof edd?.integration_id === 'number';
  const eddWrongApp = eddBound && judgeApp !== null && edd?.integration_id !== judgeApp;
  if (missing.length === 0 && eddBound && !eddWrongApp) { return null; }
  const enforced: string[] = [hostChecks.length === 0
    ? 'no required status checks'
    : `required: ${hostChecks.map(h => typeof h.integration_id === 'number' ? `${h.context} (integration_id ${h.integration_id})` : h.context).join(', ')}`];
  if (missing.length > 0) { enforced.push(`missing: ${missing.join(', ')}`); }
  if (!eddBound && !missing.includes(EDD_CHECK)) { enforced.push(`${EDD_CHECK} has no integration_id`); }
  if (eddWrongApp) { enforced.push(`${EDD_CHECK} is bound to integration_id ${edd?.integration_id}, not the judge's GitHub App (${judgeApp})`); }
  return {
    severity: 'drift',
    field: `${branch}.required_checks`,
    declared: `required: ${contexts.join(', ')}; ${EDD_CHECK} with ${judgeApp === null ? 'an integration_id' : `integration_id ${judgeApp} (the judge's GitHub App)`}`,
    enforced: enforced.join('; '),
  };
}

export function resolveIntegrationId(body: unknown): number | null {
  const runs = (body as { check_runs?: unknown } | null)?.check_runs;
  if (!Array.isArray(runs)) { return null; }
  const actions = runs.filter((r): r is CheckRun & { app: { id: number, slug: string } } => typeof r?.app?.id === 'number' && r.app.slug === 'github-actions');
  const latestEdd = actions
    .filter(r => r.name === EDD_CHECK)
    .sort((a, b) => runStartedAt(b) - runStartedAt(a))[0];
  return (latestEdd ?? actions[0])?.app.id ?? null;
}

function reported(run: (CheckRun & { conclusion?: string | null }) | null, context: string, judgeApp: number | null): boolean {
  if (run?.name !== context) { return false; }
  return context !== EDD_CHECK || (eddFromJudge(run, judgeApp) && run.conclusion === 'success');
}

export function missingCheckRuns(contexts: string[], checkRunsBody: unknown, judgeApp: number | null = null): string[] {
  const runs = (checkRunsBody as { check_runs?: unknown } | null)?.check_runs;
  const list = (Array.isArray(runs) ? runs : []) as ((CheckRun & { conclusion?: string | null }) | null)[];
  return [...new Set(contexts)].filter(c => !list.some(r => reported(r, c, judgeApp)));
}

function eitherOf(branches: string | string[]): string {
  const list = typeof branches === 'string' ? [branches] : branches;
  return list.length <= 1 ? (list[0] ?? 'main') : `${list.slice(0, -1).join(', ')} or ${list.at(-1)}`;
}

export function prHeadCheckRuns(read: (path: string) => unknown | null, slug: string, bases: string | string[], judgeApp: number | null = null): unknown | null {
  let unread = false;
  for (const base of typeof bases === 'string' ? [bases] : bases) {
    const pulls = read(`repos/${slug}/pulls?state=all&base=${base}&sort=created&direction=desc&per_page=10`);
    if (!Array.isArray(pulls)) {
      unread = true;
      continue;
    }
    for (const pr of pulls as { head?: { sha?: unknown } }[]) {
      const sha = pr?.head?.sha;
      if (typeof sha !== 'string') { continue; }
      const runs = read(`repos/${slug}/commits/${sha}/check-runs?check_name=${encodeURIComponent(EDD_CHECK)}&per_page=100`);
      if (missingCheckRuns([EDD_CHECK], runs, judgeApp).length === 0) { return runs; }
    }
  }
  return unread ? null : { check_runs: [] };
}

export function tipCheckRuns(read: (path: string) => unknown | null, slug: string, branches: string[]): { check_runs: unknown[] } | null {
  const all: unknown[] = [];
  let readable = false;
  for (const b of branches) {
    const runs = (read(`repos/${slug}/commits/${b}/check-runs?per_page=100`) as { check_runs?: unknown } | null)?.check_runs;
    if (Array.isArray(runs)) {
      readable = true;
      all.push(...runs);
    }
  }
  return readable ? { check_runs: all } : null;
}

export function missingRequiredChecks(contexts: string[], tipCheckRuns: unknown, prCheckRuns: unknown, judgeApp: number | null = null): { tip: string[], pr: string[], prUnread: boolean } {
  const wanted = [...new Set(contexts)];
  const tip = missingCheckRuns(wanted.filter(c => c !== EDD_CHECK), tipCheckRuns);
  const eddSeen = missingCheckRuns([EDD_CHECK], tipCheckRuns, judgeApp).length === 0 || missingCheckRuns([EDD_CHECK], prCheckRuns, judgeApp).length === 0;
  const pr = wanted.includes(EDD_CHECK) && !eddSeen ? [EDD_CHECK] : [];
  return { tip, pr, prUnread: pr.length > 0 && prCheckRuns === null };
}

export function prChecksUnread(branches: string | string[]): string {
  return `the pull requests into ${eitherOf(branches)} could not be read (network, token scope or rate limit), so whether ${EDD_CHECK} has reported on one is unknown; re-run when gh api can read them`;
}

export function evidenceWorkflowWarning(root: string): string | null {
  if (existsSync(join(root, JUDGE_WORKFLOW))) { return null; }
  return `${JUDGE_WORKFLOW} is missing: nothing posts the ${EDD_CHECK} check, so a required ${EDD_CHECK} would hold every pull request.`;
}

export function firstPullRequestNeeded(branches: string | string[]): string {
  const list = typeof branches === 'string' ? [branches] : branches;
  const into = eitherOf(list);
  if (list.length <= 1) {
    return `${EDD_CHECK} has not reported on any of the latest pull requests into ${into}. The judge (${JUDGE_WORKFLOW}) posts it only on pull request heads, never on ${into} itself, so the first one has to be a pull request into ${into} opened after ${JUDGE_WORKFLOW} is on the default branch (a draft is enough, it is never merged for this); its EDD Run wakes the judge, which reports ${EDD_CHECK} on the PR head. Then re-run.`;
  }
  return `${EDD_CHECK} has not reported on any of the latest pull requests into the protected branches ${list.join(', ')}. The judge (${JUDGE_WORKFLOW}) posts it only on pull request heads, never on a branch tip, so the first one has to be a pull request into one of them opened after ${JUDGE_WORKFLOW} is on the default branch (a draft is enough, it is never merged for this); its EDD Run wakes the judge, which reports ${EDD_CHECK} on the PR head. Then re-run.`;
}

export function evidenceGuard(gs: GitStrategy, contexts: string[], read: (path: string) => unknown | null, slug: string, judgeApp: number | null = null): { integrationId: number | null, eddIntegrationId: number | null, error: string | null } {
  const branches = protectedBranches(gs);
  const on = eitherOf(branches);
  const tips = tipCheckRuns(read, slug, branches);
  const integrationId = resolveIntegrationId(tips);
  const eddIntegrationId = judgeApp ?? integrationId;
  if (integrationId === null) {
    return { integrationId, eddIntegrationId, error: `No GitHub Actions check run exists yet on ${on} to read the GitHub Actions app id (integration_id) from. Run any GitHub Actions workflow on ${on} once, then re-run apply.` };
  }
  const needPr = contexts.includes(EDD_CHECK) && missingCheckRuns([EDD_CHECK], tips, judgeApp).length > 0;
  const missing = missingRequiredChecks(contexts, tips, needPr ? prHeadCheckRuns(read, slug, branches, judgeApp) : null, judgeApp);
  if (missing.tip.length > 0) {
    return { integrationId, eddIntegrationId, error: `No check run on ${on} has the name of these required contexts: ${missing.tip.join(', ')}. A required check that never reports blocks every merge. Run the CI jobs with those names on ${on} (or fix the ids in evidence.static), then re-run apply.` };
  }
  if (missing.pr.length > 0) {
    return { integrationId, eddIntegrationId, error: missing.prUnread ? prChecksUnread(branches) : firstPullRequestNeeded(branches) };
  }
  return { integrationId, eddIntegrationId, error: null };
}

export function mergeGuard(rules: unknown, judgeApp: number | null = null): { ok: boolean, reason: string } {
  if (!Array.isArray(rules)) {
    return { ok: false, reason: 'the base branch rules could not be read, so nothing proves a required check guards the merge' };
  }
  const edd = statusChecksOf(rules as Rule[]).filter(c => c.context === EDD_CHECK);
  if (edd.length === 0) {
    return { ok: false, reason: `${EDD_CHECK} is not a required status check on the base: gh pr merge --auto would merge at once, red or not` };
  }
  const bound = edd.find(c => typeof c.integration_id === 'number');
  if (!bound) {
    return { ok: false, reason: `${EDD_CHECK} is required on the base but carries no integration_id, so any app could post it` };
  }
  if (judgeApp !== null && !edd.some(c => c.integration_id === judgeApp)) {
    return { ok: false, reason: `${EDD_CHECK} is required on the base from integration_id ${bound.integration_id}, not from the judge's GitHub App (${judgeApp}), so a workflow of the pull request could post it` };
  }
  return { ok: true, reason: `${EDD_CHECK} is required on the base (integration_id ${bound.integration_id})` };
}

export function repoSettingsPatch(gs: GitStrategy, rules: Rule[]): RepoSettingsPatch {
  const patch: RepoSettingsPatch = {};
  if (mergesOnChecks(gs) && statusChecksOf(rules).some(c => c.context === EDD_CHECK)) {
    patch.allow_auto_merge = true;
  }
  const methods = allowedMergeMethods(gs);
  if (methods) {
    patch.allow_merge_commit = methods.includes('merge');
    patch.allow_squash_merge = methods.includes('squash');
    patch.allow_rebase_merge = methods.includes('rebase');
  }
  return patch;
}

export function actionsSettingsPatch(gs: GitStrategy): { can_approve_pull_request_reviews: false } | null {
  return mergesOnChecks(gs) ? { can_approve_pull_request_reviews: false } : null;
}

export function actionsApprovalFinding(gs: GitStrategy, perms: ActionsWorkflowPermissions | null): Finding | null {
  if (!mergesOnChecks(gs) || perms?.can_approve_pull_request_reviews !== true) { return null; }
  return {
    severity: 'info',
    field: 'repo.actions_can_approve_pull_requests',
    declared: 'false (a workflow must never approve a pull request)',
    enforced: 'true ("Allow GitHub Actions to create and approve pull requests" is on)',
    note: 'bun run git:policy apply --yes (or setup) turns it off.',
  };
}

export const ACTIONS_POLICY_API = ['-H', 'X-GitHub-Api-Version: 2026-03-10'];
export const EVIDENCE_WORKFLOW = '.github/workflows/evidence.yml';
const EVIDENCE_POLICY_NAME = 'edd-evidence-pull-request-target';

export interface ActionsPolicy {
  id?: number
  name?: string
  enforcement?: string
  conditions?: { workflow_path?: { include?: string[], exclude?: string[] } }
  rules?: { type?: string, parameters?: { allowed_events?: string[] } }[]
}

function workflowMatches(globs: string[] | undefined, path: string, side: 'include' | 'exclude'): boolean {
  return (globs ?? []).some(g => g === '~ALL' ? side === 'include' : g === path || new Bun.Glob(g).match(path));
}

export function readActionsPolicies(read: (path: string, args?: string[]) => unknown | null, slug: string): ActionsPolicy[] | null {
  const list = read(`repos/${slug}/actions/policies?per_page=100`, ACTIONS_POLICY_API) as { policies?: { id?: unknown }[], total_count?: unknown } | null;
  if (!Array.isArray(list?.policies)) { return null; }
  if (typeof list.total_count === 'number' && list.total_count > list.policies.length) { return null; }
  const out: ActionsPolicy[] = [];
  for (const p of list.policies) {
    if (typeof p?.id !== 'number') { return null; }
    const detail = read(`repos/${slug}/actions/policies/${p.id}`, ACTIONS_POLICY_API);
    if (detail === null) { return null; }
    out.push(detail as ActionsPolicy);
  }
  return out;
}

export type PullRequestTargetKind = 'allowed' | 'blocked' | 'missing' | 'paused' | 'name-taken' | 'unknown';

export interface PullRequestTargetVerdict {
  kind: PullRequestTargetKind
  allowed: boolean | null
  reason: string
  blockedBy?: string
  paused?: { name: string, id: number | null, enforcement: string }
  nameTaken?: { id: number | null, why: string }
}

function coversEvidence(p: ActionsPolicy): boolean {
  const include = p.conditions?.workflow_path?.include;
  return (include?.length ? workflowMatches(include, EVIDENCE_WORKFLOW, 'include') : true)
    && !workflowMatches(p.conditions?.workflow_path?.exclude, EVIDENCE_WORKFLOW, 'exclude');
}

function eventRules(p: ActionsPolicy): { parameters?: { allowed_events?: string[] } }[] {
  return (p.rules ?? []).filter(r => r.type === 'restrict_action_events');
}

function listsPullRequestTarget(p: ActionsPolicy): boolean {
  return eventRules(p).some(r => (r.parameters?.allowed_events ?? []).includes('pull_request_target'));
}

function policyLabel(p: ActionsPolicy): string {
  return `"${p.name ?? 'unnamed'}"${typeof p.id === 'number' ? ` (id ${p.id})` : ''}`;
}

export function pullRequestTargetVerdict(visibility: unknown, policies: ActionsPolicy[] | null): PullRequestTargetVerdict {
  if (visibility !== 'public') {
    return { kind: 'allowed', allowed: true, reason: `the repository is ${typeof visibility === 'string' ? visibility : 'not public'}, and GitHub's default block on pull_request_target applies to public repositories only` };
  }
  if (policies === null) {
    return { kind: 'unknown', allowed: null, reason: `the repository Actions policies could not be read, so whether ${EVIDENCE_WORKFLOW} may run on pull_request_target is unknown` };
  }
  const deciding = policies.filter(p => p.enforcement === 'active' && coversEvidence(p) && eventRules(p).length > 0);
  const blocking = deciding.find(p => !listsPullRequestTarget(p));
  if (blocking) {
    return { kind: 'blocked', allowed: false, blockedBy: blocking.name ?? 'unnamed', reason: `the active Actions policy "${blocking.name ?? 'unnamed'}" restricts the events of ${EVIDENCE_WORKFLOW} and does not list pull_request_target` };
  }
  if (deciding.length > 0) {
    return { kind: 'allowed', allowed: true, reason: `the active Actions policy "${deciding[0].name ?? 'unnamed'}" allows pull_request_target for ${EVIDENCE_WORKFLOW}` };
  }
  const ours = policies.find(p => p.name === EVIDENCE_POLICY_NAME);
  const paused = ours !== undefined
    ? (ours.enforcement !== 'active' && coversEvidence(ours) ? ours : undefined)
    : policies.find(p => p.enforcement !== 'active' && coversEvidence(p) && listsPullRequestTarget(p));
  if (paused) {
    const name = paused.name ?? 'unnamed';
    const enforcement = typeof paused.enforcement === 'string' ? paused.enforcement : 'not active';
    const id = typeof paused.id === 'number' ? paused.id : null;
    return {
      kind: 'paused',
      allowed: false,
      blockedBy: name,
      paused: { name, id, enforcement },
      reason: `the Actions policy ${policyLabel(paused)} targets ${EVIDENCE_WORKFLOW} but its enforcement is ${enforcement}, so pull_request_target stays blocked`,
    };
  }
  if (ours) {
    const why = coversEvidence(ours) ? `does not restrict the events of ${EVIDENCE_WORKFLOW}` : `does not cover ${EVIDENCE_WORKFLOW}`;
    return {
      kind: 'name-taken',
      allowed: false,
      nameTaken: { id: typeof ours.id === 'number' ? ours.id : null, why },
      reason: `the Actions policy name ${policyLabel(ours)} is taken by a policy that ${why}, so pull_request_target stays blocked and apply cannot create a policy under that name`,
    };
  }
  return { kind: 'missing', allowed: false, reason: `no repository Actions policy allows pull_request_target for ${EVIDENCE_WORKFLOW}, and GitHub blocks that event by default in public repositories, so ${EDD_CHECK} would not run` };
}

export function pullRequestTargetFix(verdict: PullRequestTargetVerdict, required = true): string {
  if (verdict.kind === 'paused' && verdict.paused) {
    return `An admin enables the policy "${verdict.paused.name}"${verdict.paused.id === null ? '' : ` (id ${verdict.paused.id})`} (Settings > Actions > Policies) if pull_request_target should run; apply never creates a second policy over one an admin paused.`;
  }
  if (verdict.kind === 'name-taken' && verdict.nameTaken) {
    return `The policy name "${EVIDENCE_POLICY_NAME}"${verdict.nameTaken.id === null ? '' : ` (id ${verdict.nameTaken.id})`} is taken by a policy that ${verdict.nameTaken.why}; an admin fixes it to cover ${EVIDENCE_WORKFLOW} with pull_request_target, or renames it (Settings > Actions > Policies). Apply never creates a policy under a taken name.`;
  }
  if (verdict.kind === 'blocked') {
    return `A repository admin adds pull_request_target to the allowed events of the policy "${verdict.blockedBy}" (Settings > Actions > Policies); apply never edits an existing policy.`;
  }
  return verdict.kind === 'missing' && required
    ? 'Fix: bun run git:policy apply --yes creates the Actions policy that allows it.'
    : `A repository admin allows it in Settings > Actions > Policies: an active policy for ${EVIDENCE_WORKFLOW} that restricts events to pull_request_target.`;
}

export function pullRequestTargetFinding(verdict: PullRequestTargetVerdict, required = false): Finding | null {
  if (verdict.allowed === true) { return null; }
  const drift = required && verdict.allowed === false;
  return {
    severity: drift ? 'drift' : 'info',
    field: 'repo.pull_request_target',
    declared: `${EVIDENCE_WORKFLOW} may run on pull_request_target`,
    enforced: verdict.reason,
    note: pullRequestTargetFix(verdict, drift),
  };
}

export const EVIDENCE_ACTIONS_POLICY = {
  name: EVIDENCE_POLICY_NAME,
  enforcement: 'active',
  conditions: { workflow_path: { include: [EVIDENCE_WORKFLOW], exclude: [] as string[] } },
  rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }],
};

export interface ActionsPolicyStep { action: 'none' | 'create' | 'unknown' | 'blocked', reason: string, paused?: boolean, nameTaken?: boolean }

export function actionsPolicyStep(visibility: unknown, evidence: EvidenceContract | null | undefined, readPolicies: () => ActionsPolicy[] | null): ActionsPolicyStep {
  if (evidence === null || evidence === undefined) { return { action: 'none', reason: `no evidence contract, so no ${EDD_CHECK} check runs` }; }
  if (visibility !== 'public') { return { action: 'none', reason: pullRequestTargetVerdict(visibility, null).reason }; }
  const verdict = pullRequestTargetVerdict(visibility, readPolicies());
  if (verdict.allowed === true) { return { action: 'none', reason: verdict.reason }; }
  if (verdict.allowed === null) { return { action: 'unknown', reason: verdict.reason }; }
  if (verdict.kind === 'paused') { return { action: 'blocked', reason: verdict.reason, paused: true }; }
  if (verdict.kind === 'name-taken') { return { action: 'blocked', reason: verdict.reason, nameTaken: true }; }
  return { action: verdict.kind === 'missing' ? 'create' : 'blocked', reason: verdict.reason };
}

export function planActionsPolicy(evidence: EvidenceContract | null | undefined): unknown {
  if (evidence === null || evidence === undefined) { return `none: no evidence contract, so no ${EDD_CHECK} check runs`; }
  return {
    when: 'the repository is public (plan reads no host, so it cannot see the visibility; a private or internal repository needs none)',
    why: `${EVIDENCE_WORKFLOW} runs on pull_request_target, which GitHub blocks in a public repository unless an Actions policy allows it`,
    send: 'POST repos/{owner}/{repo}/actions/policies',
    body: EVIDENCE_ACTIONS_POLICY,
    skipped_when: `an active policy of the repository, or one it inherits, already allows pull_request_target for ${EVIDENCE_WORKFLOW}`,
  };
}

export function mergeMethodWidening(patch: RepoSettingsPatch, repo: RepoSettingsPatch | null): string[] {
  return REPO_MERGE_FLAGS
    .filter(k => patch[k] === true && repo?.[k] === false)
    .map(k => `repo: turns on ${k} (permits a merge method the repo currently forbids)`);
}

export function eddGateReady(found: { hasScript: boolean, hasPackageScript: boolean }): EddGate {
  const missing = [
    ...(found.hasScript ? [] : ['scripts/edd.ts']),
    ...(found.hasPackageScript ? [] : ['the `edd` script in package.json']),
  ];
  return { ready: missing.length === 0, missing };
}

export function migrationFor(gs: GitStrategy | null | undefined, gate: EddGate): Migration {
  if (!gs || !gs.strategy || gs.strategy === 'null') {
    return { action: 'setup', note: 'git_strategy is not set up, so there is no policy line to rewrite: ask your AI agent to "set up our git strategy" (git-flow-master Strategy Setup).' };
  }
  const policy = directPushPolicy(gs);
  if (gs.meta?.strategy_source === 'inherited') {
    if (directPushDeclared(gs) && policy === 'forbidden' && mergeModeDeclared(gs) && mergeMode(gs) === 'auto') {
      return { action: 'none', note: 'already on forbidden (PR flow) with merge_mode auto' };
    }
    return {
      action: 'rewrite',
      direct_push_to_protected: 'forbidden',
      merge_mode: 'auto',
      note: 'nobody chose the inherited policy, so it moves to the default PR flow (forbidden, merge_mode auto); the solo-main exception (evidence) is a deliberate opt-in',
    };
  }
  if (policy === 'evidence') {
    return { action: 'none', note: mergeModeDeclared(gs) ? 'already on evidence' : 'already on evidence; merge_mode is not declared and reads as auto' };
  }
  const gateMissing = `the evidence gate is not in this repo yet (missing: ${gate.missing.join(', ')})`;
  if (policy === 'allowed') {
    if (!gate.ready) {
      return { action: 'blocked', note: `${policy} would move to evidence, but ${gateMissing}, so the rewrite waits until the gate exists.` };
    }
    return {
      action: 'rewrite',
      direct_push_to_protected: 'evidence',
      merge_mode: mergeMode(gs),
      note: 'allowed becomes evidence: the same push without asking, plus the pre-push evidence gate',
    };
  }
  if (policy === 'confirm') {
    return {
      action: 'offer',
      direct_push_to_protected: 'evidence',
      note: gate.ready
        ? 'confirm was chosen and stays. Offer: evidence pushes without asking once the evidence gate passes; change it by hand to accept.'
        : `confirm was chosen and stays. evidence becomes an option once the gate exists: ${gateMissing}.`,
    };
  }
  if (policy === 'forbidden') {
    return mergeModeDeclared(gs)
      ? { action: 'none', note: `forbidden stays; merge_mode is already ${mergeMode(gs)}` }
      : { action: 'offer', merge_mode: 'auto', note: 'forbidden stays (PR flow already). Offer: merge_mode auto lets GitHub merge once the required checks pass, which changes who merges; set it by hand to accept.' };
  }
  return { action: 'offer', note: `${policy} is not one of ${DIRECT_PUSH_VALUES.join(', ')}; git-policy derives a pull_request rule for it (fail closed). Fix the value by hand.` };
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function isYamlContent(line: string): boolean {
  const t = line.trim();
  return t.length > 0 && !t.startsWith('#');
}

function childBlock(lines: string[], parent: number): { start: number, end: number, indent: number } | null {
  const parentIndent = indentOf(lines[parent] ?? '');
  let indent = -1;
  let end = parent + 1;
  for (; end < lines.length; end++) {
    const line = lines[end] ?? '';
    if (!isYamlContent(line)) { continue; }
    if (indentOf(line) <= parentIndent) { break; }
    if (indent === -1) { indent = indentOf(line); }
  }
  return indent === -1 ? null : { start: parent + 1, end, indent };
}

function findKeyLine(lines: string[], block: { start: number, end: number, indent: number }, key: string): number {
  const re = new RegExp(`^ {${block.indent}}${key}:(?:\\s|$)`);
  for (let i = block.start; i < block.end; i++) {
    if (re.test(lines[i] ?? '')) { return i; }
  }
  return -1;
}

function setScalar(line: string, value: string, refresh?: (comment: string) => string): string {
  const cr = line.endsWith('\r') ? '\r' : '';
  const body = cr ? line.slice(0, -1) : line;
  const colon = body.indexOf(':');
  if (colon === -1) { throw new Error(`cannot read the value of: ${body.trim()}`); }
  const rest = body.slice(colon + 1);
  const hash = rest.search(/\s#/);
  const found = hash === -1 ? '' : rest.slice(rest.slice(0, hash).trimEnd().length);
  const comment = refresh && found ? refresh(found) : found;
  const lead = /^\s*/.exec(rest)?.[0] || ' ';
  return `${body.slice(0, colon + 1)}${lead}${value}${comment}${cr}`;
}

export function spliceMigration(text: string, target: MigrationTarget): string {
  const lines = text.split('\n');
  const top = lines.findIndex(l => /^git_strategy:\s*(?:#.*)?\r?$/.test(l));
  if (top === -1) { throw new Error('no block-style top-level git_strategy: key'); }
  const gsBlock = childBlock(lines, top);
  const policyAt = gsBlock ? findKeyLine(lines, gsBlock, 'policy') : -1;
  const policyBlock = policyAt === -1 ? null : childBlock(lines, policyAt);
  if (!policyBlock) { throw new Error('no block-style git_strategy.policy: key'); }
  const pushAt = findKeyLine(lines, policyBlock, 'direct_push_to_protected');
  if (pushAt === -1) { throw new Error('git_strategy.policy has no direct_push_to_protected line'); }
  const modeAt = findKeyLine(lines, policyBlock, 'merge_mode');
  lines[pushAt] = setScalar(lines[pushAt] ?? '', target.direct_push_to_protected);
  if (modeAt === -1) {
    const eol = (lines[pushAt] ?? '').endsWith('\r') ? '\r' : '';
    lines.splice(pushAt + 1, 0, `${' '.repeat(policyBlock.indent)}merge_mode: ${target.merge_mode}${eol}`);
  }
  else {
    lines[modeAt] = setScalar(lines[modeAt] ?? '', target.merge_mode);
  }
  const out = lines.join('\n');

  const before = parseYaml(text) as { git_strategy: { policy: Record<string, unknown> } };
  const after = parseYaml(out) as { git_strategy?: { policy?: Record<string, unknown> } } | null;
  const policy = after?.git_strategy?.policy;
  if (!policy || policy.direct_push_to_protected !== target.direct_push_to_protected || policy?.merge_mode !== target.merge_mode) {
    throw new Error('the spliced file does not parse back to the target values');
  }
  delete before.git_strategy.policy.direct_push_to_protected;
  delete before.git_strategy.policy.merge_mode;
  delete policy.direct_push_to_protected;
  delete policy.merge_mode;
  if (!Bun.deepEquals(before, after)) { throw new Error('the splice changed more than git_strategy.policy.direct_push_to_protected / merge_mode'); }
  return out;
}

function deletePath(obj: unknown, path: string[]): void {
  let node = obj as Record<string, unknown> | null | undefined;
  for (const key of path.slice(0, -1)) {
    const child = node?.[key];
    if (child === null || typeof child !== 'object') { return; }
    node = child as Record<string, unknown>;
  }
  if (node && typeof node === 'object') { delete node[path[path.length - 1] ?? '']; }
}

function readPath(obj: unknown, path: string[]): unknown {
  let node = obj;
  for (const key of path) {
    if (node === null || typeof node !== 'object') { return undefined; }
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

const PRINT_WIDTH = 100;

function flowEntries(value: string): { open: string, close: string, entries: string[] } | null {
  const open = value[0] ?? '';
  const close = open === '{' ? '}' : open === '[' ? ']' : null;
  if (close === null || !value.endsWith(close)) { return null; }
  const entries: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 1;
  for (let i = 1; i < value.length - 1; i++) {
    const c = value[i];
    if (quote !== null) {
      if (quote === '"' && c === '\\') { i++; }
      else if (c === quote) { quote = null; }
      continue;
    }
    if (c === '\'' || c === '"') { quote = c; }
    else if (c === '{' || c === '[') { depth++; }
    else if (c === '}' || c === ']') { depth--; }
    else if (c === ',' && depth === 0) {
      entries.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  entries.push(value.slice(start, -1).trim());
  return { open, close, entries: entries.filter(Boolean) };
}

function valueLines(indent: number, head: string, value: string, eol: string): string[] {
  const pad = (n: number): string => ' '.repeat(n);
  const one = `${pad(indent)}${head} ${value}`;
  const flow = flowEntries(value);
  if (one.length <= PRINT_WIDTH || flow === null || flow.entries.length === 0) { return [`${one}${eol}`]; }
  const inner = flow.entries.map(en => `${pad(indent + 4)}${en},${eol}`);
  if (head === '-') { return [`${pad(indent)}- ${flow.open}${eol}`, ...inner, `${pad(indent + 2)}${flow.close}${eol}`]; }
  if (indent + 2 + value.length <= PRINT_WIDTH) { return [`${pad(indent)}${head}${eol}`, `${pad(indent + 2)}${value}${eol}`]; }
  return [`${pad(indent)}${head}${eol}`, `${pad(indent + 2)}${flow.open}${eol}`, ...inner, `${pad(indent + 2)}${flow.close}${eol}`];
}

export function spliceKeys(text: string, edits: YamlEdit[]): string {
  const lines = text.split('\n');
  for (const e of edits) {
    const [top, ...rest] = e.path;
    if (!top || rest.length === 0) { throw new Error(`not a nested key: ${e.path.join('.')}`); }
    let at = lines.findIndex(l => new RegExp(`^${top}:\\s*(?:#.*)?\\r?$`).test(l));
    if (at === -1) { throw new Error(`no block-style top-level ${top}: key`); }
    let inserted = false;
    let fresh = -1;
    let step = 2;
    for (let i = 0; i < rest.length; i++) {
      const key = rest[i] ?? '';
      const last = i === rest.length - 1;
      const line = (indent: number, eol: string): string[] => (last ? valueLines(indent, `${key}:`, e.value, eol) : [`${' '.repeat(indent)}${key}:${eol}`]);
      if (fresh !== -1) {
        const added = line(fresh, (lines[at] ?? '').endsWith('\r') ? '\r' : '');
        lines.splice(at + 1, 0, ...added);
        at += added.length;
        fresh = last ? -1 : fresh + step;
        inserted = inserted || last;
        continue;
      }
      const block = childBlock(lines, at);
      if (!block) { throw new Error(`no block under ${e.path.slice(0, i + 1).join('.')}`); }
      const found = findKeyLine(lines, block, key);
      if (found !== -1) {
        at = found;
        continue;
      }
      if (!last && e.create !== true) { throw new Error(`no block-style ${e.path.slice(0, i + 2).join('.')}: key`); }
      let end = block.end;
      while (end > block.start && !isYamlContent(lines[end - 1] ?? '')) { end--; }
      const eol = (lines[end - 1] ?? '').endsWith('\r') ? '\r' : '';
      lines.splice(end, 0, ...line(block.indent, eol));
      if (last) { inserted = true; }
      else {
        step = Math.max(1, block.indent - indentOf(lines[at] ?? ''));
        fresh = block.indent + step;
        at = end;
      }
    }
    if (!inserted) {
      const block = childBlock(lines, at);
      if (block !== null) {
        const first = lines.slice(block.start, block.end).find(isYamlContent)?.trimStart() ?? '';
        if (!/^(?:- |-$|\[|\{)/.test(first)) { throw new Error(`${e.path.join('.')} is a block, not a scalar line`); }
        let end = block.end;
        while (end > block.start && !isYamlContent(lines[end - 1] ?? '')) { end--; }
        lines.splice(block.start, end - block.start);
      }
      const was = lines[at] ?? '';
      const eol = was.endsWith('\r') ? '\r' : '';
      const set = setScalar(was, e.value, e.refreshComment);
      const commented = /\s#/.test(set.slice(set.indexOf(e.value) + e.value.length));
      lines.splice(at, 1, ...(set.length - eol.length <= PRINT_WIDTH || commented ? [set] : valueLines(indentOf(was), `${e.path[e.path.length - 1]}:`, e.value, eol)));
    }
  }
  const out = lines.join('\n');

  const pristine = parseYaml(text) as unknown;
  const before = parseYaml(text) as unknown;
  const after = parseYaml(out) as unknown;
  for (const e of edits) {
    const want = (parseYaml(`v: ${e.value}`) as { v: unknown }).v;
    if (!Bun.deepEquals(readPath(after, e.path), want)) {
      throw new Error(`the spliced file does not parse back to ${e.path.join('.')}: ${e.value}`);
    }
  }
  for (const e of edits) {
    const cut = e.path.findIndex((_, i) => readPath(pristine, e.path.slice(0, i + 1)) === undefined);
    const path = cut === -1 ? e.path : e.path.slice(0, cut + 1);
    deletePath(before, path);
    deletePath(after, path);
  }
  if (!Bun.deepEquals(before, after)) { throw new Error('the splice changed more than the keys it was given'); }
  return out;
}

export function spliceListItems(text: string, path: string[], items: string[]): string {
  const [top, ...rest] = path;
  if (!top || rest.length === 0) { throw new Error(`not a nested key: ${path.join('.')}`); }
  const lines = text.split('\n');
  let at = lines.findIndex(l => new RegExp(`^${top}:\\s*(?:#.*)?\\r?$`).test(l));
  if (at === -1) { throw new Error(`no block-style top-level ${top}: key`); }
  let created = false;
  for (let i = 0; i < rest.length && !created; i++) {
    const key = rest[i] ?? '';
    const block = childBlock(lines, at);
    if (!block) { throw new Error(`no block under ${path.slice(0, i + 1).join('.')}`); }
    const found = findKeyLine(lines, block, key);
    if (found !== -1) {
      at = found;
      continue;
    }
    if (i < rest.length - 1) { throw new Error(`no block-style ${path.slice(0, i + 2).join('.')}: key`); }
    let end = block.end;
    while (end > block.start && !isYamlContent(lines[end - 1] ?? '')) { end--; }
    const eol = (lines[end - 1] ?? '').endsWith('\r') ? '\r' : '';
    const step = Math.max(1, block.indent - indentOf(lines[at] ?? ''));
    lines.splice(end, 0, `${' '.repeat(block.indent)}${key}:${eol}`, ...items.flatMap(it => valueLines(block.indent + step, '-', it, eol)));
    created = true;
  }
  if (!created) {
    const body = (lines[at] ?? '').replace(/\r$/, '');
    const inline = body.slice(body.indexOf(':') + 1).replace(/\s#.*$/, '').trim();
    const block = childBlock(lines, at);
    const first = block ? lines.slice(block.start, block.end).find(isYamlContent) : undefined;
    if (inline !== '' || !block || !first?.trimStart().startsWith('- ')) { throw new Error(`${path.join('.')} is not a block sequence: add the items by hand`); }
    let end = block.end;
    while (end > block.start && !isYamlContent(lines[end - 1] ?? '')) { end--; }
    const eol = (lines[end - 1] ?? '').endsWith('\r') ? '\r' : '';
    lines.splice(end, 0, ...items.flatMap(it => valueLines(block.indent, '-', it, eol)));
  }
  const out = lines.join('\n');
  const before = parseYaml(text) as unknown;
  const after = parseYaml(out) as unknown;
  const had = readPath(before, path);
  const want = [...(Array.isArray(had) ? had : []), ...items.map(it => (parseYaml(`- ${it}`) as unknown[])[0])];
  if (!Bun.deepEquals(readPath(after, path), want)) { throw new Error(`the spliced file does not parse back to ${path.join('.')} plus the new items`); }
  deletePath(before, path);
  deletePath(after, path);
  if (!Bun.deepEquals(before, after)) { throw new Error('the splice changed more than the list it was given'); }
  return out;
}

/** Fields formally accepted as divergent in `policy.accepted_divergences`. */
export function acceptedFields(gs: GitStrategy): string[] {
  return (gs.policy?.accepted_divergences ?? [])
    .map(d => d?.field)
    .filter((f): f is string => typeof f === 'string' && f.length > 0);
}

export function buildRules(
  gs: GitStrategy,
  codeowners: boolean,
  current: Rule[] = [],
  contexts: string[] = [EDD_CHECK],
  integrationId: number | null = null,
  eddIntegrationId: number | null = null,
): Rule[] {
  const rules: Rule[] = [
    { type: 'deletion' },
    { type: 'non_fast_forward' },
    { type: 'creation' },
  ];

  // An accepted divergence on direct_push_to_protected means "the host's side of
  // this field is intended". Deriving our own pull_request rule (or omitting it)
  // would overwrite exactly what was accepted — carry the host's rule forward as-is,
  // except the approvals, which a declared auto or human-approves merge_mode owns.
  const acceptedDirectPush = acceptedFields(gs).some(f => f.endsWith('.direct_push_to_protected'));
  if (acceptedDirectPush) {
    const hostPr = current.find(r => r.type === 'pull_request');
    if (hostPr) {
      rules.push(mergeModeDeclared(gs) && mergesOnChecks(gs)
        ? { ...hostPr, parameters: { ...(hostPr.parameters ?? {}), ...pullRequestModeParams(gs) } }
        : hostPr);
    }
  }
  else if (!directPushOpen(directPushPolicy(gs))) {
    const currentPr = current.find(r => r.type === 'pull_request');
    const currentMethods = (currentPr?.parameters as Partial<PullRequestParams> | undefined)?.allowed_merge_methods;
    const mode = pullRequestModeParams(gs);
    const params: PullRequestParams = {
      required_approving_review_count: mode.required_approving_review_count,
      // Derived, never declared: the flag without the file is unsatisfiable.
      require_code_owner_review: codeowners,
      required_review_thread_resolution: true,
      dismiss_stale_reviews_on_push: true,
      require_last_push_approval: mode.require_last_push_approval,
      // `feature_merge: n/a` means the project made no decision here, so the
      // host's existing setting is the only real answer — overwriting it with
      // "all three" would WIDEN what the repo permits on the strength of a
      // non-decision.
      allowed_merge_methods: allowedMergeMethods(gs) ?? currentMethods ?? ['merge', 'squash', 'rebase'],
    };
    rules.push({ type: 'pull_request', parameters: params as unknown as Record<string, unknown> });
  }

  const hostChecksRule = current.find(r => r.type === 'required_status_checks');
  if (statusChecksManaged(gs)) {
    const hostChecks = statusChecksOf(hostChecksRule ? [hostChecksRule] : []);
    const wanted = [...new Set(contexts)];
    const managed = wanted.map((context) => {
      const hostId = hostChecks.find(c => c.context === context)?.integration_id;
      const id = context === EDD_CHECK && eddIntegrationId !== null ? eddIntegrationId : typeof hostId === 'number' ? hostId : integrationId;
      return id === null ? { context } : { context, integration_id: id };
    });
    const hostParams = hostChecksRule?.parameters ?? {};
    rules.push({
      type: 'required_status_checks',
      parameters: {
        ...hostParams,
        strict_required_status_checks_policy: hostParams.strict_required_status_checks_policy ?? false,
        required_status_checks: [...hostChecks.filter(c => !wanted.includes(c.context)), ...managed],
      },
    });
  }
  else if (hostChecksRule) {
    rules.push(hostChecksRule);
  }

  // Carry forward every rule this tool does not model (required_signatures,
  // required_linear_history, ...). They are not derivable from `git_strategy`,
  // and dropping a guard because the tool has no opinion about it is exactly
  // the silent loosening this design refuses to perform.
  for (const r of current) {
    if (!MANAGED_RULE_TYPES.has(r.type)) { rules.push(r); }
  }

  return rules;
}

export interface RefPlan {
  include: string[]
  carried: string[]
  added: string[]
  dropped: string[]
}

export function toRef(branch: string): string {
  return branch.startsWith('refs/') || branch.startsWith('~') ? branch : `refs/heads/${branch}`;
}

export function rulesetIncludeOf(detail: unknown): string[] | null {
  const include = (detail as { conditions?: { ref_name?: { include?: unknown } } | null } | null)?.conditions?.ref_name?.include;
  return Array.isArray(include) && include.every(r => typeof r === 'string') ? include : null;
}

export function planRefInclude(branches: string[], hostInclude: string[], narrow: boolean): RefPlan {
  const declared = [...new Set(branches.map(toRef))];
  const carried = hostInclude.filter(r => !declared.includes(r));
  const added = declared.filter(r => !hostInclude.includes(r));
  return narrow
    ? { include: declared, carried: [], added, dropped: carried }
    : { include: [...hostInclude, ...added], carried, added, dropped: [] };
}

export function refLoosening(refs: RefPlan, name: string = RULESET_NAME): string[] {
  return refs.dropped.map(r => `ruleset ${name}: stops covering ${r} (the host ruleset includes it; git_strategy.protected does not list it)`);
}

export function refCoverageFinding(refs: RefPlan): Finding | null {
  if (refs.carried.length === 0) { return null; }
  return {
    severity: 'info',
    field: 'ruleset.ref_include',
    declared: refs.include.filter(r => !refs.carried.includes(r)).join(', '),
    enforced: `the host ruleset also covers refs git_strategy.protected does not list: ${refs.carried.join(', ')}`,
    note: 'apply keeps them. To drop them: list the ones to keep in git_strategy.protected, or run apply --narrow-refs --allow-loosening.',
  };
}

export function rulesetCovers(include: string[], branch: string, defaultBranch: string | null): boolean {
  const ref = toRef(branch);
  return include.some(r => r === ref || r === '~ALL' || (r === '~DEFAULT_BRANCH' && defaultBranch === branch) || (/[*?[]/.test(r) && new Bun.Glob(r).match(ref)));
}

export function strictestRules(lists: Rule[][]): Rule[] {
  if (lists.length === 1) { return lists[0] ?? []; }
  const out: Rule[] = [];
  for (const r of lists.flat()) {
    if (r.type !== 'pull_request' && r.type !== 'required_status_checks' && !out.some(o => o.type === r.type)) { out.push(r); }
  }
  const prs = lists.flat().filter(r => r.type === 'pull_request').map(r => (r.parameters ?? {}) as Partial<PullRequestParams>);
  if (prs.length > 0) {
    const methods = prs.map(p => p.allowed_merge_methods).filter((m): m is string[] => Array.isArray(m));
    out.push({
      type: 'pull_request',
      parameters: {
        required_approving_review_count: Math.max(...prs.map(p => p.required_approving_review_count ?? 0)),
        require_code_owner_review: prs.some(p => p.require_code_owner_review === true),
        required_review_thread_resolution: prs.some(p => p.required_review_thread_resolution === true),
        dismiss_stale_reviews_on_push: prs.some(p => p.dismiss_stale_reviews_on_push === true),
        require_last_push_approval: prs.some(p => p.require_last_push_approval === true),
        ...(methods.length > 0 ? { allowed_merge_methods: methods.reduce((a, b) => a.filter(m => b.includes(m))) } : {}),
      },
    });
  }
  const checks = lists.flat().filter(r => r.type === 'required_status_checks');
  if (checks.length > 0) {
    const contexts = new Map<string, StatusCheck>();
    for (const c of statusChecksOf(checks)) {
      if (!contexts.has(c.context)) { contexts.set(c.context, c); }
    }
    out.push({
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: checks.some(r => r.parameters?.strict_required_status_checks_policy === true),
        required_status_checks: [...contexts.values()],
      },
    });
  }
  return out;
}

export interface HostRuleset { name: string, include: string[], exclude?: string[], active?: boolean }

export function rulesetCoversBranch(r: HostRuleset, branch: string, defaultBranch: string | null): boolean {
  return r.active !== false && rulesetCovers(r.include, branch, defaultBranch) && !rulesetCovers(r.exclude ?? [], branch, defaultBranch);
}

export function hostRulesetOf(name: string, detail: unknown): HostRuleset | null {
  const include = rulesetIncludeOf(detail);
  if (include === null) { return null; }
  const d = detail as { enforcement?: unknown, conditions?: { ref_name?: { exclude?: unknown } } };
  const exclude = d.conditions?.ref_name?.exclude;
  return { name, include, exclude: Array.isArray(exclude) ? exclude.filter((r): r is string => typeof r === 'string') : [], active: d.enforcement === undefined || d.enforcement === 'active' };
}

export function rulesetCoverageNotes(groups: PolicyGroup[], rulesets: HostRuleset[], defaultBranch: string | null): Finding[] {
  const out: Finding[] = [];
  const groupOf = (b: string): PolicyGroup | undefined => groups.find(g => g.branches.includes(b));
  for (const g of groups) {
    for (const b of g.branches) {
      const covering = rulesets.filter(r => rulesetCoversBranch(r, b, defaultBranch)).map(r => r.name);
      if (covering.length > 1) {
        out.push({
          severity: 'info',
          field: `${b}.rulesets`,
          declared: g.name,
          enforced: `${b} is covered by ${covering.length} managed rulesets: ${covering.join(', ')}; GitHub applies the strictest rule of each, so ${b} gets more than the policy of ${g.name}`,
          note: 'apply moves the branch out of the other ruleset; when that is a loosening for the branch it needs --narrow-refs --allow-loosening.',
        });
      }
    }
  }
  const home = defaultBranch === null ? undefined : groupOf(defaultBranch);
  for (const r of rulesets) {
    if (home !== undefined && r.active !== false && r.include.includes('~DEFAULT_BRANCH') && home.name !== r.name) {
      out.push({
        severity: 'info',
        field: `ruleset.${r.name}.default_branch`,
        declared: home.name,
        enforced: `ruleset ${r.name} includes ~DEFAULT_BRANCH, which is ${defaultBranch}, and git_strategy gives ${defaultBranch} the policy of ${home.name}`,
        note: `${defaultBranch} keeps the rules of both. Drop ~DEFAULT_BRANCH from ${r.name} with apply --narrow-refs --allow-loosening.`,
      });
    }
  }
  return out;
}

export function rulesetBody(gs: GitStrategy, branches: string[], rules: Rule[], existing: boolean, name: string = RULESET_NAME): Record<string, unknown> {
  return {
    name,
    target: 'branch',
    enforcement: 'active',
    conditions: { ref_name: { include: [...new Set(branches.map(toRef))], exclude: [] } },
    rules,
    // bypass_actors is intentionally omitted on PATCH so the host keeps whatever
    // is configured. On CREATE, seed org-admin bypass only when policy asks for it.
    ...(existing ? {} : { bypass_actors: gs.policy?.admin_bypass ? [{ actor_type: 'OrganizationAdmin', bypass_mode: 'always' }] : [] }),
  };
}

export function describeRules(rules: Rule[]): string[] {
  return rules.map((r) => {
    if (r.type === 'pull_request') {
      const p = r.parameters as unknown as PullRequestParams;
      return `pull_request  reviews=${p.required_approving_review_count} codeowner=${p.require_code_owner_review} methods=[${p.allowed_merge_methods.join(', ')}]`;
    }
    if (r.type === 'required_status_checks') {
      const checks = statusChecksOf([r]).map(c => c.integration_id === undefined ? c.context : `${c.context}@${c.integration_id}`);
      return `required_status_checks  contexts=[${checks.join(', ')}] strict=${String(r.parameters?.strict_required_status_checks_policy)}`;
    }
    return r.type;
  });
}

// ---------------------------------------------------------------------------
// bypass visibility
// ---------------------------------------------------------------------------

/**
 * Is the ruleset's bypass list readable by the account that asked?
 *
 * GitHub serves `bypass_actors` only to a caller with admin rights on the
 * repository. Everyone else receives the SAME, unchanged ruleset with the key
 * omitted and `current_user_can_bypass: "never"`. Coercing that to `[]` turns
 * "you may not look" into "there is nothing there", and on any machine holding
 * two GitHub accounts it reports a bypass list nobody touched as overnight host
 * drift — exit 1, blocking every caller that gates on it.
 *
 * A PRIVILEGED caller on a ruleset with no bypass actors gets `[]`: a present,
 * empty array. So the discriminator is the SHAPE of the field, never its length.
 * `current_user_can_bypass` is reported verbatim as corroboration rather than
 * branched on, because its enum is GitHub's to extend, not ours to assume.
 */
export function assessBypass(detail: RulesetDetail | null): BypassAssessment {
  const canBypass = typeof detail?.current_user_can_bypass === 'string' ? detail.current_user_can_bypass : null;
  if (detail === null) {
    return {
      known: false,
      reason: 'the ruleset detail could not be read (403, 404, or no network)',
      currentUserCanBypass: null,
    };
  }
  const actors = detail.bypass_actors;
  if (!Array.isArray(actors)) {
    return {
      known: false,
      reason: canBypass === null
        ? 'GitHub omitted `bypass_actors` from the response'
        : `GitHub omitted \`bypass_actors\` — this account is not an admin of the repository (current_user_can_bypass: ${canBypass})`,
      currentUserCanBypass: canBypass,
    };
  }
  return {
    known: true,
    actors,
    hasAdminBypass: actors.some(a => a?.actor_type === 'OrganizationAdmin' || a?.actor_type === 'RepositoryRole'),
  };
}

// ---------------------------------------------------------------------------
// verify
// ---------------------------------------------------------------------------

interface HostReading {
  branch: string
  rulesetRules: Rule[]
  classicStatus: 'configured' | 'not-configured' | 'forbidden'
  classicProtection: unknown | null
}

/** Classic `enforce_admins: false` is the admin bypass of a branch no ruleset governs. */
export function enforceAdminsFinding(branch: string, declaredBypass: boolean, protection: unknown): Finding | null {
  const enabled = (protection as { enforce_admins?: { enabled?: unknown } } | null)?.enforce_admins?.enabled;
  const field = `${branch}.enforce_admins`;
  const declared = `${String(!declaredBypass)} (admin_bypass: ${String(declaredBypass)})`;
  if (typeof enabled !== 'boolean') {
    return {
      severity: 'info',
      unknown: true,
      field,
      declared,
      enforced: 'UNKNOWN — classic protection is configured but `enforce_admins` was not served',
      note: 'Not counted as drift: absence of data is not data.',
    };
  }
  if (enabled !== declaredBypass) { return null; }
  return { severity: 'drift', field, declared, enforced: String(enabled) };
}

/**
 * Move every drift whose field is listed in `policy.accepted_divergences` to
 * `accepted`, and append an `info` finding for each STALE entry (one that no
 * longer matches any drift) so the list cannot silently accumulate dead
 * exceptions. Mutates `findings`; returns the accepted entries keyed by field.
 */
export function classifyAccepted(findings: Finding[], accepted: AcceptedDivergence[]): Map<string, AcceptedDivergence> {
  const acceptedByField = new Map(accepted.filter(a => a?.field).map(a => [a.field, a]));
  for (const f of findings) {
    if (f.severity === 'drift' && acceptedByField.has(f.field)) { f.severity = 'accepted'; }
  }
  const matched = new Set(findings.filter(f => f.severity === 'accepted').map(f => f.field));
  // A field whose host side could not be READ cannot prove its acceptance stale.
  const undeterminable = new Set(findings.filter(f => f.unknown === true).map(f => f.field));
  for (const a of acceptedByField.keys()) {
    if (!matched.has(a) && !undeterminable.has(a)) {
      findings.push({
        severity: 'info',
        field: a,
        declared: 'accepted divergence (policy.accepted_divergences)',
        enforced: 'no matching drift — STALE entry, remove it from the yaml',
      });
    }
  }
  return acceptedByField;
}

export interface PolicyHost {
  read: (path: string, args?: string[]) => unknown | null
  classic: (path: string) => number
  send: (method: string, path: string, body: unknown, args?: string[]) => { ok: boolean, error: string }
  codeowners: boolean
  evidence: EvidenceContract | null
}

let sendCount = 0;

function ghSend(method: string, path: string, body: unknown, args: string[] = []): { ok: boolean, error: string } {
  const tmp = join(tmpdir(), `git-policy-${process.pid}-${sendCount++}.json`);
  writeFileSync(tmp, JSON.stringify(body));
  const p = Bun.spawnSync(['gh', 'api', '-X', method, path, ...args, '--input', tmp], { stdout: 'pipe', stderr: 'pipe' });
  return { ok: p.exitCode === 0, error: p.stderr.toString().trim() };
}

function liveHost(): PolicyHost {
  return { read: (path, args) => gh(path, args), classic: ghExitCode, send: ghSend, codeowners: hasCodeowners(), evidence: readEvidence() };
}

function readHost(host: PolicyHost, slug: string, branch: string): HostReading {
  const rules = (host.read(`repos/${slug}/rules/branches/${branch}`) as Rule[] | null) ?? [];
  const code = host.classic(`repos/${slug}/branches/${branch}/protection`);
  const classicStatus = code === 0 ? 'configured' : code === 1 ? 'not-configured' : 'forbidden';
  const classicProtection = classicStatus === 'configured' ? host.read(`repos/${slug}/branches/${branch}/protection`) : null;
  return { branch, rulesetRules: rules, classicStatus, classicProtection };
}

export function verify(gs: GitStrategy, slug: string, stamp: boolean, host: PolicyHost = liveHost()): number {
  // Preflight: no host reading means no finding, not a drift. Exit 0 with a loud
  // warning so a caller (a hook, a repo check) never blocks on a machine that is
  // offline, unauthenticated, or missing `gh` — absence of data is not parity.
  const repo = host.read(`repos/${slug}`) as RepoSettingsPatch | null;
  if (repo === null) {
    log.warn(`Cannot reach ${slug} via \`gh api\` (no gh binary, no auth, or no network).`);
    log.dim('Parity NOT verified — skipping. Run `bun run git:policy verify` from a connected, authenticated shell.');
    return 0;
  }

  const groups = policyGroups(gs);
  const branches = protectedBranches(gs);
  const codeowners = host.codeowners;
  const findings: Finding[] = [];
  const accepted = gs.policy?.accepted_divergences ?? [];
  const contexts = requiredCheckContexts(host.evidence);
  const judgeApp = branches.some(b => statusChecksManaged(branchStrategy(gs, b))) ? judgeAppId(p => host.read(p), slug) : null;
  const variablesFinding = judgeVariablesFinding(judgeVariablesSet(p => host.read(p), slug));
  if (variablesFinding !== null) { findings.push(variablesFinding); }
  const pushModeFinding = (field: string, declared: string[], enforced: string[], unknown: string[]): void => {
    if (declared.length > 0) {
      findings.push({ severity: 'drift', field, declared: declared.join(', '), enforced: enforced.join(', ') });
    }
    else if (unknown.length > 0) {
      findings.push({ severity: 'info', unknown: true, field, declared: 'merge_mode settings', enforced: `UNKNOWN — not served to this account: ${unknown.join(', ')}` });
    }
  };

  console.log(pc.bold('\nGit Policy Parity Report'));
  console.log('='.repeat(50));
  console.log(`Repository:  ${slug}`);
  console.log(`Strategy:    ${gs.strategy}`);
  console.log(`Protected:   ${branches.join(', ')}`);
  console.log(`CODEOWNERS:  ${codeowners ? 'present' : 'absent'}`);
  console.log('');

  for (const branch of branches) {
    const bg = branchStrategy(gs, branch);
    const declaredPush = directPushPolicy(bg);
    const pushOpen = directPushOpen(declaredPush);
    const checksManaged = statusChecksManaged(bg);
    const onChecks = mergesOnChecks(bg);
    const modeParams = pullRequestModeParams(bg);
    const reviewsFollowMode = mergeModeDeclared(bg) && onChecks;
    const reading = readHost(host, slug, branch);
    const pr = reading.rulesetRules.find(r => r.type === 'pull_request');
    const p = (pr?.parameters ?? {}) as Partial<PullRequestParams>;

    console.log(pc.bold(`Branch ${branch}`));
    if (reading.rulesetRules.length === 0) {
      console.log('  no ruleset rules apply');
    }
    else {
      console.log(`  rules: ${reading.rulesetRules.map(r => r.type).join(', ')}`);
    }
    if (reading.classicStatus === 'configured') {
      console.log(`  ${pc.yellow('classic branch protection ALSO configured')} — two mechanisms union on this branch`);
      const adminsFinding = enforceAdminsFinding(branch, bg.policy?.admin_bypass === true, reading.classicProtection);
      if (adminsFinding !== null) { findings.push(adminsFinding); }
    }

    // --- direct push ---
    const enforcedBlocked = pr !== undefined;
    if (pushOpen && enforcedBlocked) {
      findings.push({
        severity: 'drift',
        field: `${branch}.direct_push_to_protected`,
        declared: declaredPush,
        enforced: 'blocked (a pull_request rule covers this branch)',
        note: 'Bypass actors still get through; everyone else does not.',
      });
    }
    if (!pushOpen && !enforcedBlocked) {
      findings.push({
        severity: 'drift',
        field: `${branch}.direct_push_to_protected`,
        declared: declaredPush,
        enforced: 'open (no pull_request rule)',
      });
    }

    // --- reviews ---
    const declaredReviews = bg.policy?.require_pr_reviews;
    const enforcedReviews = pr ? (p.required_approving_review_count ?? 0) : null;
    if (!reviewsFollowMode && declaredReviews !== null && declaredReviews !== undefined && enforcedReviews !== null && declaredReviews !== enforcedReviews) {
      findings.push({
        severity: 'drift',
        field: `${branch}.require_pr_reviews`,
        declared: String(declaredReviews),
        enforced: String(enforcedReviews),
      });
    }

    // --- code owner review, the unsatisfiable-requirement trap ---
    if (p.require_code_owner_review === true && !codeowners) {
      findings.push({
        severity: 'drift',
        field: `${branch}.require_code_owner_review`,
        declared: 'n/a (derived from CODEOWNERS, which is absent)',
        enforced: 'true',
        note: 'No CODEOWNERS file exists, so nobody outside the bypass list can ever satisfy this. Either add the file or turn the flag off.',
      });
    }

    // --- merge methods ---
    const wantMethods = allowedMergeMethods(gs);
    const gotMethods = p.allowed_merge_methods;
    if (pr && gotMethods && wantMethods) {
      const same = wantMethods.length === gotMethods.length && wantMethods.every(m => gotMethods.includes(m));
      if (!same) {
        findings.push({
          severity: 'drift',
          field: `${branch}.allowed_merge_methods`,
          declared: `${wantMethods.join(', ')} (from feature_merge: ${gs.decisions.feature_merge})`,
          enforced: gotMethods.join(', '),
        });
      }
    }

    const modeDeclared: string[] = [];
    const modeEnforced: string[] = [];
    const modeUnknown: string[] = [];
    if (checksManaged) {
      if (typeof repo.allow_auto_merge !== 'boolean') { modeUnknown.push('allow_auto_merge'); }
      else if (!repo.allow_auto_merge) {
        modeDeclared.push('allow_auto_merge true');
        modeEnforced.push('allow_auto_merge false');
      }
    }
    if (pr && onChecks) {
      const gotApprovals = p.required_approving_review_count ?? 0;
      if (gotApprovals !== modeParams.required_approving_review_count) {
        modeDeclared.push(`approvals ${modeParams.required_approving_review_count}`);
        modeEnforced.push(`approvals ${gotApprovals}`);
      }
      const gotLastPush = p.require_last_push_approval === true;
      if (gotLastPush !== modeParams.require_last_push_approval) {
        modeDeclared.push(`require_last_push_approval ${modeParams.require_last_push_approval}`);
        modeEnforced.push(`require_last_push_approval ${gotLastPush}`);
      }
    }
    pushModeFinding(`${branch}.merge_mode`, modeDeclared.length > 0 ? [...modeDeclared, `(merge_mode: ${mergeMode(bg)})`] : [], modeEnforced, modeUnknown);

    if (checksManaged) {
      const finding = requiredChecksFinding(branch, contexts, statusChecksOf(reading.rulesetRules), judgeApp);
      if (finding !== null) { findings.push(finding); }
    }

    // --- force-push / deletion guards ---
    for (const t of ['non_fast_forward', 'deletion'] as const) {
      if (!reading.rulesetRules.some(r => r.type === t)) {
        findings.push({
          severity: 'info',
          field: `${branch}.${t}`,
          declared: 'expected (every strategy protects against this)',
          enforced: 'absent',
        });
      }
    }
    console.log('');
  }

  const wantRepoMethods = allowedMergeMethods(gs);
  if (wantRepoMethods) {
    const flags = [['merge', 'allow_merge_commit'], ['squash', 'allow_squash_merge'], ['rebase', 'allow_rebase_merge']] as const;
    const wrong = flags.filter(([m, k]) => typeof repo[k] === 'boolean' && repo[k] !== wantRepoMethods.includes(m));
    pushModeFinding(
      'repo.allowed_merge_methods',
      wrong.length > 0 ? flags.map(([m, k]) => `${k} ${wantRepoMethods.includes(m)}`).concat(`(from feature_merge: ${gs.decisions.feature_merge})`) : [],
      flags.map(([, k]) => `${k} ${typeof repo[k] === 'boolean' ? String(repo[k]) : 'UNKNOWN'}`),
      flags.filter(([, k]) => typeof repo[k] !== 'boolean').map(([, k]) => k),
    );
  }

  // --- admin bypass ---
  const rs = (host.read(`repos/${slug}/rulesets`) as { id: number, name: string }[] | null) ?? [];
  const details = new Map<number, unknown>();
  const detailOf = (id: number): unknown => {
    if (!details.has(id)) { details.set(id, host.read(`repos/${slug}/rulesets/${id}`)); }
    return details.get(id) ?? null;
  };
  const target = rs.find(r => r.name === RULESET_NAME) ?? rs[0];
  if (target) {
    const detail = detailOf(target.id) as RulesetDetail | null;
    const bypass = assessBypass(detail);
    const hostInclude = target.name === RULESET_NAME ? rulesetIncludeOf(detail) : null;
    const coverage = hostInclude ? refCoverageFinding(planRefInclude(branches, hostInclude, false)) : null;
    if (coverage) { findings.push(coverage); }
    const declaredBypass = gs.policy?.admin_bypass === true;
    console.log(pc.bold(`Ruleset ${target.name} (id ${target.id})`));
    if (bypass.known) {
      console.log(`  bypass_actors: ${bypass.actors.length === 0 ? 'none' : bypass.actors.map(a => `${a.actor_type}/${a.bypass_mode}`).join(', ')}`);
      if (declaredBypass !== bypass.hasAdminBypass) {
        findings.push({
          severity: 'drift',
          field: 'admin_bypass',
          declared: String(declaredBypass),
          enforced: String(bypass.hasAdminBypass),
        });
      }
    }
    else {
      // The ruleset did not change; the READER did. Report who is asking and
      // how to ask as someone who can see the answer — then get out of the way.
      const me = host.read('user') as { login?: string } | null;
      const who = typeof me?.login === 'string' ? me.login : null;
      console.log(`  bypass_actors: ${pc.yellow('UNKNOWN')} — ${bypass.reason}`);
      console.log(pc.dim(`  active gh account: ${who ?? 'could not be resolved'}`));
      console.log(pc.dim('  To read it: `gh auth switch --user <repo-admin>` (or `gh auth login`), then re-run verify.'));
      findings.push({
        severity: 'info',
        unknown: true,
        field: 'admin_bypass',
        declared: String(declaredBypass),
        enforced: `UNKNOWN — ${bypass.reason}`,
        note: `Active gh account: ${who ?? 'unresolved'}. Not counted as drift: absence of data is not data.`,
      });
    }
    console.log('');
  }

  // --- the Actions approval switch, reported from the EDD rollout on (corrections 17) ---
  const managed = rs.filter(r => isManagedRuleset(r?.name)).flatMap((r) => {
    const read = hostRulesetOf(r.name, detailOf(r.id));
    return read === null ? [] : [read];
  });
  const defaultBranch = (repo as { default_branch?: unknown }).default_branch;
  findings.push(...rulesetCoverageNotes(groups, managed, typeof defaultBranch === 'string' ? defaultBranch : null));
  findings.push(...mapLoosening(gs).map(mapLooseningFinding));

  const actionsFinding = actionsApprovalFinding(groups.find(g => mergesOnChecks(g.gs))?.gs ?? gs, host.read(`repos/${slug}/actions/permissions/workflow`) as ActionsWorkflowPermissions | null);
  if (actionsFinding) { findings.push(actionsFinding); }
  const visibility = (repo as { visibility?: unknown }).visibility;
  const prtFinding = pullRequestTargetFinding(pullRequestTargetVerdict(visibility, visibility === 'public' ? readActionsPolicies((p, a) => host.read(p, a), slug) : null), host.evidence !== null);
  if (prtFinding) { findings.push(prtFinding); }

  // --- accepted divergences: declared drift the project has formally signed off ---
  const acceptedByField = classifyAccepted(findings, accepted);
  softenUndeclared(gs, findings);

  // --- report ---
  const drifts = findings.filter(f => f.severity === 'drift');
  const accepts = findings.filter(f => f.severity === 'accepted');
  const infos = findings.filter(f => f.severity === 'info');

  console.log(pc.bold(`DRIFT (${drifts.length}):`));
  if (drifts.length === 0) { console.log('  <none>'); }
  for (const f of drifts) {
    console.log(`  ${pc.red('✖')} ${f.field}`);
    console.log(`      declared: ${f.declared}`);
    console.log(`      enforced: ${f.enforced}`);
    if (f.note) { console.log(pc.dim(`      ${f.note}`)); }
  }
  if (accepts.length > 0) {
    console.log(`\n${pc.bold(`ACCEPTED (${accepts.length}):`)}`);
    for (const f of accepts) {
      const entry = acceptedByField.get(f.field);
      console.log(`  ${pc.green('✔')} ${f.field}  declared ${f.declared} / enforced ${f.enforced}`);
      if (entry?.reason) { console.log(pc.dim(`      ${String(entry.reason).trim().replace(/\s+/g, ' ')}`)); }
    }
  }
  if (infos.length > 0) {
    console.log(`\n${pc.bold(`NOTES (${infos.length}):`)}`);
    for (const f of infos) {
      console.log(`  ${pc.yellow('▲')} ${f.field}: ${f.enforced}`);
      if (f.note) { console.log(pc.dim(`      ${f.note}`)); }
    }
  }

  console.log('');
  if (drifts.length > 0 && verifyExitCode(drifts.length, gs.meta?.strategy_source) === 0) {
    log.warn('Declared policy does not match the host, and nobody has chosen it yet (git_strategy.meta.strategy_source: inherited).');
    log.dim('These are warnings until the strategy is chosen: ask your AI agent to "set up our git strategy" (git-flow-master Strategy Setup).');
    log.dim('From then on verify blocks on drift.');
    return 0;
  }
  if (drifts.length > 0) {
    log.warn('Declared policy does not match the host.');
    log.dim('Fix the host:  bun run git:policy apply --yes');
    log.dim('Fix the yaml:  edit .agents/project.yaml -> git_strategy.policy, then re-run verify');
    log.dim('Accept it:     add the finding\'s field to git_strategy.policy.accepted_divergences with a reason');
    return 1;
  }

  const source = accepts.length > 0 ? 'accepted' : 'verified';
  if (accepts.length > 0) { log.ok('Declared policy matches the host, modulo formally accepted divergences.'); }
  else { log.ok('Declared policy matches the host.'); }
  if (stamp) { stampVerified(source); }
  else { log.dim(`Re-run with --stamp to record meta.policy_verified / policy_source: ${source}`); }
  return 0;
}

/** Append-only edit of the two meta fields. Never rewrites anything else. */
function stampVerified(source: 'verified' | 'accepted'): void {
  const today = new Date().toISOString().slice(0, 10);
  const verifiedRe = /^(\s*)policy_verified:\s*\S+/m;
  const sourceRe = /^(\s*)policy_source:\s*\S+/m;
  let text = readFileSync(PROJECT_YAML, 'utf8');

  // Absent fields and already-correct fields both produce an unchanged file, so
  // test for presence FIRST. Reporting "could not stamp" on an already-stamped
  // file trains the reader to ignore the warning.
  if (!verifiedRe.test(text) || !sourceRe.test(text)) {
    log.warn('meta.policy_verified / meta.policy_source not found in git_strategy.meta — nothing stamped.');
    return;
  }

  const before = text;
  text = text.replace(verifiedRe, `$1policy_verified: ${today}`);
  text = text.replace(sourceRe, `$1policy_source: ${source}`);
  if (text === before) {
    log.ok(`Already stamped: policy_verified: ${today}, policy_source: ${source}`);
    return;
  }
  writeFileSync(PROJECT_YAML, text);
  log.ok(`Stamped meta.policy_verified: ${today}, meta.policy_source: ${source}`);
}

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

/**
 * A change LOOSENS protection when it removes a guard or lowers the review bar.
 * `apply` refuses those by default: a tool that can silently open `main` is a
 * worse problem than the drift it fixes.
 */
export function detectLoosening(current: Rule[], next: Rule[], slug: string, branch: string): string[] {
  const out: string[] = [];
  for (const t of ['deletion', 'non_fast_forward', 'required_signatures'] as const) {
    if (current.some(r => r.type === t) && !next.some(r => r.type === t)) {
      out.push(`${branch}: removes the \`${t}\` guard`);
    }
  }
  const curPr = current.find(r => r.type === 'pull_request');
  const nextPr = next.find(r => r.type === 'pull_request');
  if (curPr && !nextPr) { out.push(`${branch}: removes the pull-request requirement entirely (direct pushes become possible)`); }
  if (curPr && nextPr) {
    const c = (curPr.parameters ?? {}) as Partial<PullRequestParams>;
    const n = (nextPr.parameters ?? {}) as Partial<PullRequestParams>;
    const cr = c.required_approving_review_count ?? 0;
    const nr = n.required_approving_review_count ?? 0;
    if (nr < cr) { out.push(`${branch}: lowers required approvals ${cr} -> ${nr}`); }
    if (c.require_code_owner_review && !n.require_code_owner_review) {
      out.push(`${branch}: turns off require_code_owner_review`);
    }
    if (c.require_last_push_approval && !n.require_last_push_approval) {
      out.push(`${branch}: turns off require_last_push_approval`);
    }
    const cm = c.allowed_merge_methods ?? [];
    const nm = n.allowed_merge_methods ?? [];
    const widened = nm.filter(m => cm.length > 0 && !cm.includes(m));
    if (widened.length > 0) {
      out.push(`${branch}: permits merge method(s) the host currently forbids: ${widened.join(', ')}`);
    }
  }
  const curHasChecks = current.some(r => r.type === 'required_status_checks');
  const nextHasChecks = next.some(r => r.type === 'required_status_checks');
  if (curHasChecks && !nextHasChecks) {
    out.push(`${branch}: removes the required_status_checks rule (merges stop waiting on any check)`);
  }
  if (curHasChecks && nextHasChecks) {
    const nextContexts = new Set(statusChecksOf(next).map(c => c.context));
    const dropped = [...new Set(statusChecksOf(current).map(c => c.context))].filter(c => !nextContexts.has(c));
    if (dropped.length > 0) { out.push(`${branch}: stops requiring status check(s): ${dropped.join(', ')}`); }
    const strict = (rules: Rule[]): boolean => rules.some(r => r.type === 'required_status_checks' && r.parameters?.strict_required_status_checks_policy === true);
    if (strict(current) && !strict(next)) { out.push(`${branch}: turns off strict_required_status_checks_policy`); }
  }
  void slug;
  return out;
}

interface GroupWrite {
  group: PolicyGroup
  existing: { id: number, name: string } | null
  current: Rule[]
  refs: RefPlan
  moved: string[]
  rules: Rule[]
}

export function apply(gs: GitStrategy, slug: string, write: boolean, allowLoosening: boolean, narrowRefs: boolean, host: PolicyHost = liveHost()): number {
  // Unlike verify, an unreachable host here is FATAL: apply derives its payload
  // from the host's current rules, and an empty reading would masquerade as
  // "no ruleset exists" and produce a CREATE payload that drops every host rule.
  const repo = host.read(`repos/${slug}`) as (RepoSettingsPatch & { default_branch?: unknown }) | null;
  if (repo === null) {
    log.err(`Cannot reach ${slug} via \`gh api\` (no gh binary, no auth, or no network). Refusing to derive a ruleset from an empty host reading.`);
    return 1;
  }
  const defaultBranch = typeof repo.default_branch === 'string' ? repo.default_branch : null;
  const policyStep = actionsPolicyStep((repo as { visibility?: unknown }).visibility, host.evidence, () => readActionsPolicies((p, a) => host.read(p, a), slug));

  const groups = policyGroups(gs);
  const effs = groups.map(g => effectiveForApply(g.gs));
  if (effs.some((e, i) => e !== groups[i]?.gs)) {
    log.info('merge_mode is not declared, so apply derives as manual: no auto-merge, no managed required checks, approvals from require_pr_reviews. To opt in, declare git_strategy.policy.merge_mode.');
  }

  const contexts = requiredCheckContexts(host.evidence);
  let integrationId: number | null = null;
  let eddIntegrationId: number | null = null;
  if (effs.some(e => statusChecksManaged(e))) {
    const app = applyJudgeApp(p => host.read(p), slug);
    if ('problem' in app) {
      log.err(app.problem);
      return 1;
    }
    const judgeApp = app.id;
    log.info(judgeApp === null ? noJudgeAppNote() : `judge's GitHub App id: ${judgeApp}, from ${app.source}`);
    const guard = evidenceGuard(gs, contexts, p => host.read(p), slug, judgeApp);
    if (guard.error !== null) {
      // The policy is what lets edd/evidence report at all, so it is created even when the ruleset waits for that report.
      if (policyStep.action === 'create') {
        reportActionsPolicy(policyStep);
        if (sendActionsPolicy(slug, write, host) !== 0) { return 1; }
      }
      log.err(guard.error);
      return 1;
    }
    integrationId = guard.integrationId;
    eddIntegrationId = judgeApp;
  }

  const branches = protectedBranches(gs);
  const codeowners = host.codeowners;

  const rs = (host.read(`repos/${slug}/rulesets`) as { id: number, name: string }[] | null) ?? [];
  const productionRuleset = rs.find(r => r.name === RULESET_NAME) ?? null;
  const productionDetail = productionRuleset ? host.read(`repos/${slug}/rulesets/${productionRuleset.id}`) as { rules?: Rule[] } | null : null;

  const writes: GroupWrite[] = [];
  for (const [i, group] of groups.entries()) {
    const existing = rs.find(r => r.name === group.name) ?? null;
    // Seed from whatever the ruleset already holds so unmanaged rules survive; a new group starts from the production ruleset its branches leave.
    const currentRuleset = existing
      ? (existing === productionRuleset ? productionDetail : host.read(`repos/${slug}/rulesets/${existing.id}`) as { rules?: Rule[] } | null)
      : productionDetail;
    const hostInclude = existing ? rulesetIncludeOf(currentRuleset) : [];
    if (hostInclude === null) {
      log.err(`Cannot read the branch list (conditions.ref_name.include) of ruleset ${group.name} (id ${existing?.id}). Refusing to write a list that could drop a ref the host protects.`);
      return 1;
    }
    const elsewhere = branches.filter(b => !group.branches.includes(b)).map(toRef);
    const moved = hostInclude.filter(r => elsewhere.includes(r));
    const refs = planRefInclude(group.branches, hostInclude.filter(r => !moved.includes(r)), narrowRefs);
    const rules = buildRules(effs[i], codeowners, currentRuleset?.rules ?? [], contexts, integrationId, eddIntegrationId);
    writes.push({ group, existing, current: existing ? currentRuleset?.rules ?? [] : [], refs, moved, rules });
  }
  const repoPatch: RepoSettingsPatch = Object.assign({}, ...writes.map((w, i) => repoSettingsPatch(effs[i], w.rules)));

  const stale = rs.filter(r => isManagedRuleset(r?.name) && !groups.some(g => g.name === r.name)).map((r) => {
    const detail = host.read(`repos/${slug}/rulesets/${r.id}`) as { rules?: Rule[] } | null;
    const read = hostRulesetOf(r.name, detail);
    return { ruleset: r, include: read?.include ?? [], covers: read ?? { name: r.name, include: [], active: false }, rules: detail?.rules ?? [] };
  });

  console.log(pc.bold('\nGit Policy Apply'));
  console.log('='.repeat(50));
  console.log(`Repository:  ${slug}`);
  console.log(`Strategy:    ${gs.strategy}`);
  for (const w of writes) {
    console.log(`Ruleset:     ${w.existing ? `${w.group.name} (id ${w.existing.id}) — UPDATE` : `${w.group.name} — CREATE`}`);
    console.log(`Branches:    ${w.group.branches.join(', ')}`);
    console.log(`Ruleset refs: ${w.refs.include.join(', ')}`);
    if (w.refs.carried.length > 0) { console.log(`  kept from the host ruleset (git_strategy.protected does not list them): ${w.refs.carried.join(', ')}`); }
    if (w.refs.dropped.length > 0) { console.log(`  dropped (--narrow-refs): ${w.refs.dropped.join(', ')}`); }
    if (w.moved.length > 0) { console.log(`  moved to the ruleset of their own policy group: ${w.moved.join(', ')}`); }
    console.log(`CODEOWNERS:  ${codeowners ? 'present -> require_code_owner_review: true' : 'absent -> require_code_owner_review: false'}`);
    console.log('');
    console.log(pc.bold('Rules to write:'));
    for (const line of describeRules(w.rules)) { console.log(`  ${line}`); }
    console.log('');
  }
  for (const s of stale) {
    console.log(`Kept, no group names it: ${s.ruleset.name} (id ${s.ruleset.id}), covers ${s.include.join(', ') || 'no readable ref'}. apply never deletes a ruleset; a repository admin removes it on the host once nothing needs it.`);
    console.log('');
  }
  console.log(pc.bold('Repo settings patch:'));
  console.log(Object.keys(repoPatch).length === 0 ? '  <none>' : `  ${JSON.stringify(repoPatch)}`);
  console.log('');
  const actionsPatch = effs.map(e => actionsSettingsPatch(e)).find(p => p !== null) ?? null;
  const actionsHost = actionsPatch ? host.read(`repos/${slug}/actions/permissions/workflow`) as ActionsWorkflowPermissions | null : null;
  const actionsWrite = actionsPatch !== null && actionsHost?.can_approve_pull_request_reviews === true;
  console.log(pc.bold('Actions settings patch:'));
  if (!actionsPatch) { console.log('  <none>'); }
  else if (actionsHost === null) { console.log('  UNKNOWN — actions/permissions/workflow is not readable by this account; not written'); }
  else { console.log(actionsWrite ? `  ${JSON.stringify(actionsPatch)}` : '  <none> (can_approve_pull_request_reviews is already false)'); }
  console.log('');
  reportActionsPolicy(policyStep);

  // Loosening check against every branch currently covered: the rules after apply are the strictest of every managed ruleset that still covers the branch.
  const after = [
    ...writes.map(w => ({ covers: { name: w.group.name, include: w.refs.include }, rules: w.rules })),
    ...stale.map(s => ({ covers: s.covers, rules: s.rules })),
  ];
  const loosenings: string[] = [];
  const looseBranches = new Set<string>();
  for (const b of branches) {
    const current = host.read(`repos/${slug}/rules/branches/${b}`);
    if (!Array.isArray(current)) {
      log.err(`Cannot read the rules that apply to ${b} (repos/${slug}/rules/branches/${b}). Refusing to write without the reading the loosening check compares against.`);
      return 1;
    }
    const found = detectLoosening(current as Rule[], strictestRules(after.filter(a => rulesetCoversBranch(a.covers, b, defaultBranch)).map(a => a.rules)), slug, b);
    if (found.length > 0) { looseBranches.add(b); }
    loosenings.push(...found);
  }
  const looseMoves = writes.flatMap(w => w.moved
    .filter(r => branches.some(b => toRef(b) === r && looseBranches.has(b)))
    .map(r => `ruleset ${w.group.name}: stops covering ${r}, which moves to the lighter ruleset of its own policy group (a narrowing)`));
  loosenings.push(...looseMoves);
  for (const w of writes) {
    const carried = w.refs.include.filter(r => !branches.some(b => toRef(b) === r));
    if (w.existing && carried.length > 0) {
      loosenings.push(...detectLoosening(w.current, w.rules, slug, `ruleset ${w.group.name} on ${carried.join(', ')}`));
    }
    loosenings.push(...refLoosening(w.refs, w.group.name));
  }
  loosenings.push(...mergeMethodWidening(repoPatch, repo));

  if (loosenings.length > 0) {
    log.warn('This would LOOSEN protection:');
    for (const l of loosenings) { console.log(`    ${pc.red('-')} ${l}`); }
    if (looseMoves.length > 0 && !narrowRefs) {
      console.log('');
      log.err('Refusing to narrow a ruleset off a branch that moves to a lighter policy. Re-run with --narrow-refs --allow-loosening if this is intended.');
      return 1;
    }
    if (!allowLoosening) {
      console.log('');
      log.err('Refusing to loosen protection. Re-run with --allow-loosening if this is intended.');
      return 1;
    }
    console.log(pc.dim('  --allow-loosening given; proceeding.'));
    console.log('');
  }

  const ordered = [...writes].sort((a, b) => Number(a.moved.length + a.refs.dropped.length > 0) - Number(b.moved.length + b.refs.dropped.length > 0));
  const bodies = ordered.map(w => ({ w, body: rulesetBody(gs, w.refs.include, w.rules, w.existing !== null, w.group.name) }));

  if (!write) {
    for (const { w, body } of bodies) {
      console.log(pc.bold(bodies.length === 1 ? 'Payload (dry run — nothing sent):' : `Payload for ${w.group.name} (dry run — nothing sent):`));
      console.log(JSON.stringify(body, null, 2));
      console.log('');
    }
    if (policyStep.action === 'create') { sendActionsPolicy(slug, false, host); }
    log.info('Dry run. Re-run with --yes to write it.');
    return 0;
  }

  if (policyStep.action === 'create' && sendActionsPolicy(slug, true, host) !== 0) {
    log.err(`No ruleset written: it would require ${EDD_CHECK}, which cannot run on pull_request_target without this policy, so every pull request would wait on a check that never reports. Fix the policy and re-run apply --yes.`);
    return 1;
  }

  for (const { w, body } of bodies) {
    const path = w.existing ? `repos/${slug}/rulesets/${w.existing.id}` : `repos/${slug}/rulesets`;
    // GitHub's "Update a repository ruleset" is PUT, not PATCH — PATCH returns 404.
    const method = w.existing ? 'PUT' : 'POST';
    const sent = host.send(method, path, body);
    if (!sent.ok) {
      log.err(`${method} ${path} failed:`);
      console.log(sent.error);
      return 1;
    }
    log.ok(`${method} ${path} succeeded.`);
  }
  if (Object.keys(repoPatch).length > 0) {
    const sent = host.send('PATCH', `repos/${slug}`, repoPatch);
    if (!sent.ok) {
      log.err(`PATCH repos/${slug} failed:`);
      console.log(sent.error);
      return 1;
    }
    log.ok(`PATCH repos/${slug} succeeded.`);
  }
  if (actionsWrite) {
    const payload = {
      ...(typeof actionsHost?.default_workflow_permissions === 'string' ? { default_workflow_permissions: actionsHost.default_workflow_permissions } : {}),
      ...actionsPatch,
    };
    const sent = host.send('PUT', `repos/${slug}/actions/permissions/workflow`, payload);
    if (!sent.ok) {
      log.err(`PUT repos/${slug}/actions/permissions/workflow failed (a 409 means the organization locks this setting):`);
      console.log(sent.error);
      return 1;
    }
    log.ok(`PUT repos/${slug}/actions/permissions/workflow succeeded.`);
  }
  log.dim('Re-run `bun run git:policy verify --stamp` to record the reconciliation.');
  return 0;
}

function reportActionsPolicy(step: ActionsPolicyStep): void {
  console.log(pc.bold(`Actions policy (pull_request_target for ${EVIDENCE_WORKFLOW}):`));
  if (step.action === 'create') { console.log(`  CREATE ${EVIDENCE_ACTIONS_POLICY.name}: ${step.reason}`); }
  else if (step.action === 'unknown') { log.warn(`  not created: ${step.reason} (a 403 or 404 means this account or plan cannot read Actions policies)`); }
  else if (step.action === 'blocked' && step.nameTaken) { log.warn(`  not created: ${step.reason}; an admin fixes that policy to cover ${EVIDENCE_WORKFLOW} with pull_request_target, or renames it (Settings > Actions > Policies)`); }
  else if (step.action === 'blocked' && step.paused) { log.warn(`  not created: ${step.reason}; an admin enables it in Settings > Actions > Policies, apply never re-creates or re-enables a policy an admin paused`); }
  else if (step.action === 'blocked') { log.warn(`  not created: ${step.reason}; apply never edits or deletes an existing policy, a repository admin adds the event to it`); }
  else { console.log(`  <none>: ${step.reason}`); }
  console.log('');
}

function sendActionsPolicy(slug: string, write: boolean, host: PolicyHost): number {
  const path = `repos/${slug}/actions/policies`;
  if (!write) {
    console.log(pc.bold(`Actions policy payload (dry run — nothing sent): POST ${path}`));
    console.log(JSON.stringify(EVIDENCE_ACTIONS_POLICY, null, 2));
    console.log('');
    return 0;
  }
  const sent = host.send('POST', path, EVIDENCE_ACTIONS_POLICY, ACTIONS_POLICY_API);
  if (!sent.ok) {
    log.err(`POST ${path} failed (a 403 or 404 means this account or plan cannot write Actions policies):`);
    console.log(sent.error);
    return 1;
  }
  log.ok(`POST ${path} succeeded.`);
  return 0;
}

export function headChecksVerdict(contexts: string[], checkRunsBody: unknown, judgeApp: number | null = null): { green: string[], notGreen: string[] } {
  const runs = (checkRunsBody as { check_runs?: unknown } | null)?.check_runs;
  const list = (Array.isArray(runs) ? runs : []) as (CheckRun & { conclusion?: string | null, status?: string })[];
  const green: string[] = [];
  const notGreen: string[] = [];
  for (const c of [...new Set(contexts)]) {
    const latest = list.filter(r => r?.name === c && (c === EDD_CHECK ? eddFromJudge(r, judgeApp) : r?.app?.slug === 'github-actions')).sort((a, b) => runStartedAt(b) - runStartedAt(a))[0];
    if (latest?.conclusion === 'success') { green.push(c); }
    else { notGreen.push(`${c} (${latest ? latest.conclusion ?? latest.status ?? 'pending' : 'never ran'})`); }
  }
  return { green, notGreen };
}

export function approvedFromReviews(reviews: unknown, sha: string): boolean {
  if (!Array.isArray(reviews)) { return false; }
  const latest = new Map<string, { state: string, commit: unknown }>();
  for (const r of reviews as { user?: { login?: unknown }, state?: unknown, commit_id?: unknown }[]) {
    if (typeof r?.user?.login === 'string' && typeof r.state === 'string' && r.state !== 'COMMENTED') { latest.set(r.user.login, { state: r.state, commit: r.commit_id }); }
  }
  const last = [...latest.values()];
  return last.some(r => r.state === 'APPROVED' && r.commit === sha) && !last.some(r => r.state === 'CHANGES_REQUESTED');
}

export function hostRequiresApproval(rules: unknown): boolean {
  return Array.isArray(rules) && (rules as Rule[]).some((r) => {
    const p = r?.type === 'pull_request' ? r.parameters as { required_approving_review_count?: unknown, require_last_push_approval?: unknown } | undefined : undefined;
    return typeof p?.required_approving_review_count === 'number' && p.required_approving_review_count >= 1 && p.require_last_push_approval === true;
  });
}

export function baseStrategy(projectYaml: string | null): GitStrategy | null {
  if (projectYaml === null) { return null; }
  let doc: unknown;
  try { doc = parseYaml(projectYaml); }
  catch { return null; }
  const gs = (doc as { git_strategy?: unknown } | null)?.git_strategy;
  if (gs === undefined || gs === null) { return INHERITED_DEFAULT_STRATEGY; }
  return typeof gs === 'object' && !Array.isArray(gs) ? gs as GitStrategy : null;
}

export interface MergeInputs {
  base: string
  sha: string
  guard: { ok: boolean, reason: string }
  mode: string
  verdict: { green: string[], notGreen: string[] } | null
  approved: boolean
  hostApproves: boolean
}

export function mergeDecision(i: MergeInputs): { code: 0 | 1, message: string } {
  const at = i.sha.slice(0, 12);
  if (!['auto', 'human-approves', 'manual'].includes(i.mode)) {
    return { code: 1, message: `${i.base}: merge_mode ${JSON.stringify(i.mode)} at the base is not auto, human-approves or manual, so the agent does not merge; fix the value in .agents/project.yaml.` };
  }
  if (i.mode === 'manual') {
    return { code: 1, message: `${i.base}: merge_mode is manual at the base, so a person merges; the agent stops after opening the pull request.` };
  }
  if (i.guard.ok && i.mode === 'human-approves' && !i.hostApproves && !i.approved) {
    return { code: 1, message: `${i.base}: ${i.guard.reason}, but merge_mode is human-approves and the host does not require an approval of the last push, so the agent merges only after a person approved ${at}; no approval of ${at} is read.` };
  }
  if (i.guard.ok) {
    return { code: 0, message: `${i.base}: ${i.guard.reason}. The host enforces the checks: gh pr merge --auto --match-head-commit ${i.sha} is safe.` };
  }
  if (i.verdict === null) {
    return { code: 1, message: `${i.base}: ${i.guard.reason}, and the check runs on ${at} or the base contract could not be read, so nothing shows the checks are green. Do not merge.` };
  }
  if (i.verdict.notGreen.length > 0) {
    return { code: 1, message: `${i.base}: ${i.guard.reason}, and on ${at} these contract checks are not green: ${i.verdict.notGreen.join(', ')}. Wait for them or fix them, then run this again; do not merge.` };
  }
  if (i.mode === 'human-approves' && !i.approved) {
    return { code: 1, message: `${i.base}: merge_mode is human-approves and nothing on the host requires the approval, so the agent merges only after a person approved this pull request; no approval of ${at} is read.` };
  }
  return { code: 0, message: `${i.base}: ${i.guard.reason}. Every contract check is green on ${at} (${i.verdict.green.join(', ')}), so the agent merges now with gh pr merge --match-head-commit ${i.sha} and no --auto. Nobody on the host enforces these checks: the agent does.` };
}

function evidenceAt(ref: string): EvidenceContract | null {
  const p = Bun.spawnSync(['git', 'show', `${ref}:.agents/project.yaml`], { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' });
  if (p.exitCode !== 0) { return null; }
  try { return ((parseYaml(p.stdout.toString()) as { evidence?: EvidenceContract } | null)?.evidence) ?? {}; }
  catch { return null; }
}

function verifyMerge(base: string, head: string | null): number {
  const url = originUrl();
  const slug = url === null ? null : slugFromRemote(url);
  if (slug === null) {
    log.err(url === null ? 'No \`origin\` remote: no host to prove the merge guard against.' : `origin is not a GitHub remote (${url}): no host to prove the merge guard against.`);
    return 1;
  }
  const originHead = Bun.spawnSync(['git', 'symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' });
  const local = existsSync(PROJECT_YAML) ? baseStrategy(readFileSync(PROJECT_YAML, 'utf8')) : null;
  const production = typeof local?.branches?.production === 'string' ? local.branches.production : null;
  const at = mergeContractRef(base, originHead.exitCode === 0 ? originHead.stdout.toString().trim() : null, production, ref => Bun.spawnSync(['git', 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' }).exitCode === 0);
  const shown = Bun.spawnSync(['git', 'show', `${at}:.agents/project.yaml`], { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' });
  const gs = baseStrategy(shown.exitCode === 0 ? shown.stdout.toString() : null);
  if (gs === null) {
    log.err(`${base}: .agents/project.yaml cannot be read from ${at}, the contract the evidence verifier reads, so the merge_mode of ${base} is unknown. Fetch ${at} and run this again; do not merge.`);
    return 1;
  }
  let mode: string;
  try { mode = mergeModeFor(gs, base); }
  catch (e) {
    if (!(e instanceof BranchPolicyError)) { throw e; }
    log.err(`${base}: git_strategy.branch_policy at ${at} is not valid, so the merge_mode of ${base} is unknown; fix it and run this again, do not merge. ${e.message.replaceAll('\n', '; ')}`);
    return 1;
  }
  const sha = head ?? Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: REPO_ROOT, stdout: 'pipe' }).stdout.toString().trim();
  const rules = gh(`repos/${slug}/rules/branches/${base}`);
  const judgeApp = judgeAppId(p => gh(p), slug);
  const guard = mergeGuard(rules, judgeApp);
  const contract = guard.ok ? null : evidenceAt(at);
  const runs = guard.ok || contract === null ? null : gh(`repos/${slug}/commits/${sha}/check-runs?per_page=100`);
  const verdict = runs === null ? null : headChecksVerdict(requiredCheckContexts(contract), runs, judgeApp);
  const prs = mode === 'human-approves' ? gh(`repos/${slug}/commits/${sha}/pulls`) as { number?: unknown, base?: { ref?: unknown } }[] | null : null;
  const pr = Array.isArray(prs) ? prs.find(p => typeof p?.number === 'number' && p.base?.ref === base) : undefined;
  const approved = pr ? approvedFromReviews(gh(`repos/${slug}/pulls/${pr.number as number}/reviews?per_page=100`), sha) : false;
  const d = mergeDecision({ base, sha, guard, mode, verdict, approved, hostApproves: hostRequiresApproval(rules) });
  if (d.code === 0) { log.ok(d.message); }
  else { log.err(d.message); }
  return d.code;
}

export function lineDiff(before: string, after: string): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const n = a.length;
  const m = b.length;
  const common = new Int32Array((n + 1) * (m + 1));
  const at = (i: number, j: number): number => common[i * (m + 1) + j] ?? 0;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      common[i * (m + 1) + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const out: string[] = [];
  const removed: string[] = [];
  const added: string[] = [];
  const flush = (): void => {
    out.push(...removed.map(l => pc.red(`- ${l}`)), ...added.map(l => pc.green(`+ ${l}`)));
    removed.length = 0;
    added.length = 0;
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      flush();
      i++;
      j++;
    }
    else if (j < m && (i === n || at(i, j + 1) >= at(i + 1, j))) { added.push(b[j] ?? ''); j++; }
    else { removed.push(a[i] ?? ''); i++; }
  }
  flush();
  return out;
}

function gateHere(): EddGate {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> } | null;
  return eddGateReady({
    hasScript: existsSync(join(REPO_ROOT, 'scripts', 'edd.ts')),
    hasPackageScript: pkg?.scripts !== null && typeof pkg?.scripts === 'object' && 'edd' in pkg.scripts,
  });
}

function ghScopes(): string[] | null {
  try {
    const p = Bun.spawnSync(['gh', 'api', '-i', 'user'], { stdout: 'pipe', stderr: 'pipe' });
    if (p.exitCode !== 0) { return null; }
    const m = /^x-oauth-scopes:(.*)$/im.exec(p.stdout.toString());
    return m ? (m[1] ?? '').split(',').map(s => s.trim()).filter(Boolean) : null;
  }
  catch { return null; }
}

function setupDeps(slug: string | null): SetupDeps {
  const codeownersPath = ['CODEOWNERS', '.github/CODEOWNERS', 'docs/CODEOWNERS'].map(p => join(REPO_ROOT, p)).find(p => existsSync(p)) ?? null;
  return {
    interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
    lang: pickLang(process.env),
    ask: promptAsk,
    print: line => console.log(line),
    readProject: () => (existsSync(PROJECT_YAML) ? readFileSync(PROJECT_YAML, 'utf8') : null),
    writeProject: (text) => { writeFileSync(PROJECT_YAML, text); },
    slug,
    gh: (path, args) => gh(path, args),
    ghError,
    scopes: ghScopes,
    gateReady: gateHere().ready,
    codeowners: () => (codeownersPath === null ? null : readFileSync(codeownersPath, 'utf8')),
    writeCodeowners: (text) => {
      mkdirSync(join(REPO_ROOT, '.github'), { recursive: true });
      writeFileSync(join(REPO_ROOT, '.github', 'CODEOWNERS'), text);
    },
    applyHost: write => (slug === null ? 1 : apply(readStrategy(), slug, write, false, false)),
    readFile: (path) => {
      const full = join(REPO_ROOT, path);
      return existsSync(full) ? readFileSync(full, 'utf8') : null;
    },
    exists: path => existsSync(join(REPO_ROOT, path)),
    listFiles: () => {
      const p = Bun.spawnSync(['git', 'ls-files', '-co', '--exclude-standard'], { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' });
      return p.exitCode === 0 ? p.stdout.toString().split('\n').map(f => f.trim()).filter(f => f !== '') : null;
    },
  };
}

function migrate(write: boolean): number {
  if (!existsSync(PROJECT_YAML)) { fail(`.agents/project.yaml not found at ${PROJECT_YAML}`); }
  const text = readFileSync(PROJECT_YAML, 'utf8');
  const doc = parseYaml(text) as Record<string, unknown> | null;
  const gs = (doc?.git_strategy ?? null) as GitStrategy | null;
  const verdict = migrationFor(gs, gateHere());

  console.log(pc.bold('\nGit Policy Migrate'));
  console.log('='.repeat(50));
  if (gs) {
    console.log(`Current:  direct_push_to_protected: ${gs.policy?.direct_push_to_protected ?? 'unset (reads as forbidden)'}, merge_mode: ${gs.policy?.merge_mode ?? 'unset (reads as auto)'}`);
  }
  console.log(`Verdict:  ${verdict.action}`);
  log.dim(verdict.note);
  if (verdict.action === 'setup') { return 1; }
  if (verdict.action === 'blocked') {
    if (!write) { return 0; }
    log.err('Nothing written: the policy moves to evidence only once the evidence gate exists.');
    return 1;
  }
  if (verdict.action !== 'rewrite') {
    if (write) { log.info('Nothing written: only a rewrite verdict changes the file.'); }
    return 0;
  }

  let next: string;
  try { next = spliceMigration(text, verdict); }
  catch (e) {
    log.err(`Cannot rewrite git_strategy.policy in place: ${(e as Error).message}`);
    return 1;
  }
  console.log('');
  console.log(pc.bold('Diff:'));
  for (const l of lineDiff(text, next)) { console.log(`  ${l}`); }
  console.log('');
  if (!write) {
    log.info('Dry run. Re-run with --yes to write it.');
    return 0;
  }
  writeFileSync(PROJECT_YAML, next);
  const reread = (parseYaml(readFileSync(PROJECT_YAML, 'utf8')) as { git_strategy?: GitStrategy } | null)?.git_strategy;
  if (reread?.policy?.direct_push_to_protected !== verdict.direct_push_to_protected || reread?.policy?.merge_mode !== verdict.merge_mode) {
    log.err('Wrote .agents/project.yaml but it does not read back with the new values.');
    return 1;
  }
  log.ok(`git_strategy.policy now reads direct_push_to_protected: ${verdict.direct_push_to_protected}, merge_mode: ${verdict.merge_mode}`);
  return 0;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

const HELP = `
git-policy — parity between .agents/project.yaml -> git_strategy and the host ruleset

USAGE
  bun run git:policy <command> [flags]

COMMANDS
  verify              Read the host, diff against git_strategy, report. Exit 1 on
                      unaccepted drift; divergences listed in
                      git_strategy.policy.accepted_divergences report as ACCEPTED
                      (exit 0). Unreachable host = warn + exit 0 (hook-safe).
                      merge_mode / required_checks / repo.allowed_merge_methods
                      findings are warnings until git_strategy.policy.merge_mode
                      is declared, and direct_push_to_protected findings until
                      that key is declared.
  verify --merge <b>  Exit 0 when edd/evidence is a required check with an
                      integration_id on base <b> (gh pr merge --auto is safe), or
                      when every contract check is green on the PR head (--head
                      <sha>, default HEAD), and the agent merges without --auto.
                      Unreadable host, no origin or a non-GitHub origin = exit 1.
  apply               Write the ruleset and repo merge settings git_strategy and
                      the evidence: contract imply. Dry-run unless --yes.
                      An accepted direct_push_to_protected divergence keeps the
                      host's pull_request rule as it is. While merge_mode is
                      undeclared it derives as manual. Refuses when no Actions
                      check run exists to read the integration_id from, or when
                      a required context has no check run on the production
                      branch.
  plan                Print the implied ruleset, repo and Actions settings. No host calls.
                      With git_strategy.branch_policy: one block per policy group
                      (ProtectPublic holds the production branch, the others are
                      "EDD <branch>[,<branch>]") and the branches the map loosens.
  setup               Ask the branching strategy, who confirms a push and how a PR
                      is merged (Enter keeps each default), write those keys to
                      .agents/project.yaml, print the plan and a read-only
                      preflight. An admin then sees the apply dry run and is asked
                      before anything is written to GitHub (default no); anyone
                      else gets a hand-off for an admin. Never loosens, never
                      widens bypass actors. On a project whose strategy nobody
                      chose yet, an evidence block nobody chose (none, or the
                      template's) becomes the core contract; any other is kept.
  migrate             Print the migration verdict for git_strategy.policy and the
                      diff it would make. Dry-run unless --yes. A rewrite to
                      evidence is blocked until scripts/edd.ts and the edd
                      package.json script exist.

FLAGS
  --stamp             (verify) write meta.policy_verified / policy_source when in parity
  --merge <base>      (verify) the merge guard on <base>, then the PR head's checks
  --head <sha>        (verify --merge) the PR head to read the checks on (default HEAD)
  --yes               (apply, migrate) actually write; without it, a dry run
  --allow-loosening   (apply) permit a change that removes a guard or lowers the review bar
  --narrow-refs       (apply) drop the refs the host ruleset covers and git_strategy.protected
                      does not list (a loosening: needs --allow-loosening too). Without it
                      apply keeps them. Also needed, with --allow-loosening, to move a
                      branch out of a ruleset into a lighter policy group.
  --strategy <slug>   (setup) answer the strategy question
  --push <value>      (setup) answer the push question: forbidden | confirm | allowed | evidence
  --merge <mode>      (setup) answer the merge question: auto | human-approves | manual
  --integration <b>   (setup) name the integration branch (written to branches.integration and protected;
                      delivery presets key branch_policy by it); refused on a strategy with none
  --codeowner <who>   (setup) CODEOWNERS owner of the gate paths under human-approves
  --feature-merge <m> (setup) merge method: merge-commit (default while undecided) | squash | rebase-merge
  --plan-only         (setup) plan and preflight only: no GitHub write can happen
  --write-policy      (setup) write the answers to .agents/project.yaml without asking
  --preset <name>     (setup) fill push, merge, zero admin-bypass and the delivery keys from a preset:
                      continuous | semi-continuous | team-review; with more than one protected branch
                      it also writes the branch_policy chain. A starter evidence.promote block only
                      with --extras promote-tiers
  --extras <a,b>      (setup) opt-in extras setup writes on request: promote-tiers (a starter
                      evidence.promote block, depth preset with an integration branch only) and
                      deployments (how to map evidence.github_environments; writes no mapping)
  --questions-json    (setup) print the questions with their defaults as JSON, and exit (a project whose
                      strategy is not chosen yet gets the delivery preset question first)
  --help              this text

NOTES
  Rulesets only. Classic branch protection is READ by verify (a 404 there means
  "not configured through that mechanism", never "unprotected") and never written.
  bypass_actors and CODEOWNERS are reported, not managed — see the file header.
`;

function main(): void {
  try { run(); }
  catch (e) {
    if (!(e instanceof BranchPolicyError)) { throw e; }
    fail(`git_strategy.branch_policy is not valid, so git:policy cannot group the protected branches; fix it and run this again. ${e.message.replaceAll('\n', '; ')}`);
  }
}

function run(): void {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h') || argv.length === 0) {
    console.log(HELP);
    process.exit(0);
  }
  const cmd = argv[0];
  if (cmd === 'verify' && argv.includes('--merge')) {
    const base = argv[argv.indexOf('--merge') + 1];
    if (!base || base.startsWith('--')) { fail('verify --merge needs a base branch: bun run git:policy verify --merge <base> [--head <sha>]'); }
    const headArg = argv.includes('--head') ? argv[argv.indexOf('--head') + 1] : null;
    if (argv.includes('--head') && (!headArg || headArg.startsWith('--'))) { fail('--head needs a commit sha: bun run git:policy verify --merge <base> --head <sha>'); }
    const head = headArg ?? null;
    process.exit(verifyMerge(base, head));
  }
  if (cmd === 'migrate') {
    process.exit(migrate(argv.includes('--yes')));
  }
  if (cmd === 'setup') {
    const flags = parseSetupFlags(argv.slice(1));
    if ('error' in flags) { fail(flags.error); }
    const url = originUrl();
    void runSetup(setupDeps(url === null ? null : slugFromRemote(url)), flags).then(code => process.exit(code));
    return;
  }
  let gs: GitStrategy;
  if (cmd === 'verify') {
    const workflowWarning = evidenceWorkflowWarning(REPO_ROOT);
    if (workflowWarning) { log.warn(workflowWarning); }
    const read = strategyForVerify(existsSync(PROJECT_YAML) ? parseYaml(readFileSync(PROJECT_YAML, 'utf8')) : null);
    if (read.missingBlock) {
      log.warn('No `git_strategy:` block in .agents/project.yaml: verify reads it as an inherited `forbidden` policy on main (the push-policy Critical Rule), so drift only warns. Run the git-flow-master Strategy Setup to declare one.');
    }
    gs = read.gs ?? readStrategy();
  }
  else { gs = readStrategy(); }

  switch (cmd) {
    case 'verify': {
      // No host to read is not drift, exactly like an unreachable one: a project
      // with no origin yet, or a remote that is not GitHub, must still push.
      const url = originUrl();
      const slug = url === null ? null : slugFromRemote(url);
      if (slug === null) {
        log.warn(url === null ? 'No `origin` remote yet: no host to compare the policy against.' : `origin is not a GitHub remote (${url}): no host rules to compare against.`);
        log.dim('Parity NOT verified — skipping.');
        process.exit(0);
      }
      process.exit(verify(gs, slug, argv.includes('--stamp')));
      break;
    }
    case 'apply':
      process.exit(apply(gs, readSlug(), argv.includes('--yes'), argv.includes('--allow-loosening'), argv.includes('--narrow-refs')));
      break;
    case 'plan': {
      console.log(planReport(gs, readEvidence(), hasCodeowners()));
      process.exit(0);
      break;
    }
    default:
      fail(`Unknown command: ${cmd}. Use --help.`);
  }
}

// `plan` makes no host calls, so it cannot know which unmanaged rules exist;
// it shows only what the strategy itself implies.
export function planReport(gs: GitStrategy, evidence: EvidenceContract | null, codeowners: boolean): string {
  if (branchPolicyDeclared(gs)) { return groupedPlanReport(gs, evidence, codeowners); }
  const eff = effectiveForApply(gs);
  const rules = buildRules(eff, codeowners, [], requiredCheckContexts(evidence), null);
  return JSON.stringify({
    strategy: gs.strategy,
    branches: protectedBranches(gs),
    codeowners,
    policy: { direct_push_to_protected: directPushPolicy(gs), merge_mode: mergeMode(eff) },
    ruleset_refs: {
      send: planRefInclude(protectedBranches(gs), [], false).include,
      also_kept: 'every ref the host ruleset already covers (apply keeps them; plan reads no host)',
      dropped: 'none (apply drops a host ref only with --narrow-refs --allow-loosening)',
    },
    rules,
    repo_settings: repoSettingsPatch(eff, rules),
    actions_settings: actionsSettingsPatch(eff) ?? {},
    actions_policy: planActionsPolicy(evidence),
    integration_id: 'edd/evidence: the id of the GitHub App of the judge, read from the EDD_APP_ID variable; every other check: the GitHub Actions app id, resolved by apply from the latest check run',
  }, null, 2);
}

function groupedPlanReport(gs: GitStrategy, evidence: EvidenceContract | null, codeowners: boolean): string {
  const groups = policyGroups(gs);
  const contexts = requiredCheckContexts(evidence);
  const blocks = groups.map((g) => {
    const eff = effectiveForApply(g.gs);
    const rules = buildRules(eff, codeowners, [], contexts, null);
    return { g, eff, rules };
  });
  return JSON.stringify({
    strategy: gs.strategy,
    branches: protectedBranches(gs),
    codeowners,
    groups: blocks.map(({ g, eff, rules }) => ({
      ruleset: g.name,
      branches: g.branches,
      policy: { direct_push_to_protected: directPushPolicy(g.gs), merge_mode: mergeMode(eff), approvals: expectedApprovals(eff) },
      ruleset_refs: {
        send: planRefInclude(g.branches, [], false).include,
        also_kept: 'every ref the host ruleset already covers that no protected branch names (apply keeps them; plan reads no host)',
        moved: 'a ref of a protected branch another group holds leaves this ruleset; when that makes the branch lighter it is a loosening and needs --narrow-refs --allow-loosening',
      },
      rules,
    })),
    repo_settings: Object.assign({}, ...blocks.map(b => repoSettingsPatch(b.eff, b.rules))) as RepoSettingsPatch,
    actions_settings: blocks.map(b => actionsSettingsPatch(b.eff)).find(p => p !== null) ?? {},
    actions_policy: planActionsPolicy(evidence),
    integration_id: 'edd/evidence: the id of the GitHub App of the judge, read from the EDD_APP_ID variable; every other check: the GitHub Actions app id, resolved by apply from the latest check run',
    stale_rulesets: 'a ruleset named "EDD ..." that no group above names stays on the host: apply lists it and never deletes it',
    loosening: mapLoosening(gs).map(mapLooseningLine),
  }, null, 2);
}

// Guarded so the pure helpers above can be imported by a test without running
// the CLI. Same convention as scripts/sync-jira-issues.ts.
if (import.meta.main) {
  main();
}
