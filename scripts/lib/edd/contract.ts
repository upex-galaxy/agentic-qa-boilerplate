import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parse as parseYaml } from 'yaml';

import { DIRECT_PUSH_VALUES, resolveBranchPolicy, validateBranchPolicy } from './branch-policy.ts';
import { showFile } from './git.ts';

export const DEPTHS = ['none', 'light', 'standard', 'deep'] as const;
export type Depth = typeof DEPTHS[number];
export const WHERE = ['pre-push', 'ci'] as const;
export const STAGES = ['change', 'promote', 'post-deploy'] as const;
export type Stage = typeof STAGES[number];
export const UNMATCHED = ['regression', 'default'] as const;
const PROMOTE_KEYS = ['regression_at', 'unmatched', 'labels', 'regression', 'smoke'];
export const DEPTH_KEYS = ['agentic', 'depth', 'human'];
const CORE_ONLY_KEYS = ['tests', 'gate_paths', 'app'];
export const CORE_KEYS = ['include', 'static', ...CORE_ONLY_KEYS, 'review', 'record', 'github_environments'];
const TEST_KEYS = ['id', 'cmd', 'paths', 'envs', 'tool', 'allow_empty', 'ci_env'];
const APP_KEYS = ['id', 'kind', 'tool', 'envs', 'paths', 'cmd', 'ci_env'];
const CORE_FRAGMENT_KEYS = ['static', 'tests', 'app'];
export type ContractShape = 'undeclared' | 'core' | 'depth';
export const EXTRAS = ['depth', 'app-evidence', 'promote-tiers', 'deployments', 'review-bot', 'branch-policy', 'delivery', 'host-divergences'] as const;
export type Extra = typeof EXTRAS[number];

export interface StaticCheck { id: string, cmd: string, where: string[] }
export interface AgenticCheck { id: string, kind: string, tool: string | null, envs: string[], min_depth: Depth, paths?: string[], cmd?: string, stage?: Stage[], allow_empty?: boolean, ci_env?: string, from_static?: string }
export interface PromoteBlock { regression_at: Depth, unmatched: typeof UNMATCHED[number], labels: string[], regression: string[], smoke: string[] }
export interface DepthRule { paths: string[], depth: Depth }
export interface Contract {
  include: string[]
  static: StaticCheck[]
  agentic: AgenticCheck[]
  depth: { default: Depth, rules: DepthRule[] }
  human: { paths: string[], keys: string[] }
  review: { bot: string | null, max_rounds: number }
  record: { artifact_retention_days: number }
  promote?: PromoteBlock
  github_environments?: Record<string, string>
}
export interface BranchFacts { direct_push_to_protected: string, merge_mode: string | null, require_pr_reviews: number | null }
export interface ProjectFacts {
  policy: string
  policies: Record<string, BranchFacts>
  production: string
  integration: string | null
  protected: string[]
  environments: Record<string, { web_url: string | null }>
}
export interface LoadedContract {
  contract: Contract
  digest: string
  declared: boolean
  shape: ContractShape
  extras: Extra[]
  source: string
  warnings: string[]
  facts: ProjectFacts
  doc: Record<string, unknown> | null
}

export type Reader = (path: string) => string | null;

export const PROJECT_YAML = '.agents/project.yaml';
export const ALLOWED_SIGNERS = '.agents/edd/allowed_signers';

export const DEFAULT_GATE_PATHS = ['.github/workflows/**', '.husky/**', 'scripts/edd.ts', 'scripts/lib/edd/**', 'scripts/git-policy.ts', '.agents/edd/**', 'CODEOWNERS', '.agents/skills/*/evidence.yaml', '**/eslint.config*', 'kata-eslint-plugin.js', 'guard-eslint-plugin.js', '**/tsconfig*.json', '**/.prettierrc*', '**/prettier.config.*', '**/.prettierignore', '**/.editorconfig', '**/bunfig.toml', '**/.oxlintrc*.json'];
export const DEPENDENCY_GATE_PATHS = ['**/package.json', '**/package.yaml', '**/bun.lock', '**/bun.lockb', '**/package-lock.json', '**/yarn.lock', '**/pnpm-lock.yaml', 'pnpm-workspace.yaml', '**/.npmrc', '**/.yarnrc.yml'];
export const CORE_GATE_PATHS = [...DEFAULT_GATE_PATHS, ...DEPENDENCY_GATE_PATHS];
export const DEFAULT_GATE_KEYS = ['evidence', 'git_strategy.strategy', 'git_strategy.branches', 'git_strategy.protected', 'git_strategy.policy'];
export const ALWAYS_GATE_KEYS = [...DEFAULT_GATE_KEYS, 'git_strategy.branch_policy', 'git_strategy.delivery', 'git_strategy.decisions.promote_method'];
export const DEFAULT_PUSH_POLICY = 'forbidden';

