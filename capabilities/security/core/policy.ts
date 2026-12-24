import type { CaseResult } from '../../_contract/index.ts';
import type { EngineId, Finding, Severity } from './finding.ts';
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { atLeast, ENGINE_IDS, isEngineId, isSeverity, SEVERITIES } from './finding.ts';
import { isDate } from './guard.ts';

export const MAX_ACCEPTANCE_DAYS = 90;

export interface AcceptedRisk {
  /** `<engine>/<rule id>`, e.g. `osv-scanner/GHSA-35jh-r3h4-6jhm`. */
  rule: string
  /** A file or URL path; absent covers the rule everywhere. */
  path?: string
  reason: string
  ticket: string
  accepted: number
  agreed_by: string
  agreed_on: string
  expires: string
}

export interface Policy {
  engines: EngineId[]
  fail_on: { default: Severity } & Partial<Record<EngineId, Severity>>
  exclude: string[]
  semgrep: { configs: string[] }
  nuclei: { templates: string[], rate_limit: number }
  accepted_risks: AcceptedRisk[]
}

const POLICY_KEYS = new Set(['engines', 'fail_on', 'exclude', 'semgrep', 'nuclei', 'accepted_risks']);
const RISK_KEYS = new Set(['rule', 'path', 'reason', 'ticket', 'accepted', 'agreed_by', 'agreed_on', 'expires']);

function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string' && item !== '');
}

function daysBetween(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
}

function checkRisk(raw: unknown, where: string): string[] {
  if (!isMap(raw)) { return [`${where}: not an object`]; }
  const errors: string[] = [];
  for (const key of Object.keys(raw)) { if (!RISK_KEYS.has(key)) { errors.push(`${where}: unknown key "${key}"`); } }
  for (const key of ['rule', 'reason', 'ticket', 'agreed_by']) {
    if (typeof raw[key] !== 'string' || raw[key].trim() === '') { errors.push(`${where}.${key}: required; a person fills it`); }
  }
  if (typeof raw.rule === 'string' && !(raw.rule.includes('/') && isEngineId(raw.rule.split('/')[0]))) { errors.push(`${where}.rule: "<engine>/<rule id>"`); }
  if (raw.path !== undefined && (typeof raw.path !== 'string' || raw.path === '')) { errors.push(`${where}.path: a non-empty string`); }
  if (!Number.isInteger(raw.accepted) || (raw.accepted as number) < 1) { errors.push(`${where}.accepted: a whole number of findings, at least 1`); }
  if (!isDate(raw.agreed_on) || !isDate(raw.expires)) { errors.push(`${where}: agreed_on and expires are dates (YYYY-MM-DD)`); }
  else {
    const days = daysBetween(raw.agreed_on, raw.expires);
    if (days <= 0 || days > MAX_ACCEPTANCE_DAYS) { errors.push(`${where}.expires: 1 to ${MAX_ACCEPTANCE_DAYS} days after agreed_on`); }
  }
  return errors;
}

export function validatePolicy(input: unknown): string[] {
  if (!isMap(input)) { return ['policy: must be a map']; }
  const errors: string[] = [];
  for (const key of Object.keys(input)) { if (!POLICY_KEYS.has(key)) { errors.push(`policy: unknown key "${key}"`); } }
  if (!Array.isArray(input.engines) || !input.engines.every(isEngineId)) { errors.push(`engines: a list of ${ENGINE_IDS.join(', ')}`); }
  if (!isMap(input.fail_on) || !isSeverity(input.fail_on.default)) { errors.push(`fail_on.default: one of ${SEVERITIES.join(', ')}`); }
  else {
    for (const [engine, severity] of Object.entries(input.fail_on)) {
      if (engine !== 'default' && !isEngineId(engine)) { errors.push(`fail_on: unknown engine "${engine}"`); }
      if (!isSeverity(severity)) { errors.push(`fail_on.${engine}: one of ${SEVERITIES.join(', ')}`); }
    }
  }
  if (!strings(input.exclude)) { errors.push('exclude: a list of path prefixes'); }
  if (!isMap(input.semgrep) || !strings(input.semgrep.configs) || input.semgrep.configs.length === 0) { errors.push('semgrep.configs: at least one ruleset'); }
  if (!isMap(input.nuclei) || !strings(input.nuclei.templates) || input.nuclei.templates.length === 0) { errors.push('nuclei.templates: at least one path'); }
  if (!isMap(input.nuclei) || !Number.isInteger(input.nuclei.rate_limit) || (input.nuclei.rate_limit as number) < 1) { errors.push('nuclei.rate_limit: requests per second, at least 1'); }
  if (!Array.isArray(input.accepted_risks)) { errors.push('accepted_risks: a list ([] when nothing is accepted)'); }
  else { input.accepted_risks.forEach((risk: unknown, index) => errors.push(...checkRisk(risk, `accepted_risks[${index}]`))); }
  return errors;
}

