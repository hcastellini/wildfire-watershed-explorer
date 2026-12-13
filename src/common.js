// Shared page chrome (header, footer), the "i" dialog, number formatting and data paths.
import { INFO } from './info.js';
import { BEYOND_MGL, BEYOND_TEXT, beyondLevel } from './model/core.js';

export const DATA = new URL('data/', document.baseURI).href.replace(/\/$/, '');
export const USGS_DEBRIS = 'https://www.usgs.gov/programs/landslide-hazards/science/postfire-debris-flow-hazards';
export const WEPPCLOUD = 'https://wepp.cloud/weppcloud/';

const PAGES = [
  ['index.html', 'Story'],
  ['sandbox.html', 'Draw a fire'],
  ['learn.html', 'Learn'],
  ['about.html', 'About the research'],
  ['credits.html', 'Credits'],
];

export function chrome(current) {
  const header = document.createElement('header');
  header.className = 'site-header';
  header.innerHTML = `
    <a class="skip-link" href="#main">Skip to content</a>
    <a class="brand" href="index.html">Downstream <span>of a fire</span></a>
    <button class="btn btn-small nav-toggle" aria-expanded="false" aria-controls="site-nav">Menu</button>
    <nav class="site-nav" id="site-nav" aria-label="Main">
      ${PAGES.map(([href, label]) => `<a href="${href}"${href === current ? ' aria-current="page"' : ''}>${label}</a>`).join('')}
    </nav>`;
  document.body.prepend(header);
  const toggle = header.querySelector('.nav-toggle'), nav = header.querySelector('.site-nav');
  toggle.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(open));
  });
  const footer = document.createElement('footer');
  footer.className = 'site-footer';
  footer.innerHTML = `
    <p class="disclaimer">Educational estimates only. Not for emergency or water-management decisions.</p>
    <p>For real assessments after a fire, see the <a href="${USGS_DEBRIS}">USGS post-fire debris-flow hazard assessments</a>
    and <a href="${WEPPCLOUD}">WEPPcloud</a> for post-fire erosion modeling.</p>
    <p>Methods and every source: <a href="learn.html#methods">Learn</a> · Data and software: <a href="credits.html">Credits</a></p>`;
  document.body.append(footer);
  ensureDialog();
}

// ---- formatting ----
export function sig(v, n = 2) {
  if (!Number.isFinite(v)) return '–';
  if (v === 0) return '0';
  const a = Math.abs(v);
  const d = Math.floor(Math.log10(a));
  const p = Math.pow(10, d - n + 1);
  const r = Math.round(v / p) * p;
  const decimals = Math.max(0, -(d - n + 1));
  return r.toLocaleString('en-US', { minimumFractionDigits: decimals > 6 ? 6 : decimals, maximumFractionDigits: decimals > 6 ? 6 : decimals });
}

/** A low-to-high range as "a to b unit"; equal-looking ends collapse to "about a unit". */
export function range(pair, unit = '', n = 2) {
  const [a, b] = [Math.min(pair[0], pair[1]), Math.max(pair[0], pair[1])];
  const u = !unit ? '' : unit === '%' ? '%' : ` ${unit}`;
  // large values read better in millions: "4.2 to 4.5 million tonnes"
  if (a >= 1e6) {
    const ma = sig(a / 1e6, n), mb = sig(b / 1e6, n);
    return ma === mb ? `about ${ma} million${u}` : `${ma} to ${mb} million${u}`;
  }
  const sa = sig(a, n), sb = sig(b, n);
  return sa === sb ? `about ${sa}${u}` : `${sa} to ${sb}${u}`;
}

export const pct = (v, n = 0) => `${(v * 100).toFixed(n)}%`;

