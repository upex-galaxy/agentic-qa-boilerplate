import type { Catalogs, WorkflowCatalog } from './sprint-source/config.ts';
import type { StatusSuggestion } from './sprint-source/suggest-statuses.ts';

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { applyChoices, BOARD_COLUMNS, boardStatusPlan, boardSummaryLine, columnLabel, columnsListing, defaultBoardJql, fillBoardBlock, fillBoardIfValid, readSyncedCatalog, splitSuggestions } from './board-setup.ts';
import { resolveBoardConfig } from './sprint-source/config.ts';

const REPO = join(import.meta.dir, '..', '..');
/** What a new project starts from: the blank template, every bucket null. */
const TEMPLATE = await Bun.file(join(REPO, '.agents', 'project.schema.yaml')).text();
/** The template with the two values a valid board derives from: the ticket key and the Atlassian host. */
const IDENTIFIED = TEMPLATE
  .replace(/^ {2}project_key: null.*$/m, '  project_key: DEMO')
  .replace(/^ {2}atlassian_url: null.*$/m, '  atlassian_url: https://demo.atlassian.net');

/** Invented statuses; this workflow has no blocked or cancelled status at all. */
const s = (category: string, name: string): { name: string, category: string } => ({ name, category });
const WORKFLOWS: WorkflowCatalog = {
  story: { jira_issue_type: { name: 'Story' }, statuses: { to_do: s('new', 'To Do'), ready_for_qa: s('new', 'Ready For QA'), in_test: s('indeterminate', 'In Test'), done: s('done', 'Done') } },
  bug: { jira_issue_type: { name: 'Bug' }, statuses: { open: s('new', 'Open'), closed: s('done', 'Closed') } },
};
const CATALOGS: Catalogs = { workflows: WORKFLOWS, fields: null, linkTypes: null };

