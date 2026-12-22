#!/usr/bin/env python3
"""Wertet einen Lauf von tools/wine/ton/ton.sh aus.

    auswerten.py <ausgabeordner>

Liest info.txt (fenster-uhr, aufnahme-ab), wine-ton.log und ton.wav und
schreibt
  ereignisse.tsv  Zeit ab Fenster [s], Schnittstelle, Ereignis, Einzelheiten
                  dsound: start/stopp je Puffer (Format, Lautstärke in 1/100 dB,
                          Frequenz, Dauer, geschriebene Bytes)
                  wave:   start (waveOutOpen + erstes waveOutWrite) / stopp
                          (waveOutReset/-Close; Bytes, Dauer)
                  mci:    Befehle (MCI_OPEN/PLAY/STOP/CLOSE …, Datei, Ergebnis)
                  midi:   midiOutOpen-Ergebnis, Zahl der Kurzmeldungen
  einsaetze.tsv   hörbare Abschnitte im Mitschnitt: Beginn, Ende [s ab Fenster],
                  Spitzenpegel (0..1)
ton.wav wird danach gelöscht, außer mit BEHALTEN=1 (Aufnahmen sollen nicht
liegen bleiben). Nur Standardbibliothek.
"""
import array
import os
import re
import sys
import wave

out = sys.argv[1]
info = {}
for line in open(os.path.join(out, 'info.txt'), encoding='utf-8', errors='replace'):
    m = re.match(r'(fenster-uhr|aufnahme-ab): (-?[\d.]+)', line)
    if m:
        info[m.group(1)] = float(m.group(2))
uhr = info.get('fenster-uhr')

ev = []          # (t, schnittstelle, ereignis, einzelheiten)
fmt = None       # letztes Pufferformat aus CreateSoundBuffer
nbytes = None
puffer = {}      # Adresse -> Zustand
nr = 0
wav = {}         # waveOut-Handle -> Zustand
offen = None     # zuletzt geöffnetes waveOut (Handle steht erst beim Schreiben fest)
midi_kurz = 0
letzter_mci = None
huelle = None   # Befehl eines laufenden mciSendCommandA

