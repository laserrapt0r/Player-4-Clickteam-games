#!/usr/bin/env python3
"""Erzeugt src/runtime/fontmetrics.js: Windows-Zeilenmaße (tmAscent/tmDescent)
der Kernschriften aus den Schriftdateien selbst.

  tools/fontmetrics.py [schriftordner] > src/runtime/fontmetrics.js

Windows (und Wine) setzen eine Textzeile aus tmAscent + tmDescent. Für
TrueType-Schriften stehen diese Pixelwerte je Schriftgröße in der Tabelle
VDMX der Schrift (je Schnitt eigene Werte: Arial 16 px hat 18 px Zeilenhöhe,
Arial fett 19 px); ohne VDMX gilt round(usWinAscent * ppem / unitsPerEm) bzw.
usWinDescent. Browser liefern diese Werte nicht (sie rechnen aus hhea/OS2 mit
eigener Rundung, Chrome und Firefox verschieden), deshalb liegt die Tabelle
dem Player bei. Schriftordner: Standard /usr/share/fonts/truetype/msttcorefonts
(Paket ttf-mscorefonts-installer); gelesen werden nur Maßzahlen.

Dazu die Zeichenbreiten, wie GDI sie liefert (CORE_FONT_WIDTHS): GDI setzt
Text aus ganzzahligen, gehinteten Vorschüben (Gerätebreiten der hdmx-Tabelle
bzw. das Ergebnis der TrueType-Instruktionen), Browser messen ungehintet und
gebrochen – Zeilenumbrüche und die Lage zentrierter Zeilen weichen sonst ab.
Die Breiten kommen aus FreeType mit vollem Hinting (Pillow, mode "1" =
FT_LOAD_TARGET_MONO, das nimmt auch hdmx); gegen GetCharWidth32 unter Wine
mit demselben Interpreter (FREETYPE_PROPERTIES=truetype:interpreter-version=35)
geprüft: gleich für alle Paare unten. Künstlich fette Schnitte (Impact,
Arial Black) sind je Zeichen 1 px breiter. Nur die Schrift/Größen-Paare, die
im Testkorpus vorkommen (GROESSEN); alles andere misst weiter der Browser.
Braucht python3 mit Pillow.
"""
import struct
import sys

ORDNER = (sys.argv[1] if len(sys.argv) > 1 else '/usr/share/fonts/truetype/msttcorefonts').rstrip('/') + '/'
# Familie -> Dateien für normal, fett, kursiv, fett-kursiv (fehlende Schnitte: normal)
FAMILIEN = {
    'arial': ['Arial.ttf', 'Arial_Bold.ttf', 'Arial_Italic.ttf', 'Arial_Bold_Italic.ttf'],
    'times new roman': ['Times_New_Roman.ttf', 'Times_New_Roman_Bold.ttf', 'Times_New_Roman_Italic.ttf', 'Times_New_Roman_Bold_Italic.ttf'],
    'courier new': ['Courier_New.ttf', 'Courier_New_Bold.ttf', 'Courier_New_Italic.ttf', 'Courier_New_Bold_Italic.ttf'],
    'comic sans ms': ['Comic_Sans_MS.ttf', 'Comic_Sans_MS_Bold.ttf'],
    'verdana': ['Verdana.ttf', 'Verdana_Bold.ttf', 'Verdana_Italic.ttf', 'Verdana_Bold_Italic.ttf'],
    'georgia': ['Georgia.ttf', 'Georgia_Bold.ttf', 'Georgia_Italic.ttf', 'Georgia_Bold_Italic.ttf'],
    'trebuchet ms': ['Trebuchet_MS.ttf', 'Trebuchet_MS_Bold.ttf', 'Trebuchet_MS_Italic.ttf', 'Trebuchet_MS_Bold_Italic.ttf'],
    'impact': ['Impact.ttf'],
    'arial black': ['Arial_Black.ttf'],
}


def tabellen(b):
    n = struct.unpack('>H', b[4:6])[0]
    t = {}
    for i in range(n):
        tag, _, off, ln = struct.unpack('>4sIII', b[12 + 16 * i:28 + 16 * i])
        t[tag.decode()] = b[off:off + ln]
    return t


