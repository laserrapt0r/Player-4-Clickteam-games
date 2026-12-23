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
geprüft (alle Schnitte, 4–300 px). Künstlich fette Schnitte (Impact, Arial
Black) sind je Zeichen 1 px breiter, künstlich schräge so breit wie der
aufrechte Schnitt. Die Tabelle deckt jede Pixelgröße VON..BIS ab – auch die
ohne hdmx-Eintrag, dort entscheiden die TrueType-Instruktionen.
Braucht python3 mit Pillow.

Dazu die Zeichenbreiten der Windows-Systemschrift „System“ (vgasys.fon,
Bitmapschrift 16 px, fett; SYSTEM_FONT_WIDTHS). Quelle: die Breitentabelle
(dfCharTable) von Wines vgasys.fon, dem metrisch gleichen Nachbau der
Windows-Schrift (Kopf wie Windows: Höhe 16, Ascent 13, Internal Leading 3,
mittlere Breite 7; A–Z + a–z = 429 px, daraus die Dialogeinheit 8 wie unter
Windows). Die Zahlen stehen unten fest; `fon_breiten(pfad)` liest sie neu
aus einer .fon.

Dazu die übrigen Windows-Bitmapschriften (BITMAP_FONTS): MS Sans Serif,
Small Fonts, Courier, Fixedsys und System mit allen Größen, die es gibt
(Zellenhöhe, Ascent, Internal Leading, Gewicht, Zeichenbreiten). Quelle sind
WINES NACHBAUTEN dieser Schriften (Paket fonts-wine: sserife.fon, smalle.fon,
coure.fon, vgafix.fon, vgasys.fon), nicht die Dateien von Windows: Wine
bringt von MS Sans Serif nur 13, 16 und 20 px mit (Windows dazu 24, 29, 37),
von Small Fonts nur 11 px, von Courier nur 13 px; MS Serif und Terminal
fehlen ganz. Die Zahlen stehen unten fest (BITMAP_SCHRIFTEN);

  tools/fontmetrics.py --fon <ordner mit .fon>   liest sie neu aus den Dateien
  tools/fontmetrics.py --bitmap                  gibt nur diesen Abschnitt aus