LINE = re.compile(r'^(\d+\.\d+):[0-9a-f]+:(\w+):(\w+):(\S+) (.*)$')
path = os.path.join(out, 'wine-ton.log')
for raw in open(path, encoding='latin-1') if os.path.exists(path) else []:
    m = LINE.match(raw.rstrip('\n'))
    if not m:
        continue
    ts, klasse, kanal, fn, rest = float(m.group(1)), m.group(2), m.group(3), m.group(4), m.group(5)
    t = ts - uhr if uhr is not None else ts
    if kanal == 'dsound':
        if fn == 'DirectSoundDevice_CreateSoundBuffer':
            a = re.match(r'\(bufferbytes=(\d+)\)', rest)
            if a:
                nbytes = int(a.group(1))
            a = re.match(r'\(formattag=0x(\w+),chans=(\d+),samplerate=(\d+),bytespersec=(\d+),blockalign=(\d+),bitspersamp=(\d+)', rest)
            if a:
                fmt = dict(hz=int(a.group(3)), spuren=int(a.group(2)), bits=int(a.group(6)), bps=int(a.group(4)))
        elif fn == 'secondarybuffer_create' and rest.startswith('Created buffer at'):
            nr += 1
            puffer[rest.split()[-1]] = dict(nr=nr, fmt=fmt or {}, bytes=nbytes, vol=0, pan=0, freq=0, lock=0, play=None)
        elif fn.startswith('IDirectSoundBufferImpl_'):
            op = fn.split('_', 1)[1]
            a = re.match(r'\((\w+)(?:,(-?\w+))?(?:,(-?\w+))?(?:,(-?\w+))?', rest)
            if not a or a.group(1) not in puffer:
                continue
            p = puffer[a.group(1)]
            f = p['fmt']
            if op == 'SetVolume':
                p['vol'] = int(a.group(2))
                if p['play'] is not None:
                    ev.append((t, 'dsound', 'lautst', f"puffer={p['nr']} cB={p['vol']}"))
            elif op == 'SetPan':
                p['pan'] = int(a.group(2))
                if p['play'] is not None:
                    ev.append((t, 'dsound', 'pan', f"puffer={p['nr']} cB={p['pan']}"))
            elif op == 'SetFrequency':
                p['freq'] = int(a.group(2))
                if p['play'] is not None:
                    ev.append((t, 'dsound', 'frequenz', f"puffer={p['nr']} hz={p['freq']}"))
            elif op == 'Lock' and a.group(3) and rest.count(',') >= 6:
                p['lock'] += int(a.group(3))
            elif op == 'Play':
                p['play'] = t
                ev.append((t, 'dsound', 'start', f"puffer={p['nr']} hz={f.get('hz')} bits={f.get('bits')} spuren={f.get('spuren')} "
                           f"pufferbytes={p['bytes']} cB={p['vol']} pan={p['pan']} frequenz={p['freq']}"))
            elif op == 'Stop':
                if p['play'] is not None:
                    bps = f.get('bps') or 1
                    ev.append((t, 'dsound', 'stopp', f"puffer={p['nr']} lief={t - p['play']:.3f}s geschrieben={p['lock']}B={p['lock'] / bps:.3f}s"))
                    p['play'] = None
    elif kanal == 'winmm':
        if fn == 'waveOutOpen':
            a = re.match(r'\((\w+), (\d+), (\w+), (\w+), (\w+), (\w+)\)', rest)
            if a and int(a.group(6), 16) & 1 == 0:   # ohne WAVE_FORMAT_QUERY
                offen = dict(t=t, bytes=0, bloecke=0, laenge=0)
        elif fn == 'waveOutWrite':
            a = re.match(r'\((\w+), (\w+), (\d+)\)', rest)
            if a:
                h = a.group(1)
                if h not in wav and offen is not None:
                    wav[h] = offen
                    offen = None
                    wav[h]['start'] = t
                letzter = wav.get(h)
            a = re.match(r'dwBufferLength: (\d+)', rest)
            if a and letzter is not None:
                letzter['bytes'] += int(a.group(1))
                letzter['bloecke'] += 1
                letzter['laenge'] = max(letzter['laenge'], int(a.group(1)))
        elif fn in ('waveOutReset', 'waveOutClose'):
            a = re.match(r'\((\w+)\)', rest)
            w = wav.pop(a.group(1), None) if a else None
            if w is not None:
                ev.append((w['start'], 'wave', 'start', f"block={w['laenge']}B"))
                ev.append((t, 'wave', 'stopp', f"{fn} lief={t - w['start']:.3f}s geschrieben={w['bytes']}B in {w['bloecke']} Blöcken"))
        elif fn in ('PlaySoundA', 'PlaySoundW', 'sndPlaySoundA', 'sndPlaySoundW'):
            ev.append((t, 'wave', fn, rest))
        elif fn == 'midiOutOpen' and rest.startswith('=>'):
            ev.append((t, 'midi', 'midiOutOpen', rest))
        elif fn == 'midiOutShortMsg':
            midi_kurz += 1
    elif kanal == 'mmsys' and fn in ('sndPlaySound16', 'PlaySound16'):
        ev.append((t, 'wave', fn, rest))
    elif kanal == 'mci':
        # mciSendCommandA ruft mciSendCommandW mit demselben Befehl auf: ein
        # Ereignis je Befehl, das Ergebnis kommt aus der ersten "=>"-Zeile
        if fn in ('mciSendCommandA', 'mciSendCommandW', 'mciSendCommand16') and rest.startswith('('):
            a = re.match(r'\((\w+), (\w+), (\w+)', rest)
            if a and not (fn == 'mciSendCommandW' and huelle == a.group(2)):
                letzter_mci = len(ev)
                ev.append((t, 'mci', a.group(2), f"gerät={int(a.group(1), 16)} flags=0x{a.group(3).lstrip('0') or '0'}"))
                huelle = a.group(2) if fn != 'mciSendCommandW' else None
        elif fn in ('mciSendCommandW', 'mciSendCommandA') and rest.startswith('=>') and letzter_mci is not None:
            e = ev[letzter_mci]
            if 'ergebnis=' not in e[3]:
                ev[letzter_mci] = (e[0], e[1], e[2], e[3] + f" ergebnis={int(rest.split()[-1], 16)}")
            if fn == 'mciSendCommandA':
                huelle = None
        elif fn == 'MCI_Open' and 'lpstrElementName' in rest and letzter_mci is not None:
            e = ev[letzter_mci]
            name = rest.split('=', 1)[1].strip().replace('\\\\', '\\').split('\\')[-1].rstrip('"')
            ev[letzter_mci] = (e[0], e[1], e[2], e[3] + f" datei={name}")
        elif fn in ('mciSendStringA', 'mciSendStringW', 'mciSendString16') and rest.startswith('('):
            ev.append((t, 'mci', 'text', rest[:120]))
        elif fn == 'mciDriverNotify':
            ev.append((t, 'mci', 'notify', rest))
    elif klasse in ('err', 'fixme', 'warn') and kanal in ('midi', 'mci', 'mcimidi', 'winmm', 'dsound'):
        if 'Two names' not in rest:
            ev.append((t, kanal, klasse, rest[:120]))

