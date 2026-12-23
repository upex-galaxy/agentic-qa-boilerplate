/**
 * @fileoverview The Open Questions ledger of a Story: one living `## Open Questions`
 * comment per Story, kept only by `bun run jira:questions` (shift-left-testing,
 * `references/question-ledger.md`). The human view is rendered above a JSON code
 * block that holds the state; only the code block is parsed back.
 */

export type Audience = 'po' | 'dev';
export type QuestionStatus = 'open' | 'answered' | 'resolved' | 'settled';
export type Resolution = 'followed' | 'decided';

export interface Actor { name: string, accountId: string }

export interface HistoryEntry { at: string, verb: string, by: string, note?: string }

export interface Question {
  id: string
  for: Audience
  question: string
  proposal: string | null
  basis: string | null
  blocking: boolean
  dependsOn: string[]
  appliesTo: string[]
  status: QuestionStatus
  answer: string | null
  answeredBy: string | null
  source: string | null
  resolution: Resolution | null
  rejected: string | null
  settledBy: string | null
  history: HistoryEntry[]
}

export interface Ledger { version: 1, next: Record<Audience, number>, questions: Question[] }

export const LEDGER_HEADING = 'Open Questions';
const DATA_LANGUAGE = 'json';

export function emptyLedger(): Ledger {
  return { version: 1, next: { po: 1, dev: 1 }, questions: [] };
}

export const EXIT_LEDGER_CORRUPT = 4;

export class LedgerError extends Error {
  constructor(message: string, readonly exitCode = 1) {
    super(message);
    this.name = 'LedgerError';
  }
}

const corrupt = (message: string): LedgerError => new LedgerError(`${message}. Restore the comment from its history, then record the change with the script (an answer goes through answer or approve)`, EXIT_LEDGER_CORRUPT);

function find(ledger: Ledger, id: string): Question {
  const q = ledger.questions.find(item => item.id === id.toUpperCase());
  if (!q) { throw new LedgerError(`no question ${id} in this ledger`); }
  return q;
}

function stamp(q: Question, verb: string, actor: Actor, at: string, note?: string): void {
  q.history.push(note ? { at, verb, by: actor.name, note } : { at, verb, by: actor.name });
}

export interface AddInput {
  for: Audience
  question: string
  proposal?: string
  basis?: string
  blocking?: boolean
  dependsOn?: string[]
  appliesTo?: string[]
}

export function addQuestion(ledger: Ledger, input: AddInput, actor: Actor, at: string): Question {
  if (!input.question.trim()) { throw new LedgerError('a question needs its text'); }
  for (const dep of input.dependsOn ?? []) { find(ledger, dep); }
  const n = ledger.next[input.for];
  ledger.next[input.for] = n + 1;
  const q: Question = {
    id: `${input.for.toUpperCase()}-${String(n).padStart(2, '0')}`,
    for: input.for,
    question: input.question.trim(),
    proposal: input.proposal?.trim() || null,
    basis: input.basis?.trim() || null,
    blocking: input.blocking ?? false,
    dependsOn: (input.dependsOn ?? []).map(d => d.toUpperCase()),
    appliesTo: input.appliesTo ?? [],
    status: 'open',
    answer: null,
    answeredBy: null,
    source: null,
    resolution: null,
    rejected: null,
    settledBy: null,
    history: [],
  };
  stamp(q, 'add', actor, at);
  ledger.questions.push(q);
  return q;
}

function requireOpen(q: Question, verb: string): void {
  if (q.status !== 'open') { throw new LedgerError(`${q.id} is ${q.status}; ${verb} needs an open question (reopen it first)`); }
}

export function answerQuestion(ledger: Ledger, id: string, answer: string, answeredBy: string, source: string | null, actor: Actor, at: string): Question {
  const q = find(ledger, id);
  requireOpen(q, 'answer');
  if (!answer.trim()) { throw new LedgerError('an answer needs its text'); }
  if (!answeredBy.trim()) { throw new LedgerError('name the person who answered (--by)'); }
  Object.assign(q, { status: 'answered', answer: answer.trim(), answeredBy: answeredBy.trim(), source, resolution: null, rejected: null });
  stamp(q, 'answer', actor, at, source ?? undefined);
  return q;
}

