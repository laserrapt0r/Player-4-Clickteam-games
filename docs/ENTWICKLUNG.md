# Entwicklerdokumentation (deutsch)

Ein Interpreter für Clickteam-Spiele (Klik & Play-Ära, als Fusion 2.5-Builds
vorliegend), der komplett im Browser läuft. Gezippte Spieleordner werden per
Drag & Drop geladen, das Spiel wird direkt aus den EXE-Daten (PAME-Block)
bzw. der MFA-Datei interpretiert.

## Starten

**Ohne Server (empfohlen):** `dist/knp-player.html` per Doppelklick im Browser
öffnen. Die Datei enthält den kompletten Player (eine HTML-Datei, kein
Nachladen, läuft über `file://`). Erzeugen bzw. nach Änderungen neu bauen:

```
tools/build.sh            # -> dist/knp-player.html (minifiziert)
tools/build.sh --debug    # unminifiziert, lesbare Stacktraces
```

Das Build-Skript startet esbuild (feste Version) per `npx` im Container
`node:22-alpine`; im Projekt entsteht kein `node_modules`.

**Entwicklung:** `python3 serve.py` und `http://127.0.0.1:8321/` öffnen
(ES-Module direkt aus `src/`, kein Build nötig).

### Spiele laden

- Spieleordner oder Zip auf das Fenster ziehen, oder „Datei wählen“ /
  „Ordner wählen“. Einzelne `.exe`, `.mfa`, `.ccn`, `.gam`, `.cca` gehen auch.
- Zips dürfen Unterordner und mehrere Spiele enthalten (auch Zips im Zip);
  bei mehreren Spielen erscheint links eine Auswahlliste. Pro Ordner wird die
  Spiel-EXE bevorzugt, `setup.exe`/`uninstall.exe` u. ä. werden ignoriert,
  eine MFA im selben Ordner dient als Rückfall. Zip-Verfahren: Speichern und
  Deflate.

### Ältere Clickteam-Produkte

Neben Fusion 2.5 (EXE/CCN/MFA) werden gespielt:

- **The Games Factory** (`.gam`, Kennung `GAPP`/geschützt `PAPP`) und
  **Click & Create / MMF Express** (`.cca`, `GAME`/`PAME`), Dateiversion
  0x0207 (`src/format/tgf.js`). Deren `.exe` ist nur die Laufzeit; das
  Spiel steckt in der `.gam`/`.cca` daneben (im Ordner-/Zip-Modus wird sie
  automatisch genommen).
- **Multimedia Fusion 1.0/1.2/1.5** gebaute Spiele (`.exe`, `.ccn`;
  `src/format/mmf1.js`, Clickteam-Kompression `inflateClick`).
- **Klik & Play 1** (`.gam`, Version 0x0126, auch geschützt; `src/format/
  knp.js`) mit den Bänken `.img`/`.snd`/`.mus`/`.mtf` daneben (Ordner/Zip
  laden oder die Dateien zusammen auswählen). Die `.exe` daneben ist nur die
  Laufzeit; Bild- und FLI/FLC-Frames werden abgespielt. Format:
  [`docs/knp-format.md`](docs/knp-format.md).
- **Installer** (`setup.exe` + `setup.bin` + `.dat`, Klik & Play „INF“ und
  TGF/Click & Create „INSA“) werden im Browser entpackt, auch eine lose
  `.dat` ohne `setup.bin`; ebenso selbstentpackende EXEs (PKZIP-, LHA-Stub),
  Indigo Rose Setup Factory 4/5 (PKWARE-DCL-Implode, `blast.js`), der
  Installer aus Multimedia Fusion 1.x (Clickteam-DEFLATE) und GkSetup
  (`SETUP.DA_`, SZDD). Einen Installer-Ordner oder -Zip einfach laden.
  Formate: [`docs/weitere-formate.md`](docs/weitere-formate.md).
- Bildschirmschoner (`.scr`) aus Click & Create/MMF laden wie eine `.exe`.

Die Events dieser Produkte werden beim Laden ins MMF2-Schema übersetzt
(`src/format/oldevents.js`; TGF/CnC nutzen die Klik-&-Play-Nummern mit
Werten A–C, die Tabellen sind aus dem Korpus erschlossen). Nicht
unterstützt: MMF-1-Projektdateien (`.cca` mit Kennung `CnC2`, Editorformat;
Befund in [`docs/weitere-formate.md`](docs/weitere-formate.md)) – im
Ordner-/Zip-Modus wird stattdessen das gebaute Spiel daneben geladen.
FLI/FLC-Filme (Erweiterungen GFFLX/KCFLX) liegen neben dem Spiel und werden
abgespielt; Farbe 0 ist durchsichtig. Fehlt die Datei, zählt nur die Zeit. Die MCI-Erweiterung KCMCI
spielt MIDI/WAV-Dateien aus dem Spielordner (`play`/`stop`/`close`/`pause`/
`resume`/`seek`, `open … alias`, über das virtuelle Dateisystem, s. u.) und
beantwortet `status <gerät> length|position|mode|channels|bitspersample|
samplespersec` für WAV-Dateien (Zeit in ms); Ausdruck 0 = Ergebnis als
Zahl, Ausdruck 1 = als Text (erschlossen am Wave Editor). CD-Audio/Video
über MCI wird ignoriert.

### Erweiterungen: Dateien und Windows-Steuerelemente

Nachgebildet nach Vollerhebung des Korpus (ACE-Nummern und EDITDATA aus
Anaconda `mmfparser/player/extensions/*.py`, alte Daten in
`src/format/oldext.js` ins Fusion-Layout übersetzt; Code in
`src/runtime/ext-files.js`, `ext-controls.js`, `vfs.js`, `widgets.js`):

