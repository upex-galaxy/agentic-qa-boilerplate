/* eslint-disable no-undef, no-unused-vars, unused-imports/no-unused-vars -- throwaway fleet tools that read the deck page globals */
const { chromium } = require(process.env.PW || 'playwright')
;(async () => { const [f, n, o] = process.argv.slice(2); const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 390, height: 844 } }); await p.goto(`file://${f}`); await p.evaluate(n => go(n - 1, steps[n - 1] - 1), +n); await p.waitForTimeout(3500); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(1500); await p.screenshot({ path: o }); await b.close(); })();
