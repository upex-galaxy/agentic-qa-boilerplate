import type { Evidence, Graph, GraphEdge, GraphNode, Scenario } from './graph.ts';
import { evidenceFor } from './graph.ts';
import { redact, type Source } from './source.ts';
import { evRef, visibleEdges, ZONE_LABEL } from './view.ts';
import type { Zone } from './graph.ts';

const NW = 176;
const NH = 60;
const COL = 260;
const ROW = 96;
const PAD = 30;

interface Rect { x: number; y: number; w: number; h: number }

function rectOf(n: GraphNode): Rect {
  return { x: PAD + n.pos.col * COL, y: PAD + n.pos.row * ROW, w: NW, h: NH };
}

function clip(from: Rect, to: Rect): [number, number, number, number] {
  const cx1 = from.x + from.w / 2;
  const cy1 = from.y + from.h / 2;
  const cx2 = to.x + to.w / 2;
  const cy2 = to.y + to.h / 2;
  const dx = cx2 - cx1;
  const dy = cy2 - cy1;
  const edgePoint = (cx: number, cy: number, r: Rect, sx: number, sy: number): [number, number] => {
    const tx = sx === 0 ? Infinity : (r.w / 2 + 3) / Math.abs(sx);
    const ty = sy === 0 ? Infinity : (r.h / 2 + 3) / Math.abs(sy);
    const t = Math.min(tx, ty);
    return [cx + sx * t, cy + sy * t];
  };
  const [x1, y1] = edgePoint(cx1, cy1, from, dx, dy);
  const [x2, y2] = edgePoint(cx2, cy2, to, -dx, -dy);
  return [x1, y1, x2, y2];
}

