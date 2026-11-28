// Inlines the esbuild bundle into index.html -> single self-contained HTML.
// Usage: node tools/build-inline.mjs <index.html> <bundle.js> <out.html>
import { readFile, writeFile } from 'node:fs/promises';

const [htmlPath, bundlePath, outPath] = process.argv.slice(2);
let html = await readFile(htmlPath, 'utf8');
let js = await readFile(bundlePath, 'utf8');

// "</script" inside the code would end the inline script element
js = js.replace(/<\/(script)/gi, '<\\/$1');

const tag = /<script type="module" src="src\/app\.js"><\/script>/;
if (!tag.test(html)) throw new Error('module script tag for src/app.js not found in index.html');
const stamp = new Date().toISOString().slice(0, 10);
html = html.replace(tag, () => `<script>/* knp-player build ${stamp} */\n${js}\n</script>`);

// sanity: nothing may be loaded from local files anymore
const leftovers = html.match(/<(script|link)[^>]+(src|href)="(?!https?:|data:)[^"]+"/gi);
if (leftovers) throw new Error(`external references left: ${leftovers.join(', ')}`);
if (/\bimport\s*\(\s*["'`]\./.test(js)) throw new Error('unbundled dynamic import left in bundle');

await writeFile(outPath, html);
console.log(`${outPath}: ${(Buffer.byteLength(html) / 1024).toFixed(0)} KiB`);
