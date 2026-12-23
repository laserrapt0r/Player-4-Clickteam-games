// Expression evaluator for the event interpreter. Evaluates the token
// arrays produced by src/format/loaders/events.js (readExpressionParameter).
// Port of anaconda mmfparser/player/event/evaluater.pyx + expressions/*.
//
// Token stream grammar (infix). As in Clickteam/Anaconda the opening
// parenthesis of a function call is part of the function token itself
// ("Random(" 640 ")"); only grouping uses an explicit Parenthesis token
// (-1/-1, which is itself a one-argument function). Arguments are separated
// by Virgule (-1/-3) and closed by EndParenthesis (-1/-2):
//   expr    := operand (binop operand)*         (precedence climbing)
//   operand := literal | '-' operand | '(' expr ')' | func expr (',' expr)* ')'
//              | value-expression
// Anaconda (expressions/common.pyx next_argument): a function evaluates up to
// the next Virgule/EndParenthesis per argument; the caller then steps over
// the closing token.
// Binary operator precedence (anaconda operators.pyx; higher binds tighter):
//   Plus 1, Minus 2, Mul/Div 3, Mod 4, Pow 5, AND 6, OR 7, XOR 8.

import { expressionName } from '../../format/loaders/eventnames.js';
import { extensionFor } from '../extensions.js';
import { APP_DRIVE, APP_DIR } from '../vfs.js';
import { SUBAPP_EXPRESSIONS } from '../subapp.js';

const OP_PREC = { 2: 1, 4: 2, 6: 3, 8: 3, 10: 4, 12: 5, 14: 6, 16: 7, 18: 8 };

function toNum(v) {
  if (typeof v === 'number') return v;
  const n = parseFloat(v);
  return Number.isNaN(n) ? 0 : n;
}

const isInt = (v) => typeof v === 'number' && Number.isInteger(v);

function applyOp(num, a, b) {
  switch (num) {
    case 2: // Plus (also string concatenation)
      if (typeof a === 'string' || typeof b === 'string') return String(a) + String(b);
      return a + b;
    case 4: return toNum(a) - toNum(b);
    case 6: return toNum(a) * toNum(b);
    case 8: { // MMF division: x/0 = 0, 0/x = 0; integer division truncates
      a = toNum(a); b = toNum(b);
      if (a === 0 || b === 0) return 0;
      const v = a / b;
      return (isInt(a) && isInt(b)) ? Math.trunc(v) : v;
    }
    case 10: { // Modulus, same zero rule
      a = toNum(a); b = toNum(b);
      if (a === 0 || b === 0) return 0;
      if (isInt(a) && isInt(b)) return a - b * Math.trunc(a / b);
      return a % b;
    }
    case 12: return toNum(a) ** toNum(b);
    case 14: return toNum(a) & toNum(b);
    case 16: return toNum(a) | toNum(b);
    case 18: return toNum(a) ^ toNum(b);
    default: return a;
  }
}

// Comparison operators of COMPARISON parameters: 0 '=', 1 '<>', 2 '<=',
// 3 '<', 4 '>=', 5 '>'.
export function compareValues(op, a, b) {
  if (typeof a === 'string' || typeof b === 'string') {
    a = String(a); b = String(b);
  } else {
    a = toNum(a); b = toNum(b);
  }
  switch (op) {
    case 0: return a === b;
    case 1: return a !== b;
    case 2: return a <= b;
    case 3: return a < b;
    case 4: return a >= b;
    case 5: return a > b;
    default: return false;
  }
}

// Tokens that can follow an operand: operators, ',' and ')'. Anything
// else directly after a function token is the start of its first argument.
const endsOperand = (t) => !t || t.objectType === 0
  || (t.objectType === -1 && (t.num === -2 || t.num === -3));
const isEndParen = (t) => t && t.objectType === -1 && t.num === -2;
const isComma = (t) => t && t.objectType === -1 && t.num === -3;

const deg = (r) => (r * 180) / Math.PI;
const rad = (d) => (d * Math.PI) / 180;