const DEFAULT_STATIC: { id: string, keys: string[], where: string[] }[] = [
  { id: 'format', keys: ['format:check'], where: ['pre-push', 'ci'] },
  { id: 'lint', keys: ['lint:check'], where: ['pre-push', 'ci'] },
  { id: 'types', keys: ['types:check'], where: ['ci'] },
  { id: 'unit', keys: ['test:unit', 'unit', 'test'], where: ['ci'] },
];

export const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|go|rs|rb|java|kt|swift|php|cs|sql|sh|css|scss|sass|less|html)$/;

export class ContractError extends Error {}

export function treeReader(root: string): Reader {
  return (path) => {
    const p = join(root, path);
    return existsSync(p) ? readFileSync(p, 'utf8') : null;
  };
}

export function refReader(cwd: string, ref: string): Reader {
  return path => showFile(cwd, ref, path);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function strings(v: unknown, what: string): string[] {
  if (v === undefined || v === null) { return []; }
  if (!Array.isArray(v) || v.some(x => typeof x !== 'string')) { throw new ContractError(`${what} must be a list of strings`); }
  return v as string[];
}

function depthOf(v: unknown, what: string): Depth {
  if (typeof v !== 'string' || !(DEPTHS as readonly string[]).includes(v)) { throw new ContractError(`${what} must be one of ${DEPTHS.join(', ')}, got ${JSON.stringify(v)}`); }
  return v as Depth;
}

function staticList(v: unknown, what: string, defaultWhere: string[] = []): StaticCheck[] {
  if (v === undefined || v === null) { return []; }
  if (!Array.isArray(v)) { throw new ContractError(`${what} must be a list`); }
  return v.map((e, i) => {
    if (!isObject(e) || typeof e.id !== 'string' || !e.id || typeof e.cmd !== 'string' || !e.cmd) { throw new ContractError(`${what}[${i}] needs a string id and cmd`); }
    const where = e.where === undefined || e.where === null ? [...defaultWhere] : strings(e.where, `${what}[${i}].where`);
    const bad = where.filter(w => !(WHERE as readonly string[]).includes(w));
    if (bad.length > 0) { throw new ContractError(`${what}[${i}].where has ${bad.join(', ')}; allowed: ${WHERE.join(', ')}`); }
    return { id: e.id, cmd: e.cmd, where };
  });
}

function ciEnvOf(v: unknown, envs: string[], at: string): { ci_env?: string } {
  if (v === undefined || v === null) { return {}; }
  if (typeof v !== 'string' || !envs.includes(v)) { throw new ContractError(`${at}.ci_env must name one of its envs (${envs.join(', ')}), got ${JSON.stringify(v)}`); }
  if (v === 'local') { throw new ContractError(`${at}.ci_env: local is where the CI run executes a check by default; ci_env names a deployed env the CI run reaches instead`); }
  return { ci_env: v };
}

function fromStaticOf(e: Record<string, unknown>, envs: string[], at: string): { from_static?: string } {
  const v = e.from_static;
  if (v === undefined || v === null) { return {}; }
  if (typeof v !== 'string' || !/^[\w.-]+$/.test(v)) { throw new ContractError(`${at}.from_static must name a static check id, got ${JSON.stringify(v)}`); }
  if (e.kind !== 'test-run') { throw new ContractError(`${at}.from_static applies to test-run checks only, not ${String(e.kind)}: the judge reads the static check's junit`); }
  if (envs.length !== 1 || envs[0] !== 'local' || (e.ci_env !== undefined && e.ci_env !== null)) { throw new ContractError(`${at}.from_static needs envs [local] and no ci_env: a static check runs on the CI runner only`); }
  if (typeof e.cmd === 'string' && e.cmd.includes('{changed}')) { throw new ContractError(`${at}.from_static cannot take {changed}: the static check runs its whole suite`); }
  return { from_static: v };
}

export function fromStaticProblems(contract: Pick<Contract, 'static' | 'agentic'>): string[] {
  return contract.agentic.flatMap((c) => {
    if (c.from_static === undefined) { return []; }
    const s = contract.static.find(x => x.id === c.from_static);
    if (!s) { return [`${c.id}.from_static names ${c.from_static}, which is not a static check of the contract`]; }
    if (!s.where.includes('ci')) { return [`${c.id}.from_static names ${c.from_static}, which does not run in ci (where: ${s.where.join(', ') || 'none'}), so no CI job writes its junit`]; }
    if (!s.cmd.includes('{out}')) { return [`${c.id}.from_static names ${c.from_static}, whose cmd writes nothing to {out}: give it a junit.xml under {out}, or drop from_static`]; }
    return [];
  });
}

export function fromStaticIds(contract: Pick<Contract, 'agentic'>): string[] {
  return [...new Set(contract.agentic.flatMap(c => (c.from_static === undefined ? [] : [c.from_static])))];
}

function agenticList(v: unknown, what: string): AgenticCheck[] {
  if (v === undefined || v === null) { return []; }
  if (!Array.isArray(v)) { throw new ContractError(`${what} must be a list`); }
  return v.map((e, i) => {
    if (!isObject(e) || typeof e.id !== 'string' || !e.id || typeof e.kind !== 'string' || !e.kind) { throw new ContractError(`${what}[${i}] needs a string id and kind`); }
    const envs = strings(e.envs, `${what}[${i}].envs`);
    if (envs.length === 0) { throw new ContractError(`${what}[${i}].envs must name at least one environment`); }
    const paths = strings(e.paths, `${what}[${i}].paths`);
    if (e.cmd !== undefined && e.cmd !== null && (typeof e.cmd !== 'string' || !e.cmd.trim())) { throw new ContractError(`${what}[${i}].cmd must be a non-empty string`); }
    if (e.allow_empty !== undefined && e.allow_empty !== null && typeof e.allow_empty !== 'boolean') { throw new ContractError(`${what}[${i}].allow_empty must be true or false`); }
    if (e.allow_empty === true && e.kind !== 'test-run') { throw new ContractError(`${what}[${i}].allow_empty applies to test-run checks only, not ${e.kind}`); }
    const stage = e.stage === undefined || e.stage === null ? null : strings(e.stage, `${what}[${i}].stage`);
    if (stage !== null && (stage.length === 0 || stage.some(s => !(STAGES as readonly string[]).includes(s)))) { throw new ContractError(`${what}[${i}].stage must list one or more of ${STAGES.join(', ')}, got ${JSON.stringify(e.stage)}`); }
    return { id: e.id, kind: e.kind, tool: typeof e.tool === 'string' ? e.tool : null, envs, min_depth: depthOf(e.min_depth ?? 'standard', `${what}[${i}].min_depth`), ...(paths.length > 0 ? { paths } : {}), ...(typeof e.cmd === 'string' ? { cmd: e.cmd } : {}), ...(stage !== null ? { stage: stage as Stage[] } : {}), ...(e.allow_empty === true ? { allow_empty: true } : {}), ...ciEnvOf(e.ci_env, envs, `${what}[${i}]`), ...fromStaticOf(e, envs, `${what}[${i}]`) };
  });
}

export function testList(v: unknown, what: string): AgenticCheck[] {
  if (v === undefined || v === null) { return []; }
  if (!Array.isArray(v)) { throw new ContractError(`${what} must be a list`); }
  return v.map((e, i): AgenticCheck => {
    const at = `${what}[${i}]`;
    if (!isObject(e) || typeof e.id !== 'string' || !e.id || typeof e.cmd !== 'string' || !e.cmd.trim()) { throw new ContractError(`${at} needs a string id and a non-empty cmd`); }
    const unknown = Object.keys(e).filter(k => !TEST_KEYS.includes(k));
    if (unknown.length > 0) { throw new ContractError(`${at} has ${unknown.join(', ')}; a core test takes ${TEST_KEYS.join(', ')} (kind, min_depth and stage belong to the depth preset)`); }
    const paths = strings(e.paths, `${at}.paths`);
    if (paths.length === 0) { throw new ContractError(`${at}.paths must name at least one glob: a core test is asked when the change touches its paths`); }
    const envs = e.envs === undefined || e.envs === null ? ['local'] : strings(e.envs, `${at}.envs`);
    if (envs.length === 0) { throw new ContractError(`${at}.envs must name at least one environment`); }
    if (e.allow_empty !== undefined && e.allow_empty !== null && typeof e.allow_empty !== 'boolean') { throw new ContractError(`${at}.allow_empty must be true or false`); }
    return { id: e.id, kind: 'test-run', tool: typeof e.tool === 'string' ? e.tool : null, envs, min_depth: 'standard', paths, cmd: e.cmd, ...(e.allow_empty === true ? { allow_empty: true } : {}), ...ciEnvOf(e.ci_env, envs, at) };
  });
}

export function appList(v: unknown, what: string): AgenticCheck[] {
  if (v === undefined || v === null) { return []; }
  if (!Array.isArray(v)) { throw new ContractError(`${what} must be a list`); }
  return v.map((e, i): AgenticCheck => {
    const at = `${what}[${i}]`;
    if (!isObject(e) || typeof e.id !== 'string' || !e.id || typeof e.kind !== 'string' || !e.kind) { throw new ContractError(`${at} needs a string id and kind`); }
    if (e.kind === 'test-run') { throw new ContractError(`${at} is a test-run: declare it under evidence.tests`); }
    if (Object.hasOwn(e, 'allow_empty')) { throw new ContractError(`${at}.allow_empty applies to evidence.tests only, not to ${e.kind}`); }
    const unknown = Object.keys(e).filter(k => !APP_KEYS.includes(k));
    if (unknown.length > 0) { throw new ContractError(`${at} has ${unknown.join(', ')}; an app check takes ${APP_KEYS.join(', ')} (min_depth and stage belong to the depth preset)`); }
    const paths = strings(e.paths, `${at}.paths`);
    if (paths.length === 0) { throw new ContractError(`${at}.paths must name at least one glob: an app check is asked when the change touches its paths`); }
    const envs = e.envs === undefined || e.envs === null ? ['local'] : strings(e.envs, `${at}.envs`);
    if (envs.length === 0) { throw new ContractError(`${at}.envs must name at least one environment`); }
    if (e.cmd !== undefined && e.cmd !== null && (typeof e.cmd !== 'string' || !e.cmd.trim())) { throw new ContractError(`${at}.cmd must be a non-empty string`); }
    return { id: e.id, kind: e.kind, tool: typeof e.tool === 'string' ? e.tool : null, envs, min_depth: 'standard', paths, ...(typeof e.cmd === 'string' ? { cmd: e.cmd } : {}), ...ciEnvOf(e.ci_env, envs, at) };
  });
}

export function inStage(check: AgenticCheck, stages: readonly string[]): boolean {
  return (check.stage ?? ['change']).some(s => stages.includes(s));
}

function promoteBlock(v: unknown, agentic: AgenticCheck[]): PromoteBlock | null {
  if (v === undefined || v === null) { return null; }
  if (!isObject(v)) { throw new ContractError('evidence.promote must be a map'); }
  const unknown = Object.keys(v).filter(k => !PROMOTE_KEYS.includes(k));
  if (unknown.length > 0) { throw new ContractError(`${unknown.map(k => `evidence.promote.${k}`).join(', ')}: not a promote key; allowed: ${PROMOTE_KEYS.join(', ')}`); }
  const unmatched = v.unmatched ?? 'regression';
  if (typeof unmatched !== 'string' || !(UNMATCHED as readonly string[]).includes(unmatched)) { throw new ContractError(`evidence.promote.unmatched must be one of ${UNMATCHED.join(', ')}, got ${JSON.stringify(unmatched)}`); }
  const ids = (key: 'regression' | 'smoke', stage: Stage): string[] => {
    const list = strings(v[key], `evidence.promote.${key}`);
    if (list.length === 0) { throw new ContractError(`evidence.promote.${key} must name at least one agentic check`); }
    for (const id of list) {
      const c = agentic.find(a => a.id === id);
      if (!c) { throw new ContractError(`evidence.promote.${key} names ${id}, which no agentic check has`); }
      if (!c.stage?.includes(stage)) { throw new ContractError(`evidence.promote.${key} names ${id}, whose stage does not list ${stage}`); }
      if (key === 'regression' && c.kind !== 'test-run') { throw new ContractError(`evidence.promote.regression names ${id}, whose kind is ${c.kind}, not test-run`); }
    }
    return list;
  };
  return {
    regression_at: depthOf(v.regression_at ?? 'deep', 'evidence.promote.regression_at'),
    unmatched: unmatched as PromoteBlock['unmatched'],
    labels: strings(v.labels, 'evidence.promote.labels'),
    regression: ids('regression', 'promote'),
    smoke: ids('smoke', 'post-deploy'),
  };
}

function ruleList(v: unknown, what: string): DepthRule[] {
  if (v === undefined || v === null) { return []; }
  if (!Array.isArray(v)) { throw new ContractError(`${what} must be a list`); }
  return v.map((e, i) => {
    if (!isObject(e)) { throw new ContractError(`${what}[${i}] must be a map`); }
    const paths = strings(e.paths, `${what}[${i}].paths`);
    if (paths.length === 0) { throw new ContractError(`${what}[${i}].paths must name at least one glob`); }
    return { paths, depth: depthOf(e.depth, `${what}[${i}].depth`) };
  });
}

function byId<T extends { id: string }>(lists: T[][]): T[] {
  const m = new Map<string, T>();
  for (const list of lists) {
    for (const e of list) { m.set(e.id, e); }
  }
  return [...m.values()];
}

const NOT_UNIT = /no test specified|playwright|cypress|\be2e\b/;

function runsUnitTests(scripts: Record<string, unknown>, key: string, seen: Set<string> = new Set()): boolean {
  const cmd = scripts[key];
  if (typeof cmd !== 'string' || seen.has(key)) { return true; }
  seen.add(key);
  if (NOT_UNIT.test(cmd)) { return false; }
  return [...cmd.matchAll(/\b(?:npm|bun|pnpm|yarn)\s+run\s+([\w:.-]+)/g)].every(m => runsUnitTests(scripts, m[1] ?? '', seen));
}

export function defaultStatic(read: Reader): StaticCheck[] {
  const raw = read('package.json');
  let scripts: Record<string, unknown> = {};
  try {
    const pkg = raw ? JSON.parse(raw) as { scripts?: unknown } : null;
    if (isObject(pkg?.scripts)) { scripts = pkg.scripts; }
  }
  catch { scripts = {}; }
  return DEFAULT_STATIC.flatMap(({ id, keys, where }) => {
    const key = keys.find(k => typeof scripts[k] === 'string' && (k !== 'test' || runsUnitTests(scripts, k)));
    return key ? [{ id, cmd: `bun run ${key}`, where }] : [];
  });
}

function facts(doc: Record<string, unknown> | null): ProjectFacts {
  const gs = isObject(doc?.git_strategy) ? doc.git_strategy : {};
  const declared = isObject(gs.policy) && typeof gs.policy.direct_push_to_protected === 'string' ? gs.policy.direct_push_to_protected : null;
  const policy = declared !== null && DIRECT_PUSH_VALUES.includes(declared) ? declared : DEFAULT_PUSH_POLICY;
  const branches = isObject(gs.branches) ? gs.branches : {};
  const production = typeof branches.production === 'string' && branches.production ? branches.production : 'main';
  const integration = typeof branches.integration === 'string' && branches.integration ? branches.integration : null;
  const listed = Array.isArray(gs.protected) ? gs.protected.filter((b): b is string => typeof b === 'string' && b.length > 0) : [];
  const mapped = isObject(gs.branch_policy) ? Object.keys(gs.branch_policy) : [];
  const protectedList = [...new Set([production, ...listed, ...mapped])];
  const policies: Record<string, BranchFacts> = Object.fromEntries(protectedList.map((b) => {
    const e = resolveBranchPolicy(gs, b);
    return [b, { direct_push_to_protected: DIRECT_PUSH_VALUES.includes(e.direct_push_to_protected) ? e.direct_push_to_protected : DEFAULT_PUSH_POLICY, merge_mode: e.merge_mode, require_pr_reviews: e.require_pr_reviews }];
  }));
  const environments: Record<string, { web_url: string | null }> = {};
  if (isObject(doc?.environments)) {
    for (const [name, env] of Object.entries(doc.environments)) {
      environments[name] = { web_url: isObject(env) && typeof env.web_url === 'string' ? env.web_url : null };
    }
  }
  return { policy, policies, production, integration, protected: protectedList, environments };
}

export function pushPolicyOf(facts: ProjectFacts, branch: string | null): string {
  return branch !== null && Object.hasOwn(facts.policies, branch) ? facts.policies[branch].direct_push_to_protected : facts.policy;
}

export function canonical(v: unknown): string {
  if (Array.isArray(v)) { return `[${v.map(canonical).join(',')}]`; }
  if (isObject(v)) { return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`; }
  return JSON.stringify(v ?? null);
}

export function sha256(text: string | Uint8Array): string {
  return createHash('sha256').update(text).digest('hex');
}

export function contractDigest(c: Contract): string {
  return `sha256:${sha256(canonical(c))}`;
}

export function readProjectDoc(read: Reader): Record<string, unknown> | null {
  const raw = read(PROJECT_YAML);
  if (raw === null) { return null; }
  let doc: unknown;
  try { doc = parseYaml(raw); }
  catch (e) { throw new ContractError(`${PROJECT_YAML} is not valid YAML: ${(e as Error).message}`); }
  return isObject(doc) ? doc : null;
}

function githubEnvironments(v: unknown, agentic: AgenticCheck[], warnings: string[]): Record<string, string> {
  if (v === undefined || v === null) { return {}; }
  if (!isObject(v)) { throw new ContractError('evidence.github_environments must be a map of an env name to its GitHub environment name'); }
  const named = new Set(agentic.flatMap(c => c.envs));
  const out: Record<string, string> = {};
  for (const [env, name] of Object.entries(v)) {
    if (env === 'local') { throw new ContractError('evidence.github_environments.local: local never has a GitHub deployment, so it cannot be mapped'); }
    if (typeof name !== 'string' || name.length === 0 || name.trim() !== name) { throw new ContractError(`evidence.github_environments.${env} must be a GitHub environment name (a non-empty string with no surrounding spaces), got ${JSON.stringify(name)}`); }
    if (!named.has(env)) { warnings.push(`evidence.github_environments.${env} maps an env no agentic check names: it changes nothing`); }
    out[env] = name;
  }
  return out;
}

export function contractShape(ev: unknown): ContractShape {
  if (!isObject(ev)) { return 'undeclared'; }
  if (Object.keys(ev).length === 0) { throw new ContractError('evidence is declared but empty: declare core `tests` (and `static`), or the depth preset keys (agentic, depth, human)'); }
  const old = DEPTH_KEYS.filter(k => Object.hasOwn(ev, k));
  const core = CORE_ONLY_KEYS.filter(k => Object.hasOwn(ev, k));
  if (old.length > 0 && core.length > 0) { throw new ContractError(`evidence mixes core keys (${core.join(', ')}) with depth preset keys (${old.join(', ')}): pick core \`tests\` or the depth preset keys, not both`); }
  return core.length > 0 ? 'core' : 'depth';
}

