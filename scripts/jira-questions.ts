#!/usr/bin/env bun
/**
 * @fileoverview `bun run jira:questions`: keep a Story's living `## Open Questions`
 * comment (shift-left-testing, `references/question-ledger.md`).
 *
 *   list    <KEY> [--json]
 *   add     <KEY> --for po|dev --question <text> [--proposal <text>] [--basis <text>]
 *                 [--blocking] [--depends-on ID,ID] [--applies-to AC-1,AC-2]
 *   answer  <KEY> <ID> --text <text> --by <person> [--source <url>]
 *   approve <KEY> <ID> --by <person> [--source <url>]      the proposal becomes the answer
 *   resolve <KEY> <ID> --as followed|decided --basis <text> [--rejected <text>] [--answer <text>]
 *   settle  <KEY> <ID> --from <ID> [--note <text>]           another answer decided this one
 *   revise  <KEY> <ID> [--question] [--proposal] [--basis] [--blocking|--non-blocking]
 *                 [--depends-on] [--applies-to]
 *   reopen  <KEY> <ID> --reason <text>
 *   gate    <KEY>                                          exit 1 while a blocking question is open
 *
 * Every write takes `--expect-updated <timestamp>` (from `list --json`): when the
 * comment changed since that read, nothing is written and the exit code is 3.
 * `--dry-run` prints the comment it would write. Exit 4 means the comment was
 * edited by hand (its text or its data no longer match) or is unreadable: nothing
 * is written, and `gate` fails closed. The recorder of each change is
 * the account the credentials belong to (`/rest/api/3/myself`), never typed.
 */

import type { Actor, AdfDoc, Ledger, Question } from './lib/question-ledger.ts';

import { parseArgs } from 'node:util';

import { jiraAuth, jiraRequest } from '../cli/lib/sprint-source/transport.ts';
import {
  addQuestion,
  answerQuestion,
  approveQuestion,
  emptyLedger,
  EXIT_LEDGER_CORRUPT,
  gate,
  isLedgerComment,
  LedgerError,
  ledgerFromComment,
  renderLedger,
  reopenQuestion,
  resolveQuestion,
  reviseQuestion,
  settleQuestion,
} from './lib/question-ledger.ts';

export interface StoredComment { id: string, body: unknown, updated: string }

export interface LedgerIO {
  comments: (key: string) => Promise<StoredComment[]>
  create: (key: string, body: AdfDoc) => Promise<StoredComment>
  update: (key: string, id: string, body: AdfDoc) => Promise<StoredComment>
  myself: () => Promise<Actor>
  now: () => string
  out: (line: string) => void
}

const VERBS = ['list', 'add', 'answer', 'approve', 'resolve', 'settle', 'revise', 'reopen', 'gate'] as const;
type Verb = typeof VERBS[number];

