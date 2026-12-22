#!/usr/bin/env python3
"""Erzeugt eine unter Wine lauffähige Kopie von knps.dll (Klik & Play, 16 Bit).

    patch_knps.py <knps.dll> <ausgabe.dll>

Die K&P-Laufzeit wartet in einer Schleife auf den Zähler, den ihr
timeSetEvent-Callback hochzählt. Wine führt diesen Callback nicht aus,
solange der Hauptthread den Win16Mutex hält – das Spiel bleibt nach dem
ersten Bild stehen. Der Patch hängt an die beiden Stellen, die den Zähler
lesen, einen PeekMessage-Aufruf (gibt den Mutex kurz frei); die Stubs landen
in einer verlängerten Kopie des Code-Segments 2 am Dateiende. Geprüft wird
die Fassung mit Segment-2-Länge 0x278c (die der Relive-Sammlung).
"""
import struct
import sys

src, dst = sys.argv[1], sys.argv[2]
d = bytearray(open(src, 'rb').read())
ne = struct.unpack_from('<I', d, 0x3c)[0]
assert d[ne:ne + 2] == b'NE', 'keine NE-Datei'
segtab = ne + struct.unpack_from('<H', d, ne + 0x22)[0]
shift = struct.unpack_from('<H', d, ne + 0x32)[0]
off, ln, flags, _ = struct.unpack_from('<HHHH', d, segtab + 8)   # Segment 2
off <<= shift
assert ln == 0x278c, 'unbekannte knps.dll-Fassung'
code = bytearray(d[off:off + ln])
nrel = struct.unpack_from('<H', d, off + ln)[0]
rel = bytes(d[off + ln:off + ln + 2 + 8 * nrel])
assert code[0x17d5:0x17d8] == bytes([0x1e, 0x58, 0x90]) and code[0x17e8:0x17eb] == bytes([0x1e, 0x58, 0x90])
assert code[0x1914] == 0x9a   # call far USER.PeekMessage (Ziel steht bei 0x1915)


def stub(tail):
    return (bytes([0x55, 0x8b, 0xec, 0x1e, 0x8e, 0xd8,       # push bp; mov bp,sp; push ds; mov ds,ax
                   0x66, 0x60, 0x06,                         # pushad; push es
                   0x83, 0xec, 0x16, 0x8b, 0xc4,             # sub sp,16h; mov ax,sp
                   0x16, 0x50, 0x6a, 0x00,                   # push ss; push ax; push 0
                   0x68, 0xff, 0xff, 0x68, 0xff, 0xff, 0x6a, 0x00,   # push ffff; push ffff; push 0
                   0x2e, 0xff, 0x1e, 0x15, 0x19,             # call far [cs:1915h]  (PeekMessage)
                   0x83, 0xc4, 0x16, 0x07, 0x66, 0x61])      # add sp,16h; pop es; popad
            + tail + bytes([0x1f, 0x5d, 0xcb]))              # pop ds; pop bp; retf


def hook(at, tail):
    tgt = len(code)
    code.extend(stub(tail))
    j = at + 3
    code[j:j + 3] = bytes([0xe9]) + struct.pack('<h', tgt - (j + 3))


hook(0x17d5, bytes([0xa1, 0x72, 0x0e, 0x8b, 0x16, 0x74, 0x0e]))   # mov ax,[e72]; mov dx,[e74]
hook(0x17e8, bytes([0xa1, 0x6e, 0x0e]))                           # mov ax,[e6e]
out = bytearray(d)
while len(out) % (1 << shift):
    out.append(0)
newoff = len(out)
out += code + rel
struct.pack_into('<HHHH', out, segtab + 8, newoff >> shift, len(code), flags, len(code))
open(dst, 'wb').write(out)
print('knps.dll gepatcht: Segment 2 ->', hex(newoff), 'Länge', hex(len(code)))
