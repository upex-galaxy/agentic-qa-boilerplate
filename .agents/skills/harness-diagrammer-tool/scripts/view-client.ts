export const CLIENT = String.raw`
(function () {
'use strict';
var D = JSON.parse(document.getElementById('data').textContent);
var NS = 'http://www.w3.org/2000/svg';
var $ = function (id) { return document.getElementById(id); };
var view = $('view'), panel = $('inspector'), tabs = $('tabs'), hits = $('hits'), q = $('q');
var narrow = window.matchMedia('(max-width: 899px)');
var calm = window.matchMedia('(prefers-reduced-motion: reduce)');
var S = { flow: 'pr', view: '', sel: '', inferred: false, asList: false, harness: '' };
var nodes = {}, edges = {}, canvas = null;
D.nodes.forEach(function (n) { nodes[n.id] = n; });
D.edges.forEach(function (e) { edges[e.id] = e; });

function h(tag, attrs, kids) {
  var e = document.createElement(tag);
  for (var k in (attrs || {})) {
    if (attrs[k] == null || attrs[k] === false) continue;
    if (k === 'onclick') e.addEventListener('click', attrs[k]); else e.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
  }
  [].concat(kids == null ? [] : kids).forEach(function (c) { if (c != null && c !== false) e.append(c); });
  return e;
}
function s(tag, attrs, parent) {
  var e = document.createElementNS(NS, tag);
  for (var k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
function icon(name) {
  var i = s('svg', { 'class': 'i', 'aria-hidden': 'true' });
  s('use', { href: '#i-' + (D.icons.indexOf(name) >= 0 ? name : 'node') }, i);
  return i;
}
function say(t) { $('live').textContent = t; }
function shown(x) { return x.sc.indexOf(S.flow) >= 0; }
function zoneOf(id) { return D.zones.filter(function (z) { return z.id === id; })[0]; }
function rich(text, words) {
  var out = [], rest = text;
  words = words.slice().sort(function (a, b) { return b.length - a.length; });
  while (rest) {
    var at = -1, w = '';
    words.forEach(function (x) { var i = rest.indexOf(x); if (i >= 0 && (at < 0 || i < at)) { at = i; w = x; } });
    if (at < 0) { out.push(rest); break; }
    if (at) out.push(rest.slice(0, at));
    out.push(h('strong', null, w));
    rest = rest.slice(at + w.length);
  }
  return out;
}
function prose(text) { return text.split(String.fromCharCode(96)).map(function (t, i) { return i % 2 ? h('code', null, t) : t; }); }
function pick(id) { return function () { select(id); }; }
function kindText(n) { return D.kindLabel[n.kind] || n.kind; }
function link(z, text) { return h('a', { href: '#' + z }, text); }
function badge(effect, text) { return h('span', { 'class': 'badge', 'data-effect': effect }, [icon(effect), text]); }
function row(id, sub) {
  var n = nodes[id];
  return h('button', { type: 'button', 'class': 'row', 'data-id': id, 'data-kind': n.kind, onclick: pick(id) }, [icon(n.kind), h('span', { 'class': 'name' }, n.label), sub ? h('span', { 'class': 'sub' }, sub) : null]);
}

function overview() {
  var t = D.story[S.flow], page = h('div', { 'class': 'page' });
  var names = t.stages.reduce(function (a, x) { return a.concat(x.items); }, []).concat(t.route.nodes).map(function (i) { return nodes[i].label; }).filter(function (x) { return x.length > 5 && x !== 'Report' && x !== 'Merge'; });
  page.append(h('section', { 'class': 'hero' }, [
    h('h2', null, t.question),
    h('p', { 'class': 'answer' }, rich(t.answer, names)),
    t.caveat ? h('p', { 'class': 'caveat' }, [link('gaps', 'Not confirmed'), ' ', t.caveat]) : null
  ]));
  page.append(h('h3', { 'class': 'lead' }, 'The life of a change'));
  page.append(h('ol', { 'class': 'stages' }, t.stages.map(function (x, i) {
    return h('li', { 'class': 'stage', 'data-effect': x.effect }, [
      h('div', { 'class': 'mark' }, [h('span', { 'class': 'num', 'aria-hidden': 'true' }, String(i + 1)), badge(x.effect, x.effectLabel)]),
      h('h4', null, x.title), h('p', null, x.text),
      x.items.length ? h('div', { 'class': 'rows' }, x.items.map(function (id) { return row(id); })) : null,
      x.links.length ? h('p', { 'class': 'more' }, x.links.map(function (l) { return link(l.zone, l.text); })) : null
    ]);
  })));
  if (t.route.nodes.length) {
    page.append(h('h3', { 'class': 'lead' }, S.flow === 'pr' ? 'Why a pull request waits, step by step' : 'How the result comes back, step by step'));
    var list = h('ol', { 'class': 'route' });
    t.route.nodes.forEach(function (id, i) {
      var n = nodes[id], e = edges[t.route.edges[i]];
      list.append(h('li', { 'class': 'stop' }, [
        h('button', { type: 'button', 'class': 'card', 'data-id': id, 'data-kind': n.kind, onclick: pick(id) }, [icon(n.kind), h('span', { 'class': 'name' }, n.label), h('span', { 'class': 'sub' }, kindText(n))]),
        e ? h('button', { type: 'button', 'class': 'hop st-' + e.status, 'data-id': e.id, 'aria-label': n.label + ' ' + e.verb + ' ' + nodes[e.to].label + '. Open the proof.', onclick: pick(e.id) }, h('span', null, e.verb)) : null
      ]));
    });
    page.append(list);
    page.append(h('p', { 'class': 'hint' }, ['Open any card or arrow to read the lines that prove it. ', link('verdict', 'See every workflow')]));
  }
  page.append(h('p', { 'class': 'foot' }, ['Read from commit ', h('code', null, D.meta.revision.slice(0, 12)), '. Nothing was run and no server was contacted. ', link('gaps', D.gaps.length === 1 ? '1 thing it could not confirm' : D.gaps.length + ' things it could not confirm')]));
  return page;
}

function heading(z) { return h('div', { 'class': 'head' }, [h('h2', null, z.label), h('p', null, z.text)]); }
function tile(n) {
  var out = D.edges.filter(function (e) { return e.from === n.id && e.verb === 'invokes' && (S.inferred || e.status !== 'inferred'); }).map(function (e) { return nodes[e.to].label; });
  return h('button', { type: 'button', 'class': 'tile', 'data-id': n.id, 'data-kind': n.kind, onclick: pick(n.id) }, [
    h('span', { 'class': 'name' }, [icon(n.kind), n.label]),
    h('span', { 'class': 'text' }, prose(n.purpose)),
    out.length ? h('span', { 'class': 'sub' }, 'Loads ' + out.slice(0, 3).join(', ') + (out.length > 3 ? ' and ' + (out.length - 3) + ' more' : '')) : null
  ]);
}
function gallery(z) {
  var page = h('div', { 'class': 'page' }, heading(z)), groups = {};
  D.nodes.forEach(function (n) { if (n.zone === z.id) (groups[n.group || ''] = groups[n.group || ''] || []).push(n); });
  var first = ['Read first', 'Loaded when the task needs it', 'Workflow skills', 'Subagents', 'Named by a skill or agent'];
  Object.keys(groups).sort(function (a, b) { var i = first.indexOf(a), j = first.indexOf(b); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j) || a.localeCompare(b); }).forEach(function (g) {
    page.append(h('section', null, [g ? h('h3', { 'class': 'lead' }, [g, ' ', h('span', { 'class': 'n' }, String(groups[g].length))]) : null, h('div', { 'class': 'tiles' }, groups[g].map(tile))]));
  });
  return page;
}

function hooks(z) {
  var page = h('div', { 'class': 'page' }, heading(z)), names = [];
  D.nodes.forEach(function (n) { if (n.zone === z.id && n.harness && n.harness !== 'Git' && names.indexOf(n.harness) < 0) names.push(n.harness); });
  if (names.length > 1) page.append(h('fieldset', { 'class': 'chips' }, [h('legend', null, 'I use')].concat([''].concat(names.sort()).map(function (x) {
    var input = h('input', { type: 'radio', name: 'harness', value: x, checked: S.harness === x });
    input.addEventListener('change', function () { S.harness = x; render(); var again = view.querySelector('input[name=harness]:checked'); if (again) again.focus(); });
    return h('label', null, [input, h('span', null, x || 'Any agent')]);
  }))));
  var ol = h('ol', { 'class': 'moments' });
  D.moments.forEach(function (m) {
    var rows = m.rows.map(function (r) { return { script: r.script, hooks: r.hooks.filter(function (i) { var n = nodes[i]; return !S.harness || n.harness === S.harness || n.harness === 'Git'; }) }; }).filter(function (r) { return r.hooks.length; });
    if (!rows.length) return;
    ol.append(h('li', { 'class': 'moment', 'data-effect': m.effect }, [
      h('div', { 'class': 'when' }, [h('h3', null, m.title), badge(m.effect, m.effectLabel), h('p', null, m.text)]),
      h('div', { 'class': 'does' }, rows.map(function (r) {
        var own = nodes[r.script || r.hooks[0]];
        return h('div', { 'class': 'act' }, [
          h('button', { type: 'button', 'class': 'what', 'data-id': own.id, 'data-kind': own.kind, onclick: pick(own.id) }, [h('span', { 'class': 'name' }, [icon(own.kind), own.label]), h('span', { 'class': 'text' }, prose(own.note && !r.script ? own.note : own.purpose))]),
          h('div', { 'class': 'by' }, r.script ? r.hooks.map(function (i) { var n = nodes[i]; return h('button', { type: 'button', 'class': 'tag', 'data-id': i, onclick: pick(i) }, [h('b', null, n.harness === 'Git' ? n.label : n.harness), n.matchers && n.matchers.length ? ' ' + n.matchers.join(', ').split('|').join(', ') : null]); }) : h('span', { 'class': 'tag' }, h('b', null, own.harness)))
        ]);
      }))
    ]));
  });
  page.append(ol);
  return page;
}

function policy(z) {
  var page = h('div', { 'class': 'page' }, heading(z));
  var list = D.nodes.filter(function (n) { return n.zone === z.id && n.group; }), root = D.nodes.filter(function (n) { return n.zone === z.id && !n.group; });
  page.append(h('div', { 'class': 'rows line' }, root.map(function (n) { return row(n.id); })));
  var places = [];
  list.forEach(function (n) { (n.where || []).forEach(function (w) { if (places.indexOf(w) < 0) places.push(w); }); });
  var fixed = list.filter(function (n) { return n.where && n.where.length; }), other = list.filter(function (n) { return !n.where || !n.where.length; });
  if (fixed.length) page.append(h('section', null, [h('h3', { 'class': 'lead' }, 'Every change'), h('div', { 'class': 'scroll' }, h('table', null, [
    h('thead', null, h('tr', null, [h('th', { scope: 'col' }, 'Check')].concat(places.map(function (p) { return h('th', { scope: 'col', 'class': 'mid' }, p === 'ci' ? 'In CI' : p === 'pre-push' ? 'Before the push' : p); }), [h('th', { scope: 'col' }, 'What it does')]))),
    h('tbody', null, fixed.map(function (n) { return h('tr', null, [h('th', { scope: 'row' }, row(n.id))].concat(places.map(function (p) { var yes = n.where.indexOf(p) >= 0; return h('td', { 'class': 'mid ' + (yes ? 'yes' : 'no') }, yes ? 'Yes' : 'No'); }), [h('td', { 'class': 'cmd' }, n.purpose)])); }))
  ]))]));
  if (other.length) page.append(h('section', null, [h('h3', { 'class': 'lead' }, 'Only when matching files change'), h('div', { 'class': 'tiles' }, other.map(tile))]));
  return page;
}

function gaps() {
  var page = h('div', { 'class': 'page' }, h('div', { 'class': 'head' }, [h('h2', null, 'What this map could not confirm'), h('p', null, 'The scan reads tracked files only. Anything it could not prove is listed here, not drawn as a fact.')]));
  page.append(D.gaps.length ? h('ul', { 'class': 'gaps' }, D.gaps.map(function (g) { return h('li', null, [h('p', null, g.note), h('code', null, g.path)]); })) : h('p', null, 'Nothing. Every part it looked for was there.'));
  var guess = D.edges.filter(function (e) { return e.status === 'inferred'; });
  if (guess.length) {
    var box = h('input', { type: 'checkbox', checked: S.inferred });
    box.addEventListener('change', function () { S.inferred = box.checked; render(); var again = view.querySelector('.guess input'); if (again) again.focus(); });
    page.append(h('section', { 'class': 'guess' }, [h('h3', { 'class': 'lead' }, 'Likely links no file states'), h('label', null, [box, ' Show ' + guess.length + (guess.length === 1 ? ' inferred link' : ' inferred links')]), S.inferred ? h('div', { 'class': 'links' }, guess.map(arrowRow)) : null]));
  }
  page.append(h('section', null, [h('h3', { 'class': 'lead' }, 'How sure each arrow is'), h('dl', { 'class': 'key' }, [h('dt', null, h('span', { 'class': 'dash configured' })), h('dd', null, 'Solid: read from a setting, a workflow or a hook file.'), h('dt', null, h('span', { 'class': 'dash documented' })), h('dd', null, 'Dashed: a tracked file says so in words.')])]));
  return page;
}

function arrowRow(e) {
  return h('button', { type: 'button', 'class': 'arrow', 'data-id': e.id, onclick: pick(e.id) }, [h('b', null, nodes[e.from].label), h('i', null, ' ' + e.verb + ' '), h('b', null, nodes[e.to].label)]);
}

function flow(z) {
  var d = D.drawings[z.id], box = h('div', { 'class': 'page flow' }, heading(z));
  var alt = h('button', { type: 'button', 'class': 'btn', id: 'aslist', onclick: function () { S.asList = !S.asList; render(); $('aslist').focus(); } }, S.asList ? 'Show the diagram' : 'Show as a list');
  box.firstChild.append(alt);
  var seen = function (x) { return z.id === 'automation' || shown(x); };
  var live = D.edges.filter(function (e) { return d.routes.some(function (r) { return r.id === e.id; }) && seen(e); });
  if (S.asList) { box.append(h('div', { 'class': 'links' }, live.map(arrowRow))); return box; }
  var world = h('div', { 'class': 'world' }), stage = h('div', { 'class': 'stagebox', id: 'stage', tabindex: 0, role: 'group', 'aria-label': 'Diagram of ' + z.label + '. Arrow keys move it, plus and minus zoom, 0 fits it.' }, world);
  world.style.width = d.w + 'px'; world.style.height = d.h + 'px';
  var art = s('svg', { width: d.w, height: d.h, 'aria-hidden': 'true' }, world), defs = s('defs', {}, art);
  ['a', 'b'].forEach(function (k) { var m = s('marker', { id: 'tip-' + k, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse', 'class': 'tip-' + k }, defs); s('path', { d: 'M0 1L9 5L0 9z' }, m); });
  var route = z.id === 'verdict' ? D.story[S.flow].route : { nodes: [], edges: [] };
  if (route.nodes.length) box.querySelector('.head p').append(' The highlighted line is the route to the verdict.');
  var lines = {}, boxes = {};
  d.routes.slice().sort(function (a, b) { return route.edges.indexOf(a.id) - route.edges.indexOf(b.id); }).forEach(function (r) {
    var e = edges[r.id]; if (!seen(e)) return;
    var p = r.points, path = 'M' + p[0].join(' ');
    for (var i = 1; i < p.length; i++) {
      var m = (p[i - 1][0] + p[i][0]) / 2;
      path += i % 2 ? 'C' + m + ' ' + p[i - 1][1] + ' ' + m + ' ' + p[i][1] + ' ' + p[i].join(' ') : 'L' + p[i].join(' ');
    }
    var g = s('g', { 'class': 'line st-' + e.status + (route.edges.indexOf(e.id) >= 0 ? ' on' : ''), 'data-id': e.id }, art);
    s('path', { 'class': 'hit', d: path }, g); s('path', { 'class': 'ink', d: path }, g);
    var a = p[p.length - 2], b = p[p.length - 1], t = s('text', { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 - 7, 'text-anchor': 'middle' }, g);
    t.textContent = e.verb;
    g.addEventListener('click', function () { if (!canvas.moved) select(e.id); });
    lines[e.id] = g;
  });
  d.boxes.forEach(function (b) {
    var n = nodes[b.id]; if (!seen(n)) return;
    var c = h('button', { type: 'button', 'class': 'card' + (n.zone !== z.id ? ' guest' : '') + (route.nodes.indexOf(n.id) >= 0 ? ' on' : ''), 'data-id': n.id, 'data-kind': n.kind, onclick: function () { if (!canvas.moved) select(n.id); } }, [icon(n.kind), h('span', { 'class': 'name' }, n.label), h('span', { 'class': 'sub' }, n.zone !== z.id ? 'From ' + zoneOf(n.zone).label : kindText(n))]);
    c.style.left = b.x + 'px'; c.style.top = b.y + 'px'; c.style.width = D.card.w + 'px'; c.style.height = D.card.h + 'px';
    c.addEventListener('pointerenter', function () { trace(n.id); }); c.addEventListener('pointerleave', function () { trace(''); });
    c.addEventListener('focus', function () { if (c.matches(':focus-visible')) { trace(n.id); canvas.reveal(b); } }); c.addEventListener('blur', function () { trace(''); });
    world.append(c); boxes[n.id] = c;
  });
  function trace(id) {
    var keep = null;
    id = id || (S.sel && (boxes[S.sel] || lines[S.sel]) ? S.sel : '');
    if (id && nodes[id]) {
      keep = {}; keep[id] = 1;
      [1, 0].forEach(function (fwd) { var todo = [id], done = {}; while (todo.length) { var at = todo.pop(); live.forEach(function (e) { var back = e.verb === 'reads', from = back ? e.to : e.from, to = back ? e.from : e.to; if ((fwd ? from : to) === at && !done[e.id]) { done[e.id] = keep[e.id] = 1; var nx = fwd ? to : from; keep[nx] = 1; todo.push(nx); } }); } });
    } else if (id) { keep = {}; keep[id] = keep[edges[id].from] = keep[edges[id].to] = 1; }
    world.classList.toggle('tracing', !!keep);
    [lines, boxes].forEach(function (m) { for (var k in m) m[k].classList.toggle('kept', !!keep && !!keep[k]); });
  }
  box.append(stage);
  stage.append(h('div', { 'class': 'tools' }, [['minus', '\u2212', 'Zoom out', function () { canvas.zoom(0.8); }], ['plus', '+', 'Zoom in', function () { canvas.zoom(1.25); }], ['fit', 'Fit', 'Fit the whole diagram', function () { canvas.fit(true); }]].map(function (b) { return h('button', { type: 'button', 'class': 'btn', id: 'z' + b[0], 'aria-label': b[2], onclick: b[3] }, b[1]); }).concat(h('output', { id: 'zoomv', 'aria-label': 'Zoom' }))));
  canvas = camera(stage, world, d, function () { return d.boxes.filter(function (b) { return boxes[b.id]; }); });
  canvas.trace = trace;
  return box;
}

function camera(stage, world, d, visible) {
  var c = { x: 0, y: 0, k: 1, moved: false, trace: null }, raf = 0, ptr = {}, start = null, auto = true;
  function put() { world.style.transform = 'translate(' + c.x + 'px,' + c.y + 'px) scale(' + c.k + ')'; $('zoomv').textContent = Math.round(c.k * 100) + '%'; }
  function to(x, y, k, smooth) {
    cancelAnimationFrame(raf);
    if (!smooth || calm.matches) { c.x = x; c.y = y; c.k = k; put(); return; }
    var a = { x: c.x, y: c.y, k: c.k }, t0 = performance.now();
    (function step(now) { var u = Math.min(1, Math.max(0, (now - t0) / 220)), e = 1 - Math.pow(1 - u, 3); c.x = a.x + (x - a.x) * e; c.y = a.y + (y - a.y) * e; c.k = a.k + (k - a.k) * e; put(); if (u < 1) raf = requestAnimationFrame(step); })(t0);
  }
  function around(f, cx, cy) { cancelAnimationFrame(raf); auto = false; var k = Math.min(2.5, Math.max(0.2, c.k * f)), r = k / c.k; c.x = cx - (cx - c.x) * r; c.y = cy - (cy - c.y) * r; c.k = k; put(); }
  function area() {
    var v = visible(), xs = v.map(function (b) { return b.x; }), ys = v.map(function (b) { return b.y; });
    return { x: Math.min.apply(null, xs) - 24, y: Math.min.apply(null, ys) - 24, r: Math.max.apply(null, xs) + D.card.w + 24, b: Math.max.apply(null, ys) + D.card.h + 24 };
  }
  c.fit = function (smooth, floor) {
    var w = stage.clientWidth, hh = stage.clientHeight; if (!w || !hh || !visible().length) return;
    var a = area(), k = Math.min(1.15, w / (a.r - a.x), (hh - 48) / (a.b - a.y)), low = floor && k < floor;
    if (low) k = floor;
    var x = (w - (a.r - a.x) * k) / 2 - a.x * k, y = (hh - 48 - (a.b - a.y) * k) / 2 - a.y * k;
    if (low) { x = -a.x * k; var on = world.querySelector('.card.on'), mid = on ? on.offsetTop + D.card.h / 2 : a.y; y = (a.b - a.y) * k > hh - 48 ? Math.min(-a.y * k, Math.max(hh - 48 - a.b * k, hh / 2 - mid * k)) : y; }
    to(x, y, k, smooth); auto = true; c.floor = floor;
  };
  c.settle = function () { if (auto) c.fit(false, c.floor); };
  c.zoom = function (f) { around(f, stage.clientWidth / 2, stage.clientHeight / 2); };
  c.reveal = function (b) {
    stage.scrollLeft = stage.scrollTop = 0;
    var x = b.x * c.k + c.x, y = b.y * c.k + c.y, w = D.card.w * c.k, hh = D.card.h * c.k;
    if (x < 16 || y < 16 || x + w > stage.clientWidth - 16 || y + hh > stage.clientHeight - 56) { auto = false; to(stage.clientWidth / 2 - (b.x + D.card.w / 2) * c.k, stage.clientHeight / 2 - (b.y + D.card.h / 2) * c.k, c.k, true); }
  };
  stage.addEventListener('pointerdown', function (e) {
    if (e.target.closest('.tools') || e.button) return;
    ptr[e.pointerId] = [e.clientX, e.clientY]; c.moved = false; cancelAnimationFrame(raf); mark();
  });
  function mark() { var p = Object.keys(ptr).map(function (k) { return ptr[k]; }); start = p.length ? { x: c.x, y: c.y, k: c.k, p: p.map(function (v) { return v.slice(); }) } : null; }
  function mid(p) { return p.length > 1 ? [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2, Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1])] : [p[0][0], p[0][1], 1]; }
  stage.addEventListener('pointermove', function (e) {
    if (!ptr[e.pointerId] || !start) return;
    ptr[e.pointerId] = [e.clientX, e.clientY];
    var p = Object.keys(ptr).map(function (k) { return ptr[k]; }), a = mid(start.p), b = mid(p), r = stage.getBoundingClientRect();
    if (!c.moved && p.length < 2 && Math.hypot(b[0] - a[0], b[1] - a[1]) < 6) return;
    if (!c.moved) { c.moved = true; stage.classList.add('panning'); try { stage.setPointerCapture(e.pointerId); } catch (x) {} }
    var k = Math.min(2.5, Math.max(0.2, start.k * b[2] / a[2])), f = k / start.k;
    c.k = k; c.x = b[0] - r.left - (a[0] - r.left - start.x) * f; c.y = b[1] - r.top - (a[1] - r.top - start.y) * f; auto = false; put();
  });
  function end(e) { if (!ptr[e.pointerId]) return; delete ptr[e.pointerId]; mark(); if (!start) { stage.classList.remove('panning'); setTimeout(function () { c.moved = false; }, 0); } }
  stage.addEventListener('pointerup', end); stage.addEventListener('pointercancel', end);
  stage.addEventListener('wheel', function (e) {
    e.preventDefault(); cancelAnimationFrame(raf);
    var r = stage.getBoundingClientRect(), u = e.deltaMode ? 16 : 1;
    if (e.ctrlKey || e.metaKey) around(Math.exp(-e.deltaY * u * 0.01), e.clientX - r.left, e.clientY - r.top);
    else { auto = false; c.x -= (e.shiftKey ? e.deltaY : e.deltaX) * u; c.y -= (e.shiftKey ? 0 : e.deltaY) * u; put(); }
  }, { passive: false });
  stage.addEventListener('keydown', function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var move = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
    if (move) { auto = false; c.x += move[0]; c.y += move[1]; put(); } else if (e.key === '+' || e.key === '=') c.zoom(1.25); else if (e.key === '-') c.zoom(0.8); else if (e.key === '0') c.fit(true); else return;
    e.preventDefault();
  });
  c.watch = new ResizeObserver(c.settle);
  c.box = function (id) { return d.boxes.filter(function (b) { return b.id === id; })[0]; };
  return c;
}

function proof(ev) {
  var copy = h('button', { type: 'button', 'class': 'btn', 'aria-label': 'Copy ' + ev.ref }, 'Copy');
  copy.addEventListener('click', function () {
    var done = function () { copy.textContent = 'Copied'; say('Copied ' + ev.ref); setTimeout(function () { copy.textContent = 'Copy'; }, 1500); };
    var fail = function () { getSelection().selectAllChildren(copy.previousSibling); copy.textContent = 'Selected'; };
    if (navigator.clipboard) navigator.clipboard.writeText(ev.ref).then(done, fail); else fail();
  });
  return h('figure', { 'class': 'proof' }, [
    h('figcaption', null, [h('code', null, ev.ref), copy]),
    h('pre', { tabindex: 0, 'aria-label': 'Lines of ' + ev.ref }, ev.lines.map(function (t, i) { var no = ev.start + i, on = no >= ev.hl[0] && no <= ev.hl[1]; return h('div', { 'class': on ? 'hl' : null }, [h('i', null, String(no)), h('span', null, t || ' ')]); })),
    h('p', { 'class': 'sub' }, D.rules[ev.rule] || ev.rule)
  ]);
}
function related(title, list, side) {
  if (!list.length) return null;
  return h('section', null, [h('h3', null, title), h('div', { 'class': 'links' }, list.map(function (e) {
    var n = nodes[e[side]];
    return h('button', { type: 'button', 'class': 'arrow', onclick: pick(e.id) }, [icon(n.kind), h('span', null, [side === 'from' ? [h('b', null, n.label), h('i', null, ' ' + e.verb + ' this')] : [h('i', null, e.verb + ' '), h('b', null, n.label)]].flat())]);
  }))]);
}
function inspect(id) {
  var n = nodes[id], e = edges[id], x = n || e, body = [];
  var close = h('button', { type: 'button', 'class': 'plain', autofocus: true, onclick: function () { select(''); } }, [icon('close'), h('span', { 'class': 'sr' }, 'Close')]);
  if (n) {
    var near = D.edges.filter(function (k) { return S.inferred || k.status !== 'inferred'; });
    body = [
      h('header', null, [h('div', null, [h('p', { 'class': 'sub' }, [icon(n.kind), kindText(n)]), h('h2', { id: 'insp-title' }, n.label)]), close]),
      h('p', null, prose(n.purpose)), n.note && n.note !== n.purpose ? h('p', { 'class': 'note' }, n.note) : null,
      zoneOf(n.zone) && S.view !== n.zone ? h('p', { 'class': 'more' }, h('a', { href: '#' + n.zone + '/' + encodeURIComponent(id) }, 'Show it in ' + zoneOf(n.zone).label)) : null,
      related('Comes from', near.filter(function (k) { return k.to === id; }), 'from'),
      related('Leads to', near.filter(function (k) { return k.from === id; }), 'to')
    ];
  } else {
    var end = function (i) { return h('button', { type: 'button', 'class': 'row', 'data-kind': nodes[i].kind, onclick: pick(i) }, [icon(nodes[i].kind), h('span', { 'class': 'name' }, nodes[i].label)]); };
    body = [
      h('header', null, [h('div', null, [h('p', { 'class': 'sub' }, 'Arrow'), h('h2', { id: 'insp-title' }, nodes[e.from].label + ' ' + e.verb + ' ' + nodes[e.to].label)]), close]),
      h('p', null, prose(e.condition.charAt(0).toUpperCase() + e.condition.slice(1) + '.')),
      h('p', { 'class': 'note' }, { configured: 'Read from a setting, a workflow or a hook file.', documented: 'A tracked file says so in words. No setting in the repo enforces it.', inferred: 'A likely link. No file states it outright.' }[e.status] + (e.sc.length === 1 ? (e.sc[0] === 'pr' ? ' Pull requests only.' : ' Pushes only.') : '')),
      h('div', { 'class': 'rows' }, [end(e.from), end(e.to)])
    ];
  }
  body.push(h('section', null, [h('h3', null, x.ev.length > 1 ? 'The lines that prove it' : 'The line that proves it')].concat(x.ev.map(function (i) { return proof(D.evid[i]); }))));
  panel.replaceChildren.apply(panel, body.filter(Boolean));
  panel.scrollTop = 0;
}

function select(id) { var t = '#' + S.view + (id ? '/' + encodeURIComponent(id) : ''); if (location.hash !== t && (location.hash || id)) location.hash = t; apply(); }
function mark() {
  view.querySelectorAll('[data-id]').forEach(function (e) { var on = e.getAttribute('data-id') === S.sel; e.classList.toggle('sel', on); if (e.tagName === 'BUTTON') { if (on) e.setAttribute('aria-current', 'true'); else e.removeAttribute('aria-current'); } });
}
function dock() {
  if (!S.sel) { if (panel.open) panel.close(); return; }
  var held = panel.contains(document.activeElement);
  inspect(S.sel);
  if (!panel.open) { if (narrow.matches) panel.showModal(); else panel.show(); }
  else if (held) panel.querySelector('button').focus();
}
function render() {
  var z = zoneOf(S.view), draws = { feedback: hooks, policy: policy, verdict: flow, automation: flow };
  if (canvas) { canvas.watch.disconnect(); canvas = null; }
  view.replaceChildren(S.view === 'gaps' ? gaps() : z ? (draws[z.id] || gallery)(z) : overview());
  view.scrollTop = 0;
  tabs.querySelectorAll('a').forEach(function (a) { if (a.getAttribute('href') === '#' + S.view) { a.setAttribute('aria-current', 'page'); a.scrollIntoView({ block: 'nearest', inline: 'center' }); } else a.removeAttribute('aria-current'); });
  if (canvas) { canvas.fit(false, narrow.matches ? 0.75 : 0.7); canvas.watch.observe($('stage')); }
  mark();
}
function apply() {
  var raw = location.hash.slice(1), cut = raw.indexOf('/'), v = cut < 0 ? raw : raw.slice(0, cut), id = '';
  try { id = cut < 0 ? '' : decodeURIComponent(raw.slice(cut + 1)); } catch (x) {}
  if (v !== 'gaps' && !zoneOf(v)) v = 'overview';
  var item = nodes[id] || edges[id];
  if (!item) id = '';
  var flowChanged = item && v !== 'automation' && !shown(item);
  if (flowChanged) { S.flow = item.sc[0]; document.querySelector('input[name=flow][value=' + S.flow + ']').checked = true; }
  var fresh = v !== S.view;
  if (!fresh && !flowChanged && id === S.sel && panel.open === !!id) return;
  S.view = v; S.sel = id;
  if (fresh || flowChanged) render();
  mark(); dock();
  if (canvas) { canvas.settle(); canvas.trace(''); var b = canvas.box(id); if (b) canvas.reveal(b); }
  else if (id && fresh) { var at = view.querySelector('.sel'); if (at) at.scrollIntoView({ block: 'center' }); }
  if (id) say((nodes[id] ? nodes[id].label : 'Arrow') + ' opened');
}

var found = [], at = 0;
function search() {
  var t = q.value.trim().toLowerCase();
  if (!t) { shut(); return; }
  found = D.nodes.map(function (n) {
    var l = n.label.toLowerCase(), files = n.ev.map(function (i) { return D.evid[i].ref; }).join(' ').toLowerCase();
    return { n: n, r: l === t ? 0 : l.indexOf(t) === 0 ? 1 : l.indexOf(t) > 0 ? 2 : (n.id + ' ' + files + ' ' + kindText(n)).toLowerCase().indexOf(t) >= 0 ? 3 : n.purpose.toLowerCase().indexOf(t) >= 0 ? 4 : 9 };
  }).filter(function (x) { return x.r < 9; }).sort(function (a, b) { return a.r - b.r || a.n.label.localeCompare(b.n.label); });
  var total = found.length;
  found = found.slice(0, 10); at = 0;
  hits.replaceChildren.apply(hits, found.map(function (x, i) {
    var o = h('div', { role: 'option', id: 'hit' + i, 'data-kind': x.n.kind }, [icon(x.n.kind), h('span', { 'class': 'name' }, x.n.label), h('span', { 'class': 'sub' }, zoneOf(x.n.zone).label)]);
    o.addEventListener('pointerdown', function (e) { e.preventDefault(); }); o.addEventListener('click', function () { go(i); });
    return o;
  }).concat(h('p', { 'class': 'sub', role: 'presentation' }, total ? (total > 10 ? 'First 10 of ' + total : total + (total === 1 ? ' match' : ' matches')) : 'No match for "' + q.value + '". Try a file name, a hook or a skill.')));
  hits.hidden = false; q.setAttribute('aria-expanded', 'true'); point();
  say(total + (total === 1 ? ' match' : ' matches'));
}
function point() { hits.querySelectorAll('[role=option]').forEach(function (o, i) { o.setAttribute('aria-selected', String(i === at)); if (i === at) o.scrollIntoView({ block: 'nearest' }); }); if (found.length) q.setAttribute('aria-activedescendant', 'hit' + at); else q.removeAttribute('aria-activedescendant'); }
function shut() { hits.hidden = true; q.setAttribute('aria-expanded', 'false'); q.removeAttribute('aria-activedescendant'); found = []; }
function go(i) { var n = found[i].n; q.value = ''; shut(); location.hash = '#' + n.zone + '/' + encodeURIComponent(n.id); }
q.addEventListener('input', search); q.addEventListener('focus', search); q.addEventListener('blur', shut);
q.addEventListener('keydown', function (e) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (found.length) { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length; point(); } }
  else if (e.key === 'Enter' && found.length) { e.preventDefault(); go(at); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); q.value = ''; shut(); q.blur(); }
});
document.addEventListener('keydown', function (e) {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === '/' && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName) && !panel.matches(':modal')) { e.preventDefault(); q.focus(); }
  if (e.key === 'Escape' && S.sel && !panel.matches(':modal')) select('');
});
panel.addEventListener('close', function () { if (S.sel && !panel.dataset.swap) select(''); });
panel.addEventListener('click', function (e) { if (e.target === panel && panel.matches(':modal')) { var r = panel.getBoundingClientRect(); if (e.clientY < r.top) select(''); } });
narrow.addEventListener('change', function () { if (!panel.open) return; panel.dataset.swap = '1'; panel.close(); setTimeout(function () { delete panel.dataset.swap; dock(); }, 0); });
document.querySelectorAll('input[name=flow]').forEach(function (r) { r.addEventListener('change', function () { S.flow = r.value; if (S.sel && !shown(nodes[S.sel] || edges[S.sel])) select(''); render(); dock(); say(r.value === 'pr' ? 'Showing a pull request' : 'Showing a push'); }); });
$('theme').addEventListener('click', function () {
  var m = document.querySelector('meta[name="color-scheme"]'), dark = m.content === 'dark' || (m.content !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  m.content = dark ? 'light' : 'dark';
  try { localStorage.setItem('harness-map-theme', m.content); } catch (x) {}
});
$('skip').addEventListener('click', function (e) { e.preventDefault(); view.focus(); });
tabs.append(link('overview', 'Overview'));
D.zones.forEach(function (z) { tabs.append(h('a', { href: '#' + z.id }, [z.label, ' ', h('span', { 'class': 'n' }, String(z.n))])); });
if (D.gaps.length) tabs.append(link('gaps', 'Not confirmed'));
window.addEventListener('hashchange', apply);
apply();
})();
`;