- **Virtuelles Dateisystem** (`src/runtime/vfs.js`): `C:\GAME\` = alle Dateien
  des geladenen Spielordners/Zips/Installers (`ApplicationDrive` +
  `ApplicationDirectory`), `C:\WINDOWS\` anfangs leer (INI-Dateien ohne Pfad
  landen dort wie bei `GetPrivateProfileString`). Schreibzugriffe (neue,
  geänderte, gelöschte Dateien) liegen je Spiel in `localStorage`
  (`knp-vfs:<Spielname>`) und bleiben nach Neuladen erhalten.
- **KCINI / GFINI** (INI-Objekt; GFINI ist die TGF-Ausgabe): Gruppe/Eintrag
  setzen, Wert/Text lesen und schreiben, Löschen, Datei wechseln;
  Abschnitte/Schlüssel ohne Groß-/Kleinschreibung, Startwerte leer.
  „Position speichern/laden“: Abschnitt `pos.<Objektname>`, Schlüssel `pos`,
  Wert `x,y` (rekonstruiert).
- **kcfile**: Kopieren, Löschen, Umbenennen, Anhängen, Ordner anlegen/
  wechseln, „Name existiert“, aktueller/Windows-Ordner, Namensteile.
  „Programm starten“ geht im Browser nicht (Protokollmeldung, „letzte Aktion
  OK“ = falsch); Dateiauswahl-Dialoge kommen im Korpus nicht vor.
- **KCLIST / KCCOMBO / KCEDIT / KcButton / GFBUTTON**: HTML-Elemente in einer
  Ebene über dem Canvas, in Spielfeldkoordinaten (Scroll, Zentrierung) und
  mit dem Canvas skaliert, auch im Vollbild. Listen: Zeilen (0-basiert,
  sortiert wenn eingestellt), Datei-/Ordner-/Laufwerkslisten aus dem
  virtuellen Dateisystem (`[ordner]`, `[..]`, `[-c-]`), Listendatei laden/
  speichern, „Doppelklick“/„Auswahl geändert“ nur bei Benutzeraktion.
  Combo: Klappliste oder – Typ „einfach“ (ucp) – Textzeile mit ständig
  offener Liste im Objektrechteck; die Flag-Bits der Combo beginnen mit den
  drei Typen (einfach, Dropdown, Dropdown-Liste), dann Rollbalken, Sortieren,
  „beim Start verborgen“ (anders als bei der Listbox). Eingabefeld: Text, „geändert“, Fokus, Groß-/
  Kleinschreibung, Passwort, mehrzeilig, Datei laden/speichern (auch über
  Dateiauswahl bzw. Download), Auswahl ersetzen, Ausschneiden/Kopieren/
  Einfügen, Rückgängig, Position (16-Bit-Aktionen 24–26); Tasten im
  Feld (und in Listen/Meldungsfenster) erreichen das Spiel nicht. Knöpfe
  (Text, Kontrollkästchen, Optionsfelder, Bildknöpfe mit den Bildern aus der
  Bildbank) sind nur Anzeige; ihre Klicks wertet weiter der Interpreter aus.
  Schrift (`cssFont` in `widgets.js`): der LOGFONT-Name endet am ersten
  Nullbyte (die Knöpfe lesen das ganze 32-Byte-Feld; vorher fiel „SYSTEM“
  dadurch auf 8 px mager zurück). Die Windows-Bitmapschriften kommen in der
  Größe, die GDI wählt (`bitmapFont`, Tabelle `BITMAP_FONTS`): Zellenhöhe als
  Zeilenhöhe, gezeichnet mit der Ersatzschrift; bei fester Breite (Fixedsys,
  Courier) ist die Ersatzschrift so groß, dass ihre Spalten 8 px breit sind.
  Am Original gemessen: ucp Frame 2 – Knöpfe und Dateiliste mit „SYSTEM“,
  Höhe 8, zeigen die fette Systemschrift (Zelle 16 px; „Exit“ 25 px breit,
  waagrecht und senkrecht mittig im 64×32-Knopf; Listenzeilen 16 px
  auseinander, die erste direkt unter dem Rahmen), dem Augenschein nach
  ebenso der Knopf in vam;
  QuickHtml – Eingabefeld mit Fixedsys −8: Zeilen 15 px auseinander, Spalten
  8 px (ein Tabulator = 64 px). MS Sans Serif, Small Fonts und Courier sind
  in Steuerelementen nicht eigens gemessen (im Korpus nur in zwei nicht
  direkt erreichbaren Frames); sie folgen derselben Tabelle wie die Texte.
- **kcpop** (Meldungsfenster, ohne Referenz aus dem Korpus erschlossen):
  20 Aktionen = 4 Knopfsätze (OK, OK/Abbrechen, Ja/Nein, Ja/Nein/Abbrechen)
  × 5 Symbole, Bedingungen „OK/Abbrechen/Ja/Nein geklickt“ (bis zum nächsten
  Fenster wahr). Das Fenster ist modal wie `MessageBox`: der Event-Durchlauf
  hält nach der Aktion an und läuft nach der Antwort an derselben Stelle
  weiter (SP Mario: Esc → „Do you want to quit?“, „Ja“ beendet).
- **kcwctrl** (Fenstersteuerung): Fenstergröße = Canvasgröße, Titel =
  Seitentitel. Position, Vordergrund/„immer oben“, Minimieren/Maximieren,
  Fokus, Blinken, Desktop-Anbindung haben keine Browser-Entsprechung und
  ändern nur den Zustand, den Ausdrücke/Bedingungen melden.

- **kcdraw** (Zeichenfläche, Lines.scr; ohne Referenz erschlossen):
  Stiftfarbe, Löschen, Linie zum Punkt (1-Pixel-Linien wie GDI) auf einer
  eigenen Fläche über dem Spielfeld.
- **KCNETSCP** (Netscape-Steuerung, ohne Referenz erschlossen): „Netscape
  vorhanden“ = wahr, URL öffnen / im laufenden Fenster öffnen / nach vorn →
  `window.open` (Dateien aus `C:\GAME` als Blob-URL); blockiert der Browser
  das Fenster, steht es nur im Protokoll (unter dem Test-Hook `?game=` wird
  nie ein Fenster geöffnet).

### Weitere Zusatzmodule

Tabelle `EXTENSIONS` in `src/runtime/extensions.js` (Schlüssel = Modulname
klein geschrieben), Kurzformen `act`/`cond`/`expr` in `ext-data.js`:

- `ext-data.js`: Arrays und Speicher (kcarray, AssArray, kcstore), Text und
  Zahlen (parser, MD5, Winkel), Schleifen, Ebenen (Layer), Mover (`move`:
  Tempo 100 = 1 Pixel je Takt, Kräfte 10000; Schrittfolge am Original gemessen).
- `ext-draw.js`: Systemkästen (KcBoxA/B), Text Blitter, Bilder (kcpica,
  kcpict/GFPICT), Alpha Channel, Linien.
- `ext-music.js`, `tracks.js`, `modplayer.js`: Modul-Musik MOD/XM/S3M/IT
  (ModFusion, DMC2, DSound2 …) mit eigenem Abspieler.
- `format/wgm.js`: Musikpakete (`.wgm`) von ModFusion/ModFusionEX. Aufbau aus
  den Paketen dreier Spiele gelesen: Einträge „WSF1“ = Modul ohne Samples,
  „WSP1“ = gemeinsame Samples, beides LZO1X. Von jedem Sample bleiben 4 Byte
  im Modul stehen, die Liste dahinter nennt die Stelle im vollständigen Modul.
  Das Spiel wählt nach der Nummer des Eintrags ab 0 (belegt durch Frames, die
  wie ihr Stück heißen). Das Kennwort (Aktion 12 bzw. 9) wird übergangen:
  verschlüsselt ist nichts.
- `format/rtf.js`, `runtime/rtf.js`: Objekt „Formatierter Text“.

Bewusst nicht gebaut, weil sie je nur in ein bis drei bekannten Titeln
vorkommen und ihre Regeln nicht am Original belegt sind: Box2D-Bewegungen.
Fremden Maschinencode oder Windows
selbst brauchen calldll und ActiveX. Der Bericht (`telemetry`) nennt sie.

Am unveränderten Original beobachtet (Prüfung: `test/kliktopia-rules.test.mjs`):

- **List View** (`ext-data.js`): Tabelle samt Datei (Laden, Speichern, Zeilen
  einfügen/löschen, nach Zahlen sortieren). Das Steuerelement wird nicht
  gezeichnet; der einzige bekannte Nutzer stellt es neben das Spielfeld.
- **DArray, GArray** (`ext-data.js`), **INI++** (`ext-apps.js`): Dateiformate
  aus mitgelieferten bzw. vom Original geschriebenen Dateien (Otoczony, Funny
  Furries 2 Xmas, Lobotector). Gebaut sind nur die Nummern, die in bekannten
  Spielen vorkommen. Offen: Schreibweise von Texten in DArray-Dateien.
- **Bedingungen -46 und -49** (Fusion 2.5): Nummer der Ebene (ab 1) und
  Instanznummer, die die Datei jedem platzierten Objekt gibt. Beleg:
  Lobotector, Regler im Optionsfenster stehen wie im Original.
- **Ebenen mit Merkmal „toHide“** sind beim Start unsichtbar; **Textobjekte**
  haben den Rahmen aus der Datei (Mausklicks, Überlappung). Beides an
  Lobotector verglichen. Offen dort: Im Original unter Wine dunkelt die
  halbdurchsichtige Fläche hinter dem Fenster das Bild nicht ab, bei uns
  schon; ob das an Wine liegt, ist nicht geklärt.
- **Liste (kclist) ohne Auswahl** liefert eins weniger als die erste Zeile (0,
  wenn sie ab 1 zählt); erschlossen aus der Ladeschleife von Bibly Revolution.
- **PathFind** (`ext-data.js`): Bedeutung nur aus den Ereignissen von Bibly
  Revolution; dessen Levelauswahl bleibt unter Wine schwarz. Angenommen:
  Schritte nur waagerecht und senkrecht, erster Punkt ist der Start.
- **Bullet** (`ext-draw.js`): Teilchen als Kopien eines Objektbilds. Radius
  und Deckkraft je Takt stammen aus Aquanoid 2, Drehsinn, Streuung, Funktion
  22 (senkrechter Zug) und die Grenze der Deckkraft vom Rauch in Samhain,
  Frame 5 (300 Aufnahmen). Der Zug −30 ist 0,04 ± 0,01 Punkte je Takt²; dass
  er sich mit der Zahl im gleichen Verhältnis ändert, ist angenommen.
- **Ende einer Animation** (`conditions.js`, `AnimationFinished`): Löscht ein
  Ereignis dabei das Objekt, laufen spätere Ereignisse zum selben Ende
  trotzdem noch. Beleg: In Samhain, Frame 5, springt die Ansicht so zum Feuer.
- **Zeicheneffekte in TGF/CnC-Dateien** (`tgf.js`, `readInk`): Bits 10–12 des
  Worts bei 0x26, Stärke in Prozent bei 0x3C. „Halbdurchsichtig“ ist am
  Original (Aquanoid 2) verglichen, AND an Wipe 'em! Frame 4 (roter Kreis:
  über Weiß unverändert, über Grau 247 wird aus 255 ebenfalls 247);
  Umkehren folgt nur aus der Nummernfolge.
- **XOR, AND, OR in 256-Farben-Spielen von TGF/CnC** (`paletteink.js`) wirken
  auf Palettennummern, nicht auf Farben. Beleg: Titel von Ancient Sword
  (Gegenlicht, Balken, Schrifteinblendung; XOR dort nicht zu sehen). Gleiche
  Farben einer Palette werden dafür um eine Stufe unterscheidbar gemacht.
- **XOR, AND, OR in Spielen mit mehr Farben** (`paletteink.js`, `colourInk`)
  verknüpfen die Bits der Farbwerte. Beleg für OR: Eisblöcke in Solar Rescue
  (Europa, Stufe 2), ruhende Stellen gleich dem Original; XOR ist daraus
  geschlossen. Objektbilder nur aus Werten 0 und 255 zeichnet die Leinwand
  selbst, das Ergebnis ist dasselbe.
- **Vom Scrollen unabhängige Objekte** (`framestate.js`, `scrolledTo`):
  Objektmerkmal 0x0800, dasselbe Bit in TGF, CnC, MMF 1 und Fusion. Leben,
  Punkte und Statusleisten behalten ihren Platz im Fenster; ihre Koordinaten
  wandern mit. Gemessen am Titel von Ancient Sword (CnC); dass das Bit überall so
  gilt, zeigen die Objekte, die es tragen (Lives, Score, life meter …).
- **Richtungen einer Animation** (`loaders/objects.js`): 32 Plätze nach
  Nummer, fehlende werden durch die nächstgelegene ersetzt. Früher lagen sie
  dicht gepackt, und Spiele mit 4 oder 8 Richtungen zeigten falsche Bilder
  (Panzer in Battleblade 2).
- **Nur „Erscheinen“ und „Verschwinden“** (`instance.js`, `onlyAppears`): Das
  Objekt vergeht nach dem Erscheinen von selbst (Vögel in Ancient Sword).
- **„Anzeigen“ beendet ein Blinken** (Titel und Gegenlicht in Ancient Sword).
- **KCMCI, MIDI-Position** (`extensions.js`): ohne „set … time format ms“ in
  Sechzehntelnoten (song pointer). Ancient Sword führt denselben Ablauf nach
  Bildern und nach Position: 640 Bilder (12,8 s) entsprechen Position 126, bei
  145 Schlägen je Minute 13,0 s.
- **Farbmodus 6 in TGF/CnC** (`tgf.js`, `fiveBit`): Die Laufzeit zeichnet mit
  15 Bit, auf dem Bildschirm wird 248 zu 255 und 192 zu 198; Verläufe haben
  eine Stufe je Farbe. Alle fünf geprüften Titel mit Modus 6 zeigen nur
  solche Werte.
- **Farbmodus in MMF 1 und Fusion** (`screencolour.js`): Schaltet das Programm
  die Bildschirmauflösung um (Kopfbit 0x0800), zeichnet es auf einem echten
  15/16-Bit-Bildschirm: Modus 6 immer, bei MMF 1.2 (bis Build 98) auch
  24-Bit-Spiele. Bis Build 112 und in Fusion 2 sind es 16 Bit (248 wird zu
  255/251/255), ab Build 116 15 Bit (255/255/255). Ohne das Bit bleibt 248.
  Belegt an 14 Originalen mit und mehreren ohne das Bit; die Buildnummer steht
  in der Versionsangabe der EXE. Fusion 2 ist nur an einem Titel gemessen,
  MMF-Builds 99–104 und 113–115 an keinem.
- **Bedingung −32 von K&P/TGF/CnC** (`oldevents.js`) vergleicht das Bild der
  Animation, nicht die Anzahl der Objekte: Funken in Moon Strike (7 Bilder,
  „= 6 → zerstören“), Wölkchen in Out of the Pit (8 Bilder, „≥ 7“) und der
  Schweif in Aquanoid 2 (11 Bilder, „> 8“) verschwinden im Original einzeln
  mit dem Ende ihrer Animation.

- **Globale Objekte** (`runtime.js`, `saveGlobalObjects`): Objekte mit dem
  Merkmal „Global“ geben Werte, Texte und Merkmale, Zähler Stand und Grenzen,
  Textobjekte ihren Inhalt an den nächsten Frame weiter, das n‑te Exemplar an
  das n‑te Exemplar gleichen Namens und Typs, auch beim Neustart des Frames.
  Beleg: DownCounter setzt beim Laden nach „Frame neu starten“ einen globalen
  Zähler, der danach die Level freigibt. „Anwendung neu starten“ verwirft sie.
  Angenommen: Lage und Animation beginnen neu.
- **Kommazahlen in MMF-1-Ereignissen** (`oldevents.js`, Nummer 23): f64, dann
  dieselbe Zahl als f32. Früher wurden sie als 0 gelesen (18 Titel).
- **Ruhende Maus beim Scrollen** (`input.js`): Sie behält ihren Platz im
  Fenster, ihre Spielfeldlage wandert mit.
- **GetPix, Lens** (`ext-draw.js`), **RTS, ParticleSpray** (`ext-data.js`):
  verglichen mit DownCounter. Gemessen sind Aufbau der Level, das Bild der
  runden Lupe bei Stärke 0,5, das Drehtempo der Geschütze und Zahl und Tempo
  der Funken. Weniger sicher: andere Lupenstärken, Zielwahl bei mehreren
  Zielen, Verteilung der Funken.
- **FLC-Filme** (`extensions.js`): Dauer, Durchsichtigkeit und Ablauf in
  Macabre Bild für Bild verglichen; die Bilder zählen ab 1. Option 0x04 (Lage =
  Mitte) aus Tonk37, 0x20 (Wiederholung) aus den sprechenden Köpfen erschlossen.
- **Schießen mit Tempo 0** (`actions.js`) erzeugt das Objekt an Ort und Stelle
  (Flammen in Macabre). Etwa 35 Titel legen so Explosionen, Blut und
  Einschusslöcher ab; früher flogen sie mit Tempo 100 davon.
- **Nur aus den Ereignissen erschlossen**: Power, MouseWheel, StringManip 6,
  ChangeAnim (Animationstempo), AdvDir 4, Bewegungsmodul „move“ 13 und 22
  (Schwerkraft zu einem Objekt, Abprallen), Window Object 12 (Fenstergröße),
  kcdialog/gfdialogs (Meldungsfenster, Texteingabe), gfcombo, „Lage setzen“
  für Knöpfe und Listen, DSound2 18/19 (Wiederholung, Abtastrate). KCMIXER 1
  und 2 merken sich nur ihren Wert: welche Regler es sind, ist unbekannt.
- **Ebenen mit Scrollfaktor** (Fusion 2, Parallaxe): Objekte und Hintergründe
  einer Ebene mit XCOEF/YCOEF rücken beim Scrollen um den Rest nach
  (`FrameState.scrolledTo`), damit Koordinaten, Kollision und Maus zum Bild
  passen; umlaufende Ebenen zeichnet `drawWrapped`. Betroffen: Death from
  Above, Core of Innocence, Arvoesine, Battleblade 2.
- **Dateiauswahl** (kcfile 13, 16–19, Ausdruck 15) zeigt die Dateien des Spiels
  samt Gespeichertem. **Encryption**: jedes Byte plus Schlüssel, abgelesen an
  der mitgelieferten Aufzeichnung von Frikik.
- **PopupMenu, TreeControl, Capture 10, ImageConv 14/18** (Leveleditor von
  Bibly Revolution), **kcriched** (am Original verglichen), **Select 1**.
- **Ohne sichtbare Wirkung**: ibar (zählt nur, nie sichtbar), ChipX 5–7 (nur
  ruhende Wände), dragwnd, kcclkblk; DefMenuOps 7 = Klänge ein.
- **PlatSwing** (`ext-data.js`): Pendel der Klingen in Arvoesine (Frame 13),
  im Original erspielt und über sechs Schwingungen gemessen: ungedämpft ±55°,
  136,6 Takte. Wie die Dauer aus den Einstellungen folgt, ist offen (nur ein
  Satz Werte bekannt).
- **„move“ Ausdruck 7** (`ext-data.js`): Richtung der Schwerkraft, anfangs 270;
  abgelesen an der Kompassnadel in Modarchive Story II, Frame 2.
- **Lens, eckig** (`ext-draw.js`): Wasserfläche in Solar Rescue (Europa, Stufe
  3), im Original erspielt; Höhenbild, Verschiebung in y und Wandern des
  Musters (Funktion 5) treffen alle 550 084 ausgewerteten Punkte aus 452
  Bildern. Angenommen: Verschiebung in x wie in y, andere Stärken als 1.
  Funktion 13 (einmal beim Start) ist ohne bekannte Wirkung.
- **Mode7ex** (`ext-draw.js`): Boden im Abspann von Solar Rescue, im
  unveränderten Original nach dem Sieg in der letzten versteckten Mondstufe
  aufgenommen. Projektion, Nebel und Oder-Überlagerung daraus bestimmt. An
  sechs nicht zur Anpassung benutzten Bildern weichen 89–93 % der Punkte je
  Farbkanal um höchstens 8 ab; der Rest liegt vor allem in fernen Zeilen
  (Grenzen der verkleinerten Texturstufen sind Bestwerte). Angenommen:
  Startwert 5000, Zeilenversatz bei anderen Bildhöhen als 200 und 288, andere
  Bildgrößen. Aktion 72 (einmal beim Start) ist ohne bekannte Wirkung, alle
  übrigen Funktionen sind unbekannt.
- **Flame** (`ext-draw.js`): Feuer der zweiten Mars- und Europa-Stufe von Solar
  Rescue. Beide im unveränderten Original erspielt (Regelung über
  Bildschirmbild und Tasten), Takt für Takt aufgenommen; Mischregel, Richtung,
  Tempo, Lage der Abkühlungskarte und Deckkraft daraus bestimmt.
  Zeichenreihenfolge (`FrameState.populate`): vor allem, was der Frame
  anlegt, auch vor späteren Listenplätzen, und hinter allem, was Ereignisse
  erzeugen oder nach vorn holen (Plattformen, Leute, 66 Schneeflocken,
  Explosion). Dass sie diesen Platz schon vor dem ersten Dampf hat, ist nur
  aus dem Alter der Flocken geschlossen. Lens dagegen bleibt an ihrem Platz.
- **Active Picture in MMF 1** (`ext-draw.js`): durchsichtig nur mit Bit 0x10,
  dann in der Farbe des ersten Punkts.

Offene Beobachtungen, bewusst nicht eingebaut:

- Hindernisse: Kein Spiel der Sammlungen lässt Vektor-, Kreis-, Ellipsen-,
  InAndOut- oder SpaceShip-Bewegungen abprallen oder anhalten.

### Bewegungsmodule und Objekte weit außerhalb (Fusion 2)

Alle Regeln stammen aus Messungen am Original (Lage, Tempo und Richtung je
Takt), nicht aus dem Code der Module.

- `movements/extension.js`: Pinball, Vector, Circular, Simple Ellipse,
  InAndOut, SpaceShip. Die Bahnen treffen das Original auf 0–2 px, auch über
  mehrere Rückpraller (`test/movement-modules.test.mjs` mit den Messwerten).
  Unbekannte Module stehen wie bisher still und erscheinen im Bericht.
- `ext-data.js`: Clickteam Movement Controller (Kreis-Mitte, Vektorbewegung,
  Abstand und Winkel); die übrigen Aktionen des Controllers fehlen.
- `offstage.js`: Objekte schlafen im Frame ab 64/16 px neben dem Fenster und
  verschwinden ab 480/300 px neben dem Frame, außer ein Ereignis fragt nach
  ihrer Kollision oder dem Verlassen des Spielfelds. Gemessen mit MMF2; ältere
  Produkte sind davon ausgenommen.
- Texte, Zähler usw. bekommen ihre Bewegung ebenso (`framestate.js`).
- „Beim Start erzeugen“ aus: Bit 1 im oberen Teil der Objektmerkmale
  (`createFlags`, Werte 2 und 6).
- Offen: die Startlage von InAndOut und das Tempolimit der Vektorbewegung
  sind nur an wenigen Größen gemessen; andere Bewegungen als Pinball sind an
  Hindernissen nicht gemessen.

### Regeln aus dem Vergleich mit 90 Originalen

- 256-Farben-Bilder in MMF 1.x gelten mit der Palette des angezeigten Frames
  (`game.imagesOf(frame)`, `mmf1.js`).
- Erweiterungen mit dem Flag „Background“ (KcBoxB) liegen zwischen den
  Kulissen in Frame-Reihenfolge (`frameState.background`).
- Tinteneffekte gelten auch für Kulissen; SUB = Hintergrund minus Objekt.
  RGBA-Effekt 0x1000: oberstes Byte = Deckkraft beim Start.
- „Anzeige an Fenstergröße anpassen“ (Kopf-Flag 0x10): das Bild wird
  gestreckt, wenn das Spiel sein Fenster ändert; ohne Flag bleibt es 1:1.
- „Frame-Beginn“ ist auch hinten in einer Ereigniszeile nur im ersten Takt wahr.
- Texte von Nicht-Unicode-Spielen werden nach dem Zeichensatz ihrer Schrift
  gelesen (238 = Codepage 1250, `textInCharset`).
  Texte ohne eigene Schrift (Meldungsfenster, Menüs, Listen, Schaltflächen)
  nehmen den häufigsten nicht westlichen Zeichensatz der Spielschriften
  (`systemText`), denn auf so einem System wurde das Spiel gemacht.
- Eingabefelder mit „Border“ ohne „3D-Look“ haben eine einzelne schwarze Linie
  als Rand (Macabre, Net-Edit PRO am Original).
- Szenarien, deren Ablauf abbricht (etwa wegen eines unbekannten Tastennamens;
  Escape heißt dort `Esc`), gelten als Fehler, nicht mehr als „ok“.
- Bildobjekte (kcpict/GFPICT) zeigen ein Bild ohne Option 1 in eigener Größe.
- KCVFW (Video) startet in MMF 1.x von selbst; die Objektdaten haben dort einen
  kürzeren Vorspann als in TGF/CnC. Bilder werden erst beim Abspielen dekodiert.
- Kommt eine Gruppennummer mehrfach vor (globale Ereignisse), zählt die
  nächste Gruppe in Zeigerrichtung (`containerForPointer`).

### Menüleiste, Unteranwendungen, Programmstart

- **Menüleiste** (`src/format/menu.js`, `src/runtime/menubar.js`, Anzeige in
  `widgets.js`): die Win32-Menüvorlage samt Tastenkürzeln aus den Spieldaten
  (Fusion Chunk 8742, MMF 1.x Chunk 0x2226, TGF/CnC Segment 09) als
  HTML-Leiste direkt über dem Canvas (Klappmenüs, Untermenüs, Häkchen,
  gesperrte Einträge; `app.js` hält die Höhe frei, auch im Vollbild).
  Angezeigt wie im Original, wenn der App-Kopf „Menüleiste“ setzt und nicht
  „Menü verbergen“ (TGF/CnC: dasselbe Flag-Wort bei 0x100 im Dateikopf,
  erschlossen). Auswahl/Kürzel lösen im nächsten Tick `MenuSelected` aus;
  ein Kürzel verbraucht die Taste wie `TranslateAccelerator`.
  `MenuChecked/Enabled/Visible`, `Activate/Deactivate/Check/Uncheck/Show/
  HideMenu`. Die Standardbefehle (1009 Beenden, 1010 Neu, 1012 Pause,
  1020/1021 Samples/Musik, 1022 Leiste ein/aus, 1024 Info, 1025 Vollbild)
  führt der Player aus, wenn das Spiel die id nicht selbst behandelt
  (sf2 nutzt 1020 für seinen Mixer). Hinweis: SP Mario fragt die Menü-ids
  2000/2002 (Speichern/Laden) ab, seine Vorlage enthält sie aber nicht und
  das Spiel blendet die Leiste aus – diese Ereignisse waren schon im
  Original tot.
- **Standardmenü von TGF/CnC**: Hat das Spiel kein eigenes Menü (Segment 09
  leer), zeigt die Laufzeit ihre eigene Vorlage – die MENU-Ressource 350
  der Laufzeit-EXE. Fehlt der EXE diese Ressource, gibt es trotz gesetztem
  Kopf-Flag keine Leiste (The Pyro Guy, Legends of the Darkstone). Belegt am
  Original unter Wine: South Park Master Mind zeigt die Leiste nicht mehr,
  sobald die Ressource umbenannt ist; Wont2 (eigenes Menü, keine Ressource)
  zeigt sie. `format/menu.js` `exeHasMenuResource`, `runtime/menubar.js`
  `runtimeWithoutMenu`; die Regel greift nur, wenn die EXE neben dem Spiel
  geladen wurde (sonst bleibt es bei der Standardleiste).
- **Unteranwendungen** (`src/runtime/subapp.js`, Objekttyp 9): Click &
  Create/MMF 1.x speichern einen .ccn-Pfad vom Rechner des Autors
  (`C:\IMSI\…\data.ccn`, `Z:\cart.ccn`); er wird im virtuellen Dateisystem
  bzw. per Dateiname im Spielordner gesucht (`VirtualFS.find`). Die
  Unteranwendung ist ein eigener `RuntimeCore` mit eigenem Canvas im
  Objekt-Rechteck (Tastatur geteilt, Maus relativ, Ton über denselben
  AudioContext); alle Unteranwendungs-ACEs nach anaconda. Interne Frames
  (Option 0x4000) laufen ebenso; Knöpfe, Listen und Eingabefelder einer
  Unteranwendung liegen in einer eigenen Ebene (`WidgetHost.forSubApp`).
- **Programm starten** (`ExecuteFixedProgram`, kcfile „Programm starten“):
  ist das Ziel ein Clickteam-Spiel im geladenen Ordner (bei einer TGF/CnC-
  Laufzeit-EXE die .cca daneben), wird es anstelle des laufenden geladen;
  alles andere (Notepad.exe, …) wird protokolliert und ignoriert.
- **Ende der Anwendung** (`Game.EndOfApplication`) feuert einmal vor dem
  Ende (EndApplication, Sprung hinter den letzten Frame, Menü „Beenden“).
- Weitere: Text-Ausdrücke `CurrentText`, `CurrentParagraphIndex`,
  `GetParagraph` (anaconda; ein Absatzwechsel setzt den Ersatztext zurück),
  TGF-Aktiv-Ausdruck 17 = Animationsnummer (erschlossen, gts4), Komma vor
  den Parametern von TGF/CnC-Erweiterungsausdrücken, Erweiterungsobjekte
  mit eigener Bewegung, Datenreste hinter TGF-Ereignislisten (Bedingungen
  an Backdrops) werden verworfen.

### Frame-Übergänge (`src/runtime/transitions.js`)

Alle Regeln sind am Original unter Wine gemessen (Bildfolgen, Zeichen- und
Tonprotokoll); die Messwerte stehen im Kopf von `transitions.js`, die
Prüfregeln in `test/oldformat.test.mjs`, Szenarien `twig-einblenden`,
`ucp-ausblenden`, `rtdemo-band-mosa`, `marcello-life-vorspann`. Im Korpus
haben nur ältere Produkte Übergänge (Fusion 2.x: keiner).

- **The Games Factory / Click & Create**: ein Übergang ist ein kleines
  Programm im Frame – Ereigniszeilen mit Gruppen-Flag 0x20 (Einblenden)
  bzw. 0x40 (Ausblenden) samt eigenen Objekten (`format/tgf.js`
  `splitTransition` → `frame.transitionIn/transitionOut`). Beim Einblenden
  bleibt das letzte Bild des alten Frames stehen; das Programm läuft im
  Spieltakt mit den normalen Bewegungen, und je Tick erscheint das Bild des
  neuen Frames in den Rechtecken, die die (nie gezeichneten) Objekte
  überstrichen haben. Die Startereignisse des Frames laufen davor und nach
  dem Übergang erneut – der Frame beginnt dann von vorn. Ausblend-Programme
  werden gelesen, aber nicht gespielt (nicht messbar: alle vier Spiele mit
  solchen Programmen haben eine 16-Bit-Laufzeit, deren CNCS.DLL unter Wine
  mit „Hook problem…“ abbricht; fremde 32-Bit-Laufzeiten lehnen die Dateien
  ab).
- **Multimedia Fusion 1.x**: Frame-Chunks 0x333B/0x333C nennen einen Effekt
  des Moduls `CCTrans.dll` mit Dauer in ms (`frame.fadeIn/fadeOut`). Die Uhr
  des Frames startet nach dem Einblenden, beim Ausblenden steht der Frame;
  das Einblenden des nächsten folgt unmittelbar. Formen (640×480):
  - `FADE`: Helligkeit gleichmäßig von/zu der Farbe.
  - `ZOOM`: ein: das neue Bild wächst gleichmäßig aus der Mitte; aus: das
    alte schrumpft gleichmäßig zur Mitte.
  - `BAND` (Parameter n, aus): n senkrechte Bänder füllen sich gleichzeitig
    von ihrer linken Kante.
  - `MOSA` (Parameter Kästchengröße in %, ein): Kästchen in fester
    Reihenfolge – die des `rand()` der C-Laufzeit ab Startwert 1
    (Spalte = rand·Spalten >> 15, Zeile ebenso); ist das Kästchen schon
    gezeigt, das erste freie ab seinem Byte im Bitfeld aller Kästchen,
    vorwärts mit Umlauf. Anzahl = Anteil der Zeit. Mit zehn Aufnahmen
    Kästchen für Kästchen bestätigt (`mosaicOrder`).
  - `ZIGZ` (Kästchengröße in %, Ecke 0, Richtung 0; ein und aus): ganze
    Kästchen zeilenweise von oben links, jede zweite Zeile rückwärts.
  - `DOOR` (Richtung 0; ein und aus): Streifen um die senkrechte
    Mittellinie, der gleichmäßig zu beiden Rändern wächst.
  - Kästchengröße aus dem Prozentwert: (⌊B·p/100⌋ + ⌊H·p/100⌋) / 2
    (1 % → 5 px, 15 % → 84 px).
  - **Ungemessene Näherung** (einfache Überblendung über die gespeicherte
    Dauer): `BAND` ein, `MOSA` aus, `ZIGZ`/`DOOR` mit anderer Ecke oder
    Richtung und jeder weitere Effekt des Moduls. Nicht erklärt: bei UCP
    (FADE aus, 970 ms) stoppt das Original das Abdunkeln nach 0,6 s bei
    40 %.
- Steuerelemente (`widgets.js`) werden vom Ausblenden nicht erfasst;
  Unteranwendungen spielen keine Übergänge.

### Erweiterungen der Anwendungsprogramme (`src/runtime/ext-apps.js`)

Ohne Referenz (außer kcdirect) aus Objektdaten und Verwendung erschlossen:

- **kctitle**: Fenstertitel -> Seitentitel. **KCPICT**: Bilddatei aus dem
  virtuellen Dateisystem auf Objektgröße. **string**, **kcshare**: angelegt,
  ohne Wirkung (keine ACEs im Korpus).
- **kcprint**: „Drucken“ (Aktion 11) öffnet die Datei in einem unsichtbaren
  Rahmen und ruft `print()` auf (unter dem Test-Hook nur Protokoll);
  Druckeinrichtung hat kein Gegenstück.
- **CragEdit** (QuickHtml): KCEDIT mit 2 Zusatzbytes in den Objektdaten.
- **KCMIXER**: Wave-/MIDI-Regler (Aktionen 0/3, 0–100) als Faktor auf die
  Sample-/Musikschiene der Audio-Engine.
- **KCVFW**: AVI abspielen/beenden, Bedingung „läuft nicht“. Browser spielen
  kein AVI; `src/runtime/avi.js` dekodiert Cinepak und 24-Bit-RGB selbst
  (pdo: E3D1.avi), andere Codecs/fehlende Dateien werden protokolliert
  übersprungen, das Video gilt dann sofort als beendet.
- **kcdirect** (anaconda kcdirect.py): Drehen zu Richtung/Punkt,
  Umrechnungs-Ausdrücke; „Richtungsgeschwindigkeit addieren“ fehlt (im
  Korpus unbenutzt).
- **INIPLUS** („Ini Plus“, nicht das spätere INI++): Gruppe/Eintrag/Wert/
  Text wie KCINI, Ausdruck 2 = Wert aus (Gruppe, Eintrag).

Nicht nachgebildet: F1-Hilfe (WinHelp).

### Bedienung

Leiste oben: Spielen (ausgewählter Frame), Pause/Weiter, Neustart, Ton an/aus,
Skalierung (ganzzahlig / Fenster füllen / Originalgröße), Vollbild (Esc
beendet), Tastenbelegung (⌨), Seitenleiste und Protokoll ein/aus, Sprache „DE / EN“.
Drei Gründe halten das Spiel unabhängig voneinander an (`pause` in `app.js`):
der Pause-Knopf, die offene Tastenbelegung und ein verdeckter Tab; es läuft
erst weiter, wenn keiner mehr gilt. Spielen/Neustart schließen die
Tastenbelegung. Einstellungen bleiben im Browser
gespeichert. In schmalen Fenstern zeigen die Knöpfe nur ihr Symbol (Name im
Tooltip), damit die Leiste einzeilig bleibt (⌨ schon unter 1500 px).

Seitenleiste: Bei einer Sammlung steht unter der Spieleliste die Frameliste
des gewählten Spiels („Frames von …“); beide scrollen für sich und teilen
sich die Höhe im Verhältnis ihrer Länge (je mindestens 4 Zeilen, `keepRows`).

**Tastenbelegung** (`src/runtime/controls-info.js`, ohne DOM; Einblendung in
`app.js`): `analyzeControls(game)` liest je Frame die Event-Tabelle
(Fusion `eventsData`, Altformate `parsedEvents`) und sammelt Eingaben –
`PlayerKeyPressed/Down` (Bitmaske über `header.controls[p].keys` zu Tasten),
`KeyPressed/KeyDown` (Tasten einer Zeile = Kombination), „beliebige Taste“,
Mausklicks auf Objekte/Zonen, Maus über Objekt/Zone, Maustaste halten,
Mausrad, Mauspositions-Ausdrücke, Frage-Objekte (`AnswerTrue/False/Matches`),
Knöpfe/Listen/Eingabefelder der Erweiterungen – sowie die Bewegungen der
Objekte im Frame (8 Richtungen mit den benutzten Richtungen, Plattform mit
Sprungtaste nach `control`, Rennwagen, Maus) und die Menükürzel (nur bei
angezeigter Menüleiste, Wirkung aus `MenuSelected` bzw. dem Standardbefehl).
Wirkung einer Zeile: Framewechsel (über `frameIndexForHandle`), Neustart,
Beenden, Pause, reine Ton-Aktionen; sonst „wird abgefragt“; hängt die Zeile
von weiteren Bedingungen ab: „(je nach Spielsituation)“. Ausgelassen: Zeilen
ohne Wirkung (Skip/SkipMonitor), mit `Never`, verneinte Eingaben, Gruppen,
die inaktiv starten und im Frame nie aktiviert werden. Spielernamen nur bei
mehr als einem Spieler. `formatControls(game, frame)` liefert die Zeilen in
der Oberflächensprache. Solange die Einblendung offen ist, pausiert das Spiel
und `input.enabled` ist aus (Esc, der Knopf, ein Klick daneben oder ein
(Neu-)Start schließt sie). Test: `test/controls-info.test.mjs`.

### Sprache (de/en)

`src/i18n.js` enthält das Wörterbuch (`DE`, `EN`) und `t(key, params)`
(Platzhalter `{name}`). Sprache: `?lang=de|en` (Test-Hook) > manuelle Wahl
(localStorage `knp-player-lang`) > Browsersprachen (`navigator.languages`, eine
beginnt mit `de` -> Deutsch) > Englisch. Ein Wechsel (`setLang`) ruft die
`onLangChange`-Abonnenten auf: `app.js` setzt alles neu (statisches HTML,
Spielinfo, Frameliste, Meldung, Protokollzeilen, `<html lang>`, Seitentitel),
ein offenes Meldungsfenster tauscht seine Standardknöpfe; das Spiel läuft
ungestört weiter.

Neuen Text hinzufügen:

1. Schlüssel in `DE` **und** `EN` eintragen (gleiche Platzhalter; prüft
   `test/i18n.test.mjs`, ebenso dass jeder benutzte Schlüssel existiert).
2. Im Code `t('bereich.name', { … })`. Statisches HTML: `data-i18n="key"`
   (Text), `data-i18n-html` (Markup aus dem Wörterbuch), `data-i18n-title`
   (Tooltip). Fehler aus `src/format`: `throw tError('tgf: ', 'fmt.…', {…})`
   (Präfix bleibt, `errText(e)` rendert neu); Meldungen/Protokollzeilen, die
   einem Sprachwechsel folgen sollen, als Funktion übergeben
   (`showMessage(() => t(…))`, `log(() => t(…))`).
3. Nicht übersetzt werden Texte aus den Spielen (Spieltexte, Menüs, Fragen
   und Antworten); die Windows-Standardknöpfe der Meldungsfenster
   (OK/Abbrechen/Ja/Nein, `btn.*`) folgen der Oberflächensprache. Tests mit
   deutschen Texten setzen die Sprache fest (`setLang('de')`, im Szenario
   `"lang": "de"`). Die Tastatur geht an das Spiel (Windows-VK-Codes, auch
Ziffernblock, F-Tasten, linke/rechte Strg/Shift/Alt); bei Fokusverlust werden
alle Tasten losgelassen. Spieler 1–4 nutzen die Tastenbelegung aus den
Spieldaten; ein Gamepad steuert den jeweiligen Spieler (Steuerkreuz/Stick,
Knöpfe 1–4).

### Darstellung

Das Canvas hat die Fenstergröße des Spiels. Kleinere Frames werden zentriert
(Randfarbe aus den Spieldaten), größere über die Scroll-Position angezeigt
(`Runtime.centerDisplay*`). Texte nutzen die Schriften aus der Fontbank
(Windows-Schriften -> passende Web-Schriften), Counter/Score/Lives zeigen
Ziffernbilder, Balken oder Animation wie im Original.

**Text** folgt den Regeln des Originals, gemessen unter Wine mit den echten
Kernschriften (`tools/wine`, `drawTextBox`/`textCell`/`wrapLines` in
`render.js`; Test `test/original.test.mjs`):

- Umbruch an der Boxbreite; Umbruchstellen sind Leerzeichen und zusätzlich
  die Stelle **nach** „-“ und „/“. Ein zu breites Wort wird nicht getrennt.
  Mit den GDI-Breiten nachgemessen: nach „/“ in Megakid X Frame 1 und South
  Pong Frame 2 („www.geocities.com/poopkins_99/“ | „jk_games.html“), nach „-“
  in Dominating Dodgeball, Hilfeseite „Basic Skills“ („… in the upper-“ |
  „right hand corner …“) und Mega Cartman Frame 2 („… for the V-“ | „chip
  project.“).
- Ein Wort kommt nur in die Zeile, wenn es **samt dem Leerzeichen dahinter**
  passt; das letzte Wort eines Absatzes zählt ohne. Gemessen an der
  Fusion-Laufzeit (Deputy Cartman Frame 2: Courier New 21 px fett, 41 Zeichen
  = 533 px in einer 542 px breiten Box, „from“ rutscht trotzdem in die nächste
  Zeile; Mega Cartman Frame 2) und an Klik & Play (faces Frame 1: „The
  following game has been“ = 256 px in 257 px wird vor „been“ umbrochen;
  helico Frame 1: „or "B" to“ | „drop bombs“).
- Vertikal wird **nicht** beschnitten: Zeilen, die nicht in die Box passen,
  laufen darunter weiter (Lost in Space Frame 1: drei Zeilen in einer Box für
  zwei; South Park Boxing Frame 2: „The“ | „Basics“ in einer 32 px hohen
  Box). Horizontal wird an der Box beschnitten, bei zentriertem Text
  beidseitig (3D South Park Platformer Frame 2: „PLATFORMER“, 347 px, endet
  mit der letzten Spalte seiner 344 px breiten Box).
- Der Text steht oben in der Box (mittig/unten nur mit dem jeweiligen Flag).
- Zeilenhöhe = Windows-`tmHeight`, Grundlinie = Zeilenoberkante + `tmAscent`,
  ohne External Leading. Für die Kernschriften (Arial, Times New Roman,
  Courier New, Comic Sans MS, Verdana, Georgia, Trebuchet MS, Impact, Arial
  Black) liegen die Werte als Tabelle bei (`src/runtime/fontmetrics.js`,
  erzeugt von `tools/fontmetrics.py` aus den VDMX-Tabellen der Schriften: je
  Schnitt und Pixelgröße eigene Werte, z. B. Arial 16 px = 18, Arial fett
  16 px = 19, Comic Sans 29 px = 40, Arial Black 16 px = 23). Browser-Metriken
  taugen dafür nicht: Chrome und Firefox runden und wählen die Tabellen
  verschieden, VDMX kennt keiner. Für andere installierte Schriften gelten
  Ascent/Descent der Schrift aus dem Browser. Nie `textBaseline = 'top'`
  verwenden: Firefox legt „top“ für manche Schriften (Arial Black: ~1,4 em)
  weit über die Glyphen.
- Font-Handle ohne Eintrag in der Schriftbank (65535, in vielen umgewandelten
  Klik-&-Play-Spielen): das Original zeichnet die fette Windows-Systemschrift
  (Zelle 13 + 3 px). Breiten aus `SYSTEM_FONT_WIDTHS` (Wines Nachbau
  `vgasys.fon` der Windows-Schrift; „Click on Kenny To Take Care Of“ =
  203 px), gezeichnet mit Arial fett 13 px, bei abweichendem Ersatz auf diese
  Breite gestreckt. Am Original unter Wine mit geladener Systemschrift
  nachgemessen (South Park Gold, Shoot und Ultra, je Frame 1, zusammen zehn
  Texte): Zeilenbreiten, Umbruch, 16 px Zeilenabstand und Zeilenanfang
  (zentriert: abgerundete halbe Restbreite) stimmen auf den Pixel, z. B.
  „Damien's“ 62 px in der 63-px-Box ohne Leerzeile, „Click to Begin, or
  press Q to Quit“ 211 px in einer Zeile, „Mr. Hanky Saves Christmas“ in vier
  Zeilen. Die Einzelbreiten sind nicht an echtem Windows gemessen. Die
  Wine-Images luden die Bitmapschriften anfangs trotz `fonts-wine` nicht
  (falscher Ordner, siehe `tools/wine/Dockerfile`) und ersetzten „System“
  durch eine gestreckte Arial fett (252 statt 203 px); Messungen an
  Systemschrift-Bildern aus dieser Zeit gelten nicht.
- Zeichenbreiten für Umbruch und Zeilenlage: GDI-Breiten aller Schnitte der
  Kernschriften für 4–300 px (`tools/fontmetrics.py`), darüber linear
  gerundet; gegen `GetCharWidth32` unter Wine (Interpreter 35) geprüft, 40
  Einzelzeichen von rund 2 Millionen weichen ab.
- Ein Wort, das breiter ist als die Box, direkt vor einem festen Umbruch:
  danach folgt eine Leerzeile (die Box beendet die Zeile schon selbst, der
  feste Umbruch beginnt noch eine). Gemessen an Kopien zweier Spiele, in
  denen nur eine Schrifthöhe geändert ist: South Park Pro-Racing Frame 1,
  „Acellerate|Brake|Turn left|Turn right“ zentriert in 306 px – mit Comic
  Sans MS 62 px („Acellerate“ 304 px) steht „Brake“ in Zeile 2, mit 63 px
  (310 px, beidseitig an der Box beschnitten) bleibt Zeile 2 leer und „Brake“
  steht in Zeile 3; South Park Shoot Frame 1, „SOUTH|PARK“ in 530 px – Times
  New Roman fett kursiv 156 px (529 px): „PARK“ in Zeile 2, 157 px (531 px):
  „PARK“ nach unten aus dem Fenster geschoben. (Der frühere Beleg South Park
  Gold entfällt: mit der echten Systemschrift passen dort alle Wörter.)
- **Entscheidung zu Ersatzschriften:** Ist die verlangte Schrift verfügbar –
  installiert (`fontInstalled`: Breitenvergleich gegen zwei generische
  Familien) oder mit metrisch gleichem Ersatz (Liberation für Arial/Times/
  Courier/Arial Narrow) –, gelten exakt die Regeln oben, ohne Stauchen. Ist
  sie es nicht (keine Kernschrift, nicht installiert; auch Comic Sans/Impact/
  Verdana auf Rechnern ohne sie), bleibt das horizontale Stauchen: gesetzt
  wird mit so vielen Zeilen, wie die Box für die Originalschrift vorsieht
  (Boxhöhe / Zeilenhöhe, ein Viertel Zeile Toleranz), bei Bedarf bis auf ein
  Drittel der Breite gestaucht. Das nähert das Bild an, das der Autor mit
  seiner Schrift gesehen hat; die Zeilenhöhe kommt auch dann aus der Tabelle,
  wenn die Schrift eine Kernschrift ist. Hinweis zum Vergleich: Wine ersetzt
  fehlende Schriften durch eine Arial-ähnliche, dort ist das Original also
  selbst nicht maßgeblich. Das gilt auch für die 16-Bit-Läufe
  (`tools/wine/knp16`): ohne eingehängte Windows-Kernschriften setzt Wine
  dort Arial Black, Impact usw. mit einer Ersatzschrift – Umbruchvergleiche
  brauchen die Schriften unter `/usr/share/fonts/truetype/msttcorefonts` im
  Container.

**Frage-Objekt** (`askQuestion`/`drawQuestion` in `runtime.js`): Ein im
Frame liegendes Frage-Objekt stellt sich beim Framestart selbst, wenn es
„sichtbar beim Start“ ist (newFlags Bit 3; AWESOME-O Frame 1), sonst erst
durch die Aktion „Frage stellen“ (Tic-Tac-Cartman). Für TGF/Click-&-Create-
Dateien gilt das noch nicht, weil deren Parser das Flag nicht liest (Memories
of Bagman hat es gelöscht). Kasten wie im Original, unter Wine mit den
echten Schriften gemessen (South Park Ultra Frames 2, 58, 64 und AWESOME-O in
Systemschrift; Tic-Tac-Cartman mit Arial 21/27 px und 13 Kopien mit anderen
Schrifthöhen, Antworten 4–48 px, Frage 4–21 px – der Player trifft alle 18
Kästen auf den Pixel). Mit tq/ta = Zeilenhöhe von Frage und Antworten und
X = Breite des Buchstabens „X“ in der Antwortschrift (genau den misst das
Original):

- Fragezeile 3/2·tq hoch mit Rille darunter, Knöpfe 3/2·ta hoch (1 px
  weniger gezeichnet) und ein Viertel davon auseinander (mindestens 2).
- Randeinheit m = 3 · (X/2 abgerundet + 1): Systemschrift (X = 9) 15, Arial
  27 px (X = 17) 27, Arial 16 px 18, Arial 40 px 42. Ein Knopf ist so breit
  wie der breiteste Antworttext + 2 m, mindestens 64 (1 px weniger
  gezeichnet); links davon m + 1, rechts m.
- Breite = Knopf + 2 m, oder – wenn das mehr ist – Fragetext + 2·tq − 2; die
  Knöpfe füllen dann die Breite bis auf die Ränder.
- Beispiele: Ultra Frame 2 (Frage 189 px) 219×125 mit Knöpfen 188×23; Frame
  58 (Antwort 225 px) 285×185, Knöpfe 254; AWESOME-O 94×95, Knöpfe 63;
  Tic-Tac-Cartman (Frage 258 px) 304×173, Knöpfe 249×47, Ränder 28/27.
- Linke obere Ecke = Position der Aktion bzw. des Objekts.

Die früheren Maße (Rand aus dem Knopfabstand, Mindestbreite 64 + 8,
AWESOME-O 109 breit) stammten aus Wine-Bildern mit falscher Systemschrift.

**Maus auf Objekt** („Klick auf Objekt“, „Mauszeiger über Objekt“) ist
pixelgenau wie im Original (Cartman Goes Hunting): es zählt die feine
Kollisionsmaske des aktuellen Bildes; Objekte mit Box-Kollision und Objekte
ohne Bild (Texte, Zähler, Steuerelemente) behalten ihr Rechteck. Verborgene
Objekte bemerken die Maus wie sichtbare (Mini-View blendet seine Menüsymbole
per „Maus über Objekt“ ein und mit der Verneinung wieder aus). Tests und
Treiber klicken über `EventInterpreter.clickPoint(inst)` bzw. `cx`/`cy` aus
`__knp.objects()` auf einen deckenden Pixel.

Test-Hook: `index.html?game=<url>&autoplay=1&frame=N[&scale=int|fill|1][&seed=N][&lang=de|en]` lädt
Zip/EXE/MFA per fetch – auf demselben Weg wie eine in der Oberfläche gewählte
Datei (Spielsuche, Lade-Warteschlange) – und startet optional sofort (Frame
1-basiert);
`&with=a|b` lädt Nachbardateien mit, `&pick=main|Text` wählt bei mehreren
Spielen das oberste bzw. das passende.
`window.__knp` (`src/runtime/telemetry.js`) liefert Frame, Instanzen, gefangene
Laufzeitfehler, nicht implementierte Conditions/Actions/Expressions/Movements/
Objekttypen/Extensions und Audio-Ereignisse; `__knp.snapshot()` gibt alles als
JSON, `__knp.frameToClient(x, y)` rechnet Spielfeld- in Seitenkoordinaten um,
`__knp.ui` steuert Pause/Skalierung/Ton/Sprache (`setLang`, `getLang`).

## Aufbau

- `src/format/` — Parser: EXE-Overlay, PAME-Chunks (inkl. Entschlüsselung),
  Bild-/Sound-/Musik-Bänke, Frames, Objekte, Event-Tabelle; `mfa.js` für
  MFA-Quelldateien.
- `src/runtime/` — der eigentliche Interpreter: Frame-Loop, Objekt-Instanzen,
  Movements, Kollision, Event-Auswertung, Rendering (Canvas), Sound (WebAudio).
- `src/zip.js`, `src/format/inflate.js` — eigene Zip/DEFLATE-Implementierung,
  keine externen Abhängigkeiten.
- `test/` — Node-Testtreiber, die gegen die echten Spiele des Testkorpus
  laufen (`~/.cache/knp-testkorpus`, Node nur im Container, siehe unten).

## Tests

Node läuft nur in Docker; der Korpus wird nach `/k` gemountet:

```
docker run --rm --user $(id -u):$(id -g) -e HOME=/tmp --cpus 3 \
  --memory 3g --memory-swap 3g -v "$PWD":/app -v ~/.cache/knp-testkorpus:/k:ro \
  -w /app node:22-alpine node test/frame.test.mjs
