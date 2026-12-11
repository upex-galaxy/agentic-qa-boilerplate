import type { ArtifactRef, AttestedCheck } from './attest.ts';
import type { AgenticCheck, LoadedContract } from './contract.ts';
import type { AgenticVerdict, CheckEnv } from './verify.ts';

import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { claimFor } from './attest.ts';
import { sha256 } from './contract.ts';
import { fileDepth, globMatch } from './depth.ts';
import { changedFiles, git, isCommit, isZeroOid, mergeBase, rangeCount } from './git.ts';
import { DiffTooLarge, MAX_DIFF_BYTES, patchId } from './patch-id.ts';
import { scrubLine } from './record.ts';
import { isTestFile } from './test-discovery.ts';
import { changeDepthWithKeys, findEvidenceCommit, MAX_COMMITS, pairCoverage, pairKey } from './verify.ts';

export const PLAN_SCHEMA = 'edd-plan/1';
export const RUN_SCHEMA = 'edd-run/1';
export const RUN_WORKFLOW = '.github/workflows/edd-run.yml';
export const RUN_MANIFEST = 'run-manifest.json';
export const RUN_CHECKS_DIR = 'checks';
export const STATIC_WORKFLOW = '.github/workflows/contract-checks.yml';
export const STATIC_RUN_FILE = 'run.json';
export const STATIC_FILES_DIR = 'files';
const RECORD_LINE = '- record sha256: ';
export const RUNNER_FILES = [RUN_WORKFLOW, '.github/workflows/edd-judge.yml', '.github/workflows/evidence.yml', STATIC_WORKFLOW, 'scripts/edd.ts', 'scripts/git-policy.ts', 'scripts/lib/edd/**', '**/bunfig.toml', 'package.json', 'bun.lock', 'bun.lockb', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', '**/tsconfig*.json'];
export const JUDGE = 'edd-judge';
export const CI_CHECK = 'edd/evidence';
export const CI_PUSH_CHECK = 'edd/evidence (push)';
export const ADVISORY_CHECK = 'edd/evidence (advisory)';
export const LEGACY_CHECK = 'edd/evidence (legacy)';
export const JUDGE_TOKEN_ENV = 'EDD_CHECK_TOKEN';

export function legacyComment(md: string): string {
  return md.replace('## Evidence', `## Evidence (legacy check, not required)\n\n> This comment comes from \`${LEGACY_CHECK}\`, which no ruleset requires, so its result does not block the merge. The required \`${CI_CHECK}\` is posted by the judge from the CI run: read it in the checks list.`);
}
export const JUDGE_APP_ENV = 'EDD_APP_ID';
export const JUDGE_CLIENT_ENV = 'EDD_APP_CLIENT_ID';
export const JUDGE_IDENTITY_ENV = 'EDD_JUDGE_IDENTITY';
export const JUDGE_DONE_ENV = 'EDD_JUDGE_DONE';
export const CI_ENV = 'local';
export const CI_DEPLOYED_ENVS: readonly string[] = ['staging'];
export const NO_CHANGED_TESTS = 'its cmd takes {changed} and nothing under its paths changed that could affect it';
export const FULL_RUN = 'its cmd runs in full, without {changed}';
const ATTESTABLE = new Set(['test-run', 'screenshots']);
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_OUTPUT = 60_000;
export interface ArtifactLimits { fileBytes: number, totalBytes: number, files: number }
export const ARTIFACT_LIMITS: ArtifactLimits = { fileBytes: 25 * 1024 * 1024, totalBytes: 250 * 1024 * 1024, files: 2000 };

export interface PlanEntry { id: string, kind: string, env: string, cmd: string | null, run: string | null, out: string, runnable: boolean, why: string | null, from_static?: string }

export function fromStaticWhy(c: AgenticCheck): string {
  return `from_static ${c.from_static ?? ''}: the judge reads the junit the static check ${c.from_static ?? ''} wrote in ${STATIC_WORKFLOW}, so EDD Run does not run the same suite again`;
}

export function notRunnable(c: AgenticCheck, env: string): string | null {
  if (c.from_static !== undefined) { return env === CI_ENV ? null : `from_static reads a static check, which runs on the CI runner only, not in ${env}`; }
  if (env !== CI_ENV && env !== c.ci_env) { return `runs against the ${env} deployment, which the CI run does not reach yet`; }
  if (env !== CI_ENV && !CI_DEPLOYED_ENVS.includes(env)) { return `its ci_env is ${env}, and ${RUN_WORKFLOW} runs checks against ${CI_DEPLOYED_ENVS.join(', ')} only`; }
  if (!ATTESTABLE.has(c.kind)) { return `a ${c.kind} check is not attestable by a tool`; }
  if (!c.cmd) { return 'the contract declares no cmd for it, so CI has nothing to run'; }
  return null;
}

export function takesChanged(c: AgenticCheck): boolean {
  return typeof c.cmd === 'string' && c.cmd.includes('{changed}');
}

export type ChangedScope = { mode: 'none' } | { mode: 'skip' } | { mode: 'changed', tests: string[] } | { mode: 'full', why: string };

export function changedScope(c: AgenticCheck, files: string[], loaded: LoadedContract, exists: (file: string) => boolean, escalated: string | null = null): ChangedScope {
  if (!takesChanged(c)) { return { mode: 'none' }; }
  if (escalated !== null) { return { mode: 'full', why: `${FULL_RUN}: ${escalated}` }; }
  const relevant = files.filter(f => fileDepth(f, loaded.contract.depth).depth !== 'none' && (!c.paths || c.paths.some(p => globMatch(p, f))));
  const other = relevant.filter(f => !isTestFile(f));
  const deleted = relevant.filter(f => isTestFile(f) && !exists(f));
  if (other.length > 0 || deleted.length > 0) {
    const why = [
      ...(other.length > 0 ? [`a file under its paths that is not a test changed (${other.slice(0, 5).join(', ')})`] : []),
      ...(deleted.length > 0 ? [`a test file was deleted (${deleted.slice(0, 5).join(', ')})`] : []),
    ].join(' and ');
    return { mode: 'full', why: `${FULL_RUN}: ${why}` };
  }
  return relevant.length > 0 ? { mode: 'changed', tests: relevant } : { mode: 'skip' };
}

export function fillChanged(cmd: string, scope: ChangedScope, quote: (s: string) => string): string {
  return cmd.replaceAll('{changed}', scope.mode === 'changed' ? scope.tests.map(quote).join(' ') : '');
}

export function fullRunMatches(cmd: string, ran: string | undefined): boolean {
  if (ran === undefined) { return false; }
  const parts = cmd.split(/(\{out\}|\{env\}|\{url\}|\{changed\})/);
  const pattern = parts.map((p) => {
    if (p === '{changed}') { return ''; }
    if (p === '{out}' || p === '{env}' || p === '{url}') { return '\\S*'; }
    return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  return new RegExp(`^${pattern}$`).test(ran);
}

export function ciSkipReason(c: AgenticCheck, env: string, scope: ChangedScope): string | null {
  const why = notRunnable(c, env);
  if (why !== null) { return why; }
  return scope.mode === 'skip' ? NO_CHANGED_TESTS : null;
}

export function ciEnvs(c: AgenticCheck, deep: boolean): string[] {
  if (c.ci_env !== undefined) { return [c.ci_env]; }
  if (deep) { return c.envs; }
  return [c.envs.includes(CI_ENV) ? CI_ENV : c.envs[0]].filter((e): e is string => typeof e === 'string');
}

export interface RunManifestCheck { id: string, env: string, exit: number, cmd?: string }
export interface RunManifest { schema: string, head_sha: string, base_sha: string, run_id: string, run_attempt: string, event: string, plan: { patch_id: string, contract_digest: string } | null, checks: RunManifestCheck[] }

const str = (v: unknown): v is string => typeof v === 'string';

export function readManifest(dir: string): { manifest: RunManifest } | { problem: string } {
  const path = join(dir, RUN_MANIFEST);
  if (!existsSync(path)) { return { problem: `the run artifact has no ${RUN_MANIFEST}` }; }
  const st = lstatSync(path);
  if (!st.isFile()) { return { problem: `${RUN_MANIFEST} is not a regular file` }; }
  if (st.size > MAX_MANIFEST_BYTES) { return { problem: `${RUN_MANIFEST} is over ${MAX_MANIFEST_BYTES} bytes` }; }
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); }
  catch { return { problem: `${RUN_MANIFEST} is not JSON` }; }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) { return { problem: `${RUN_MANIFEST} is not a JSON object` }; }
  const o = raw as Record<string, unknown>;
  if (o.schema !== RUN_SCHEMA) { return { problem: `${RUN_MANIFEST} schema is not ${RUN_SCHEMA}` }; }
  for (const k of ['head_sha', 'base_sha', 'run_id', 'run_attempt', 'event']) {
    if (!str(o[k])) { return { problem: `${RUN_MANIFEST} ${k} is not a string` }; }
  }
  if (!Array.isArray(o.checks)) { return { problem: `${RUN_MANIFEST} checks is not a list` }; }
  const checks: RunManifestCheck[] = [];
  for (const [i, c] of o.checks.entries()) {
    const e = c as Record<string, unknown> | null;
    if (e === null || typeof e !== 'object' || !str(e.id) || !str(e.env) || typeof e.exit !== 'number') { return { problem: `${RUN_MANIFEST} checks[${i}] needs a string id and env and a number exit` }; }
    checks.push({ id: e.id, env: e.env, exit: e.exit, ...(str(e.cmd) ? { cmd: e.cmd } : {}) });
  }
  const p = o.plan as Record<string, unknown> | null | undefined;
  const plan = p && typeof p === 'object' && str(p.patch_id) && str(p.contract_digest) ? { patch_id: p.patch_id, contract_digest: p.contract_digest } : null;
  return { manifest: { schema: RUN_SCHEMA, head_sha: o.head_sha as string, base_sha: o.base_sha as string, run_id: o.run_id as string, run_attempt: o.run_attempt as string, event: o.event as string, plan, checks } };
}

