import type { LedgerIO, StoredComment } from './jira-questions.ts';
import type { Ledger } from './lib/question-ledger.ts';

import { describe, expect, test } from 'bun:test';

import { run } from './jira-questions.ts';
import { isLedgerComment, ledgerFromComment, renderLedger } from './lib/question-ledger.ts';

function fakeIO(seed: StoredComment[] = []): LedgerIO & { lines: string[], store: StoredComment[], writes: number } {
  let tick = 0;
  const state = { lines: [] as string[], store: [...seed], writes: 0 };
  return {
    get lines() { return state.lines; },
    get store() { return state.store; },
    get writes() { return state.writes; },
    comments: async () => state.store.map(c => ({ ...c, body: JSON.parse(JSON.stringify(c.body)) })),
    create: async (_key, body) => {
      state.writes++;
      const c = { id: `c${state.store.length + 1}`, body, updated: `t${++tick}` };
      state.store.push(c);
      return c;
    },
    update: async (_key, id, body) => {
      state.writes++;
      const c = state.store.find(x => x.id === id)!;
      Object.assign(c, { body, updated: `t${++tick}` });
      return c;
    },
    myself: async () => ({ name: 'QA Session', accountId: 'acc-1' }),
    now: () => '2000-01-01T00:00:00.000Z',
    out: (line) => { state.lines.push(line); },
  };
}

const ledgerOf = (io: ReturnType<typeof fakeIO>): Ledger => ledgerFromComment(io.store.find(c => isLedgerComment(c.body))!.body);