```

Korpuspfad für alle Tests: Argument, sonst `KNP_KORPUS`, sonst
`/k/sp/SPGames_knp` (`test/korpus.mjs`); Einzeldatei-Tests nehmen ohne
Argument South Pong. Alle Tests laufen ohne Argument.

```
tools/test-all.sh [teilstring…]     # alle test/*.test.mjs im Container: eine Zeile
                                    # pro Test + Gesamtstatus, Exitcode 1 bei Fehler
                                    # (KNP_KORPUS = Host-Wurzel wie beim Sweep,
                                    # Logs in KNP_TEST_OUT, Standard /tmp/knp-tests)
node test/parse.mjs "/k/sp/SPGames_knp/South Pong/pong.exe"
node test/frame.test.mjs
node test/imagebank.test.mjs [exe] [dumpDir]
node test/audio.test.mjs [korpus]   # alle Sounds/MIDIs dekodieren, Sound-Semantik (stumm)
node test/fusion-kern.test.mjs      # schnelle Schleifen, „für jedes Objekt“, Timer setzen, LZ4,
                                          # Knöpfe/Listen und Erweiterungsliste aus MMF 1.5 (ohne Spiele)
node test/movements.test.mjs        # Movements ohne DOM (Hindernisse nur über
                                    # Kollisions-Events, wie in Clickteam/Anaconda)
