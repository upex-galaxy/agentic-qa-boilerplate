import type { ParityFinding } from './updater-parity';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { normalizeWhitespace } from './updater-core';
import { diffNoIndex } from './updater-parity';

export const EDD_WORKFLOWS_DIR = '.github/workflows';
export const EDD_WORKFLOW_VERSIONS_FILE = 'cli/lib/edd-workflow-versions.json';
export const EDD_JUDGE_WORKFLOW = 'edd-judge.yml';
export const EDD_WORKFLOW_FILES = ['edd-run.yml', EDD_JUDGE_WORKFLOW, 'evidence.yml', 'edd-promotion.yml'];
export const EDD_WORKFLOWS_DOC = 'INSTALLER.md, "EDD workflows refresh when untouched"';

const MANIFEST_DESCRIPTION = 'Every upstream version of each EDD workflow: sha256 of its whitespace-normalized content -> git blob of that version. `bun sync` refreshes a project copy that matches one of them. Regenerate with `bun scripts/edd-workflow-versions.ts --write`; `--check` (repo:gates) fails when a workflow changed without it.';

export interface EddWorkflowVersions {
  description: string
  files: Record<string, Record<string, string>>
}

export type EddWorkflowAction = 'current' | 'refresh' | 'edited' | 'protected' | 'missing' | 'no-upstream';

export interface EddWorkflowPlanEntry {
  file: string
  path: string
  action: EddWorkflowAction
}

export function workflowHash(content: string): string {
  return createHash('sha256').update(normalizeWhitespace(content)).digest('hex');
}

export function readEddWorkflowVersions(root: string): EddWorkflowVersions | null {
  const file = path.join(root, EDD_WORKFLOW_VERSIONS_FILE);
  if (!fs.existsSync(file)) { return null; }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<EddWorkflowVersions>;
    if (parsed === null || typeof parsed !== 'object' || typeof parsed.files !== 'object' || parsed.files === null) { return null; }
    return { description: parsed.description ?? MANIFEST_DESCRIPTION, files: parsed.files };
  }
  catch {
    return null;
  }
}

function readText(file: string): string | null {
  return fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8') : null;
}

export function planEddWorkflowRefresh(input: {
  root: string
  upstreamDir: string
  files: readonly string[]
  protectedPaths: readonly string[]
  versions: EddWorkflowVersions | null
}): EddWorkflowPlanEntry[] {
  const kept = new Set(input.protectedPaths.map(p => p.replace(/\\/g, '/')));
  return input.files.map((file) => {
    const rel = `${EDD_WORKFLOWS_DIR}/${file}`;
    const upstream = readText(path.join(input.upstreamDir, rel));
    if (upstream === null) { return { file, path: rel, action: 'no-upstream' }; }
    const local = readText(path.join(input.root, rel));
    if (local === null) { return { file, path: rel, action: 'missing' }; }
    if (kept.has(rel)) { return { file, path: rel, action: 'protected' }; }
    const hash = workflowHash(local);
    if (hash === workflowHash(upstream)) { return { file, path: rel, action: 'current' }; }
    const known = input.versions?.files[file] ?? {};
    return { file, path: rel, action: known[hash] !== undefined ? 'refresh' : 'edited' };
  });
}

export function applyEddWorkflowPlan(plan: readonly EddWorkflowPlanEntry[], root: string, upstreamDir: string): string[] {
  const written: string[] = [];
  for (const entry of plan) {
    if (entry.action !== 'refresh' && entry.action !== 'missing') { continue; }
    const target = path.join(root, entry.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(upstreamDir, entry.path), target);
    written.push(entry.path);
  }
  return written;
}

