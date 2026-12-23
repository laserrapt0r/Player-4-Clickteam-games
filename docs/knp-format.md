# Klik & Play 1 – Dateiformate

Rekonstruiert aus dem Testkorpus (keine öffentliche Dokumentation; NebulaFD
kennt nur Kopf/Frames/Bänke). Code: `src/format/knp.js` (Spieldatei),
`knpbanks.js` (Bänke), `knppicture.js` (Bild-/Animations-Frames),
`oldevents.js` (Events, gemeinsam mit TGF/CnC/MMF1), `knpinstall.js`
(Installer), `knpload.js` (Dateisammlung: Bänke, Installer, Selbstentpacker),
`lzhuf.js`, `lha.js`. Alle Werte little-endian.

Verifikation: `test/knp.test.mjs` vergleicht die Originalbänke der 62
SP-Spiele (`sp/SPGames_knp/*`) mit deren Fusion-2.5-Konvertierung (Bilder
pixelgleich inkl. Hotspot/Aktionspunkt, Sounds/MIDI bytegleich) und spielt
alle K&P-Spiele des Korpus headless an. Die Event-Übersetzung ist an den
beiden SP-Spielen geprüft, deren `.gam` im Installer-`.dat` liegt
(South Park Go Karts, South Park Soccer): bis auf die von Fusion beim Import
entfernten Leerzeilen sind alle Eventzeilen identisch.

## Dateien eines Spiels

| Datei | Inhalt |
|---|---|
| `<name>.gam` | Kopf, Frames, Objekte, Platzierungen, Events |
| `<name>.img` | Bildbank |
| `<name>.snd` | Soundbank (WAVE) |
| `<name>.mus` | Musikbank (MIDI) |
| `<name>.mtf` | Fontbank |
| `<name>.exe` | nur die Laufzeit (~62 KB, enthält „Klik & Play“) |

Ein Spiel ohne `.img` lädt, zeigt aber keine Objekte. Die EXE neben der
`.gam` ist immer nur die Laufzeit; der Player lädt dann die `.gam` mit
gleichem Stamm (`knpGamFor`).

## .gam

Magie `GAME` (oder `PAME` = geschützt), u16 Version `0x0126`.

Kopf (absolute Offsets): `char name[80]` @6, `author[80]` @0x56,
`company[80]` @0xA6, u16 Grafikmodus @0xF6 (3 = 256 Farben, 5 = 16
Farben, 6 = 15 Bit, wie der Bildmodus der Bänke), u16 Fensterbreite/-höhe
@0xF8/0xFA, RGB0 Randfarbe @0xFC, u16 Anwendungs-Flags @0x100 (siehe
„Menüleiste“; 0x400 = Samples mischen, siehe „Samples“), u16 Steuerungsart[4]
@0x108, u16 Tasten[4][6] @0x110 (hoch, runter, links, rechts, Feuer 1,
Feuer 2), i32 Leben @0x140 (+min/max), i32 Punkte @0x14C (+min/max),
u32 Offset der Spielpalette @0x158 (zeigt auf die Vorschau-DIB: 40-Byte-
BITMAPINFOHEADER, dann 256 × BGR0), u16 Frameanzahl @0x15C, u32 Frame-Offsets[256] @0x162 (Eintrag 0 = Icon
bei 0x766, Frame k bei Eintrag k + 1), u16 Frame-Handles[256] @0x566
(Handle → Frame-Index, 0xFFFF = frei; „Gehe zu Frame“ speichert das
Handle, z. B. 3dbounce [0,3,4,2,1,5], K&PTRIS [1,0], wie die
FrameHandles von Fusion). 0x766: 32×32-4-Bit-Icon + Maske,
0x9E6: 128×96-Vorschau-DIB.

Geschützte Dateien (`PAME`): kein Icon/keine Vorschau (Eintrag 0 = 0, Frame 1
liegt bei 0x766), Framenamen leer, Objekte ohne Editor-Symbol (siehe unten);
sonst identisch.

### Frame

Offsets relativ zum Framestart: u16 Breite/Höhe @4/6, `char name[32]` @8,
`password[10]` @0x28, u16 Art @0x32 (1 Level, 2 Bild, 3 FLI/FLC-Animation),
u16 Nummer @0x34, u32 Datengröße @0x38 (0 = leerer Frame; danach eine
64×48-Vorschau-DIB), u16 Anzeigedauer in Sekunden @0x3C (nur Bild-/
Animationsframes), u16 Platzierungsanzahl @0x70, u16 Objektanzahl @0x76,
Objekte ab 0x7C.

