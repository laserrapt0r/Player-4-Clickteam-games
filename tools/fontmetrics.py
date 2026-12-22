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
