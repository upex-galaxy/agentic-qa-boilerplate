import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, test } from 'bun:test';

import { renderPage } from './page.ts';
import { strings } from './strings.ts';

interface Commit { id: string, lane: string, col: number, local?: boolean, tag?: string }
interface Strategy { lanes: { name: string, tone: string }[], commits: Commit[], links: [string, string, string, boolean?][], flow: [string, string?][] }
interface Graphs { data: Record<string, Strategy>, slugs: string[], has: (s: string) => boolean }

function load(): Graphs {
  const win: { STRATEGY_GRAPHS?: Graphs } = {};
  runInNewContext(readFileSync(new URL('./page/strategy-graphs.js', import.meta.url), 'utf8'), { window: win, document: {} });
  return win.STRATEGY_GRAPHS!;
}

const graphs = load();
/** The strategies of the setup question; `scripts/lib/strategy-graphs-parity.test.ts` proves this list is `STRATEGIES`. */
const STRATEGIES = ['solo-main', 'github-flow', 'trunk-based', 'main-integration', 'enterprise', 'gitflow', 'gitlab-flow', 'sdet'];
const TONES = ['prod', 'int', 'env', 'rel', 'work', 'hot'];
const KINDS = ['branch', 'pr', 'promote'];

describe('the git strategy graphs', () => {
  test('every strategy of the setup question has a graph, and nothing else does', () => {
    expect([...graphs.slugs].sort()).toEqual([...STRATEGIES].sort());
    for (const slug of STRATEGIES) { expect(graphs.has(slug)).toBe(true); }
    expect(STRATEGIES).toHaveLength(8);
  });

  for (const slug of STRATEGIES) {
    describe(slug, () => {
      const g = graphs.data[slug];

      test('lanes are unique, known tones, and every commit sits on one', () => {
        const names = g.lanes.map(l => l.name);
        expect(new Set(names).size).toBe(names.length);
        for (const l of g.lanes) { expect(TONES).toContain(l.tone); }
        for (const k of g.commits) { expect(names, k.id).toContain(k.lane); }
        for (const l of g.lanes) { expect(g.commits.some(k => k.lane === l.name), l.name).toBe(true); }
      });

      test('commit ids are unique and no two commits share a lane and a column', () => {
        expect(new Set(g.commits.map(k => k.id)).size).toBe(g.commits.length);
        expect(new Set(g.commits.map(k => `${k.lane}@${k.col}`)).size).toBe(g.commits.length);
      });

      test('every link joins two commits, left to right, with a known kind', () => {
        const byId = new Map(g.commits.map(k => [k.id, k]));
        for (const [from, to, kind] of g.links) {
          expect(byId.has(from), from).toBe(true);
          expect(byId.has(to), to).toBe(true);
          expect(KINDS).toContain(kind);
          expect(byId.get(from)!.col, `${from} -> ${to}`).toBeLessThan(byId.get(to)!.col);
        }
      });

      test('the graph shows a pull request or a push, and a path of at least three steps', () => {
        expect(g.flow.length).toBeGreaterThanOrEqual(3);
        expect(g.links.some(l => l[2] !== 'branch') || g.flow.some(f => f[0] === 'Push')).toBe(true);
      });

      test('every step of the path is a string the page has, in Spanish and English', () => {
        for (const lang of ['es', 'en'] as const) {
          const S = strings(lang) as Record<string, string>;
          for (const [key] of g.flow) { expect(S[`gitStep${key}`], `${slug} ${key} ${lang}`).toBeTruthy(); }
        }
      });
    });
  }

  test('the legend, hint and heading exist in both languages, and the title keeps its {name}', () => {
    for (const lang of ['es', 'en'] as const) {
      const S = strings(lang) as Record<string, string>;
      for (const k of ['gitPreviewTitle', 'gitPreviewHint', 'gitFlowHeading', 'gitLegendRemote', 'gitLegendLocal', 'gitLegendPr', 'gitLegendPush', 'gitLegendTag']) { expect(S[k], `${k} ${lang}`).toBeTruthy(); }
      expect(S.gitPreviewTitle).toContain('{name}');
    }
  });

  test('the page ships the graphs, the styles and the keyboard handler', () => {
    const html = renderPage({ mode: 'live', lang: 'en', token: 't' });
    expect(html).toContain('window.STRATEGY_GRAPHS');
    expect(html).toContain('.gg-svg');
    expect(html).toMatch(/@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.gg-line/);
    expect(html).toContain('ArrowDown');
  });

  test('the motion is opt-in and the unanimated state is the finished drawing', () => {
    const css = readFileSync(new URL('./page/engine.css', import.meta.url), 'utf8');
    const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\)\s*\{[\s\S]*?\n\}\n/, '');
    expect(outside).not.toMatch(/\.gg[^{}]*\{[^}]*animation:/);
  });
});
