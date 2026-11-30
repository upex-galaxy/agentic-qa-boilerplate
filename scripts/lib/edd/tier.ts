import type { AgenticCheck, Depth, LoadedContract } from './contract.ts';

import { depthRank, fileDepth } from './depth.ts';
import { changedFiles, gitOk } from './git.ts';
import { changeDepthWithKeys } from './verify.ts';

export type Tier = 'bounded' | 'critical';

export interface LabeledPr { number: number, label: string, commits: string[] }

export interface TierInput {
  cwd: string
  targetTip: string
  candidate: string
  loaded: LoadedContract
  raise?: Depth | null
  labeledPrs?: (labels: string[]) => LabeledPr[] | null
}

export interface TierResult { tier: Tier, depth: Depth, reasons: string[], files: string[], pertinent: AgenticCheck[], regression: AgenticCheck[], smoke: AgenticCheck[] }

const SHOWN = 5;

function listed(items: string[]): string {
  return `${items.slice(0, SHOWN).join(', ')}${items.length > SHOWN ? ` and ${items.length - SHOWN} more` : ''}`;
}

function short(sha: string): string {
  return sha.slice(0, 12);
}

export function promotionTier(input: TierInput): TierResult {
  const { cwd, targetTip, candidate, loaded } = input;
  const { promote, agentic, depth: rules } = loaded.contract;
  if (!promote) { throw new Error(`the contract read from ${loaded.source} declares no evidence.promote block`); }
  const req = changeDepthWithKeys(cwd, targetTip, changedFiles(cwd, targetTip, candidate), candidate, loaded, input.raise ?? null, ['change', 'promote']);
  const triggers: string[] = [];
  if (depthRank(req.depth) >= depthRank(promote.regression_at)) {
    triggers.push(`the range is at depth ${req.depth}, at or above regression_at ${promote.regression_at}`);
  }
  if (promote.unmatched === 'regression') {
    const loose = req.files.filter(f => fileDepth(f, rules).rule === null);
    if (loose.length > 0) { triggers.push(`${loose.length} file(s) no depth rule matches, uncertain under unmatched regression: ${listed(loose)}`); }
  }
  if (promote.labels.length > 0) {
    let prs: LabeledPr[] | null;
    try { prs = input.labeledPrs ? input.labeledPrs(promote.labels) : null; }
    catch { prs = null; }
    if (prs === null) {
      triggers.push(`the pull request labels (${promote.labels.join(', ')}) could not be read, so a regression label in the range cannot be ruled out`);
    }
    else {
      const range = new Set(gitOk(cwd, ['rev-list', candidate, '--not', targetTip]).split('\n').map(s => s.trim()).filter(Boolean));
      const hits = prs.filter(p => promote.labels.includes(p.label) && p.commits.some(c => range.has(c)));
      if (hits.length > 0) { triggers.push(`pull request(s) in the range carry a regression label: ${listed(hits.map(p => `#${p.number} (${p.label})`))}`); }
    }
  }
  const tier: Tier = triggers.length > 0 ? 'critical' : 'bounded';
  const byId = (ids: string[]): AgenticCheck[] => ids.map(id => agentic.find(c => c.id === id)).filter((c): c is AgenticCheck => c !== undefined);
  const regression = tier === 'critical' ? byId(promote.regression) : [];
  return {
    tier,
    depth: req.depth,
    reasons: [...req.reasons, ...triggers.map(t => `regression: ${t}`)],
    files: req.files,
    pertinent: req.required.filter(c => !regression.includes(c)),
    regression,
    smoke: byId(promote.smoke),
  };
}

export function labeledPrsFrom(json: string, labels: string[], limit: number): LabeledPr[] | null {
  let rows: unknown;
  try { rows = JSON.parse(json); }
  catch { return null; }
  if (!Array.isArray(rows) || rows.length >= limit) { return null; }
  const out: LabeledPr[] = [];
  for (const r of rows as { number?: unknown, labels?: unknown, mergeCommit?: { oid?: unknown } | null, headRefOid?: unknown }[]) {
    if (typeof r?.number !== 'number' || !Array.isArray(r.labels)) { return null; }
    const names = (r.labels as { name?: unknown }[]).map(l => l?.name);
    if (names.some(n => typeof n !== 'string')) { return null; }
    const lower = (names as string[]).map(n => n.toLowerCase());
    const commits = [r.mergeCommit?.oid, r.headRefOid].filter((s): s is string => typeof s === 'string');
    for (const label of labels.filter(l => lower.includes(l.toLowerCase()))) { out.push({ number: r.number, label, commits }); }
  }
  return out;
}

export function prCommitsFrom(json: string, limit: number): string[] | null {
  let doc: unknown;
  try { doc = JSON.parse(json); }
  catch { return null; }
  const commits = (doc as { commits?: unknown } | null)?.commits;
  if (!Array.isArray(commits) || commits.length >= limit) { return null; }
  const oids = (commits as { oid?: unknown }[]).map(c => c?.oid);
  return oids.every((o): o is string => typeof o === 'string') ? oids : null;
}

export function candidateDeploymentProblems(candidate: string, deployed: string | null): string[] {
  if (deployed === null) { return [`the deployment's commit could not be read: a run against it does not count for the candidate ${short(candidate)}`]; }
  if (deployed !== candidate) { return [`the deployment runs ${short(deployed)}, not the candidate ${short(candidate)}: a run against it does not count; deploy the candidate and run again`]; }
  return [];
}
