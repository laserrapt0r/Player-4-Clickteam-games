// Spielt jeden Frame jedes Titels eines Ordners headless an (automatische
// Eingaben) und meldet Laufzeitfehler, fehlende Funktionen und Hänger. Für
// große Sammlungen in Teile zerlegbar (gleichzeitig laufen lassen).
//
//   node test/alle-frames.mjs <ordner> [teil] [teile] [sekunden je frame] [zeitbudget s] [muster] [ab frame] [schritt]
//   (ab frame/schritt: einen Titel mit sehr vielen Frames auf mehrere Läufe verteilen)
//
// Ausgabe: je Titel eine JSON-Zeile { titel, frames, gespielt, fehler, fehlt, langsam }
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { attachExternalFiles, autoSteps, loadGameFile, runHeadless } from './headless.mjs';

const [root, part = '0', parts = '1', seconds = '6', budget = '100', pattern = '.', from = '1', step = '1'] = process.argv.slice(2);
const out = console.log;
console.log = () => {};
const start = Date.now();
const dirs = (await readdir(root, { withFileTypes: true })).filter((d) => (d.isDirectory() || d.isSymbolicLink()) && new RegExp(pattern, 'i').test(d.name)).map((d) => d.name).sort();
const mine = dirs.filter((_, i) => i % Number(parts) === Number(part));
for (const [n, d] of mine.entries()) {
  const row = { titel: d, frames: 0, gespielt: 0, fehler: {}, fehlt: {}, langsam: [] };
  const share = start + (Number(budget) * 1000 * (n + 1)) / mine.length;
  try {
    const { game, file, fails } = await loadGameFile(join(root, d));
    if (!game) { row.fehler.laden = fails?.[0] || 'kein Spiel'; out(JSON.stringify(row)); continue; }
    try { await attachExternalFiles(game, file); } catch { game.externalFiles = new Map(); }
    row.frames = game.frames.length;
    // reicht der Zeitanteil nicht für alle Frames, gleichmäßig verteilen
    for (let k = Number(from) - 1; k < game.frames.length; k += Number(step)) {
      const rest = share - Date.now();
      if (rest < 0) { row.abgebrochen = k; break; }
      const t0 = Date.now();
      const limit = Math.max(400, (3 * rest * Number(step)) / (game.frames.length - k));
      try {
        const r = runHeadless(game, {
          frame: k, seconds: Number(seconds), steps: autoSteps(Number(seconds)),
          onTick() { if (Date.now() - t0 > limit) throw new Error('ZEIT'); },
        });
        row.gespielt++;
        for (const e of r.errors) row.fehler[e.replace(/ x\d+$/, '')] ??= k + 1;
        for (const m of r.missing) row.fehlt[m] ??= k + 1;
      } catch (e) {
        if (e.message === 'ZEIT') { row.gespielt++; row.langsam.push(k + 1); } else row.fehler[`${e.message} ${(e.stack || '').split('\n')[1]?.trim() ?? ''}`] ??= k + 1;
      }
    }
  } catch (e) { row.fehler[e.message] = 0; }
  out(JSON.stringify(row));
}
process.exit(0);
