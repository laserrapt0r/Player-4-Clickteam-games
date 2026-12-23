// "Formatted Text" object (type 8): object data and a small RTF reader
// (fonts, colors, size, bold/italic/underline, alignment, paragraphs, tabs,
// Unicode and code page characters). Pictures, tables and fields are left
// out.

const latin = new TextDecoder('windows-1252');

// u32 size, version, options (bit 1: transparent, the others drawn on the
// background color), background color, u16 width, height, u32 0,
// u32 length, RTF text
export function readRtfObject(r) {
  r.skip(8);
  const options = r.u32();
  const backColor = r.color();
  const width = r.u16();
  const height = r.u16();
  r.skip(4);
  const n = Math.min(r.u32(), r.remaining());
  const bytes = r.bytes(n);
  let text = '';
  for (let i = 0; i < n; i++) text += String.fromCharCode(bytes[i]);
  return { options, transparent: (options & 2) !== 0, backColor, width, height, text };
}

const SKIP = new Set(['stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr', 'footnote', 'generator', 'listtable', 'listoverridetable']);
const CHARS = { tab: '\t', emdash: '\u2014', endash: '\u2013', lquote: '\u2018', rquote: '\u2019', ldblquote: '\u201c', rdblquote: '\u201d', bullet: '\u2022', '~': '\u00a0', _: '-' };
const PLAIN = { font: 0, size: 24, bold: false, italic: false, underline: false, color: 0 };

// -> [{ align: 'left'|'center'|'right', runs: [{ text, face, size (pt/2), bold, italic, underline, color }] }]
export function parseRtf(src) {
  const fonts = new Map();
  const colors = [];
  let color = null;
  const out = [];
  let align = 'left';
  let runs = [];
  let state = { ...PLAIN, dest: null, uc: 1, font: 0 };
  let defaultFont = 0;
  const stack = [];
  let fontNo = 0, fontName = '';
  let skipChars = 0;

  const put = (s) => {
    if (skipChars > 0) { skipChars--; return; }
    if (state.dest === 'fonttbl') {
      for (const c of s) {
        if (c === ';') { fonts.set(fontNo, fontName.trim()); fontName = ''; } else fontName += c;
      }
      return;
    }
    if (state.dest === 'colortbl') {
      if (s === ';') { colors.push(color); color = null; }
      return;
    }
    if (state.dest) return;
    const last = runs.at(-1);
    const { font, size, bold, italic, underline, color: c } = state;
    if (last && last.font === font && last.size === size && last.bold === bold && last.italic === italic && last.underline === underline && last.c === c) last.text += s;
    else runs.push({ text: s, font, size, bold, italic, underline, c });
  };
  const endParagraph = () => { out.push({ align, size: state.size, font: state.font, runs }); runs = []; };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') { stack.push(state); state = { ...state }; continue; }
    if (ch === '}') { state = stack.pop() ?? state; skipChars = 0; continue; }
    if (ch === '\r' || ch === '\n' || ch === '\0') continue;
    if (ch !== '\\') { put(ch); continue; }
    const next = src[i + 1] ?? '';
    if (next === '\'') {
      const code = parseInt(src.substr(i + 2, 2), 16);
      i += 3;
      if (Number.isFinite(code)) put(latin.decode(new Uint8Array([code])));
      continue;
    }
    const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(src.slice(i + 1, i + 48));
    if (!m) {
      i++;
      if (next === '*') state.dest = 'skip';
      else if (next === '\n' || next === '\r') endParagraph();
      else if ('\\{}'.includes(next)) put(next);
      else if (CHARS[next]) put(CHARS[next]);
      continue;
    }
    i += m[0].length;
    const word = m[1], n = m[2] === undefined ? null : Number(m[2]);
    const on = n !== 0;
    if (SKIP.has(word)) state.dest = 'skip';
    else if (word === 'fonttbl' || word === 'colortbl') state.dest = word;
    else if (state.dest === 'skip') continue;
    else if (word === 'f') { if (state.dest === 'fonttbl') { fontNo = n ?? 0; fontName = ''; } else state.font = n ?? 0; }
    else if (word === 'red' || word === 'green' || word === 'blue') {
      if (state.dest === 'colortbl') (color ??= { r: 0, g: 0, b: 0 })[word[0]] = (n ?? 0) & 255;
    } else if (state.dest) continue;
    else if (word === 'deff') { defaultFont = n ?? 0; state.font = defaultFont; }
    else if (word === 'par' || word === 'line') endParagraph();
    else if (word === 'pard') align = 'left';
    else if (word === 'ql' || word === 'qj') align = 'left';
    else if (word === 'qc') align = 'center';
    else if (word === 'qr') align = 'right';
    else if (word === 'plain') state = { ...state, ...PLAIN, font: defaultFont };
    else if (word === 'fs') state.size = Math.max(2, n ?? 24);
    else if (word === 'b') state.bold = on;
    else if (word === 'i') state.italic = on;
    else if (word === 'ul') state.underline = on;
    else if (word === 'ulnone') state.underline = false;
    else if (word === 'cf') state.color = n ?? 0;
    else if (word === 'uc') state.uc = Math.max(0, n ?? 1);
    else if (word === 'u' && n !== null) { put(String.fromCharCode(n & 0xffff)); skipChars = state.uc; }
    else if (CHARS[word]) put(CHARS[word]);
  }
  if (runs.length) endParagraph();
  const face = (f) => fonts.get(f) || 'Times New Roman';
  return out.map((p) => ({
    align: p.align, size: p.size, face: face(p.font),
    runs: p.runs.map((r) => ({ text: r.text, face: face(r.font), size: r.size, bold: r.bold, italic: r.italic, underline: r.underline, color: colors[r.c] ?? { r: 0, g: 0, b: 0 } })),
  }));
}