function h(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

function snippet(src: Source, e: Evidence): { ref: string; rule: string; text: string } {
  const lines = evidenceFor(src, e) ?? [];
  const text = lines.slice(0, 14).map((l, i) => `${String(e.lines[0] + i).padStart(4)}  ${redact(l).slice(0, 180)}`).join('\n');
  return { ref: evRef(e), rule: e.rule, text };
}

function cls(scenarios: Scenario[], extra = ''): string {
  return `${scenarios.map(s => `s-${s}`).join(' ')} ${extra}`.trim();
}

function scenarioWord(s: Scenario[]): string {
  return s.length === 2 ? 'both flows' : s[0] === 'pr' ? 'pull request only' : 'push only';
}

export function html(g: Graph, src: Source): string {
  const rects = new Map(g.nodes.map(n => [n.id, rectOf(n)]));
  const width = Math.max(...[...rects.values()].map(r => r.x + r.w)) + PAD;
  const height = Math.max(...[...rects.values()].map(r => r.y + r.h)) + PAD;
  const proofs: Record<string, { title: string; meta: string; condition: string; evidence: ReturnType<typeof snippet>[] }> = {};

  const zones = [...new Set(g.nodes.map(n => n.zone))].sort() as Zone[];
  const zoneSvg = zones.map((z) => {
    const rs = g.nodes.filter(n => n.zone === z).map(n => rects.get(n.id) as Rect);
    const x = Math.min(...rs.map(r => r.x)) - 14;
    const y = Math.min(...rs.map(r => r.y)) - 22;
    const w = Math.max(...rs.map(r => r.x + r.w)) + 14 - x;
    const hh = Math.max(...rs.map(r => r.y + r.h)) + 12 - y;
    return `<g class="zone"><rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="12"/><text x="${x + 10}" y="${y + 15}">${h(ZONE_LABEL[z])}</text></g>`;
  }).join('\n');

  const nodeSvg = g.nodes.map((n) => {
    const r = rects.get(n.id) as Rect;
    proofs[n.id] = { title: n.label, meta: `${n.kind} · ${n.status}${n.connection ? ` · ${n.connection}` : ''} · ${scenarioWord(n.scenarios)}`, condition: n.note ?? n.purpose, evidence: n.evidence.map(e => snippet(src, e)) };
    const shape = n.kind === 'event' ? `rx="30"` : n.kind === 'check' ? `rx="4" class="dbl"` : `rx="8"`;
    const dis = n.connection === 'disconnected' ? ' disc' : '';
    const badge = n.connection === 'disconnected' ? 'disconnected' : n.status;
    return `<g class="${cls(n.scenarios, `node k-${n.kind}${dis}`)}" tabindex="0" role="button" data-proof="${h(n.id)}" aria-label="${h(`${n.label}, ${n.kind}, ${badge}, ${scenarioWord(n.scenarios)}`)}"><rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" ${shape}/><text x="${r.x + r.w / 2}" y="${r.y + 26}" text-anchor="middle" class="t">${h(n.label)}</text><text x="${r.x + r.w / 2}" y="${r.y + 46}" text-anchor="middle" class="b">${h(badge)}</text></g>`;
  }).join('\n');

  const label = new Map(g.nodes.map(n => [n.id, n.label]));
  const edgeSvg = g.edges.map((e: GraphEdge) => {
    const [x1, y1, x2, y2] = clip(rects.get(e.from) as Rect, rects.get(e.to) as Rect).map(round) as [number, number, number, number];
    const mx = round((x1 + x2) / 2);
    const my = round((y1 + y2) / 2);
    const title = `${label.get(e.from)} ${e.verb} ${label.get(e.to)}`;
    proofs[e.id] = { title, meta: `${e.status} · ${scenarioWord(e.scenarios)}`, condition: e.condition, evidence: e.evidence.map(x => snippet(src, x)) };
    const inf = e.status === 'inferred' ? ' inf' : '';
    return `<g class="${cls(e.scenarios, `edge st-${e.status}${inf}`)}" tabindex="0" role="button" data-proof="${h(e.id)}" aria-label="${h(`${title}, ${e.status}, ${scenarioWord(e.scenarios)}`)}"><line class="hit" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><line class="ln" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" marker-end="url(#ah)"/><text x="${mx}" y="${my - 5}" text-anchor="middle" class="v">${h(e.verb)}</text></g>`;
  }).join('\n');

  const steps = visibleEdges(g, 'pr', true).concat(g.edges.filter(e => !e.scenarios.includes('pr')));
  const seen = new Set<string>();
  const textList = steps.filter(e => (seen.has(e.id) ? false : (seen.add(e.id), true))).map(e => `<li class="${cls(e.scenarios, e.status === 'inferred' ? 'inf' : '')}"><button type="button" data-proof="${h(e.id)}">${h(`${label.get(e.from)} ${e.verb} ${label.get(e.to)}`)}</button> <span class="m">${h(e.status)} · ${h(e.evidence.map(evRef).join(', '))}</span></li>`).join('\n');

  const gapList = g.gaps.length === 0 ? '<li>None.</li>' : g.gaps.map(x => `<li><code>${h(x.id)}</code> ${h(x.note)}</li>`).join('');
  const data = JSON.stringify(proofs).replace(/</g, '\\u003c');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Harness map: ${h(g.repo)}</title>
<style>
:root{color-scheme:light dark;--bg:#f7f8fa;--fg:#14202b;--mut:#5b6b7b;--line:#2a4a66;--card:#fff;--zone:#e8eef4;--acc:#0b6bcb;--warn:#8a5a00}
@media (prefers-color-scheme:dark){:root{--bg:#10171e;--fg:#e6edf3;--mut:#9fb0c0;--line:#8fb4d6;--card:#18222c;--zone:#1b2733;--acc:#5aa9ff;--warn:#e0b050}}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,sans-serif;background:var(--bg);color:var(--fg)}
header{padding:16px 24px;border-bottom:1px solid var(--zone)}h1{margin:0 0 4px;font-size:20px}.m{color:var(--mut);font-size:13px}
.ctl{display:flex;gap:20px;flex-wrap:wrap;align-items:center;margin-top:12px}fieldset{border:0;padding:0;margin:0;display:flex;gap:6px}
legend{position:absolute;left:-9999px}label.seg{border:1px solid var(--line);border-radius:6px;padding:6px 12px;cursor:pointer}
input.seg{position:absolute;opacity:0}input.seg:checked+label.seg{background:var(--acc);color:#fff;border-color:var(--acc)}input.seg:focus-visible+label.seg,:focus-visible{outline:3px solid var(--acc);outline-offset:2px}
main{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:16px;padding:16px 24px}@media (max-width:1000px){main{grid-template-columns:1fr}}
.stage{overflow:auto;background:var(--card);border:1px solid var(--zone);border-radius:10px}svg{display:block;width:100%;height:auto;min-width:1000px}
.zone rect{fill:var(--zone);opacity:.55}.zone text{font-size:12px;fill:var(--mut);font-weight:600}
.node rect{fill:var(--card);stroke:var(--line);stroke-width:1.6}.node rect.dbl{stroke-width:3}.node.disc rect{stroke-dasharray:5 4;opacity:.8}
.node .t{font-size:13px;font-weight:600;fill:var(--fg)}.node .b{font-size:11px;fill:var(--mut)}
.edge .ln{stroke:var(--line);stroke-width:1.8}.edge.st-documented .ln{stroke-dasharray:7 4}.edge.st-inferred .ln{stroke-dasharray:2 4}.edge .hit{stroke:transparent;stroke-width:16}
.edge .v{font-size:11px;fill:var(--fg);paint-order:stroke;stroke:var(--card);stroke-width:4px}
.node,.edge,.zone{transition:opacity .15s}.node:hover rect,.edge:hover .ln,.sel rect,.sel .ln{stroke:var(--acc);stroke-width:3}.node,.edge{cursor:pointer}
body.scn-pr .s-push:not(.s-pr),body.scn-push .s-pr:not(.s-push){visibility:hidden;opacity:0}
body:not(.show-inf) .inf{visibility:hidden;opacity:0}
body:not(.show-inf) li.inf{display:none}body.scn-pr li.s-push:not(.s-pr),body.scn-push li.s-pr:not(.s-push){display:none}
aside{background:var(--card);border:1px solid var(--zone);border-radius:10px;padding:14px 16px;align-self:start;position:sticky;top:12px}
aside h2{margin:0 0 4px;font-size:16px}pre{background:var(--bg);border:1px solid var(--zone);border-radius:6px;padding:8px;overflow:auto;font-size:12px;margin:6px 0}
code{font-family:ui-monospace,monospace;font-size:12px}.legend{display:flex;gap:16px;flex-wrap:wrap;font-size:12px;color:var(--mut)}
section.eq,section.gaps{padding:0 24px 24px}section ol{padding-left:20px}section button{background:none;border:0;color:var(--acc);cursor:pointer;font:inherit;padding:0;text-align:left;text-decoration:underline}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important;scroll-behavior:auto!important}}
</style>
</head>
<body class="scn-pr">
<header>
<h1>What can block this change? ${h(g.repo)}</h1>
<div class="m">Revision <code>${h(g.revision)}</code> · ${h(g.parser)} · every arrow opens its source lines</div>
<div class="ctl">
<fieldset><legend>Flow</legend>
<input class="seg" type="radio" name="scn" id="scn-pr" value="pr" checked><label class="seg" for="scn-pr">Pull request</label>
<input class="seg" type="radio" name="scn" id="scn-push" value="push"><label class="seg" for="scn-push">Push to main</label></fieldset>
<label><input type="checkbox" id="inf"> Show inferred links</label>
<div class="legend"><span>solid arrow: configured</span><span>dashed arrow: documented</span><span>dotted arrow: inferred</span><span>dashed box: disconnected</span><span>thick box: check</span></div>
</div>
</header>
<main>
<div class="stage"><svg viewBox="0 0 ${width} ${height}" role="group" aria-label="Harness map of ${h(g.repo)}"><defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--line)"/></marker></defs>
${zoneSvg}
${edgeSvg}
${nodeSvg}
</svg></div>
<aside id="panel" aria-live="polite" tabindex="-1"><h2>Source proof</h2><p class="m">Select a box or an arrow. Keyboard: Tab to move, Enter to open, arrow keys to step, Escape to close.</p></aside>
</main>
<section class="eq"><h2>Linear text equivalent</h2><ol id="eq">
${textList}
</ol></section>
<section class="gaps"><h2>Gaps</h2><ul>${gapList}</ul></section>
<script type="application/json" id="proofs">${data}</script>
<script>
(function(){
var P=JSON.parse(document.getElementById('proofs').textContent);
var body=document.body,panel=document.getElementById('panel'),cur=null;
function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
function show(id){
var p=P[id];if(!p)return;
document.querySelectorAll('.sel').forEach(function(e){e.classList.remove('sel');});
document.querySelectorAll('g[data-proof="'+CSS.escape(id)+'"]').forEach(function(e){e.classList.add('sel');});
var out='<h2>'+esc(p.title)+'</h2><div class="m">'+esc(p.meta)+'</div><p>'+esc(p.condition)+'</p>';
p.evidence.forEach(function(e){out+='<div><code>'+esc(e.ref)+'</code> <span class="m">'+esc(e.rule)+'</span><pre>'+esc(e.text)+'</pre></div>';});
panel.innerHTML=out;cur=id;
}
function clear(){document.querySelectorAll('.sel').forEach(function(e){e.classList.remove('sel');});panel.innerHTML='<h2>Source proof</h2><p class="m">Select a box or an arrow.</p>';cur=null;}
function items(){return Array.prototype.filter.call(document.querySelectorAll('svg g[data-proof]'),function(e){return getComputedStyle(e).visibility!=='hidden';});}
document.addEventListener('click',function(ev){var t=ev.target.closest('[data-proof]');if(t){show(t.getAttribute('data-proof'));}});
document.addEventListener('keydown',function(ev){
var t=ev.target;
if(ev.key==='Escape'){clear();return;}
if(!t||!t.closest)return;
var g=t.closest('svg g[data-proof]');if(!g)return;
if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();show(g.getAttribute('data-proof'));return;}
var k={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[ev.key];
if(k){ev.preventDefault();var l=items(),i=l.indexOf(g),n=l[(i+k+l.length)%l.length];if(n)n.focus();}
});
function scn(){var v=document.querySelector('input[name=scn]:checked').value;body.classList.remove('scn-pr','scn-push');body.classList.add('scn-'+v);}
document.querySelectorAll('input[name=scn]').forEach(function(r){r.addEventListener('change',scn);});
document.getElementById('inf').addEventListener('change',function(e){body.classList.toggle('show-inf',e.target.checked);});
})();
</script>
</body>
</html>
`;
}
