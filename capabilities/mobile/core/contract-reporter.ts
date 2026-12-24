/**
 * @fileoverview Playwright reporter that writes the capability contract (C0):
 * `capability-run.json` and `junit.xml`, so the EDD `test-run` check can gate
 * a mobile run like any other. Options: `{ outputDir, strict }`.
 */

import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import type { CaseResult, Outcome, Reason, RunRecord } from '../../_contract/index.ts';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeRunArtifacts } from '../../_contract/index.ts';

export interface ReporterOptions {
  outputDir?: string
  strict?: boolean
  environment?: string
}

interface Observed {
  id: string
  status: TestResult['status']
  durationMs: number
  error?: { message?: string, matcherResult?: unknown }
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

export function classify(item: Observed): { outcome: Outcome, reason?: Reason, message?: string } {
  const first = (item.error?.message ?? '').replace(ANSI, '').split('\n')[0].trim().slice(0, 300);
  switch (item.status) {
    case 'passed': return { outcome: 'passed' };
    case 'skipped': return { outcome: 'unsupported', reason: 'not-applicable', message: first || 'skipped: no device for this profile' };
    case 'timedOut': return { outcome: 'incomplete', reason: 'timeout', message: first || 'timed out' };
    case 'interrupted': return { outcome: 'incomplete', reason: 'cancelled', message: first || 'cancelled' };
    default: {
      const assertion = item.error?.matcherResult !== undefined || /expect\(|should be visible|Expected/.test(first);
      return assertion
        ? { outcome: 'violation', reason: 'other', message: first || 'assertion failed' }
        : { outcome: 'tool-error', reason: 'tool', message: first || 'driver or session error' };
    }
  }
}

export function buildCases(items: Observed[]): CaseResult[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const count = (seen.get(item.id) ?? 0) + 1;
    seen.set(item.id, count);
    const verdict = classify(item);
    return { id: count === 1 ? item.id : `${item.id}#${count}`, durationMs: item.durationMs, ...verdict };
  });
}

function commit(): string {
  if ((process.env.GITHUB_SHA ?? '') !== '') { return process.env.GITHUB_SHA as string; }
  try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return 'unknown'; }
}

const MOBILE_ROOT = join(import.meta.dirname, '..');

export function appiumVersion(root = MOBILE_ROOT, env: Record<string, string | undefined> = process.env): string {
  if ((env.APPIUM_VERSION ?? '') !== '') { return env.APPIUM_VERSION as string; }
  try { return (JSON.parse(readFileSync(join(root, 'node_modules', 'appium', 'package.json'), 'utf8')) as { version?: string }).version ?? 'unknown'; }
  catch { return 'unknown'; }
}

export default class ContractReporter implements Reporter {
  private readonly items: Observed[] = [];

  private startedAt = new Date().toISOString();

  private profile = 'mobile';

  constructor(private readonly options: ReporterOptions = {}) {}

  onBegin(_config: FullConfig, suite: Suite): void {
    this.startedAt = new Date().toISOString();
    this.profile = suite.suites.map(s => s.title).filter(Boolean).join(',') || 'mobile';
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const atc = test.annotations.find(a => a.type === 'atc')?.description;
    this.items.push({ id: atc ?? test.title, status: result.status, durationMs: result.duration, error: result.error });
  }

  onEnd(_result: FullResult): void {
    const record: RunRecord = {
      schema: 'capability-run/1',
      capability: 'mobile',
      engine: 'appium+webdriverio',
      engineVersion: appiumVersion(),
      commit: commit(),
      environment: this.options.environment ?? process.env.TEST_ENV ?? 'local',
      profile: this.profile,
      scope: 'one device profile per Playwright project',
      startedAt: this.startedAt,
      endedAt: new Date().toISOString(),
      cases: buildCases(this.items),
      limitations: ['A platform and version is advertised only with its own execution evidence'],
    };
    writeRunArtifacts(this.options.outputDir ?? process.env.MOBILE_RUN_DIR ?? 'reports/mobile', record, { strict: this.options.strict });
  }
}
