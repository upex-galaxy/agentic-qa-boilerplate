/**
 * @fileoverview Contract C0, part 3: the JUnit writer. Any command that writes
 * `{out}/junit.xml` can be an EDD `test-run` check, so this is the only door a
 * capability needs to be gated.
 *
 * Mapping: passed -> testcase; known -> testcase with a `known` property (the
 * run stays green and lists the defect); violation -> failure; tool-error and
 * incomplete -> error; unsupported -> skipped, or an error under `strict`.
 */

import type { Outcome } from './outcomes.ts';
import type { RunRecord } from './run-record.ts';

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { outcomeBreaksRun } from './outcomes.ts';
import { countOutcomes, validateRunRecord } from './run-record.ts';

export interface JunitOptions {
  /** Turn `unsupported` into an error, so a check nobody could run is never green. */
  strict?: boolean
}

export function xmlEscape(text: string): string {
  // eslint-disable-next-line no-control-regex -- strips characters XML 1.0 forbids
  return text.replace(/[\u0000-\u0008\v\f\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function body(outcome: Outcome, message: string, strict: boolean): string {
  const text = xmlEscape(message);
  switch (outcome) {
    case 'violation': return `<failure message="${text}" type="violation"/>`;
    case 'tool-error': return `<error message="${text}" type="tool-error"/>`;
    case 'incomplete': return `<error message="${text}" type="incomplete"/>`;
    case 'unsupported': return strict ? `<error message="${text}" type="unsupported"/>` : `<skipped message="${text}"/>`;
    default: return '';
  }
}

export function toJUnit(record: RunRecord, options: JunitOptions = {}): string {
  const strict = options.strict === true;
  const counts = countOutcomes(record);
  const failures = counts.violation;
  const errors = counts['tool-error'] + counts.incomplete + (strict ? counts.unsupported : 0);
  const skipped = strict ? 0 : counts.unsupported;
  const cases = record.cases.map((entry) => {
    const inner = body(entry.outcome, entry.message ?? entry.outcome, strict);
    const props = entry.outcome === 'known' && entry.known
      ? `<properties><property name="known" value="${xmlEscape(entry.known.ticket)}"/><property name="accepted" value="${entry.known.accepted}"/><property name="expires" value="${xmlEscape(entry.known.expires)}"/></properties>`
      : '';
    const time = ((entry.durationMs ?? 0) / 1000).toFixed(3);
    const content = `${props}${inner}`;
    return content === ''
      ? `  <testcase name="${xmlEscape(entry.id)}" classname="${record.capability}" time="${time}"/>`
      : `  <testcase name="${xmlEscape(entry.id)}" classname="${record.capability}" time="${time}">${content}</testcase>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="${record.capability}" tests="${record.cases.length}" failures="${failures}" errors="${errors}" skipped="${skipped}">`,
    ...cases,
    '</testsuite>',
    '',
  ].join('\n');
}

/** Whether the run as a whole is red under the same rules the JUnit encodes. */
export function runBreaks(record: RunRecord, options: JunitOptions = {}): boolean {
  return record.cases.some(entry => outcomeBreaksRun(entry.outcome, options.strict === true));
}

/** Validate, then write `capability-run.json` and `junit.xml` into `dir`. Throws on an invalid record. */
export function writeRunArtifacts(dir: string, record: RunRecord, options: JunitOptions = {}): { json: string, junit: string } {
  const errors = validateRunRecord(record);
  if (errors.length > 0) { throw new Error(`invalid capability-run record:\n${errors.join('\n')}`); }
  mkdirSync(dir, { recursive: true });
  const json = join(dir, 'capability-run.json');
  const junit = join(dir, 'junit.xml');
  writeFileSync(json, `${JSON.stringify(record, null, 2)}\n`);
  writeFileSync(junit, toJUnit(record, options));
  return { json, junit };
}
