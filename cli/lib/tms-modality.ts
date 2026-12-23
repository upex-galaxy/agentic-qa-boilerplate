/**
 * @fileoverview One answer to "where do the test cases live?", and every setting
 * that follows from it. The answer is the TMS modality; `testing.tms_cli` in
 * `.agents/project.yaml` and `TMS_PROVIDER` / `AUTO_SYNC` in `.env` are DERIVED
 * from it here, so no run of `bun setup` can leave them saying different things.
 *
 *   jira-xray    Jira + Xray      tms_cli `bun xray`  TMS_PROVIDER xray  AUTO_SYNC true once the Xray keys exist
 *   jira-native  Jira only        tms_cli `acli`      TMS_PROVIDER jira  AUTO_SYNC false
 *   none         no TMS           tms_cli `none`      TMS_PROVIDER none  AUTO_SYNC false
 *
 * `board.source: auto` follows `testing.tms_cli` (`modalityFromTmsCli` in
 * `sprint-source/config.ts`), so the Sprint Board moves with the same answer.
 */

import type { FieldCatalog } from './sprint-source/config.ts';

export type TmsModality = 'jira-xray' | 'jira-native' | 'none';

export const TMS_MODALITIES: readonly TmsModality[] = ['jira-xray', 'jira-native', 'none'];

export interface TmsSettings {
  /** The value of `testing.tms_cli`. */
  tmsCli: string
  /** The value of `TMS_PROVIDER`. */
  provider: 'xray' | 'jira' | 'none'
  /** The value of `AUTO_SYNC`. */
  autoSync: 'true' | 'false'
}

/** The settings a modality implies. Write-back (`AUTO_SYNC`) is on only for Xray and only once its two keys are set. */
export function tmsSettings(modality: TmsModality, opts: { xrayKeys?: boolean } = {}): TmsSettings {
  switch (modality) {
    case 'jira-xray': return { tmsCli: 'bun xray', provider: 'xray', autoSync: opts.xrayKeys === true ? 'true' : 'false' };
    case 'jira-native': return { tmsCli: 'acli', provider: 'jira', autoSync: 'false' };
    case 'none': return { tmsCli: 'none', provider: 'none', autoSync: 'false' };
  }
}

/** The modality a `testing.tms_cli` value stands for; null when unset or not one the installer writes. */
export function modalityOfTmsCli(value: unknown): TmsModality | null {
  if (typeof value !== 'string') { return null; }
  const v = value.trim().replace(/\s+/g, ' ');
  if (v === 'bun xray') { return 'jira-xray'; }
  if (v === 'acli') { return 'jira-native'; }
  if (v === 'none') { return 'none'; }
  return null;
}

/** Whether the field catalog holds fields from the Xray plugin (`com.xpandit.plugins.xray`), i.e. the Jira site has Xray. */
export function catalogHasXray(fields: FieldCatalog | null): boolean {
  if (fields === null) { return false; }
  return Object.values(fields).some(f => typeof f.provider === 'string' && f.provider.startsWith('com.xpandit.plugins.xray'));
}

export interface Preselection {
  modality: TmsModality
  /** true: Xray fields found. false: the catalog is the person's own and has none. null: no own catalog to read. */
  xrayDetected: boolean | null
}

/**
 * The option the question starts on. Detection only counts when the catalog was
 * read from the person's own Jira: the UPEX reference catalog describes a
 * different site, so it says nothing about theirs.
 */
export function preselectModality(o: { fields: FieldCatalog | null, ownCatalog: boolean, currentTmsCli: unknown }): Preselection {
  const xrayDetected = o.ownCatalog && o.fields !== null ? catalogHasXray(o.fields) : null;
  if (xrayDetected === true) { return { modality: 'jira-xray', xrayDetected }; }
  return { modality: modalityOfTmsCli(o.currentTmsCli) ?? 'jira-native', xrayDetected };
}