export function linksIn(dir: string): string[] {
  const out: string[] = [];
  const scan = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) { out.push(relative(dir, p)); }
      else if (st.isDirectory()) { scan(p); }
    }
  };
  if (lstatSync(dir).isSymbolicLink()) { return ['.']; }
  scan(dir);
  return out;
}

function filesIn(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    const st = lstatSync(p);
    if (st.isDirectory()) { out.push(...filesIn(p)); }
    else if (st.isFile()) { out.push(p); }
  }
  return out;
}

export function artifactLimitProblem(dir: string, limits: ArtifactLimits = ARTIFACT_LIMITS): string | null {
  let files = 0;
  let total = 0;
  const scan = (d: string): string | null => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isDirectory()) {
        const inner = scan(p);
        if (inner !== null) { return inner; }
        continue;
      }
      files++;
      total += st.size;
      if (st.size > limits.fileBytes) { return `the run artifact file ${relative(dir, p)} is ${st.size} bytes, over the ${limits.fileBytes}-byte cap per file: refused`; }
      if (files > limits.files) { return `the run artifact holds over ${limits.files} files: refused`; }
      if (total > limits.totalBytes) { return `the run artifact is over ${limits.totalBytes} bytes in all: refused`; }
    }
    return null;
  };
  return scan(dir);
}

export function plannedBase(dir: string | null): string | null {
  if (dir === null || !existsSync(dir)) { return null; }
  const read = readManifest(dir);
  return 'manifest' in read && /^[0-9a-f]{40}$/.test(read.manifest.base_sha) ? read.manifest.base_sha : null;
}

export function readStaticRun(root: string | null, id: string): StaticRun | null {
  if (root === null || !/^[\w.-]+$/.test(id)) { return null; }
  const file = join(root, id, STATIC_RUN_FILE);
  if (!existsSync(file) || !lstatSync(file).isFile()) { return null; }
  let o: Record<string, unknown>;
  try { o = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; }
  catch { return null; }
  if (o === null || typeof o !== 'object' || !str(o.path) || !str(o.head_sha) || !str(o.event) || (typeof o.id !== 'string' && typeof o.id !== 'number')) { return null; }
  const files = join(root, id, STATIC_FILES_DIR);
  const prs = Array.isArray(o.pull_requests) ? o.pull_requests as unknown[] : [];
  const baseRefs = [...new Set(prs.map(p => (p !== null && typeof p === 'object' ? (p as Record<string, unknown>).base_ref : null)).filter(str))];
  return { id: String(o.id), path: o.path, headSha: o.head_sha, event: o.event, headBranch: str(o.head_branch) ? o.head_branch : null, baseRefs, conclusion: typeof o.conclusion === 'string' && o.conclusion !== '' ? String(o.conclusion) : null, dir: existsSync(files) ? files : null };
}

function bindingProblem(s: StaticRun, b: StaticBinding | undefined, event: string): string | null {
  if (b === undefined) { return `the judge named no branch or base to bind the static run ${s.id} to: refused`; }
  if (b.headBranch === null || s.headBranch !== b.headBranch) { return `the static run ${s.id} ran on the branch ${s.headBranch ?? 'none'}, EDD Run on ${b.headBranch ?? 'none'}`; }
  if (event !== 'pull_request') { return null; }
  if (b.baseRefs.length !== 1) { return `the open pull requests with this head target ${b.baseRefs.length} base branches (${b.baseRefs.join(', ') || 'none'}), and a run of ${STATIC_WORKFLOW} does not name the pull request that started it, so it cannot be bound to the base ${b.baseRef ?? 'none'}: refused, keep one base per head`; }
  if (s.baseRefs.length > 0 && (b.baseRef === null || !s.baseRefs.includes(b.baseRef))) { return `the static run ${s.id} ran for the base ${s.baseRefs.join(', ')}, the judgement is for ${b.baseRef ?? 'no base'}`; }
  return null;
}

function isStaticWorkflow(path: string): boolean {
  return path === STATIC_WORKFLOW || path.startsWith(`${STATIC_WORKFLOW}@`);
}