function fragments(read: Reader, source: string, include: string[], warnings: string[]): { where: string, frag: Record<string, unknown> }[] {
  const out: { where: string, frag: Record<string, unknown> }[] = [];
  for (const skill of include) {
    const where = `.agents/skills/${skill}/evidence.yaml`;
    const raw = read(where);
    if (raw === null) {
      warnings.push(`evidence.include names ${skill}, but ${where} does not exist at ${source}: it adds nothing`);
      continue;
    }
    let frag: unknown;
    try { frag = parseYaml(raw); }
    catch (e) { throw new ContractError(`${where} is not valid YAML: ${(e as Error).message}`); }
    if (!isObject(frag)) { throw new ContractError(`${where} must be a map`); }
    out.push({ where, frag });
  }
  return out;
}

function retentionDays(ev: Record<string, unknown>): number {
  const record = isObject(ev.record) ? ev.record : {};
  const days = record.artifact_retention_days ?? 30;
  if (typeof days !== 'number' || !Number.isFinite(days) || days < 0) { throw new ContractError('evidence.record.artifact_retention_days must be a non-negative number'); }
  return days;
}

function reviewBlock(ev: Record<string, unknown>): Contract['review'] {
  const review = isObject(ev.review) ? ev.review : {};
  return { bot: typeof review.bot === 'string' ? review.bot : null, max_rounds: typeof review.max_rounds === 'number' ? review.max_rounds : 2 };
}