// Above this added sediment concentration the model is extrapolating far past anything measured in post-fire
// streams (the muddiest sample in the USGS post-fire network data is 21,700 mg/L, Gallinas Creek, 2023), so the
// app shows a label instead of a number. MODEL.md, "Where the model stops".
export { BEYOND_MGL, BEYOND_TEXT, beyondLevel };
/** A concentration range, or the "beyond" label. `ssc` decides (pass it when `pair` is turbidity). `mark` adds a footnote star. */
export function concRange(pair, unit = '', ssc = pair, mark = false) {
  const lvl = beyondLevel(ssc);
  if (lvl === 2) return `<span class="beyond">Beyond what this model can estimate</span>`;
  if (lvl === 1) {
    const u = !unit ? '' : ` ${unit}`;
    return `${sig(Math.min(pair[0], pair[1]))}${u} or more${mark ? '*' : ` (the high end is ${BEYOND_TEXT})`}`;
  }
  return range(pair, unit);
}

// Links shown on the About page and at the end of the story and sandbox. null: shown as "coming soon".
export const PREPRINT_URL = 'https://essopenarchive.org/doi/full/10.22541/essoar.15009901/v1'; // v1 predates the corrected numbers, so pages add "additions coming soon"
export const CONTACT_URL = 'https://www.linkedin.com/in/hugo-castellini/'; // also written into about.html
/** Closing line at the end of the story and the sandbox: link to the research and the preprint. */
export function researchLinks() {
  const pre = PREPRINT_URL ? `<a href="${PREPRINT_URL}" rel="noopener">Preprint</a> (additions coming soon)` : 'Preprint coming soon';
  return `<a href="about.html">More on this research</a> · ${pre}`;
}

export function levelRange(levels, names) {
  const [a, b] = [Math.min(...levels), Math.max(...levels)];
  const tag = (k) => `<span class="level level-${k}">${names[k]}</span>`;
  return a === b ? tag(a) : `${tag(a)} to ${tag(b)}`;
}

export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---- "i" dialog ----
let dlg;
function ensureDialog() {
  if (dlg) return;
  dlg = document.createElement('dialog');
  dlg.className = 'info';
  dlg.setAttribute('aria-labelledby', 'dlg-title');
  dlg.innerHTML = `<div class="dlg-head"><h2 id="dlg-title"></h2><button class="btn btn-small" data-close>Close</button></div><div class="dlg-body"></div>`;
  document.body.append(dlg);
  dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
}

export function openInfo(key, opener) {
  const it = INFO[key];
  if (!it) return;
  const extraId = `dlg-extra-${key}`;
  ensureDialog();
  dlg.querySelector('#dlg-title').textContent = it.title;
  const src = (it.sources || []).map((s) => `<li>${s.text}${s.tag ? ` <span class="tag ${s.tag === 'preliminary' ? 'prelim' : s.tag === 'assumption' ? 'assume' : ''}">${s.tag}</span>` : ''}</li>`).join('');
  dlg.querySelector('.dlg-body').innerHTML = `
    <h3>In plain words</h3><p>${it.plain}</p>
    ${it.equation ? `<h3>Equation</h3><code class="eq">${escapeHtml(it.equation)}</code>${it.terms ? `<p class="note">${it.terms}</p>` : ''}` : ''}
    ${src ? `<h3>Sources</h3><ul>${src}</ul>` : ''}
    ${it.limits ? `<h3>Limits</h3><ul>${it.limits.map((l) => `<li>${l}</li>`).join('')}</ul>` : ''}
    ${it.uncertainty ? `<h3>What drives the range</h3><p>${it.uncertainty}</p>` : ''}
    ${it.extra ? `<div id="${extraId}"></div>` : ''}
    <p class="note">Full details: <a href="learn.html#methods">methods on the Learn page</a>.</p>`;
  if (it.extra) it.extra().then((html) => { const el = document.getElementById(extraId); if (el && html) el.innerHTML = html; }).catch(() => {});
  dlg.returnFocusTo = opener || document.activeElement;
  dlg.showModal();
  dlg.addEventListener('close', () => dlg.returnFocusTo && dlg.returnFocusTo.focus(), { once: true });
}

export function infoButton(key, label) {
  return `<button class="icon-btn" data-info="${key}" aria-label="How this is estimated: ${escapeHtml(label)}" title="How this is estimated">i</button>`;
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-info]');
  if (b) openInfo(b.dataset.info, b);
});

export async function getJSON(path) {
  const r = await fetch(`${DATA}/${path}`);
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}
