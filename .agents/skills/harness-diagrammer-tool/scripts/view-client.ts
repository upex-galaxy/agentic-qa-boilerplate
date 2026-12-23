export const CLIENT = String.raw`
(function () {
'use strict';
var D = JSON.parse(document.getElementById('data').textContent);
var NS = 'http://www.w3.org/2000/svg';
var PAD = 40, COL = D.layout.col, ROW = D.layout.row, NW = D.layout.w, NH = D.layout.h;
var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
var svg = document.getElementById('graph'), stage = document.getElementById('stage'), world = document.getElementById('world');
var panel = document.getElementById('inspector'), live = document.getElementById('live');
var byId = {}, eById = {}, nodeEl = {}, edgeEl = {}, zoneEl = {};
var S = { scn: 'pr', inf: false, zones: {}, kinds: {}, q: '', sel: null, hover: null, cam: { x: 0, y: 0, k: 1 }, auto: true };

function el(tag, attrs, parent) {
  var e = document.createElementNS(NS, tag);
  for (var k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
function h(tag, attrs, text, parent) {
  var e = document.createElement(tag);
  for (var k in (attrs || {})) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}
function cut(s, n) { return s.length > n ? s.slice(0, n - 1) + '\u2026' : s; }
function say(msg) { live.textContent = ''; setTimeout(function () { live.textContent = msg; }, 30); }

D.nodes.forEach(function (n) { n.x = PAD + n.pos.col * COL; n.y = PAD + n.pos.row * ROW; byId[n.id] = n; S.zones[n.zone] = true; S.kinds[n.kind] = true; });
D.edges.forEach(function (e) { eById[e.id] = e; });

function icon(kind, x, y, size, parent) {
  var u = el('use', { href: '#i-' + (D.icons.indexOf(kind) >= 0 ? kind : 'node'), x: x, y: y, width: size, height: size }, parent);
  return u;
}

function buildZones() {
  var layer = el('g', { 'class': 'zones' }, world);
  D.zones.forEach(function (z) {
    var ns = D.nodes.filter(function (n) { return n.zone === z.id; });
    if (!ns.length) return;
    var x1 = Math.min.apply(null, ns.map(function (n) { return n.x; })) - 18;
    var y1 = Math.min.apply(null, ns.map(function (n) { return n.y; })) - 34;
    var x2 = Math.max.apply(null, ns.map(function (n) { return n.x + NW; })) + 18;
    var y2 = Math.max.apply(null, ns.map(function (n) { return n.y + NH; })) + 16;
    var g = el('g', { 'class': 'zone' }, layer);
    el('rect', { x: x1, y: y1, width: x2 - x1, height: y2 - y1, rx: 16 }, g);
    var t = el('text', { x: x1 + 14, y: y1 + 21 }, g);
    t.textContent = z.label + '  \u00b7  ' + ns.length;
    zoneEl[z.id] = g;
  });
}

function anchorPts(a, b) {
  var ax = a.x + NW / 2, ay = a.y + NH / 2, bx = b.x + NW / 2, by = b.y + NH / 2;
  var dx = bx - ax, dy = by - ay;
  if (Math.abs(dx) > NW * 0.75) {
    var s = dx > 0 ? 1 : -1;
    return { x1: a.x + (s > 0 ? NW : 0), y1: ay, x2: b.x + (s > 0 ? 0 : NW), y2: by, horiz: true, s: s };
  }
  var v = dy >= 0 ? 1 : -1;
  return { x1: ax, y1: a.y + (v > 0 ? NH : 0), x2: bx, y2: b.y + (v > 0 ? 0 : NH), horiz: false, s: v };
}

function buildEdges() {
  var layer = el('g', { 'class': 'edges' }, world);
  D.edges.forEach(function (e) {
    var a = byId[e.from], b = byId[e.to];
    var p = anchorPts(a, b), d;
    if (p.horiz) {
      var c = Math.max(40, Math.abs(p.x2 - p.x1) / 2.2) * p.s;
      d = 'M' + p.x1 + ' ' + p.y1 + ' C' + (p.x1 + c) + ' ' + p.y1 + ' ' + (p.x2 - c) + ' ' + p.y2 + ' ' + p.x2 + ' ' + p.y2;
    } else {
      var c2 = Math.max(30, Math.abs(p.y2 - p.y1) / 2.2) * p.s;
      d = 'M' + p.x1 + ' ' + p.y1 + ' C' + p.x1 + ' ' + (p.y1 + c2) + ' ' + p.x2 + ' ' + (p.y2 - c2) + ' ' + p.x2 + ' ' + p.y2;
    }
    var g = el('g', { 'class': 'edge st-' + e.status, tabindex: 0, role: 'button', 'data-edge': e.id, 'aria-label': a.label + ' ' + e.verb + ' ' + b.label + ', ' + e.status }, layer);
    el('path', { 'class': 'hit', d: d }, g);
    el('path', { 'class': 'ln', d: d, 'marker-end': 'url(#arrow)' }, g);
    var lb = el('text', { 'class': 'lb', x: (p.x1 + p.x2) / 2, y: (p.y1 + p.y2) / 2 - 5 }, g);
    lb.textContent = e.verb;
    edgeEl[e.id] = g;
  });
}

function buildNodes() {
  var layer = el('g', { 'class': 'nodes' }, world);
  D.nodes.forEach(function (n) {
    var disc = n.connection === 'disconnected';
    var badge = disc ? 'disconnected' : n.status;
    var g = el('g', { 'class': 'node k-' + n.kind + ' st-' + n.status + (disc ? ' disc' : ''), tabindex: 0, role: 'button', 'data-node': n.id, transform: 'translate(' + n.x + ' ' + n.y + ')', style: '--k:var(--c-' + n.kind + ',var(--mut))', 'aria-label': n.label + ', ' + (D.kindLabel[n.kind] || n.kind) + ', ' + badge }, layer);
    el('rect', { 'class': 'card', width: NW, height: NH, rx: 12 }, g);
    el('rect', { 'class': 'bar', x: 0, y: 14, width: 4, height: NH - 28, rx: 2 }, g);
    var ic = el('g', { 'class': 'ic' }, g);
    icon(n.kind, 14, 14, 24, ic);
    var t = el('text', { 'class': 't', x: 48, y: 30 }, g);
    t.textContent = cut(n.label, 22);
    var s = el('text', { 'class': 's', x: 48, y: 48 }, g);
    s.textContent = D.kindLabel[n.kind] || n.kind;
    var bw = Math.max(54, badge.length * 6.2 + 14);
    var bg = el('g', { 'class': 'badge', transform: 'translate(' + (NW - bw - 10) + ' ' + (NH - 26) + ')' }, g);
    el('rect', { width: bw, height: 17, rx: 8.5 }, bg);
    var bt = el('text', { x: bw / 2, y: 12, 'text-anchor': 'middle' }, bg);
    bt.textContent = badge;
    var ti = el('title', {}, g);
    ti.textContent = n.label + ' (' + n.id + ')';
    nodeEl[n.id] = g;
  });
}

function nodeVisible(n) {
  return n.sc.indexOf(S.scn) >= 0 && S.zones[n.zone] && S.kinds[n.kind];
}
function edgeVisible(e) {
  return e.sc.indexOf(S.scn) >= 0 && (S.inf || e.status !== 'inferred') && nodeVisible(byId[e.from]) && nodeVisible(byId[e.to]);
}
function reach(startId) {
  var seen = {}; seen[startId] = true;
  [['from', 'to'], ['to', 'from']].forEach(function (dir) {
    var stack = [startId];
    while (stack.length) {
      var cur = stack.pop();
      D.edges.forEach(function (e) {
        if (edgeVisible(e) && e[dir[0]] === cur && !seen[e[dir[1]]]) { seen[e[dir[1]]] = true; stack.push(e[dir[1]]); }
      });
    }
  });
  return seen;
}
function focusTarget() {
  var t = S.hover || S.sel;
  return t;
}
function paint() {
  var q = S.q.trim().toLowerCase(), matches = [];
  var vis = {};
  D.nodes.forEach(function (n) {
    var ok = nodeVisible(n); vis[n.id] = ok;
    var g = nodeEl[n.id];
    g.classList.toggle('hid', !ok);
    var m = false;
    if (q && ok) {
      var hay = (n.label + ' ' + n.id + ' ' + n.kind + ' ' + n.zone + ' ' + n.purpose + ' ' + n.ev.map(function (i) { return D.evid[i].ref; }).join(' ')).toLowerCase();
      m = hay.indexOf(q) >= 0;
      if (m) matches.push(n);
    }
    g.classList.toggle('match', m);
  });
  var counts = {};
  D.nodes.forEach(function (n) { if (nodeVisible(n)) counts[n.zone] = true; });
  D.zones.forEach(function (z) {
    if (!zoneEl[z.id]) return;
    var any = D.nodes.some(function (n) { return n.zone === z.id && n.sc.indexOf(S.scn) >= 0 && S.zones[z.id] && S.kinds[n.kind]; });
    zoneEl[z.id].classList.toggle('hid', !any);
  });
  var set = null, ft = focusTarget();
  if (ft && ft.type === 'node' && vis[ft.id]) set = reach(ft.id);
  if (ft && ft.type === 'edge' && eById[ft.id]) { var fe = eById[ft.id]; set = {}; set[fe.from] = true; set[fe.to] = true; }
  D.edges.forEach(function (e) {
    var g = edgeEl[e.id], ok = edgeVisible(e);
    g.classList.toggle('hid', !ok);
    var inSet = !set || (ft.type === 'node' ? (set[e.from] && set[e.to]) : e.id === ft.id);
    g.classList.toggle('dim', ok && !!set && !inSet);
    g.classList.toggle('hl', ok && !!set && inSet && ft.type === 'node');
    g.classList.toggle('sel', !!S.sel && S.sel.type === 'edge' && S.sel.id === e.id);
    var path = g.querySelector('.ln');
    path.setAttribute('marker-end', ok && !!set && inSet ? 'url(#arrow-hl)' : 'url(#arrow)');
  });
  D.nodes.forEach(function (n) {
    var g = nodeEl[n.id];
    var dim = false;
    if (vis[n.id]) {
      if (set && !set[n.id]) dim = true;
      if (q && !g.classList.contains('match') && !(set && set[n.id])) dim = true;
    }
    g.classList.toggle('dim', dim);
    g.classList.toggle('sel', !!S.sel && S.sel.type === 'node' && S.sel.id === n.id);
  });
  document.getElementById('count').textContent = q ? matches.length + ' match' + (matches.length === 1 ? '' : 'es') : '';
  S.matches = matches;
}

var cam = S.cam;
function applyCam() {
  world.setAttribute('transform', 'translate(' + cam.x + ' ' + cam.y + ') scale(' + cam.k + ')');
  svg.classList.toggle('nolabel', cam.k < 0.55);
  document.getElementById('zoomv').textContent = Math.round(cam.k * 100) + '%';
}
function size() { var r = stage.getBoundingClientRect(); return { w: r.width, h: r.height, l: r.left, t: r.top }; }
function bounds() {
  var vs = D.nodes.filter(nodeVisible);
  if (!vs.length) vs = D.nodes;
  var x1 = Math.min.apply(null, vs.map(function (n) { return n.x; })) - 30, y1 = Math.min.apply(null, vs.map(function (n) { return n.y; })) - 44;
  var x2 = Math.max.apply(null, vs.map(function (n) { return n.x + NW; })) + 30, y2 = Math.max.apply(null, vs.map(function (n) { return n.y + NH; })) + 30;
  return { x1: x1, y1: y1, x2: x2, y2: y2 };
}
function tween(to) {
  if (reduce) { cam.x = to.x; cam.y = to.y; cam.k = to.k; applyCam(); return; }
  var from = { x: cam.x, y: cam.y, k: cam.k }, t0 = performance.now();
  (function step(now) {
    var u = Math.min(1, (now - t0) / 220), e = 1 - Math.pow(1 - u, 3);
    cam.x = from.x + (to.x - from.x) * e; cam.y = from.y + (to.y - from.y) * e; cam.k = from.k + (to.k - from.k) * e;
    applyCam();
    if (u < 1) requestAnimationFrame(step);
  })(t0);
}
function fit(animate, hero) {
  var s = size(); if (s.w < 10 || s.h < 10) return;
  var b = bounds(), bw = b.x2 - b.x1, bh = b.y2 - b.y1;
  var k = Math.min(s.w / bw, s.h / bh, 1.15);
  if (hero && k < 0.5) {
    var first = D.zones.filter(function (z) { return zoneEl[z.id]; })[0];
    var hs = D.nodes.filter(function (n) { return first && n.zone === first.id && nodeVisible(n); });
    if (hs.length) {
      var hx1 = Math.min.apply(null, hs.map(function (n) { return n.x; })) - 30, hy1 = Math.min.apply(null, hs.map(function (n) { return n.y; })) - 44;
      var hx2 = Math.max.apply(null, hs.map(function (n) { return n.x + NW; })) + 30, hy2 = Math.max.apply(null, hs.map(function (n) { return n.y + NH; })) + 30;
      b = { x1: hx1, y1: hy1, x2: hx2, y2: hy2 }; bw = hx2 - hx1; bh = hy2 - hy1;
      k = Math.min(s.w / bw, s.h / bh, 1);
      var to0 = { k: k, x: (s.w - bw * k) / 2 - b.x1 * k, y: 12 - b.y1 * k };
      cam.x = to0.x; cam.y = to0.y; cam.k = to0.k; applyCam(); S.auto = false; return;
    }
  }
  var to = { k: k, x: (s.w - bw * k) / 2 - b.x1 * k, y: (s.h - bh * k) / 2 - b.y1 * k };
  if (animate) tween(to); else { cam.x = to.x; cam.y = to.y; cam.k = to.k; applyCam(); }
  S.auto = true;
}
function reset() {
  var b = bounds();
  tween({ k: 1, x: 24 - b.x1, y: 24 - b.y1 });
  S.auto = false;
}
function zoomAt(f, cx, cy) {
  var k2 = Math.min(3, Math.max(0.06, cam.k * f)), r = k2 / cam.k;
  cam.x = cx - (cx - cam.x) * r; cam.y = cy - (cy - cam.y) * r; cam.k = k2;
  S.auto = false; applyCam();
}
function center(node) {
  var s = size(), k = Math.max(cam.k, 0.7);
  tween({ k: k, x: s.w / 2 - (node.x + NW / 2) * k, y: s.h / 2 - (node.y + NH / 2) * k });
  S.auto = false;
}
function ensureVisible(node) {
  var s = size(), sx = node.x * cam.k + cam.x, sy = node.y * cam.k + cam.y, w = NW * cam.k, hh = NH * cam.k, m = 24;
  if (sx < m || sy < m || sx + w > s.w - m || sy + hh > s.h - m) center(node);
}

var ptrs = {}, drag = null, pinch = null, moved = false;
svg.addEventListener('pointerdown', function (e) {
  ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
  var ids = Object.keys(ptrs);
  if (ids.length === 1) { drag = { sx: e.clientX, sy: e.clientY, cx: cam.x, cy: cam.y, on: false }; }
  if (ids.length === 2) {
    var a = ptrs[ids[0]], b = ptrs[ids[1]];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: cam.k, x: cam.x, y: cam.y, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    drag = null; moved = true;
  }
});
svg.addEventListener('pointermove', function (e) {
  if (!ptrs[e.pointerId]) return;
  ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
  var s = size(), ids = Object.keys(ptrs);
  if (pinch && ids.length >= 2) {
    var a = ptrs[ids[0]], b = ptrs[ids[1]], d = Math.hypot(a.x - b.x, a.y - b.y);
    var k2 = Math.min(3, Math.max(0.06, pinch.k * d / pinch.d)), r = k2 / pinch.k;
    var cx = pinch.mx - s.l, cy = pinch.my - s.t, nx = (a.x + b.x) / 2 - s.l, ny = (a.y + b.y) / 2 - s.t;
    cam.k = k2; cam.x = nx - (cx - pinch.x) * r; cam.y = ny - (cy - pinch.y) * r;
    S.auto = false; applyCam(); return;
  }
  if (drag) {
    var dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.on && Math.hypot(dx, dy) > 5) { drag.on = true; moved = true; svg.classList.add('panning'); try { svg.setPointerCapture(e.pointerId); } catch (x) {} }
    if (drag.on) { cam.x = drag.cx + dx; cam.y = drag.cy + dy; S.auto = false; applyCam(); }
  }
});
function endPtr(e) {
  delete ptrs[e.pointerId];
  if (Object.keys(ptrs).length < 2) pinch = null;
  if (!Object.keys(ptrs).length) { drag = null; svg.classList.remove('panning'); setTimeout(function () { moved = false; }, 0); }
}
svg.addEventListener('pointerup', endPtr);
svg.addEventListener('pointercancel', endPtr);
svg.addEventListener('wheel', function (e) {
  e.preventDefault();
  var s = size(), f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016));
  zoomAt(f, e.clientX - s.l, e.clientY - s.t);
}, { passive: false });

function target(e) {
  var n = e.target.closest ? e.target.closest('[data-node],[data-edge]') : null;
  if (!n) return null;
  return n.hasAttribute('data-node') ? { type: 'node', id: n.getAttribute('data-node') } : { type: 'edge', id: n.getAttribute('data-edge') };
}
svg.addEventListener('click', function (e) {
  if (moved) return;
  var t = target(e);
  if (t) select(t); else select(null);
});
svg.addEventListener('pointerover', function (e) { var t = target(e); if (t && (!S.hover || S.hover.id !== t.id)) { S.hover = t; paint(); } });
svg.addEventListener('pointerout', function (e) { var t = target(e); if (t && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('[data-node],[data-edge]') === e.target.closest('[data-node],[data-edge]'))) { S.hover = null; paint(); } });
svg.addEventListener('focusin', function (e) { var t = target(e); if (t) { S.hover = t; paint(); } });
svg.addEventListener('focusout', function () { S.hover = null; paint(); });

function nearest(from, dir) {
  var c = { x: from.x + NW / 2, y: from.y + NH / 2 }, best = null, bd = 1e12;
  D.nodes.forEach(function (n) {
    if (n === from || !nodeVisible(n)) return;
    var dx = n.x + NW / 2 - c.x, dy = n.y + NH / 2 - c.y;
    var along = dx * dir[0] + dy * dir[1];
    if (along <= 4) return;
    var across = Math.abs(dx * dir[1] - dy * dir[0]);
    if (across > along * 1.6 + 30) return;
    var score = along + across * 2.2;
    if (score < bd) { bd = score; best = n; }
  });
  return best;
}
document.addEventListener('keydown', function (e) {
  var tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' && e.key !== 'Escape' && e.key !== 'Enter') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  var s = size(), cx = s.w / 2, cy = s.h / 2;
  if (e.key === '/' && tag !== 'input') { e.preventDefault(); document.getElementById('q').focus(); return; }
  if (e.key === 'Escape') {
    if (document.activeElement === document.getElementById('q')) { S.q = ''; document.getElementById('q').value = ''; document.getElementById('q').blur(); paint(); return; }
    select(null); return;
  }
  if (tag === 'input') return;
  if (e.key === '+' || e.key === '=') { zoomAt(1.25, cx, cy); return; }
  if (e.key === '-' || e.key === '_') { zoomAt(0.8, cx, cy); return; }
  if (e.key === '0' || e.key.toLowerCase() === 'f') { fit(true); return; }
  if (e.key.toLowerCase() === 't') { toggleTheme(); return; }
  var dirs = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
  var dir = dirs[e.key];
  var gn = e.target.closest ? e.target.closest('[data-node]') : null;
  if (dir && gn) {
    e.preventDefault();
    var nx = nearest(byId[gn.getAttribute('data-node')], dir);
    if (nx) { nodeEl[nx.id].focus(); ensureVisible(nx); }
    return;
  }
  if (dir && (e.target === svg || e.target === stage)) { e.preventDefault(); cam.x -= dir[0] * 60; cam.y -= dir[1] * 60; S.auto = false; applyCam(); return; }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('[data-node],[data-edge]')) {
    e.preventDefault();
    var t = target(e); if (t) select(t);
  }
});

function copy(text, btn) {
  function done() { btn.textContent = 'Copied'; say('Copied ' + text); setTimeout(function () { btn.textContent = 'Copy'; }, 1400); }
  if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done, fallback); } else fallback();
  function fallback() {
    var ta = h('textarea', { 'aria-hidden': 'true' }, text, document.body);
    ta.style.position = 'fixed'; ta.style.opacity = '0'; ta.select();
    try { document.execCommand('copy'); done(); } catch (x) { btn.textContent = 'Select manually'; }
    ta.remove();
  }
}
function srcBlock(ev, parent) {
  var box = h('div', { 'class': 'src' }, null, parent);
  var hd = h('header', null, null, box);
  h('code', { 'class': 'ref' }, ev.ref, hd);
  var b = h('button', { 'class': 'btn', type: 'button', 'aria-label': 'Copy ' + ev.ref }, 'Copy', hd);
  b.addEventListener('click', function () { copy(ev.ref, b); });
  var pre = h('pre', { tabindex: 0, 'aria-label': 'Source excerpt of ' + ev.ref }, null, box);
  ev.lines.forEach(function (text, i) {
    var no = ev.start + i, row = h('div', { 'class': 'ln' + (no >= ev.hl[0] && no <= ev.hl[1] ? ' hl' : '') }, null, pre);
    h('i', null, String(no), row);
    h('span', null, text || ' ', row);
  });
  h('div', { 'class': 'rule' }, 'rule: ' + ev.rule + (ev.hl[0] === ev.hl[1] ? '' : ' \u00b7 highlighted lines ' + ev.hl[0] + '-' + ev.hl[1]), box);
}
function linkList(title, items, parent) {
  h('h3', null, title, parent);
  if (!items.length) { h('p', { 'class': 'v' }, 'None in this flow.', parent); return; }
  var ul = h('ul', { 'class': 'links' }, null, parent);
  items.forEach(function (it) {
    var li = h('li', null, null, ul), b = h('button', { type: 'button' }, null, li);
    h('span', null, it.text, b); h('span', { 'class': 'v' }, '  ' + it.sub, b);
    b.addEventListener('click', function () { select(it.target); });
  });
}
function chip(text, cls, parent) { return h('span', { 'class': 'chip ' + (cls || '') }, text, parent); }

function select(t) {
  S.sel = t;
  panel.innerHTML = '';
  var close = null;
  if (!t) { emptyPanel(); panel.classList.remove('open'); paint(); return; }
  panel.classList.add('open');
  if (t.type === 'node') {
    var n = byId[t.id];
    var h2 = h('h2', { style: '--k:var(--c-' + n.kind + ',var(--mut))' }, null, panel);
    var svgi = document.createElementNS(NS, 'svg'); svgi.setAttribute('aria-hidden', 'true');
    var u = document.createElementNS(NS, 'use'); u.setAttribute('href', '#i-' + (D.icons.indexOf(n.kind) >= 0 ? n.kind : 'node')); svgi.appendChild(u); h2.appendChild(svgi);
    h('span', null, n.label, h2);
    close = h('button', { 'class': 'btn close', type: 'button', 'aria-label': 'Close inspector' }, 'Close', h2);
    var chips = h('div', { 'class': 'chips' }, null, panel);
    chip(D.kindLabel[n.kind] || n.kind, '', chips); chip(D.zoneLabel[n.zone] || n.zone, '', chips); chip(n.status, 'st-' + n.status, chips);
    if (n.connection) chip(n.connection, '', chips);
    h('p', null, n.purpose, panel);
    if (n.note) h('p', { 'class': 'v' }, n.note, panel);
    h('p', { 'class': 'v' }, 'id: ' + n.id, panel);
    var inc = [], out = [];
    D.edges.forEach(function (e) {
      if (!edgeVisible(e)) return;
      if (e.to === n.id) inc.push({ text: byId[e.from].label, sub: e.verb + ' \u2192 this', target: { type: 'edge', id: e.id } });
      if (e.from === n.id) out.push({ text: byId[e.to].label, sub: 'this ' + e.verb + ' \u2192', target: { type: 'edge', id: e.id } });
    });
    linkList('Inputs', inc, panel); linkList('Outputs', out, panel);
    h('h3', null, 'Source proof', panel);
    n.ev.forEach(function (i) { srcBlock(D.evid[i], panel); });
  } else {
    var e = eById[t.id], a = byId[e.from], b2 = byId[e.to];
    var h2e = h('h2', null, null, panel);
    h('span', null, a.label + ' ' + e.verb + ' ' + b2.label, h2e);
    close = h('button', { 'class': 'btn close', type: 'button', 'aria-label': 'Close inspector' }, 'Close', h2e);
    var ch = h('div', { 'class': 'chips' }, null, panel);
    chip(e.status, 'st-' + e.status, ch); chip(e.sc.length === 2 ? 'both flows' : e.sc[0] === 'pr' ? 'pull request only' : 'push only', '', ch);
    h('p', null, e.condition, panel);
    linkList('Endpoints', [{ text: a.label, sub: 'from', target: { type: 'node', id: a.id } }, { text: b2.label, sub: 'to', target: { type: 'node', id: b2.id } }], panel);
    h('h3', null, 'Source proof', panel);
    e.ev.forEach(function (i) { srcBlock(D.evid[i], panel); });
  }
  if (close) close.addEventListener('click', function () { select(null); });
  paint();
  if (t.type === 'node') ensureVisible(byId[t.id]);
  panel.scrollTop = 0;
  say((t.type === 'node' ? byId[t.id].label : eById[t.id].verb) + ' selected');
}
function emptyPanel() {
  var w = h('div', { 'class': 'empty' }, null, panel);
  h('h2', null, 'Inspector', w);
  h('p', null, 'Select a card or an arrow to see what it does, its inputs and outputs, and the exact source lines that prove it.', w);
  h('h3', null, 'Legend', w);
  var lg = h('div', { 'class': 'legend' }, null, w);
  ['solid arrow: configured in a manifest', 'dashed arrow: documented in prose', 'dotted arrow: inferred (hidden by default)', 'dashed card: declared but never called'].forEach(function (x) { h('div', null, x, lg); });
  h('h3', null, 'Keys', w);
  h('p', { 'class': 'v' }, '/ search \u00b7 arrows move between cards \u00b7 Enter inspect \u00b7 + - zoom \u00b7 F fit \u00b7 T theme \u00b7 Esc clear', w);
  h('h3', null, 'Gaps (' + D.gaps.length + ')', w);
  if (!D.gaps.length) h('p', null, 'No gaps found.', w);
  var ul = h('ul', { 'class': 'links' }, null, w);
  D.gaps.forEach(function (g) { var li = h('li', null, null, ul); h('div', { 'class': 'chip' }, g.kind, li); h('p', null, g.note, li); h('p', { 'class': 'v' }, g.path, li); });
}

function build() {
  var pr = document.getElementById('pills-zone'), pk = document.getElementById('pills-kind');
  D.zones.forEach(function (z) {
    var n = D.nodes.filter(function (x) { return x.zone === z.id; }).length;
    if (!n) return;
    var b = h('button', { 'class': 'pill', type: 'button', 'aria-pressed': 'true' }, null, pr);
    h('span', null, z.label, b); h('span', { 'class': 'n' }, String(n), b);
    b.addEventListener('click', function () { S.zones[z.id] = !S.zones[z.id]; b.setAttribute('aria-pressed', String(S.zones[z.id])); paint(); if (S.auto) fit(false); });
  });
  var kinds = {};
  D.nodes.forEach(function (n) { kinds[n.kind] = (kinds[n.kind] || 0) + 1; });
  Object.keys(kinds).sort().forEach(function (k) {
    var b = h('button', { 'class': 'pill', type: 'button', 'aria-pressed': 'true', style: '--k:var(--c-' + k + ',var(--mut))' }, null, pk);
    var si = document.createElementNS(NS, 'svg'); si.setAttribute('aria-hidden', 'true');
    var u = document.createElementNS(NS, 'use'); u.setAttribute('href', '#i-' + (D.icons.indexOf(k) >= 0 ? k : 'node')); si.appendChild(u); b.appendChild(si);
    h('span', null, D.kindLabel[k] || k, b); h('span', { 'class': 'n' }, String(kinds[k]), b);
    b.addEventListener('click', function () { S.kinds[k] = !S.kinds[k]; b.setAttribute('aria-pressed', String(S.kinds[k])); paint(); if (S.auto) fit(false); });
  });
  buildZones(); buildEdges(); buildNodes();
  document.querySelectorAll('input[name=scn]').forEach(function (r) { r.addEventListener('change', function () { S.scn = r.value; paint(); say(r.value === 'pr' ? 'Pull request flow' : 'Push flow'); }); });
  document.getElementById('inf').addEventListener('change', function (e) { S.inf = e.target.checked; paint(); });
  var q = document.getElementById('q');
  q.addEventListener('input', function () { S.q = q.value; paint(); say(document.getElementById('count').textContent); });
  q.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && S.matches && S.matches.length) { e.preventDefault(); var n = S.matches.slice().sort(function (a, b) { return a.y - b.y || a.x - b.x; })[0]; select({ type: 'node', id: n.id }); center(n); }
  });
  document.getElementById('zin').addEventListener('click', function () { var s = size(); zoomAt(1.25, s.w / 2, s.h / 2); });
  document.getElementById('zout').addEventListener('click', function () { var s = size(); zoomAt(0.8, s.w / 2, s.h / 2); });
  document.getElementById('zfit').addEventListener('click', function () { fit(true); });
  document.getElementById('zreset').addEventListener('click', reset);
  document.getElementById('theme').addEventListener('click', toggleTheme);
  if (window.ResizeObserver) new ResizeObserver(function () { if (S.auto) fit(false, false); }).observe(stage);
  emptyPanel(); paint(); fit(false, true);
}
function toggleTheme() {
  var root = document.documentElement, dark = root.dataset.theme ? root.dataset.theme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  document.getElementById('theme').setAttribute('aria-pressed', String(!dark));
}
build();
})();
`;
