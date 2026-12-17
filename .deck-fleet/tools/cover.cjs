/* eslint-disable no-undef, no-unused-vars, unused-imports/no-unused-vars -- throwaway fleet tools that read the deck page globals */
const { chromium } = require(process.env.PW || 'playwright'); const fs = require('node:fs')
;

(async () => {
  const b = await chromium.launch(); const [nf, of] = process.argv.slice(2); const p = await b.newPage(); await p.goto(`file://${nf}`);
  const old = fs.readFileSync(of, 'utf8');
  console.log(JSON.stringify(await p.evaluate((old) => {
    const clean = s => s.replace(/\s/g, '').replace(/\d+(de|of)\d+/gi, ''); const docs = [...document.querySelectorAll('template')].map(t => clean(t.content.textContent)).join('|');
    const secs = [...new DOMParser().parseFromString(old, 'text/html').querySelectorAll('section')]; const miss = [];
    for (const [i, s] of secs.entries()) { for (const el of s.querySelectorAll('p,li,td,th,h2,h3,pre,code')) { const t = clean(el.textContent); if (t.length > 12 && !docs.includes(t)) { miss.push(`${i}:${el.textContent.trim().slice(0, 70)}`); } } }
    return { sections: secs.length, templates: document.querySelectorAll('template').length, missing: miss.length, sample: miss.slice(0, 40) };
  }, old))); await b.close();
})();
