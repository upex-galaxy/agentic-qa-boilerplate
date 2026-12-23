import type { Evidence, Graph } from './graph.ts';
import { evidenceFor } from './graph.ts';
import { redact, type Source } from './source.ts';
import { CSS } from './view-css.ts';
import { CLIENT } from './view-client.ts';
import { ICONS, KIND_LABEL } from './view-icons.ts';
import { evRef, ZONE_LABEL } from './view.ts';
import type { Zone } from './graph.ts';

const CONTEXT = 3;
const MAX_LINES = 28;

function h(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function excerpt(src: Source, e: Evidence): { ref: string; rule: string; start: number; lines: string[]; hl: [number, number] } {
  const all = src.lines(e.path) ?? [];
  const start = Math.max(1, e.lines[0] - CONTEXT);
  const end = Math.min(all.length, e.lines[1] + CONTEXT, start + MAX_LINES - 1);
  const lines = evidenceFor(src, e) ? all.slice(start - 1, end).map(l => redact(l).slice(0, 220)) : [];
  return { ref: evRef(e), rule: e.rule, start, lines, hl: [e.lines[0], Math.min(e.lines[1], end)] };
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
  const order: Zone[] = ['verdict', 'policy', 'instructions', 'feedback', 'delegation', 'tools', 'skills'];
  const zones = order.map(id => ({ id, label: ZONE_LABEL[id] }));
  const kinds = [...new Set(g.nodes.map(n => n.kind))].sort();
  const data = {
    meta: { repo: g.repo, revision: g.revision, parser: g.parser },
    zones,
    zoneLabel: ZONE_LABEL,
    kindLabel: KIND_LABEL,
    kinds,
    icons: Object.keys(ICONS),
    layout: { col: 270, row: 118, w: 236, h: 84 },
    nodes: g.nodes.map(n => ({ id: n.id, kind: n.kind, zone: n.zone, label: n.label, purpose: n.purpose, status: n.status, sc: n.scenarios, pos: n.pos, connection: n.connection ?? null, note: n.note ?? '', ev: n.evidence.map(evIdx) })),
    edges: g.edges.map(e => ({ id: e.id, from: e.from, to: e.to, verb: e.verb, condition: e.condition, status: e.status, sc: e.scenarios, ev: e.evidence.map(evIdx) })),
    evid,
    gaps: g.gaps,
  };
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const symbols = Object.entries(ICONS).map(([k, d]) => `<symbol id="i-${k}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></symbol>`).join('');
  const label = new Map(g.nodes.map(n => [n.id, n.label]));
  const eq = g.edges.map(e => `<li>${h(`${label.get(e.from)} ${e.verb} ${label.get(e.to)}`)} <small>(${e.status}, ${e.scenarios.join(' and ')}; ${e.evidence.map(evRef).join(', ')})</small></li>`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Harness map: ${h(g.repo)}</title>
<style>${CSS}.v{color:var(--mut);font-size:12px}.links .v{font-size:12px}</style>
</head>
<body>
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${symbols}</defs></svg>
<a class="skip" href="#graph">Skip to the graph</a>
<header>
<div class="top">
<div><h1>Harness map: ${h(g.repo)}</h1><p class="meta">Revision <code>${h(g.revision.slice(0, 12))}</code> · ${h(g.parser)} · every arrow opens its source lines</p></div>
<div class="ctl">
<div class="seg" role="radiogroup" aria-label="Flow"><input type="radio" name="scn" id="scn-pr" value="pr" checked><label for="scn-pr">Pull request</label><input type="radio" name="scn" id="scn-push" value="push"><label for="scn-push">Push</label></div>
<label class="search"><span class="sr">Search nodes</span><input type="search" id="q" placeholder="Search (/)" autocomplete="off"></label><span id="count" class="meta" aria-hidden="true"></span>
<label class="check"><input type="checkbox" id="inf"> Inferred</label>
<button class="btn" id="theme" type="button" aria-pressed="false" title="Toggle theme (T)">Theme</button>
</div>
</div>
<div class="pills" id="pills-zone" role="group" aria-label="Filter by zone"><span class="plabel">Zones</span></div>
<div class="pills" id="pills-kind" role="group" aria-label="Filter by kind"><span class="plabel">Kinds</span></div>
</header>
<main>
<section id="stage" aria-label="Harness graph">
<svg id="graph" role="group" aria-label="Harness graph of ${h(g.repo)}. Drag to pan, wheel or pinch to zoom, Tab to move between cards." tabindex="-1">
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z"/></marker><marker id="arrow-hl" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0 0L10 5L0 10z"/></marker></defs>
<g id="world"></g>
</svg>
<div class="hint">Drag to pan · wheel or pinch to zoom · click a card or arrow</div>
<div class="tools" role="toolbar" aria-label="View controls"><button class="btn" id="zin" type="button" aria-label="Zoom in">+</button><button class="btn" id="zout" type="button" aria-label="Zoom out">−</button><button class="btn" id="zfit" type="button" aria-label="Fit to view" title="Fit (F)">Fit</button><button class="btn" id="zreset" type="button" aria-label="Reset zoom to 100%">1:1</button></div>
<div class="zoom" id="zoomv" aria-hidden="true">100%</div>
<div id="live" class="sr" aria-live="polite"></div>
</section>
<aside id="inspector" aria-label="Inspector" tabindex="-1"></aside>
</main>
<details class="eq"><summary>Linear text equivalent (${g.edges.length} arrows)</summary><ol>
${eq}
</ol></details>
<noscript><p style="padding:12px">This view needs JavaScript. The linear list above has every arrow and its source.</p></noscript>
<script type="application/json" id="data">${json}</script>
<script>${CLIENT}</script>
</body>
</html>
`;
}