export function normalizeCore(ev: Record<string, unknown>, frags: { where: string, frag: Record<string, unknown> }[], warnings: string[]): Contract {
  const unknown = Object.keys(ev).filter(k => !CORE_KEYS.includes(k));
  if (unknown.includes('promote')) { throw new ContractError('evidence.promote is the promote-tiers extra, which only the depth preset reads: a core contract refuses it (drop promote, or declare the depth preset keys instead of tests)'); }
  if (unknown.length > 0) { throw new ContractError(`${unknown.map(k => `evidence.${k}`).join(', ')}: not a core key; a core contract takes ${CORE_KEYS.join(', ')}`); }
  const include = strings(ev.include, 'evidence.include');
  const fragStatic: StaticCheck[][] = [];
  const fragTests: AgenticCheck[][] = [];
  const fragApp: AgenticCheck[][] = [];
  for (const { where, frag } of frags) {
    const old = DEPTH_KEYS.filter(k => Object.hasOwn(frag, k));
    if (old.length > 0) { throw new ContractError(`${where} carries ${old.join(', ')}, which only the depth preset reads: under a core contract a fragment adds static, tests and app`); }
    if (Object.hasOwn(frag, 'promote')) { throw new ContractError(`${where} carries promote, the promote-tiers extra, which only the depth preset reads: a core contract refuses it in a fragment too`); }
    const stray = Object.keys(frag).filter(k => !CORE_FRAGMENT_KEYS.includes(k));
    if (stray.length > 0) { throw new ContractError(`${where} carries ${stray.join(', ')}: not a fragment key; under a core contract a fragment adds ${CORE_FRAGMENT_KEYS.join(', ')} (gate_paths and the other keys belong to the main evidence block)`); }
    fragStatic.push(staticList(frag.static, `${where} static`, [...WHERE]));
    fragTests.push(testList(frag.tests, `${where} tests`));
    fragApp.push(appList(frag.app, `${where} app`));
  }
  const tests = byId([...fragTests, testList(ev.tests, 'evidence.tests')]);
  if (tests.length === 0) { throw new ContractError('evidence.tests must name at least one test: a core contract asks a test run for the paths it covers'); }
  const app = byId([...fragApp, appList(ev.app, 'evidence.app')]);
  const clash = app.filter(a => tests.some(t => t.id === a.id)).map(a => a.id);
  if (clash.length > 0) { throw new ContractError(`${clash.join(', ')}: an id names both a test and an app check`); }
  const covered = [...new Set([...tests, ...app].flatMap(t => t.paths ?? []))];
  const contract: Contract = {
    include,
    static: byId([...fragStatic, staticList(ev.static, 'evidence.static', [...WHERE])]),
    agentic: [...tests, ...app],
    depth: { default: 'none', rules: [{ paths: covered, depth: 'standard' }] },
    human: {
      paths: ev.gate_paths === undefined || ev.gate_paths === null ? CORE_GATE_PATHS : strings(ev.gate_paths, 'evidence.gate_paths'),
      keys: DEFAULT_GATE_KEYS,
    },
    review: reviewBlock(ev),
    record: { artifact_retention_days: retentionDays(ev) },
  };
  const mapped = githubEnvironments(ev.github_environments, contract.agentic, warnings);
  if (Object.keys(mapped).length > 0) { contract.github_environments = mapped; }
  return contract;
}

