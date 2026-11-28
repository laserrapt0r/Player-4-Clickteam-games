// Parse the sound (26216) and music (26217) banks of built Fusion exes.
// Usage:
//   node test/soundbank.test.mjs <exe> [--dump <dir>]   detailed per-item list
//   node test/soundbank.test.mjs --sweep <dir> [--dump <dir>]  recurse over all exes
//
// Default exe: South Pong.

import { KORPUS, PONG } from './korpus.mjs';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openExe } from '../src/format/exe.js';
import { GameData } from '../src/format/gamedata.js';
import { ByteReader } from '../src/format/bytereader.js';
import { parseSoundBank } from '../src/format/loaders/soundbank.js';
import { parseMusicBank } from '../src/format/loaders/musicbank.js';

const CHUNK_SOUNDS = 26216;
const CHUNK_MUSIC = 26217;

function magic4(data) {
  if (!data || data.length < 4) return '(empty)';
  let s = '';
  for (let i = 0; i < 4; i++) {
    const b = data[i];
    s += b >= 32 && b < 127 ? String.fromCharCode(b) : `\\x${b.toString(16).padStart(2, '0')}`;
  }
  return s;
}

function parseBanks(exeBytes) {
  const { reader } = openExe(exeBytes);
  const gd = new GameData();
  const banks = { sounds: [], music: [], soundErr: null, musicErr: null };
  gd.read(reader, {
    onChunk: (id, _name, _flag, data) => {
      const opts = { unicode: gd.unicode, compressed: true };
      if (id === CHUNK_SOUNDS) {
        try { banks.sounds = parseSoundBank(new ByteReader(data), opts); }
        catch (e) { banks.soundErr = e; }
      } else if (id === CHUNK_MUSIC) {
        try { banks.music = parseMusicBank(new ByteReader(data), opts); }
        catch (e) { banks.musicErr = e; }
      }
    },
  });
  banks.unicode = gd.unicode;
  banks.build = gd.productBuild;
  return banks;
}

async function* findExes(dir) {
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) yield* findExes(p);
    else if (ent.name.toLowerCase().endsWith('.exe')) yield p;
  }
}

const args = process.argv.slice(2);
const dumpIdx = args.indexOf('--dump');
const dumpDir = dumpIdx >= 0 ? args[dumpIdx + 1] : null;
if (dumpIdx >= 0) args.splice(dumpIdx, 2);
if (dumpDir) await mkdir(dumpDir, { recursive: true });

if (args[0] === '--sweep') {
  const root = args[1] ?? KORPUS;
  const histogram = new Map();
  let totalSounds = 0, totalMusic = 0, exeCount = 0, parseFailures = 0;
  const failures = [];
  const skipped = [];
  for await (const exe of findExes(root)) {
    let banks;
    try {
      banks = parseBanks(new Uint8Array(await readFile(exe)));
    } catch (e) {
      if (/missing PE header|not a Fusion|no game data/i.test(e.message)) {
        skipped.push(`${exe}: ${e.message}`);
      } else {
        parseFailures++;
        failures.push(`${exe}: container: ${e.message}`);
      }
      continue;
    }
    exeCount++;
    if (banks.soundErr) { parseFailures++; failures.push(`${exe}: sounds: ${banks.soundErr.message}`); }
    if (banks.musicErr) { parseFailures++; failures.push(`${exe}: music: ${banks.musicErr.message}`); }
    totalSounds += banks.sounds.length;
    totalMusic += banks.music.length;
    for (const it of banks.sounds) {
      const m = `snd:${magic4(it.data)}`;
      histogram.set(m, (histogram.get(m) || 0) + 1);
    }
    for (const it of banks.music) {
      const m = `mus:${magic4(it.data)}`;
      histogram.set(m, (histogram.get(m) || 0) + 1);
    }
    console.log(`${exe}: ${banks.sounds.length} sounds, ${banks.music.length} music (build ${banks.build}, unicode ${banks.unicode})`);
  }
  console.log(`\n=== sweep: ${exeCount} Fusion exes, ${totalSounds} sounds, ${totalMusic} music, ${parseFailures} failures, ${skipped.length} skipped (not Fusion games) ===`);
  for (const s of skipped) console.log(`  skipped: ${s}`);
  console.log('magic histogram:');
  for (const [k, v] of [...histogram.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${v}`);
  if (failures.length) {
    console.log('failures:');
    for (const f of failures) console.log(`  ${f}`);
    process.exitCode = 1;
  }
} else {
  const exe = args[0] || PONG;
  const banks = parseBanks(new Uint8Array(await readFile(exe)));
  console.log(`${exe} (build ${banks.build}, unicode ${banks.unicode})`);
  if (banks.soundErr) throw banks.soundErr;
  if (banks.musicErr) throw banks.musicErr;

  console.log(`\nsounds (${banks.sounds.length}):`);
  for (const it of banks.sounds) {
    const fmt = it.format
      ? ` fmt=${it.format.formatTag} ch=${it.format.channels} rate=${it.format.sampleRate} bits=${it.format.bitsPerSample}`
      : '';
    console.log(`  handle=${it.handle} name=${JSON.stringify(it.name)} size=${it.data.length} magic=${magic4(it.data)} flags=${it.flags} checksum=${it.checksum} refs=${it.references}${fmt}`);
  }
  console.log(`\nmusic (${banks.music.length}):`);
  for (const it of banks.music) {
    console.log(`  handle=${it.handle} name=${JSON.stringify(it.name)} size=${it.data.length} magic=${magic4(it.data)} flags=${it.flags} checksum=${it.checksum} refs=${it.references}`);
  }

  if (dumpDir) {
    const wav = banks.sounds.find((s) => magic4(s.data) === 'RIFF');
    const mid = banks.music.find((m) => magic4(m.data) === 'MThd');
    if (wav) {
      const p = join(dumpDir, `${wav.name || 'sound'}.wav`);
      await writeFile(p, wav.data);
      console.log(`\nwrote ${p}`);
    }
    if (mid) {
      const p = join(dumpDir, `${mid.name || 'music'}.mid`);
      await writeFile(p, mid.data);
      console.log(`wrote ${p}`);
    }
  }
}