const OPTIONS = {
  'json': { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  'expect-updated': { type: 'string' },
  'for': { type: 'string' },
  'question': { type: 'string' },
  'proposal': { type: 'string' },
  'basis': { type: 'string' },
  'blocking': { type: 'boolean' },
  'non-blocking': { type: 'boolean' },
  'depends-on': { type: 'string' },
  'applies-to': { type: 'string' },
  'text': { type: 'string' },
  'by': { type: 'string' },
  'source': { type: 'string' },
  'as': { type: 'string' },
  'rejected': { type: 'string' },
  'from': { type: 'string' },
  'note': { type: 'string' },
  'reason': { type: 'string' },
  'answer': { type: 'string' },
  'help': { type: 'boolean', short: 'h' },
} as const;

const list = (value: string | undefined): string[] | undefined => (value === undefined ? undefined : value.split(',').map(s => s.trim()).filter(Boolean));

function need(value: string | undefined, flag: string): string {
  if (value === undefined || value.trim() === '') { throw new LedgerError(`missing --${flag}`, 2); }
  return value;
}

function summary(q: Question): string {
  const state = q.status === 'open' ? (q.blocking ? 'OPEN*' : 'OPEN') : q.status.toUpperCase();
  return `${q.id}  ${state.padEnd(8)}  ${q.question}`;
}

export async function run(argv: string[], io: LedgerIO): Promise<number> {
  let parsed;
  try { parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true }); }
  catch (error) {
    io.out(`jira:questions: ${(error as Error).message}`);
    return 2;
  }
  const { values: v, positionals } = parsed;
  const [verbArg, keyArg, idArg] = positionals;
  if (v.help || !verbArg) {
    io.out('usage: bun run jira:questions <list|add|answer|approve|resolve|settle|revise|reopen|gate> <STORY-KEY> [ID] [flags]');
    return v.help ? 0 : 2;
  }
  if (!VERBS.includes(verbArg as Verb)) {
    io.out(`jira:questions: unknown verb ${verbArg}`);
    return 2;
  }
  const verb = verbArg as Verb;
  try {
    const key = need(keyArg, 'STORY-KEY (positional)').toUpperCase();
    const existing = (await io.comments(key)).find(c => isLedgerComment(c.body)) ?? null;
    const ledger: Ledger = existing ? ledgerFromComment(existing.body, { allowHandEdits: verb === 'list' }) : emptyLedger();

    if (verb === 'list') {
      let handEdited = false;
      if (existing) {
        try { ledgerFromComment(existing.body); }
        catch { handEdited = true; }
      }
      if (v.json) { io.out(JSON.stringify({ key, commentId: existing?.id ?? null, updated: existing?.updated ?? null, handEdited, ledger }, null, 2)); }
      else if (handEdited) {
        io.out(`${key}: WARNING the comment was edited by hand; its data block is shown, and every write and gate refuse it (exit ${EXIT_LEDGER_CORRUPT})`);
        for (const q of ledger.questions) { io.out(summary(q)); }
      }
      else if (ledger.questions.length === 0) { io.out(`${key}: no Open Questions comment yet`); }
      else { for (const q of ledger.questions) { io.out(summary(q)); } }
      return 0;
    }
    if (verb === 'gate') {
      const result = gate(ledger);
      io.out(result.pass ? `${key}: gate PASS (no blocking question open)` : `${key}: gate FAIL, blocking and open: ${result.blocking.map(q => q.id).join(', ')}`);
      return result.pass ? 0 : 1;
    }

    if (v['expect-updated'] !== undefined && v['expect-updated'] !== (existing?.updated ?? 'none')) {
      io.out(`${key}: the Open Questions comment changed since ${v['expect-updated']} (now ${existing?.updated ?? 'none'}); nothing written. Read it again with list --json.`);
      return 3;
    }

    const actor = await io.myself();
    const at = io.now();
    const id = verb === 'add' ? '' : need(idArg, 'ID (positional)');
    let changed: Question;
    switch (verb) {
      case 'add': {
        const audience = need(v.for, 'for');
        if (audience !== 'po' && audience !== 'dev') { throw new LedgerError('--for is po or dev', 2); }
        changed = addQuestion(ledger, { for: audience, question: need(v.question, 'question'), proposal: v.proposal, basis: v.basis, blocking: v.blocking === true, dependsOn: list(v['depends-on']), appliesTo: list(v['applies-to']) }, actor, at);
        break;
      }
      case 'answer':
        changed = answerQuestion(ledger, id, need(v.text, 'text'), need(v.by, 'by'), v.source ?? null, actor, at);
        break;
      case 'approve':
        changed = approveQuestion(ledger, id, need(v.by, 'by'), v.source ?? null, actor, at);
        break;
      case 'resolve': {
        const as = need(v.as, 'as');
        if (as !== 'followed' && as !== 'decided') { throw new LedgerError('--as is followed or decided', 2); }
        changed = resolveQuestion(ledger, id, as, need(v.basis, 'basis'), v.rejected ?? null, actor, at, v.answer);
        break;
      }
      case 'settle':
        changed = settleQuestion(ledger, id, need(v.from, 'from'), v.note ?? '', actor, at);
        break;
      case 'revise':
        changed = reviseQuestion(ledger, id, { question: v.question, proposal: v.proposal, basis: v.basis, blocking: v.blocking ? true : v['non-blocking'] ? false : undefined, dependsOn: list(v['depends-on']), appliesTo: list(v['applies-to']) }, actor, at);
        break;
      case 'reopen':
        changed = reopenQuestion(ledger, id, need(v.reason, 'reason'), actor, at);
        break;
    }

    const body = renderLedger(ledger);
    if (v['dry-run']) {
      io.out(`(dry run, not sent) ${verb} ${changed.id} on ${key}`);
      io.out(JSON.stringify(body, null, 2));
      return 0;
    }
    const written = existing ? await io.update(key, existing.id, body) : await io.create(key, body);
    const readBack = (await io.comments(key)).find(c => c.id === written.id);
    if (!readBack || JSON.stringify(ledgerFromComment(readBack.body)) !== JSON.stringify(ledger)) {
      io.out(`${key}: wrote comment ${written.id} but the read-back does not match; check it by hand`);
      return 1;
    }
    io.out(`${key}: ${verb} ${changed.id} -> ${summary(changed)}`);
    io.out(`updated: ${readBack.updated}`);
    return 0;
  }
  catch (error) {
    io.out(`jira:questions: ${(error as Error).message}`);
    return error instanceof LedgerError ? error.exitCode : 1;
  }
}

interface JiraCommentPage { startAt: number, maxResults: number, total: number, comments: Array<{ id: string, body: unknown, updated: string }> }

export function liveIO(): LedgerIO {
  const auth = jiraAuth();
  return {
    async comments(key) {
      const all: StoredComment[] = [];
      for (let startAt = 0; ;) {
        const page = await jiraRequest<JiraCommentPage>(auth, 'GET', `/rest/api/3/issue/${encodeURIComponent(key)}/comment?startAt=${startAt}&maxResults=100`);
        const comments = page?.comments ?? [];
        all.push(...comments.map(c => ({ id: c.id, body: c.body, updated: c.updated })));
        startAt += comments.length;
        if (comments.length === 0 || startAt >= (page?.total ?? 0)) { return all; }
      }
    },
    async create(key, body) {
      const c = await jiraRequest<{ id: string, body: unknown, updated: string }>(auth, 'POST', `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { body });
      if (!c) { throw new Error('Jira returned no comment on create'); }
      return { id: c.id, body: c.body, updated: c.updated };
    },
    async update(key, id, body) {
      const c = await jiraRequest<{ id: string, body: unknown, updated: string }>(auth, 'PUT', `/rest/api/3/issue/${encodeURIComponent(key)}/comment/${id}`, { body });
      if (!c) { throw new Error('Jira returned no comment on update'); }
      return { id: c.id, body: c.body, updated: c.updated };
    },
    async myself() {
      const me = await jiraRequest<{ displayName: string, accountId: string }>(auth, 'GET', '/rest/api/3/myself');
      if (!me) { throw new Error('Jira returned no account for /myself'); }
      return { name: me.displayName, accountId: me.accountId };
    },
    now: () => new Date().toISOString(),
    out: line => console.log(line),
  };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const offline = argv.includes('--help') || argv.includes('-h') || argv.length === 0;
  const io: LedgerIO = offline
    ? { comments: async () => [], create: async () => { throw new Error('offline'); }, update: async () => { throw new Error('offline'); }, myself: async () => ({ name: '', accountId: '' }), now: () => '', out: line => console.log(line) }
    : liveIO();
  process.exit(await run(argv, io));
}