def masse(datei):
    t = tabellen(open(ORDNER + datei, 'rb').read())
    upm = struct.unpack('>H', t['head'][18:20])[0]
    wa, wd = struct.unpack('>HH', t['OS/2'][74:78])
    vdmx = {}
    if 'VDMX' in t:
        d = t['VDMX']
        _, _, anz = struct.unpack('>HHH', d[:6])
        ratios = [struct.unpack('>BBBB', d[6 + 4 * i:10 + 4 * i]) for i in range(anz)]
        offs = [struct.unpack('>H', d[6 + 4 * anz + 2 * i:8 + 4 * anz + 2 * i])[0] for i in range(anz)]
        # Gruppe für quadratische Pixel (wie Wine load_VDMX: Verhältnis 1:1 oder "alle")
        for i, (_, xr, ys, ye) in enumerate(ratios):
            if (xr == 0 and ys == 0 and ye == 0) or (xr == 1 and ys <= 1 <= ye):
                g = d[offs[i]:]
                recs = struct.unpack('>H', g[:2])[0]
                for k in range(recs):
                    ppem, ymax, ymin = struct.unpack('>Hhh', g[4 + 6 * k:10 + 6 * k])
                    vdmx[ppem] = (ymax, -ymin)
                break
    return upm, wa, wd, vdmx


B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'


def packen(vdmx):
    """lückenlose Folge ab der kleinsten Größe: Startwerte + je Größe ein
    Zeichen für die Zunahme von Ascent/Descent (je -2..5)"""
    if not vdmx:
        return None
    ks = sorted(vdmx)
    assert ks == list(range(ks[0], ks[-1] + 1)), 'Lücke in VDMX'
    a, d = vdmx[ks[0]]
    s = ''
    for k in ks[1:]:
        na, nd = vdmx[k]
        da, dd = na - a, nd - d
        assert -2 <= da <= 5 and -2 <= dd <= 5, (k, da, dd)
        s += B64[(da + 2) * 8 + (dd + 2)]
        a, d = na, nd
    return [ks[0], vdmx[ks[0]][0], vdmx[ks[0]][1], s]


zeilen = []
for fam, dateien in FAMILIEN.items():
    schnitte = []
    kopf = None
    bekannt = {}
    for datei in dateien:
        upm, wa, wd, vdmx = masse(datei)
        kopf = kopf or (upm, wa, wd)
        assert kopf == (upm, wa, wd), (fam, datei)
        p = packen(vdmx)
        key = repr(p)
        schnitte.append(bekannt.setdefault(key, len(bekannt)) if p else None)
    tabs = [eval(k) for k in bekannt]  # in Reihenfolge des ersten Auftretens
    zeilen.append((fam, kopf, schnitte, tabs))

print('// ERZEUGT von tools/fontmetrics.py – nicht von Hand ändern.')
print('// Windows-Zeilenmaße der Kernschriften: usWinAscent/usWinDescent (in')
print('// 1/unitsPerEm) und die VDMX-Tabellen (Pixelwerte je Schriftgröße und')
print('// Schnitt). v: [Startgröße, Ascent, Descent, Folge]; ein Zeichen der Folge')
print('// = Zunahme zur nächsten Größe: Base64-Ziffer = (dAscent + 2) * 8 + (dDescent + 2).')
print('// s: Tabelle je Schnitt [normal, fett, kursiv, fett-kursiv].')
print('export const CORE_FONT_DATA = {')
for fam, (upm, wa, wd), schnitte, tabs in zeilen:
    while len(schnitte) < 4:
        schnitte.append(schnitte[len(schnitte) % 2] if len(schnitte) >= 2 else schnitte[0])
    print(f"  '{fam}': {{ upm: {upm}, wa: {wa}, wd: {wd}, s: {schnitte!r}".replace('None', 'null') + ', v: [')
    for t in tabs:
        print(f"    [{t[0]}, {t[1]}, {t[2]}, '{t[3]}'],")
    print('  ] },')
print('};')

# ------------------------------------------------------------- GDI-Breiten

