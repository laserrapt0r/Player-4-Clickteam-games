// Tastenbelegung eines Spiels, abgeleitet aus den Spieldaten (ohne DOM):
// welche Tasten, Mausaktionen, Steuerelemente und Menükürzel das Spiel
// abfragt und – soweit sicher ablesbar – was sie auslösen.
//
// Quellen: Event-Tabellen jedes Frames (Fusion: eventsData, ältere Produkte:
// die übersetzten parsedEvents), Spielerbelegung im App-Kopf
// (header.controls[p].keys), Bewegungen der Objekte im Frame (8 Richtungen,
// Plattform mit Sprungtaste aus `control`, Rennwagen, Maus), Frage-Objekte,
// Windows-Steuerelemente der Erweiterungen und die Kürzel der Menüleiste.
// Nicht gewertet: Zeilen ohne Wirkung (nur Skip/SkipMonitor), Zeilen mit
// "Never", Gruppen, die inaktiv starten und im Frame nie aktiviert werden,
// verneinte Eingabebedingungen.
//
//   analyzeControls(game) -> { frames: [Row[]], global: Row[], multiPlayer }
//   formatControls(game, frameIndex) -> { frame, game, multiPlayer, gamepad }
//     (Zeilen als { cat, input, effect, where } in der Oberflächensprache)

import { conditionName, actionName, expressionName } from '../format/loaders/eventnames.js';
import { parseEvents } from '../format/loaders/events.js';
import { ByteReader } from '../format/bytereader.js';
import { parseMenu, menuCommands } from '../format/menu.js';
import { menuDisplayed, menuParam, MENU_CMD } from './menubar.js';
import { frameIndexForHandle } from './events/actions.js';
import { extensionFor } from './extensions.js';
import { t } from '../i18n.js';

const PLAYER_BITS = ['up', 'down', 'left', 'right', 'button1', 'button2', 'button3', 'button4'];
const DEFAULT_KEYS = { up: 38, down: 40, left: 37, right: 39, button1: 16, button2: 17, button3: 32, button4: 13 };
const CATS = ['keys', 'mouse', 'controls', 'menu'];
const GROUP = '\u0000group';

// Bedingungen, die eine Zeile nicht von der Spielsituation abhängig machen
const TRIVIAL = new Set(['Always', 'NotAlways', 'Once', 'StartOfFrame', 'Remark', 'OrLogical', 'OrFiltered']);
const INPUT_CONDS = new Set(['KeyPressed', 'KeyDown', 'AnyKeyPressed', 'PlayerKeyPressed', 'PlayerKeyDown',
  'MouseClicked', 'MouseClickedInZone', 'ObjectClicked', 'MouseOnObject', 'MouseInZone', 'WhileMousePressed',
  'MouseWheelUp', 'MouseWheelDown', 'MenuSelected', 'AnswerTrue', 'AnswerFalse', 'AnswerMatches']);
const CONTROL_EXT = { kcbutton: 'button', gfbutton: 'button', kclist: 'list', kccombo: 'list', gfcombo: 'list', gflist: 'list', kcedit: 'edit', cragedit: 'edit' };

// ------------------------------------------------------------ key names

const KEY_NAME = {
  8: 'ci.k.backspace', 9: 'ci.k.tab', 13: 'ci.k.enter', 16: 'ci.k.shift', 17: 'ci.k.ctrl', 18: 'ci.k.alt',
  19: 'ci.k.pause', 20: 'ci.k.caps', 27: 'ci.k.esc', 32: 'ci.k.space', 33: 'ci.k.pgup', 34: 'ci.k.pgdn',
  35: 'ci.k.end', 36: 'ci.k.home', 45: 'ci.k.ins', 46: 'ci.k.del', 91: 'ci.k.win', 92: 'ci.k.win',
  93: 'ci.k.menu', 144: 'ci.k.numlock', 145: 'ci.k.scroll', 160: 'ci.k.lshift', 161: 'ci.k.rshift',
  162: 'ci.k.lctrl', 163: 'ci.k.rctrl', 164: 'ci.k.lalt', 165: 'ci.k.ralt',
};
const KEY_SYMBOL = {
  37: '←', 38: '↑', 39: '→', 40: '↓', 106: 'Num *', 107: 'Num +', 109: 'Num −', 111: 'Num /',
  186: ';', 187: '=', 188: ',', 189: '-', 190: '.', 191: '/', 192: '`', 219: '[', 220: '\\', 221: ']', 222: "'", 226: '<',
};

