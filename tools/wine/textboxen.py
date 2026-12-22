#!/usr/bin/env python3
"""Textobjekte eines Frames im Original und im Player nebeneinander, mit
eingezeichneter Box, plus gemessene Lage der Schrift relativ zur Box.

  tools/wine/textboxen.py <orig.png> <player.png> <texte.tsv> <aus.png> [--nur Arial,Times] [--bei x,y[;x,y…]] [--zoom 2]

orig.png: Fensterbild aus tools/wine/original.sh, player.png: Bild des
Players (browser-sweep, mit oder ohne Menüleiste; Spielfeldgröße aus der
app-Zeile der TSV), texte.tsv: Ausgabe von tools/wine/texte.mjs für den Frame.
Ausgabe je Textobjekt eine Zeile: Box, Schrift, und für Original und Player
der Tintenkasten (Pixel in Textfarbe) relativ zur Box: links/oben/rechts/unten
(negativ = innerhalb, positiv = ragt über die Box hinaus) und die Zahl der
Tintenzeilen-Gruppen (Textzeilen). Das Bild zeigt je Objekt Original (links)
und Player (rechts), Box als Rahmen.
"""
import sys

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, __import__('os').path.dirname(__file__))
from vergleich import client_bereich, einpassen  # noqa: E402


def tinte(a, farbe, tol):
    d = np.abs(a.astype(np.int16) - np.int16(farbe)).max(axis=2)
    return d <= tol


def kasten(mask):
    ys, xs = np.where(mask)
    if not len(ys):
        return None
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


def zeilen(mask):
    """Zahl der Textzeilen: Gruppen von Tintenzeilen, getrennt durch >= 2 leere Pixelzeilen."""
    rows = mask.any(axis=1)
    n, leer, drin = 0, 2, False
    for r in rows:
        if r:
            if not drin and leer >= 2:
                n += 1
            drin, leer = True, 0
        else:
            leer += 1
            if leer >= 2:
                drin = False
    return n


def main():
    args = sys.argv[1:]
    nur, zoom, bei = None, 2, None
    pos = []
    while args:
        a = args.pop(0)
        if a == '--nur':
            nur = [n.strip().lower() for n in args.pop(0).split(',')]
        elif a == '--bei':
            bei = [tuple(int(v) for v in q.split(',')) for q in args.pop(0).split(';')]
        elif a == '--zoom':
            zoom = int(args.pop(0))
        else:
            pos.append(a)
    op, pp, tsv, aus = pos
    lines = [l.rstrip('\n').split('\t') for l in open(tsv, encoding='utf-8', errors='replace')]
    app = next(l for l in lines if l[0] == 'app')
    fw, fh = int(app[4]), int(app[5])
    oimg = Image.open(op).convert('RGB')
    box, _, _ = client_bereich(oimg)
    o = oimg.crop(box)
    pimg = Image.open(pp).convert('RGB')
    # Player: Spielfeld unten bündig (Menüleiste darüber), ggf. skaliert
    ww = int(app[1]) if app[1].isdigit() else fw
    wh = int(app[2]) if app[2].isdigit() else fh
    cw, ch = min(fw, ww), min(fh, wh)
    scale = pimg.width / cw
    p = pimg.crop((0, pimg.height - round(ch * scale), pimg.width, pimg.height))
    if scale != 1:
        p = p.resize((cw, ch), Image.NEAREST)
    (_, ao, ap, ox, oy), _ = einpassen(o, p)
    tiles = []
    for l in lines:
        if l[0] != 'text':
            continue
        x, y, w, h = (int(float(v)) for v in l[1:5])
        face, hoehe, gew, al, farbe, text = l[5], l[6], l[7], l[8], l[9], l[10] if len(l) > 10 else ''
        if nur and face.strip().lower() not in nur:
            continue
        if bei and (x, y) not in bei:
            continue
        farbe = [int(v) for v in farbe.split(',')]
        mx, mo, mu = 40, 30, max(40, 2 * h)
        x0, y0, x1, y1 = max(0, x - mx), max(0, y - mo), min(ao.shape[1], x + w + mx), min(ao.shape[0], y + h + mu)
        if x1 - x0 < 8 or y1 - y0 < 8:
            continue
        res = []
        ims = []
        for arr, tol in ((ao, 40), (ap, 110)):
            reg = arr[y0:y1, x0:x1]
            m = tinte(reg, farbe, tol)
            k = kasten(m)
            if k is None:
                res.append('keine Tinte')
            else:
                res.append('l%+d o%+d r%+d u%+d z%d' % (x - (x0 + k[0]), y - (y0 + k[1]), (x0 + k[2]) - (x + w), (y0 + k[3]) - (y + h), zeilen(m)))
            im = Image.fromarray(reg).resize(((x1 - x0) * zoom, (y1 - y0) * zoom), Image.NEAREST)
            d = ImageDraw.Draw(im)
            d.rectangle(((x - x0) * zoom - 1, (y - y0) * zoom - 1, (x + w - x0) * zoom, (y + h - y0) * zoom), outline=(0, 255, 255))
            ims.append(im)
        print('%4d %4d %4dx%-4d %-18s %4s %4s %s | orig %-28s | player %-28s | %s' % (x, y, w, h, face[:18], hoehe, gew, al, res[0], res[1], text[:40]))
        tile = Image.new('RGB', (ims[0].width * 2 + 6, ims[0].height), (255, 0, 255))
        tile.paste(ims[0], (0, 0))
        tile.paste(ims[1], (ims[0].width + 6, 0))
        tiles.append(tile)
    if tiles:
        W = max(t.width for t in tiles)
        H = sum(t.height + 6 for t in tiles)
        sheet = Image.new('RGB', (W, H), (60, 60, 60))
        yy = 0
        for t in tiles:
            sheet.paste(t, (0, yy))
            yy += t.height + 6
        sheet.save(aus)


if __name__ == '__main__':
    main()