// name -> fn(ev, st, tok). `ev.args(st, n)` consumes the argument list of
// a function token (opened implicitly by the token, up to its ')'). Object expressions resolve their instance via
// ev.interp.exprInstance(tok.objectInfo).
export const EXPRESSIONS = {
  ...SUBAPP_EXPRESSIONS,
  // ---- system functions / values
  RandomRange: (ev, st) => { // Fusion 2.5 RRandom(a, b): both ends included
    const [a, b] = ev.args(st, 2).map((v) => Math.trunc(toNum(v)));
    return Math.min(a, b) + Math.floor(ev.interp.random() * (Math.abs(b - a) + 1));
  },
  Random: (ev, st) => {
    const [max] = ev.args(st, 1);
    const m = Math.floor(toNum(max));
    return m <= 0 ? 0 : Math.floor(ev.interp.random() * m);
  },
  // the game folder as seen by file extensions (src/runtime/vfs.js)
  ApplicationDrive: () => APP_DRIVE,
  ApplicationDirectory: () => APP_DIR,
  ApplicationPath: () => `${APP_DRIVE}${APP_DIR}`,
  LoopIndex: (ev, st) => ev.interp.fastLoop(ev.args(st, 1)[0])?.index ?? 0,
  GlobalValueExpression: (ev, st) => ev.interp.getGlobalValue(toNum(ev.args(st, 1)[0]) - 1),
  GlobalStringExpression: (ev, st) => ev.interp.getGlobalString(toNum(ev.args(st, 1)[0]) - 1),
  ToString: (ev, st) => {
    const v = ev.args(st, 1)[0];
    const n = toNum(v);
    return String(Number.isInteger(n) ? n : v);
  },
  Hex: (ev, st) => '0x' + (Math.trunc(toNum(ev.args(st, 1)[0])) >>> 0).toString(16).toUpperCase(),
  Bin: (ev, st) => '0b' + (Math.trunc(toNum(ev.args(st, 1)[0])) >>> 0).toString(2),
  ToNumber: (ev, st) => toNum(ev.args(st, 1)[0]),
  ToInt: (ev, st) => Math.trunc(toNum(ev.args(st, 1)[0])),
  FloatToString: (ev, st) => {
    const [v, , decimals] = ev.args(st, 3);
    return toNum(v).toFixed(Math.max(0, toNum(decimals)));
  },
  Abs: (ev, st) => Math.abs(toNum(ev.args(st, 1)[0])),
  Sin: (ev, st) => Math.sin(rad(toNum(ev.args(st, 1)[0]))),
  Cos: (ev, st) => Math.cos(rad(toNum(ev.args(st, 1)[0]))),
  Tan: (ev, st) => Math.tan(rad(toNum(ev.args(st, 1)[0]))),
  Asin: (ev, st) => deg(Math.asin(toNum(ev.args(st, 1)[0]))),
  Acos: (ev, st) => deg(Math.acos(toNum(ev.args(st, 1)[0]))),
  Atan: (ev, st) => deg(Math.atan(toNum(ev.args(st, 1)[0]))),
  Atan2: (ev, st) => { const [y, x] = ev.args(st, 2); return deg(Math.atan2(toNum(y), toNum(x))); },
  SquareRoot: (ev, st) => Math.sqrt(toNum(ev.args(st, 1)[0])),
  Exp: (ev, st) => Math.exp(toNum(ev.args(st, 1)[0])),
  Ln: (ev, st) => Math.log(toNum(ev.args(st, 1)[0])),
  Log: (ev, st) => Math.log10(toNum(ev.args(st, 1)[0])),
  Floor: (ev, st) => Math.floor(toNum(ev.args(st, 1)[0])),
  Ceil: (ev, st) => Math.ceil(toNum(ev.args(st, 1)[0])),
  Round: (ev, st) => Math.round(toNum(ev.args(st, 1)[0])),
  Min: (ev, st) => { const [a, b] = ev.args(st, 2); return Math.min(toNum(a), toNum(b)); },
  Max: (ev, st) => { const [a, b] = ev.args(st, 2); return Math.max(toNum(a), toNum(b)); },
  Not: (ev, st) => ~Math.trunc(toNum(ev.args(st, 1)[0])),
  LeftString: (ev, st) => { const [s, n] = ev.args(st, 2); return String(s).slice(0, toNum(n)); },
  RightString: (ev, st) => { const [s, n] = ev.args(st, 2); const k = toNum(n); return k <= 0 ? '' : String(s).slice(-k); },
  MidString: (ev, st) => { const [s, i, n] = ev.args(st, 3); return String(s).substr(toNum(i), toNum(n)); },
  StringLength: (ev, st) => String(ev.args(st, 1)[0]).length,
  UpperString: (ev, st) => String(ev.args(st, 1)[0]).toUpperCase(),
  LowerString: (ev, st) => String(ev.args(st, 1)[0]).toLowerCase(),
  Find: (ev, st) => { const [s, q, i] = ev.args(st, 3); return String(s).indexOf(String(q), toNum(i)); },
  ReverseFind: (ev, st) => { const [s, q, i] = ev.args(st, 3); return String(s).lastIndexOf(String(q), toNum(i)); },
  NewLine: () => '\r\n',
  GetRGB: (ev, st) => { const [r, g, b] = ev.args(st, 3).map(toNum); return r | (g << 8) | (b << 16); },
  GetRed: (ev, st) => toNum(ev.args(st, 1)[0]) & 0xff,
  GetGreen: (ev, st) => (toNum(ev.args(st, 1)[0]) >> 8) & 0xff,
  GetBlue: (ev, st) => (toNum(ev.args(st, 1)[0]) >> 16) & 0xff,

  // ---- timer (objectType -4)
  // ---- speaker (sample expressions take the sample name, channel ones the
  // 1-based channel number; see audio.js)
  GetMainVolume: (ev) => ev.interp.rt.audio.mainVolume ?? 100,
  GetMainPan: (ev) => ev.interp.rt.audio.mainPan ?? 0,
  GetSampleVolume: (ev, st) => ev.interp.rt.audio.getSampleVolume?.({ name: String(ev.args(st, 1)[0]) }) ?? 0,
  GetSamplePan: (ev, st) => ev.interp.rt.audio.getSamplePan?.({ name: String(ev.args(st, 1)[0]) }) ?? 0,
  GetSamplePosition: (ev, st) => ev.interp.rt.audio.getSamplePosition?.({ name: String(ev.args(st, 1)[0]) }) ?? 0,
  GetSampleDuration: (ev, st) => ev.interp.rt.audio.getSampleDuration?.({ name: String(ev.args(st, 1)[0]) }) ?? 0,
  GetSampleFrequency: (ev, st) => ev.interp.rt.audio.getSampleFrequency?.({ name: String(ev.args(st, 1)[0]) }) ?? 0,
  GetChannelVolume: (ev, st) => ev.interp.rt.audio.getChannelVolume?.(toNum(ev.args(st, 1)[0]) - 1) ?? 0,
  GetChannelPan: (ev, st) => ev.interp.rt.audio.getChannelPan?.(toNum(ev.args(st, 1)[0]) - 1) ?? 0,
  GetChannelPosition: (ev, st) => ev.interp.rt.audio.getChannelPosition?.(toNum(ev.args(st, 1)[0]) - 1) ?? 0,
  GetChannelDuration: (ev, st) => ev.interp.rt.audio.getChannelDuration?.(toNum(ev.args(st, 1)[0]) - 1) ?? 0,
  GetChannelFrequency: (ev, st) => ev.interp.rt.audio.getChannelFrequency?.(toNum(ev.args(st, 1)[0]) - 1) ?? 0,
  TimerValue: (ev) => Math.floor(ev.interp.rt.time * 1000),
  TimerHundreds: (ev) => Math.floor(ev.interp.rt.time * 100) % 100,
  TimerSeconds: (ev) => Math.floor(ev.interp.rt.time) % 60,
  TimerMinutes: (ev) => Math.floor(ev.interp.rt.time / 60) % 60,
  TimerHours: (ev) => Math.floor(ev.interp.rt.time / 3600),

  // ---- mouse (objectType -6)
  XMouse: (ev) => Math.floor(ev.interp.rt.input.mouseX),
  YMouse: (ev) => Math.floor(ev.interp.rt.input.mouseY),
  MouseWheelValue: (ev) => ev.interp.rt.input.mouseWheel ?? 0,

  // ---- players (objectType -7; tok.objectInfo = player index)
  PlayerScore: (ev, st, tok) => ev.interp.rt.players[tok.objectInfo]?.score ?? 0,
  PlayerLives: (ev, st, tok) => ev.interp.rt.players[tok.objectInfo]?.lives ?? 0,
  PlayerCount: (ev) => ev.interp.numberOfPlayers,

  // ---- game / frame (objectType -3, -5)
  TotalObjectCount: (ev) => ev.interp.rt.frameState.allActive().length,
  CurrentFrame: (ev) => ev.interp.rt.frameIndex + 1,
  CurrentFrameOld: (ev) => ev.interp.rt.frameIndex + 1,
  // visible playfield rectangle (browser runtime scroll/view)
  XLeftFrame: (ev) => ev.interp.rt.displayLeft ?? 0,
  YTopFrame: (ev) => ev.interp.rt.displayTop ?? 0,
  XRightFrame: (ev) => ev.interp.rt.displayRight ?? ev.interp.rt.frameState.width,
  YBottomFrame: (ev) => ev.interp.rt.displayBottom ?? ev.interp.rt.frameState.height,
  FrameWidth: (ev) => ev.interp.rt.frameState.width,
  FrameHeight: (ev) => ev.interp.rt.frameState.height,
  FrameRate: (ev) => ev.interp.rt.frameRate,

  // ---- object expressions (objectType >= 2, resolve instance)
  XPosition: (ev, st, tok) => ev.inst(tok)?.x ?? 0,
  YPosition: (ev, st, tok) => ev.inst(tok)?.y ?? 0,
  Speed: (ev, st, tok) => Math.floor(ev.inst(tok)?.movement?.speed ?? 0),
  GetDirection: (ev, st, tok) => ev.inst(tok)?.direction ?? 0,
  GetAcceleration: (ev, st, tok) => ev.inst(tok)?.movement?.def?.acceleration ?? 0,
  GetDeceleration: (ev, st, tok) => ev.inst(tok)?.movement?.def?.deceleration ?? 0,
  ObjectCount: (ev, st, tok) => ev.interp.allOfHandle(tok.objectInfo).length,
  AlterableValue: (ev, st, tok) => ev.inst(tok)?.values[tok.value] ?? 0,
  AlterableString: (ev, st, tok) => ev.inst(tok)?.strings[tok.value] ?? '',
  AlterableValueIndex: (ev, st, tok) => {
    const [i] = ev.args(st, 1);
    return ev.inst(tok)?.values[toNum(i)] ?? 0;
  },
  AlterableStringIndex: (ev, st, tok) => {
    const [i] = ev.args(st, 1);
    return ev.inst(tok)?.strings[toNum(i)] ?? '';
  },
  GetFlag: (ev, st, tok) => {
    const [i] = ev.args(st, 1);
    return ev.inst(tok)?.flags[((toNum(i) % 32) + 32) % 32] ? 1 : 0;
  },
  FixedValue: (ev, st, tok) => ev.inst(tok)?.id ?? 0,
  AnimationFrame: (ev, st, tok) => ev.inst(tok)?.frameIndex ?? 0,
  AnimationNumber: (ev, st, tok) => ev.inst(tok)?.animIndex ?? 0,
  ObjectLeft: (ev, st, tok) => ev.inst(tok)?.x1 ?? 0,
  ObjectRight: (ev, st, tok) => ev.inst(tok)?.x2 ?? 0,
  ObjectTop: (ev, st, tok) => ev.inst(tok)?.y1 ?? 0,
  ObjectBottom: (ev, st, tok) => ev.inst(tok)?.y2 ?? 0,
  CounterValue: (ev, st, tok) => ev.inst(tok)?.counterValue ?? 0,
  CounterMinimumValue: (ev, st, tok) => ev.inst(tok)?.counterMin ?? 0,
  CounterMaximumValue: (ev, st, tok) => ev.inst(tok)?.counterMax ?? 0,
  GetXScale: (ev, st, tok) => ev.inst(tok)?.scaleX ?? 1,
  GetYScale: (ev, st, tok) => ev.inst(tok)?.scaleY ?? 1,
  GetAngle: (ev, st, tok) => ev.inst(tok)?.angle ?? 0,
  FontName: (ev, st, tok) => ev.inst(tok)?.font?.face ?? '',
  FontSize: (ev, st, tok) => ev.inst(tok)?.font?.size ?? 0,
  FontColor: (ev, st, tok) => { const c = ev.inst(tok)?.textColor; return c ? (c.r | (c.g << 8) | (c.b << 16)) : 0; },
  // Text (anaconda expressions/text.py): Wert, Absatznummer (1-basiert),
  // Absatz n (0-basiert, begrenzt); Texte aus Ersatztext oder Absatz
  CurrentText: (ev, st, tok) => textValue(ev.inst(tok)),
  TextAsNumber: (ev, st, tok) => toNum(textValue(ev.inst(tok))),
  ParagraphCount: (ev, st, tok) => ev.inst(tok)?.item?.properties?.text?.paragraphs?.length ?? 0,
  CurrentParagraphIndex: (ev, st, tok) => (ev.inst(tok)?.paragraphIndex ?? 0) + 1,
  GetParagraph: (ev, st, tok) => {
    const [i] = ev.args(st, 1);
    const paras = ev.inst(tok)?.item?.properties?.text?.paragraphs || [];
    if (!paras.length) return '';
    const p = paras[Math.max(0, Math.min(paras.length - 1, Math.trunc(toNum(i))))];
    return String(p.value ?? p.text ?? '');
  },
  // anaconda extension.pyx SemiTransparency (0 = deckend … 128)
  SemiTransparency: (ev, st, tok) => {
    const i = ev.inst(tok);
    if (!i) return 0;
    if (i.ink) return i.ink.effect === 1 ? i.ink.value : 0;
    return i.item?.inkEffect === 1 ? Math.min(128, i.item.inkEffectValue || 0) : 0;
  },
  // 0 = deckend … 255
  AlphaCoefficient: (ev, st, tok) => 255 - (ev.inst(tok)?.alpha ?? 255),
  ActionX: (ev, st, tok) => { const i = ev.inst(tok); return i ? i.actionPoint()[0] : 0; },
  ActionY: (ev, st, tok) => { const i = ev.inst(tok); return i ? i.actionPoint()[1] : 0; },
};

