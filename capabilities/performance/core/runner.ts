/**
 * @fileoverview The run, in Bun: guard, prepare, start k6, adapt, write.
 *
 * Order matters. The guard runs first, and nothing reaches k6 when it refuses.
 * Every artifact lands in one output directory: `perf-input.json` (what was
 * asked), `summary.json` and `report.html` (k6's own), `junit.xml` and
 * `capability-run.json` (the C0 contract, which is the verdict).
 */

import type { RunRecord } from '../../_contract/index.ts';
import type { GuardVerdict, TargetsFile } from './guard.ts';
import type { PerfInput } from './perf-context.ts';
import type { ProfileName, Thresholds } from './profiles.ts';
import type { K6Summary } from './results.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { RUN_RECORD_SCHEMA, runBreaks, writeRunArtifacts } from '../../_contract/index.ts';
import { evaluateGuard, loadTargets } from './guard.ts';
import { durationSeconds, mergeThresholds, profileScenario, withAbortOnFail } from './profiles.ts';
import { adaptResults, indexThresholds, parseK6Version } from './results.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PERFORMANCE_ROOT = resolve(HERE, '..');

export interface Objective { id: string, metric: string, threshold: string, source: string }
export interface Objectives {
  rate: { value: number, source: string }
  objectives: Objective[]
}

export function loadObjectives(path: string): Objectives {
  const parsed = parseYaml(readFileSync(path, 'utf8')) as Partial<Objectives> | null;
  if (parsed === null || typeof parsed.rate?.value !== 'number' || !Array.isArray(parsed.objectives)) {
    throw new TypeError(`invalid objectives file ${path}: needs rate.value (number) and objectives (list)`);
  }
  const ids = new Set<string>();
  for (const objective of parsed.objectives) {
    if (typeof objective.id !== 'string' || typeof objective.metric !== 'string' || typeof objective.threshold !== 'string' || typeof objective.source !== 'string') {
      throw new TypeError(`invalid objective in ${path}: id, metric, threshold and source are required (use source: assumed when there is none)`);
    }
    if (ids.has(objective.id)) { throw new Error(`duplicate objective id ${objective.id}`); }
    ids.add(objective.id);
  }
  return { rate: { value: parsed.rate.value, source: parsed.rate.source ?? 'assumed' }, objectives: parsed.objectives };
}

export class GuardRefusal extends Error {
  constructor(readonly verdict: GuardVerdict) {
    super(`refused by the guard:\n${verdict.reasons.map(r => `  - ${r}`).join('\n')}`);
  }
}

export interface RunOptions {
  target: string
  profile: ProfileName
  scenario?: string
  outDir?: string
  /** Overrides `project/targets.yaml` (tests, self-test). */
  targets?: TargetsFile
  objectives?: Objectives
  scenarioPath?: string
  timeScale?: number
  rate?: number
  thinkTime?: number
  otel?: boolean
  ci?: boolean
  k6Bin?: string
  /** The process environment k6 inherits. Defaults to the current one. */
  processEnv?: NodeJS.ProcessEnv
}

export interface RunResult {
  record: RunRecord
  exitCode: number
  outDir: string
  files: { json: string, junit: string, summary: string, report: string | null }
  breaks: boolean
}

export function totalSeconds(executor: ReturnType<typeof profileScenario>): number {
  if (executor.stages !== undefined) { return executor.stages.reduce((sum, stage) => sum + durationSeconds(stage.duration), 0); }
  return executor.duration === undefined ? 0 : durationSeconds(executor.duration);
}

/** The thresholds of a run: mandatory signals, the project's objectives, and abort-on-fail for a breakpoint ramp. */
export function thresholdsFor(profile: ProfileName, objectives: Objective[]): Thresholds {
  const fromObjectives: Thresholds = {};
  for (const objective of objectives) { (fromObjectives[objective.metric] ??= []).push(objective.threshold); }
  const merged = mergeThresholds(fromObjectives);
  return profile === 'breakpoint' ? withAbortOnFail(merged, ['http_req_failed', 'http_req_duration']) : merged;
}

/** What k6 inherits, plus the dashboard export and the optional OpenTelemetry defaults. */
export function k6Environment(base: NodeJS.ProcessEnv, outDir: string, seconds: number, otel: boolean): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = {
    ...base,
    K6_WEB_DASHBOARD: 'true',
    K6_WEB_DASHBOARD_PORT: '-1',
    K6_WEB_DASHBOARD_EXPORT: join(outDir, 'report.html'),
    K6_WEB_DASHBOARD_PERIOD: seconds < 300 ? '1s' : '10s',
    PERF_INPUT: join(outDir, 'perf-input.json'),
  };
  if (otel) {
    const hasEndpoint = [merged.K6_OTEL_GRPC_EXPORTER_ENDPOINT, merged.K6_OTEL_HTTP_EXPORTER_ENDPOINT].some(v => v !== undefined && v !== '');
    if (!hasEndpoint) { merged.K6_OTEL_GRPC_EXPORTER_INSECURE ??= 'true'; }
    merged.K6_OTEL_METRIC_PREFIX ??= 'k6_';
  }
  return merged;
}

function gitCommit(sha: string | undefined): string {
  if (sha !== undefined && sha !== '') { return sha.slice(0, 12); }
  const result = Bun.spawnSync(['git', 'rev-parse', '--short=12', 'HEAD'], { cwd: PERFORMANCE_ROOT });
  return result.exitCode === 0 ? result.stdout.toString().trim() || 'unknown' : 'unknown';
}

