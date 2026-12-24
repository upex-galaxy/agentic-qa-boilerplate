/**
 * @fileoverview Contract C0, part 2: `capability-run/1`, the run record every
 * capability writes next to its `junit.xml`.
 *
 * The record has no field for data values, connection strings or tokens, and
 * the validator rejects any key it does not know, so a raw `rows` or `url`
 * cannot slip in by accident. Native tool output is referenced by path in
 * `nativeResults`, never inlined.
 */

import type { Outcome, Reason } from './outcomes.ts';
import { isOutcome, isReason } from './outcomes.ts';

export const RUN_RECORD_SCHEMA = 'capability-run/1';

export const CAPABILITY_IDS = ['data-quality', 'performance', 'mobile', 'security'] as const;
export type CapabilityId = (typeof CAPABILITY_IDS)[number];

export interface CaseResult {
  /** Stable case id, e.g. `ORDERS-R1`; may link to a TMS key. Never an ATC id for DQ and performance. */
  id: string
  outcome: Outcome
  /** Short, value-free description, at most 300 characters. */
  message?: string
  reason?: Reason
  durationMs?: number
  /** Accepted-defect details, present when the outcome is `known`. */
  known?: { ticket: string, accepted: number, expires: string }
  /** An alert is not a confirmed finding; a confirmed one has an owner. */
  triage?: { state: 'alert' | 'confirmed', owner?: string }
}

export interface Coverage {
  evaluated: number
  total: number
  sampled: boolean
  /** How the sample was drawn, in words. Never the sampled values. */
  sampleNote?: string
}

export interface Supports {
  engines: string[]
  protocols?: string[]
  platforms?: string[]
  /** Versions this adapter was actually verified with. */
  testedVersions: string[]
}

export interface Authorisation {
  /** What was authorised: a target, a load budget, a build upload. */
  scope: string
  authorisedBy: string
  authorisedOn: string
  reference?: string
}

export interface RunRecord {
  schema: typeof RUN_RECORD_SCHEMA
  capability: CapabilityId
  engine: string
  engineVersion: string
  commit: string
  environment: string
  profile: string
  /** The population, load or device the run covered, in words. */
  scope: string
  startedAt: string
  endedAt: string
  cases: CaseResult[]
  coverage?: Coverage
  supports?: Supports
  authorisation?: Authorisation
  /** Paths of the tool's own result files, relative to the run directory. */
  nativeResults?: string[]
  limitations?: string[]
}

const TOP_KEYS = new Set([
  'schema',
  'capability',
  'engine',
  'engineVersion',
  'commit',
  'environment',
  'profile',
  'scope',
  'startedAt',
  'endedAt',
  'cases',
  'coverage',
  'supports',
  'authorisation',
  'nativeResults',
  'limitations',
]);
const CASE_KEYS = new Set(['id', 'outcome', 'message', 'reason', 'durationMs', 'known', 'triage']);
const MAX_MESSAGE = 300;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unknownKeys(value: Record<string, unknown>, allowed: Set<string>, where: string): string[] {
  return Object.keys(value).filter(key => !allowed.has(key)).map(key => `${where}: unknown key "${key}" (the record has no field for it)`);
}

/** Every problem found, empty when the record is valid. */
export function validateRunRecord(input: unknown): string[] {
  if (!isRecord(input)) { return ['record: not an object']; }
  const errors: string[] = [...unknownKeys(input, TOP_KEYS, 'record')];
  if (input.schema !== RUN_RECORD_SCHEMA) { errors.push(`schema: must be "${RUN_RECORD_SCHEMA}"`); }
  if (!(CAPABILITY_IDS as readonly unknown[]).includes(input.capability)) { errors.push(`capability: one of ${CAPABILITY_IDS.join(', ')}`); }
  for (const key of ['engine', 'engineVersion', 'commit', 'environment', 'profile', 'scope', 'startedAt', 'endedAt']) {
    if (typeof input[key] !== 'string' || input[key] === '') { errors.push(`${key}: required non-empty string`); }
  }
  if (!Array.isArray(input.cases)) {
    errors.push('cases: required array');
  }
  else {
    const seen = new Set<string>();
    input.cases.forEach((entry: unknown, index) => {
      const where = `cases[${index}]`;
      if (!isRecord(entry)) { errors.push(`${where}: not an object`); return; }
      errors.push(...unknownKeys(entry, CASE_KEYS, where));
      if (typeof entry.id !== 'string' || entry.id === '') { errors.push(`${where}.id: required non-empty string`); }
      else if (seen.has(entry.id)) { errors.push(`${where}.id: duplicate "${entry.id}"`); }
      else { seen.add(entry.id); }
      if (!isOutcome(entry.outcome)) { errors.push(`${where}.outcome: not one of the six outcomes`); }
      if (entry.reason !== undefined && !isReason(entry.reason)) { errors.push(`${where}.reason: unknown reason`); }
      if (entry.message !== undefined && (typeof entry.message !== 'string' || entry.message.length > MAX_MESSAGE)) {
        errors.push(`${where}.message: string of at most ${MAX_MESSAGE} characters`);
      }
      if (entry.outcome === 'known' && !isRecord(entry.known)) { errors.push(`${where}.known: required when the outcome is "known"`); }
      if (entry.outcome !== undefined && entry.outcome !== 'passed' && entry.outcome !== 'known' && entry.reason === undefined) {
        errors.push(`${where}.reason: required for a case that did not pass`);
      }
    });
  }
  if (input.coverage !== undefined) {
    const c = input.coverage;
    if (!isRecord(c) || typeof c.evaluated !== 'number' || typeof c.total !== 'number' || typeof c.sampled !== 'boolean' || c.evaluated > c.total) {
      errors.push('coverage: { evaluated <= total (numbers), sampled (boolean) } required');
    }
  }
  return errors;
}

/** Counts by outcome, for the summary line and the JUnit header. */
export function countOutcomes(record: Pick<RunRecord, 'cases'>): Record<Outcome, number> {
  const counts: Record<Outcome, number> = { 'passed': 0, 'known': 0, 'violation': 0, 'tool-error': 0, 'incomplete': 0, 'unsupported': 0 };
  for (const entry of record.cases) { counts[entry.outcome] += 1; }
  return counts;
}
