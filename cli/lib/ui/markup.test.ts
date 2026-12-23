import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, test } from 'bun:test';

import { renderPage } from './page.ts';

interface Markup { esc: (s: unknown) => string, safe: (s: unknown) => string, plain: (s: unknown) => string }

function load(): Markup {
  const win: { UI_MARKUP?: Markup } = {};
  runInNewContext(readFileSync(new URL('./page/markup.js', import.meta.url), 'utf8'), { window: win });
  return win.UI_MARKUP!;
}

const { safe, plain, esc } = load();

describe('the page\'s limited markup', () => {
  test('a <br> is a line break, in any spelling, never the literal tag', () => {
    for (const tag of ['<br>', '<br/>', '<br />', '<BR>']) {
      const out = safe(`one${tag}two`);
      expect(out).toBe('one<br>two');
      expect(out).not.toContain('&lt;br');
    }
  });

  test('the board explanation of the installer renders as lines, not as text with tags', () => {
    const why = 'Sorted on their own.<br><b>Stories · Not ready</b>: Backlog, To Do<br><b>Bugs · Open</b>: Open';
    const out = safe(why);
    expect(out).not.toMatch(/&lt;(?:br|\/?b)/);
    expect(out.match(/<br>/g)).toHaveLength(2);
  });

  test('b, code, backticks and glossary buttons still work', () => {
    expect(safe('<b>x</b> <code>y</code> `z`')).toBe('<b>x</b> <code>y</code> <code>z</code>');
    expect(safe('[[jira|What for?]]')).toContain('<button type="button" class="term-btn" data-g="jira">What for?</button>');
  });

  test('everything else stays escaped: no script, no attribute, no other tag', () => {
    for (const bad of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<br onclick="x">', '<a href="javascript:0">x</a>', '<b onclick="x">y</b>']) {
      const out = safe(bad);
      expect(out, bad).not.toMatch(/<(?:script|img|a )/);
      expect(out, bad).not.toContain('<br onclick');
      expect(out, bad).not.toContain('<b onclick');
    }
  });

  test('plain text drops every tag, and a break reads as a space', () => {
    expect(plain('a<br>b <b>c</b> <code>d</code> `e` [[jira|f]]')).toBe('a b c d e f');
    expect(esc('<br>')).toBe('&lt;br&gt;');
    expect(plain(null)).toBe('');
  });

  test('the page embeds markup.js before the scripts that use it', () => {
    const html = renderPage({ mode: 'saved', lang: 'en', journal: [] });
    const at = (needle: string): number => html.indexOf(needle);
    expect(at('window.UI_MARKUP = ')).toBeGreaterThan(-1);
    expect(at('window.UI_MARKUP = ')).toBeLessThan(at('window.ASK_KINDS = '));
    expect(at('window.UI_MARKUP = ')).toBeLessThan(at('window.UI_MARKUP;'));
  });
});

describe('no literal tag reaches the page from the installer\'s own strings', () => {
  test('app.js never puts a server string in a text node when it can carry markup', () => {
    const app = readFileSync(new URL('./page/app.js', import.meta.url), 'utf8');
    expect(app).toContain('const { safe, plain } = window.UI_MARKUP;');
    expect(app).not.toMatch(/h\('h4', \{\}, e\.title\b/);
    expect(app).not.toMatch(/h\('b', \{\}, e\.label\)/);
  });
});
