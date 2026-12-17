/* eslint-disable no-undef, no-unused-vars, unused-imports/no-unused-vars -- throwaway fleet tools that read the deck page globals */
const { chromium } = require(process.env.PW || 'playwright')
;(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1440, height: 900 } }); await p.goto(`file://${process.argv[2]}`);
  const r = []; const n = await p.evaluate(() => slides.length);
  for (let i = 4; i < n; i++) {
    const ok = await p.evaluate((i) => { const a = slides[i - 1]; const c = slides[i]; return !!(a.words && c.words); }, i); if (!ok) { continue; }
    await p.evaluate(i => go(i - 1, steps[i - 1] - 1), i); await p.waitForTimeout(3500); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(50);
    r.push(`${i}:${await p.evaluate(() => { const s = document.querySelector('.bridge'); return s ? s.textContent.replace(/\s+/g, ' ') : (`${document.querySelector('.titlebar strong')?.textContent} same`); })}`);
  }
  console.log(r.join('\n')); await b.close();
})();