function staticProblems(input: RunEvidenceInput, v: RunVerdict, pairs: CheckEnv[]): string[] {
  const { head, run } = input;
  const out: string[] = [];
  for (const { check: c, env } of pairs) {
    const sid = c.from_static ?? '';
    const at = `${c.id}/${env} (from_static ${sid})`;
    const s = input.statics ? input.statics(sid) : null;
    if (s === null) { out.push(`${at}: no run of ${STATIC_WORKFLOW} for this head was read, so the junit of ${sid} is missing: re-run the judge once EDD Contract Checks completed`); continue; }
    if (!isStaticWorkflow(s.path)) { out.push(`${at}: the static run ${s.id} came from ${s.path || 'an unnamed workflow'}, not ${STATIC_WORKFLOW}`); continue; }
    if (s.headSha !== head) { out.push(`${at}: the static run ${s.id} is of ${s.headSha.slice(0, 12)}, the judged head is ${head.slice(0, 12)}`); continue; }
    if (s.event !== run.event) { out.push(`${at}: the static run ${s.id} ran on ${s.event}, EDD Run on ${run.event}`); continue; }
    const unbound = bindingProblem(s, input.staticBinding, run.event);
    if (unbound !== null) { out.push(`${at}: ${unbound}`); continue; }
    if (s.conclusion !== 'success') { out.push(`${at}: the ${sid} job of the static run ${s.id} ended ${s.conclusion ?? 'without a conclusion'}`); }
    if (s.dir === null || !existsSync(s.dir)) { out.push(`${at}: the static run ${s.id} left no artifact for ${sid}`); continue; }
    const links = linksIn(s.dir);
    if (links.length > 0) { out.push(`${at}: the static artifact holds symbolic links (${links.slice(0, 5).join(', ')}): refused`); continue; }
    const tooBig = artifactLimitProblem(s.dir, input.limits?.artifact);
    if (tooBig !== null) { out.push(`${at}: ${tooBig}`); continue; }
    const claim = claimFor(c, env, s.dir);
    if ('problem' in claim) { out.push(`${at}: ${claim.problem}`); }
    const artifacts: ArtifactRef[] = filesIn(s.dir).map((f) => {
      const bytes = readFileSync(f);
      return { path: relative(s.dir as string, f), sha256: sha256(bytes), bytes: bytes.length };
    });
    v.checks.push({ id: c.id, verdict: s.conclusion === 'success' && !('problem' in claim) ? 'pass' : 'fail', verdict_by: JUDGE, env, artifacts, ...('claim' in claim ? { claim: `${claim.claim}; from the static run ${s.id} of ${STATIC_WORKFLOW}` } : {}) });
  }
  out.push(...pairCoverage(pairs, v.checks, v.depth, `the static runs of ${STATIC_WORKFLOW}`));
  return out;
}

export function isRunWorkflow(path: string): boolean {
  return path === RUN_WORKFLOW || path.startsWith(`${RUN_WORKFLOW}@`);
}

export function runnerFilesChanged(files: string[]): string[] {
  return files.filter(f => RUNNER_FILES.some(p => globMatch(p, f)));
}

export interface RunMeta { id: string, attempt: number, path: string, event: string, headSha: string }
export interface StaticRun { id: string, path: string, headSha: string, event: string, headBranch: string | null, baseRefs: string[], conclusion: string | null, dir: string | null }
export interface StaticBinding { headBranch: string | null, baseRef: string | null, baseRefs: string[] }
export interface RunEvidenceInput {
  cwd: string
  base: string
  head: string
  loaded: LoadedContract
  dir: string | null
  run: RunMeta
  statics?: (id: string) => StaticRun | null
  staticBinding?: StaticBinding
  exists?: (file: string) => boolean
  limits?: { commits?: number, diffBytes?: number, artifact?: ArtifactLimits }
}
export type RunSource = 'ci-run' | 'ci-run+evidence-commit';
export interface SignedNeed extends CheckEnv { why: string }
export interface RunVerdict extends AgenticVerdict { source: RunSource, run: RunMeta, runnerFiles: string[], review: string | null, skipped: string[], fullRuns: string[], fromCi: string[], fromSigned: string[], signedNeeded: SignedNeed[] }

export function signedNeedProblem(n: SignedNeed): string {
  return `${pairKey(n)}: ${n.why}; CI cannot run it, so a signed evidence commit in the range must cover it (until it gets a CI runner)`;
}

const REVIEW_DEPTHS = new Set(['standard', 'deep']);

export function reviewReason(depth: string, runnerFiles: string[]): string | null {
  const why = [
    ...(REVIEW_DEPTHS.has(depth) ? [`depth ${depth}`] : []),
    ...(runnerFiles.length > 0 ? [`the change edits the CI runner's own files (${runnerFiles.slice(0, 5).join(', ')})`] : []),
  ];
  return why.length > 0 ? `required by the delivery skill before merge: ${why.join('; ')}` : null;
}

export function verifyRunEvidence(input: RunEvidenceInput): RunVerdict {
  const { cwd, base, head, loaded, run } = input;
  const v: RunVerdict = { ok: false, required: [], depth: 'none', depthReasons: [], patchId: 'unknown', evidenceCommit: null, signature: 'absent', signer: null, checks: [], problems: [], source: 'ci-run', run, runnerFiles: [], review: null, skipped: [], fullRuns: [], fromCi: [], fromSigned: [], signedNeeded: [] };
  const problems = v.problems;
  if (!isRunWorkflow(run.path)) {
    problems.push(`the run came from ${run.path || 'an unnamed workflow'}, not ${RUN_WORKFLOW}: only that workflow's runs are judged`);
    return v;
  }
  if (run.headSha !== head) {
    problems.push(`the run is of ${run.headSha.slice(0, 12)}, the judged head is ${head.slice(0, 12)}`);
    return v;
  }
  const maxCommits = input.limits?.commits ?? MAX_COMMITS;
  const count = rangeCount(cwd, base, head);
  if (count > maxCommits) {
    problems.push(`the range has ${count} commits, over the ${maxCommits}-commit cap: verification refused, split the change`);
    return v;
  }
  try { v.patchId = patchId(cwd, base, head, input.limits?.diffBytes ?? MAX_DIFF_BYTES); }
  catch (e) {
    if (!(e instanceof DiffTooLarge)) { throw e; }
    problems.push(`${e.message}; verification refused`);
    return v;
  }
  const files = changedFiles(cwd, base, head);
  const keyed = changeDepthWithKeys(cwd, base, files, head, loaded);
  v.depth = keyed.depth;
  v.depthReasons = [...keyed.reasons];
  v.required = keyed.required.map(r => r.id);
  v.runnerFiles = runnerFilesChanged(files);
  if (v.runnerFiles.length > 0) {
    v.depthReasons.push(`the change edits the CI runner's own files (${v.runnerFiles.slice(0, 5).join(', ')}), so the run executed the change's runner and its output alone proves nothing: the review agent must pass it before merge`);
  }
  v.review = reviewReason(v.depth, v.runnerFiles);
  const exists = input.exists ?? ((f: string) => git(cwd, ['cat-file', '-e', `${head}:${f}`]).code === 0);
  const skippedEnvs = new Set<string>();
  const scopeOf = (c: AgenticCheck): ChangedScope => changedScope(c, keyed.files, loaded, exists, keyed.escalated);
  for (const c of keyed.required) {
    const scope = scopeOf(c);
    if (scope.mode === 'full') { v.fullRuns.push(`${c.id}: ${scope.why}; the run must have run it, or the check fails`); }
    for (const env of ciEnvs(c, v.depth === 'deep')) {
      if (ciSkipReason(c, env, scope) === NO_CHANGED_TESTS) {
        skippedEnvs.add(`${c.id}/${env}`);
        v.skipped.push(`${c.id}/${env}: ${NO_CHANGED_TESTS}, so the plan ran nothing for it and the judge requires nothing`);
      }
    }
  }
  const full = new Set(keyed.required.filter(c => scopeOf(c).mode === 'full').map(c => c.id));
  const pairs: CheckEnv[] = keyed.required.flatMap(c => ciEnvs(c, v.depth === 'deep').map(env => ({ check: c, env })));
  for (const p of pairs) {
    const why = notRunnable(p.check, p.env);
    if (why !== null) { v.signedNeeded.push({ ...p, why }); }
  }
  const signed = new Set(v.signedNeeded.map(pairKey));
  const covered = pairs.filter(p => !signed.has(pairKey(p)) && !skippedEnvs.has(pairKey(p)));
  const staticPairs = covered.filter(p => p.check.from_static !== undefined);
  const ciPairs = covered.filter(p => p.check.from_static === undefined);
  v.fromCi = covered.map(pairKey);
  v.fromSigned = v.signedNeeded.map(pairKey);
  if (ciPairs.length > 0) { problems.push(...checkProblems(input, v, ciPairs, full)); }
  if (staticPairs.length > 0) { problems.push(...staticProblems(input, v, staticPairs)); }
  problems.push(...v.signedNeeded.map(signedNeedProblem));
  v.problems = [...new Set(problems)];
  v.ok = v.problems.length === 0;
  return v;
}

