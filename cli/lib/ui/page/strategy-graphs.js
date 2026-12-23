/* The git branching strategies as small, animated branch graphs, drawn next to the question that picks one.
   Data, not pictures: each strategy lists its branches (lanes), its commits (a column each), the links between them
   (a branch cut, a pull request, a promotion) and the path one change takes. `render` draws the SVG and the path;
   the colours, the motion and the reduced-motion rules live in engine.css (.gg*). Branch names are literal git
   names and stay untranslated; every word around them comes from the page string table (S.git*). */
window.STRATEGY_GRAPHS = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const COL = 44;
  const X0 = 124;
  const ROW = 46;
  const Y0 = 34;

  const c = (id, lane, col, o = {}) => ({ id, lane, col, ...o });
  const lane = (name, tone) => ({ name, tone });

  /* tone: prod (the released branch), int (an integration branch), env (an environment branch), rel (a release
     branch), work (a short-lived branch), hot (a hotfix). link kind: branch (a cut), pr (merged by a pull
     request), promote (a pull request that moves work up a level). `future` draws a link that has not happened. */
  const DATA = {
    'solo-main': {
      lanes: [lane('main', 'prod')],
      commits: [c('a', 'main', 0), c('b', 'main', 1), c('c', 'main', 2, { local: true }), c('d', 'main', 3, { local: true, push: true })],
      links: [],
      flow: [['Commit'], ['Push', 'main'], ['Checks']],
    },
    'github-flow': {
      lanes: [lane('main', 'prod'), lane('feature/login', 'work'), lane('feature/search', 'work')],
      commits: [
        c('m0', 'main', 0),
        c('f1', 'feature/login', 1),
        c('f2', 'feature/login', 2),
        c('m1', 'main', 4),
        c('s1', 'feature/search', 5),
        c('s2', 'feature/search', 6, { local: true }),
        c('s3', 'feature/search', 7, { local: true, push: true }),
        c('m2', 'main', 9),
      ],
      links: [['m0', 'f1', 'branch'], ['f2', 'm1', 'pr'], ['m1', 's1', 'branch'], ['s3', 'm2', 'pr', true]],
      flow: [['Commit'], ['Push', 'feature/x'], ['Pr', 'main'], ['Checks'], ['Review'], ['Merge', 'main']],
    },
    'trunk-based': {
      lanes: [lane('main', 'prod'), lane('short-lived', 'work')],
      commits: [
        c('m0', 'main', 0),
        c('m1', 'main', 1),
        c('t1', 'short-lived', 2),
        c('m2', 'main', 3),
        c('m3', 'main', 4),
        c('t2', 'short-lived', 5),
        c('m4', 'main', 6),
        c('t3', 'short-lived', 7, { local: true, push: true }),
        c('m5', 'main', 8),
      ],
      links: [['m1', 't1', 'branch'], ['t1', 'm2', 'pr'], ['m3', 't2', 'branch'], ['t2', 'm4', 'pr'], ['m4', 't3', 'branch'], ['t3', 'm5', 'pr', true]],
      flow: [['Commit'], ['Push', 'short-lived'], ['Pr', 'main'], ['Merge', 'main']],
    },
    'main-integration': {
      lanes: [lane('main', 'prod'), lane('staging', 'int'), lane('feature/x', 'work')],
      commits: [
        c('m0', 'main', 0),
        c('g0', 'staging', 0),
        c('f1', 'feature/x', 1),
        c('f2', 'feature/x', 2),
        c('g1', 'staging', 3),
        c('f3', 'feature/x', 4, { local: true, push: true }),
        c('g2', 'staging', 6),
        c('m1', 'main', 8, { tag: 'v1' }),
      ],
      links: [['g0', 'f1', 'branch'], ['f2', 'g1', 'pr'], ['g1', 'f3', 'branch'], ['f3', 'g2', 'pr', true], ['g2', 'm1', 'promote', true]],
      flow: [['Commit'], ['Push', 'feature/x'], ['Pr', 'staging'], ['Merge', 'staging'], ['Promote', 'main'], ['Release']],
    },
    'enterprise': {
      lanes: [lane('main', 'prod'), lane('release/1.2', 'rel'), lane('staging', 'int'), lane('feature/x', 'work'), lane('hotfix/y', 'hot')],
      commits: [
        c('m0', 'main', 0),
        c('g0', 'staging', 0),
        c('f1', 'feature/x', 1),
        c('f2', 'feature/x', 2),
        c('g1', 'staging', 3),
        c('r1', 'release/1.2', 4),
        c('m1', 'main', 6, { tag: 'v1.2' }),
        c('h1', 'hotfix/y', 7),
        c('m2', 'main', 8, { tag: 'v1.2.1' }),
        c('g2', 'staging', 9),
      ],
      links: [['g0', 'f1', 'branch'], ['f2', 'g1', 'pr'], ['g1', 'r1', 'branch'], ['r1', 'm1', 'pr'], ['m1', 'h1', 'branch'], ['h1', 'm2', 'pr'], ['m2', 'g2', 'promote']],
      flow: [['Commit'], ['Push', 'feature/x'], ['Pr', 'staging'], ['Cut', 'release/1.2'], ['Pr', 'main'], ['Release'], ['Hotfix', 'main']],
    },
    'gitflow': {
      lanes: [lane('main', 'prod'), lane('release/1.0', 'rel'), lane('develop', 'int'), lane('feature/x', 'work')],
      commits: [
        c('m0', 'main', 0),
        c('d0', 'develop', 0),
        c('f1', 'feature/x', 1),
        c('f2', 'feature/x', 2),
        c('d1', 'develop', 3),
        c('d2', 'develop', 4),
        c('r1', 'release/1.0', 5),
        c('m1', 'main', 7, { tag: 'v1.0' }),
        c('d3', 'develop', 8),
      ],
      links: [['d0', 'f1', 'branch'], ['f2', 'd1', 'pr'], ['d2', 'r1', 'branch'], ['r1', 'm1', 'pr'], ['r1', 'd3', 'promote']],
      flow: [['Commit'], ['Push', 'feature/x'], ['Pr', 'develop'], ['Cut', 'release/1.0'], ['Merge', 'main'], ['Release'], ['BackMerge', 'develop']],
    },
    'gitlab-flow': {
      lanes: [lane('feature/x', 'work'), lane('main', 'int'), lane('pre-production', 'env'), lane('production', 'prod')],
      commits: [
        c('f1', 'feature/x', 0),
        c('f2', 'feature/x', 1),
        c('m1', 'main', 2),
        c('m2', 'main', 3),
        c('p1', 'pre-production', 4),
        c('r1', 'production', 6, { tag: 'v1' }),
      ],
      links: [['f2', 'm1', 'pr'], ['m2', 'p1', 'promote'], ['p1', 'r1', 'promote']],
      flow: [['Commit'], ['Push', 'feature/x'], ['Pr', 'main'], ['Merge', 'main'], ['Promote', 'pre-production'], ['Promote', 'production']],
    },
    'sdet': {
      lanes: [lane('main', 'prod'), lane('test/cart-suite', 'rel'), lane('test/add-item', 'work'), lane('test/remove-item', 'work')],
      commits: [
        c('m0', 'main', 0),
        c('s0', 'test/cart-suite', 1),
        c('a1', 'test/add-item', 2),
        c('a2', 'test/add-item', 3),
        c('s1', 'test/cart-suite', 4),
        c('r1', 'test/remove-item', 5),
        c('r2', 'test/remove-item', 6, { local: true, push: true }),
        c('s2', 'test/cart-suite', 7),
        c('m1', 'main', 9),
      ],
      links: [['m0', 's0', 'branch'], ['s0', 'a1', 'branch'], ['a2', 's1', 'pr'], ['s1', 'r1', 'branch'], ['r2', 's2', 'pr', true], ['s2', 'm1', 'promote', true]],
      flow: [['Commit'], ['Push', 'test/add-item'], ['Pr', 'test/cart-suite'], ['Merge', 'test/cart-suite'], ['Pr', 'main'], ['Merge', 'main']],
    },
  };

  const svg = (tag, attrs = {}, ...kids) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) { el.setAttribute(k, String(v)); }
    for (const kid of kids) { if (kid != null) { el.append(kid); } }
    return el;
  };

  function draw(strategy) {
    const laneY = new Map(strategy.lanes.map((l, i) => [l.name, Y0 + i * ROW]));
    const commits = new Map(strategy.commits.map(k => [k.id, k]));
    const cols = Math.max(...strategy.commits.map(k => k.col));
    const width = X0 + cols * COL + 40;
    const height = Y0 + (strategy.lanes.length - 1) * ROW + 38;
    const at = k => [X0 + k.col * COL, laneY.get(k.lane)];
    const root = svg('svg', { 'class': 'gg-svg', 'viewBox': `0 0 ${width} ${height}`, 'focusable': 'false', 'aria-hidden': 'true' });

    const laneLayer = svg('g', { class: 'gg-lanes' });
    strategy.lanes.forEach((l, i) => {
      const own = strategy.commits.filter(k => k.lane === l.name).map(k => k.col);
      const y = laneY.get(l.name);
      const x1 = X0 + Math.min(...own) * COL;
      const x2 = X0 + Math.max(...own) * COL;
      const g = svg('g', { class: `gg-lane tone-${l.tone}` });
      g.append(svg('text', { x: 6, y: y + 4, class: 'gg-lane-name' }, document.createTextNode(l.name)));
      const line = svg('path', { d: `M${x1} ${y}H${x2}`, pathLength: 1, class: 'gg-line' });
      line.style.setProperty('--d', `${0.05 + i * 0.08}s`);
      g.append(line);
      laneLayer.append(g);
    });
    root.append(laneLayer);

    const linkLayer = svg('g', { class: 'gg-links' });
    const badgeLayer = svg('g', { class: 'gg-badges' });
    strategy.links.forEach(([from, to, kind, future], i) => {
      const [xa, ya] = at(commits.get(from));
      const [xb, yb] = at(commits.get(to));
      const mid = (xa + xb) / 2;
      const path = svg('path', { d: `M${xa} ${ya}C${mid} ${ya} ${mid} ${yb} ${xb} ${yb}`, pathLength: 1, class: `gg-link kind-${kind}${future ? ' future' : ''}` });
      const delay = 0.3 + commits.get(to).col * 0.1;
      path.style.setProperty('--d', `${delay}s`);
      linkLayer.append(path);
      if (kind !== 'branch') {
        const badge = svg('g', { class: `gg-pr${future ? ' future' : ''}` }, svg('rect', { width: 26, height: 16, rx: 5 }), svg('text', { x: 13, y: 12 }, document.createTextNode('PR')));
        badge.style.setProperty('--d', `${delay + 0.25 + i * 0.02}s`);
        badgeLayer.append(svg('g', { transform: `translate(${mid - 13} ${(ya + yb) / 2 - 8})` }, badge));
      }
    });
    root.append(linkLayer);

    const dotLayer = svg('g', { class: 'gg-commits' });
    for (const k of strategy.commits) {
      const [x, y] = at(k);
      const tone = strategy.lanes.find(l => l.name === k.lane).tone;
      const g = svg('g', { class: `gg-commit tone-${tone}${k.local ? ' local' : ' remote'}` });
      g.style.setProperty('--d', `${0.2 + k.col * 0.1}s`);
      g.append(svg('circle', { cx: x, cy: y, r: 7 }));
      if (k.tag) {
        g.append(svg('path', { d: `M${x} ${y - 21}l5 5-5 5-5-5z`, class: 'gg-tag' }), svg('text', { x, y: y - 25, class: 'gg-tag-name' }, document.createTextNode(k.tag)));
      }
      if (k.push) { g.append(svg('text', { x, y: y - 14, class: 'gg-push' }, document.createTextNode('push ↑'))); }
      dotLayer.append(g);
    }
    root.append(badgeLayer, dotLayer);
    return root;
  }

  function legend(strategy, S, h) {
    const swatch = (shape, label) => h('span', { class: 'gg-key' }, svg('svg', { 'viewBox': '0 0 22 16', 'class': 'gg-key-i', 'aria-hidden': 'true' }, shape), label);
    const dot = local => svg('circle', { cx: 11, cy: 8, r: 6, class: `gg-key-dot${local ? ' local' : ''}` });
    const pr = svg('g', { class: 'gg-pr' }, svg('rect', { x: 1, y: 1, width: 20, height: 14, rx: 4 }), svg('text', { x: 11, y: 11.5 }, document.createTextNode('PR')));
    const items = [swatch(dot(false), S.gitLegendRemote), swatch(dot(true), S.gitLegendLocal), swatch(pr, S.gitLegendPr)];
    if (strategy.commits.some(k => k.tag)) { items.push(swatch(svg('path', { d: 'M11 2l5 6-5 6-5-6z', class: 'gg-tag' }), S.gitLegendTag)); }
    return h('div', { class: 'gg-legend' }, items);
  }

  /* The panel for one strategy: the graph, its legend and the path a change takes, plus the sentence a screen reader
     hears when the selection changes. `name` is the option label. */
  function render(slug, name, { h, S, fill }) {
    const strategy = DATA[slug];
    if (!strategy) { return null; }
    const steps = strategy.flow.map(([key, target]) => `${S[`gitStep${key}`]}${target ? ` → ${target}` : ''}`);
    const graph = draw(strategy);
    const flow = h('ol', { 'class': 'gg-flow', 'aria-label': S.gitFlowHeading }, strategy.flow.map(([key, target], i) => {
      const li = h('li', {}, h('span', { 'class': 'n', 'aria-hidden': 'true' }, String(i + 1)), h('span', {}, S[`gitStep${key}`], target ? [' → ', h('code', {}, target)] : null));
      li.style.setProperty('--d', `${0.4 + i * 0.12}s`);
      return li;
    }));
    const title = fill(S.gitPreviewTitle, { name });
    const el = h('div', { class: 'gg' }, h('div', { class: 'gg-head' }, h('b', {}, title)), h('div', { class: 'gg-frame' }, graph), legend(strategy, S, h), h('div', { class: 'gg-flow-head' }, S.gitFlowHeading), flow);
    return { el, summary: `${title}. ${steps.join(', ')}.` };
  }

  return { render, has: slug => Object.hasOwn(DATA, slug), slugs: Object.keys(DATA), data: DATA };
})();
