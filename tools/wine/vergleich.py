#!/usr/bin/env python3
"""Vergleicht Aufnahmen des Originals (tools/wine/stapel.sh) mit denen des
Players (tools/browser-sweep.sh, report.json + tNN.png) und schreibt
<aus>/vergleich.tsv, Gegenüberstellungen <aus>/paare/<slug>-tNN.png
(Original | Player | Abweichungsmaske) und Kontaktabzüge <aus>/abzug-NN.png
(auffälligste zuerst).

  tools/wine/vergleich.py <orig-ordner> <player-ordner> <aus> [--texte <ordner mit <slug>.tsv>]
                          [--zeiten 1,8] [--paare 320]

Maße je Spiel und Zeitpunkt (Client-Bereich ohne Rahmen/Titel/Menüleiste,
Player-Bild auf Spielfeldgröße gebracht):
  abw     Anteil Pixel, die auch bei 1 px Verschiebung um mehr als 48/255
          abweichen (unempfindlich gegen Kantenglättung)
  abw_txt dasselbe nur in den Boxen der Textobjekte von Frame 1 (um 8 px
          erweitert, nach unten um die Boxhöhe: Überlauf), abw_rest außerhalb
          (nur wenn --texte gegeben und der Player noch in Frame 1 ist)
  bew_o / bew_p  Anteil Pixel, die sich zwischen erstem und letztem Zeitpunkt
          geändert haben (Original / Player): Animation, Framewechsel
Mit --texte dazu <aus>/umbruch.tsv: je Textobjekt von Frame 1 die Textzeilen
(Tinte in Textfarbe, Zeilen durch >= 2 leere Pixelzeilen getrennt) im Original
und im Player. `gleich` = 1: gleich viele Zeilen und jede gleich breit (bis auf
max(6 px, 4 %): ein Wort mehr oder weniger fällt auf, Hinting nicht);
`dlinks`/`dbreite`: größte Abweichung von Zeilenanfang und Zeilenbreite in px.
Nur Objekte mit Tinte auf beiden Seiten zählen; die Bilanz steht am Ende.
Dazu die Bilanz je Zeitpunkt und Schriftklasse (Kern-, System-, Bitmap-, Fremdschrift).
Merker: GROESSE (Fenster mit Rahmen, Client-Größe ungleich Spielfeld), VOLLBILD
(Original füllt den Bildschirm, Spielfeld liegt darin: Spalte lage), MENUE
(Menüleiste nur auf einer Seite), BEWEGUNG (nur eine Seite ändert sich),
FEHLT (Aufnahme fehlt).
Braucht python3 mit Pillow und numpy sowie `montage` (ImageMagick) auf dem Host.
"""
import json
import os
import subprocess
import sys

import numpy as np
from PIL import Image

MENU_GRAU = (212, 208, 200)


def client_bereich(img):
    """Client-Bereich im Fensterbild des Wine-Desktops: (x0, y0, x1, y1), Menühöhe, Rahmen ja/nein.
    Rahmen 4 px (grau, weiß, grau, grau), Titelzeile 19 px, Menüleiste 19 px je Zeile."""
    a = np.asarray(img.convert('RGB'))
    h, w = a.shape[:2]

    def px(y, x):
        return tuple(int(v) for v in a[y, x])
    rahmen = h > 60 and w > 60 and px(0, 0) == MENU_GRAU and px(1, 1) == (255, 255, 255) and px(2, 2) == MENU_GRAU
    x0, y0, x1, y1 = (4, 23, w - 4, h - 4) if rahmen else (0, 0, w, h)
    n = 0
    while y0 + n < min(y1, y0 + 80) and px(y0 + n, x0) == MENU_GRAU and px(y0 + n, x0 + 1) == MENU_GRAU:
        n += 1
    m = 0 if n < 19 else 19 if n > 57 else n
    return (x0, y0 + m, x1, y1), m, rahmen


def abweichung(a, b, schwelle=48):
    """Maske der Pixel, die in b in keiner 3x3-Nachbarschaft ähnlich vorkommen (und umgekehrt)."""
    a = a.astype(np.int16)
    b = b.astype(np.int16)

    def einseitig(p, q):
        best = np.full(p.shape[:2], 999, np.int16)
        qp = np.pad(q, ((1, 1), (1, 1), (0, 0)), mode='edge')
        for dy in range(3):
            for dx in range(3):
                d = np.abs(p - qp[dy:dy + p.shape[0], dx:dx + p.shape[1]]).max(axis=2)
                best = np.minimum(best, d)
        return best > schwelle
    return einseitig(a, b) | einseitig(b, a)