// Windows-VK -> lesbarer, lokalisierter Tastenname
export function keyName(vk) {
  if (KEY_NAME[vk]) return t(KEY_NAME[vk]);
  if (KEY_SYMBOL[vk]) return KEY_SYMBOL[vk];
  if ((vk >= 48 && vk <= 57) || (vk >= 65 && vk <= 90)) return String.fromCharCode(vk);
  if (vk >= 96 && vk <= 105) return `Num ${vk - 96}`;
  if (vk === 110) return t('ci.k.numdec');
  if (vk >= 112 && vk <= 135) return `F${vk - 111}`;
  return t('ci.k.code', { n: vk });
}

// Spielerbelegung wie Input.playerKeys (ungültige Einträge: Fusion-Standard)
export function playerKeys(game, player) {
  const k = game?.header?.controls?.[player]?.keys || {};
  const out = {};
  for (const n of PLAYER_BITS) out[n] = typeof k[n] === 'number' && k[n] > 0 && k[n] < 256 ? k[n] : DEFAULT_KEYS[n];
  return out;
}

// ------------------------------------------------------------ analysis

function frameEvents(game, frame) {
  if (frame.parsedEvents) return frame.parsedEvents;
  if (!frame.eventsData) return null;
  try {
    return parseEvents(new ByteReader(frame.eventsData), { unicode: game.unicode, build: game.productBuild, twoFivePlus: game.twoFivePlus });
  } catch { return null; }
}

const isNoop = (name) => name === 'Skip' || name === 'SkipMonitor';
const objName = (game, h) => {
  if (h === undefined || h === null || h === 0xffff) return null;
  if (h & 0x8000) return GROUP; // Objektgruppe (Qualifier), Text erst beim Anzeigen
  return game.frameItems?.get(h)?.name || null;
};

// Wirkung der Aktionen einer Zeile: Framewechsel/Neustart/Beenden/Pause
// sicher benennbar, reine Ton-Aktionen als "Ton/Musik", sonst "other";
// null = keine Wirkung (leere/Skip-Zeile)
function actionsEffect(game, fi, actions) {
  let any = false, onlySound = true;
  for (const a of actions || []) {
    const n = actionName(a.objectType, a.num);
    if (isNoop(n)) continue;
    any = true;
    switch (n) {
      case 'NextFrame': return fi + 1 >= game.frames.length ? { k: 'quit' } : { k: 'jump', to: fi + 1, next: true };
      case 'PreviousFrame': return { k: 'jump', to: Math.max(0, fi - 1), prev: true };
      case 'RestartFrame': return { k: 'restartFrame' };
      case 'RestartApplication': return { k: 'restart' };
      case 'EndApplication': return { k: 'quit' };
      case 'PauseApplication': case 'PauseApplicationWithKey': return { k: 'pause' };
      case 'JumpToFrame': {
        const v = a.parameters?.[0]?.value;
        let to = null;
        if (typeof v === 'number') to = frameIndexForHandle({ game, frameIndex: fi }, v);
        else if (Array.isArray(v?.items) && v.items.length === 1 && v.items[0].objectType === -1 && v.items[0].num === 0) to = v.items[0].value - 1;
        if (to !== null && (to < 0 || to >= game.frames.length)) return { k: 'quit' };
        return to === fi ? { k: 'restartFrame' } : { k: 'jump', to };
      }
      default:
        if (a.objectType !== -2) onlySound = false;
    }
  }
  if (!any) return null;
  return onlySound ? { k: 'sound' } : { k: 'other' };
}

const effectKey = (e) => `${e.k}:${e.to ?? ''}:${e.mt ?? ''}:${e.text ?? ''}`;

class RowSet {
  constructor() { this.rows = new Map(); }

