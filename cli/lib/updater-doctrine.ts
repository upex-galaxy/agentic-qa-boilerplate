/**
 * @fileoverview Unresolved-doctrine ledger for `AGENTS.md`.
 *
 * THE PROBLEM. A drift row on a watched file fires ONCE per upstream change:
 * `detectProtectedDrift` stamps a sha marker and the row retires. For most
 * watched files that is right — they are project identity, and the operator's
 * `keep project` is a real answer. `AGENTS.md` is not like them. It is the
 * instruction file EVERY session loads, and skills cite rules by name. Answer
 * `keep project` to a doctrine hunk and the row retires FOREVER while the rule
 * is still absent, so the skills keep citing a rule the project does not have
 * and nothing ever says so again.
 *
 * THE LEDGER. Doctrine debt is tracked by CONTENT, not by the sha marker: a
 * section upstream has and this project does not is recorded in
 * `.template/doctrine-ledger.json` and re-surfaces on every run until the
 * section is actually THERE. Stamping the marker no longer retires it; writing
 * the doctrine does.
 *
 * PROPORTIONATE, because nagging is real and the one-shot design exists for a
 * reason:
 *
 *  - ONE aggregated row for the whole file, never one per section, never the
 *    full diff again. It is a line naming the absent sections and how many runs
 *    they have been absent.
 *  - Informational, never blocking. It never stops a sync.
 *  - Only sections upstream ADDED and the project entirely LACKS. A section
 *    present with different wording is the project's own prose on a rule it
 *    does have; the ordinary drift row already covers that, once.
 *  - It clears itself with no ceremony: write the section, and the next run
 *    finds it and drops it from the ledger.
 *
 * L0 HEADINGS ONLY, by construction. Upstream's `AGENTS.md` is the always-on
 * L0: the doctrine that moved into `.agents/instructions/` arrives synced
 * (the `instructions` component), so it can never be debt. A pre-split
 * project's ledger entries for the old numbered sections resolve on the first
 * run against the L0 (upstream no longer has them in this file), and what it
 * still lacks are the L0 headings themselves (`LOAD PROTOCOL`, `ROUTER`): the
 * migration row (`updater-instructions.ts`) maps the rest.
 *
 * SCOPED TO `AGENTS.md` ONLY. The argument for the ledger is that this one file
 * is loaded by every session and cited by every skill, so its divergence is
 * silent and compounding. No other watched file has that property: a KATA base,
 * a CI workflow or an MCP registry diverges loudly, at the point of use. A
 * ledger on those would be nagging with none of the justification.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { markdownSectionDelta } from './updater-parity';

/** The one file this ledger is scoped to (see the file header). */
export const DOCTRINE_FILE = 'AGENTS.md';

/**
 * Where the ledger lives: the updater's per-developer marker store, beside the
 * sha markers it deliberately does not use, so it sits beside them rather than
 * among them: `.template/upstream-sha/` is documented as one marker per synced
 * entry, and a ledger is not a marker. It carries its own `.gitignore` line — it
 * is runtime state of one machine, never repo content.
 */
export const DOCTRINE_LEDGER_FILE = '.template/doctrine-ledger.json';

export interface DoctrineLedgerEntry {
  /** How many runs have seen this section absent, this one included. */
  runs: number
  /** ISO date of the first run that saw it absent, for a row that can say "since". */
  since: string
}

/** Section heading -> its debt record. Absent file, or unreadable, means no debt yet. */
export type DoctrineLedger = Record<string, DoctrineLedgerEntry>;

export function readDoctrineLedger(repoRoot: string): DoctrineLedger {
  try {
    const raw = fs.readFileSync(path.join(repoRoot, DOCTRINE_LEDGER_FILE), 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) { return {}; }
    const out: DoctrineLedger = {};
    for (const [heading, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'object' || value === null) { continue; }
      const { runs, since } = value as Record<string, unknown>;
      if (typeof runs !== 'number' || typeof since !== 'string') { continue; }
      out[heading] = { runs, since };
    }
    return out;
  }
  catch {
    return {}; // missing or corrupt: the ledger rebuilds itself from the content
  }
}

