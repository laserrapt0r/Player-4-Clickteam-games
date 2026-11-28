// Sound bank (chunk 26216, "Sounds") loader for Fusion 2.0/2.5 builds.
// Layout per CTFAK SoundBank.cs (non-android path) and anaconda soundbank.py:
//   i32 numItems
//   per item:
//     u32 handle
//     i32 checksum
//     u32 references
//     i32 decompressedSize   (name bytes + sound bytes)
//     u32 flags              (byte + 3 padding bytes in CTFAK; same 32 bits)
//     i32 reserved
//     i32 nameLength         (characters; UTF-16 code units on PAMU builds)
//     if stored compressed:  i32 compressedSize, then zlib block
//     else:                  decompressedSize raw bytes
//   The (decompressed) blob is: name, then the sound file bytes (RIFF/WAVE,
//   OggS, ...). PlayFromDisk items (flags == 33) are stored uncompressed and
//   their blob is just the file path.

import { ByteReader } from '../bytereader.js';
import { inflateZlib } from '../inflate.js';

export const SOUND_FLAGS = {
  Wave: 1 << 0,
  MIDI: 1 << 1,
  LoadOnCall: 1 << 4,
  PlayFromDisk: 1 << 5,
  Loaded: 1 << 6,
};

function decodeFlags(flags) {
  const out = {};
  for (const [name, bit] of Object.entries(SOUND_FLAGS)) out[name] = (flags & bit) !== 0;
  return out;
}

// If the sound data is a RIFF/WAVE file, pull the fmt chunk details.
function parseWavFormat(data) {
  if (data.length < 44) return null;
  const r = new ByteReader(data);
  if (r.ascii(4) !== 'RIFF') return null;
  r.skip(4);
  if (r.ascii(4) !== 'WAVE') return null;
  while (r.remaining() >= 8) {
    const id = r.ascii(4);
    const size = r.u32();
    if (id === 'fmt ') {
      if (r.remaining() < 16) return null;
      const formatTag = r.u16();
      const channels = r.u16();
      const sampleRate = r.u32();
      const byteRate = r.u32();
      const blockAlign = r.u16();
      const bitsPerSample = r.u16();
      return { formatTag, channels, sampleRate, byteRate, blockAlign, bitsPerSample };
    }
    r.skip(size + (size & 1));
  }
  return null;
}

export function parseSoundBank(reader, { unicode = true, compressed = true } = {}) {
  const numItems = reader.i32();
  const items = [];
  for (let i = 0; i < numItems; i++) {
    const handle = reader.u32();
    const checksum = reader.i32();
    const references = reader.u32();
    const decompressedSize = reader.i32();
    const flags = reader.u32();
    const reserved = reader.i32();
    const nameLength = reader.i32();

    // PlayFromDisk items (flags == 33 in CTFAK; the blob is only the path)
    // are stored raw; everything else is a per-item zlib block.
    const storedRaw = !compressed || (flags & SOUND_FLAGS.PlayFromDisk) !== 0;
    let blob;
    if (storedRaw) {
      blob = reader.bytesCopy(decompressedSize);
    } else {
      const compressedSize = reader.i32();
      blob = inflateZlib(reader.bytes(compressedSize), decompressedSize);
    }

    const br = new ByteReader(blob);
    const name = br.string(unicode, nameLength).replace(/\0+$/, '');
    // For PlayFromDisk the blob holds nothing beyond the path; keep the whole
    // blob as data (mirrors CTFAK) so nothing is lost.
    const data = (flags & SOUND_FLAGS.PlayFromDisk) !== 0
      ? blob
      : blob.slice(br.tell());

    items.push({
      handle,
      checksum,
      references,
      flags,
      flagsDecoded: decodeFlags(flags),
      reserved,
      name,
      data,
      format: parseWavFormat(data),
    });
  }
  return items;
}
