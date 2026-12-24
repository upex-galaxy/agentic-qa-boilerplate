/**
 * @fileoverview Which opt-in testing capabilities a project uses (`capabilities:`
 * in `.agents/project.yaml`).
 *
 * It copies the design of `harnesses:` (`harness-selection.ts`, ADR-0012) with
 * one difference: a capability is OFF unless it is listed. There is no detection
 * from files, because a stray folder must never switch a capability on. Absent,
 * `null` and `[]` all mean none.
 *
 *  1. The boilerplate itself (`isSchemaOwner`) selects every capability, so its
 *     own gates keep checking the folders and skills it ships.
 *  2. An explicit list wins.
 *  3. Anything else selects none.
 *
 * The web, API and DB building blocks (`ui-testing`, `api-testing`,
 * `db-testing`) are not capabilities in this sense: they are always delivered.
 * Not to be confused with `metadata.requires_capabilities` in a skill, which
 * names MCP capabilities (`db`, `api-schema`).
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

import { applySplices, isSchemaOwner, locateLeaf } from './agents-schema.ts';

export const CAPABILITIES = ['data-quality', 'performance', 'mobile', 'security'] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** The yaml key, top level of `.agents/project.yaml`. */
export const CAPABILITIES_KEY = 'capabilities';

export const CAPABILITY_LABEL: Record<Capability, string> = {
  'data-quality': 'Data quality (Great Expectations)',
  'performance': 'Performance (k6)',
  'mobile': 'Mobile (Appium + WebdriverIO)',
  'security': 'Security (HTTP checks, Semgrep, Gitleaks, OSV-Scanner, ZAP, Nuclei)',
};

/** The skill each capability ships, under `.agents/skills/`. */
export const CAPABILITY_SKILL: Record<Capability, string> = {
  'data-quality': 'data-quality-testing',
  'performance': 'performance-testing',
  'mobile': 'mobile-testing',
  'security': 'security-testing',
};

/** The shared contract folder: delivered only while at least one capability is declared. */
export const CAPABILITY_CONTRACT_PATH = 'capabilities/_contract';

/** The folder's index page, delivered under the same condition. */
export const CAPABILITY_README_PATH = 'capabilities/README.md';

/**
 * What `bun sync` never delivers, watches or reports for a capability the
 * project did not declare: its folder and its skill. A directory entry covers
 * everything under it.
 */
export const CAPABILITY_SYNC_PATHS: Record<Capability, readonly string[]> = {
  'data-quality': ['capabilities/data-quality', '.agents/skills/data-quality-testing'],
  'performance': ['capabilities/performance', '.agents/skills/performance-testing'],
  'mobile': ['capabilities/mobile', '.agents/skills/mobile-testing'],
  'security': ['capabilities/security', '.agents/skills/security-testing'],
};

export type CapabilitySource = 'boilerplate' | 'declared' | 'off';

export interface CapabilitySelection {
  /** In use, in declared order. Empty is the normal state. */
  capabilities: Capability[]
  /** Not in use, canonical order. */
  skipped: Capability[]
  source: CapabilitySource
  /** A `capabilities:` value that could not be used as written; each names what was ignored. */
  warnings: string[]
}

export function isCapability(value: unknown): value is Capability {
  return typeof value === 'string' && (CAPABILITIES as readonly string[]).includes(value);
}

/** The raw `capabilities:` value: `undefined` when the key, the file or a parse is missing. */
export function readDeclaredCapabilityValue(root: string): unknown {
  const path = join(resolve(root), '.agents', 'project.yaml');
  if (!existsSync(path)) { return undefined; }
  try {
    const parsed = parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
    return parsed !== null && typeof parsed === 'object' ? parsed[CAPABILITIES_KEY] : undefined;
  }
  catch { return undefined; }
}

function readSchemaOwner(root: string): boolean {
  const packageJson = join(root, 'package.json');
  return existsSync(packageJson) && isSchemaOwner(readFileSync(packageJson, 'utf8'));
}

function selection(capabilities: Capability[], source: CapabilitySource, warnings: string[] = []): CapabilitySelection {
  return { capabilities, skipped: CAPABILITIES.filter(c => !capabilities.includes(c)), source, warnings };
}

export interface CapabilitySelectionOptions {
  /** Overrides the `package.json` read (tests). */
  schemaOwner?: boolean
}

export function declaredCapabilities(root = process.cwd(), options: CapabilitySelectionOptions = {}): CapabilitySelection {
  const resolvedRoot = resolve(root);
  if (options.schemaOwner ?? readSchemaOwner(resolvedRoot)) {
    return selection([...CAPABILITIES], 'boilerplate');
  }
  const raw = readDeclaredCapabilityValue(resolvedRoot);
  if (raw === undefined || raw === null) { return selection([], 'off'); }
  if (!Array.isArray(raw)) {
    return selection([], 'off', [`${CAPABILITIES_KEY}: must be a list (e.g. [performance]), treated as none`]);
  }
  const warnings: string[] = [];
  const declared: Capability[] = [];
  for (const entry of raw) {
    if (!isCapability(entry)) { warnings.push(`${CAPABILITIES_KEY}: ignored ${JSON.stringify(entry)} (one of ${CAPABILITIES.join(', ')})`); }
    else if (!declared.includes(entry)) { declared.push(entry); }
  }
  return selection(declared, declared.length > 0 ? 'declared' : 'off', warnings);
}

/** The explicit, usable entries of `capabilities:` (empty when absent, null or unusable). */
export function explicitCapabilities(root: string): Capability[] {
  const raw = readDeclaredCapabilityValue(root);
  if (!Array.isArray(raw)) { return []; }
  return raw.filter(isCapability).filter((entry, index, all) => all.indexOf(entry) === index);
}

/**
 * The yaml text with `capabilities:` set to `capabilities`, as a parser-located
 * splice (never a re-serialization). The value lands on the key's own line and a
 * trailing comment survives; an absent key is appended. The result is re-parsed,
 * and a mismatch throws instead of returning a file that means something else.
 */
export function withCapabilities(yamlText: string, capabilities: readonly Capability[]): string {
  const value = `[${capabilities.join(', ')}]`;
  const located = locateLeaf(yamlText, [CAPABILITIES_KEY]);
  const out = located !== null
    ? applySplices(yamlText, [{ range: [located.afterKey, located.value[1]], text: ` ${value}` }])
    : `${yamlText.replace(/\n*$/, '\n')}\n${CAPABILITIES_KEY}: ${value}\n`;
  const parsed = (parseYaml(out) as Record<string, unknown> | null)?.[CAPABILITIES_KEY];
  if (!Array.isArray(parsed) || parsed.join(',') !== capabilities.join(',')) {
    throw new Error(`${CAPABILITIES_KEY}: the write did not re-parse as ${value}`);
  }
  return out;
}

/**
 * `CAPABILITY_SYNC_PATHS` of every capability not in use, plus the shared
 * contract folder and the index page while none is. Empty in the boilerplate.
 */
export function unusedCapabilityPaths(root: string, chosen: CapabilitySelection = declaredCapabilities(root)): string[] {
  const paths = chosen.skipped.flatMap(capability => [...CAPABILITY_SYNC_PATHS[capability]]);
  if (chosen.capabilities.length === 0) { paths.push(CAPABILITY_CONTRACT_PATH, CAPABILITY_README_PATH); }
  return paths;
}