"""
import struct
import sys

# ------------------------------------------------- Windows-Bitmapschriften

B36 = '0123456789abcdefghijklmnopqrstuvwxyz'
# Familie -> Größen [Zellenhöhe, Ascent, Internal Leading, Gewicht, Breiten];
# Breiten: je Zeichen (Windows-1252 32..126, 161..255) eine Ziffer zur Basis
# 36, bei fester Breite eine Zahl. Aus Wines Nachbauten (siehe oben).
BITMAP_SCHRIFTEN = {
    'ms sans serif': [
        [13, 11, 2, 400, '33576862334633356666666666336666b7778768835769887887787b7773536636666636622628666635366855542473666626394663864633366333468886777777a7777733338888888688888776666666a6666624446666666666666565'],
        [16, 13, 3, 400, '33577c93445734347777777777337777e999a98aa3787baa9aa99a9d898444774887883873373b788847377967653593777737485774874744477344579997999999d9999933339aaaaaa7aaaaa998888888d7888833338788888787777787'],
        [20, 16, 4, 400, '44699eb3556945449999999999449999gbbbcbadc58a9dbcaccb9cbfbba444795998995993383d999958597b778555949999595b6995b9595558845569ccc9bbbbbbgbbbbb5555cbccccc9cccccbaa999999f8999933339999999999999797'],
    ],
    'small fonts': [
        [11, 9, 2, 400, '2246676233342323535555555522555597777667725659777776666866633345355555355225285655353556444323525554254735527524333542323566657777779655553333667777757666666655555585555523335566666465555454'],
    ],
    'courier': [[13, 11, 0, 400, 8]],
    'fixedsys': [[15, 12, 3, 400, 8]],
    'system': [[16, 13, 3, 700, None]],  # Breiten: SYSTEM_FONT_WIDTHS
}
FON_DATEIEN = {'ms sans serif': 'sserife.fon', 'small fonts': 'smalle.fon', 'courier': 'coure.fon', 'fixedsys': 'vgafix.fon', 'system': 'vgasys.fon'}
ZEICHEN_CODES = list(range(32, 127)) + list(range(161, 256))


def fon_schriften(pfad):
    """alle Größen einer .fon (NE-Datei, FNT 2.0/3.0) als [Höhe, Ascent, Internal Leading, Gewicht, Breiten]"""
    b = open(pfad, 'rb').read()
    ne = struct.unpack('<I', b[0x3c:0x40])[0]
    rt = ne + struct.unpack('<H', b[ne + 0x24:ne + 0x26])[0]
    shift = struct.unpack('<H', b[rt:rt + 2])[0]
    p = rt + 2
    aus = []
    while True:
        tid, cnt = struct.unpack('<HH', b[p:p + 4])
        if not tid:
            break
        p += 8
        for _ in range(cnt):
            off, ln = struct.unpack('<HH', b[p:p + 4])
            p += 12
            if tid != 0x8008:
                continue
            f = b[off << shift:(off + ln) << shift]
            ver = struct.unpack('<H', f[:2])[0]
            ascent, il = struct.unpack('<HH', f[74:78])
            weight = struct.unpack('<H', f[83:85])[0]
            pixw, pixh = struct.unpack('<HH', f[86:90])
            first, last = f[95], f[96]
            tab, schritt = (118, 4) if ver == 0x200 else (148, 6)
            w = {first + i: struct.unpack('<H', f[tab + schritt * i:tab + schritt * i + 2])[0] for i in range(last - first + 1)}
            breiten = pixw if pixw else ''.join(B36[w[c]] for c in ZEICHEN_CODES)
            aus.append([pixh, ascent, il, weight, breiten])
    return sorted(aus, key=lambda g: g[0])


def bitmap_js():
    z = ['',
         '// Windows-Bitmapschriften: je Schrift die vorhandenen Größen als',
         '// [Zellenhöhe, Ascent, Internal Leading, Gewicht, Breiten] (Breiten: Zeichen',
         '// wie oben, je Zeichen eine Ziffer zur Basis 36; eine Zahl = feste Breite).',
         '// Aus WINES NACHBAUTEN der Schriften (fonts-wine), nicht aus Windows selbst:',
         '// MS Sans Serif hat dort nur 13/16/20 px, Small Fonts 11 px, Courier 13 px.',
         'export const BITMAP_FONTS = {']
    for fam, groessen in BITMAP_SCHRIFTEN.items():
        teile = []
        for h, a, il, gew, br in groessen:
            b = 'SYSTEM_FONT_WIDTHS' if br is None else (str(br) if isinstance(br, int) else f"'{br}'")
            teile.append(f'[{h}, {a}, {il}, {gew}, {b}]')
        if len(teile) > 1:
            z.append(f"  '{fam}': [\n    " + ',\n    '.join(teile) + ',\n  ],')
        else:
            z.append(f"  '{fam}': [{teile[0]}],")
    z.append('};')
    return '\n'.join(z)


if len(sys.argv) > 2 and sys.argv[1] == '--fon':
    for fam, datei in FON_DATEIEN.items():
        print(f'    {fam!r}: {fon_schriften(sys.argv[2].rstrip("/") + "/" + datei)!r},')
    sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] == '--bitmap':
    print(bitmap_js())
    sys.exit(0)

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

# Pixelgrößen der Breitentabelle: lückenlos VON..BIS für jede Schriftdatei.
# Darüber rechnet der Player linear (floor(Vorschub * px / upm + 0.5)); das
# weicht von GDI dort nur noch bei einzelnen Zeichen um 1–2 px ab.
VON, BIS = 4, 300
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
    for fam, dateien in FAMILIEN.items():
        tabs = []   # je Schriftdatei [Vorschübe, [Folge je px VON..BIS]]
        idx = {}
        zuordnung = [None] * 4
        for st in range(4):
            # fehlender Schnitt: GDI nimmt den nächsten und macht ihn künstlich
            # schräg (Breiten bleiben) bzw. fett (je Zeichen 1 px mehr)
            datei = dateien[st] if st < len(dateien) else None
            fett = False
            if datei is None:
                datei = dateien[st & 1] if (st & 1) < len(dateien) else None
                if datei is None:
                    datei, fett = dateien[0], bool(st & 1)
            if datei not in idx:
                idx[datei] = len(tabs)
                upm = struct.unpack('>H', tabellen(open(ORDNER + datei, 'rb').read())['head'][18:20])[0]
                lin = linear(datei)
                folgen = []
                for px in range(VON, BIS + 1):
                    f = ImageFont.truetype(ORDNER + datei, px, layout_engine=ImageFont.Layout.BASIC)
                    folgen.append(breiten_packen(lin, upm, px, [round(f.getlength(z, mode='1')) for z in ZEICHEN]))
                tabs.append([lin, folgen])
            zuordnung[st] = idx[datei] * 2 + (1 if fett else 0)
        aus.append((fam, zuordnung, tabs))
    return aus


print()
print('// Zeichenbreiten wie GDI (gehintete, ganzzahlige Vorschübe) aller Schnitte')
print(f'// für jede Pixelgröße von CORE_FONT_WIDTHS_FROM bis {BIS}, Zeichen Windows-1252')
print('// 32..126 und 161..255. s: je Schnitt [normal, fett, kursiv, fett-kursiv]')
print('// Tabelle * 2 + (1 = künstlich fett: je Zeichen 1 px mehr); t: je Schriftdatei')
print('// [Vorschübe in 1/upm (zwei Base64-Ziffern je Zeichen), Folgen der Pixelgrößen')
print('// durch Komma getrennt]. Folge = Abweichung von floor(Vorschub * px / upm + 0.5):')
print('// erste Ziffer gemeinsamer Versatz + 32; dann je Ziffer v < 63: v / 3 Zeichen')
print('// überspringen, v % 3 = 0: -1, 1: +1, 2: nur Lücke; 63: nächste Ziffer - 32.')
print(f'export const CORE_FONT_WIDTHS_FROM = {VON};')
print('export const CORE_FONT_WIDTHS = {')
for fam, zuordnung, tabs in breiten():
    print(f"  '{fam}': {{ s: {zuordnung!r}, t: [")
    for lin, folgen in tabs:
        adv = ''.join(B64[a >> 6] + B64[a & 63] for a in lin)
        assert max(lin) < 4096
        print(f"    ['{adv}',\n      '{','.join(folgen)}'],")
    print('  ] },')
print('};')

# ------------------------------------------------------------ Systemschrift

# Breiten der Zeichen ZEICHEN in der Schrift „System“ (16 px), je Zeichen
# eine Ziffer zur Basis 36
SYSTEM_BREITEN = '44688b94446844448888888888448888e8a9a98aa4798caa9aa98a8e9a9444585887884884474c888858488a888545548888485a5784a8584458745457bbb8888888d999994444aaaaaaa8aaaaaa98888888c7888844448888888688888888'


def fon_breiten(pfad):
    """Breiten der ZEICHEN aus dem ersten Font einer .fon (NE-Datei, FNT 2.0/3.0)"""
    b = open(pfad, 'rb').read()
    ne = struct.unpack('<I', b[0x3c:0x40])[0]
    rt = ne + struct.unpack('<H', b[ne + 0x24:ne + 0x26])[0]
    shift = struct.unpack('<H', b[rt:rt + 2])[0]
    p = rt + 2
    while True:
        tid, cnt = struct.unpack('<HH', b[p:p + 4])
        assert tid, 'kein Font in der Datei'
        p += 8
        if tid == 0x8008:
            off = struct.unpack('<H', b[p:p + 2])[0] << shift
            break
        p += 12 * cnt
    f = b[off:]
    ver = struct.unpack('<H', f[:2])[0]
    first, last = f[95], f[96]
    tab, schritt = (118, 4) if ver == 0x200 else (148, 6)
    w = {first + i: struct.unpack('<H', f[tab + schritt * i:tab + schritt * i + 2])[0] for i in range(last - first + 1)}
    return ''.join('0123456789abcdefghijklmnopqrstuvwxyz'[w[c]] for c in list(range(32, 127)) + list(range(161, 256)))


print()
print('// Zeichenbreiten der Windows-Systemschrift „System“ (Bitmapschrift, Zelle')
print('// 13 + 3 px, fett), Zeichen wie oben; je Zeichen eine Ziffer zur Basis 36.')
print(f"export const SYSTEM_FONT_WIDTHS = '{SYSTEM_BREITEN}';")
print(bitmap_js())
