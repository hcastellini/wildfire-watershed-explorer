// Makes the share image (public/share.jpg, 1200 x 630, shown when the link is posted) and the home-screen icon
// (public/apple-touch-icon.png). Run with the dev server up:  node scripts/make-images.mjs [baseURL]
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.argv[2] || 'http://localhost:5173/';
const pub = (f) => fileURLToPath(new URL(`../public/${f}`, import.meta.url));
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

// 1. the map: Cameron Peak Fire on the Cache la Poudre, burn severity shown
const page = await browser.newPage({ viewport: { width: 1180, height: 760 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
await page.goto(`${BASE}sandbox.html#ws=poudre`, { waitUntil: 'load' });
await page.waitForFunction(() => /Ready/.test(document.querySelector('#status').textContent), null, { timeout: 120000 });
const fire = await page.$$eval('#real-fire option', (os) => os.find((o) => /Cameron/.test(o.textContent)).value);
await page.selectOption('#real-fire', fire);
await page.waitForFunction(() => /Results updated/.test(document.querySelector('#status').textContent), null, { timeout: 120000 });
await page.waitForTimeout(2500);
await page.addStyleTag({ content: '.map-legend, .layers-btn, .layers-panel, .map-banner, .maplibregl-ctrl-top-right, .maplibregl-ctrl-bottom-right .maplibregl-ctrl-group, .maplibregl-ctrl-scale { display: none !important; }' });
await page.waitForTimeout(300);
const map = await (await page.$('.sandbox-map')).screenshot({ type: 'jpeg', quality: 88 });
await page.close();

// 2. the card
const flame = readFileSync(pub('favicon.svg'), 'utf8');
const card = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await card.setContent(`<!doctype html><html><head><style>
  body { margin: 0; width: 1200px; height: 630px; display: grid; grid-template-columns: 560px 640px; font-family: -apple-system, system-ui, "Helvetica Neue", Arial, sans-serif; }
  .text { color: #fff; padding: 56px 48px; display: flex; flex-direction: column; justify-content: space-between;
    background: radial-gradient(120% 80% at 20% 110%, rgba(185, 65, 14, 0.55), transparent 60%), #1d232a; }
  .brand { display: flex; align-items: center; gap: 12px; font-size: 28px; font-weight: 700; }
  .brand svg { width: 40px; height: 40px; }
  .brand span { color: #f08a4b; }
  h1 { font-size: 54px; line-height: 1.08; letter-spacing: -0.02em; margin: 0; }
  p { font-size: 25px; line-height: 1.35; color: #d5dade; margin: 0; }
  .map { background: url(data:image/jpeg;base64,${map.toString('base64')}) center / cover; }
</style></head><body>
  <div class="text">
    <div class="brand">${flame}<div>Downstream <span>of a fire</span></div></div>
    <h1>What happens downstream when a watershed burns?</h1>
    <p>Draw a wildfire on any stream in the western US.</p>
  </div>
  <div class="map"></div>
</body></html>`);
await card.screenshot({ path: pub('share.jpg'), type: 'jpeg', quality: 86 });

// 3. home-screen icon
await card.setViewportSize({ width: 180, height: 180 });
await card.setContent(`<body style="margin:0;width:180px;height:180px;display:grid;place-items:center;background:#fbfaf7">${flame.replace('<svg ', '<svg width="128" height="128" ')}</body>`);
await card.screenshot({ path: pub('apple-touch-icon.png') });
await browser.close();
console.log('wrote public/share.jpg and public/apple-touch-icon.png');