export function parsePolicy(text: string): Policy {
  const parsed: unknown = parseYaml(text);
  const errors = validatePolicy(parsed);
  if (errors.length > 0) { throw new Error(`invalid policy.yaml:\n${errors.join('\n')}`); }
  return parsed as Policy;
}

export function loadPolicy(path: string): Policy {
  return parsePolicy(readFileSync(path, 'utf8'));
}

export function thresholdFor(policy: Policy, engine: EngineId): Severity {
  return policy.fail_on[engine] ?? policy.fail_on.default;
}

function riskCovers(risk: AcceptedRisk, finding: Finding): boolean {
  if (risk.rule !== `${finding.engine}/${finding.ruleId}`) { return false; }
  if (risk.path === undefined) { return true; }
  return risk.path === finding.file || (finding.url !== undefined && URL.canParse(finding.url) && risk.path === new URL(finding.url).pathname);
}

export interface Judgement {
  outcome: 'passed' | 'known' | 'violation'
  message: string
  known?: CaseResult['known']
  /** Fingerprints of findings an unexpired acceptance covers. */
  accepted: Set<string>
}

/** Findings of one case against the threshold and the ledger. An acceptance never hides growth or outlives its date. */
export function judge(findings: readonly Finding[], policy: Policy, today: string): Judgement {
  const gating = findings.filter(f => atLeast(f.severity, thresholdFor(policy, f.engine)));
  const below = findings.length - gating.length;
  const tail = below > 0 ? `; ${below} below the fail threshold` : '';
  if (gating.length === 0) { return { outcome: 'passed', message: `no finding at or above the fail threshold${tail}`, accepted: new Set() }; }

  const byRisk = new Map<AcceptedRisk, Finding[]>();
  let uncovered = 0;
  for (const finding of gating) {
    const candidates = policy.accepted_risks.filter(risk => riskCovers(risk, finding));
    const risk = candidates.find(r => r.path !== undefined) ?? candidates[0];
    if (risk === undefined) { uncovered += 1; continue; }
    byRisk.set(risk, [...(byRisk.get(risk) ?? []), finding]);
  }
  const problems: string[] = [];
  const accepted = new Set<string>();
  if (uncovered > 0) { problems.push(`${uncovered} new`); }
  for (const [risk, covered] of byRisk) {
    if (risk.expires < today) { problems.push(`acceptance ${risk.ticket} expired on ${risk.expires}`); }
    else if (covered.length > risk.accepted) { problems.push(`${risk.ticket} grew from ${risk.accepted} to ${covered.length}`); }
    else { for (const finding of covered) { accepted.add(finding.fingerprint); } }
  }
  const worst = SEVERITIES.findLast(s => gating.some(f => f.severity === s)) ?? 'high';
  if (problems.length > 0) {
    return { outcome: 'violation', message: `${gating.length} finding(s), worst ${worst}: ${problems.join(', ')}${tail}`, accepted };
  }
  const risks = [...byRisk.keys()];
  return {
    outcome: 'known',
    message: `${gating.length} accepted finding(s), worst ${worst}${tail}`,
    known: {
      ticket: risks.map(r => r.ticket).join(', '),
      accepted: risks.reduce((sum, r) => sum + r.accepted, 0),
      expires: risks.map(r => r.expires).sort()[0],
    },
    accepted,
  };
}

/** Acceptances of the engines that ran which match nothing any more: they should be deleted. */
export function staleRisks(findings: readonly Finding[], policy: Policy, engines: readonly EngineId[]): AcceptedRisk[] {
  return policy.accepted_risks.filter(risk => engines.includes(risk.rule.split('/')[0] as EngineId) && !findings.some(f => riskCovers(risk, f)));
}