...
```

Spiellogik:

```
node test/interpreter.test.mjs            # Pong-Verhaltenstest + alle Frames konstruieren
node test/census.mjs [--all]              # alle Conditions/Actions/Expressions/Objekttypen/
                                          # Movements/Extensions im Korpus vs. Implementierung
node test/dump-events.mjs <exe> [N|all] [--objects]   # Event-Tabelle lesbar ausgeben
node test/headless.mjs <exe|gam|cca|ordner>… [--frame N] [--seconds S] [--auto] [--script f.json]
                       [--watch Name,…] [--groups]   # Spiel ohne Browser (RuntimeCore) treiben
                                                     # (--watch Name$ = exakter Objektname; lädt wie der
                                                     # Browser: K&P-.gam mit Bänken, Installer-Ordner,
                                                     # Selbstentpacker; "frame" aus dem Skript gilt)
node test/knp.test.mjs [/k] [--parse-only] [--no-banks] [--seconds S] [filter…]
                                          # Klik & Play: Bänke der SP-Spiele gegen deren Fusion-
                                          # Konvertierung (pixel-/bytegleich), alle .gam/Installer/
                                          # Selbstentpacker unter relive/, knp/, silkys/, kgames/, tgf/
                                          # parsen und jeden Frame anspielen
node test/alle-frames.mjs <ordner> [teil] [teile] [sek/frame] [budget s] [muster]
                                          # jeden Frame jedes Titels anspielen; eine JSON-Zeile je Titel
