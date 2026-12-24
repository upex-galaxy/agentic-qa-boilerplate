import { createHash } from 'node:crypto';
import { redactText } from './redact.ts';

export const ENGINE_IDS = ['http', 'semgrep', 'gitleaks', 'osv-scanner', 'zap', 'nuclei'] as const;
export type EngineId = (typeof ENGINE_IDS)[number];

export const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface Finding {
  engine: EngineId
  ruleId: string
  severity: Severity
  /** Static text that names the problem. Never the matched value. */
  title: string
  /** Repo-relative, `/`-separated. */
  file?: string
  line?: number
  /** Origin and path only: query, fragment and credentials are dropped. */
  url?: string
  method?: string
  tags?: string[]
  /** Hash of engine, rule and location. It never covers the matched value, so it cannot be used to guess it. */
  fingerprint: string
}

export function isEngineId(value: unknown): value is EngineId {
  return typeof value === 'string' && (ENGINE_IDS as readonly string[]).includes(value);
}

export function isSeverity(value: unknown): value is Severity {
  return typeof value === 'string' && (SEVERITIES as readonly string[]).includes(value);
}

export function atLeast(severity: Severity, threshold: Severity): boolean {
  return SEVERITIES.indexOf(severity) >= SEVERITIES.indexOf(threshold);
}

/** CVSS v3 qualitative bands. */
export function severityFromScore(score: number): Severity {
  if (score >= 9) { return 'critical'; }
  if (score >= 7) { return 'high'; }
  if (score >= 4) { return 'medium'; }
  return score > 0 ? 'low' : 'info';
}

export function cleanUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return redactText(`${url.origin}${url.pathname}`);
  }
  catch { return '[invalid url]'; }
}

/** The only way a finding is built, so every string in it is redacted. */
export function makeFinding(input: Omit<Finding, 'fingerprint'>): Finding {
  const safe: Omit<Finding, 'fingerprint'> = {
    ...input,
    ruleId: redactText(input.ruleId),
    title: redactText(input.title).slice(0, 240),
    ...(input.file === undefined ? {} : { file: redactText(input.file) }),
    ...(input.url === undefined ? {} : { url: cleanUrl(input.url) }),
  };
  const place = safe.file === undefined ? `${safe.method ?? ''} ${safe.url ?? ''}` : `${safe.file}:${safe.line ?? 0}`;
  const fingerprint = createHash('sha256').update([safe.engine, safe.ruleId, place].join('|')).digest('hex').slice(0, 16);
  return { ...safe, fingerprint };
}

export function placeOf(finding: Finding): string {
  if (finding.file !== undefined) { return finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`; }
  return [finding.method, finding.url].filter(part => part !== undefined).join(' ');
}