/** Splits `value  # comment` into the value and the comment (with its leading space); a `#` glued to the value is part of it. */
function splitComment(rest: string): { value: string, comment: string } {
  const at = rest.search(/\s#/);
  return at < 0 ? { value: rest.trim(), comment: '' } : { value: rest.slice(0, at).trim(), comment: rest.slice(at).trimEnd() };
}

const TMS_LINE = /^(\s+tms_cli:)(.*)$/;

/** The line index of `testing.tms_cli` in the yaml text; -1 when the block or the key is absent. */
function tmsCliLine(lines: string[]): number {
  const testing = lines.findIndex(l => /^testing:\s*(?:#.*)?$/.test(l));
  if (testing < 0) { return -1; }
  for (let i = testing + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.trimStart().startsWith('#')) { continue; }
    if (!/^\s/.test(line)) { return -1; }
    if (TMS_LINE.test(line)) { return i; }
  }
  return -1;
}

/** `testing.tms_cli` as the yaml text holds it; null when the key is absent or null. Reads text, so a caller with no yaml parser can use it. */
export function readTmsCli(yamlText: string): string | null {
  const lines = yamlText.split('\n');
  const at = tmsCliLine(lines);
  if (at < 0) { return null; }
  const { value } = splitComment(TMS_LINE.exec(lines[at])![2]);
  const bare = value.replace(/^(['"])(.*)\1$/, '$2');
  return bare === '' || bare === 'null' || bare === '~' ? null : bare;
}

/** `testing.tms_cli` rewritten in place; comments and every other byte stay. */
export function applyTmsCli(yamlText: string, tmsCli: string): { ok: true, text: string } | { ok: false, error: string } {
  const lines = yamlText.split('\n');
  const at = tmsCliLine(lines);
  if (at < 0) { return { ok: false, error: lines.some(l => l.startsWith('testing:')) ? 'testing.tms_cli: not found' : 'no top-level testing: block in .agents/project.yaml' }; }
  const m = TMS_LINE.exec(lines[at])!;
  const { comment } = splitComment(m[2]);
  lines[at] = `${m[1]} ${tmsCli}${comment}`;
  return { ok: true, text: lines.join('\n') };
}

export interface TmsEnv {
  TMS_PROVIDER?: string
  AUTO_SYNC?: string
  XRAY_CLIENT_ID?: string
  XRAY_CLIENT_SECRET?: string
}

/**
 * The ways the yaml and `.env` disagree about the TMS, one sentence each; empty
 * when `tms_cli` is unset (nothing was chosen yet) or they agree. An unset
 * `TMS_PROVIDER` reads as the runtime reads it: `xray`.
 */
export function tmsContradictions(tmsCli: unknown, env: TmsEnv): string[] {
  const modality = modalityOfTmsCli(tmsCli);
  if (modality === null) { return []; }
  const want = tmsSettings(modality);
  const provider = (env.TMS_PROVIDER ?? '').trim() || 'xray';
  const out: string[] = [];
  if (provider !== want.provider) {
    out.push(`testing.tms_cli is "${want.tmsCli}" (${modality}) but TMS_PROVIDER is ${(env.TMS_PROVIDER ?? '').trim() === '' ? 'unset, which means xray' : provider}: it should be ${want.provider}`);
  }
  const sync = (env.AUTO_SYNC ?? '').trim() === 'true';
  if (sync && modality !== 'jira-xray') { out.push(`AUTO_SYNC is true but testing.tms_cli is "${want.tmsCli}" (${modality}): nothing is written back to Xray`); }
  if (sync && modality === 'jira-xray' && ((env.XRAY_CLIENT_ID ?? '').trim() === '' || (env.XRAY_CLIENT_SECRET ?? '').trim() === '')) {
    out.push('AUTO_SYNC is true and TMS_PROVIDER is xray, but XRAY_CLIENT_ID or XRAY_CLIENT_SECRET is empty');
  }
  return out;
}