Bildframes (Art 2) tragen ab 0x78 eine GIF-, PCX- oder BMP-Datei,
Animationsframes (Art 3) eine Autodesk-FLI/FLC (`u32 size, u16 0xAF11/
0xAF12, …`). Der Player macht daraus ein Vollbild-Objekt und Events. Am
Original gemessen (`tools/wine/knp16`):

- Anzeigedauer N > 0: der Frame endet nach N Sekunden. Eine Animation läuft
  einmal und bleibt auf dem letzten Bild stehen (begone Frame 1, Wert 11:
  4,1 s Animation, Wechsel bei 11,0 s; begone2 „logo6“, Wert 5: 5,0 s); ein
  Bild steht N Sekunden (begone2 „scenec“, Wert 10: Wechsel bei 9,9 s).
- N = 0: eine Animation endet mit ihrem letzten Bild (seawar Frame 1), ein
  Bild wartet auf den Klick (galac-Karten; am Original nicht geprüft).
- Ein Mausklick beendet beide sofort – auch mitten in der Animation. Tasten
  tun nichts (Leertaste, Return, Esc, Buchstabe; während der Animation, in
  der Haltezeit und im Bildframe geprüft).
- Die Menüleiste fehlt in diesen Frames (begone: Frame 1 ohne, Frame 2 mit).

### Objekte

0x3E-Byte-Kopf: `char name[22]`, u16 ?, RGB0 Farbe 1 @0x18, Farbe 2 @0x1C,
u16 Füllart @0x20 (siehe „Füllart“), u16 Breite/Höhe
@0x22/0x24, u8 Typ @0x2A (0 Quick Backdrop, 1 Backdrop, 2 Active, 3 Text,
4 Frage, 5 Punkte, 6 Leben, 7 Zähler, 0xFF gelöscht = nur Kopf), u8
Hindernis/Flags @0x2B (Bit 0x08 bei Text/Frage: nicht beim Framestart
zeigen, nur per „Text anzeigen“/„Frage stellen“/„Objekt erzeugen“; eine
am Start sichtbare Frage stellt sich sofort, eine per Event erzeugte
ebenfalls – nur Klik & Play: TGF/CnC fragen nur per Event, Memories of
Bagman hat seine „GAME OVER“-Frage sichtbar im Level), u16 Eventnummer @0x32, u16 Bild @0x36 (Backdrop-Bild
bzw. Motiv des Quick Backdrops). Danach u16 Größe + Objektdatenblock im
Layout von The Games Factory (Prüfsumme, Offsets für Movement,
Animationen, Version 0x113, Zählerwert, Text/Anzeige; Leser aus `tgf.js`;
Anzeigeblock von Punkte/Leben/Zähler: u16 Anzeigeart, u16 Spieler 1–4 bei
Punkte/Leben – pax zeigt die Schwierigkeit als Punkte von Spieler 3,
Pong 2000 „Score 2“ von Spieler 2),
danach das Editor-Symbol als Bildeintrag (24-Byte-Kopf + Daten; fehlt in
geschützten Dateien).

Füllart (Quick Backdrop im Kopf @0x20, Balkenanzeige im Anzeigeblock; in
TGF/CnC dasselbe Wort): Low-Nibble 0/1 = einfarbig Farbe 1, 2 = Verlauf
Farbe 1 → Farbe 2, **von oben nach unten**; mit Bit 0x10 **von links nach
rechts**. Am Original: LEFTFLY1 (beide Quick Backdrops 0x02: oben → unten),
3dbounce Frame 2 (0x02: blau oben, cyan unten), CnC „Sword of Darkness“
Frame 3 (0x12: hellgrau links → dunkelgrau rechts, 0x02: schwarz oben → rot
unten). Bit 0x20 blendet einen Quick Backdrop in Klik & Play nicht aus
(3dbounce Frame 1, 0x22, zeigt seinen Verlauf – gerastert statt in Streifen;
klkaPD 0x30 schwarz); für TGF/CnC nimmt der Player bei 0x20 weiterhin „keine
Füllung“ an (am Original nicht geprüft). Bit 0x100 (nur bei Balken) ist
ungeklärt.

Balkenanzeigen (Zähler mit Anzeigeart 2 = senkrecht, 3 = waagrecht): der
Anzeigeblock ist 14 Byte lang – u16 Anzeigeart, u16 1, RGB0 Farbe 1 @4, RGB0
Farbe 2 @8, u16 Füllart @12. Waagrechte Balken tragen immer 0x10, der
Verlauf folgt also der Balkenrichtung. Bit 0x20 kehrt die Füllrichtung um:
der Ladebalken von 3dbounce Frame 2 (0x22) wächst von oben nach unten, die
Tankanzeigen von helico (0x100) leeren sich von oben. Am Original: helico
Frame 2 (Rockets 0,243,227; Tanks gelb; Dammages rot – einfarbig), space
Frame 2 (rot oben → gelb unten), BAR (Flasche gelb). Der Player gibt Farben,
Verlauf und Umkehr in der Form der Fusion-Zähler weiter (`counters.shape`,
`counters.inverse`).