export async function runPerformance(options: RunOptions): Promise<RunResult> {
  const processEnv = options.processEnv ?? process.env;
  const targets = options.targets ?? loadTargets(join(PERFORMANCE_ROOT, 'project', 'targets.yaml'));
  const verdict = evaluateGuard({ targets, target: options.target, profile: options.profile, ci: options.ci });
  if (!verdict.allowed || verdict.target === undefined) { throw new GuardRefusal(verdict); }
  const target = verdict.target;

  const scenario = options.scenario ?? 'browse';
  if (!/^[a-z0-9-]+$/.test(scenario)) { throw new Error(`scenario "${scenario}" must be lowercase letters, digits and dashes`); }
  const scriptPath = options.scenarioPath ?? join(PERFORMANCE_ROOT, 'project', 'scenarios', `${scenario}.perf.ts`);
  if (!existsSync(scriptPath)) { throw new Error(`scenario script not found: ${scriptPath}`); }

  const objectives = options.objectives ?? loadObjectives(join(PERFORMANCE_ROOT, 'project', 'objectives.yaml'));
  const rate = options.rate ?? objectives.rate.value;
  const executor = profileScenario(options.profile, { rate, timeScale: options.timeScale });
  const thresholds = thresholdsFor(options.profile, objectives.objectives);
  const seconds = totalSeconds(executor);

  const runId = `${options.target}-${options.profile}-${Date.now().toString(36)}`;
  const outDir = resolve(options.outDir ?? join(process.cwd(), 'reports', 'performance', runId));
  mkdirSync(outDir, { recursive: true });

  const input: PerfInput = {
    runId,
    scenario,
    profile: options.profile,
    baseUrl: target.base_url.replace(/\/+$/, ''),
    executor,
    thresholds,
    thinkTime: options.thinkTime ?? 1,
  };
  writeFileSync(join(outDir, 'perf-input.json'), `${JSON.stringify(input, null, 2)}\n`);

  const k6 = options.k6Bin ?? processEnv.K6_BIN ?? 'k6';
  const versionRun = Bun.spawnSync([k6, 'version']);
  if (versionRun.exitCode !== 0) { throw new Error(`k6 is not available (${k6}): install k6 2.x or set K6_BIN`); }
  const engineVersion = parseK6Version(versionRun.stdout.toString());

  const summaryPath = join(outDir, 'summary.json');
  const reportPath = join(outDir, 'report.html');
  const args = ['run', '--quiet', '--summary-export', summaryPath, ...(options.otel === true ? ['--out', 'opentelemetry'] : []), scriptPath];
  const startedAt = new Date();
  const child = Bun.spawn([k6, ...args], { env: k6Environment(processEnv, outDir, seconds, options.otel === true), stdout: 'inherit', stderr: 'inherit' });
  const exitCode = await child.exited;
  const endedAt = new Date();

  let summary: K6Summary | null = null;
  if (existsSync(summaryPath)) {
    try { summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as K6Summary; }
    catch { summary = null; }
  }
  const assumed = new Set(objectives.objectives.filter(o => o.source === 'assumed').map(o => o.id));
  const cases = adaptResults({
    exitCode,
    summary,
    index: indexThresholds(objectives.objectives),
    thresholds,
    assumed,
    durationMs: endedAt.getTime() - startedAt.getTime(),
  });

  const hasReport = existsSync(reportPath);
  const limitations: string[] = [];
  if (!hasReport) { limitations.push('No HTML report: k6 skips the export on very short runs, so the summary and JUnit are the evidence.'); }
  if (objectives.rate.source === 'assumed') { limitations.push(`The rate (${rate} iterations/s) is assumed, not measured from real traffic.`); }
  if (assumed.size > 0) { limitations.push(`Objectives without a source: ${[...assumed].join(', ')}.`); }
  if (options.timeScale !== undefined && options.timeScale !== 1) { limitations.push(`Durations were scaled by ${options.timeScale}: this checks the tooling, not the real profile.`); }

  const named = target.authorised_by !== null && target.authorised_by !== undefined && target.authorised_by !== '';
  const record: RunRecord = {
    schema: RUN_RECORD_SCHEMA,
    capability: 'performance',
    engine: 'k6',
    engineVersion,
    commit: gitCommit(processEnv.GITHUB_SHA),
    environment: options.target,
    profile: options.profile,
    scope: `scenario ${scenario}, ${options.profile} profile at ${rate} iterations/s, about ${Math.round(seconds)}s`,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    cases,
    ...(named
      ? { authorisation: { scope: `${options.target}: load up to ${target.max_profile}`, authorisedBy: target.authorised_by as string, authorisedOn: target.authorised_on ?? 'unrecorded', ...(target.reference ? { reference: target.reference } : {}) } }
      : {}),
    nativeResults: ['summary.json', ...(hasReport ? ['report.html'] : []), 'perf-input.json'],
    ...(limitations.length > 0 ? { limitations } : {}),
  };
  const files = writeRunArtifacts(outDir, record);
  return { record, exitCode, outDir, files: { ...files, summary: summaryPath, report: hasReport ? reportPath : null }, breaks: runBreaks(record) };
}