export function eddWorkflowFindings(
  plan: readonly EddWorkflowPlanEntry[],
  delivered: readonly string[],
  root: string,
  upstreamDir: string,
): Omit<ParityFinding, 'id'>[] {
  const findings: Omit<ParityFinding, 'id'>[] = [];
  for (const entry of plan) {
    if (entry.action !== 'edited') { continue; }
    findings.push({
      surface: 'components',
      path: entry.path,
      evidence: `EDD workflow edited locally: it matches no upstream version (${EDD_WORKFLOW_VERSIONS_FILE}), so bun sync kept it; to take upstream, delete the file and run bun sync again; to keep your edit on purpose, list the path in updater.protected_paths`,
      suggested: 'merge',
      blocking: false,
      diff: diffNoIndex(path.join(root, entry.path), path.join(upstreamDir, entry.path)),
    });
  }
  const judge = `${EDD_WORKFLOWS_DIR}/${EDD_JUDGE_WORKFLOW}`;
  if (delivered.includes(judge)) {
    findings.push({
      surface: 'components',
      path: judge,
      evidence: `informational: bun sync delivered the EDD judge; it posts edd/evidence with the judge's GitHub App only once the project has the edd-judge environment, the EDD_APP_CLIENT_ID and EDD_APP_ID variables and the EDD_APP_PRIVATE_KEY secret (without them it posts as GitHub Actions); bun sync never changes GitHub settings: see ${EDD_WORKFLOWS_DOC}`,
      suggested: 'decide',
      blocking: false,
    });
  }
  return findings;
}

function git(root: string, args: string[]): string | null {
  const res = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return res.status === 0 ? res.stdout : null;
}

export function historyBlobs(root: string, rel: string): string[] {
  const out = git(root, ['log', '--format=', '--raw', '--no-abbrev', '--', rel]);
  if (out === null) { return []; }
  const blobs: string[] = [];
  for (const line of out.split('\n')) {
    const match = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*\t/.exec(line);
    if (match && !/^0+$/.test(match[1]) && !blobs.includes(match[1])) { blobs.push(match[1]); }
  }
  return blobs;
}

export function buildEddWorkflowVersions(
  root: string,
  files: readonly string[],
  prior: EddWorkflowVersions | null,
): EddWorkflowVersions {
  const result: Record<string, Record<string, string>> = {};
  for (const file of [...files].sort()) {
    const rel = `${EDD_WORKFLOWS_DIR}/${file}`;
    const known: Record<string, string> = { ...(prior?.files[file] ?? {}) };
    for (const blob of historyBlobs(root, rel)) {
      const content = git(root, ['cat-file', '-p', blob]);
      if (content === null) { continue; }
      const hash = workflowHash(content);
      if (known[hash] === undefined) { known[hash] = blob; }
    }
    const current = readText(path.join(root, rel));
    if (current !== null) {
      const hash = workflowHash(current);
      if (known[hash] === undefined) { known[hash] = (git(root, ['hash-object', '--', rel]) ?? '').trim(); }
    }
    result[file] = Object.fromEntries(Object.entries(known).sort(([a], [b]) => a.localeCompare(b)));
  }
  return { description: MANIFEST_DESCRIPTION, files: result };
}

export function checkEddWorkflowVersions(
  root: string,
  files: readonly string[],
  versions: EddWorkflowVersions | null,
): string[] {
  if (versions === null) { return [`${EDD_WORKFLOW_VERSIONS_FILE} is missing or unreadable`]; }
  const problems: string[] = [];
  for (const file of files) {
    const rel = `${EDD_WORKFLOWS_DIR}/${file}`;
    const current = readText(path.join(root, rel));
    if (current === null) {
      problems.push(`${rel} is missing`);
      continue;
    }
    if (versions.files[file]?.[workflowHash(current)] === undefined) {
      problems.push(`${rel} changed and ${EDD_WORKFLOW_VERSIONS_FILE} does not list its current version`);
    }
  }
  return problems;
}

export function serializeEddWorkflowVersions(versions: EddWorkflowVersions): string {
  return `${JSON.stringify(versions, null, 2)}\n`;
}