  // effect: Wirkung oder null (nur Eingabe nennen); cond: hängt von weiteren
  // Bedingungen ab; objs: Objektnamen (Bewegungen, zusammengeführt)
  add(id, cat, input, effect, { cond = false, objs = null, frame = null, keep = false } = {}) {
    let row = this.rows.get(id);
    if (!row) { row = { id, cat, input, effects: new Map(), frames: new Set(), keep: false }; this.rows.set(id, row); }
    row.keep ||= keep || !!effect;
    if (frame !== null) row.frames.add(frame);
    if (!effect) return row;
    const key = effectKey(effect);
    const have = row.effects.get(key);
    if (have) {
      have.cond &&= cond;
      for (const o of objs || []) have.objs.add(o);
    } else {
      row.effects.set(key, { ...effect, cond, objs: new Set(objs || []) });
    }
    return row;
  }

  merge(other) {
    for (const r of other.rows.values()) {
      for (const f of r.frames) this.add(r.id, r.cat, r.input, null, { frame: f, keep: r.keep });
      for (const e of r.effects.values()) this.add(r.id, r.cat, r.input, e, { cond: e.cond, objs: e.objs });
    }
  }

  list() {
    return [...this.rows.values()].filter((r) => r.keep)
      .sort((a, b) => CATS.indexOf(a.cat) - CATS.indexOf(b.cat));
  }
}

// mouse expressions (XMouse/YMouse, wheel) anywhere in the parameters
function mouseExpressions(params, found) {
  for (const p of params || []) {
    for (const tok of p.value?.items || []) {
      if (tok.objectType !== -6) continue;
      const n = expressionName(-6, tok.num);
      if (n === 'XMouse' || n === 'YMouse') found.pos = true;
      if (n === 'MouseWheelValue') found.wheel = true;
    }
  }
}

