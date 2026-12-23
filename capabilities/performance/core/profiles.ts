/**
 * @fileoverview The six load profiles. A profile fixes the SHAPE of a run
 * (executor and stages); the numbers (the rate, the thresholds) come from the
 * project, because the boilerplate ships no universal latency target.
 *
 * Plain data and pure functions with no import of `k6/*`, so the same file runs
 * in Bun (guard, CLI, tests) and inside k6.
 */

export const PROFILES = ['smoke', 'load', 'stress', 'spike', 'soak', 'breakpoint'] as const;
export type ProfileName = (typeof PROFILES)[number];

/** From the least to the most intrusive. `max_profile` in `targets.yaml` allows everything up to and including it. */
export const PROFILE_ORDER: readonly ProfileName[] = ['smoke', 'load', 'spike', 'stress', 'soak', 'breakpoint'];

export interface Stage { duration: string, target: number }

export interface Scenario {
  executor: 'constant-vus' | 'ramping-arrival-rate' | 'constant-arrival-rate'
  exec?: string
  vus?: number
  duration?: string
  rate?: number
  timeUnit?: string
  startRate?: number
  stages?: Stage[]
  preAllocatedVUs?: number
  maxVUs?: number
  gracefulStop?: string
}

export interface Threshold { threshold: string, abortOnFail?: boolean, delayAbortEval?: string }
export type Thresholds = Record<string, Array<string | Threshold>>;

export interface ProfileParams {
  /** Expected steady traffic, in iterations per second. Comes from the project; an assumed value must be labelled so. */
  rate: number
  /** Multiplies every duration. 1 is the real shape; CI smoke checks of the tooling use a fraction. */
  timeScale?: number
}

export function isProfile(value: unknown): value is ProfileName {
  return typeof value === 'string' && (PROFILES as readonly string[]).includes(value);
}

/** Whether `profile` is at most as intrusive as `ceiling`. */
export function profileWithin(profile: ProfileName, ceiling: ProfileName): boolean {
  return PROFILE_ORDER.indexOf(profile) <= PROFILE_ORDER.indexOf(ceiling);
}

const UNITS: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600 };

/** `'90s'`, `'2m'`, `'1h'` or `'1m30s'` to seconds. */
export function durationSeconds(text: string): number {
  const parts = [...text.matchAll(/(\d+(?:\.\d+)?)(ms|[smh])/g)];
  if (parts.length === 0 || parts.map(p => p[0]).join('') !== text) { throw new Error(`invalid duration "${text}"`); }
  return parts.reduce((sum, part) => sum + Number(part[1]) * UNITS[part[2]], 0);
}

export function formatSeconds(seconds: number): string {
  return `${Math.max(1, Math.round(seconds))}s`;
}

function scaled(stages: Stage[], timeScale: number): Stage[] {
  return stages.map(stage => ({ target: stage.target, duration: formatSeconds(durationSeconds(stage.duration) * timeScale) }));
}

function ramping(rate: number, stages: Stage[], timeScale: number, maxVUs: number): Scenario {
  return {
    executor: 'ramping-arrival-rate',
    startRate: 1,
    timeUnit: '1s',
    stages: scaled(stages, timeScale),
    preAllocatedVUs: Math.min(maxVUs, Math.max(5, Math.ceil(rate))),
    maxVUs,
    gracefulStop: '30s',
  };
}

/** The scenario of a profile. `smoke` ignores the rate on purpose: two users, whatever the project expects. */
export function profileScenario(name: ProfileName, params: ProfileParams): Scenario {
  const { rate } = params;
  const timeScale = params.timeScale ?? 1;
  if (!(rate > 0)) { throw new Error('profile rate must be a positive number'); }
  if (!(timeScale > 0)) { throw new Error('timeScale must be a positive number'); }
  const vuCap = Math.max(20, Math.ceil(rate * 10));
  switch (name) {
    case 'smoke':
      return { executor: 'constant-vus', vus: 2, duration: formatSeconds(60 * timeScale), gracefulStop: '10s' };
    case 'load':
      return ramping(rate, [
        { duration: '2m', target: rate },
        { duration: '10m', target: rate },
        { duration: '1m', target: 0 },
      ], timeScale, vuCap);
    case 'stress':
      return ramping(rate, [
        { duration: '3m', target: rate },
        { duration: '3m', target: Math.ceil(rate * 2) },
        { duration: '3m', target: Math.ceil(rate * 3) },
        { duration: '2m', target: 0 },
      ], timeScale, vuCap * 3);
    case 'spike':
      return ramping(rate, [
        { duration: '1m', target: rate },
        { duration: '30s', target: Math.ceil(rate * 5) },
        { duration: '2m', target: Math.ceil(rate * 5) },
        { duration: '30s', target: rate },
        { duration: '1m', target: 0 },
      ], timeScale, vuCap * 5);
    case 'soak':
      return {
        executor: 'constant-arrival-rate',
        rate,
        timeUnit: '1s',
        duration: formatSeconds(3600 * timeScale),
        preAllocatedVUs: Math.min(vuCap, Math.max(5, Math.ceil(rate))),
        maxVUs: vuCap,
        gracefulStop: '30s',
      };
    case 'breakpoint':
      return ramping(rate, [{ duration: '20m', target: Math.ceil(rate * 20) }], timeScale, vuCap * 20);
  }
}

/** Failure signals every script must carry. A thrown iteration error still exits 0 in k6, so a threshold on it is what turns it red. */
export const MANDATORY_THRESHOLDS: Thresholds = {
  checks: ['rate>0.99'],
  http_req_failed: ['rate<0.05'],
  iteration_errors: ['rate==0'],
  iterations: ['count>0'],
};

/** The mandatory thresholds, then the project's. An objective may tighten a mandatory metric, never replace it. */
export function mergeThresholds(objectives: Thresholds): Thresholds {
  const merged: Thresholds = {};
  for (const [metric, list] of Object.entries(MANDATORY_THRESHOLDS)) { merged[metric] = [...list]; }
  for (const [metric, list] of Object.entries(objectives)) { merged[metric] = [...(merged[metric] ?? []), ...list]; }
  return merged;
}

/** Whether every mandatory failure signal is declared. */
export function missingMandatory(thresholds: Thresholds): string[] {
  return Object.entries(MANDATORY_THRESHOLDS)
    .filter(([metric, wanted]) => {
      const have = (thresholds[metric] ?? []).map(t => (typeof t === 'string' ? t : t.threshold));
      return !wanted.map(w => (typeof w === 'string' ? w : w.threshold)).every(w => have.includes(w));
    })
    .map(([metric]) => metric);
}

/** The thresholds of a `breakpoint` run abort it as soon as the target breaks, so a ramp never keeps pushing a broken app. */
export function withAbortOnFail(thresholds: Thresholds, metrics: readonly string[]): Thresholds {
  const out: Thresholds = {};
  for (const [metric, list] of Object.entries(thresholds)) {
    out[metric] = metrics.includes(metric)
      ? list.map(t => (typeof t === 'string' ? { threshold: t, abortOnFail: true, delayAbortEval: '10s' } : { ...t, abortOnFail: true }))
      : list;
  }
  return out;
}