function declaredMap(v: unknown): boolean {
  return isObject(v) && Object.keys(v).length > 0;
}

export function extrasOn(loaded: Pick<LoadedContract, 'shape' | 'contract' | 'doc'>): Extra[] {
  const { contract, doc } = loaded;
  const gs = isObject(doc?.git_strategy) ? doc.git_strategy : {};
  const policy = isObject(gs.policy) ? gs.policy : {};
  const on: Record<Extra, boolean> = {
    'depth': loaded.shape === 'depth',
    'app-evidence': contract.agentic.some(c => c.kind !== 'test-run'),
    'promote-tiers': contract.promote !== undefined,
    'deployments': contract.github_environments !== undefined,
    'review-bot': contract.review.bot !== null,
    'branch-policy': declaredMap(gs.branch_policy),
    'delivery': declaredMap(gs.delivery),
    'host-divergences': (Array.isArray(policy.accepted_divergences) && policy.accepted_divergences.length > 0) || policy.admin_bypass === true,
  };
  return EXTRAS.filter(e => on[e]);
}

export function loadContract(read: Reader, source: string): LoadedContract {
  const doc = readProjectDoc(read);
  const warnings: string[] = [];
  const block = doc?.evidence;
  const shape = contractShape(block);
  const declared = isObject(block);
  const ev: Record<string, unknown> = declared ? block : {};
  if (shape === 'core') {
    const contract = normalizeCore(ev, fragments(read, source, strings(ev.include, 'evidence.include'), warnings), warnings);
    const policyErrors = validateBranchPolicy(doc?.git_strategy);
    if (policyErrors.length > 0) { throw new ContractError(policyErrors.join('; ')); }
    const uncovered = uncoveredDepths(contract);
    if (uncovered.length > 0) { throw new ContractError(`a depth above none must ask for at least one agentic check: ${uncovered.join('; ')}`); }
    return { contract, digest: contractDigest(contract), declared, shape, extras: extrasOn({ shape, contract, doc }), source, warnings, facts: facts(doc), doc };
  }
  const include = strings(ev.include, 'evidence.include');
  const fragStatic: StaticCheck[][] = [];
  const fragAgentic: AgenticCheck[][] = [];
  const fragRules: DepthRule[] = [];
  for (const { where, frag } of fragments(read, source, include, warnings)) {
    const core = CORE_ONLY_KEYS.filter(k => Object.hasOwn(frag, k));
    if (core.length > 0) { throw new ContractError(`${where} carries ${core.join(', ')}, which only a core contract reads: under the depth preset a fragment adds static, agentic and depth.rules, so use those keys, or move the main evidence block to core (evidence.tests)`); }
    fragStatic.push(staticList(frag.static, `${where} static`));
    fragAgentic.push(agenticList(frag.agentic, `${where} agentic`));
    fragRules.push(...ruleList(isObject(frag.depth) ? frag.depth.rules : undefined, `${where} depth.rules`));
  }
  const depthBlock = isObject(ev.depth) ? ev.depth : {};
  const human = isObject(ev.human) ? ev.human : {};
  const days = retentionDays(ev);
  const contract: Contract = {
    include,
    static: byId([...fragStatic, declared ? staticList(ev.static, 'evidence.static') : defaultStatic(read)]),
    agentic: byId([...fragAgentic, agenticList(ev.agentic, 'evidence.agentic')]),
    depth: {
      default: depthOf(depthBlock.default ?? (declared ? 'standard' : 'none'), 'evidence.depth.default'),
      rules: declared ? [...ruleList(depthBlock.rules, 'evidence.depth.rules'), ...fragRules] : [{ paths: DEFAULT_GATE_PATHS, depth: 'standard' }, ...fragRules],
    },
    human: {
      paths: human.paths === undefined ? DEFAULT_GATE_PATHS : strings(human.paths, 'evidence.human.paths'),
      keys: human.keys === undefined ? DEFAULT_GATE_KEYS : strings(human.keys, 'evidence.human.keys'),
    },
    review: reviewBlock(ev),
    record: { artifact_retention_days: days },
  };
  const promote = declared ? promoteBlock(ev.promote, contract.agentic) : null;
  if (promote !== null) { contract.promote = promote; }
  const mapped = declared ? githubEnvironments(ev.github_environments, contract.agentic, warnings) : {};
  if (Object.keys(mapped).length > 0) { contract.github_environments = mapped; }
  const policyErrors = validateBranchPolicy(doc?.git_strategy);
  if (policyErrors.length > 0) { throw new ContractError(policyErrors.join('; ')); }
  const uncovered = declared ? uncoveredDepths(contract) : [];
  if (uncovered.length > 0) { throw new ContractError(`a depth above none must ask for at least one agentic check: ${uncovered.join('; ')}`); }
  const unread = fromStaticProblems(contract);
  if (unread.length > 0) { throw new ContractError(unread.join('; ')); }
  return { contract, digest: contractDigest(contract), declared, shape, extras: extrasOn({ shape, contract, doc }), source, warnings, facts: facts(doc), doc };
}