function analyzeFrame(game, fi, players) {
  const frame = game.frames[fi];
  const rows = new RowSet();
  const ev = frameEvents(game, frame);
  const groups = ev?.groups || [];
  const add = (id, cat, input, effect, o = {}) => rows.add(id, cat, input, effect, { frame: fi, ...o });

  // groups that start inactive and are never activated in this frame are dead
  const activated = new Set();
  const created = new Set();
  const asked = new Set();
  const moveSwitch = new Set();
  for (const g of groups) {
    for (const a of g.actions || []) {
      const n = actionName(a.objectType, a.num);
      if (n === 'ActivateGroup' && a.parameters?.[0]?.value?.id !== undefined) activated.add(a.parameters[0].value.id);
      if (n === 'CreateObject') { const h = a.parameters?.[0]?.value?.objectInfo; if (h !== undefined) created.add(h); }
      if (n === 'AskQuestion') asked.add(a.objectInfo);
      if (/^(Next|Previous|Select)Movement$/.test(n || '')) moveSwitch.add(a.objectInfo);
    }
  }

  const live = [];
  const stack = [];
  for (const g of groups) {
    const conds = g.conditions || [];
    if (!conds.length) continue;
    const first = conditionName(conds[0].objectType, conds[0].num);
    if (first === 'NewGroup') {
      const v = conds[0].parameters?.[0]?.value || {};
      stack.push((v.flags & 1) === 0 || activated.has(v.id));
      continue;
    }
    if (first === 'GroupEnd') { stack.pop(); continue; }
    if (stack.includes(false)) continue;
    if (conds.some((c) => conditionName(c.objectType, c.num) === 'Never')) continue;
    live.push(g);
  }

  const mouse = { pos: false, wheel: false };
  const answers = new Map(); // question handle -> [{ effect, cond }]
  const extHits = new Map(); // control handle -> [{ effect, cond }]
  const menuHits = new Map(); // menu id -> [{ effect, cond }]

  for (const g of live) {
    for (const c of g.conditions) mouseExpressions(c.parameters, mouse);
    for (const a of g.actions || []) mouseExpressions(a.parameters, mouse);
    const effect = actionsEffect(game, fi, g.actions);
    if (!effect) continue;
    // OR-Zweige: jede Alternative für sich
    const branches = [[]];
    for (const c of g.conditions) {
      const n = conditionName(c.objectType, c.num);
      if (n === 'OrLogical' || n === 'OrFiltered') branches.push([]);
      else branches[branches.length - 1].push({ c, n, neg: (c.otherFlags & 1) !== 0 });
    }
    for (const br of branches) {
      const inputs = br.filter((x) => !x.neg && (INPUT_CONDS.has(x.n) || (x.c.objectType >= 32 && x.c.num <= -81)));
      const others = br.filter((x) => !inputs.includes(x) && !TRIVIAL.has(x.n));
      const cond = others.length > 0;
      // keyboard keys of one line form a combination (Strg+X)
      const keys = inputs.filter((x) => x.n === 'KeyPressed' || x.n === 'KeyDown').map((x) => x.c.parameters?.[0]?.value).filter((v) => typeof v === 'number');
      const extra = inputs.length > 1; // several inputs: each depends on the others
      if (keys.length) {
        const ks = [...new Set(keys)].sort((a, b) => a - b);
        add(`key:${ks.join('+')}`, 'keys', { t: 'key', vks: ks }, effect, { cond: cond || inputs.length > keys.length });
      }
      const masks = new Map();
      for (const x of inputs) {
        if (x.n !== 'PlayerKeyPressed' && x.n !== 'PlayerKeyDown') continue;
        const mask = x.c.parameters?.[0]?.value;
        if (typeof mask !== 'number' || !(mask & 255)) continue;
        masks.set(x.c.objectInfo, (masks.get(x.c.objectInfo) || 0) | (mask & 255));
      }
      for (const [p, mask] of masks) {
        players.add(p);
        add(`pkey:${p}:${mask}`, 'keys', { t: 'pkey', player: p, mask }, effect, { cond: cond || inputs.length > masks.size });
      }
      for (const x of inputs) {
        const c = x.c, n = x.n;
        const dep = cond || extra;
        const click = c.parameters?.[0]?.value || {};
        const btn = click.button ?? 0, dbl = !!click.double;
        switch (n) {
          case 'AnyKeyPressed': add('anykey', 'keys', { t: 'anykey' }, effect, { cond: dep }); break;
          case 'MouseClicked': add(`click:${btn}:${dbl}`, 'mouse', { t: 'click', btn, dbl }, effect, { cond: dep }); break;
          case 'MouseClickedInZone': {
            const z = c.parameters?.[1]?.value;
            if (z) add(`clickzone:${btn}:${dbl}:${z.x1},${z.y1},${z.x2},${z.y2}`, 'mouse', { t: 'click', btn, dbl, zone: z }, effect, { cond: dep });
            break;
          }
          case 'ObjectClicked': {
            const h = c.parameters?.[1]?.value?.objectInfo ?? c.objectInfo;
            const name = objName(game, h);
            if (name) add(`clickobj:${btn}:${dbl}:${name}`, 'mouse', { t: 'click', btn, dbl, obj: name }, effect, { cond: dep });
            break;
          }
          case 'MouseOnObject': {
            const name = objName(game, c.parameters?.[0]?.value?.objectInfo);
            if (name) add(`over:${name}`, 'mouse', { t: 'over', obj: name }, effect, { cond: dep });
            break;
          }
          case 'MouseInZone': {
            const z = c.parameters?.[0]?.value;
            if (z) add(`overzone:${z.x1},${z.y1},${z.x2},${z.y2}`, 'mouse', { t: 'over', zone: z }, effect, { cond: dep });
            break;
          }
          case 'WhileMousePressed': {
            const v = c.parameters?.[0]?.value;
            const b = v === 2 ? 2 : v === 4 ? 1 : 0;
            add(`hold:${b}`, 'mouse', { t: 'hold', btn: b }, effect, { cond: dep });
            break;
          }
          case 'MouseWheelUp': case 'MouseWheelDown':
            add(`wheel:${n}`, 'mouse', { t: 'wheel', up: n === 'MouseWheelUp' }, effect, { cond: dep });
            break;
          case 'AnswerTrue': case 'AnswerFalse': case 'AnswerMatches':
            if (!answers.has(c.objectInfo)) answers.set(c.objectInfo, []);
            answers.get(c.objectInfo).push({ effect, cond: dep });
            break;
          case 'MenuSelected': {
            const id = menuParam({ params: c.parameters });
            if (!menuHits.has(id)) menuHits.set(id, []);
            menuHits.get(id).push({ effect, cond: dep, frame: fi });
            break;
          }
          default:
            if (c.objectType >= 32) {
              const def = extensionFor(game, c.objectType)?.conditions?.[-c.num - 81];
              const kind = CONTROL_EXT[String(game.extensions?.[c.objectType - 32]?.name || '').toLowerCase()];
              // Knopf geklickt bzw. Listeneintrag (doppel)geklickt/gewählt
              if ((kind === 'button' && def?.clickTrigger) || (kind === 'list' && (c.num === -83 || c.num === -84))) {
                if (!extHits.has(c.objectInfo)) extHits.set(c.objectInfo, []);
                extHits.get(c.objectInfo).push({ effect, cond: dep });
              }
            }
        }
      }
    }
  }
  if (mouse.pos) add('mousepos', 'mouse', { t: 'mousepos' }, null, { keep: true });
  if (mouse.wheel) add('wheelvalue', 'mouse', { t: 'wheel' }, null, { keep: true });

  // objects of the frame (placed or created by events)
  const handles = new Set((frame.instances || []).map((i) => i.objectInfo));
  for (const h of created) handles.add(h);
  for (const h of asked) handles.add(h);
  for (const h of handles) {
    const it = game.frameItems?.get(h);
    if (!it) continue;
    const name = it.name || '?';
    // movements: the first one, others only if the frame switches to them
    const movs = (it.properties?.movements || []).filter((m, i) => i === 0 || moveSwitch.has(h));
    for (const m of movs) {
      const p = Math.max(0, (m.player || 1) - 1);
      const k = playerKeys(game, p);
      if (m.type === 3) { // 8 Richtungen: nur die benutzten Pfeilrichtungen
        const d = m.data?.directions ?? 0xffffffff;
        const has = (...dirs) => dirs.some((x) => (d >>> x) & 1);
        const used = ['up', 'down', 'left', 'right'].filter((n, i) => [has(4, 8, 12), has(20, 24, 28), has(12, 16, 20), has(28, 0, 4)][i]);
        if (!used.length) continue;
        players.add(p);
        const mask = used.reduce((s, n) => s | (1 << PLAYER_BITS.indexOf(n)), 0);
        add(`move:${p}:${mask}`, 'keys', { t: 'pkeys', player: p, mask }, { k: 'move', mt: 'eight' }, { objs: [name] });
      } else if (m.type === 9) { // Plattform
        players.add(p);
        add(`move:${p}:12`, 'keys', { t: 'pkeys', player: p, mask: 12 }, { k: 'move', mt: 'walk' }, { objs: [name] });
        const jump = { 1: 'up', 2: 'button1', 3: 'button2' }[m.data?.control];
        if (jump) add(`pkey:${p}:${1 << PLAYER_BITS.indexOf(jump)}`, 'keys', { t: 'pkey', player: p, mask: 1 << PLAYER_BITS.indexOf(jump) }, { k: 'move', mt: 'jump' }, { objs: [name] });
      } else if (m.type === 2) { // Rennwagen
        players.add(p);
        add(`move:${p}:15:race`, 'keys', { t: 'pkeys', player: p, mask: 15 }, { k: 'move', mt: 'race' }, { objs: [name] });
      } else if (m.type === 1) { // Maus
        add('move:mouse', 'mouse', { t: 'mousemove' }, { k: 'move', mt: 'mouse' }, { objs: [name] });
      }
    }
    if (it.objectType === 4 && (asked.has(h) || answers.has(h))) {
      add(`answer:${name}`, 'mouse', { t: 'answer', obj: name }, null, { keep: true });
      for (const x of answers.get(h) || []) add(`answer:${name}`, 'mouse', { t: 'answer', obj: name }, x.effect, { cond: x.cond });
    }
    if (it.objectType >= 32) {
      const kind = CONTROL_EXT[String(game.extensions?.[it.objectType - 32]?.name || '').toLowerCase()];
      if (!kind) continue;
      add(`ctl:${kind}:${name}`, 'controls', { t: 'control', kind, obj: name }, null, { keep: true });
      for (const x of extHits.get(h) || []) add(`ctl:${kind}:${name}`, 'controls', { t: 'control', kind, obj: name }, x.effect, { cond: x.cond });
    }
  }
  return { rows, menuHits };
}

