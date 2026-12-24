import type { CaseResult, RunRecord } from '../../_contract/index.ts';
import type { Finding } from './finding.ts';
import type { Target } from './guard.ts';
import type { Policy } from './policy.ts';
import type { ScanResult, ScanStatus } from './runners.ts';
import type { SarifSection } from './sarif.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_RECORD_SCHEMA, runBreaks, toJUnit, validateRunRecord, writeRunArtifacts } from '../../_contract/index.ts';
import { SEVERITIES } from './finding.ts';
import { judge, staleRisks } from './policy.ts';
import { holdsSecret, redactText } from './redact.ts';
import { buildSarif } from './sarif.ts';

export const SARIF_FILE = 'findings.sarif';
const URL_ANCHOR = 'capabilities/security/project/targets.yaml';

const NOT_OK: Record<Exclude<ScanStatus, 'ok'>, Pick<CaseResult, 'outcome' | 'reason'>> = {
  'missing': { outcome: 'unsupported', reason: 'tool' },
  'not-applicable': { outcome: 'unsupported', reason: 'not-applicable' },
  'error': { outcome: 'tool-error', reason: 'tool' },
  'timeout': { outcome: 'incomplete', reason: 'timeout' },
  'connection': { outcome: 'tool-error', reason: 'connection' },
};

export interface Evaluated {
  cases: CaseResult[]
  /** Fingerprints an unexpired acceptance covers. */
  accepted: Set<string>
}

function text(message: string): string {
  return redactText(message).slice(0, 300);
}

/** One case per rule that gates, plus one that says the scan itself ran. */
export function scanCases(scan: ScanResult, policy: Policy, today: string): Evaluated {
  const id = `SEC-${scan.engine}`;
  const accepted = new Set<string>();
  if (scan.status !== 'ok') {
    return { cases: [{ id: `${id}-scan`, ...NOT_OK[scan.status], message: text(scan.note ?? scan.status), durationMs: scan.durationMs }], accepted };
  }
  const byRule = Map.groupBy(scan.findings, f => f.ruleId);
  const cases: CaseResult[] = [{ id: `${id}-scan`, outcome: 'passed', message: `scan completed, ${scan.findings.length} finding(s) of any severity`, durationMs: scan.durationMs }];
  for (const [rule, findings] of byRule) {
    const verdict = judge(findings, policy, today);
    for (const fingerprint of verdict.accepted) { accepted.add(fingerprint); }
    if (verdict.outcome === 'passed') { continue; }
    cases.push({
      id: `${id}-${rule}`,
      outcome: verdict.outcome,
      message: text(verdict.message),
      ...(verdict.outcome === 'violation' ? { reason: 'other' as const, triage: { state: 'alert' as const } } : { known: verdict.known }),
    });
  }
  return { cases, accepted };
}

export interface AtcRun {
  id: string
  findings: Finding[]
  unjudged: string[]
  /** Set when the target could not be asked at all. */
  failure?: { reason: 'connection' | 'timeout' | 'tool', message: string }
  durationMs: number
}

export function atcCase(run: AtcRun, policy: Policy, today: string): { entry: CaseResult, accepted: Set<string> } {
  const base = { id: run.id, durationMs: run.durationMs };
  const verdict = judge(run.findings, policy, today);
  if (verdict.outcome === 'violation') {
    const rules = [...new Set(run.findings.map(f => f.ruleId))].join(', ');
    return { entry: { ...base, outcome: 'violation', reason: 'other', message: text(`${verdict.message} [${rules}]`), triage: { state: 'alert' } }, accepted: verdict.accepted };
  }
  if (run.failure !== undefined) {
    return { entry: { ...base, outcome: run.failure.reason === 'timeout' ? 'incomplete' : 'tool-error', reason: run.failure.reason, message: text(run.failure.message) }, accepted: verdict.accepted };
  }
  if (run.unjudged.length > 0) {
    return { entry: { ...base, outcome: 'incomplete', reason: 'missing-data', message: text(run.unjudged.join('; ')) }, accepted: verdict.accepted };
  }
  return verdict.outcome === 'known'
    ? { entry: { ...base, outcome: 'known', known: verdict.known, message: text(verdict.message) }, accepted: verdict.accepted }
    : { entry: { ...base, outcome: 'passed', message: text(verdict.message) }, accepted: verdict.accepted };
}

export interface RecordInput {
  engine: string
  engineVersion: string
  commit: string
  environment: string
  profile: string
  scope: string
  startedAt: Date
  cases: CaseResult[]
  coverage?: RunRecord['coverage']
  target?: Target
  limitations: string[]
}

export function buildRecord(input: RecordInput): RunRecord {
  const { startedAt, target, limitations, cases, coverage, ...rest } = input;
  const evaluated = cases.some(entry => entry.outcome !== 'unsupported');
  const by = target?.authorized_by;
  return {
    schema: RUN_RECORD_SCHEMA,
    capability: 'security',
    ...rest,
    startedAt: startedAt.toISOString(),
    endedAt: new Date().toISOString(),
    cases: evaluated ? cases : [...cases, { id: 'SEC-RUN', outcome: 'incomplete', reason: 'missing-data', message: 'no engine ran, so nothing was checked' }],
    ...(coverage === undefined ? {} : { coverage }),
    ...(by !== undefined && by !== null && by !== ''
      ? { authorisation: { scope: rest.scope, authorisedBy: by, authorisedOn: target?.authorized_on ?? 'unrecorded', ...(target?.reference ? { reference: target.reference } : {}) } }
      : {}),
    nativeResults: [SARIF_FILE],
    limitations: [...limitations.map(redactText), 'No finding does not prove the system is secure: only the listed checks ran.'],
  };
}

export function staleNotes(findings: readonly Finding[], policy: Policy, scans: ReadonlyArray<Pick<ScanResult, 'engine' | 'status'>>): string[] {
  const complete = scans.filter(s => s.status === 'ok').map(s => s.engine);
  return staleRisks(findings, policy, complete).map(risk => `Accepted risk ${risk.ticket} (${risk.rule}) matches nothing any more: delete it from policy.yaml.`);
}

export interface Artifacts { json: string, junit: string, sarif: string, breaks: boolean }

/** Checks all three files for credential shapes before the first one is written. */
export function writeSecurityArtifacts(outDir: string, record: RunRecord, sections: readonly SarifSection[], strict: boolean): Artifacts {
  const errors = validateRunRecord(record);
  if (errors.length > 0) { throw new Error(`invalid capability-run record:\n${errors.join('\n')}`); }
  const sarif = `${JSON.stringify(buildSarif(sections, URL_ANCHOR), null, 2)}\n`;
  if ([JSON.stringify(record), toJUnit(record, { strict }), sarif].some(holdsSecret)) {
    throw new Error('a result still holds a credential shape, so nothing was written');
  }
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, SARIF_FILE);
  writeFileSync(path, sarif);
  return { ...writeRunArtifacts(outDir, record, { strict }), sarif: path, breaks: runBreaks(record, { strict }) };
}

export function severityCounts(findings: readonly Finding[]): string {
  const parts = SEVERITIES.toReversed().map(s => [s, findings.filter(f => f.severity === s).length] as const).filter(([, n]) => n > 0);
  return parts.length === 0 ? 'no findings' : parts.map(([s, n]) => `${n} ${s}`).join(', ');
}
