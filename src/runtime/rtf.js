// Drawing of the "Formatted Text" object: lines of runs in different fonts,
// wrapped at the object's width as the Windows RichEdit control does it
// (a line is as high as its highest font).

import { parseRtf } from '../format/rtf.js';
import { fontSpec, gdiCharWidths, gdiTextWidth, systemCharWidths, textCell } from './render.js';

const layouts = new WeakMap(); // rtf data -> lines

const specOf = (game, r) => fontSpec(game, -1, {
  face: r.face, size: Math.round((r.size / 2) * 96 / 72), bold: r.bold, italic: r.italic, underline: r.underline,
});

function measure(ctx, spec) {
  const cell = textCell(ctx, spec);
  const gdi = spec.system ? systemCharWidths() : spec.bitmap ? spec.bitmap.widths : cell.exact ? gdiCharWidths(spec.face, spec.size, spec.bold, spec.italic) : null;
  return gdi ? (s) => gdiTextWidth(gdi, s, (c) => Math.round(ctx.measureText(c).width)) : (s) => ctx.measureText(s).width;
}

function layout(ctx, game, rtf) {
  const lines = [];
  for (const p of parseRtf(rtf.text)) {
    let line;
    const start = () => { line = { align: p.align, parts: [], width: 0, height: 0, base: 0 }; lines.push(line); };
    const grow = (cell) => { line.base = Math.max(line.base, cell.base); line.height = Math.max(line.height, cell.lineHeight); };
    start();
    if (!p.runs.length) grow(textCell(ctx, specOf(game, p)));
    for (const run of p.runs) {
      const spec = specOf(game, run);
      const width = measure(ctx, spec);
      const cell = textCell(ctx, spec);
      for (const word of run.text.split(/(?<=[ \t-])/)) {
        let w = word === '\t' ? 48 - (line.width % 48) : width(word);
        const seen = word.trimEnd() === word ? w : width(word.trimEnd());
        if (line.parts.length && rtf.width > 0 && line.width + seen > rtf.width) start();
        grow(cell);
        const last = line.parts.at(-1);
        if (last && last.spec === spec && !word.includes('\t')) { last.text += word; last.width += w; } else line.parts.push({ text: word.replace('\t', ' '), x: line.width, width: w, spec, color: run.color });
        line.width += w;
        line.ink = line.width - w + seen;
      }
    }
  }
  return lines;
}

export function drawRtf(ctx, game, item, x, y) {
  const rtf = item.properties?.rtf;
  if (!rtf) return;
  let lines = layouts.get(rtf);
  if (!lines) { lines = layout(ctx, game, rtf); layouts.set(rtf, lines); }
  const css = (c) => `rgb(${c.r},${c.g},${c.b})`;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, rtf.width, rtf.height);
  ctx.clip();
  if (!rtf.transparent) { ctx.fillStyle = css(rtf.backColor); ctx.fillRect(x, y, rtf.width, rtf.height); }
  let top = y;
  for (const line of lines) {
    if (top >= y + rtf.height) break;
    const free = rtf.width - (line.ink ?? line.width);
    const left = x + (line.align === 'center' ? Math.round(free / 2) : line.align === 'right' ? free : 0);
    for (const part of line.parts) {
      textCell(ctx, part.spec);
      ctx.fillStyle = css(part.color);
      ctx.fillText(part.text, left + part.x, top + line.base);
      if (part.spec.underline) ctx.fillRect(left + part.x, top + line.base + 1, part.width, Math.max(1, Math.round(part.spec.size / 14)));
    }
    top += line.height;
  }
  ctx.restore();
}
