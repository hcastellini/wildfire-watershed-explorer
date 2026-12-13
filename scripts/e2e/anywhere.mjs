// Browser check for "Pick a spot": build a watershed from public data in the browser, load a real fire, print results.
// Run with the dev server up:  node scripts/e2e/anywhere.mjs [baseURL] [lon] [lat] [fireName] [screenshot.png]
// Default: the Gallinas Creek gauge, to compare with the showcase watershed built by the Python pipeline.
import { chromium } from 'playwright';

const [BASE = 'http://localhost:5173/', LON = '-105.3188', LAT = '35.6520', FIRE = '', SHOT] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { const t = m.text(); if (m.type() === 'error') errors.push(t); if (t.startsWith('[wwe]')) console.log(t); });
const t0 = Date.now();
await page.goto(`${BASE}sandbox.html#ws=custom&lon=${LON}&lat=${LAT}`, { waitUntil: 'load' });
let last = '';
for (;;) {
  const s = await page.$eval('#status', (e) => e.textContent.trim());
  if (s !== last) { console.log(`${((Date.now() - t0) / 1000).toFixed(0)} s: ${s}`); last = s; }
  if (s.startsWith('Ready') || /did not work|outside|drains|soil survey|erosivity/.test(s)) break;
  if (Date.now() - t0 > 240000) { console.log('timed out'); break; }
  await page.waitForTimeout(500);
}
console.log('note:', await page.$eval('#ws-note', (e) => e.textContent.trim()));
const opts = await page.$$eval('#real-fire option', (os) => os.map((o) => [o.value, o.textContent]));
const pick = opts.find(([v, t]) => v && (!FIRE || t.toLowerCase().includes(FIRE.toLowerCase())));
if (pick) {
  console.log('loading fire:', pick[1]);
  await page.selectOption('#real-fire', pick[0]);
  await page.waitForFunction(() => /Results updated|No burnable/.test(document.querySelector('#status').textContent), null, { timeout: 120000 }).catch(() => console.log('fire timed out'));
  await page.waitForTimeout(800);
  const cards = await page.$$eval('#cards .card', (cs) => cs.map((c) => `${c.querySelector('h3')?.textContent}: ${(c.querySelector('.big')?.textContent || '').trim()} | ${(c.querySelector('.sub')?.textContent || '').trim().slice(0, 140)}`));
  cards.forEach((c) => console.log('  ' + c));
}
if (SHOT) await page.screenshot({ path: SHOT });
if (errors.length) console.log('page errors:', errors.slice(0, 6));
await browser.close();
process.exit(errors.length ? 1 : 0);