# Pixelgrößen je Familie und Schnitt (0 normal, 1 fett, 2 kursiv, 3 fett-kursiv),
# die in den Text- und Zählerobjekten des Testkorpus vorkommen
GROESSEN = {
    'arial': {0: [7, 8, 9, 11, 12, 13, 15, 16, 17, 18, 19, 20, 21, 23, 24, 27, 29, 30, 32, 33, 35, 37, 43, 48, 60, 64, 72, 80, 87, 96, 133, 200, 267],
              1: [11, 12, 13, 15, 16, 17, 19, 20, 21, 22, 23, 24, 25, 27, 29, 32, 33, 35, 37, 40, 43, 48, 50, 60, 64, 80, 96],
              2: [11, 13, 16, 19, 21, 24, 27], 3: [11, 13, 15, 16, 19, 21, 23, 24, 27, 29, 32, 35, 37, 48, 64, 67, 93, 96, 120]},
    'arial black': {0: [13, 15, 16, 17, 19, 21, 24, 27, 29, 32, 33, 35, 37, 48, 96], 1: [12, 15, 16, 21, 24, 27, 35, 37, 48], 2: [13, 19, 24], 3: [19, 27, 64, 96, 133]},
    'comic sans ms': {0: [11, 12, 13, 15, 16, 17, 19, 21, 24, 27, 29, 31, 32, 33, 35, 37, 48, 64, 96, 267], 1: [12, 15, 16, 19, 24, 32, 33, 35, 37, 48, 64], 3: [16, 19, 24, 27, 32]},
    'courier new': {0: [11, 13, 15, 20, 21, 23, 27, 33, 72], 1: [9, 11, 13, 16, 19, 21, 24, 27, 28, 29, 32, 33, 48, 128], 2: [17], 3: [16, 27, 35, 48, 64, 96]},
    'impact': {0: [13, 16, 17, 20, 21, 27, 48, 64, 133], 1: [19, 27, 64], 2: [23, 47, 48], 3: [27, 40, 96]},
    'times new roman': {0: [11, 13, 15, 16, 17, 19, 20, 21, 24, 27, 29, 32, 33, 35, 37, 48, 60, 64, 96],
                        1: [13, 15, 16, 19, 20, 21, 23, 24, 27, 29, 32, 33, 35, 37, 40, 48, 64, 96], 3: [13, 16, 19, 21, 24, 27, 29, 37, 48, 64, 96]},
    'trebuchet ms': {0: [16]},
    'verdana': {0: [13, 16, 21, 24, 27, 48], 1: [13, 19], 2: [19]},
}
# Zeichen der Tabelle: Windows-1252 32..126 und 161..255 (Index 0..189)
ZEICHEN = [bytes([c]).decode('cp1252') for c in list(range(32, 127)) + list(range(161, 256))]


def linear(datei):
    """Vorschübe der ZEICHEN in Schrifteinheiten (hmtx über cmap 3/1, Format 4)"""
    t = tabellen(open(ORDNER + datei, 'rb').read())
    nh = struct.unpack('>H', t['hhea'][34:36])[0]
    c = t['cmap']
    sub = None
    for i in range(struct.unpack('>H', c[2:4])[0]):
        pid, enc, off = struct.unpack('>HHI', c[4 + 8 * i:12 + 8 * i])
        if (pid, enc) == (3, 1):
            sub = c[off:]
    assert sub is not None and struct.unpack('>H', sub[:2])[0] == 4, datei
    n2 = struct.unpack('>H', sub[6:8])[0]
    n = n2 // 2
    ends = struct.unpack(f'>{n}H', sub[14:14 + n2])
    starts = struct.unpack(f'>{n}H', sub[16 + n2:16 + 2 * n2])
    deltas = struct.unpack(f'>{n}h', sub[16 + 2 * n2:16 + 3 * n2])
    ro = 16 + 3 * n2
    offs = struct.unpack(f'>{n}H', sub[ro:ro + n2])

    def glyph(ch):
        for k in range(n):
            if starts[k] <= ch <= ends[k]:
                if offs[k] == 0:
                    return (ch + deltas[k]) & 0xffff
                q = ro + 2 * k + offs[k] + 2 * (ch - starts[k])
                g = struct.unpack('>H', sub[q:q + 2])[0]
                return (g + deltas[k]) & 0xffff if g else 0
        return 0
    out = []
    for z in ZEICHEN:
        g = min(glyph(ord(z)), nh - 1)
        out.append(struct.unpack('>H', t['hmtx'][4 * g:4 * g + 2])[0])
    return out