def lade_orig(pfad):
    img = Image.open(pfad).convert('RGB')
    box, m, rahmen = client_bereich(img)
    return img.crop(box), m, rahmen


def lade_player(pfad, stats):
    img = Image.open(pfad).convert('RGB')
    cw, ch = (stats or {}).get('w') or img.width, (stats or {}).get('h') or img.height
    scale = img.width / cw
    sh = round(ch * scale)
    m = max(0, img.height - sh)
    stage = img.crop((0, m, img.width, img.height))
    if scale != 1:
        stage = stage.resize((cw, ch), Image.NEAREST if scale == int(scale) else Image.BILINEAR)
    return stage, m


def einpassen(o, p):
    """Lage des Spielfelds (Player-Bild p) im Client-Bereich o: bündig oben links
    oder zentriert, die besser passende. -> ((maske, ao, ap, ox, oy), größer?)"""
    dw, dh = o.width - p.width, o.height - p.height
    lagen = [(0, 0)]
    gross = abs(dw) > 1 or abs(dh) > 1
    if gross:
        lagen += [(dw // 2, dh // 2), (-(-dw // 2), -(-dh // 2))]
    best = None
    for ox, oy in dict.fromkeys(lagen):
        # Ausschnitt in beiden Bildern (negative Lage: Player größer)
        w, h = min(o.width, p.width), min(o.height, p.height)
        ao = np.asarray(o.crop((max(0, ox), max(0, oy), max(0, ox) + w, max(0, oy) + h)))
        ap = np.asarray(p.crop((max(0, -ox), max(0, -oy), max(0, -ox) + w, max(0, -oy) + h)))
        mask = abweichung(ao, ap)
        if best is None or mask.mean() < best[0].mean():
            best = (mask, ao, ap, ox, oy)
    return best, gross


def frame_bei(report, sec):
    idx = None
    for f in report.get('frames', []):
        if f['atMs'] <= sec * 1000 + 300:
            idx = f['index']
    return idx


def text_maske(tsv, shape):
    mask = np.zeros(shape, bool)
    if not os.path.exists(tsv):
        return None
    n = 0
    for line in open(tsv, encoding='utf-8', errors='replace'):
        p = line.rstrip('\n').split('\t')
        if p[0] != 'text':
            continue
        x, y, w, h = (int(float(v)) for v in p[1:5])
        x0, y0, x1, y1 = max(0, x - 8), max(0, y - 8), min(shape[1], x + w + 8), min(shape[0], y + 2 * h + 8)
        if x1 > x0 and y1 > y0:
            mask[y0:y1, x0:x1] = True
            n += 1
    return mask if n else None


def text_zeilen(arr, x, y, w, h, farbe, tol):
    """Textzeilen eines Textobjekts: [(oben, unten, links, rechts)] relativ zur
    Box, aus den Pixeln in Textfarbe in der Box (seitlich +8 px, nach unten
    max(40, 2h) für den Überlauf)."""
    x0, y0 = max(0, x - 8), max(0, y - 4)
    x1, y1 = min(arr.shape[1], x + w + 8), min(arr.shape[0], y + h + max(40, 2 * h))
    if x1 - x0 < 4 or y1 - y0 < 4:
        return []
    reg = arr[y0:y1, x0:x1].astype(np.int16)
    m = np.abs(reg - np.int16(farbe)).max(axis=2) <= tol
    rows = m.any(axis=1)
    out, start, leer = [], None, 0
    for i, r in enumerate(list(rows) + [False, False]):
        if r:
            if start is None:
                start = i
            leer = 0
        elif start is not None:
            leer += 1
            if leer >= 2:
                xs = np.where(m[start:i - 1].any(axis=0))[0]
                out.append((start + y0 - y, i - 1 + y0 - y, int(xs.min()) + x0 - x, int(xs.max()) + 1 + x0 - x))
                start = None
    return out


KERNSCHRIFTEN = {'arial', 'helvetica', 'times new roman', 'times', 'courier new', 'comic sans ms', 'verdana', 'georgia',
                 'trebuchet ms', 'impact', 'arial black'}
BITMAPSCHRIFTEN = {'ms sans serif', 'small fonts', 'courier', 'fixedsys', 'helv'}


def schriftklasse(name):
    """Kernschrift (Tabelle aus den Schriftdateien), Systemschrift (Font-Handle ohne Eintrag oder „System“),
    Bitmap-Schrift (Tabelle aus Wines Nachbauten), sonst Fremdschrift (Wine ersetzt sie wie der Player)"""
    n = name.strip().lower()
    if n in ('<system>', 'system'):
        return 'Systemschrift'
    if n in BITMAPSCHRIFTEN:
        return 'Bitmap-Schrift'
    return 'Kernschrift' if n in KERNSCHRIFTEN else 'Fremdschrift'


def umbruch_vergleich(tsv, ao, ap):
    """je Textobjekt der TSV (tools/wine/texte.mjs) eine Zeile für umbruch.tsv"""
    out = []
    if not os.path.exists(tsv):
        return out
    for line in open(tsv, encoding='utf-8', errors='replace'):
        p = line.rstrip('\n').split('\t')
        if p[0] != 'text' or len(p) < 10:
            continue
        x, y, w, h = (int(float(v)) for v in p[1:5])
        try:
            farbe = [int(v) for v in p[9].split(',')]
        except ValueError:
            continue
        zo = text_zeilen(ao, x, y, w, h, farbe, 40)
        zp = text_zeilen(ap, x, y, w, h, farbe, 110)
        if not zo or not zp:
            continue
        gleich = len(zo) == len(zp)
        dl = db = 0
        for a, b in zip(zo, zp):
            wa, wb = a[3] - a[2], b[3] - b[2]
            db = max(db, abs(wa - wb))
            dl = max(dl, abs(a[2] - b[2]))
            if abs(wa - wb) > max(6, 0.04 * wa):
                gleich = False
        out.append([x, y, w, h, p[5], p[6], p[7], p[8], len(zo), len(zp), int(gleich), dl, db, p[10] if len(p) > 10 else ''])
    return out


def main():
    args = sys.argv[1:]
    opt = {'--texte': None, '--zeiten': '1,8', '--paare': '320'}
    pos = []
    while args:
        a = args.pop(0)
        if a in opt:
            opt[a] = args.pop(0)
        else:
            pos.append(a)
    orig, player, aus = pos
    zeiten = [int(z) for z in opt['--zeiten'].split(',')]
    pw = int(opt['--paare'])
    os.makedirs(os.path.join(aus, 'paare'), exist_ok=True)
    rows = []
    umbruch = []
    for slug in sorted(os.listdir(orig)):
        od = os.path.join(orig, slug)
        if not os.path.isdir(od):
            continue
        pd = os.path.join(player, slug)
        try:
            report = json.load(open(os.path.join(pd, 'report.json')))
        except (OSError, ValueError):
            report = {}
        stats = {s['sec']: s.get('stats') for s in report.get('shots', [])}
        bilder = {}
        for t in zeiten:
            name = 't%02d.png' % t
            row = {'slug': slug, 't': t, 'merker': []}
            rows.append(row)
            op, pp = os.path.join(od, name), os.path.join(pd, name)
            if not os.path.exists(op) or not os.path.exists(pp):
                row['merker'].append('FEHLT-' + ('orig' if not os.path.exists(op) else 'player'))
                continue
            o, mo, rahmen = lade_orig(op)
            p, mp = lade_player(pp, stats.get(t))
            row.update(orig='%dx%d' % o.size, player='%dx%d' % p.size, menue_o=mo, menue_p=mp,
                       frame_p=frame_bei(report, t))
            if (mo > 0) != (mp > 0):
                row['merker'].append('MENUE')
            # Lage des Spielfelds im Client-Bereich: bündig oben links (Fenster in
            # Spielfeldgröße; Wine schneidet mit Menüleiste unten 1 px ab) oder
            # zentriert (bildschirmfüllendes/größeres Fenster) – die besser passende
            best, gross = einpassen(o, p)
            if gross:
                row['merker'].append('GROESSE' if rahmen and o.width < 1000 else 'VOLLBILD')
            mask, ao, ap, ox, oy = best
            w, h = mask.shape[1], mask.shape[0]
            row['lage'] = '%d,%d' % (ox, oy)
            row['abw'] = mask.mean()
            if opt['--texte'] and row['frame_p'] == 0 and ox >= 0 and oy >= 0:
                tm = text_maske(os.path.join(opt['--texte'], slug + '.tsv'), mask.shape)
                if tm is not None and tm.any() and (~tm).any():
                    row['abw_txt'] = mask[tm].mean()
                    row['abw_rest'] = mask[~tm].mean()
                umbruch += [[slug, t] + u for u in umbruch_vergleich(os.path.join(opt['--texte'], slug + '.tsv'), ao, ap)]
            bilder[t] = (ao, ap)
            # Gegenüberstellung
            mimg = Image.fromarray(np.where(mask[..., None], np.uint8([255, 0, 255]), (ao // 3).astype(np.uint8)).astype(np.uint8))
            sc = pw / w
            tile = (pw, max(1, round(h * sc)))
            pair = Image.new('RGB', (pw * 3 + 8, tile[1]), (90, 90, 90))
            for i, im in enumerate((Image.fromarray(ao), Image.fromarray(ap), mimg)):
                pair.paste(im.resize(tile, Image.BILINEAR), (i * (pw + 4), 0))
            pair.save(os.path.join(aus, 'paare', '%s-t%02d.png' % (slug, t)))
        if len(bilder) >= 2:
            t0, t1 = min(bilder), max(bilder)
            if bilder[t0][0].shape == bilder[t1][0].shape:
                bo = abweichung(bilder[t0][0], bilder[t1][0]).mean()
                bp = abweichung(bilder[t0][1], bilder[t1][1]).mean()
                for r in rows[-len(zeiten):]:
                    r['bew_o'], r['bew_p'] = bo, bp
                    if r['t'] == t1 and (bo > 0.002) != (bp > 0.002):
                        r['merker'].append('BEWEGUNG')
    cols = ['slug', 't', 'orig', 'player', 'lage', 'menue_o', 'menue_p', 'frame_p', 'abw', 'abw_txt', 'abw_rest', 'bew_o', 'bew_p', 'merker']

    def fmt(v):
        if isinstance(v, float):
            return '%.4f' % v
        if isinstance(v, list):
            return ','.join(v)
        return '' if v is None else str(v)
    rows.sort(key=lambda r: -(r.get('abw') or 0) - (1 if r['merker'] else 0))
    with open(os.path.join(aus, 'vergleich.tsv'), 'w') as f:
        f.write('\t'.join(cols) + '\n')
        for r in rows:
            f.write('\t'.join(fmt(r.get(c)) for c in cols) + '\n')
    # Kontaktabzüge, auffälligste Spiele zuerst (8 Paare je Blatt): je Spiel der
    # Zeitpunkt mit der größten Abweichung, der andere nur bei BEWEGUNG
    files = []
    seen = set()
    for r in sorted(rows, key=lambda r: -(r.get('abw') or 0)):
        if r['slug'] in seen and 'BEWEGUNG' not in r['merker']:
            continue
        seen.add(r['slug'])
        files.append(os.path.join(aus, 'paare', '%s-t%02d.png' % (r['slug'], r['t'])))
    files = [f for f in files if os.path.exists(f)]
    for i in range(0, len(files), 8):
        cmd = ['montage', '-label', '%t', '-pointsize', '11'] + files[i:i + 8] + [
            '-tile', '1x', '-geometry', '+2+2', '-background', '#222', '-fill', 'white',
            os.path.join(aus, 'abzug-%02d.png' % (i // 8 + 1))]
        subprocess.run(cmd, check=False)
    print('%d Zeilen -> %s' % (len(rows), os.path.join(aus, 'vergleich.tsv')))
    if opt['--texte']:
        with open(os.path.join(aus, 'umbruch.tsv'), 'w') as f:
            f.write('slug\tt\tx\ty\tw\th\tschrift\thoehe\tgewicht\tausrichtung\tzeilen_o\tzeilen_p\tgleich\tdlinks\tdbreite\ttext\n')
            for u in umbruch:
                f.write('\t'.join(str(v) for v in u) + '\n')
        n = len(umbruch)
        g = sum(u[12] for u in umbruch)
        txt = [r['abw_txt'] for r in rows if isinstance(r.get('abw_txt'), float)]
        print('Textobjekte mit Tinte auf beiden Seiten: %d, Umbruch gleich: %d (%.1f %%); Abweichung in Textbereichen im Mittel %.4f (%d Aufnahmen)'
              % (n, g, 100 * g / n if n else 0, sum(txt) / len(txt) if txt else 0, len(txt)))
        # dasselbe je Schriftklasse und Zeitpunkt
        for t in sorted({u[1] for u in umbruch}):
            for klasse in ('Kernschrift', 'Systemschrift', 'Bitmap-Schrift', 'Fremdschrift'):
                us = [u for u in umbruch if u[1] == t and schriftklasse(u[6]) == klasse]
                if us:
                    gk = sum(u[12] for u in us)
                    print('  t=%s %-14s %3d Texte, Umbruch gleich %3d (%.1f %%)' % (t, klasse, len(us), gk, 100 * gk / len(us)))


if __name__ == '__main__':
    main()
