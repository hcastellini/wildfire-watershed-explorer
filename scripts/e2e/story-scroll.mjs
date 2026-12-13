// Browser check: the story map must frame each step the same way whether you scroll down to it or back up.
// Run with the dev server up (npm run dev):  node scripts/e2e/story-scroll.mjs [baseURL]
import { chromium, webkit } from 'playwright';

const BASE = process.argv[2] || 'http://localhost:5173/';
const ORDER = ['fire', 'storm', 'downstream', 'plant', 'fish', 'recovery', 'fish', 'plant', 'downstream', 'storm', 'fire'];
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844, isMobile: true, hasTouch: true } };

async function settle(page) {
  await page.waitForTimeout(300);
  await page.waitForFunction(() => window.__map && !window.__map.isMoving(), null, { timeout: 15000 });
  await page.waitForTimeout(200);
}

let bad = 0;
const ONLY = process.env.BROWSERS ? process.env.BROWSERS.split(',') : null;
for (const [bname, type, opts] of [['chrome', chromium, { channel: 'chrome', args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }], ['webkit', webkit, {}]]) {
  if (ONLY && !ONLY.includes(bname)) continue;
  const browser = await type.launch(opts);
  for (const [sname, size] of Object.entries(SIZES)) {
    const { width, height, ...rest } = size;
    // reduced motion makes camera moves instant, so the check is fast; framing does not depend on it
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce', ...rest });
    await page.goto(BASE, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__map && window.__map.getLayer('flow-dash'), null, { timeout: 30000 });
    const seen = {};
    for (const step of ORDER) {
      await page.evaluate((s) => {
        const r = document.querySelector(`[data-step=${s}] .step-card`).getBoundingClientRect();
        window.scrollTo({ top: r.top + window.scrollY - window.innerHeight * 0.3, behavior: 'instant' });
      }, step);
      await settle(page);
      const cam = await page.evaluate(() => {
        const m = window.__map, c = m.getCenter();
        return { lng: +c.lng.toFixed(4), lat: +c.lat.toFixed(4), zoom: +m.getZoom().toFixed(2) };
      });
      if (process.env.VERBOSE) console.log(bname, sname, step, JSON.stringify(cam));
      if (seen[step]) {
        const a = seen[step];
        const same = Math.abs(a.lng - cam.lng) < 0.002 && Math.abs(a.lat - cam.lat) < 0.002 && Math.abs(a.zoom - cam.zoom) < 0.05;
        if (!same) bad++;
        console.log(`${bname} ${sname} ${step.padEnd(10)} down ${JSON.stringify(a)}  up ${JSON.stringify(cam)}  ${same ? 'same' : 'DIFFERENT'}`);
      } else seen[step] = cam;
    }
    await page.close();
  }
  await browser.close();
}
console.log(bad ? `${bad} step(s) framed differently on the way back up` : 'every step framed the same both ways');
process.exit(bad ? 1 : 0);
