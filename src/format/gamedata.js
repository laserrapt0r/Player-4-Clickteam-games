// Walks the PAME/PAMU chunk stream of a built Fusion game (or a .ccn).
// Decompresses/decrypts every chunk and hands the raw payloads to loaders.
// Loader registration happens in loaders/index.js; this module only knows
// the container format.

import { ByteReader } from './bytereader.js';
import { inflateZlib } from './inflate.js';
import { Decryptor } from './decrypt.js';
import { chunkName } from './chunknames.js';
import { gameToScreen, imageToScreen, screenBits } from './screencolour.js';

const CHUNK_FLAG_NONE = 0;
const CHUNK_FLAG_COMPRESSED = 1;
const CHUNK_FLAG_ENCRYPTED = 2;
const CHUNK_FLAG_COMPRESSED_ENCRYPTED = 3;

export class GameData {
  constructor() {
    this.unicode = false;
    this.runtimeVersion = 0;
    this.runtimeSubversion = 0;
    this.productVersion = 0;
    this.productBuild = 0;
    this.twoFivePlus = false;

    this.name = '';
    this.author = '';
    this.copyright = '';
    this.editorFilename = '';
    this.targetFilename = '';

    this.decryptor = new Decryptor(54);

    // id -> array of decoded payloads (Uint8Array); frames repeat.
    this.chunks = [];

    // Filled in by loaders:
    this.header = null;
    this.extendedHeader = null;
    this.frameItems = new Map(); // handle -> ObjectInfo
    this.frames = [];
    this.frameHandles = null;
    this.images = new Map(); // handle -> image
    this.sounds = [];
    this.music = [];
    this.fonts = [];
    this.globalValues = null;
    this.globalStrings = null;
    this.extensions = [];
  }

  read(reader, { onChunk = null, loaders = null } = {}) {
    const magic = reader.ascii(4);
    if (magic === 'PAMU') this.unicode = true;
    else if (magic === 'PAME') this.unicode = false;
    else throw new Error(`gamedata: unknown magic "${magic}"`);

    this.runtimeVersion = reader.u16();
    this.runtimeSubversion = reader.u16();
    this.productVersion = reader.i32();
    this.productBuild = reader.i32();

    while (!reader.eof()) {
      const id = reader.i16();
      const flag = reader.i16();
      const size = reader.i32();
      const raw = reader.bytes(size);

      let data;
      switch (flag) {
        case CHUNK_FLAG_NONE:
          data = raw;
          break;
        case CHUNK_FLAG_COMPRESSED: {
          const r = new ByteReader(raw);
          const decompSize = r.i32();
          const compSize = r.i32();
          data = inflateZlib(r.bytes(compSize), decompSize);
          break;
        }
        case CHUNK_FLAG_ENCRYPTED:
          data = this.decryptor.transformChunk(raw.slice());
          break;
        case CHUNK_FLAG_COMPRESSED_ENCRYPTED:
          data = this.decryptor.decodeMode3(raw, id, this.productBuild);
          break;
        default:
          throw new Error(`gamedata: unknown chunk flag ${flag} (chunk ${id})`);
      }

      this.chunks.push({ id, flag, data });
      this.handleChunk(id, data, loaders);
      if (onChunk) onChunk(id, chunkName(id), flag, data);
      if (id === 32639) break; // Last Chunk
    }
    this.toScreenColours();
  }

  handleChunk(id, data, loaders) {
    const r = new ByteReader(data);
    switch (id) {
      case 8740: { // Name — also detects unicode for old builds
        const start = r.tell();
        const s = r.ascii();
        if (s.length + 1 === r.size) {
          this.unicode = false;
          this.name = s;
        } else {
          r.seek(start);
          this.name = r.wide();
          this.unicode = true;
        }
        break;
      }
      case 8741: this.author = r.string(this.unicode); break;
      case 8763: this.copyright = r.string(this.unicode); break;
      case 8750: {
        this.editorFilename = r.string(this.unicode);
        if (this.productBuild > 285) { // Area 52, build 285: old order
          this.decryptor.makeKey(this.name, this.copyright, this.editorFilename);
        } else {
          this.decryptor.makeKey(this.editorFilename, this.name, this.copyright);
        }
        break;
      }
      case 8751: this.targetFilename = r.string(this.unicode); break;
      case 8787: this.twoFivePlus = true; break;
      case 8742: this.menuData = data; break; // Win32-Menüvorlage (menu.js)
      default:
        break;
    }
    if (loaders) {
      const loader = loaders[id];
      if (loader) loader(this, new ByteReader(data), data);
    }
  }

  // the colours a 15/16-bit screen shows (screencolour.js)
  toScreenColours() {
    const bits = screenBits(this.header?.graphicsMode, !!this.header?.flags?.changeResolutionMode);
    if (!bits) return;
    gameToScreen(this, bits);
    for (const img of this.images.values()) if (img.rgba) imageToScreen(img.rgba, bits);
  }
}

// Convenience: parse from a raw game-data block (already located).
export function parseGameData(u8, opts) {
  const gd = new GameData();
  gd.read(new ByteReader(u8), opts);
  return gd;
}
