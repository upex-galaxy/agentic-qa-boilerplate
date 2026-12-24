import type { RunRecord } from '../../_contract/index.ts';
import type { EngineId, Finding } from './finding.ts';
import type { Target, TargetsFile } from './guard.ts';
import type { Policy } from './policy.ts';
import type { Artifacts, AtcRun } from './results.ts';
import type { ScanContext } from './runners.ts';
import type { SecurityComponent } from './security-base.ts';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { atcsOf } from './atc.ts';
import { loadTargets, requireAllowed } from './guard.ts';
import { HttpProbe, ProbeError } from './http-probe.ts';
import { engineEntry } from './manifest.ts';
import { loadPolicy } from './policy.ts';
import { atcCase, buildRecord, scanCases, staleNotes, writeSecurityArtifacts } from './results.ts';
import { PROJECT_ROOT, scan } from './runners.ts';
import { surfaceOf } from './security-base.ts';

export interface CommonOptions {
  outDir?: string
  /** Overrides `project/policy.yaml` (tests, self-test). */
  policy?: Policy
  /** A check that could not run makes the run red. Defaults to true in CI. */
  strict?: boolean
  /** `YYYY-MM-DD`, for the ledger's expiry. Defaults to today in UTC. */
  today?: string
}

export interface TargetOptions extends CommonOptions {
  target: string
  targets?: TargetsFile
  active?: boolean
}

export interface RunResult {
  record: RunRecord
  findings: Finding[]
  outDir: string
  files: Artifacts
  breaks: boolean
}

function settle(options: CommonOptions): { policy: Policy, strict: boolean, today: string } {
  return {
    policy: options.policy ?? loadPolicy(join(PROJECT_ROOT, 'policy.yaml')),
    strict: options.strict ?? process.env.CI === 'true',
    today: options.today ?? new Date().toISOString().slice(0, 10),
  };
}

function outDirFor(options: CommonOptions, name: string): string {
  return resolve(options.outDir ?? join(process.cwd(), 'reports', 'security', `${name}-${Date.now().toString(36)}`));
}

function gitCommit(root: string): string {
  const sha = process.env.GITHUB_SHA;
  if (sha !== undefined && sha !== '') { return sha.slice(0, 12); }
  const result = Bun.spawnSync(['git', 'rev-parse', '--short=12', 'HEAD'], { cwd: root, stderr: 'ignore' });
  return result.exitCode === 0 ? result.stdout.toString().trim() || 'unknown' : 'unknown';
}

export async function loadComponents(dir = join(PROJECT_ROOT, 'checks')): Promise<SecurityComponent[]> {
  const files = readdirSync(dir).filter(f => f.endsWith('.security.ts')).sort();
  return Promise.all(files.map(async (file) => {
    const module = await import(join(dir, file)) as { default?: SecurityComponent };
    if (typeof module.default !== 'function') { throw new TypeError(`${file}: the component must be the default export`); }
    return module.default;
  }));
}

function resolveTarget(options: TargetOptions): Target {
  return requireAllowed({ targets: options.targets ?? loadTargets(join(PROJECT_ROOT, 'targets.yaml')), target: options.target, active: options.active });
}