const STANDARD_MENU = {
  [MENU_CMD.QUIT]: { k: 'quit' }, [MENU_CMD.NEW]: { k: 'restart' }, [MENU_CMD.PAUSE]: { k: 'pause' },
  [MENU_CMD.SAMPLES]: { k: 'samples' }, [MENU_CMD.MUSIC]: { k: 'music' }, [MENU_CMD.HIDE]: { k: 'menubar' },
  [MENU_CMD.FULLSCREEN]: { k: 'fullscreen' }, [MENU_CMD.ABOUT]: { k: 'about' },
};

const cache = new WeakMap();

export function analyzeControls(game) {
  if (cache.has(game)) return cache.get(game);
  const players = new Set();
  const perFrame = (game.frames || []).map((f, i) => analyzeFrame(game, i, players));
  const global = new RowSet();
  for (const f of perFrame) global.merge(f.rows);

  // Menükürzel (nur aktiv, wenn die Leiste angezeigt wird, wie MenuState)
  let menu = null;
  try { menu = parseMenu(game.menuData); } catch { menu = null; }
  if (menu && menuDisplayed(game)) {
    const items = new Map(menuCommands(menu).map((it) => [it.id, it]));
    for (const a of menu.accels || []) {
      const it = items.get(a.id);
      if (!it) continue;
      const text = it.text.split('\t')[0].replace(/&(.)/g, '$1').replace(/\.\.\.$|…$/, '').trim();
      const id = `menu:${a.ctrl ? 'c' : ''}${a.shift ? 's' : ''}${a.alt ? 'a' : ''}${a.key}`;
      const input = { t: 'accel', vks: [...(a.ctrl ? [17] : []), ...(a.shift ? [16] : []), ...(a.alt ? [18] : []), a.key] };
      const hits = perFrame.flatMap((f) => f.menuHits.get(a.id) || []);
      global.add(id, 'menu', input, { k: 'menu', text }, {});
      for (const h of hits) global.add(id, 'menu', input, h.effect, { cond: h.cond, frame: h.frame });
      if (!hits.length && STANDARD_MENU[a.id]) global.add(id, 'menu', input, STANDARD_MENU[a.id], {});
    }
  }
  const info = {
    frames: perFrame.map((f) => f.rows.list()),
    global: global.list(),
    multiPlayer: players.size > 1,
  };
  cache.set(game, info);
  return info;
}