function covers(check: AgenticCheck, glob: string | null): boolean {
  if (!check.paths) { return true; }
  return glob !== null && check.paths.some(q => q === glob || q === '**' || q === '**/*' || (q.endsWith('/**') && glob.startsWith(q.slice(0, -2))));
}

export function uncoveredDepths(contract: Contract): string[] {
  const rank = (d: Depth): number => DEPTHS.indexOf(d);
  const can = (d: Depth, glob: string | null): boolean => contract.agentic.some(c => inStage(c, ['change']) && rank(c.min_depth) <= rank(d) && covers(c, glob));
  const out: string[] = [];
  if (rank(contract.depth.default) > 0 && !can(contract.depth.default, null)) {
    out.push(`evidence.depth.default is ${contract.depth.default}, and no agentic check without paths and with min_depth up to ${contract.depth.default} applies to every file: add one, or set the default to none`);
  }
  contract.depth.rules.forEach((r, i) => {
    if (rank(r.depth) === 0) { return; }
    for (const glob of r.paths.filter(g => !can(r.depth, g))) {
      out.push(`evidence.depth.rules[${i}] gives ${glob} depth ${r.depth}, and no agentic check with min_depth up to ${r.depth} covers it: add one whose paths cover ${glob}, or set the rule's depth to none`);
    }
  });
  return out;
}

function valueAt(doc: Record<string, unknown> | null, path: string): unknown {
  let cur: unknown = doc;
  for (const k of path.split('.')) {
    if (!isObject(cur)) { return undefined; }
    cur = cur[k];
  }
  return cur;
}

export function gateKeysTouched(before: Record<string, unknown> | null, after: Record<string, unknown> | null, keys: string[]): string[] {
  return keys.filter(k => canonical(valueAt(before, k)) !== canonical(valueAt(after, k)));
}