node test/ext-module.test.mjs, test/modplayer.test.mjs   # Zusatzmodule und Modul-Musik (ohne Spiele)
node test/dump-events.mjs <installer-ordner|.gam> …        # auch Altformate (übersetzte Events)
node test/installers.test.mjs [/k]       # Setup Factory, GkSetup, MMF-1.x-Installer entpacken
                                          # (Listen, CRC), laden und kurz spielen; CnC2-Meldung
node test/extensions.test.mjs [/k]       # VFS/INI, Erweiterungsdaten, kcpop-Halt, KCINI/GFINI über
                                          # Neustart, Listen/Combo/Edit in SP Mario, ihwec, miniview,
                                          # vam, MQbeta1 (headless)
node test/apps.test.mjs [/k]             # Menüleiste, Unteranwendung, Programmstart, AVI,
                                          # MCI-Status, Ini Plus (sf2, ucp, nepro, pdo, wavedit, scombat)
node test/controls-info.test.mjs [/k]    # Tastenbelegung aus den Spieldaten (Sonic 3D, South Pong,
                                          # Kenny's Quest, Tic-Tac-Cartman, PacMan, mcad, tote Zeilen)
node test/original.test.mjs [/k]         # am Original (Wine) gemessene Regeln: Zeilenhöhen der
                                          # Kernschriften, Umbruch, Systemschrift, MMF-1.x-LOGFONT,
                                          # Frage-Objekt (Selbststart, Kastenmaße), pixelgenauer
                                          # Klick, Combo-Box-Typen
