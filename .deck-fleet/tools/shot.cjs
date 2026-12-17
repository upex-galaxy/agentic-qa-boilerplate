/* eslint-disable no-undef, no-unused-vars, unused-imports/no-unused-vars -- throwaway fleet tools that read the deck page globals */
const { chromium } = require(process.env.PW || 'playwright')
;(async () => { const [f, n, s, w, h, o] = process.argv.slice(2); const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: +w, height: +h }, reducedMotion: 'reduce' }); await p.goto(`file://${f}`); await p.evaluate(([n, s]) => go(n, s), [+n, +s]); await p.waitForTimeout(300); await p.screenshot({ path: o }); await b.close(); })();
