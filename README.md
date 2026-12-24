# Player 4 Clickteam games

**[Deutsch](README.de.md)** · English

**▶ Play in your browser: [https://laserrapt0r.github.io/Player-4-Clickteam-games/](https://laserrapt0r.github.io/Player-4-Clickteam-games/)**

An **unofficial** player for old Clickteam games — *Klik & Play*, *The Games
Factory*, *Click & Create*, *Multimedia Fusion 1.x* and *Fusion 2.5* builds —
that runs entirely in your web browser. No installation, no plug-in, no
server: everything is a single HTML file.

> **Not affiliated with Clickteam.** “Klik & Play”, “The Games Factory”,
> “Click & Create”, “Multimedia Fusion” and “Clickteam Fusion” are trademarks
> of their respective owners. This project contains **no games** and no
> Clickteam code; it reads the game files you provide yourself.

## Usage

1. Open the player: the [hosted version](https://laserrapt0r.github.io/Player-4-Clickteam-games/) or `dist/knp-player.html`
   from a release — a double-click is enough, it works offline via `file://`.
2. Drop a game onto the window, or use “choose file” / “choose folder”:
   - a game folder or a `.zip` (sub-folders and several games are fine — a
     list appears on the left, with the frames of the chosen game below it),
   - single files: `.exe`, `.ccn`, `.mfa`, `.gam`, `.cca`, `.scr`,
   - original installers (`setup.exe` + `setup.bin` + `.dat`, Setup Factory,
     Clickteam self-extractors) are unpacked in the browser.
3. The interface is in English or German: it follows the browser language
   (German if one of the browser languages is German, otherwise English) and
   can be switched with the small “DE / EN” selector in the top bar; the
   choice is remembered. Controls: pause/resume, restart, sound on/off,
   scaling (integer, fit, original size) and full screen. Mouse, keyboard and gamepad work as in the
   original; keys use the game’s own player controls. The **⌨ Controls**
   button shows which keys, mouse actions, controls and menu shortcuts the
   game reads — for the current screen and the whole game, with their effect
   where the game data tells it (e.g. “next screen”).

Your files never leave your computer — they are only read locally by the
browser. Saves (INI files, high scores) are kept in the browser’s local
storage, separately for each game.

## Supported formats

| Product | Files |
|---|---|
| Klik & Play (1994) | `.gam` with `.img` / `.snd` / `.mus` / `.mtf`, standalone EXEs, K&P installers |
| The Games Factory, Click & Create, MMF Express | `.gam`, `.cca` (also protected), runtime EXEs, CnC installers |
| Multimedia Fusion 1.x | `.exe`, `.ccn`, `.scr` |
| Multimedia Fusion 2, Clickteam Fusion 2.5 | `.exe`, `.mfa` |

Graphics, sound (WAV incl. ADPCM, MIDI with a built-in synthesizer), events,
movements, collisions, text/counter/score/lives objects, question objects,
menu bars, sub-applications, AVI video (Cinepak) and many classic extensions
(buttons, edit boxes, lists, combo boxes, INI files, file access, pop-up
messages, drawing, hi-score table, MCI, module music, arrays, text parsers,
pictures, system boxes, Layer, Mover and others) are emulated.

**Known limits:** Jamagic games are not supported; physics movements of Fusion 2.5
and rarer third-party extensions are missing; module music (MOD/XM/IT/S3M) is
played by a player of its own, also from the `.wgm` packages of ModFusion. Multimedia Fusion 1 *editor* files with the `CnC2` header
are not read (the built games run); WinHelp (F1) is not available; Setup
Factory 6–8, Inno Setup, NSIS, InstallShield and Wise installers have to be
installed under Windows/Wine first. The Klik & Play format is undocumented
and was reconstructed — see [docs/knp-format.md](docs/knp-format.md).

## Building

Requires Docker (or Node.js with `KNP_BUILD_LOCAL=1`):

```sh
tools/build.sh            # -> dist/knp-player.html (minified)
tools/build.sh --debug    # without minification
python3 serve.py          # development: http://127.0.0.1:8321/ (no build)
```

Tests and the browser test harness are described in
[docs/ENTWICKLUNG.md](docs/ENTWICKLUNG.md) (German). They need your own
collection of game files; none are included.

## License and credits

This project is licensed under the **GNU Affero General Public License v3.0**
— see [LICENSE](LICENSE). Parts of the file-format readers and runtime
semantics are ports of, or were written with reference to, these projects:

- [CTFAK 2.0](https://github.com/CTFAK/CTFAK2.0) — AGPL-3.0
- [Anaconda / mmfparser](https://github.com/Matt-Esch/anaconda) by Mathias Kaerlev — GPL
- [KlikBack](https://github.com/just-addwater/KlikBack) — GPL-3.0
- [quickbms-scripts](https://github.com/devinacker/quickbms-scripts) (`klik.bms`)
- `blast.c` by Mark Adler (zlib license), LZHUF by Haruyasu Yoshizaki /
  Haruhiko Okumura, the Cinepak description from FFmpeg (LGPL-2.1+)