function checkProblems(input: RunEvidenceInput, v: RunVerdict, pairs: CheckEnv[], full: Set<string>): string[] {
  const { head, loaded, run, dir } = input;
  const ids = [...new Set(pairs.map(p => p.check.id))].join(', ');
  if (dir === null || !existsSync(dir)) { return [`depth ${v.depth} requires ${ids} and the run ${run.id} left no artifact to read: rerun EDD Run`]; }
  const links = linksIn(dir);
  if (links.length > 0) { return [`the run artifact holds symbolic links (${links.slice(0, 5).join(', ')}): refused, the judge reads only regular files`]; }
  const tooBig = artifactLimitProblem(dir, input.limits?.artifact);
  if (tooBig !== null) { return [tooBig]; }
  const read = readManifest(dir);
  if ('problem' in read) { return [read.problem]; }
  const m = read.manifest;
  const out: string[] = [];
  if (m.head_sha !== head) { out.push(`${RUN_MANIFEST} names head ${m.head_sha.slice(0, 12)}, the run is of ${head.slice(0, 12)}`); }
  if (m.run_id !== run.id) { out.push(`${RUN_MANIFEST} names run ${m.run_id}, the artifact was downloaded from run ${run.id}`); }
  if (m.plan?.contract_digest !== loaded.digest) { out.push(`the run planned against contract ${m.plan?.contract_digest ?? 'none'}; the base contract is ${loaded.digest}: rerun EDD Run`); }
  if (m.plan?.patch_id !== v.patchId) { out.push(`the run measured patch id ${m.plan?.patch_id ?? 'none'}, the change is ${v.patchId}: rerun EDD Run`); }
  for (const { check: c, env } of pairs) {
    const ran = m.checks.find(x => x.id === c.id && x.env === env);
    if (!ran) { out.push(`${c.id}/${env}: ${RUN_MANIFEST} lists no run of this check`); continue; }
    if (full.has(c.id) && c.cmd && !fullRunMatches(c.cmd, ran.cmd)) { out.push(`${c.id}/${env}: ${FULL_RUN}, and the run ran ${ran.cmd === undefined ? 'no command it named' : `\`${ran.cmd.slice(0, 200)}\``} instead`); }
    const envDir = join(dir, RUN_CHECKS_DIR, c.id, env);
    if (!existsSync(envDir)) { out.push(`${c.id}/${env}: the run left no ${RUN_CHECKS_DIR}/${c.id}/${env}/ folder`); continue; }
    const claim = claimFor(c, env, envDir);
    if (ran.exit !== 0) { out.push(`${c.id}/${env}: its command exited ${ran.exit}`); }
    if ('problem' in claim) { out.push(`${c.id}/${env}: ${claim.problem}`); }
    const artifacts: ArtifactRef[] = filesIn(envDir).map((f) => {
      const bytes = readFileSync(f);
      return { path: relative(envDir, f), sha256: sha256(bytes), bytes: bytes.length };
    });
    const check: AttestedCheck = { id: c.id, verdict: ran.exit === 0 && !('problem' in claim) ? 'pass' : 'fail', verdict_by: JUDGE, env, artifacts, ...('claim' in claim ? { claim: claim.claim } : {}) };
    v.checks.push(check);
  }
  out.push(...pairCoverage(pairs, v.checks, v.depth, `the CI run ${run.id}`));
  return out;
}

export function judgeRange(input: RunEvidenceInput & { signed: (cover: SignedNeed[]) => AgenticVerdict }): RunVerdict {
  const ci = verifyRunEvidence(input);
  const evidence = findEvidenceCommit(input.cwd, input.base, input.head);
  if (evidence === null) { return ci; }
  if (ci.signedNeeded.length === 0) {
    return { ...ci, depthReasons: [...ci.depthReasons, `the signed evidence commit ${evidence.slice(0, 12)} in the range does not count: CI runs every check this change requires, and a signed commit never stands in for a check CI can run`] };
  }
  const s = input.signed(ci.signedNeeded);
  const own = new Set(ci.signedNeeded.map(signedNeedProblem));
  const problems = [...new Set([...ci.problems.filter(p => !own.has(p)), ...s.problems])];
  const reasons = [...ci.depthReasons, ...s.depthReasons.filter(r => !ci.depthReasons.includes(r)), `split coverage: CI covers ${ci.fromCi.length > 0 ? ci.fromCi.join(', ') : 'nothing'}; the signed evidence commit ${evidence.slice(0, 12)} covers only ${ci.fromSigned.join(', ')}, the checks CI cannot run`];
  return { ...ci, ok: problems.length === 0, source: 'ci-run+evidence-commit', evidenceCommit: s.evidenceCommit, signature: s.signature, signer: s.signer, checks: [...ci.checks, ...s.checks], problems, depthReasons: reasons };
}

export function pagedList<T>(fetchPage: (page: number) => T[] | null, perPage = 100, maxPages = 20): T[] | null {
  const all: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const got = fetchPage(page);
    if (!Array.isArray(got)) { return null; }
    all.push(...got);
    if (got.length < perPage) { return all; }
  }
  return null;
}

export interface PullRef { number: number, base: { ref: string, sha: string }, head: { sha: string } }
export interface WorkflowRun {
  id?: number
  run_attempt?: number
  path?: string
  event?: string
  head_sha?: string
  head_branch?: string | null
  conclusion?: string | null
  created_at?: string
  updated_at?: string
  run_started_at?: string
  pull_requests?: PullRef[]
}
export interface WorkflowRunEvent { action?: string, workflow_run?: WorkflowRun, repository?: { id?: number, full_name?: string, default_branch?: string } }

export const NO_VERDICT_CONCLUSIONS = ['cancelled', 'timed_out', 'skipped'];

export interface PullContext { kind: 'judge', event: 'pull_request', run: RunMeta, head: string, prs: PullRef[], note: string | null, ended: string | null }
export interface PushContext { kind: 'judge', event: 'push', run: RunMeta, head: string, branch: string | null, note: null, ended: string | null }
export type RunContext = PullContext | PushContext | { kind: 'skip', reason: string } | { kind: 'refuse', problem: string };

export function runContext(ev: WorkflowRunEvent, pullsForHead: ((sha: string) => PullRef[] | null) | null): RunContext {
  const wr = ev.workflow_run;
  if (!wr || typeof wr.id !== 'number' || typeof wr.head_sha !== 'string' || !/^[0-9a-f]{40}$/.test(wr.head_sha)) { return { kind: 'refuse', problem: 'the event carries no workflow_run with a numeric id and a full head_sha' }; }
  const run: RunMeta = { id: String(wr.id), attempt: typeof wr.run_attempt === 'number' ? wr.run_attempt : 1, path: wr.path ?? '', event: wr.event ?? '', headSha: wr.head_sha };
  if (!isRunWorkflow(run.path)) { return { kind: 'refuse', problem: `workflow_run ${run.id} came from ${run.path || 'an unnamed workflow'}, not ${RUN_WORKFLOW}: a workflow of the same name elsewhere is never judged` }; }
  const ended = typeof wr.conclusion === 'string' && NO_VERDICT_CONCLUSIONS.includes(wr.conclusion) ? `EDD Run ${run.id} attempt ${run.attempt} ended ${wr.conclusion} without a verdict` : null;
  if (run.event === 'push') { return { kind: 'judge', event: 'push', run, head: run.headSha, branch: wr.head_branch ?? null, note: null, ended }; }
  if (run.event !== 'pull_request') { return { kind: 'skip', reason: `EDD Run ran on ${run.event || 'no event'}; the judge handles pull_request and push runs` }; }
  const own = (wr.pull_requests ?? []).filter(p => p.head?.sha === run.headSha);
  const found = pullsForHead ? pullsForHead(run.headSha) : null;
  if (pullsForHead !== null && found === null) { return { kind: 'refuse', problem: `the open pull requests could not be read, so every pull request with head ${run.headSha.slice(0, 12)} cannot be judged` }; }
  if (found === null && own.length === 0) { return { kind: 'refuse', problem: `workflow_run.pull_requests is empty (a fork pull request) and the open pull requests could not be read to map ${run.headSha.slice(0, 12)} to one` }; }
  const byNumber = new Map<number, PullRef>();
  for (const p of [...own, ...(found ?? []).filter(x => x.head?.sha === run.headSha)]) { byNumber.set(p.number, p); }
  const prs = [...byNumber.values()].sort((a, b) => a.number - b.number);
  if (prs.length === 0) { return { kind: 'skip', reason: `no open pull request has head ${run.headSha.slice(0, 12)} any more` }; }
  const note = own.length === 0 ? `pull request(s) ${prs.map(p => `#${p.number}`).join(', ')} found through the pulls API (workflow_run.pull_requests was empty, as for a fork)` : null;
  return { kind: 'judge', event: 'pull_request', run, head: run.headSha, prs, note, ended };
}

export interface BaseTip { ref: string, tip: string | null }

export function protectedBaseTips(prs: PullRef[], protectedBranches: string[], tipOf: (ref: string) => string | null): BaseTip[] {
  return [...new Set(prs.filter(p => protectedBranches.includes(p.base.ref)).map(p => p.base.ref))].map(ref => ({ ref, tip: tipOf(ref) }));
}

export interface PullGroup { ref: string, tip: string, prs: PullRef[] }
export interface PullJudgement { groups: PullGroup[], advisory: PullRef[], problems: string[], notes: string[] }

export const BASE_MOVED = 'base moved: push again or re-run EDD Run on the new base';

const listed = (prs: PullRef[]): string => prs.map(p => `#${p.number}`).join(', ');

export function pullsToJudge(prs: PullRef[], protectedBranches: string[], plannedBase: string | null, tipOf: (ref: string) => string | null): PullJudgement {
  const into = prs.filter(p => protectedBranches.includes(p.base.ref));
  const other = prs.filter(p => !protectedBranches.includes(p.base.ref));
  const notes: string[] = [];
  const problems: string[] = [];
  const planned = (p: PullRef): boolean => plannedBase === null || plannedBase === (tipOf(p.base.ref) ?? p.base.sha) || plannedBase === p.base.sha;
  const advisory = other.filter(planned);
  for (const p of other) {
    notes.push(`pull request #${p.number} targets ${p.base.ref}, which the default-branch contract does not protect: ${planned(p) ? `judged for the advisory ${ADVISORY_CHECK} only` : 'not judged by this run, which planned against another base'}, never for ${CI_CHECK}`);
  }
  if (into.length === 0) { return { groups: [], advisory, problems, notes }; }
  const groups: PullGroup[] = [];
  for (const ref of [...new Set(into.map(p => p.base.ref))]) {
    const members = into.filter(p => p.base.ref === ref);
    const tip = tipOf(ref);
    if (tip === null) { problems.push(`the current tip of ${ref}, the base of ${listed(members)}, is not in the checkout, so ${CI_CHECK} cannot be judged for it`); }
    else { groups.push({ ref, tip, prs: members }); }
  }
  if (plannedBase !== null && !groups.some(g => g.tip === plannedBase) && other.some(p => p.base.sha === plannedBase || tipOf(p.base.ref) === plannedBase)) {
    notes.push(`this run planned against ${plannedBase.slice(0, 12)}, the base of ${listed(advisory)}: it judges no pull request into a protected branch, and their own EDD Run posts ${CI_CHECK}`);
    return { groups: [], advisory, problems: [], notes };
  }
  const ours = plannedBase === null ? null : groups.find(g => g.tip === plannedBase) ?? null;
  for (const g of groups) {
    if (plannedBase === null || g.tip === plannedBase) { continue; }
    problems.push(ours === null
      ? `${BASE_MOVED}: this run planned against ${plannedBase.slice(0, 12)}, and ${g.ref}, the base of ${listed(g.prs)}, is now at ${g.tip.slice(0, 12)}`
      : `${listed(g.prs)} into ${g.ref} (now at ${g.tip.slice(0, 12)}) was not planned by this run, which planned against the tip of ${ours.ref}; ${CI_CHECK} on a head shared by pull requests into different protected branches passes only when every one passes from one run: close or retarget all but one`);
  }
  if (groups.length > 1) { notes.push(`${CI_CHECK} on this head passes only when the judgement against every protected base passes: ${groups.map(g => `${g.ref} (${listed(g.prs)})`).join(', ')}`); }
  return { groups, advisory, problems, notes };
}

export function everyJobSkipped(jobs: { conclusion?: string | null }[] | null): boolean {
  return Array.isArray(jobs) && jobs.length > 0 && jobs.every(j => j?.conclusion === 'skipped');
}

export const INTERRUPTED_CONCLUSIONS = ['cancelled', 'timed_out'];

export function editOnlyRun(conclusion: string | null | undefined, jobs: { conclusion?: string | null }[] | null): boolean {
  return !(typeof conclusion === 'string' && INTERRUPTED_CONCLUSIONS.includes(conclusion)) && everyJobSkipped(jobs);
}

export interface RunState { status?: string | null, conclusion?: string | null }
export interface JudgeRun { id?: number, status?: string | null }

export function judgesNothingVia(runAttempt: (runId: string, attempt: number) => RunState | null, runJobs: (runId: string, attempt: number) => { conclusion?: string | null }[] | null): (k: RunKey) => boolean {
  return (k) => {
    const state = runAttempt(String(k.id), k.attempt);
    return state !== null && editOnlyRun(state.conclusion, runJobs(String(k.id), k.attempt));
  };
}

export function runAndJudgeFinished(attempt: RunState | null, judges: JudgeRun[] | null, ownJudge: number | null): boolean | null {
  if (attempt === null || judges === null) { return null; }
  return attempt.status === 'completed' && judges.every(j => (ownJudge !== null && j.id === ownJudge) || j.status === 'completed');
}

export interface PushActivity { before?: string, after?: string, ref?: string, activity_type?: string }

export function pushJudged(policy: string): boolean {
  return policy === 'evidence' || policy === 'allowed';
}

export function pushBase(cwd: string, head: string, branch: string, activity: PushActivity[] | null, defaultTip: string): { base: string, why: string } | { problem: string } {
  if (activity === null) { return { problem: `the repository activity of ${branch} could not be read, so the push's before is unknown and the pushed range cannot be judged` }; }
  const push = activity.find(a => a?.after === head && (a.ref === `refs/heads/${branch}` || a.ref === branch));
  if (!push) { return { problem: `the repository activity of ${branch} lists no push whose after is ${head.slice(0, 12)}, so the pushed range cannot be judged` }; }
  const before = push.before ?? '';
  if (!/^[0-9a-f]{40}$/.test(before)) { return { problem: `the push to ${branch} reports no full before sha` }; }
  if (isZeroOid(before)) {
    const mb = mergeBase(cwd, defaultTip, head);
    if (mb === null) { return { problem: `the push created ${branch} with no history in common with the default branch, so the pushed range cannot be judged` }; }
    return { base: mb, why: `the push created ${branch}; base is its merge base ${mb.slice(0, 12)} with the default branch` };
  }
  if (!isCommit(cwd, before)) { return { problem: `the push's before ${before.slice(0, 12)} is not in the checkout` }; }
  if (git(cwd, ['merge-base', '--is-ancestor', before, head]).code !== 0) { return { problem: `the push to ${branch} was not a fast-forward of ${before.slice(0, 12)} (activity ${push.activity_type ?? 'unknown'}), so the pushed range cannot be judged` }; }
  return { base: before, why: `the push's before ${before.slice(0, 12)} from the repository activity (${push.activity_type ?? 'push'}): the whole pushed range is judged` };
}

export interface PostedCheck { id: number | null, url: string | null, appId: number | null, appSlug: string | null }
export type PostResult = { posted: PostedCheck } | { problem: string };
export interface ListedCheckRun { id?: number | null, name?: string | null, external_id?: string | null, app?: { id?: number, slug?: string } | null, status?: string | null, conclusion?: string | null, output?: { title?: string | null, summary?: string | null, text?: string | null } | null }
export interface JudgeHost {
  pullsForHead: (sha: string) => PullRef[] | null
  pushActivity: (branch: string) => PushActivity[] | null
  runJobs: (runId: string, attempt: number) => { conclusion?: string | null }[] | null
  runAttempt: (runId: string, attempt: number) => RunState | null
  judgeRuns: (runId: string) => JudgeRun[] | null
  checkRuns: (sha: string, name: string) => ListedCheckRun[] | null
  postCheck: (check: CheckRunPost) => PostResult
}

export interface RunKey { id: number, attempt: number }

function runKey(c: ListedCheckRun): RunKey | null {
  const m = /^edd-run:(\d+):(\d+)$/.exec(c?.external_id ?? '');
  return m ? { id: Number(m[1]), attempt: Number(m[2]) } : null;
}

function isMine(c: ListedCheckRun, identity: JudgeIdentity, appId: number | null): boolean {
  if (identity === 'actions') { return c.app?.slug === 'github-actions'; }
  return appId !== null ? c.app?.id === appId : c.app?.slug !== 'github-actions';
}

const later = (a: RunKey, b: RunKey): boolean => a.id > b.id || (a.id === b.id && a.attempt > b.attempt);
const same = (a: RunKey, b: RunKey): boolean => a.id === b.id && a.attempt === b.attempt;
const completed = (c: ListedCheckRun): boolean => c.status === undefined || c.status === null || c.status === 'completed';

interface MineCheck { c: ListedCheckRun, k: RunKey }

function mineOf(runs: ListedCheckRun[], identity: JudgeIdentity, appId: number | null): MineCheck[] {
  return runs.flatMap((c) => {
    const k = runKey(c);
    return k !== null && isMine(c, identity, appId) ? [{ c, k }] : [];
  });
}

function latestMark(mine: MineCheck[]): MineCheck | undefined {
  return mine.filter(x => typeof x.c.id === 'number').sort((x, y) => (y.c.id ?? 0) - (x.c.id ?? 0))[0];
}

function newerMark(mine: MineCheck[], self: RunKey, judgesNothing: (k: RunKey) => boolean = () => false): { k: RunKey, done: boolean } | null {
  const done = mine.find(x => completed(x.c) && later(x.k, self));
  const latest = latestMark(mine);
  const found = done ? { k: done.k, done: true } : latest && !completed(latest.c) && later(latest.k, self) ? { k: latest.k, done: false } : null;
  if (found === null || !judgesNothing(found.k)) { return found; }
  return newerMark(mine.filter(x => !same(x.k, found.k)), self, judgesNothing);
}

export function newerJudgement(runs: ListedCheckRun[], run: RunMeta, identity: JudgeIdentity, appId: number | null, judgesNothing?: (k: RunKey) => boolean): string | null {
  const newer = newerMark(mineOf(runs, identity, appId), { id: Number(run.id), attempt: run.attempt }, judgesNothing);
  if (newer === null) { return null; }
  return newer.done ? `EDD Run ${newer.k.id} attempt ${newer.k.attempt} already judged this head` : `EDD Run ${newer.k.id} attempt ${newer.k.attempt} marked this head in progress after this run`;
}

export function repostProblem(runs: ListedCheckRun[], self: RunKey, of: RunKey, identity: JudgeIdentity, appId: number | null): string | null {
  const latest = latestMark(mineOf(runs, identity, appId));
  if (latest !== undefined && !completed(latest.c) && (same(latest.k, self) || same(latest.k, of))) { return null; }
  const now = latest === undefined ? 'none of the judge\'s' : `EDD Run ${latest.k.id} attempt ${latest.k.attempt} (${completed(latest.c) ? latest.c.conclusion ?? 'completed' : 'in progress'})`;
  return `the latest mark on this head is ${now}, no longer the in-progress mark of EDD Run ${self.id} attempt ${self.attempt} or of EDD Run ${of.id} attempt ${of.attempt}, so the mark of EDD Run ${of.id} attempt ${of.attempt} is not posted again`;
}

export function judgedBase(c: ListedCheckRun): string | null {
  const m = /^- base: ([0-9a-f]{40})$/m.exec(c.output?.summary ?? '');
  return m ? m[1] : null;
}

export function judgedRef(c: ListedCheckRun): string | null {
  const m = /^- base ref: (\S+)$/m.exec(c.output?.summary ?? '');
  return m ? m[1] : null;
}

export function judgedRecord(summary: string): string | null {
  const lines = summary.split('\n');
  if (!lines[0]?.startsWith('Result: ') || lines[1] !== '') { return null; }
  for (let i = 2; i < lines.length && lines[i].startsWith('- '); i++) {
    if (lines[i].startsWith(RECORD_LINE)) { return lines[i].slice(RECORD_LINE.length); }
  }
  return null;
}

export type RecordAttestation = { checkRun: number, name: string, sha256: string } | { problem: string, sha256: string };

export function recordAttestation(bytes: Uint8Array | string, runs: ListedCheckRun[] | null, judgeApp: number | null): RecordAttestation {
  const digest = sha256(bytes);
  if (judgeApp === null) { return { problem: `the judge's app id is unknown (${JUDGE_APP_ENV} is not set and no rule binds ${CI_CHECK}), so no check run can attest the record: a check of any other app proves nothing`, sha256: digest }; }
  if (runs === null) { return { problem: 'the check runs of the record\'s subject could not be read', sha256: digest }; }
  const match = runs
    .filter(r => (r?.name === CI_CHECK || r?.name === CI_PUSH_CHECK) && r.app?.id === judgeApp && typeof r.id === 'number' && r.status === 'completed' && judgedRecord(r.output?.summary ?? '') === digest)
    .sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0];
  if (match === undefined) { return { problem: `no completed ${CI_CHECK} or ${CI_PUSH_CHECK} check run of the judge's app ${judgeApp} on the record's subject names record sha256 ${digest}: the record is not the one the judge wrote`, sha256: digest }; }
  return { checkRun: match.id as number, name: match.name as string, sha256: digest };
}

export const NOT_FORGERY_PROOF = 'posted with the workflow\'s GITHUB_TOKEN (the GitHub Actions app) because the judge\'s GitHub App is not set up (no EDD_APP_CLIENT_ID variable): not forgery-proof, a pull request\'s own workflow can post a check of the same name';

export type NoVerdictAction = { kind: 'none', why: string } | { kind: 'post', body: CheckRunPost, why: string, repost?: RunKey };

export function noVerdictAction(input: { name: string, head: string, run: RunMeta, reason: string, listed: ListedCheckRun[] | null, identity: JudgeIdentity, appId: number | null, bases: BaseTip[], editOnly?: boolean, finished?: (k: RunKey) => boolean | null, judgesNothing?: (k: RunKey) => boolean }): NoVerdictAction {
  const { name, head, run, reason, identity } = input;
  const fail = (why: string): NoVerdictAction => ({ kind: 'post', why, body: refusalPayload({ name, head, run, problems: [reason, why], identity }) });
  if (input.listed === null) { return fail(`the earlier ${name} checks on this head could not be read, so no earlier verdict can be restored: re-run EDD Run`); }
  const self = { id: Number(run.id), attempt: run.attempt };
  const mine = mineOf(input.listed, identity, input.appId);
  const newer = newerMark(mine, self, input.judgesNothing);
  if (newer) { return { kind: 'none', why: `EDD Run ${newer.k.id} attempt ${newer.k.attempt} ${newer.done ? 'already judged this head' : 'is judging this head after this run'}, so this run posts nothing` }; }
  const pending = mine.find(x => !completed(x.c) && later(self, x.k) && !mine.some(y => completed(y.c) && same(y.k, x.k)) && (input.finished === undefined || input.finished(x.k) === false));
  if (pending) {
    const why = `EDD Run ${pending.k.id} attempt ${pending.k.attempt} is still being judged on this head, and its judge posts the verdict; its in-progress mark is posted again so that the mark of this run does not hold that verdict back`;
    return { kind: 'post', why, repost: pending.k, body: inProgressPayload({ name, head, run: { ...run, id: String(pending.k.id), attempt: pending.k.attempt } }) };
  }
  if (input.bases.length !== 1) { return fail(`${input.bases.length === 0 ? 'no pull request with this head targets a protected branch' : `pull requests with this head target ${input.bases.length} protected branches (${input.bases.map(b => b.ref).join(', ')})`}, so no earlier verdict can be restored: re-run EDD Run`); }
  if (identity === 'app' && input.appId === null) { return fail(`the variable ${JUDGE_APP_ENV} is empty, so an earlier verdict of the judge's GitHub App cannot be told apart from another app's check and none is restored: set ${JUDGE_APP_ENV} and re-run EDD Run`); }
  const [b] = input.bases;
  const editOnly = input.editOnly === true;
  if (!editOnly && b.tip === null) { return fail(`the current tip of ${b.ref} is not in the checkout, so no earlier verdict can be restored: re-run EDD Run`); }
  const prior = mine
    .filter(x => completed(x.c) && !(x.k.id === self.id && x.k.attempt === self.attempt) && (x.c.conclusion === 'success' || x.c.conclusion === 'failure'))
    .sort((x, y) => (later(x.k, y.k) ? -1 : later(y.k, x.k) ? 1 : 0))[0];
  if (!prior) { return fail('no earlier verdict on this head can be restored: re-run EDD Run'); }
  const ref = judgedRef(prior.c);
  if (ref !== b.ref) { return fail(`the latest earlier verdict, from EDD Run ${prior.k.id} attempt ${prior.k.attempt}, was judged for ${ref === null ? 'a base branch it does not name' : ref}, not for ${b.ref}, so it does not stand: re-run EDD Run`); }
  const base = judgedBase(prior.c);
  if (!editOnly && base !== b.tip) { return fail(`the latest earlier verdict, from EDD Run ${prior.k.id} attempt ${prior.k.attempt}, was judged against ${base === null ? 'a base it does not name' : base.slice(0, 12)}, and ${b.ref} is now at ${(b.tip ?? '').slice(0, 12)}, so it does not stand: re-run EDD Run`); }
  const why = editOnly
    ? `restored the verdict of EDD Run ${prior.k.id} attempt ${prior.k.attempt}, judged for ${b.ref}: this run was a pull request edit that kept the base, so it judges nothing and the verdict stands as it would on a pull request nobody edited`
    : `restored the verdict of EDD Run ${prior.k.id} attempt ${prior.k.attempt}, judged against ${(b.tip ?? '').slice(0, 12)}, still the tip of ${b.ref}`;
  const note = `Restored by the judge of EDD Run ${run.id} attempt ${run.attempt}: ${reason}. ${why}, for this same head.${identity === 'actions' ? ` Not forgery-proof: ${NOT_FORGERY_PROOF}; the restored verdict is a check of the GitHub Actions app, no more trustworthy than any check of this name.` : ''}`;
  return {
    kind: 'post',
    why,
    body: {
      name,
      head_sha: head,
      status: 'completed',
      conclusion: prior.c.conclusion === 'success' ? 'success' : 'failure',
      external_id: prior.c.external_id ?? `edd-run:${prior.k.id}:${prior.k.attempt}`,
      output: { title: prior.c.output?.title ?? 'Restored', summary: (prior.c.output?.summary ?? '').slice(0, MAX_OUTPUT), text: `${note}\n\n${prior.c.output?.text ?? ''}`.slice(0, MAX_OUTPUT) },
    },
  };
}

export type CheckSender = (path: string, body: string, token: string) => unknown;

export type JudgeIdentity = 'app' | 'actions';

export function judgeIdentity(env: Record<string, string | undefined>): JudgeIdentity {
  return env[JUDGE_IDENTITY_ENV] === 'actions' ? 'actions' : 'app';
}

export function appCheckPoster(repo: string, token: string | null | undefined, send: CheckSender, expectedAppId: number | null = null, identity: JudgeIdentity = 'app'): (check: CheckRunPost) => PostResult {
  return (check) => {
    if (!token) { return { problem: identity === 'app' ? `the judge's GitHub App token (${JUDGE_TOKEN_ENV}) is not set, so ${check.name} is not posted: the workflow token never posts it` : `no token in ${JUDGE_TOKEN_ENV}, so ${check.name} is not posted` }; }
    const res = send(`repos/${repo}/check-runs`, JSON.stringify(check), token) as { id?: number, html_url?: string, app?: { id?: number, slug?: string } } | null;
    if (res === null || typeof res !== 'object') { return { problem: `posting ${check.name} on ${check.head_sha} failed` }; }
    const posted = { id: res.id ?? null, url: res.html_url ?? null, appId: res.app?.id ?? null, appSlug: res.app?.slug ?? null };
    if (identity === 'actions') { return { posted }; }
    if (posted.appSlug === 'github-actions') { return { problem: `${check.name} was posted by the GitHub Actions app, not by the judge's GitHub App: the token is the workflow's own` }; }
    if (expectedAppId !== null && posted.appId !== expectedAppId) { return { problem: `${check.name} was posted by app ${posted.appId ?? 'unknown'} (${posted.appSlug ?? '?'}), not by the judge's GitHub App ${expectedAppId} (${JUDGE_APP_ENV}): the ruleset does not accept it` }; }
    return { posted };
  };
}

export function judgeVariablesProblem(clientId: boolean | null, appId: boolean | null): string | null {
  if (clientId === null || appId === null || clientId === appId) { return null; }
  return clientId
    ? `the variable ${JUDGE_CLIENT_ENV} is set and ${JUDGE_APP_ENV} is empty: the judge posts ${CI_CHECK} as its GitHub App, but git:policy and promotion read no app id and expect ${CI_CHECK} from the GitHub Actions app; set ${JUDGE_APP_ENV} to the id of the judge's GitHub App`
    : `the variable ${JUDGE_APP_ENV} is set and ${JUDGE_CLIENT_ENV} is empty: the judge runs without its GitHub App and posts ${CI_CHECK} as the GitHub Actions app, while git:policy and the ruleset expect it from app ${JUDGE_APP_ENV}, so the required check never counts; set ${JUDGE_CLIENT_ENV} or clear ${JUDGE_APP_ENV}`;
}

export function judgeVariablesFromEnv(env: Record<string, string | undefined>): string | null {
  const known = (name: string): boolean | null => (env[name] === undefined ? null : (env[name] ?? '').trim() !== '');
  return judgeVariablesProblem(known(JUDGE_CLIENT_ENV), known(JUDGE_APP_ENV));
}

export function expectedJudgeApp(env: Record<string, string | undefined>): number | null {
  const n = Number((env[JUDGE_APP_ENV] ?? '').trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

export interface CheckRunPost {
  name: string
  head_sha: string
  status: 'completed' | 'in_progress'
  conclusion?: 'success' | 'failure'
  external_id: string
  output: { title: string, summary: string, text: string }
}

export function inProgressPayload(input: { name: string, head: string, run: RunMeta }): CheckRunPost {
  const summary = `The default branch's ${JUDGE} is judging EDD Run ${input.run.id} attempt ${input.run.attempt} of ${input.head}. Any earlier result on this head no longer stands: this check ends as success or failure, or the judge job's last step marks it failed.`;
  return { name: input.name, head_sha: input.head, status: 'in_progress', external_id: `edd-run:${input.run.id}:${input.run.attempt}`, output: { title: 'Judging', summary, text: summary } };
}

export function refusalPayload(input: { name: string, head: string, run: RunMeta, problems: string[], identity?: JudgeIdentity }): CheckRunPost {
  const summary = [
    `Result: FAIL for ${input.head}: the default branch's ${JUDGE} refused to judge EDD Run ${input.run.id} attempt ${input.run.attempt}, so no earlier result stands.`,
    '',
    'Problems:',
    ...input.problems.map(p => `- ${scrubLine(p)}`),
  ];
  return {
    name: input.name,
    head_sha: input.head,
    status: 'completed',
    conclusion: 'failure',
    external_id: `edd-run:${input.run.id}:${input.run.attempt}`,
    output: { title: 'FAIL: not judged', summary: summary.join('\n').slice(0, MAX_OUTPUT), text: (input.identity === 'actions' ? `Not forgery-proof: ${NOT_FORGERY_PROOF}.` : 'Posted by the judge\'s GitHub App, which a pull request cannot act as.').slice(0, MAX_OUTPUT) },
  };
}

export function checkRunPayload(input: { name: string, head: string, base: string, baseRef: string, verdict: RunVerdict, digest: string, contractFrom: string, recordSha256: string, notes: string[], identity?: JudgeIdentity }): CheckRunPost {
  const v = input.verdict;
  const pass = v.ok && v.problems.length === 0;
  const lines = [
    `Result: ${pass ? 'PASS' : 'FAIL'} for ${input.head}, judged by the default branch's ${JUDGE} from EDD Run ${v.run.id} attempt ${v.run.attempt}${v.source === 'ci-run+evidence-commit' ? ` and the signed evidence commit ${v.evidenceCommit ?? 'none'} for the checks CI cannot run` : ''}.`,
    '',
    `- base: ${input.base}`,
    `- base ref: ${input.baseRef}`,
    `- depth: ${v.depth}`,
    `- required: ${v.required.length > 0 ? v.required.join(', ') : 'none'}`,
    `- patch id: ${v.patchId}`,
    `- contract: ${input.digest} read from ${input.contractFrom}`,
    `- run: ${v.run.id} attempt ${v.run.attempt}, ${v.run.path}, event ${v.run.event}`,
    `- source: ${v.source}`,
    `- from CI: ${v.fromCi.length > 0 ? v.fromCi.join(', ') : 'none'}`,
    `- from the signed evidence commit: ${v.fromSigned.length > 0 ? `${v.fromSigned.join(', ')} (checks CI cannot run yet)` : 'none'}`,
    `${RECORD_LINE}${input.recordSha256}`,
    `- identity: ${input.identity === 'actions' ? NOT_FORGERY_PROOF : 'posted by the judge\'s GitHub App, which a pull request cannot act as'}`,
    `- runner files changed: ${v.runnerFiles.length > 0 ? v.runnerFiles.join(', ') : 'none'}`,
    `- review: ${v.review ?? 'not required by the delivery skill at this depth'}`,
    ...v.skipped.map(x => `- skipped: ${x}`),
    ...v.fullRuns.map(x => `- full run: ${x}`),
  ];
  if (v.problems.length > 0) { lines.push('', 'Problems:', ...v.problems.map(p => `- ${scrubLine(p)}`)); }
  const checks = v.checks.map(c => `- ${c.id}/${c.env}: ${c.verdict}${c.claim ? `, ${c.claim}` : ''}`);
  const text = [...(checks.length > 0 ? ['Checks:', ...checks, ''] : []), ...(input.notes.length > 0 ? ['Notes:', ...input.notes.map(n => `- ${n}`), ''] : []), 'What this proves: CI ran the checks the base contract requires on this head and the default branch\'s code judged their output. PR code can forge its own junit; it cannot choose the verdict, the required list or the run they came from.', ...(input.identity === 'actions' ? [`Not forgery-proof: ${NOT_FORGERY_PROOF}. Set up the judge's GitHub App to make it so.`] : [])];
  return {
    name: input.name,
    head_sha: input.head,
    status: 'completed',
    conclusion: pass ? 'success' : 'failure',
    external_id: `edd-run:${v.run.id}:${v.run.attempt}`,
    output: { title: `${pass ? 'PASS' : 'FAIL'}: depth ${v.depth}, ${v.required.length} required check(s)`, summary: lines.join('\n').slice(0, MAX_OUTPUT), text: text.join('\n').slice(0, MAX_OUTPUT) },
  };
}