Text: ein Textobjekt hat **eine** Schrift und **eine** Farbe – die des
ersten Absatzes. Die Sätze der weiteren Absätze tragen nur Füllwerte
(Schrift 0xFFFF im zweiten, 0 ab dem dritten, Farbe 0,0,128; so in fast
allen Folgeabsätzen des Korpus) und werden vom Original nicht benutzt (space
Frame 1: „Press Space to start“ rot und groß wie Absatz 1; helico Frame 2:
alle Meldungen in der Kursiven von Absatz 1). Bei Frage-Objekten trägt
Absatz 2 (erste Antwort) Schrift und Farbe aller Antworten. Der Leser
(`knpParagraphs`) trägt die Werte entsprechend nach.

Pfadbewegung: die Pause eines Knotens zählt **1/10 s** (helico Frame 1: fünf
Halte mit Wert 10 dauern je 1,0 s; prowler Frame 1: Wert 20, erste Bewegung
nach 99–100 Ticks). The Games Factory/Click & Create rechnen genauso
(Komando Kent X2 Frame 2, 32 Bit: Wert 10 = 1,0 s), Fusion 2.5 dagegen in
1/50 s (Kenny Kong Racing: Werte 10/20/30/40 = Abstände von 0,2 s). Der
Leser rechnet für K&P und TGF/CnC auf 1/50 s um (MMF 1.x: nicht gemessen,
unverändert). An Knoten hält die Laufzeit nicht für den Rest des Ticks an:
sie läuft im selben Tick auf dem nächsten Abschnitt weiter (prowler: das
Logo kehrt nach 353 px Fall innerhalb des Ticks um), aber nicht zeitgenau.

**Regel der Laufzeiten vor Fusion 2**, allein aus Messungen hergeleitet (ohne
Blick in den Maschinencode). v = Tempo (1/8 px je Tick), w = Tempo des neuen
Abschnitts, Zeit Z in 1/256 Ticks, jeder Tick beginnt mit Z = 256:

1. Solange Z > 0: bis Tempo 64 einen ganzen Tick weit gehen (v/8 px, Z −= 256),
   darüber genau 8 px (Z −= ⌊16384/v⌋).
2. Wird dabei ein Knoten um e px überschritten, kommt nur der Bruchteil von e
   als Zeit zurück: Z += ⌊frac(e) · 256 / (v/8)⌋. Dann
   - ⌊e⌋ ≥ 1: noch ⌊w · (2048·⌊e⌋ − Z) / 65536⌋ px (also rund ⌊e⌋ · w/32) und
     der Bruchteil von −Z·w/2048; Tickende;
   - ⌊e⌋ = 0, Z > 0, w ≠ v: noch Z·w/2048 px; Tickende;
   - ⌊e⌋ = 0, Z > 0, w = v: weiter mit 1 (daher ein ganzer Zusatztick);
   - ⌊e⌋ = 0, Z ≤ 0: nur der Bruchteil von −Z·w/2048 (bei Z = 0 steht das
     Objekt auf dem Knoten).
3. Ist Z ohne Knoten unter 0 geraten, kommt der Bruchteil von −Z·v/2048 dazu.
   Über Tempo 64 ergibt das unabhängig vom Tempo 16 bis 17 px je Tick.
4. Erreicht ein solcher Rest (2 oder 3) den nächsten Knoten, endet der Tick
   auf ihm.

Innerhalb eines Abschnitts ist die Lage ⌊cos · ⌊Weg⌋⌋ bzw. ⌊sin · ⌊Weg⌋⌋, also
abgerundet und nicht Richtung null abgeschnitten.

Messverfahren: Pfade im Spiel durch Abschnitte bekannter Länge und bekannten
Tempos ersetzt, Lage je Tick aus dem Zeichenprotokoll. Für den Bruchteil
folgt auf den Knoten ein langsamer Abschnitt (an den Ticks, in denen er ein
Pixel weiterrückt, ist der Bruchteil ablesbar); eine Pause davor setzt den
Zustand zurück. Vergleich mit dem Player:

- Klik & Play (16 Bit, The Jedi's Confrontation Frame 6): 19 Reihen, 816 von
  816 Ticks exakt. Unveränderter Pfad (72 Abschnitte): 382 von 443
  Zeichenrechtecken gleich; die übrigen liegen an Richtungswechseln, weil
  das Original dort das neue Bild einen Tick später als die neue Lage zeigt
  (so gerechnet 439 von 443). Dieser Bildverzug ist nicht umgesetzt.
- Click & Create (32 Bit, Mr Hankey Saves Christmas Frame 1; Pfade liegen in
  der `.cca` unkomprimiert): 27 Reihen, 1426 von 1426 Ticks (Tempo 13–100);
  864 einzelne Knoten mit 4570 Ticks (Tempo 13–120 auf 3–100) alle exakt.
  Unveränderte Pfade der drei Schneeflocken: in allen 470 Ticks gleich, in
  denen ihr Rechteck frei sichtbar ist.
- MMF 1.x (`Mini Man.ccn` an der EXE-Laufzeit von Lazer Lounge, Pfadobjekt als
  unkomprimierter Chunk eingesetzt): alle sechs Reihen über die ganze
  Aufnahme (208 bzw. 281 Ticks) auf höchstens 1 px Rechteckbreite gleich.
- The Games Factory: keine lauffähige Laufzeit im Korpus, wegen der gleichen
  Regel davor und danach übernommen.
- Fusion 2.5: zeitgenau (Vorspänne von South Park Ice Hockey, South Park
  Arcade 1 und 3 unverändert: höchstens 2 px Abweichung, Tempo 10–95).

Umsetzung: `Path.moveOld`.

### Platzierungen

u16 Tabellenanzahl, u32 Tabelle[n], dann 32-Byte-Sätze: u16 Objekt, i16 x,
i16 y, u8 Typ, u8 Flags, …, u16 Eventnummer @12; Quick Backdrops: RGB0
@0x10/0x14 (oft veraltet – maßgeblich sind Kopf-Farben), u16 Füllart @0x18,
u16 Breite/Höhe @0x1A/0x1C (maßgeblich); u16 Eltern @0x1E: 0xFFFF =
normales Objekt, sonst die Position einer „Objekt erzeugen“-Aktion, die
beim Framestart **nicht** entsteht – 0xFFFE absolut, sonst relativ zum
Objekt mit diesem Listenindex (x/y dann meist 0,0). Fusion übernimmt sie
als Instanzen mit parentType 1 (Frame) bzw. 2 (Objekt), z. B. SP Go Karts;
TGF/CnC haben dasselbe Satzformat und Feld (ZEB, poofwars, Vamp).

### Events

`'Fra\0'`, u16 0x0113, u16 Größe, dann Gruppen im TGF-Schema
(`oldevents.js`, Variante `knp`):

- Gruppe: i16 −Größe, u8 Bedingungen, u8 Aktionen, u16 Flags, i16 restrict,
  i16 restrictCpt – **10 Byte** (TGF/CnC: 14, mit identifier/undo).
- Bedingung/Aktion wie TGF: u16 Größe, i8 Objekttyp, i8 Nummer, u16
  Objekt, i16 objectInfoList, u8 Flags, u8 otherFlags, u8 Parameterzahl,
  u8 defType (+ i16 identifier bei Bedingungen).
- Parameter: u16 Größe, u16 Code, Nutzdaten wie TGF, mit Ausnahmen:
  - Code 1 (Objekt): nur i16 objectInfoList + u16 Objekt (kein Typwort;
    der Typ kommt aus der Objektliste des Frames).
  - Code 6/7 (Sample/Musik): i16 Handle, u16 Flags, 2 Leerbytes, Name.
  - Code 30 (Text anzeigen/blinken an): Position (wie Code 16), u16 ?, dann
    u16 **Absatz** (0-basiert). 1467 der 1469 Werte im Korpus liegen in der
    Absatzliste ihres Textobjekts (862 ≠ 0). Am Original: helico Frame 2
    beginnt mit Absatz 9 „You have 7 mn to rescue 10 hostages !“, nach gut
    4 s folgt die Leerzeile (Absatz 8). Der Leser reicht den Absatz als
    zweiten Parameter weiter (Position, Absatz[, Blinkzeit]), wie ihn die
    späteren Produkte speichern.
    „Text blinken“ bei „Start des Frames“ auf einen Text mit Bit 0x08 (QBRTOLD
    Frame 1, Intervall 1 s): im Original an 0–1 s, aus 1–2 s, an 2–3 s – das
    Blinken beginnt sichtbar. (Click & Create mitten im Frame, Wipe 'em!
    Frame 2: die Aktion zeichnet nichts, der Text erscheint erst zwei
    Intervalle später – `actions.js displayText`.)
- Ausdrücke (Codes 15, 22, 23, …): i16 Vergleich, dann Token **ohne
  Größenfeld**: i8 Typ, i8 Nummer; Typ 0 (Operatoren, 0/0 = Ende) hat
  keine Nutzdaten, alle anderen Token 8 Byte: Objekte u16 Objekt + i16
  objectInfoList, Spieler (−7) u16 Spieler, Zahl (−1/0) und Zufall (−1/1,
  wird zu `Random(n)`) i32 @+4. Geprüft an allen 12 363 Ausdrücken des
  Korpus (jeder endet exakt am Parameterende).
- ACE-Nummern: die Klik-&-Play-Nummern, die auch TGF/CnC verwenden
  (Tabellen in `oldevents.js`). Active-Ausdruck 6 ist die Objektanzahl
  (Q*bert `PAD COUNT = Anzahl(pad)`, pax `# of dots`, TGF kentx2/bagman),
  nicht die Animationsnummer; 9 kommt im Korpus nicht vor. Neu nur Active-Aktion 33 (ohne Parameter,
  nur in kgames): „Positionen tauschen“ (Fusion SwapPosition) – steht
  immer an zwei Objekten einer Zeile mit Gruppenflag 0x10 (Shuffle), das
  Fusion genau dafür setzt (Hamster/Kirby: Verwandlung = Platz tauschen
  mit der zweiten Gestalt, alte Gestalt zerstören).
- Leere Zeilen (Aktion −1/0 bzw. −1/1) sind No-ops; Fusion entfernt sie beim
  Import.
- Zeitbedingungen „Timer größer/kleiner als“ tragen in Klik & Play das
  Immer-Bit (0x20) nicht, das „Alle …“ und die Vergleiche haben (109 Zeilen
  mit „größer“, 14 mit „kleiner“ an erster Stelle in 26 Spielen). Solche
  Zeilen laufen **vor den übrigen Zeilen** des Ticks, nicht in
  Listenreihenfolge. Am Original gemessen (peng Frame 1, Zeile 4 „Animation
  Exploding läuft → Stopp“ steht vor Zeile 109 „Timer > … → Start“; nur ein
  Pinguin im Feld, Zeichenrechteck je Tick): der angeklickte Pinguin steht
  während der 19 Ticks der Explosion still – Start kam also zuerst, Stopp
  danach. Gegenprobe mit vertauschten Aktionen (Zeile 4 → Start, Zeile 109 →
  Stopp): er läuft während der ganzen Explosion weiter (+3/+4 px je Tick),
  auch nachdem die Zeitzeile zu feuern begonnen hat. In beiden Fällen
  gewinnt die Zeile ohne Zeitbedingung, obwohl sie in der Liste früher steht.
- Positionsparameter mit Flag 1 („Richtung“) tragen in slope/angle Abstand
  und Winkel relativ zur Objektrichtung beim Editieren (x/y sind dieselbe
  Stelle kartesisch, z. B. x 4, y 0, slope 4, angle 8). Der Player nimmt wie
  Anaconda x/y; ob die Laufzeit mit der aktuellen Richtung dreht, ist
  ungeklärt.

Laufzeit-Eigenheiten der alten Produkte (im Player nur für Altformate):
ein per SetPosition/SetX/SetY komplett aus dem Spielfeld gesetztes Objekt
(„geparkt“) löst kein „verlässt das Spielfeld“ aus (Faces: Euroman auf
(−72,223) neben einer Erdbeere als Farbtausch-Marker trotz „verlässt →
zerstören“; Kirby, War, Shaolin, Bagman parken Objekte ebenso).

Zeichenreihenfolge (nur Klik & Play gemessen): Text, Punkte, Zähler und
Leben – im Player ebenso die Frage (nicht gemessen) – liegen **hinter allen
Actives**, egal wo sie in der Platzierungsliste stehen. Am Original: der Millennium Falke von
hansolor (erster Satz der Liste) fliegt vor den Titeltexten; die Steine von
colorz verdecken das darüber platzierte „GAME OVER“, bis das Spielende sie
zerstört; ein auf die Zähler geschobenes Active (Logo, blauer Stein)
verdeckt deren Ziffern, der auf den Punktestand geschobene Quit-Knopf von
tictacto dessen Ziffer; die auf das Spielerschiff geschobene Leben-Anzeige
von klkaPD (Satz 10, das Schiff ist Satz 3) liegt hinter dem Schiff (734
von 764 Bildpunkten des Schiffs unverändert, der Rest ist seine
Flammen-Animation). Actives untereinander: Listenreihenfolge, erzeugte
obenauf. Die u32-Tabelle vor den Platzierungssätzen (Satzoffsets, 0xFFFFFFFF
= frei, in peng auch negative Werte) ist keine Zeichenreihenfolge. Code:
`FrameState.spriteBase`.

Ball-Bewegung und Erscheinen-Animation (peng Frame 1, je Tick gemessen):
solange die Erscheinen-Animation eines im Frame platzierten Objekts läuft (63
Ticks für 13 Bilder mit Tempo 20; der Player braucht 66), bewegt es sich nicht, danach
läuft es los – mit „Start des Frames → Stopp“ und „Appearing läuft → Stopp“
genauso wie ganz ohne Stopp-Aktion. Ein Stopp aus der Zeit der Animation hält
also nicht; ein einzelner Stopp danach („Timer gleich 2 s“) hält dauerhaft.
Die Pinguine sind deshalb schon bei 2 s im Spielfeld, obwohl „Timer > 3 s →
Start“ erst später kommt. Per Event erzeugte Objekte und andere
Bewegungsarten: nicht gemessen, unverändert (die lose vorliegenden Spiele des
Korpus haben kein bewegtes Objekt mit mehrbildriger Erscheinen-Animation). Code:
`movements/ball.js heldByAppearing`.

Messwerkzeug dazu: `tools/wine/knp16/variante.mjs` schreibt eine Kopie der
`.gam`, in der einzelne Aktionen No-ops sind, Aktions-/Bedingungsnummern oder
Zeitwerte geändert, Bytes einer Bedingung/Aktion oder des Kopfs überschrieben
oder Objekte verschoben sind (z. B. alle Objekte bis auf eines aus dem Feld:
dann ist das Zeichenrechteck je Tick dessen Lage).

### Samples

Die Laufzeit kennt zwei Arten, Samples abzuspielen; das Kopf-Bit 0x400 des
Worts @0x100 wählt sie (in den späteren Produkten heißt dasselbe Bit
„mehrere Samples“). Gemessen mit `tools/wine/ton` (Aufrufe der
Tonschnittstelle mit Zeitstempel; für den Mischer zusätzlich der Mitschnitt,
mit `tools/wine/ton/abgleich.mjs` gegen das Sample gelegt) an Varianten von
galac (0x0664) und helico (0x02E4):

**Ohne 0x400** ersetzt jeder Abspielauftrag das laufende Sample sofort, auch
wenn es dasselbe ist. „Dauerbedingung → Sample“ beginnt deshalb in jedem Tick
neu: helico Frame 1 (`im Spielfeld → Sample in Schleife`) öffnet das Tongerät
444-mal in 10 s, mit `Immer` statt der Objektbedingung 402-mal in 8 s, und
galac Frame 2 (`Immer → Sample in Schleife`) tut mit gelöschtem Bit dasselbe
(185 Gerätestarts in 4,2 s). Die Bedingung spielt keine Rolle.

**Mit 0x400** mischt die Laufzeit bis zu **vier Stimmen** in Blöcke von
0,2 s, von denen immer drei beim Tongerät liegen:

- Läuft nichts, beginnt das Sample sofort. Endet die letzte Stimme, schließt
  das Gerät; das nächste Sample beginnt wieder sofort (`Alle 3 s → Sample`:
  Start nach 3,000 s, Gerät 0,80 s offen für 0,78 s Sample).
- Läuft etwas, kommt jeder Auftrag als weitere Stimme dazu – auch dasselbe
  Sample noch einmal; nichts wird neu gestartet oder ersetzt. Die Stimme ist
  ab dem nächsten Block zu hören, den der Mischer füllt: nächste Blockgrenze
  (ab Gerätestart) + 0,4 s. Auftrag 3,0 s nach dem Start einer Schleife:
  hörbar ab 3,40 s, die Schleife läuft unverändert weiter.
- Sind vier Stimmen belegt, verfällt der Auftrag.

`Immer → Sample in Schleife` (galac Frame 2) ergibt so: Stimme 1 sofort, die
Aufträge der Ticks 2–4 als Stimmen 2–4 gemeinsam 0,6 s später, alles Weitere
verfällt. Im Mitschnitt läuft das Sample ohne Neustart durch; 0,6 s lang mit
einfachem Pegel (Korrelation 1,00), danach mit gut dreifachem (drei Stimmen
deckungsgleich, eine 0,6 s voraus). Mit `Einmal` statt `Immer` bleibt es bei
einer Stimme mit einfachem Pegel. `Immer → Sample` (ohne Schleife, 2,19 s)
spielt durch und beginnt alle 2,20 s neu; ein zweites Sample alle 0,1 s kommt
daneben nie zum Zug (alle Stimmen belegt). helico öffnet mit gesetztem Bit
das Gerät ebenfalls nur noch einmal. Code: `knp.js` (`header.blockMixer`), `audio.js
playMixed`. Mehrere Aufträge desselben Samples im selben Tick sind nicht
gemessen (der Player startet dann wie bisher einmal).

Fusion 2.5 (32 Bit, ohne „mehrere Samples“; Town of the Dead 2, Frame 2
`Immer → Sample`) startet das Sample in jedem Durchlauf neu (242 Starts in
4 s) – dort gilt die Regel „ohne 0x400“. TGF/CnC mit so einer Zeile: nicht
gemessen.

„Pfad beendet → Sample“ (prowler Frame 1) führt die Aktion im Original
**zweimal im selben Tick** aus (zwei Gerätestarts im Abstand von 3–4 ms,
dazwischen kein Bildaufbau; Ticks liegen 20 ms auseinander). `Start des
Frames` und `Alle …` feuern einmal. Ob auch andere Aktionen einer solchen
Zeile doppelt laufen, ist nicht gemessen. Das Sample kommt im Original zwei
Ticks früher als im Player (gemessen vor der Knotenregel, siehe „Pfadbewegung“).

Musik ist unter Wine nicht hörbar. Rechnerisch geprüft: die Länge eines
Stücks ist das Ende seiner längsten Spur (End of Track, auch wenn es nach der
letzten Note liegt) über die Tempo-Karte; nach n Durchläufen dieser Länge
meldet der Player „Musik beendet“, dort liegt auch der Schleifenpunkt. Eine
unabhängige Rechnung stimmt bei 989 von 991 Stücken des Korpus (80 Format 0,
909 Format 1, 2 Format 2; 169 mit Tempowechseln; .mus-Bänke und EXE-Bänke)
auf 2 ms überein, die beiden übrigen sind beschädigte Dateien (Mülldaten in
einer Spur). Bei 116 Stücken liegt das Spurende mehr als 1 s hinter der
letzten Note (in einem Fall 11 min Stille vor der Wiederholung) – ob das Original
dort früher wiederholt, ist nicht messbar. Programmwechsel, Lautstärke
(Controller 7 und 11), Pan, Pitch-Bend samt Bereich und der Schlagzeugkanal
10 werden ausgewertet.

Die alten Laufzeiten begrenzen die Objektanzahl (mind. 300); Spiele
verlassen sich darauf (Sparky the Dog: Feuerbälle schießen Feuerbälle).
Der Player begrenzt Erzeugen/Schießen deshalb für alle Altformate.

### Menüleiste

Das Wort @0x100 des Kopfs ist das Flag-Wort der späteren Produkte (TGF/CnC
an derselben Stelle, Fusion im App-Kopf): 0x100 = Menüleiste, 0x80 = Menü
nicht anzeigen, 0x200 = maximiert starten, 0x01 = Titelzeile auch maximiert.
Am Original (Fenstergröße und Bild): BAR 0x0164, Pop, QBRTOLD 0x0560, sushi
mit Leiste; Cdplay 0x0064, K&PTRIS, faces, space ohne; prowler 0x03E4,
seawar „nicht anzeigen“. Eine Menüvorlage speichert Klik & Play nicht, die
Laufzeit zeigt ihr eigenes Menü: **Game** (New game F2, Pause Ctrl+P,
Players Ctrl+Y, Quit Alt+F4), **Options** (Play samples Ctrl+S, Play musics
Ctrl+M – beide angehakt –, Hide the menu F8), **Help** (How to play F1,
About…). TGF/CnC-Dateien ohne Vorlage (Segment 09 leer), aber mit 0x100
zeigen ebenfalls das Standardmenü ihrer Laufzeit: „Game“ bei The Games
Factory (Komando Kent X2 0x8301), „Application“ bei Click & Create (South
Park Master Mind 0x8560); mit Vorlage, aber ohne 0x100 bleibt die Leiste weg
(SP Mario 0x8480, xmas 0x8482). Code: `menu.js defaultMenuData`,
`menubar.js menuDisplayed`.

## Bänke (.img/.snd/.mus/.mtf)

Jede Bank: u32 Anzahl, Anzahl × (u32 Dateioffset, u32 Größe); Offset 0 =
leerer Platz, der Platz ist das Handle (wie die Tabellen in TGF-.gam).

Bildeintrag: u16 Prüfsumme, u32 Referenzen, u32 Größe, u16 Breite, u16
Höhe, u8 Modus (3 = 8 Bit Palette, 6 = 15 Bit, 4 = 24 Bit, 5 = 16 Farben
planar), u8 Flags
(Low-Nibble: RLE), i16 Hotspot x/y, i16 Aktionspunkt x/y, Pixel. Jede Zeile
ist auf gerade Bytezahl aufgefüllt. RLE: 0 = Ende, Bit 7 = Literal-Lauf
von `count & 0x7F` Punkten, sonst `count` Wiederholungen eines Punkts; Läufe
gehen über Zeilen und Füllbytes hinweg. Farbe 0/Schwarz ist transparent.
8-Bit-Bilder indizieren die Spielpalette aus der `.gam` (s. o.); 109 von 135
Spielen nutzen die Standardpalette (`KNP_PALETTE`), 26 eigene (z. B. Eight
Queens). Ungenutzte schwarze Plätze werden wie beim Fusion-Import zu 080000,
nur Index 0 ist transparent. Ohne Palettenoffset (geschützte Dateien) gilt
die Standardpalette.

Modus 5 (nur Space Mouse, Spiel-Grafikmodus 5): planar, Zeilen zu
2·⌈w/16⌉ Byte (höchstes Bit = linker Punkt). Erst h Zeilen mit je vier
Farbebenen hintereinander (Ebene 0 = Bit 0 des Farbindex), danach h
Zeilen einer Maskenebene (1 = transparent; schwarze Umrisse bleiben
deckend); zusammen h × 5 × 2·⌈w/16⌉ Byte, RLE wie oben über Bytes. Die
Farben sind die 16 Windows-Standardfarben aus der 4-Bit-Vorschau-DIB der
`.gam` (Offset @0x158). Vor jedem Frame liegt außerdem dessen 64×48-Vorschau
(u32 Größe, 16 Byte, 256 × BGR0, Pixel).

Sound-/Musikeintrag: u16 Prüfsumme, u32 Referenzen, u32 Größe,
`char name[22]`, dann WAVEFORMAT (16 Byte) + PCM bzw. eine MIDI-Datei. Der
Player nummeriert sie ab 1 wie die EXE-Bänke (Fusion-Import: dieselben Bytes
unter Handle + 1); Events speichern 0-basierte Handles plus Namen.

Fonteintrag: 14-Byte-Kopf, dann ein 16-Bit-LOGFONT (Höhe, Breite, …,
Gewicht, Kursiv, …, `char face[32]`).

## Installer (setup.exe + setup.bin + .dat)

Europress/Clickteam-Installer für Klik & Play (`INF\0`) und TGF/Click &
Create (`INSA`). `setup.bin`: Magie, `char hauptprogramm[]` @4, Titel
@0x18 (INF) bzw. @0x108 (INSA), u16 Satzanzahl @0x68 (INF) bzw. @0x158
(INSA), dann Sätze: u16 Größe, u16 Typ (0 = Spieldatei, 6/22 =
Systemdatei für windows\system), u16 Größe in KiB, `char name[]`
(0-terminiert), …, u16 Diskette @Größe−12, u32 Offset @Größe−10, u32
gepackte Größe @Größe−6.

Die `.dat` (Name = Stamm des Hauptprogramms, sonst die einzige `.dat`)
beginnt mit u16 1; jedes Mitglied ist u32 entpackte Größe + LZHUF-Strom
(Yoshizaki 1988: LZSS mit 4-KiB-Fenster aus Leerzeichen, adaptiver
Huffman; kein PKWARE-Implode, auch nicht in den INSA-Installern des
Korpus – das nutzt nur Setup Factory, siehe `weitere-formate.md`). Die Mitglieder folgen lückenlos aufeinander; fehlt `setup.bin`,
findet `scanDat` sie trotzdem und benennt sie nach Inhalt (GAME → `.gam`,
Bänke an ihren Einträgen).

Der Player entpackt Installer beim Öffnen eines Ordners/Zips
(`expandInstallers`): die Spieldateien erscheinen als virtuelle Dateien im
Installer-Ordner, erst beim Lesen wird dekomprimiert.

## Selbstentpacker

Viele Spiele liegen als EXE vor, die nur ein Archiv mit Installer oder
Spiel enthält:

- PKZIP-SFX (PKLITE-Stub, Deflate): Zip mit Offsets relativ zur Datei;
  `zip.js` korrigiert auch relativ zum Archiv gespeicherte Offsets.
- LHA-SFX (`-lh5-`/`-lh0-`, Level-0-Köpfe): `lha.js`, mit CRC-16-Prüfung.

Lässt sich eine EXE weder als Fusion- noch als Altformat lesen, versucht
der Player sie als Selbstentpacker und öffnet den Inhalt wie einen Ordner.
Setup Factory 4/5, der MMF-1.x-Installer und GkSetup: siehe
[`weitere-formate.md`](weitere-formate.md).
