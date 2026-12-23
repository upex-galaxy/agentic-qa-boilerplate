import type { Evidence, Graph } from './graph.ts';
import { evidenceFor } from './graph.ts';
import { CARD, draw } from './layout.ts';
import { redact, type Source } from './source.ts';
import { moments, story } from './story.ts';
import { CSS } from './view-css.ts';
import { CLIENT } from './view-client.ts';
import { ICONS, KIND_LABEL } from './view-icons.ts';
import { drawn, evRef, ZONE_LABEL, ZONE_ORDER, ZONE_TEXT } from './view.ts';

const CONTEXT = 3;
const MAX_LINES = 28;

function h(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function excerpt(src: Source, e: Evidence): { ref: string; rule: string; start: number; lines: string[]; hl: [number, number] } {
  const all = src.lines(e.path) ?? [];
  const start = Math.max(1, e.lines[0] - CONTEXT);
  const end = Math.min(all.length, e.lines[1] + CONTEXT, start + MAX_LINES - 1);
  const lines = evidenceFor(src, e) ? all.slice(start - 1, end).map(l => redact(l).slice(0, 400)) : [];
  return { ref: evRef(e), rule: e.rule, start, lines, hl: [e.lines[0], Math.min(e.lines[1], end)] };
}

function icon(name: string): string {
  return `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

export function html(g: Graph, src: Source): string {
  const evid: ReturnType<typeof excerpt>[] = [];
  const index = new Map<string, number>();
  const evIdx = (e: Evidence): number => {
    const k = `${e.path}|${e.lines.join('-')}|${e.rule}`;
    const hit = index.get(k);
    if (hit !== undefined) return hit;
    evid.push(excerpt(src, e));
    index.set(k, evid.length - 1);
    return evid.length - 1;
  };
  const zones = ZONE_ORDER.map(id => ({ id, label: ZONE_LABEL[id], text: ZONE_TEXT[id], n: g.nodes.filter(n => n.zone === id).length })).filter(z => z.n > 0);
  const drawing = (zone: 'verdict' | 'automation') => {
    const d = drawn(g, zone);
    return draw(d.nodes, d.edges);
  };
  const data = {
    meta: { repo: g.repo, revision: g.revision, parser: g.parser },
    zones,
    kindLabel: KIND_LABEL,
    icons: Object.keys(ICONS),
    card: CARD,
    story: { pr: story(g, 'pr'), push: story(g, 'push') },
    moments: moments(g),
    drawings: { verdict: drawing('verdict'), automation: drawing('automation') },
    nodes: g.nodes.map(({ scenarios, evidence, ...n }) => ({ ...n, sc: scenarios, ev: evidence.map(evIdx) })),
    edges: g.edges.map(({ scenarios, evidence, ...e }) => ({ ...e, sc: scenarios, ev: evidence.map(evIdx) })),
    evid,
    rules: g.rules,
    gaps: g.gaps,
  };
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const symbols = Object.entries(ICONS).map(([k, d]) => `<symbol id="i-${k}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></symbol>`).join('');
  const label = new Map(g.nodes.map(n => [n.id, n.label]));
  const eq = g.edges.map(e => `<li>${h(`${label.get(e.from)} ${e.verb} ${label.get(e.to)}`)} <small>(${e.status}, ${e.scenarios.join(' and ')}; ${h(e.evidence.map(evRef).join(', '))})</small></li>`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Harness map: ${h(g.repo)}</title>
<script>try{document.querySelector('meta[name="color-scheme"]').content=localStorage.getItem('harness-map-theme')||'light dark'}catch(e){}</script>
<style>${CSS}</style>
</head>
<body>
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${symbols}</defs></svg>
<a class="skip" href="#view" id="skip">Skip to the content</a>
<header class="top">
<h1><span>Harness map</span> ${h(g.repo)}</h1>
<fieldset class="seg"><legend class="sr">What happens to the change</legend><label><input type="radio" name="flow" value="pr" checked><span>Pull request</span></label><label><input type="radio" name="flow" value="push"><span>Push</span></label></fieldset>
<div class="find" role="search">${icon('search')}<input type="search" id="q" role="combobox" aria-label="Search the map" aria-expanded="false" aria-controls="hits" aria-autocomplete="list" placeholder="Search" autocomplete="off" spellcheck="false"><kbd aria-hidden="true">/</kbd><div id="hits" role="listbox" aria-label="Search results" hidden></div></div>
<button class="plain" id="theme" type="button">${icon('theme')}<span class="sr">Switch between light and dark</span></button>
</header>
<nav class="tabs" id="tabs" aria-label="Parts of the harness"></nav>
<div class="body">
<main id="view" tabindex="-1"></main>
<dialog id="inspector" aria-labelledby="insp-title"></dialog>
</div>
<div id="live" class="sr" role="status"></div>
<noscript><section class="page"><p>The map needs JavaScript. This is the same content as a list.</p><h2>Linear text equivalent (${g.edges.length} arrows)</h2><ol>
${eq}
</ol></section></noscript>
<script type="application/json" id="data">${json}</script>
<script>${CLIENT}</script>
</body>
</html>
`;
}