// ------------------------------------------------------------ formatting

const BTN = ['ci.m.left', 'ci.m.middle', 'ci.m.right'];
const zoneText = (z) => `${z.x1},${z.y1}–${z.x2},${z.y2}`;

function inputText(game, input, multi) {
  if (input.obj === GROUP) input = { ...input, obj: t('ci.objGroup') };
  const who = (p) => (multi ? `${t('ci.player', { n: p + 1 })}: ` : '');
  const pk = (p, mask, sep) => {
    const k = playerKeys(game, p);
    const names = PLAYER_BITS.filter((n, i) => mask & (1 << i)).map((n) => keyName(k[n]));
    return names.join(sep);
  };
  switch (input.t) {
    case 'key': return input.vks.map(keyName).join('+');
    case 'accel': return input.vks.map(keyName).join('+');
    case 'anykey': return t('ci.anyKey');
    case 'pkey': {
      const roles = PLAYER_BITS.filter((n, i) => input.mask & (1 << i)).map((n) => t(`ci.role.${n}`));
      return `${who(input.player)}${pk(input.player, input.mask, '+')} (${roles.join('+')})`;
    }
    case 'pkeys': return `${who(input.player)}${pk(input.player, input.mask, ' ')}`;
    case 'click': {
      const btn = t(BTN[input.btn] || BTN[0]);
      const b = !input.dbl ? t('ci.m.click', { btn }) : input.btn ? t('ci.m.double', { btn }) : t('ci.m.dbl');
      if (input.obj) return t('ci.m.onObj', { what: b, obj: input.obj });
      if (input.zone) return t('ci.m.inZone', { what: b, zone: zoneText(input.zone) });
      return b;
    }
    case 'over': return input.obj ? t('ci.m.overObj', { obj: input.obj }) : t('ci.m.overZone', { zone: zoneText(input.zone) });
    case 'hold': return t('ci.m.hold', { btn: t(`${BTN[input.btn] || BTN[0]}Adj`) });
    case 'wheel': return input.up === undefined ? t('ci.m.wheel') : t(input.up ? 'ci.m.wheelUp' : 'ci.m.wheelDown');
    case 'mousepos': return t('ci.m.pos');
    case 'mousemove': return t('ci.m.move');
    case 'answer': return t('ci.q.answer', { obj: input.obj });
    case 'control': return t(`ci.ctl.${input.kind}`, { obj: input.obj });
    default: return '?';
  }
}