node test/oldformat.test.mjs [/k] [--parse-only] [--seconds S] [filter…]
                                          # TGF/CnC/MMF1-Kandidaten unter tgf/, relive/, silkys/,
                                          # knp/, kgames/ klassifizieren, parsen, jeden Frame anspielen
```

Szenarien (`tools/scenarios/*.json`): Schritte `key`/`hold`, `click`/`move`
(Spielfeldkoordinaten; mit `"window": true` Fensterkoordinaten), `clickObject`, `answer` (Frage-Objekt), `track`
(Objekt per Tasten einem anderen folgen lassen), `probe`; `expect` prüft
Score/Leben/Frames (`frames`, `notFrames`: 0-basiert; `minFrameStarts`/
`maxFrameStarts`: Framestarts inkl. Neustarts)/Objekte (`minCount`/`maxCount`,
`moved`/`still` gegenüber der ersten Probe, `xMin`/`xMax`, `direction`/
`directionNot`, Zählerwert `value`/`valueMin`/`valueMax`), Ton (`samplesMin`/`musicMin`:
gestartete Sounds/Musikstücke). `"seed": N` macht
`Math.random` reproduzierbar (Test-Hook `index.html?seed=N`), `"lang": "de"`
legt die Oberflächensprache fest (`?lang=de`; nötig für `clickText` auf
Ja/Nein usw.). Nur im Browser-Sweep:
`clickText`/`dblclickText` (Erweiterungs-Steuerelement, Listeneintrag,
Meldungsfenster-Knopf oder Menüeintrag nach Text ohne `&`/Kürzel bzw.
Objektname), `type` (Text ins
fokussierte Eingabefeld), `reload` (`{"frame": N}`: Seite neu laden,
`localStorage` bleibt) und `expect.js` (Seitenausdrücke, die am Ende wahr
sein müssen, z. B. über `__knp.runtime.vfs`). Tastennamen wie in `test/headless.mjs` (auch
`Insert`/`Einfg`, `Delete`/`Entf`, `Home`/`Pos1`, `End`, `PageUp`/`PageDown`,
`Numpad0`–`9`, F-Tasten, OEM-Tasten). `"until": "<Ausdruck>"` an einem
`key`-Schritt hält die Taste, bis der Seitenausdruck wahr ist (höchstens
`hold`); `{"t": …, "assert": "<Ausdruck>"}` muss zu diesem Zeitpunkt wahr
sein (beides auch headless, `__knp` = Telemetrie). `"clock": "ticks"`:
Zeiten in Spielzeit, Tasten gehen tick-genau über
`RuntimeCore.scheduleInput` – Browser und headless laufen dann gleich,
unabhängig von der Wanduhr (mousy, hansolor). Gleiches Format für `test/headless.mjs --script`
und `tools/browser-sweep.sh --scenario /app/tools/scenarios`. Hat ein Spiel
mehrere Szenarien, laufen alle (das erste unter `<spiel>/`, weitere unter
`<spiel>--<szenariodatei>/`).

### Browser-Sweep

```
tools/browser-sweep.sh                         # alle Spiele, je 20 s
tools/browser-sweep.sh --jobs 3 pong breakout  # Auswahl per Teilstring
tools/browser-sweep.sh --summary-only          # summary.txt neu bauen
```

Startet Headless-Chrome stumm im systemd-Scope (2 GB), Node im Container
(`node:22-alpine`), lädt jedes Spiel, klickt auf Instanzen und drückt Tasten,
macht Screenshots bei 1/8/20 s; ein Meldungsfenster (kcpop) beantwortet es
mit dem letzten Knopf (Nein/Abbrechen). Ausgabe (`KNP_SWEEP_OUT`, Standard
`/tmp/knp-sweep`): `<spiel>/report.json`, `<spiel>/t01.png …`, `summary.txt`.
Ports per `CHROME_PORT`/`HTTP_PORT` änderbar. Pro Spielordner wird eine
`.gam`/`.cca` bevorzugt, sonst die größte `.exe`/`.ccn`, sonst eine MFA.
Klik-&-Play-Ordner bekommen ihre Bänke mit (`index.html?game=…&with=a|b`),
Ordner mit `setup.bin` laden den Installer. `--stills N` speichert statt zu
spielen ein Standbild der ersten N Frames (`still-NN.png`, für Kontaktabzüge
mit `montage`).
Andere Korpusordner: per `KNP_EXTRA_MOUNT=<host>:<container>` einhängen und
`--corpus <container-pfad>` übergeben (ein Ordner mit Symlinks
`name -> /k/…` auf die Spieleordner genügt, auch Ordner mit Datei-Symlinks).
Den ganzen Korpus (Fusion, TGF/CnC, Klik & Play; lose `.gam` aus `relive/`
je mit ihren Bänken) als solchen Ordner baut `tools/korpus-links.sh`:

```
tools/korpus-links.sh /tmp/knp-alle
KNP_EXTRA_MOUNT=/tmp/knp-alle:/c tools/browser-sweep.sh --corpus /c
KNP_EXTRA_MOUNT=/tmp/knp-alle:/c tools/browser-sweep.sh --corpus /c --scenario /app/tools/scenarios
# zehn Titel von kliktopia.org (kliktopia-*.json; Ordnernamen siehe "dir"):
KNP_KORPUS=<ordner> tools/browser-sweep.sh --corpus /k/spiele --scenario /app/tools/scenarios
```

### Vergleich mit dem Original (Wine)

`tools/wine/` startet die Originale (32-Bit-EXE) unter Wine im Container und
stellt sie dem Player gegenüber. Einmalig `docker build --build-arg
WINE_BASE=<wine-image> -t knp-wine tools/wine` (Basis: ein Debian-/Ubuntu-Image
mit Wine i386 und Xvfb, dazu kommen xdotool/ImageMagick); Läufe
ohne Netz, als Nutzer, mit CPU-/Speichergrenze, ohne Ton, Windows-Kernschriften
des Hosts nur lesend eingehängt.

Textbreiten: FreeType hintet mit seinem Standard-Interpreter die
Zeichenvorschübe nicht, Wine misst Text dann breiter als Windows (Times New
Roman 16 px, 30 Zeichen: 214 statt 205 px) und bricht anders um. Die Skripte
setzen deshalb `FREETYPE_PROPERTIES=truetype:interpreter-version=35`; damit
liefert `GetCharWidth32` die Gerätebreiten (hdmx) der Schriften wie GDI. Ältere
Referenzbilder ohne diese Einstellung taugen nicht für Umbruchvergleiche.

Zeiten: `info.txt` nennt je Aufnahme und Aktion den Sollzeitpunkt (`t=`) und
die echte Zeit seit Erscheinen des Fensters (`ist=`). Eine Aufnahme dauert
0,08–0,16 s; dichte Zeitleisten hinken deshalb hinterher – immer mit `ist=`
rechnen. Für tickgenaue Messungen (Geschwindigkeit, Tickrate) schreibt
`KNP_WINEDEBUG=+timestamp,+bitblt` Wines Ablaufprotokoll nach
`wine-debug.log`; die Zeile `fenster-uhr` in `info.txt` legt dessen
Zeitstempel auf die Zeitleiste. Tasten kommen nur an, wenn der Mauszeiger im
Spielfenster steht, und zuverlässig nur als `keydown` … 0,3–0,5 s … `keyup`.

```
tools/wine/original.sh [--shots "1 8"] [--actions datei] [--client BxH|--offset X,Y] <spielordner> <exe> <aus>
                                            # Fensterbilder tNN.png (Sekunden ab Fenster) + info.txt
tools/wine/stapel.sh jobs.tsv <orig>        # viele Spiele (slug, Ordnername, Spielordner, exe), 2 parallel
tools/browser-sweep.sh --corpus /c --scenario /out/scen   # Player dazu: je Spiel ein Szenario
                                            # {"dir": …, "steps": [], "duration": 9, "seed": 1} -> t01/t08
tools/wine/vergleich.py <orig> <player> <aus> [--texte <ordner>] [--zeiten 1,8]
                                            # vergleich.tsv, paare/*.png, abzug-NN.png
node tools/wine/texte.mjs <spiel> [frame]   # Textobjekte eines Frames (Box, Schrift, Ausrichtung)
tools/wine/textboxen.py <orig.png> <player.png> <texte.tsv> <aus.png> [--nur Arial] [--bei x,y]
                                            # Textboxen nebeneinander + Tintenkasten relativ zur Box
```

Zeitleiste für `--actions` (Tasten/Klicks per xdotool, zusätzliche Aufnahmen):
siehe Kopf von `tools/wine/im-container.sh`. Eigenheiten von Wine, die keine
Player-Fehler sind: mit Menüleiste ist der Client-Bereich 1 px zu niedrig
(479 statt 480), fehlende Schriften ersetzt Wine wie Windows durch eine
Arial-ähnliche. CnC/TGF-Programme ohne beiliegende `CNCS32.dll`/`Cncs232.dll`
starten erst, wenn man die DLL aus einem Nachbarordner dazulegt.

Welche
Zeichenketten das Original ausmisst, zeigt `KNP_WINEDEBUG=+font`
(`GetTextExtentExPointW … returning BxH` in `wine-debug.log`, ~1,5 MB je
Lauf).

#### 16-Bit-Originale (Klik & Play)

`tools/wine/knp16/` startet die originalen K&P-Spiele (`.gam` mit `KNPG.DLL`
und `knps.dll`, 16 Bit) unter Wine. Einmalig `docker build --build-arg
WINE_BASE=<wine-image> -t knp-wine16 tools/wine/knp16`. Wine führt den `timeSetEvent`-Callback der
K&P-Laufzeit nicht aus, solange der Hauptthread den Win16Mutex hält – das
Spiel bliebe nach dem ersten Bild stehen; `patch_knps.py` erzeugt deshalb je
Lauf im Container eine Kopie von `knps.dll`, die beim Lesen des Zeitzählers
`PeekMessage` aufruft (die Spielgeschwindigkeit stimmt damit: 50 Schritte/s).
Eine `.gam` ohne eigene EXE läuft mit einer Kopie von `begone.exe`.

```
tools/wine/knp16/knp16.sh start <aus> GAMES="helico space" [SHOTS="3 8"]   # Startbilder + titel.txt
tools/wine/knp16/knp16.sh zeitleiste <aus> GAMES=helico N=20 DT=1 [KEYS=…] [CROP=…] [RS=40%]
tools/wine/knp16/knp16.sh wechsel <aus> GAMES=begone DUR=14 [CROP=400x300+200+150]
                                            # Zeitpunkte, an denen sich der Ausschnitt ändert
tools/wine/knp16/knp16.sh eingabe <aus> SPEC=tools/wine/knp16/eingabe-beispiel.txt
                                            # je Zeile spiel|sekunden|tasten (xdotool)
```

Zeiten zählen ab Erscheinen des Fensters, Bildschirm 800x600 (Spielfeld
640x480 liegt bei +80+60, mit Rahmen/Menü etwas tiefer). Höchstens ein
Container gleichzeitig, wenn Zeiten gemessen werden.

#### Ton des Originals

`tools/wine/ton/` misst, was das Original wann abspielt: Wine läuft im
Container mit einer PulseAudio-Null-Senke (kein Tongerät, auf dem Rechner ist
nichts zu hören). Einmalig je Basis-Image bauen, dann messen:

```
docker build --build-arg WINE_BASE=knp-wine   -t knp-ton   tools/wine/ton
docker build --build-arg WINE_BASE=knp-wine16 -t knp-ton16 tools/wine/ton
tools/wine/ton/ton.sh [--dauer S] [--actions datei] <spielordner> <exe> <aus>
tools/wine/ton/ton.sh --knp16 [...] <ordner> <stamm> <aus>
node tools/wine/ton/player.mjs <spiel> <szenario.json> [--wine]   # Player-Protokoll bzw. Zeitleiste
```

Ausgabe: `ereignisse.tsv` (Start/Stopp je Sample mit Zeit, Abtastrate, Bits,
Lautstärke, Laufzeit; MCI-Befehle der Musik) und `einsaetze.tsv` (hörbare
Abschnitte des Mitschnitts); die Aufnahme selbst wird gelöscht
(`KNP_TON_WAV=1` behält sie). Der Player schreibt dasselbe als
`__knp.audio.protokoll` (auch in `report.json` des Sweeps). Grenzen:
Samplenamen sind nur über Format und Länge zuzuordnen; Musikklang, -schleife
und -ende sind nicht messbar, weil Wine keinen MIDI-Synthesizer hat. Ein
Musik- oder Samplestart kann das Original unter Wine 0,4–1,1 s anhalten –
Zeiten über solche Stellen hinweg abschnittsweise ausrichten.

### UI-/Eingabe-Check

```
tools/ui-check.sh          # prüft dist/knp-player.html per file://
tools/ui-check.sh --dev    # prüft index.html über HTTP
```

Lädt Spiele per Datei-Eingabe (auch eine selbstentpackende EXE mit genau
einem Spiel, tgf/tgfcnc/htflip.exe, und ein Archiv ohne Spiel: Meldung in der
Oberflächensprache), Zip mit zwei Spielen (Auswahlliste) und
Ordner (auch den TGF-Installer-Ordner tgf/mcad: Lage der HTML-Steuerelemente
in allen Skalierungen, verschoben und im Vollbild, Tippen ins Eingabefeld), klickt per CDP auf Objektmitten bei mehreren Fenstergrößen,
Skalierungen, im Vollbild, bei zentriertem und bei gescrolltem Frame und
prüft, dass der Klick in Spielfeldkoordinaten im Objekt landet; außerdem
Menüklick -> Frame-Wechsel, Pause, VK-Codes und Tasten-Loslassen bei
Fokusverlust. Sprache: Browser auf en-US bzw. de-DE (CDP
`Emulation.setUserAgentOverride` mit `acceptLanguage`) ergibt Englisch bzw.
Deutsch; der Wechsel über das Auswahlfeld wirkt sofort, ohne das laufende
Spiel anzuhalten, und bleibt nach Neuladen; die Leiste bleibt bei 720–1280 px
einzeilig (darunter nie mehr Reihen auf Englisch als auf Deutsch), nichts wird
abgeschnitten. Tastenbelegung: Knopf öffnet/schließt (auch Esc), Sonic 3D
Frame 1 zeigt „S (Feuer 2)“ -> „nächster Bildschirm“, Tasten erreichen das
Spiel bei offener Einblendung nicht, danach wieder; Neustart schließt sie,
Pause des Nutzers und Pause der Einblendung heben sich nicht auf; Sammlung: Spieleliste und
darunter „Frames von …“, auch bei langen Listen in niedrigen Fenstern.
Ausgabe/Screenshots in `KNP_UI_OUT` (Standard `/tmp/knp-ui-check`).

### Firefox

Dieselben Prüfungen laufen mit dem Schalter `--firefox` in einem echten
Firefox (headless), ferngesteuert über WebDriver BiDi:

```
tools/ui-check.sh --firefox                 # dist/knp-player.html per file://
tools/browser-sweep.sh --firefox …          # alle Sweep-Optionen, z. B.
KNP_EXTRA_MOUNT=/tmp/knp-alle:/c tools/browser-sweep.sh --firefox --corpus /c --scenario /app/tools/scenarios
```

Firefox und `geckodriver` laufen in einem Container
(`tools/firefox/container.sh`): ohne Netz (`--network none`), ohne Tongerät,
als Nutzer, mit `--cpus 2 --memory 2g --memory-swap 2g --shm-size 1g`. Der
Node-Container mit dem Treiber (und beim Sweep dem Testserver) hängt sich in
denselben Netz-Namensraum; beide sprechen nur über `127.0.0.1` miteinander,
auf dem Host wird kein Port geöffnet. Das Firefox des Hosts und seine Profile
werden nicht benutzt (Profil in `/tmp` des Containers).

Image: jedes mit `firefox` und `geckodriver` im `PATH`, Standard
`selenium/standalone-firefox:latest` (`docker pull`), anderes per
`FIREFOX_IMAGE=…`; ein eigener Bau ist nicht nötig, weil nur diese beiden
Programme gestartet werden (`--entrypoint`). Die Schriften des Hosts
(`KNP_FONTS`, Standard `/usr/share/fonts`, dazu `/etc/fonts`) werden nur
lesend eingehängt, damit Firefox dieselben Schriften findet wie der Chrome
des Hosts; `KNP_FONTS=none` nimmt die des Images. Weitere Umgebung:
`WEBDRIVER_PORT` (4444), `FIREFOX_CPUS`, `FIREFOX_MEMORY`.

Aufbau: `tools/ui-check.mjs` und `tools/browser-sweep.mjs` rufen den Browser
nur über eine kleine Treiber-Schicht auf (Seite laden, Skript auswerten,
Tasten, Maus, Datei hochladen, Bildschirmfoto, Fenstergröße, Konsolenfehler);
für Chrome steckt dahinter das DevTools-Protokoll wie bisher, für Firefox
`tools/firefox/bidi.mjs` (Sitzung über HTTP, alles Weitere über den
BiDi-WebSocket; keine npm-Pakete). Den WebSocket spricht `bidi.mjs` selbst
(kleiner Client auf `node:net`), nicht über das eingebaute `WebSocket` von
Node: dem gehen in Node 22 nach 4096 gesendeten Nachrichten je Prozess die
Masken aus, Firefox trennt dann die Verbindung (Code 1006) und jede neue aus
demselben Prozess – ein Sweep sendet so viele Befehle in wenigen Minuten.
Tasten und Mausklicks sind in Firefox
echte Eingaben (`input.performActions`): Firefox bildet `code`/`key` selbst,
die Tastentabelle des UI-Checks (87 Tasten -> VK-Code, in beiden Browsern)
prüft das.

Grenzen des Firefox-Laufs:

- Einen Ordner kann WebDriver nicht in eine Datei-Eingabe legen. Die
  Ordner-Prüfungen des UI-Checks geben deshalb die Dateien des Ordners einzeln
  hinein (ohne `webkitRelativePath`); Ordner per Ziehen und der
  Ordner-Dialog selbst sind nicht abgedeckt.
- CapsLock, NumLock und Rollen gibt es in WebDriver nicht.
- Kein `--dev` beim UI-Check (index.html über HTTP prüft der Sweep), kein
  Absturz-Ereignis (ein abgestürzter Tab erscheint als `hung`).
- Ein Spiel zur Zeit (`--jobs` wird auf 1 gesetzt), jedes in einem neuen Tab
  im Vordergrund mit eigenem Container-Kontext (`localStorage` getrennt). Ein
  Tab im Hintergrund bekäme keine Animationsbilder, und ein zweites Fenster
  hilft nicht: Headless-Firefox setzt nur ein Fenster zusammen, die
  Canvas-Bilder einer Seite in einem weiteren stauen sich in deren
  Inhaltsprozess (rund 100 MB je Sekunde, bis die Speichergrenze ihn beendet).
  Ein voller Szenario-Lauf dauert so etwa doppelt so lang wie in Chrome mit
  `--jobs 2`.
- Antwortet Firefox nicht mehr (Verbindung weg, Zeitüberschreitung beim
  Öffnen eines Tabs), beginnt der Sweep eine neue Sitzung und macht mit dem
  nächsten Spiel weiter; das betroffene Spiel steht als `hung` oder
  `harness-error` im Bericht.
- Szenarien nach Wanduhr können anders ausgehen als in Chrome (Laden dauert
  im Container mit 2 CPUs länger), solche mit `"clock": "ticks"` nicht –
  solange nichts außerhalb der Spiellogik Zufallszahlen aus `Math.random`
  zieht (der Abtastrate nach: Firefox ohne Tongerät 44100 Hz, Chrome auf dem
  Host meist 48000 Hz).
- Ton: ohne Tongerät läuft der `AudioContext` trotzdem (Zeit läuft, Sounds
  werden dekodiert und gestartet); gehört wird nichts.

#### Bildvergleich Chrome gegen Firefox

```
KNP_SWEEP_OUT=/tmp/knp-cr tools/browser-sweep.sh --seed 1 --freeze 100,250 [--corpus /c] [spiel…]
KNP_SWEEP_OUT=/tmp/knp-ff tools/browser-sweep.sh --firefox --seed 1 --freeze 100,250 [--corpus /c] [spiel…]
tools/firefox-vergleich.sh /tmp/knp-cr /tmp/knp-ff /tmp/knp-vergleich [--schwelle 32] [--nachbar 1] [--paare 60] [--muster canvas]
```

`--freeze N[,M…]` hält das Spiel selbst bei diesen Ticks seit Start an (ohne
Eingaben; mit `--scenario` laufen die Tasten von `"clock": "ticks"`-Szenarien
tick-genau mit) und speichert je ein Bild der Seite (`tick-NNNN.png`: Canvas
samt Menüleiste und HTML-Steuerelementen, Fenster in beiden Browsern
1280x800) und des Canvas allein (`tick-NNNN-canvas.png`). Mit `--seed` ist
der Spielzustand an einem Tick in beiden Browsern derselbe; was dann noch
abweicht, ist Darstellung. `tools/firefox-vergleich.sh` vergleicht
gleichnamige Bilder Pixel für Pixel (`vergleich.tsv`, nach Anteil
abweichender Pixel sortiert; `paare/`: A | B | Abweichung in Rot). Ein Pixel
zählt nur, wenn auch im Umkreis von `--nachbar` Pixeln (Standard 1) des
anderen Bildes keines passt: anders geglättete Schriftkanten (Chrome glättet
farbig, Firefox headless in Graustufen) fallen so heraus, verschobener, anders
umbrochener oder abgeschnittener Text nicht.

Was nach dem Vergleich bleibt und nicht am Player liegt: Schriftkanten und
Hinting (einzelne Pixel, Text bis 1 px höher oder tiefer) und die Lage eines
Fensters mit ungerader Breite (halbe Pixel runden die Browser verschieden).
Was am Player lag, steht im Kommentar an der Stelle
(`widgets.js`: Kantenfarben statt `inset`/`outset`, feste Zeilenhöhe in
`cssFont`).

Rollbalken (Stand nach dem vollen Vergleich aller 303 ladbaren Spiele): Die
Balken der Listen,
Eingabefelder und Combo-Listen sind eigene Elemente (`widgets.js`
`ScrollBars`), in Chrome und Firefox dieselben – 16 px, Pfeilknöpfe, Spur im
Raster, Schieber so lang wie der sichtbare Anteil (Länge und Lage nach der
Rechnung, mit der Chrome einen Balken auslegt; mindestens 8 px). Das rollende
Element behält sein eigenes Rollen (Mausrad, Tasten, Textmarke,
`scrollIntoView`), seine Browser-Balken sind aus (`scrollbar-width: none`).
Platz für einen Balken ist ein um 16 px breiterer, durchsichtiger Rand des
Elements: `clientWidth`/`clientHeight` sind dieselben wie mit einem echten
Balken, und nichts liegt je unter dem Balken. Ein Kasten direkt hinter dem
Element im DOM, auf demselben Rechteck und für die Maus durchlässig, zeichnet
den Rahmen des Elements (ein breiter Rand hätte schräge Ecken) und trägt die
Balken: Ziehen des Schiebers, Pfeil = eine Zeile (waagerecht eine
Zeichenbreite), Spur = eine Seite weniger eine Zeile, gehalten nach 400 ms
alle 50 ms; ein Klick auf den Balken nimmt dem Feld weder den Fokus noch
erreicht er das Spiel. Art `scroll` (Stil-Flag des Objekts): Balken immer da,
ohne Schieber, solange alles passt; `auto` (Klappliste der Combo-Box): nur,
wenn es etwas zu rollen gibt. Prüfungen in beiden Browsern:
`tools/scenarios/nepro-rollbalken-schieber.json` und
`nepro-frameeditor-liste-rollen.json` (Maße, Schieberlage nach Pfeil, Spur,
Ziehen, Ende; Klappliste) und der Abschnitt „Rollbalken“ von
`tools/ui-check.sh` (echte Maus: Ziehen, gehaltener Pfeil, Mausrad über Feld
und Balken, Bild-ab, bei gebrochener Skalierung). Aus demselben Vergleich:
`fitCanvas` legt die Canvas-Ecke auf ganze Pixel (bei ungeradem Rest saß der
Canvas auf einem halben Pixel; Chrome rundet `offsetTop` auf, Firefox ab,
Menüleiste und Steuerelemente lagen 1 px auseinander), das Meldungsfenster
sitzt auf ganzen Pixeln mit festen Zeilenhöhen, und `setFont` gleicht bei
Bitmapschriften fester Breite die Spalte über den Zeichenabstand an (Fixedsys
8 px: Chrome setzt die Ersatzschrift 7,998 px breit, Firefox 7,8 px). Was
bleibt, ist Schrift: Kanten und Lage einzelner Glyphen (im Canvas, in der
Menüleiste und in Steuerelementen, Text bis 1 px höher oder tiefer; ein
skalierter Canvas vergrößert das im Seitenbild) und Schriften mit nur einem
Schnitt, die fett oder kursiv verlangt werden (Impact, Arial Black): die
Browser bilden den fehlenden Schnitt verschieden nach (Firefox verbreitert
fette Zeichen, Chrome nicht, beide verfehlen die GDI-Breite: Impact fett
20 px 304 bzw. 290 statt 316 px). Im Canvas gleicht `drawTextBox` solche
Wörter über den Zeichenabstand auf ihre GDI-Breite aus (`syntheticStyle`);
gemessen danach höchstens 1 px Unterschied zwischen den Browsern.

## Referenzen

Formate und Laufzeitverhalten portiert aus den Open-Source-Projekten
[CTFAK 2.0](https://github.com/CTFAK/CTFAK2.0) (C#, CF2.5-Decompiler) und
[Anaconda/mmfparser](https://github.com/Matt-Esch/anaconda) (Python,
MMF2-Runtime) samt dem darin enthaltenen Chowdren (Zusatzmodule).