export function textValue(inst) {
  if (!inst) return '';
  if (inst.textOverride != null) return String(inst.textOverride);
  const paras = inst.item?.properties?.text?.paragraphs || [];
  const p = paras[Math.max(0, inst.paragraphIndex ?? 0)] || paras[0];
  return p ? String(p.value ?? p.text ?? '') : '';
}

export class Evaluator {
  constructor(interp) {
    this.interp = interp;
  }

  // exprValue: {comparison?, items} from the parser
  evaluate(exprValue) {
    if (!exprValue || !Array.isArray(exprValue.items) || !exprValue.items.length) return 0;
    const st = { items: exprValue.items, pos: 0 };
    return this.parseExpr(st, 0);
  }

  parseExpr(st, minPrec) {
    let left = this.parseOperand(st);
    for (;;) {
      const t = st.items[st.pos];
      if (!t || t.objectType !== 0) break;
      const prec = OP_PREC[t.num];
      if (prec === undefined || prec < minPrec) break;
      st.pos++;
      const right = this.parseExpr(st, prec + 1);
      left = applyOp(t.num, left, right);
    }
    return left;
  }

  parseOperand(st) {
    const t = st.items[st.pos];
    if (!t) return 0;
    // unary minus (Minus operator in operand position)
    if (t.objectType === 0 && t.num === 4) {
      st.pos++;
      return -toNum(this.parseOperand(st));
    }
    if (t.objectType === -1) {
      switch (t.num) {
        case -1: { // grouping parenthesis
          st.pos++;
          const v = this.parseExpr(st, 0);
          if (isEndParen(st.items[st.pos])) st.pos++;
          return v;
        }
        case 0: case 3: case 23: // Long / String / Double literals
          st.pos++;
          return t.value ?? 0;
        case 24: // GlobalValue (direct index in token)
          st.pos++;
          return this.interp.getGlobalValue(t.value ?? 0);
        case 50: // GlobalString
          st.pos++;
          return this.interp.getGlobalString(t.value ?? 0);
        default:
          break;
      }
    }
    const name = expressionName(t.objectType, t.num);
    let fn = name && EXPRESSIONS[name];
    if (!fn && t.objectType >= 32 && t.num >= 80) {
      const ext = extensionFor(this.interp.rt.game, t.objectType)?.expressions?.[t.num - 80];
      if (ext) fn = (ev, st2, tok) => ext(ev, st2, tok, ev.inst(tok));
    }
    st.pos++;
    if (!fn) {
      this.interp.reportMissing('expression', t.objectType, t.num);
      this.skipArgs(st);
      return 0;
    }
    const v = fn(this, st, t);
    // a function token whose implementation did not take its arguments
    // (unknown arity): drop them so the rest of the expression stays intact
    this.skipArgs(st);
    return v === undefined || v === null ? 0 : v;
  }

  // Arguments of the function token just consumed: expr (',' expr)* ')'.
  // Missing arguments are 0; surplus ones are evaluated and dropped.
  args(st, n) {
    const out = [];
    // TGF/CnC-Erweiterungsausdrücke beginnen ihre Parameterliste mit einem
    // Komma (scombat: Ini Plus E82 , "Options" , "Density" ))
    if (n > 0 && isComma(st.items[st.pos])) st.pos++;
    if (st.pos < st.items.length) {
      out.push(this.parseExpr(st, 0));
      while (isComma(st.items[st.pos])) {
        st.pos++;
        out.push(this.parseExpr(st, 0));
      }
    }
    if (isEndParen(st.items[st.pos])) st.pos++;
    while (out.length < n) out.push(0);
    return out;
  }

  // After an unknown (or argument-less implemented) token: if an operand
  // follows directly, the token was a function call - consume its list.
  skipArgs(st) {
    if (!endsOperand(st.items[st.pos])) this.args(st, 0);
  }

  // resolve the instance an object expression token refers to
  inst(tok) {
    return this.interp.exprInstance(tok.objectInfo);
  }
}