export function approveQuestion(ledger: Ledger, id: string, answeredBy: string, source: string | null, actor: Actor, at: string): Question {
  const q = find(ledger, id);
  if (!q.proposal) { throw new LedgerError(`${q.id} has no proposal to approve; use answer`); }
  return answerQuestion(ledger, id, q.proposal, answeredBy, source, actor, at);
}

export function resolveQuestion(ledger: Ledger, id: string, resolution: Resolution, basis: string, rejected: string | null, actor: Actor, at: string, answer?: string): Question {
  const q = find(ledger, id);
  requireOpen(q, 'resolve');
  if (answer?.trim()) { q.proposal = answer.trim(); }
  if (!q.proposal) { throw new LedgerError(`${q.id} has no proposal; pass --answer or revise it with one before resolving`); }
  if (!basis.trim()) { throw new LedgerError('a resolution needs its basis (--basis)'); }
  if (resolution === 'decided' && !rejected?.trim()) { throw new LedgerError('a decided resolution needs the option it beat (--rejected)'); }
  Object.assign(q, { status: 'resolved', answer: q.proposal, answeredBy: `the agent (session of ${actor.name})`, basis: basis.trim(), resolution, rejected: rejected?.trim() || null });
  stamp(q, `resolve:${resolution}`, actor, at);
  return q;
}

export function settleQuestion(ledger: Ledger, id: string, fromId: string, note: string, actor: Actor, at: string): Question {
  const q = find(ledger, id);
  const from = find(ledger, fromId);
  requireOpen(q, 'settle');
  if (from.status === 'open') { throw new LedgerError(`${from.id} is still open; it cannot settle ${q.id}`); }
  if (from.id === q.id) { throw new LedgerError('a question cannot settle itself'); }
  Object.assign(q, { status: 'settled', settledBy: from.id, answer: note.trim() || `settled by the answer to ${from.id}`, answeredBy: from.answeredBy });
  stamp(q, 'settle', actor, at, from.id);
  return q;
}

export interface ReviseInput { question?: string, proposal?: string, basis?: string, blocking?: boolean, dependsOn?: string[], appliesTo?: string[] }

export function reviseQuestion(ledger: Ledger, id: string, input: ReviseInput, actor: Actor, at: string): Question {
  const q = find(ledger, id);
  requireOpen(q, 'revise');
  for (const dep of input.dependsOn ?? []) {
    if (find(ledger, dep).id === q.id) { throw new LedgerError('a question cannot depend on itself'); }
  }
  if (input.question !== undefined) { q.question = input.question.trim(); }
  if (input.proposal !== undefined) { q.proposal = input.proposal.trim() || null; }
  if (input.basis !== undefined) { q.basis = input.basis.trim() || null; }
  if (input.blocking !== undefined) { q.blocking = input.blocking; }
  if (input.dependsOn !== undefined) { q.dependsOn = input.dependsOn.map(d => d.toUpperCase()); }
  if (input.appliesTo !== undefined) { q.appliesTo = input.appliesTo; }
  stamp(q, 'revise', actor, at);
  return q;
}

export function reopenQuestion(ledger: Ledger, id: string, reason: string, actor: Actor, at: string): Question {
  const q = find(ledger, id);
  if (q.status === 'open') { throw new LedgerError(`${q.id} is already open`); }
  if (!reason.trim()) { throw new LedgerError('say why it is reopened (--reason)'); }
  const previous = q.answer;
  Object.assign(q, { status: 'open', proposal: previous ?? q.proposal, answer: null, answeredBy: null, source: null, resolution: null, rejected: null, settledBy: null });
  stamp(q, 'reopen', actor, at, reason.trim());
  return q;
}

export function gate(ledger: Ledger): { pass: boolean, blocking: Question[] } {
  const blocking = ledger.questions.filter(q => q.blocking && q.status === 'open');
  return { pass: blocking.length === 0, blocking };
}

export function parseLedger(raw: string): Ledger {
  let data: unknown;
  try { data = JSON.parse(raw); }
  catch { throw corrupt('the ledger data block is not valid JSON; the comment was edited by hand'); }
  const l = data as Ledger;
  if (l?.version !== 1 || !Array.isArray(l.questions) || typeof l.next?.po !== 'number' || typeof l.next?.dev !== 'number') {
    throw corrupt('the ledger data block has an unknown shape; the comment was edited by hand');
  }
  return l;
}