describe('readSyncedCatalog', () => {
  test('a missing file, a broken one and the {} placeholder are all "not synced"', () => {
    const dir = mkdtempSync(join(tmpdir(), 'board-setup-'));
    try {
      writeFileSync(join(dir, 'empty.json'), '{}\n');
      writeFileSync(join(dir, 'broken.json'), '{');
      writeFileSync(join(dir, 'real.json'), JSON.stringify(WORKFLOWS));
      expect(readSyncedCatalog(join(dir, 'missing.json'))).toBeNull();
      expect(readSyncedCatalog(join(dir, 'broken.json'))).toBeNull();
      expect(readSyncedCatalog(join(dir, 'empty.json'))).toBeNull();
      expect(readSyncedCatalog<WorkflowCatalog>(join(dir, 'real.json'))).toEqual(WORKFLOWS);
    }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('defaultBoardJql', () => {
  test('the sprint stories of the project key, and nothing without a key', () => {
    expect(defaultBoardJql('DEMO')).toBe('project = DEMO AND sprint in openSprints() AND issuetype = Story');
    expect(defaultBoardJql(null)).toBeNull();
    expect(defaultBoardJql('  ')).toBeNull();
  });
});

describe('boardStatusPlan', () => {
  test('suggests every workflow status and says a jql is still needed', () => {
    const plan = boardStatusPlan(TEMPLATE, WORKFLOWS);
    expect(plan.note).toBeNull();
    expect(plan.needsJql).toBe(true);
    expect(plan.suggestions.map(x => `${x.domain}.${x.slug}->${x.bucket}`)).toEqual([
      'tickets.to_do->not_ready',
      'tickets.ready_for_qa->in_test',
      'tickets.in_test->in_test',
      'tickets.done->tested',
      'bugs.open->open',
      'bugs.closed->resolved',
    ]);
  });

  test('an unsynced catalog gets the one line, not silence', () => {
    const plan = boardStatusPlan(TEMPLATE, null);
    expect(plan.suggestions).toEqual([]);
    expect(plan.note).toContain('not synced yet');
    expect(plan.note).toContain('bun run jira:sync-workflows');
  });

  test('a yaml with no board: block names the block and how to get it', () => {
    const plan = boardStatusPlan('project:\n  project_key: DEMO\n', WORKFLOWS);
    expect(plan.suggestions).toEqual([]);
    expect(plan.note).toContain('has no board: block');
    expect(plan.note).toContain('bun sync');
    expect(plan.note).toContain('.agents/project.schema.yaml');
  });
});

describe('fillBoardBlock', () => {
  test('writes the suggestions, [] in every bucket left null, the jql; every other line stays', () => {
    const plan = boardStatusPlan(IDENTIFIED, WORKFLOWS);
    const r = fillBoardBlock(IDENTIFIED, { suggestions: plan.suggestions, jql: defaultBoardJql('DEMO') });
    expect(r.ok).toBe(true);
    if (!r.ok) { return; }
    const board = (parseYaml(r.text) as { board: { jql: string, statuses: Record<string, Record<string, string[]>> } }).board;
    expect(board.jql).toBe('project = DEMO AND sprint in openSprints() AND issuetype = Story');
    expect(board.statuses.tickets).toEqual({ not_ready: ['to_do'], in_test: ['ready_for_qa', 'in_test'], tested: ['done'], blocked: [], dropped: [] });
    expect(board.statuses.bugs).toEqual({ open: ['open'], fixed: [], resolved: ['closed'], discarded: [] });
    // Only the board lines changed, each keeping its comment.
    const before = IDENTIFIED.split('\n');
    const after = r.text.split('\n');
    expect(after).toHaveLength(before.length);
    const changed = after.filter((line, i) => line !== before[i]);
    expect(changed).toHaveLength(10);
    expect(changed.every(line => line.includes(' # '))).toBe(true);
  });
});

describe('fillBoardIfValid: setup never turns board:check red', () => {
  test('with a key and a host the filled block resolves ok', () => {
    const plan = boardStatusPlan(IDENTIFIED, WORKFLOWS);
    const r = fillBoardIfValid(IDENTIFIED, { suggestions: plan.suggestions, jql: defaultBoardJql('DEMO') }, CATALOGS);
    expect(r.ok).toBe(true);
    if (!r.ok) { return; }
    expect(resolveBoardConfig(parseYaml(r.text), CATALOGS).state).toBe('ok');
  });

  test('without the key and the host nothing is written, and the errors say what to fill', () => {
    const plan = boardStatusPlan(TEMPLATE, WORKFLOWS);
    const r = fillBoardIfValid(TEMPLATE, { suggestions: plan.suggestions, jql: null }, CATALOGS);
    expect(r.ok).toBe(false);
    if (r.ok) { return; }
    expect(r.errors.join('\n')).toContain('board.jql');
    expect(r.errors.join('\n')).toContain('atlassian_url');
  });
});

describe('sorting the board without asking (installer)', () => {
  const sg = (domain: 'tickets' | 'bugs', slug: string, name: string, category: string | null, bucket: string): StatusSuggestion => ({ domain, slug, name, category, bucket } as StatusSuggestion);
  const SUGGESTIONS: StatusSuggestion[] = [
    sg('tickets', 'backlog', 'Backlog', 'new', 'not_ready'),
    sg('tickets', 'in_progress', 'In Progress', 'indeterminate', 'not_ready'),
    sg('tickets', 'ready_for_qa', 'Ready For QA', 'new', 'in_test'),
    sg('tickets', 'qa_approved', 'QA Approved', 'done', 'tested'),
    sg('tickets', 'blocked', 'BLOCKED', 'new', 'blocked'),
    sg('tickets', 'waiting_for_customer', 'Waiting for Customer', 'indeterminate', 'not_ready'),
    sg('bugs', 'open', 'Open', 'new', 'open'),
    sg('bugs', 'closed', 'Closed', 'done', 'resolved'),
  ];

  test('names the heuristic recognises are sorted on their own; an unknown one is asked', () => {
    const { auto, ambiguous } = splitSuggestions(SUGGESTIONS);
    expect(ambiguous.map(x => x.slug)).toEqual(['waiting_for_customer']);
    expect(auto).toHaveLength(SUGGESTIONS.length - 1);
  });

  test('a workflow of everyday statuses needs no question at all', () => {
    expect(splitSuggestions(boardStatusPlan(TEMPLATE, WORKFLOWS).suggestions).ambiguous).toEqual([]);
  });

  test('the summary is one line of human column names, no YAML keys and no markup', () => {
    const es = boardSummaryLine(SUGGESTIONS, 'es');
    const en = boardSummaryLine(SUGGESTIONS, 'en');
    expect(es).toBe('Historias: Por hacer 3 · En prueba 1 · Probados 1 · Bloqueados 1 | Bugs: Abiertos 1 · Resueltos 1');
    expect(en).toBe('Stories: Not ready 3 · In test 1 · Tested 1 · Blocked 1 | Bugs: Open 1 · Resolved 1');
    for (const line of [es, en]) {
      expect(line).not.toMatch(/[<>\n]|not_ready|tickets\.|bugs\./);
    }
  });

  test('the grouped listing names each column with its statuses, in board order', () => {
    const lines = columnsListing(SUGGESTIONS, 'en');
    expect(lines[0]).toBe('<b>Stories · Not ready</b>: Backlog, In Progress, Waiting for Customer');
    expect(lines.at(-1)).toBe('<b>Bugs · Resolved</b>: Closed');
    expect(lines.join('')).not.toMatch(/tickets\.|bugs\.|not_ready/);
  });

  test('a person\'s choice replaces only the status it names', () => {
    const next = applyChoices(SUGGESTIONS, { 'tickets.waiting_for_customer': 'blocked' });
    expect(next.find(x => x.slug === 'waiting_for_customer')?.bucket).toBe('blocked');
    expect(next.find(x => x.slug === 'backlog')?.bucket).toBe('not_ready');
    expect(SUGGESTIONS.find(x => x.slug === 'waiting_for_customer')?.bucket).toBe('not_ready');
  });

  test('every column has a Spanish and an English name', () => {
    for (const domain of ['tickets', 'bugs'] as const) {
      for (const col of BOARD_COLUMNS[domain]) {
        expect(col.es.length).toBeGreaterThan(0);
        expect(col.en.length).toBeGreaterThan(0);
        expect(columnLabel(domain, col.bucket, 'es')).toBe(col.es);
      }
    }
  });

  test('sorted without a question, the filled block is one `board:check` accepts', () => {
    const plan = boardStatusPlan(IDENTIFIED, WORKFLOWS);
    const { auto, ambiguous } = splitSuggestions(plan.suggestions);
    expect(ambiguous).toEqual([]);
    const result = fillBoardIfValid(IDENTIFIED, { suggestions: auto, jql: 'project = DEMO' }, CATALOGS);
    expect(result.ok).toBe(true);
  });
});
