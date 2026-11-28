// Node harness: parse a Standard MIDI File with the runtime's SMF parser
// (src/runtime/midi.js — parser is DOM-free; the synth in the same module is
// only touched via MidiPlayer, so importing here is safe in Node).
// Usage: node test/midi.test.mjs [file.mid]
//
// Without an argument a small synthetic SMF (format 1, two tracks, tempo
// change, running status, note-on velocity 0 as note-off) is generated in
// memory, so the repository needs no third-party music files.

import { readFile } from 'node:fs/promises';
import { parseSMF, MidiPlayer } from '../src/runtime/midi.js';

const file = process.argv[2] || null;

// Build a tiny Standard MIDI File in memory.
function syntheticSmf() {
  const vlq = (n) => { const out = [n & 0x7f]; while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80); return out; };
  const chunk = (id, data) => [...Buffer.from(id), (data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255, ...data];
  const tempo = (us) => [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255];
  const end = [0, 0xff, 0x2f, 0];
  const t0 = [0, ...tempo(500000), ...vlq(384), ...tempo(400000), ...end];
  const t1 = [0, 0xc0, 0];                                  // program change
  for (const [i, note] of [60, 64, 67, 72].entries()) {
    t1.push(...vlq(i ? 96 : 0), 0x90, note, 100);           // note on
    t1.push(...vlq(96), 0x80, note, 0);                     // note off
  }
  t1.push(0, 0x90, 48, 90, ...vlq(192), 48, 0);             // running status, vel 0 = off
  t1.push(...end);
  return new Uint8Array([...chunk('MThd', [0, 1, 0, 2, 0, 192]), ...chunk('MTrk', t0), ...chunk('MTrk', t1)]);
}

// Import guard sanity check: the module must load without any DOM/WebAudio.
if (typeof MidiPlayer !== 'function') throw new Error('MidiPlayer export missing');

const bytes = file ? new Uint8Array(await readFile(file)) : syntheticSmf();
const song = parseSMF(bytes);

console.log(`${file || 'synthetic SMF'} (${bytes.length} bytes)`);
console.log(`format:        ${song.format}`);
console.log(`tracks:        ${song.trackCount}`);
console.log(`division:      ${song.division} ppq`);
console.log(`events:        ${song.events.length}`);
console.log(`duration:      ${song.duration.toFixed(3)} s`);
console.log(`tempo changes: ${song.tempoChanges.length}`);
for (const t of song.tempoChanges) {
  console.log(`  tick ${t.tick} @ ${t.time.toFixed(3)}s -> ${t.bpm.toFixed(2)} bpm (${t.usPerQuarter} us/qn)`);
}

const counts = {};
for (const ev of song.events) counts[ev.type] = (counts[ev.type] || 0) + 1;
console.log('event types:  ', Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(' '));

console.log('first 10 events:');
for (const ev of song.events.slice(0, 10)) {
  const extra = Object.entries(ev)
    .filter(([k]) => !['time', 'tick', 'track', 'channel', 'type'].includes(k))
    .map(([k, v]) => `${k}=${typeof v === 'number' ? +v.toFixed(4) : v}`)
    .join(' ');
  console.log(`  t=${ev.time.toFixed(4)}s tick=${ev.tick} trk=${ev.track} ch=${ev.channel} ${ev.type} ${extra}`);
}

// Minimal invariants so this doubles as a regression check.
function assert(cond, msg) { if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; } }
assert(song.events.length > 0, 'no events parsed');
assert(song.duration > 0, 'zero duration');
assert(song.events.every((e, i, a) => i === 0 || a[i - 1].time <= e.time), 'events not sorted by time');
const on = counts.noteOn || 0, off = counts.noteOff || 0;
assert(on > 0, 'no noteOn events');
assert(Math.abs(on - off) <= on * 0.05, `noteOn/noteOff mismatch (${on} on vs ${off} off)`);
if (process.exitCode !== 1) console.log('OK');