export interface AdfNode { type: string, attrs?: Record<string, unknown>, content?: AdfNode[], text?: string, marks?: Array<{ type: string }> }
export interface AdfDoc { type: 'doc', version: 1, content: AdfNode[] }

const text = (value: string, strong = false): AdfNode => (strong ? { type: 'text', text: value, marks: [{ type: 'strong' }] } : { type: 'text', text: value });
const paragraph = (...parts: AdfNode[]): AdfNode => ({ type: 'paragraph', content: parts });
const heading = (level: number, value: string): AdfNode => ({ type: 'heading', attrs: { level }, content: [text(value)] });
const item = (...parts: AdfNode[]): AdfNode => ({ type: 'listItem', content: [paragraph(...parts)] });

function statusLine(q: Question): string {
  if (q.status === 'open') { return q.blocking ? 'OPEN, blocking' : 'OPEN'; }
  if (q.status === 'settled') { return `SETTLED by ${q.settledBy}`; }
  if (q.status === 'resolved') { return `RESOLVED by ${q.answeredBy} (${q.resolution})`; }
  return `ANSWERED by ${q.answeredBy}`;
}

function questionBlock(q: Question): AdfNode[] {
  const rows: AdfNode[] = [item(text('Question: ', true), text(q.question))];
  if (q.proposal && q.status === 'open') { rows.push(item(text('Proposal: ', true), text(q.proposal))); }
  if (q.answer && q.status !== 'open') { rows.push(item(text('Answer: ', true), text(q.answer))); }
  if (q.basis) { rows.push(item(text('Basis: ', true), text(q.basis))); }
  if (q.rejected) { rows.push(item(text('Rejected: ', true), text(q.rejected))); }
  if (q.source) { rows.push(item(text('Source: ', true), text(q.source))); }
  if (q.dependsOn.length > 0) { rows.push(item(text('Depends on: ', true), text(q.dependsOn.join(', ')))); }
  if (q.appliesTo.length > 0) { rows.push(item(text('Applies to: ', true), text(q.appliesTo.join(', ')))); }
  return [heading(3, `${q.id} · ${q.for === 'po' ? 'PO' : 'Dev'} · ${statusLine(q)}`), { type: 'bulletList', content: rows }];
}

export function renderLedger(ledger: Ledger): AdfDoc {
  const open = ledger.questions.filter(q => q.status === 'open');
  const closed = ledger.questions.filter(q => q.status !== 'open');
  const content: AdfNode[] = [
    heading(2, LEDGER_HEADING),
    paragraph(text(`${open.length} open (${open.filter(q => q.blocking).length} blocking), ${closed.length} closed. Answer in a reply or to QA; this comment is kept by a script and rewritten on every change, so an edit here is lost.`)),
  ];
  for (const q of [...open, ...closed]) { content.push(...questionBlock(q)); }
  content.push(heading(3, 'Ledger data'), { type: 'codeBlock', attrs: { language: DATA_LANGUAGE }, content: [text(JSON.stringify(ledger, null, 2))] });
  return { type: 'doc', version: 1, content };
}

function plainText(node: AdfNode | undefined): string {
  if (!node) { return ''; }
  if (node.type === 'text') { return node.text ?? ''; }
  return (node.content ?? []).map(plainText).join('');
}

export function isLedgerComment(body: unknown): boolean {
  const doc = body as AdfDoc | null;
  const first = doc?.content?.[0];
  return first?.type === 'heading' && plainText(first).trim() === LEDGER_HEADING;
}

function visibleText(doc: AdfDoc): string {
  const content = doc.content ?? [];
  const end = content.findIndex(n => n.type === 'codeBlock');
  return content.slice(0, end === -1 ? content.length : end).map(n => plainText(n).replace(/\s+/g, ' ').trim()).join('\n');
}

export function ledgerFromComment(body: unknown, options: { allowHandEdits?: boolean } = {}): Ledger {
  const doc = body as AdfDoc;
  const block = [...(doc.content ?? [])].reverse().find(n => n.type === 'codeBlock');
  if (!block) { throw corrupt('the Open Questions comment has no ledger data block; it was edited by hand'); }
  const ledger = parseLedger(plainText(block));
  if (!options.allowHandEdits && visibleText(doc) !== visibleText(renderLedger(ledger))) {
    throw corrupt('the Open Questions comment was edited by hand: its text no longer matches its data block, so nothing is read or written from it');
  }
  return ledger;
}
