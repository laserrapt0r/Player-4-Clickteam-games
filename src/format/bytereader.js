// Little-endian binary reader over a Uint8Array.
// String conventions follow the Fusion formats: length-prefixed or
// zero-terminated, in either 8-bit (cp1252-ish) or UTF-16LE depending on
// whether the file is a PAMU/unicode build.

export class ByteReader {
  constructor(data) {
    if (data instanceof ArrayBuffer) data = new Uint8Array(data);
    this.u8 = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.pos = 0;
  }

  get size() { return this.u8.length; }
  tell() { return this.pos; }
  seek(pos) { this.pos = pos; return this; }
  skip(n) { this.pos += n; return this; }
  eof() { return this.pos >= this.u8.length; }
  remaining() { return this.u8.length - this.pos; }

  i8() { return this.view.getInt8(this.pos++); }
  u8_() { return this.view.getUint8(this.pos++); }
  byte() { return this.view.getUint8(this.pos++); }
  i16() { const v = this.view.getInt16(this.pos, true); this.pos += 2; return v; }
  u16() { const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
  i32() { const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; }
  u32() { const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
  f32() { const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
  f64() { const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; }

  peekU16() { return this.view.getUint16(this.pos, true); }
  peekI16() { return this.view.getInt16(this.pos, true); }
  peekI32() { return this.view.getInt32(this.pos, true); }
  peekU32() { return this.view.getUint32(this.pos, true); }

  bytes(n) {
    const v = this.u8.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }
  bytesCopy(n) {
    const v = this.u8.slice(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }

  // 8-bit string; length -1 = zero-terminated
  ascii(length = -1) {
    let s = '';
    if (this.pos >= this.size) return s;
    if (length >= 0) {
      for (let i = 0; i < length; i++) s += String.fromCharCode(this.byte());
    } else {
      let b = this.byte();
      while (b !== 0) {
        s += String.fromCharCode(b);
        if (this.pos >= this.size) break;
        b = this.byte();
      }
    }
    return s;
  }

  // UTF-16LE string; length -1 = zero-terminated (length is in characters)
  wide(length = -1) {
    let s = '';
    if (this.pos >= this.size) return s;
    if (length >= 0) {
      for (let i = 0; i < length; i++) s += String.fromCharCode(this.u16());
    } else {
      let c = this.u16();
      while (c !== 0) {
        s += String.fromCharCode(c);
        if (this.pos >= this.size) break;
        c = this.u16();
      }
    }
    return s;
  }

  // "Yuniversal": wide on unicode builds, ascii otherwise
  string(unicode, length = -1) {
    return unicode ? this.wide(length) : this.ascii(length);
  }

  // r,g,b,a bytes -> 0xAARRGGBB-style object
  color() {
    const r = this.byte(), g = this.byte(), b = this.byte(), a = this.byte();
    return { r, g, b, a };
  }

  sub(n) {
    return new ByteReader(this.bytes(n));
  }
}
