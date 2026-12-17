/* eslint-disable no-undef, no-unused-vars, unused-imports/no-unused-vars -- throwaway fleet tools that read the deck page globals */
const { chromium } = require(process.env.PW || 'playwright');
const [es, en] = process.argv.slice(2)
;(async () => {
  const b = await chromium.launch();
  const out = {};
  try {
    for (const [lang, file] of [['es', es], ['en', en]]) {
      const p = await b.newPage({ offline: true, reducedMotion: 'reduce' }); const errors = [];
      p.on('pageerror', e => errors.push(`pageerror ${e.message}`)); p.on('console', (m) => { if (m.type() === 'error') { errors.push(`console ${m.text()}`); } });
      p.on('request', (r) => { if (!/^(?:file|data|blob):/.test(r.url())) { errors.push(`net ${r.url()}`); } });
      await p.goto(`file://${file}`);
      const shape = await p.evaluate(() => ({ n: slides.length, phases: (typeof phases !== 'undefined' ? phases.map(x => x.id || x.key || x.name) : null), kinds: slides.map(s => s.kind) }));
      const res = {};
      for (const [w, h] of [[1440, 900], [768, 1024], [390, 844]]) {
        for (const light of [false, true]) {
          await p.setViewportSize({ width: w, height: h });
          res[w + (light ? 'L' : 'D')] = await p.evaluate((light) => {
            document.body.classList.toggle('light', light);
            const ratios = []; const fonts = []; const probs = []; const steps_ = steps;
            for (const [n, s] of slides.entries()) {
              const steps = steps_[n];
              for (let st = 0; st < Math.max(1, steps); st++) {
                try { go(n, st); }
                catch (e) { probs.push([n, st, `go ${e.message}`]); continue; }
                if (document.documentElement.scrollWidth > innerWidth + 1) { probs.push([n, st, 'hscroll']); }
                const pane = document.querySelector('.pane');
                if (pane && st === Math.max(1, steps) - 1) {
                  ratios.push([n, +(pane.offsetWidth * pane.offsetHeight / (innerWidth * innerHeight)).toFixed(2)]);
                  for (const e of pane.querySelectorAll('*')) { if (e.offsetWidth && [...e.childNodes].some(c => c.nodeType === 3 && c.textContent.trim())) { fonts.push(Number.parseFloat(getComputedStyle(e).fontSize)); } }
                }
                for (const e of document.querySelectorAll('main *')) { if (e.offsetWidth && e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX === 'visible' && !e.closest('pre,code')) { probs.push([n, st, `clip ${e.className} ${(e.textContent || '').trim().slice(0, 30)}`]); } }
              }
            }
            const a = ratios.map(r => r[1]).sort((x, y) => x - y);
            return { panes: a.length, minArea: a[0], medArea: a[a.length >> 1], small: ratios.filter(r => r[1] < 0.5).map(r => r[0]).slice(0, 12), minFont: Math.min(...fonts), probs: probs.slice(0, 15), nprobs: probs.length };
          }, light);
        }
      }
      out[lang] = { shape, errors: [...new Set(errors)].slice(0, 10), res };
      await p.close();
    }
    const s = out.es.shape; const t = out.en.shape;
    out.parity = { n: [s.n, t.n], kinds: JSON.stringify(s.kinds) === JSON.stringify(t.kinds), phases: JSON.stringify(s.phases) === JSON.stringify(t.phases) };
    delete out.es.shape.kinds; delete out.en.shape.kinds;
    console.log(JSON.stringify(out, null, 1));
  }
  finally { await b.close(); }
})();
