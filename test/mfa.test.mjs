// Test for the MFA reader: detailed summary of pong.mfa, then a sweep over
// every .mfa under the corpus ($KNP_KORPUS, default /k/sp/SPGames_knp).
//
// Run: node test/mfa.test.mjs [--verbose]

import { KORPUS } from './korpus.mjs';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseMfa, decodeImageRGBA } from '../src/format/mfa.js';

const GAMES_DIR = KORPUS;
const VERBOSE = process.argv.includes('--verbose');

function findMfas(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      for (const f of readdirSync(p)) {
        if (f.toLowerCase().endsWith('.mfa')) out.push(join(p, f));
      }
    }
  }
  return out.sort();
}

function summarize(mfa) {
  console.log(`  name:        ${JSON.stringify(mfa.name)}`);
  console.log(`  author:      ${JSON.stringify(mfa.author)}`);
  console.log(`  build:       ${mfa.buildVersion} (mfa v${mfa.mfaVersion}.${mfa.mfaSubversion}, product ${mfa.product})`);
  console.log(`  window:      ${mfa.windowWidth}x${mfa.windowHeight}, gfxMode ${mfa.graphicsMode}, fps ${mfa.frameRate}`);
  console.log(`  border:      rgb(${mfa.borderColor.r},${mfa.borderColor.g},${mfa.borderColor.b})`);
  console.log(`  banks:       ${mfa.images.size} images, ${mfa.icons.size} icons, ${mfa.sounds.length} sounds, ${mfa.music.length} music, ${mfa.fonts.length} fonts`);
  console.log(`  globals:     ${mfa.globalValues.length} values, ${mfa.globalStrings.length} strings, ${mfa.globalEvents.length}b global events`);
  console.log(`  extensions:  ${mfa.extensions.map(e => e.name).join(', ') || '(none)'}`);
  console.log(`  frames:      ${mfa.frames.length}`);
  for (const f of mfa.frames) {
    if (f.error) {
      console.log(`    [FRAME ERROR] ${f.error}`);
      continue;
    }
    const ev = f.events?.error ? `events ERROR: ${f.events.error}`
      : `${f.events?.groups.length ?? 0} event groups`;
    console.log(`    "${f.name}" ${f.width}x${f.height} bg rgb(${f.background.r},${f.background.g},${f.background.b})` +
      ` | ${f.items.length} items, ${f.instances.length} instances, ${f.layers.length} layers, ${ev}` +
      (f.itemsError ? ` | itemsError: ${f.itemsError}` : ''));
    if (VERBOSE) {
      for (const it of f.items) {
        const extra = it.animations ? ` anims=${it.animations.length}` : '';
        console.log(`      item ${it.handle} type=${it.objectType} "${it.name}"${extra}`);
      }
    }
  }
  // image decode sample
  let decoded = 0, undecodable = 0;
  for (const img of mfa.images.values()) {
    if (decodeImageRGBA(img, mfa.imageBankInfo.palette)) decoded++; else undecodable++;
  }
  console.log(`  img decode:  ${decoded} ok, ${undecodable} unsupported/short`);
}

// ---- 1. Detailed single-file test -----------------------------------------
const pongPath = join(GAMES_DIR, 'South Pong', 'pong.mfa');
console.log(`=== ${pongPath} ===`);
const pong = parseMfa(readFileSync(pongPath));
summarize(pong);

// sanity assertions on pong
function assert(cond, msg) {
  if (!cond) { console.error(`ASSERT FAILED: ${msg}`); process.exitCode = 1; }
}
assert(pong.name.length > 0, 'app name non-empty');
assert(pong.frames.length > 0, 'has frames');
assert(pong.frames.every(f => !f.error), 'no frame errors in pong');
assert(pong.frames.every(f => f.width > 0 && f.width <= 16384 && f.height > 0 && f.height <= 16384),
  'plausible frame sizes');
assert(pong.images.size > 0, 'has images');
assert([...pong.images.values()].every(i => i.width > 0 && i.height > 0), 'plausible image sizes');

// ---- 2. Sweep --------------------------------------------------------------
console.log('\n=== Sweep ===');
const files = findMfas(GAMES_DIR);
let ok = 0, failed = 0, softIssues = 0;
const failures = [];
const issues = [];

for (const file of files) {
  const rel = file.slice(GAMES_DIR.length + 1);
  let mfa;
  try {
    mfa = parseMfa(readFileSync(file));
  } catch (e) {
    failed++;
    failures.push([rel, String(e.message || e)]);
    console.log(`FAIL  ${rel}: ${e.message || e}`);
    continue;
  }
  const frameErrs = mfa.frames.filter(f => f.error).length;
  const itemErrs = mfa.frames.filter(f => f.itemsError).length;
  const eventErrs = mfa.frames.filter(f => f.events && f.events.error).length;
  const totalItems = mfa.frames.reduce((n, f) => n + (f.items?.length || 0), 0);
  const totalInst = mfa.frames.reduce((n, f) => n + (f.instances?.length || 0), 0);
  const totalGroups = mfa.frames.reduce((n, f) => n + (f.events?.groups?.length || 0), 0);
  const plausible = mfa.frames.length > 0 &&
    mfa.frames.every(f => f.error || (f.width > 0 && f.width <= 16384 && f.height > 0 && f.height <= 16384));

  const tag = frameErrs || itemErrs || eventErrs || !plausible ? 'WARN' : 'ok  ';
  if (tag === 'WARN') {
    softIssues++;
    issues.push([rel, `frameErrs=${frameErrs} itemErrs=${itemErrs} eventErrs=${eventErrs}`,
      mfa.frames.filter(f => f.itemsError).map(f => f.itemsError).slice(0, 2).join(' | ') ||
      mfa.frames.filter(f => f.error).map(f => f.error).slice(0, 2).join(' | ') ||
      mfa.frames.filter(f => f.events?.error).map(f => f.events.error).slice(0, 2).join(' | ')]);
  }
  ok++;
  console.log(`${tag}  ${rel}: "${mfa.name}" | ${mfa.frames.length} frames, ${totalItems} items, ` +
    `${totalInst} instances, ${totalGroups} evt groups, ${mfa.images.size} imgs, ${mfa.sounds.length} snds, ${mfa.music.length} mus` +
    (tag === 'WARN' ? ` | ${issues[issues.length - 1][1]}` : ''));
}

console.log(`\nTotals: ${files.length} files, ${ok} parsed, ${failed} failed, ${softIssues} with partial-parse warnings`);
if (failures.length) {
  console.log('\nHard failures:');
  for (const [f, e] of failures) console.log(`  ${f}: ${e}`);
  process.exitCode = 1;
}
if (issues.length) {
  console.log('\nPartial parses:');
  for (const [f, s, detail] of issues) console.log(`  ${f}: ${s}${detail ? ` — ${detail}` : ''}`);
}