/** Write the ledger, or delete it when the debt is cleared (no empty file left behind). */
export function writeDoctrineLedger(repoRoot: string, ledger: DoctrineLedger): void {
  const filePath = path.join(repoRoot, DOCTRINE_LEDGER_FILE);
  if (Object.keys(ledger).length === 0) {
    try { fs.rmSync(filePath, { force: true }); }
    catch { /* nothing to clear */ }
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf-8');
}

export interface DoctrineDebt {
  /** The ledger as it stands after this run. */
  ledger: DoctrineLedger
  /** Sections still absent, oldest debt first. */
  outstanding: string[]
  /** Sections that were in the ledger and are now present: cleared this run. */
  resolved: string[]
}

/**
 * Reconcile the ledger against the two copies of the file. A section upstream
 * has and the project lacks is carried (its run count incremented) or opened; a
 * ledgered section the project now has is dropped.
 *
 * Pure: the caller persists the returned ledger. `today` is injected so a row
 * can say "since" without the function reaching for the clock.
 */
export function reconcileDoctrineLedger(
  project: string,
  upstream: string,
  previous: DoctrineLedger,
  today: string,
): DoctrineDebt {
  const absent = new Set(markdownSectionDelta(project, upstream).added);
  const ledger: DoctrineLedger = {};
  const resolved: string[] = [];
  for (const [heading, entry] of Object.entries(previous)) {
    if (absent.has(heading)) { ledger[heading] = { runs: entry.runs + 1, since: entry.since }; }
    else { resolved.push(heading); }
  }
  for (const heading of absent) {
    if (!(heading in ledger)) { ledger[heading] = { runs: 1, since: today }; }
  }
  // Oldest debt first: the section that has been missing longest leads the row.
  const outstanding = Object.keys(ledger).sort((a, b) => ledger[b].runs - ledger[a].runs);
  return { ledger, outstanding, resolved };
}

/**
 * The one-line evidence for the aggregated row, or null when there is no debt.
 * It leads with the count and the oldest entry's age, because that is the part
 * that should feel uncomfortable after the fifth run, and it names how to clear
 * the row: write the section. There is no other way, on purpose.
 */
export function doctrineDebtEvidence(debt: DoctrineDebt, ledger: DoctrineLedger = debt.ledger): string | null {
  if (debt.outstanding.length === 0) { return null; }
  const oldest = ledger[debt.outstanding[0]];
  const listed = debt.outstanding.slice(0, 8).map(h => `"${h}"`).join(', ');
  const more = debt.outstanding.length > 8 ? `, +${debt.outstanding.length - 8} more` : '';
  return [
    `informational: ${debt.outstanding.length} doctrine section(s) upstream has that ${DOCTRINE_FILE} here does not`,
    `unresolved for ${oldest.runs} run(s), since ${oldest.since}`,
    `every session loads this file and skills cite these rules by name, so a missing one fails silently: ${listed}${more}`,
    'this row is tracked by CONTENT, not by the usual one-nudge-per-upstream-change marker — it clears itself on the run that finds the section present, and answering "keep project" does not retire it',
  ].join('; ');
}

/**
 * Read both copies, reconcile, persist (unless `dryRun`) and return the row's
 * evidence. `null` when there is no debt, when either copy is missing, or when
 * the project tracks upstream verbatim.
 */
export function runDoctrineLedger(
  repoRoot: string,
  upstreamDir: string,
  opts: { dryRun?: boolean, today?: string } = {},
): string | null {
  const localPath = path.join(repoRoot, DOCTRINE_FILE);
  const upstreamPath = path.join(upstreamDir, DOCTRINE_FILE);
  if (!fs.existsSync(localPath) || !fs.existsSync(upstreamPath)) { return null; }
  let project: string;
  let upstream: string;
  try {
    project = fs.readFileSync(localPath, 'utf-8');
    upstream = fs.readFileSync(upstreamPath, 'utf-8');
  }
  catch {
    return null;
  }
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const previous = readDoctrineLedger(repoRoot);
  const debt = reconcileDoctrineLedger(project, upstream, previous, today);
  // A dry run writes nothing AND reports the counts as they stand: previewing
  // the debt must not age it, or three previews would read as three runs of
  // being ignored.
  if (opts.dryRun === true) {
    return doctrineDebtEvidence(debt, { ...debt.ledger, ...previous });
  }
  writeDoctrineLedger(repoRoot, debt.ledger);
  return doctrineDebtEvidence(debt);
}

/** The full-text rules a kept `AGENTS.md` binds to (the `instructions:check` rules lint). */
export const CRITICAL_RULES_FILE = '.agents/instructions/agent-critical-rules.md';

/** One critical-rule line a kept `AGENTS.md` must take from upstream, verbatim. */
export interface RuleLineFix {
  n: number
  /**
   * `replace` line `line`, `insert` after line `line`, or `insert-before` line `line` (1-based);
   * `add-heading` when the project has no critical-rules heading (`line` is 0, `text` the heading or a rule line).
   */
  action: 'replace' | 'insert' | 'insert-before' | 'add-heading'
  line: number
  text: string
}

interface L0RuleLine { n: number, name: string, rest: string, pointer: boolean, line: number }

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

const isRulesHeading = (l: string): boolean => /^## 1\. /.test(l);

function l0RuleLines(text: string): L0RuleLine[] {
  const lines = text.split('\n');
  const start = lines.findIndex(isRulesHeading);
  if (start === -1) { return []; }
  const rules: L0RuleLine[] = [];
  for (let i = start + 1; i < lines.length && !lines[i].startsWith('## '); i += 1) {
    const m = /^(\d+)\. \*\*([^*]+)\*\*(.*)$/.exec(lines[i]);
    if (!m) { continue; }
    const full = /\s+Full: (\S+)#(\d+)$/.exec(m[3]);
    const pointer = full !== null && full[1] === path.posix.basename(CRITICAL_RULES_FILE) && full[2] === m[1];
    rules.push({ n: Number(m[1]), name: m[2], rest: full ? m[3].slice(0, full.index) : m[3], pointer, line: i + 1 });
  }
  return rules;
}

function fullRules(text: string): Map<number, { name: string, body: string }> {
  const rules = new Map<number, { name: string, body: string }>();
  let current: { n: number, name: string, body: string[] } | null = null;
  const flush = (): void => { if (current) { rules.set(current.n, { name: current.name, body: current.body.join(' ') }); } };
  for (const line of text.split('\n')) {
    const h = /^## (\d+)\. (.+)$/.exec(line);
    if (h) {
      flush();
      current = { n: Number(h[1]), name: h[2], body: [] };
      continue;
    }
    if (/^#{1,2} /.test(line)) {
      flush();
      current = null;
      continue;
    }
    current?.body.push(line);
  }
  flush();
  return rules;
}

function sentences(rest: string): string[] {
  return rest
    .replace(/^[:.]\s*/, '')
    .split(/(?<=[.!?])\s+(?=[A-Z*`"(])/)
    .map(s => squash(s).replace(/[.:]$/, ''))
    .filter(Boolean);
}

function holds(rule: L0RuleLine, full: Map<number, { name: string, body: string }>): boolean {
  const target = full.get(rule.n);
  if (!rule.pointer || target === undefined || target.name !== rule.name) { return false; }
  const body = squash(target.body);
  return sentences(rule.rest).every(s => body.includes(s));
}

/**
 * The critical-rule lines of a kept `AGENTS.md` that fail the rules lint of
 * `scripts/lint-instructions.ts` (name, pointer, every sentence verbatim in the
 * synced full text), each with upstream's line for that rule and where it
 * goes. A project line that still holds is left alone, however it is worded; a
 * rule upstream's own line does not satisfy is skipped.
 */
export function ruleLineFixes(project: string, upstream: string, rules: string | null): RuleLineFix[] {
  if (rules === null) { return []; }
  const full = fullRules(rules);
  const mine = l0RuleLines(project);
  const upstreamLines = upstream.split('\n');
  const heading = project.split('\n').findIndex(isRulesHeading) + 1;
  const fixes: RuleLineFix[] = [];
  for (const theirs of l0RuleLines(upstream)) {
    if (!holds(theirs, full)) { continue; }
    const text = upstreamLines[theirs.line - 1] ?? '';
    if (mine.length === 0) {
      if (heading > 0) { fixes.push({ n: theirs.n, action: 'insert', line: heading, text }); }
      else {
        if (fixes.length === 0) { fixes.push({ n: 0, action: 'add-heading', line: 0, text: upstreamLines.find(isRulesHeading) ?? '' }); }
        fixes.push({ n: theirs.n, action: 'add-heading', line: 0, text });
      }
      continue;
    }
    const own = mine.find(r => r.n === theirs.n);
    if (own) {
      if (!holds(own, full)) { fixes.push({ n: theirs.n, action: 'replace', line: own.line, text }); }
      continue;
    }
    const earlier = mine.filter(r => r.n < theirs.n).at(-1);
    fixes.push(earlier ? { n: theirs.n, action: 'insert', line: earlier.line, text } : { n: theirs.n, action: 'insert-before', line: mine[0].line, text });
  }
  return fixes;
}

const PLACE = { 'replace': 'Replace line', 'insert': 'Insert after line', 'insert-before': 'Insert before line' } as const;

/** Where an edit lands relative to its line: after it, on it, before it. */
const DEPTH = { 'insert': 0.5, 'replace': 0, 'insert-before': -0.5 } as const;

/**
 * One note block per place, rules inserted at the same line sharing a block in
 * rule order. Blocks run bottom-up (an insert after a line, then its
 * replacement, then an insert before it), so applied in the order listed each
 * edit lies above the ones already made and every line number still holds.
 */
function placeLines(fixes: RuleLineFix[]): string[] {
  const added = fixes.filter(f => f.action === 'add-heading');
  if (added.length > 0) {
    return [[`${DOCTRINE_FILE} has no \`## 1.\` critical-rules heading. Add the heading and its rule lines, in this order:`, ...added.map(f => f.text)].join('\n')];
  }
  const blocks: { key: string, at: number, head: string, lines: string[] }[] = [];
  for (const f of fixes) {
    if (f.action === 'add-heading') { continue; }
    const key = `${f.action}:${f.line}`;
    const same = f.action === 'replace' ? undefined : blocks.find(b => b.key === key);
    if (same) { same.lines.push(f.text); continue; }
    blocks.push({ key, at: f.line + DEPTH[f.action], head: `${PLACE[f.action]} ${f.line} of ${DOCTRINE_FILE}${f.action === 'replace' ? ' with' : ''}:`, lines: [f.text] });
  }
  const notes = blocks.sort((a, b) => b.at - a.at).map(b => [b.head, ...b.lines].join('\n'));
  return notes.length > 1 ? [`Apply these ${notes.length} edits to ${DOCTRINE_FILE} in the order listed: they run from the bottom of the file up, so each line number still holds.`, ...notes] : notes;
}

/**
 * The parity row's evidence and note for the critical-rule lines a kept
 * `AGENTS.md` must take from upstream, or null when there are none. The
 * updater never rewrites `AGENTS.md` (it is the project's); the note carries
 * each line verbatim and the line it replaces or follows.
 */
export function ruleLinesFinding(repoRoot: string, upstreamDir: string): { evidence: string, note: string } | null {
  const read = (p: string): string | null => {
    try { return fs.readFileSync(p, 'utf-8'); }
    catch { return null; }
  };
  const project = read(path.join(repoRoot, DOCTRINE_FILE));
  const upstream = read(path.join(upstreamDir, DOCTRINE_FILE));
  if (project === null || upstream === null) { return null; }
  const fixes = ruleLineFixes(project, upstream, read(path.join(repoRoot, CRITICAL_RULES_FILE)));
  if (fixes.length === 0) { return null; }
  return {
    evidence: `critical rules ${fixes.filter(f => f.n > 0).map(f => f.n).join(', ')} of ${DOCTRINE_FILE} no longer match ${CRITICAL_RULES_FILE}, so \`bun run instructions:check\` fails until each takes upstream's line verbatim (the lines and where they go are in the saved file)`,
    note: placeLines(fixes).join('\n\n'),
  };
}
