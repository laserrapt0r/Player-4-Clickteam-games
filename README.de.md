# Player 4 Clickteam games

Deutsch · **[English](README.md)**

**▶ Direkt im Browser spielen: [https://laserrapt0r.github.io/Player-4-Clickteam-games/](https://laserrapt0r.github.io/Player-4-Clickteam-games/)**

Ein **inoffizieller** Player für alte Clickteam-Spiele – *Klik & Play*,
*The Games Factory*, *Click & Create*, *Multimedia Fusion 1.x* und
*Fusion-2.5*-Builds –, der vollständig im Webbrowser läuft. Keine
Installation, kein Plug-in, kein Server: alles steckt in einer einzigen
HTML-Datei.

> **Keine Verbindung zu Clickteam.** „Klik & Play“, „The Games Factory“,
> „Click & Create“, „Multimedia Fusion“ und „Clickteam Fusion“ sind Marken
> ihrer jeweiligen Inhaber. Dieses Projekt enthält **keine Spiele** und
> keinen Code von Clickteam; es liest die Spieldateien, die du selbst
> mitbringst.

## Benutzung

1. Player öffnen: die [gehostete Version](https://laserrapt0r.github.io/Player-4-Clickteam-games/) oder
   `dist/knp-player.html` aus einem Release – Doppelklick genügt, läuft auch
   offline über `file://`.
2. Ein Spiel auf das Fenster ziehen oder „Datei wählen“ / „Ordner wählen“:
   - Spieleordner oder `.zip` (Unterordner und mehrere Spiele sind möglich –
     links erscheint dann eine Auswahlliste, darunter die Frames des
     gewählten Spiels),
   - einzelne Dateien: `.exe`, `.ccn`, `.mfa`, `.gam`, `.cca`, `.scr`,
   - originale Installer (`setup.exe` + `setup.bin` + `.dat`, Setup Factory,
     Clickteam-Selbstentpacker) werden im Browser entpackt.
3. Die Oberfläche gibt es auf Deutsch und Englisch: Sie folgt der
   Browsersprache (Deutsch, wenn eine der Browsersprachen Deutsch ist, sonst
   Englisch) und lässt sich oben in der Leiste mit dem kleinen Auswahlfeld
   „DE / EN“ umschalten; die Wahl wird gespeichert.
   Bedienung: Pause/Weiter, Neustart, Ton an/aus, Skalierung (ganzzahlig,
   Fenster füllen, Originalgröße) und Vollbild. Maus, Tastatur und Gamepad
   funktionieren wie im Original; die Tasten folgen der Spielerbelegung des
   jeweiligen Spiels. Der Knopf **⌨ Tastenbelegung** zeigt, welche Tasten,
   Mausaktionen, Steuerelemente und Menükürzel das Spiel abfragt – für den
   aktuellen Bildschirm und das ganze Spiel, mit der Wirkung, soweit sie
   sich aus den Spieldaten ablesen lässt (z. B. „nächster Bildschirm“).

Deine Dateien verlassen den Rechner nicht – der Browser liest sie nur lokal.
Spielstände (INI-Dateien, Bestenlisten) liegen im lokalen Speicher des
Browsers, getrennt pro Spiel.

## Unterstützte Formate

| Produkt | Dateien |
|---|---|
| Klik & Play (1994) | `.gam` mit `.img` / `.snd` / `.mus` / `.mtf`, Standalone-EXEs, K&P-Installer |
| The Games Factory, Click & Create, MMF Express | `.gam`, `.cca` (auch geschützte), Laufzeit-EXEs, CnC-Installer |
| Multimedia Fusion 1.x | `.exe`, `.ccn`, `.scr` |
| Multimedia Fusion 2, Clickteam Fusion 2.5 | `.exe`, `.mfa` |

Nachgebildet werden Grafik, Ton (WAV inkl. ADPCM, MIDI mit eingebautem
Synthesizer), Events, Bewegungen, Kollisionen, Text-/Zähler-/Punkte-/
Leben-Objekte, Frage-Objekte, Menüleisten, Unteranwendungen, AVI-Video
(Cinepak) und viele klassische Erweiterungen (Knöpfe, Eingabefelder, Listen,
Auswahlfelder, INI-Dateien, Dateizugriff, Meldungsfenster, Zeichenfläche,
Bestenliste, MCI, Modul-Musik, Arrays, Textzerleger, Bilder, Systemkästen,
Layer, Mover und weitere).

**Bekannte Grenzen:** Jamagic-Spiele werden nicht unterstützt. Die
Physik-Bewegungen von Fusion 2.5 und seltenere Erweiterungen von
Drittanbietern fehlen. Modul-Musik (MOD/XM/IT/S3M) spielt ein eigener
Abspieler, auch aus den `.wgm`-Paketen von ModFusion. Editor-Dateien von Multimedia Fusion 1 mit der Kennung
`CnC2` werden nicht gelesen (die fertig gebauten Spiele laufen); die
WinHelp-Hilfe (F1) gibt es nicht; Installer von Setup Factory 6–8, Inno
Setup, NSIS, InstallShield und Wise müssen vorher unter Windows/Wine
installiert werden. Das Klik-&-Play-Format ist nicht dokumentiert und wurde
rekonstruiert – siehe [docs/knp-format.md](docs/knp-format.md).

## Bauen

Benötigt Docker (oder Node.js mit `KNP_BUILD_LOCAL=1`):

```sh
tools/build.sh            # -> dist/knp-player.html (minifiziert)
tools/build.sh --debug    # ohne Minifizierung
python3 serve.py          # Entwicklung: http://127.0.0.1:8321/ (ohne Build)
```

Tests und die Browser-Testumgebung beschreibt
[docs/ENTWICKLUNG.md](docs/ENTWICKLUNG.md). Sie brauchen eine eigene
Sammlung von Spieldateien; im Repository ist keine enthalten.

## Lizenz und Danksagung

Das Projekt steht unter der **GNU Affero General Public License v3.0** –
siehe [LICENSE](LICENSE). Teile der Formatleser und der Laufzeit-Semantik
sind Portierungen folgender Projekte oder wurden mit ihnen als Referenz
geschrieben:

- [CTFAK 2.0](https://github.com/CTFAK/CTFAK2.0) – AGPL-3.0
- [Anaconda / mmfparser](https://github.com/Matt-Esch/anaconda) von Mathias Kaerlev – GPL
- [KlikBack](https://github.com/just-addwater/KlikBack) – GPL-3.0
- [quickbms-scripts](https://github.com/devinacker/quickbms-scripts) (`klik.bms`)
- `blast.c` von Mark Adler (zlib-Lizenz), LZHUF von Haruyasu Yoshizaki /
  Haruhiko Okumura, die Cinepak-Beschreibung aus FFmpeg (LGPL-2.1+)
