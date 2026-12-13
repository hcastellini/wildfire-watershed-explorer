// Browser check: load a real fire in the sandbox and step the years slider out to 20.
// Run with the dev server up:  node scripts/e2e/sandbox-years.mjs [baseURL] [screenshotDir]
import { chromium } from 'playwright';

const BASE = process.argv[2] || 'http://localhost:5173/';
const SHOTS = process.argv[3];
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(BASE + 'sandbox.html', { waitUntil: 'load' });
await page.waitForFunction(() => document.querySelectorAll('#real-fire option').length > 1, null, { timeout: 60000 });
const fire = await page.$eval('#real-fire option:nth-child(2)', (o) => o.value);
await page.selectOption('#real-fire', fire);
await page.waitForSelector('#cards .card', { timeout: 60000 });
let bad = 0;
for (const y of [0, 1, 2, 3, 5, 8, 12, 16, 20]) {
  await page.$eval('#years', (el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, y);
  await page.waitForFunction((v) => document.querySelector('#years-out').textContent.startsWith(String(v)), y);
  await page.waitForTimeout(900);
  const txt = await page.$$eval('#cards .card', (cs) => cs.map((c) => c.querySelector('h3, h2')?.textContent + ': ' + (c.querySelector('.big')?.textContent || '').trim()));
  const chart = await page.$('#rec-chart svg');
  console.log(`year ${y}:`, txt.join(' | '), chart ? '' : '(no recovery chart)');
  if (!chart) bad++;
  if (SHOTS && (y === 3 || y === 20)) await page.screenshot({ path: `${SHOTS}/sandbox-y${y}.png` });
}
if (errors.length) { console.log('page errors:', errors.slice(0, 5)); bad++; }
await browser.close();
process.exit(bad ? 1 : 0);
