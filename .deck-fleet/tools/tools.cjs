/* eslint-disable no-undef, no-unused-vars, unused-imports/no-unused-vars -- throwaway fleet tools that read the deck page globals */
const { chromium } = require(process.env.PW || 'playwright')
;(async () => {
  const b = await chromium.launch(); for (const f of process.argv.slice(2)) {
    const p = await b.newPage(); await p.goto(`file://${f}`);
    console.log(f.split('/').slice(-2).join('/'), JSON.stringify(await p.evaluate(() => slides.map((s, i) => `${i}:${s.kind}${s.meta ? `[${s.meta[0]}]` : ''}${s.cargo ? `{${s.cargo}}` : ''}`).join(' '))));
  }
  await b.close();
})();