function frameLabel(game, i) {
  const name = game.frames[i]?.name || '';
  return /^(frame|level)\s*\d+$/i.test(name.trim()) || !name ? t('ci.frameN', { n: i + 1 }) : t('ci.frameNamed', { n: i + 1, name });
}

function effectText(game, e) {
  const objs = [...(e.objs || [])].join(', ');
  let s;
  switch (e.k) {
    case 'jump': s = e.next ? t('ci.fx.next') : e.prev ? t('ci.fx.prev') : e.to === null || e.to === undefined ? t('ci.fx.jumpAny') : t('ci.fx.jump', { frame: frameLabel(game, e.to) }); break;
    case 'restartFrame': s = t('ci.fx.restartFrame'); break;
    case 'restart': s = t('ci.fx.restart'); break;
    case 'quit': s = t('ci.fx.quit'); break;
    case 'pause': s = t('ci.fx.pause'); break;
    case 'sound': s = t('ci.fx.sound'); break;
    case 'samples': s = t('ci.fx.samples'); break;
    case 'music': s = t('ci.fx.music'); break;
    case 'menubar': s = t('ci.fx.menubar'); break;
    case 'fullscreen': s = t('ci.fx.fullscreen'); break;
    case 'about': s = t('ci.fx.about'); break;
    case 'menu': s = t('ci.fx.menu', { text: e.text }); break;
    case 'move': s = t(`ci.mv.${e.mt}`, { obj: objs }); break;
    default: return null;
  }
  return e.cond ? t('ci.fx.cond', { what: s }) : s;
}

function rangeText(frames) {
  const list = [...frames].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < list.length; i++) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    parts.push(j > i ? `${list[i] + 1}–${list[j] + 1}` : `${list[i] + 1}`);
    i = j;
  }
  return parts.length ? t(list.length > 1 ? 'ci.inFrames' : 'ci.inFrame', { list: parts.join(', ') }) : '';
}

function formatRows(game, rows, multi, withFrames) {
  return rows.map((r) => {
    const texts = [];
    for (const e of r.effects.values()) {
      const s = effectText(game, e);
      if (s && !texts.includes(s)) texts.push(s);
    }
    return {
      cat: r.cat,
      input: inputText(game, r.input, multi),
      effect: texts.length ? texts.join('; ') : t('ci.fx.queried'),
      where: withFrames && game.frames.length > 1 ? rangeText(r.frames) : '',
    };
  });
}

export function formatControls(game, frameIndex = 0) {
  const info = analyzeControls(game);
  const multi = info.multiPlayer;
  const rows = info.frames[frameIndex] || [];
  return {
    frame: formatRows(game, rows, multi, false),
    game: formatRows(game, info.global, multi, true),
    multiPlayer: multi,
    gamepad: info.global.some((r) => r.input.t === 'pkey' || r.input.t === 'pkeys'),
  };
}
