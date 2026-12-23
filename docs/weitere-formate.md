# Weitere Installer und die MMF-1-Projektdatei (CnC2)

Ergänzung zu [`knp-format.md`](knp-format.md) (Klik-&-Play-/INSA-Installer,
PKZIP-/LHA-Selbstentpacker). Alle hier beschriebenen Installer entpackt der
Player im Browser; die Mitglieder erscheinen als virtuelle Dateien und werden
erst beim Lesen dekomprimiert. Belegt mit dem Korpus unter `tgf/tgfcnc/`
(`test/installers.test.mjs`).

## Indigo Rose Setup Factory 4/5 (`src/format/setupfactory.js`)

Beispiele: `wipeem/Install.exe` (Wipe 'em!), `ne-taxi/SETUP.EXE` (Taxi).
Der Skriptpfad im Installer (`D:\PROGRAM\SUF40\…`) weist auf Setup Factory 4.0.

- PE-Overlay (Ende des letzten Abschnitts): `e0 e1 e2 e3 e4 e5 e6`, u8 Anzahl
  der Setup-Dateien, dann je `char name[16]`, u32 gepackte Größe, u32 CRC-32,
  Daten: `irsetup.exe`, `irsetup.uni`, `irsetup.dat` (Installationsskript),
  `irsetup.lng`, `irsetup.avi`, `IRIMGn.BMP`.
- Kompression: PKWARE DCL „implode“ (`src/format/blast.js`, Port von Mark
  Adlers blast.c; Kopf u8 Literalmodus 0/1, u8 Wörterbuchbits 4–6).
- Danach folgen die installierten Dateien als nackte Implode-Ströme ohne
  Kopf, in der Reihenfolge der Dateiliste im Skript.
- Dateiliste in `irsetup.dat`: MFC-CArchive, u16 Anzahl, Klassenkopf
  `ffff`, u16 Schema, u16 Länge, `CFileInfo`; weitere Objekte mit Klassenmarke
  `0x80nn`. Satz: u32 gepackte Größe, u32 CRC-32, pstr Quellpfad, 8 Byte
  Datum/Uhrzeit, 4 × 4 Byte Datum, u32 entpackte Größe, u8 Attribute, pstr
  Zielordner (`%AppDir%[\…]`, `%SysDir%`, `%WinDir%`). Der Rest des Satzes
  (Verknüpfung, Installationstyp, …) ist je Version verschieden; der Player
  sucht den nächsten Satz über Klassenmarke + plausiblen Kopf. CRC und
  Größe werden beim Entpacken geprüft.
- Abbildung: `%AppDir%` → Installer-Ordner (Unterordner bleiben),
  andere Ziele → Unterordner `SysDir/`, `WinDir/`.
- Nicht im Korpus und nicht umgesetzt: Setup Factory 6 (Signatur mit `e7`,
  u32 Anzahl) und 7/8 (XOR-verschlüsselte `irsetup.exe`, 260-Byte-Namen;
  siehe das Python-Projekt `sfextract` von CybercentreCanada). Solche Dateien
  meldet der Player weiterhin als nicht unterstützten Installer.

## Clickteam-Installer aus MMF 1.x (`src/format/clickinstall.js`)

Beispiel: `MarcelloLife/Marcello's Life Preview.exe`. Kein fremder Packer,
sondern der Installationsbaukasten von Multimedia Fusion 1.x (Pfade
`C:\IMSI\MMFUSION\PROGRAMS\Data\Runtime\…` in der Liste).

- PE-Overlay (hier ab 0x30000): u32 N = Länge der gepackten Daten, dann die
  Dateien als Clickteam-DEFLATE-Ströme (`inflateClick`, dieselbe Variante
  wie in den MMF-1.x-Bänken: Blocktyp 3 Bit 5/6/7, Code-Längen-Reihenfolge
  18,17,16,0…15).
- Bei Overlay+4+N: u32 (0xab), u16 Anzahl, MFC-Klassenkopf `CCompFileInfo`;
  je Datei u32 × 2 (Datumswerte), u8, pstr Name, u16, u16, u32 Flags,
  u32 Start, u32 Ende (Offsets ab Overlay-Beginn). `run32.exe` hat Start =
  Ende: das ist der Stub selbst.
- Danach pstr Standardordner (`{ProgramFiles}\Project1\`), eine
  `CBuildItem`-Liste (Name, Ziel `%inst%`/`%sysdir%`, Unterordner,
  Quellpfad), `CIndexArray`, zuletzt pstr Titel („Marcellos Life Preview“)
  und pstr zu startendes Programm (`Moco.exe`), dann u8 0.
- Inhalt hier: `uninst32.exe`, `CNCS232.DLL`, `Moco.exe` (MMF-1.x-Spiel,
  7 Frames). „CNCS“ bei 921492 ist nur der Name `CNCS232.DLL` in der Liste.

## GkSetup (`src/format/gksetup.js`)

Beispiel: `nepro/` (Net-Edit PRO, ein mit Click & Create gebauter
HTML-Editor): `Setup.exe` (enthält „GKSETUP“), `SETUP.OP_`, `SETUP.DA_`.

- `.OP_`/`.DA_` sind SZDD-Dateien (Microsoft COMPRESS: `SZDD 88 f0 27 33`,
  `'A'`, u8 letztes Zeichen des Namens, u32 Größe; LZSS mit 4-KiB-Fenster aus
  Leerzeichen, Schreibposition 4096−16, Flagbyte LSB zuerst, 1 = Literal,
  sonst u16 mit 12 Bit Position und 4 Bit Länge−3).
- Entpackte `SETUP.DAT`: Text „This is a binary data file. Keep out !“ ^Z,
  `GK` bei 0x50, ab 0x100 Abschnittsköpfe zu je 0x100 Byte (`char name[0x28]`,
  u32 Start): `NORMAL`, `SYSTEM`, `OPT1` … bis zum ersten Abschnittsbeginn.
- Abschnitt = Folge von Einträgen: `char name[0x100]`, u32 0, u32 Attribute
  (0x10 = Ordner), 3 × FILETIME, u32 Größe, Rohdaten (unkomprimiert). Ein
  Ordner-Eintrag steigt hinab, `..` wieder hinauf; jeder Abschnitt endet mit
  `..`.
- Abbildung: `NORMAL` → Installer-Ordner, `SYSTEM` → `SYSTEM/`, Optionen
  (`OPTn`) → `OPTn/`, außer die Datei steckt gleich groß schon in `NORMAL`
  (in nepro sind OPT1 die Werkzeuge aus `Utilities/`).
- `SETUP.OP_` (Optionen, Titel, Installationsarten) braucht der Player nicht.
- Der Installer enthält drei Programme; im Browser erscheint eine
  Auswahlliste, der Sweep nimmt per `index.html?pick=main` das oberste.

## MMF-1-Projektdateien `.cca` mit Kennung `CnC2` (nicht umgesetzt)

Beispiele: `lines/Lines.cca` (13 KB), `ucp/ucp.cca` (147 KB). Beide liegen
im Korpus auch gebaut vor (`Lines.scr`, `ucp.exe`); diese lädt der Player,
im Ordner-/Zip-Modus automatisch (`.scr` gilt wie `.exe`). Eine einzeln
geladene CnC2-Datei wird mit einer klaren Meldung abgelehnt.

Befund (mit KlikBack, `docs/formats/MMF1_FORMAT_SPEC.md` §9, das diese
Dateien schreibt): Das Editorformat ist eine eigene Serialisierung aus
MFC-Klassenblöcken, kein Chunk-Format wie die gebauten Spiele:

- 14-Byte-Kopf `CnC2`, `'T'`, Version, u16 1, u32 Formatrevision (87), dann
  Editorbänke `ATNF` (Schriften), `APMS` (Samples), `ASUM` (Musik), zweimal
  `AGMI` (Editor-Symbole, dann Bilder mit eigener Paletten-RLE).
- Klassenblöcke (`LApplication`, `LFrame`, `LActiveItem`, `LExtendItem`, …):
  Tag, 8 Nullbytes, `Ver 1.1\0`, Eigenschaftsanzahl, Stempel, Klassenname,
  dann eine Eigenschaftsliste mit Vier-Zeichen-Tags (`ItNa`, `InkF`, `AntA`,
  `MBal`/`MPla`/`MMou`/`MPat`/`MGen`/`MRac` je Bewegung, `Qual`, `LEvt`,
  `Colo`, `Visi`, …; Eintrag `u8 Typ, u8 Index, u16 Größe, u32, u32`,
  Größe `0xFFFF` = Vorgabe erben), ein `PROP`-Index und typabhängige
  Schwänze (`icnI`, `AnSt`/`Anix`/`Dirx`/`Imag` für Animationen, `Xtnd` für
  Erweiterungsdaten, Instanzlisten mit 32-Byte-Sätzen).
- Events liegen im Editorformat (`Evts`, Verhalten `LEvt`, globale `GEvt` in
  `KLBEDAEH`-Containern) und verweisen über eine eigene Objekt-Registry
  (`EvOi`, Registry-IDs ≠ Listenposition) auf die Objekte.

Für ein korrektes Laden müsste jede Eigenschaft jedes Objekttyps (Bewegungs-
parameter, Animationen, Zähler/Text/Score, Erweiterungsdaten, Frame-Optionen)
und das Editor-Eventformat samt Registry-Abbildung auf das gemeinsame
GameData-Modell übersetzt werden. KlikBack beschreibt das Format nur so weit,
wie es Vorlagen für den Rückbau braucht (Felder werden aus Vorlagen gepatcht,
nicht vollständig benannt); die übrigen Felder müssten geraten werden. Da die
beiden Korpusspiele gebaut vorliegen und laufen, wurde darauf verzichtet –
ein halber Leser würde Spielverhalten verfälschen.

## MMF 1.5, MMF 2.0 und Fusion 2.5+ (Nachträge)

Aus Spielen dieser Versionen erschlossen:

- **Erweiterungsliste MMF 1.5**: u16 Anzahl, u16 Anzahl, je Eintrag u16 Größe,
  u16 frei, u16 Platznummer, … Name ab Byte 16 (nullterminiert). MMF 1.0 hat
  dieses Größenfeld nicht.
- **KcButton MMF 1.5** (statt 1008 Byte fester Länge): i16 Breite, Höhe, Typ,
  Anzahl, u16 Flags, LOGFONT16, Schrift- und Hintergrundfarbe, 16 eigene
  Farben, 40 Byte, drei Bildnummern (ab 172), 10 Byte, ab 188 nullterminierte
  Texte.
- **KCLIST/KCCOMBO MMF 1.5**: Kopf wie bisher; hinter der Zeilenanzahl 16 Byte
  (Liste: Nummer der ersten Zeile), dann nullterminierte Zeilen statt fester
  41-Byte-Plätze.
- **Unteranwendung (MMF 1.x)**: u16 Version, u16 Start-Frame, u32 Optionen,
  Dateiname. Option `0x4000` ohne Dateinamen = Frame derselben Anwendung;
  Bits 0–2 = globale Werte, Leben, Punkte gemeinsam.
- **Verschlüsselung**: Reihenfolge Name/Copyright/Editor des Schlüssels und das
  XOR ungerader Chunk-Nummern erst ab Build 286.
- **Fusion 2.5+**: Objektköpfe, -namen und -eigenschaften in den Chunks 8787,
  8788 und 8790; Bilder LZ4-gepackt, Modus 8 = BGRA.
- **Neue Ereignisse in Fusion 2.5**: Zeit −7 (Timer gleich) und −8 (alle …),
  Objekt −41/Aktion 76 (für jedes Objekt), −45 (zwei Werte je Objekt),
  Erzeugen 2 (x, y, Ebene als Ausdrücke), Ausdruck 65 (Zufall von … bis).
