import { fileURLToPath } from 'node:url';
// After `vite build`: copy MODEL.md into dist/, write sitemap.xml, and write third-party-licenses.txt for every bundled package.
import { readFileSync, writeFileSync, copyFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url)); // decoded, so paths with spaces work
copyFileSync(join(root, 'MODEL.md'), join(root, 'dist', 'MODEL.md'));

// sitemap for search engines (submit it in Google Search Console); the address matches the canonical links in the pages
const SITE = 'https://hcastellini.github.io/wildfire-watershed-explorer/';
const today = new Date().toISOString().slice(0, 10);
const pages = ['', 'sandbox.html', 'learn.html', 'about.html', 'credits.html'];
writeFileSync(join(root, 'dist', 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map((p) => `  <url><loc>${SITE}${p}</loc><lastmod>${today}</lastmod></url>`).join('\n')}
</urlset>
`);

const pkg = JSON.parse(readFileSync(join(root, 'package.json')));
const seen = new Map();
function visit(name, from) {
  let dir = join(from, 'node_modules', name);
  if (!existsSync(dir)) dir = join(root, 'node_modules', name);
  if (!existsSync(join(dir, 'package.json')) || seen.has(name)) return;
  const p = JSON.parse(readFileSync(join(dir, 'package.json')));
  const lf = readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f));
  seen.set(name, { version: p.version, license: typeof p.license === 'string' ? p.license : JSON.stringify(p.license), text: lf ? readFileSync(join(dir, lf), 'utf8') : '(no license file in package; see package.json)' });
  for (const d of Object.keys(p.dependencies || {})) visit(d, dir);
}
for (const d of Object.keys(pkg.dependencies)) visit(d, root);
const out = [...seen.entries()].sort().map(([n, v]) => `==== ${n}@${v.version} (${v.license}) ====\n\n${v.text.trim()}\n`).join('\n');
writeFileSync(join(root, 'dist', 'third-party-licenses.txt'), `Third-party software bundled in this site\n\n${out}`);
console.log(`postbuild: MODEL.md copied, ${seen.size} licenses written`);