def breiten_packen(lin, upm, px, breiten):
    """Abweichung der GDI-Breiten von floor(Vorschub * px / upm + 0.5): erste
    Ziffer = gemeinsamer Versatz + 32, dann je Ziffer v < 63: Lücke v // 3
    Zeichen überspringen, dann v % 3 = 0: -1, 1: +1, 2: nichts (nur Lücke);
    v = 63: die nächste Ziffer - 32 ist die Abweichung des Zeichens."""
    d = [b - (a * px // upm if (a * px * 2 // upm) % 2 == 0 else a * px // upm + 1) for a, b in zip(lin, breiten)]
    werte = sorted(set(d))
    basis = max(werte, key=d.count)
    assert -32 <= basis < 32
    s = B64[basis + 32]
    luecke = 0
    for v in d:
        v -= basis
        if v == 0:
            luecke += 1
            continue
        while luecke > 20:
            s += B64[20 * 3 + 2]
            luecke -= 20
        if v in (-1, 1):
            s += B64[luecke * 3 + (0 if v < 0 else 1)]
        else:
            assert -32 <= v < 32, v
            if luecke:
                s += B64[luecke * 3 + 2]
            s += B64[63] + B64[v + 32]
        luecke = 0
    return s


def breiten():
    from PIL import ImageFont
    aus = []
    for fam, schnitte in GROESSEN.items():
        dateien = FAMILIEN[fam]
        tabs = []   # je Schriftdatei [Vorschübe, {px: Folge}, {px: Folge mit künstlichem Fett}]
        idx = {}
        zuordnung = [None] * 4
        for st in range(4):
            if st not in schnitte:
                continue
            # fehlender Schnitt: GDI nimmt den nächsten und macht ihn künstlich fett/schräg
            datei = dateien[st] if st < len(dateien) else None
            fett = False
            if datei is None:
                datei = dateien[st & 1] if (st & 1) < len(dateien) else None
                if datei is None:
                    datei, fett = dateien[0], bool(st & 1)
            if datei not in idx:
                idx[datei] = len(tabs)
                upm = struct.unpack('>H', tabellen(open(ORDNER + datei, 'rb').read())['head'][18:20])[0]
                tabs.append([linear(datei), {}, {}, upm])
            t = tabs[idx[datei]]
            zuordnung[st] = idx[datei] * 2 + (1 if fett else 0)
            for px in schnitte[st]:
                f = ImageFont.truetype(ORDNER + datei, px, layout_engine=ImageFont.Layout.BASIC)
                w = [round(f.getlength(z, mode='1')) + (1 if fett else 0) for z in ZEICHEN]
                t[2 if fett else 1][px] = breiten_packen(t[0], t[3], px, w)
        aus.append((fam, zuordnung, tabs))
    return aus


print()
print('// Zeichenbreiten wie GDI (gehintete, ganzzahlige Vorschübe) für die im')
print('// Testkorpus vorkommenden Schrift/Größen-Paare, Zeichen Windows-1252')
print('// 32..126 und 161..255. s: je Schnitt [normal, fett, kursiv, fett-kursiv]')
print('// Tabelle * 2 + (1 = künstlich fett); t: je Schriftdatei [Vorschübe in')
print('// 1/upm (zwei Base64-Ziffern je Zeichen), {px: Folge}, {px: Folge künstlich')
print('// fett}]. Folge = Abweichung von floor(Vorschub * px / upm + 0.5): erste')
print('// Ziffer gemeinsamer Versatz + 32; dann je Ziffer v < 63: v / 3 Zeichen')
print('// überspringen, v % 3 = 0: -1, 1: +1, 2: nur Lücke; 63: nächste Ziffer - 32.')
print('export const CORE_FONT_WIDTHS = {')
for fam, zuordnung, tabs in breiten():
    print(f"  '{fam}': {{ s: {zuordnung!r}".replace('None', 'null') + ', t: [')
    for lin, norm, fett, _ in tabs:
        adv = ''.join(B64[a >> 6] + B64[a & 63] for a in lin)
        assert max(lin) < 4096

        def obj(d):
            return '{ ' + ', '.join(f"{px}: '{s}'" for px, s in sorted(d.items())) + ' }' if d else '{}'
        print(f"    ['{adv}',\n      {obj(norm)},\n      {obj(fett)}],")
    print('  ] },')
print('};')