describe('jira:questions ledger', () => {
  test('add creates one Open Questions comment and never reuses an ID', async () => {
    const io = fakeIO([{ id: 'x', body: { type: 'doc', version: 1, content: [] }, updated: 't0' }]);
    expect(await run(['add', 'bk-1', '--for', 'po', '--question', 'Which currency?', '--proposal', 'USD', '--blocking'], io)).toBe(0);
    expect(await run(['add', 'BK-1', '--for', 'dev', '--question', 'Which endpoint?', '--depends-on', 'PO-01'], io)).toBe(0);
    expect(await run(['add', 'BK-1', '--for', 'po', '--question', 'Rounding?'], io)).toBe(0);
    expect(io.store.filter(c => isLedgerComment(c.body))).toHaveLength(1);
    const ledger = ledgerOf(io);
    expect(ledger.questions.map(q => q.id)).toEqual(['PO-01', 'DEV-01', 'PO-02']);
    expect(ledger.questions[1].dependsOn).toEqual(['PO-01']);
  });

  test('gate fails while a blocking question is open and passes once it is answered', async () => {
    const io = fakeIO();
    await run(['add', 'BK-1', '--for', 'po', '--question', 'Which currency?', '--proposal', 'USD', '--blocking'], io);
    expect(await run(['gate', 'BK-1'], io)).toBe(1);
    expect(await run(['approve', 'BK-1', 'PO-01', '--by', 'Pat (PO)'], io)).toBe(0);
    expect(await run(['gate', 'BK-1'], io)).toBe(0);
    const q = ledgerOf(io).questions[0];
    expect(q.answer).toBe('USD');
    expect(q.answeredBy).toBe('Pat (PO)');
    expect(q.history.map(h => h.by)).toEqual(['QA Session', 'QA Session']);
  });

  test('resolve names the agent, needs a basis and, when decided, the option it beat', async () => {
    const io = fakeIO();
    await run(['add', 'BK-1', '--for', 'dev', '--question', 'Paginate?', '--proposal', 'Yes, 50 per page'], io);
    expect(await run(['resolve', 'BK-1', 'DEV-01', '--as', 'decided', '--basis', 'list endpoints page at 50'], io)).toBe(1);
    expect(await run(['resolve', 'BK-1', 'DEV-01', '--as', 'decided', '--basis', 'list endpoints page at 50', '--rejected', 'no paging: lists grow unbounded'], io)).toBe(0);
    const q = ledgerOf(io).questions[0];
    expect(q.status).toBe('resolved');
    expect(q.answeredBy).toBe('the agent (session of QA Session)');
  });

  test('settle needs a closed source, and reopen sends the answer back as the proposal', async () => {
    const io = fakeIO();
    await run(['add', 'BK-1', '--for', 'po', '--question', 'Currency?'], io);
    await run(['add', 'BK-1', '--for', 'po', '--question', 'Currency on the invoice?', '--depends-on', 'PO-01'], io);
    expect(await run(['settle', 'BK-1', 'PO-02', '--from', 'PO-01'], io)).toBe(1);
    await run(['answer', 'BK-1', 'PO-01', '--text', 'EUR', '--by', 'Pat (PO)', '--source', 'https://example.test/c/1'], io);
    expect(await run(['settle', 'BK-1', 'PO-02', '--from', 'PO-01'], io)).toBe(0);
    expect(await run(['reopen', 'BK-1', 'PO-01', '--reason', 'PO changed their mind'], io)).toBe(0);
    const [po1, po2] = ledgerOf(io).questions;
    expect(po1.status).toBe('open');
    expect(po1.proposal).toBe('EUR');
    expect(po2.settledBy).toBe('PO-01');
  });

  test('a stale --expect-updated writes nothing and exits 3', async () => {
    const io = fakeIO();
    await run(['add', 'BK-1', '--for', 'po', '--question', 'Currency?'], io);
    const writes = io.writes;
    expect(await run(['add', 'BK-1', '--for', 'po', '--question', 'Rounding?', '--expect-updated', 'stale'], io)).toBe(3);
    expect(io.writes).toBe(writes);
    expect(await run(['add', 'BK-1', '--for', 'po', '--question', 'Rounding?', '--expect-updated', io.store[0].updated], io)).toBe(0);
  });

  test('dry run writes nothing', async () => {
    const io = fakeIO();
    expect(await run(['add', 'BK-1', '--for', 'po', '--question', 'Currency?', '--dry-run'], io)).toBe(0);
    expect(io.writes).toBe(0);
  });

  test('a hand-edited data block is refused, not overwritten', async () => {
    const doc = renderLedger({ version: 1, next: { po: 1, dev: 1 }, questions: [] });
    const block = doc.content.find(n => n.type === 'codeBlock')!;
    block.content = [{ type: 'text', text: '{ broken' }];
    const io = fakeIO([{ id: 'c1', body: doc, updated: 't0' }]);
    expect(await run(['add', 'BK-1', '--for', 'po', '--question', 'Currency?'], io)).toBe(4);
    expect(io.writes).toBe(0);
  });

  test('an edit to the visible text is refused with exit 4, and gate fails closed with 4, not 1', async () => {
    const io = fakeIO();
    await run(['add', 'BK-1', '--for', 'po', '--question', 'Currency?', '--proposal', 'USD', '--blocking'], io);
    const doc = io.store[0].body as ReturnType<typeof renderLedger>;
    const list = doc.content.find(n => n.type === 'bulletList')!;
    list.content![0].content![0].content!.push({ type: 'text', text: ' PO: use EUR' });
    const writes = io.writes;
    expect(await run(['approve', 'BK-1', 'PO-01', '--by', 'Pat (PO)'], io)).toBe(4);
    expect(await run(['gate', 'BK-1'], io)).toBe(4);
    expect(io.writes).toBe(writes);
    expect(await run(['list', 'BK-1'], io)).toBe(0);
    expect(io.lines.some(l => l.includes('WARNING the comment was edited by hand'))).toBe(true);
  });

  test('an edit to the data block that keeps the JSON valid is refused too', async () => {
    const io = fakeIO();
    await run(['add', 'BK-1', '--for', 'po', '--question', 'Currency?', '--blocking'], io);
    const doc = io.store[0].body as ReturnType<typeof renderLedger>;
    const block = doc.content.find(n => n.type === 'codeBlock')!;
    block.content = [{ type: 'text', text: block.content![0].text!.replace('"blocking": true', '"blocking": false') }];
    expect(await run(['gate', 'BK-1'], io)).toBe(4);
  });

  test('resolve --answer records the answer without a prior proposal', async () => {
    const io = fakeIO();
    await run(['add', 'BK-1', '--for', 'po', '--question', 'Max length?'], io);
    expect(await run(['resolve', 'BK-1', 'PO-01', '--as', 'followed', '--basis', 'Epic product rule', '--answer', '5000 characters'], io)).toBe(0);
    expect(ledgerOf(io).questions[0].answer).toBe('5000 characters');
  });

  test('usage errors exit 2', async () => {
    expect(await run(['nope', 'BK-1'], fakeIO())).toBe(2);
    expect(await run(['add', 'BK-1', '--for', 'qa', '--question', 'x'], fakeIO())).toBe(2);
  });
});