for h, w in wav.items():
    if 'start' in w:
        ev.append((w['start'], 'wave', 'start', f"block={w['laenge']}B"))
        ev.append((float('inf'), 'wave', 'offen', f"geschrieben={w['bytes']}B in {w['bloecke']} Blöcken"))
if midi_kurz:
    ev.append((float('inf'), 'midi', 'kurzmeldungen', str(midi_kurz)))
ev.sort(key=lambda e: e[0])
with open(os.path.join(out, 'ereignisse.tsv'), 'w', encoding='utf-8') as f:
    for t, api, was, mehr in ev:
        f.write(f"{'' if t == float('inf') else f'{t:.3f}'}\t{api}\t{was}\t{mehr}\n")

# --- Mitschnitt: hörbare Abschnitte (10-ms-Fenster, Schwelle 0,4 % Vollaussteuerung)
wp = os.path.join(out, 'ton.wav')
if os.path.exists(wp):
    try:
        # parec schreibt die Länge nicht in den Kopf: Rohdaten nach dem Kopf lesen
        data = open(wp, 'rb').read()
        i = data.find(b'data')
        with wave.open(wp, 'rb') as w:
            rate, ch = w.getframerate(), w.getnchannels()
        pcm = array.array('h')
        body = data[i + 8:]
        pcm.frombytes(body[:len(body) // 2 * 2])
        win = rate // 100 * ch
        ab = info.get('aufnahme-ab', 0.0)
        seg = []
        start = None
        peak = 0
        still = 0
        for k in range(0, len(pcm) - win, win):
            block = pcm[k:k + win]
            p = max(max(block), -min(block)) / 32768
            tt = ab + k / ch / rate
            if p > 0.004:
                if start is None:
                    start, peak = tt, 0
                peak = max(peak, p)
                still = 0
            elif start is not None:
                still += 1
                if still >= 5:   # 50 ms Stille beenden einen Abschnitt
                    seg.append((start, tt - 0.04, peak))
                    start = None
        if start is not None:
            seg.append((start, ab + len(pcm) / ch / rate, peak))
        # parec beginnt erst einige 100 ms nach seinem Start aufzuzeichnen: den
        # ersten hörbaren Einsatz auf den ersten protokollierten Start legen
        # (Abstände und Längen stimmen, der Nullpunkt ist damit abgeglichen)
        erster = next((e[0] for e in ev if e[2] == 'start'), None)
        versatz = erster - seg[0][0] if seg and erster is not None else 0.0
        with open(os.path.join(out, 'einsaetze.tsv'), 'w', encoding='utf-8') as f:
            f.write(f"# Beginn\tEnde\tSpitze (Nullpunkt um {versatz:+.2f} s auf den ersten Start abgeglichen)\n")
            for a, b, p in seg:
                f.write(f"{a + versatz:.2f}\t{b + versatz:.2f}\t{p:.3f}\n")
    except Exception as e:   # noqa: BLE001 – Auswertung soll am Mitschnitt nicht scheitern
        print(f'Mitschnitt nicht auswertbar: {e}', file=sys.stderr)
    if not os.environ.get('BEHALTEN'):
        os.remove(wp)
print(f"{len(ev)} Ereignisse -> {os.path.join(out, 'ereignisse.tsv')}")