export async function runHttp(options: TargetOptions & { components?: SecurityComponent[], timeoutMs?: number }): Promise<RunResult> {
  const target = resolveTarget(options);
  const { policy, strict, today } = settle(options);
  const startedAt = new Date();
  const probe = new HttpProbe({ baseUrl: target.base_url, active: options.active, timeoutMs: options.timeoutMs });
  const atcs = (options.components ?? await loadComponents()).flatMap(Component => atcsOf(new Component(probe, surfaceOf(target))));
  const repeated = atcs.find((a, i) => atcs.findIndex(b => b.id === a.id) !== i);
  if (repeated !== undefined) { throw new Error(`the ATC id ${repeated.id} is used twice`); }
  const selected = atcs.filter(a => !a.active || options.active === true);

  const runs: AtcRun[] = [];
  for (const atc of selected) {
    const begun = Date.now();
    try { runs.push({ id: atc.id, ...await atc.run(), durationMs: Date.now() - begun }); }
    catch (error) {
      const failure = error instanceof ProbeError
        ? { reason: error.reason, message: error.message }
        : { reason: 'tool' as const, message: `${atc.name} failed: ${error instanceof Error ? error.message : 'unknown error'}` };
      runs.push({ id: atc.id, findings: [], unjudged: [], failure, durationMs: Date.now() - begun });
    }
  }
  const judged = runs.map(run => atcCase(run, policy, today));
  const findings = runs.flatMap(run => run.findings);
  const complete = runs.every(run => run.failure === undefined && run.unjudged.length === 0);
  const skipped = atcs.filter(a => !selected.includes(a)).map(a => a.id);
  const version = engineEntry('http').testedVersion;
  const record = buildRecord({
    engine: 'kata-security-http',
    engineVersion: version,
    commit: gitCommit(PROJECT_ROOT),
    environment: options.target,
    profile: options.active === true ? 'active' : 'passive',
    scope: `HTTP checks on ${surfaceOf(target).publicPaths.length} public and ${surfaceOf(target).protectedPaths.length} protected path(s)`,
    startedAt,
    cases: judged.map(j => j.entry),
    coverage: { evaluated: selected.length, total: atcs.length, sampled: false },
    target,
    limitations: [
      ...(skipped.length > 0 ? [`Active checks not run: ${skipped.join(', ')}.`] : []),
      ...staleNotes(findings, policy, [{ engine: 'http', status: complete ? 'ok' : 'error' }]),
    ],
  });
  const outDir = outDirFor(options, `http-${options.target}`);
  const accepted = new Set(judged.flatMap(j => [...j.accepted]));
  const files = writeSecurityArtifacts(outDir, record, [{ tool: 'kata-security-http', version, findings, accepted, successful: complete }], strict);
  return { record, findings, outDir, files, breaks: files.breaks };
}

type ScanOptions = CommonOptions & Pick<ScanContext, 'exec' | 'which' | 'env' | 'platform' | 'timeoutMs'> & { engines: readonly EngineId[] };

async function runScans(options: ScanOptions, context: Pick<ScanContext, 'root' | 'target' | 'active'>, about: { environment: string, profile: string, scope: string }): Promise<RunResult> {
  const { policy, strict, today } = settle(options);
  const startedAt = new Date();
  const { exec, which, env, platform, timeoutMs } = options;
  const run = async (engine: EngineId) => scan(engine, { policy, exec, which, env, platform, timeoutMs, ...context });
  const scans = context.target === undefined
    ? await Promise.all(options.engines.map(run))
    : await options.engines.reduce<Promise<Array<Awaited<ReturnType<typeof scan>>>>>(async (done, engine) => [...await done, await run(engine)], Promise.resolve([]));
  const evaluated = scans.map(s => scanCases(s, policy, today));
  const findings = scans.flatMap(s => s.findings);
  const record = buildRecord({
    ...about,
    engine: scans.map(s => s.tool).join('+') || 'none',
    engineVersion: scans.map(s => `${s.tool} ${s.version}`).join(', ') || 'none',
    commit: gitCommit(context.root),
    startedAt,
    cases: evaluated.flatMap(e => e.cases),
    coverage: { evaluated: scans.filter(s => s.status === 'ok').length, total: scans.length, sampled: false },
    target: context.target,
    limitations: [...scans.flatMap(s => s.limitations), ...staleNotes(findings, policy, scans)],
  });
  const outDir = outDirFor(options, about.profile);
  const sections = scans.map((s, i) => ({ tool: s.tool, version: s.version, findings: s.findings, accepted: evaluated[i].accepted, successful: s.status === 'ok' }));
  const files = writeSecurityArtifacts(outDir, record, sections, strict);
  return { record, findings, outDir, files, breaks: files.breaks };
}

export async function runCode(options: ScanOptions & { root?: string }): Promise<RunResult> {
  const root = resolve(options.root ?? process.cwd());
  return runScans(options, { root }, { environment: 'repository', profile: 'code', scope: 'source code, credentials and dependencies of the repository' });
}

export async function runDast(options: ScanOptions & TargetOptions): Promise<RunResult> {
  const target = resolveTarget(options);
  const mode = options.active === true ? 'active' : 'passive';
  return runScans(options, { root: process.cwd(), target, active: options.active }, { environment: options.target, profile: `dast-${mode}`, scope: `${mode} scan of the running application` });
}
