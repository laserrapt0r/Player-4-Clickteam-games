// File extensions on the virtual file system (src/runtime/vfs.js):
// KCINI / GFINI (INI object; GFINI is The Games Factory's build of it, same
// ACE table and data) and kcfile (file operations).
//
// ACE numbers: anaconda mmfparser/player/extensions/kcini.py, kcfile.py
// (extension-local indices; the 16-bit products shift them by 48/-49, see
// src/format/oldevents.js). Parameters and usage in the corpus agree
// (SetGroup/SetItem/SetString/SetFile: string, SetValue: number,
// Save/LoadPosition: object; kcfile CopyFile: two strings, NameExists:
// string).

import { t } from '../i18n.js';
import { APP_DRIVE, WINDOWS_DIR, profileInt } from './vfs.js';

const str = (v) => (v === undefined || v === null ? '' : String(v));
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};

// ------------------------------------------------------------- KCINI
// EDITDATA (after src/format/oldext.js): C string file name. Group and item
// start empty (Windows then uses the section/key "" consistently).
// Save/Load position: section "pos.<object name>", key "pos", value "x,y"
// (reconstructed; only read back by the same object).

function iniOf(rt, inst) {
  const s = inst.ext;
  return rt.vfs.ini(s.file || 'noname.ini');
}

function objectParam(interp, e, i) {
  const oi = e.params[i]?.value?.objectInfo;
  return oi === undefined ? [] : interp.getInstances(e, oi);
}

const KcIni = {
  create(inst, r) {
    let file = '';
    try { file = r.remaining() > 0 ? r.ascii() : ''; } catch { /* empty */ }
    inst.ext = { file, group: '', item: '', ini: true };
  },
  conditions: {},
  actions: {
    0: { executeInstance(interp, e, inst) { inst.ext.group = str(interp.expr(e, 0)); } },
    1: { executeInstance(interp, e, inst) { inst.ext.item = str(interp.expr(e, 0)); } },
    2: { executeInstance(interp, e, inst) { const s = inst.ext; iniOf(interp.rt, inst).set(s.group, s.item, num(interp.expr(e, 0))); } },
    3: { // Save position of object
      executeInstance(interp, e, inst) {
        const o = objectParam(interp, e, 0)[0];
        if (o) iniOf(interp.rt, inst).set(`pos.${o.item?.name ?? ''}`, 'pos', `${Math.round(o.x)},${Math.round(o.y)}`);
      },
    },
    4: { // Load position of object
      executeInstance(interp, e, inst) {
        const ini = iniOf(interp.rt, inst);
        for (const o of objectParam(interp, e, 0)) {
          const m = /^\s*(-?\d+)\s*,\s*(-?\d+)/.exec(ini.get(`pos.${o.item?.name ?? ''}`, 'pos'));
          if (m) o.setPosition(+m[1], +m[2]);
        }
      },
    },
    5: { executeInstance(interp, e, inst) { const s = inst.ext; iniOf(interp.rt, inst).set(s.group, s.item, str(interp.expr(e, 0))); } },
    6: { executeInstance(interp, e, inst) { inst.ext.file = str(interp.expr(e, 0)); } },
    7: { executeInstance(interp, e, inst) { iniOf(interp.rt, inst).set(inst.ext.group, str(interp.expr(e, 0)), num(interp.expr(e, 1))); } },
    8: { executeInstance(interp, e, inst) { iniOf(interp.rt, inst).set(str(interp.expr(e, 0)), str(interp.expr(e, 1)), num(interp.expr(e, 2))); } },
    9: { executeInstance(interp, e, inst) { iniOf(interp.rt, inst).set(inst.ext.group, str(interp.expr(e, 0)), str(interp.expr(e, 1))); } },
    10: { executeInstance(interp, e, inst) { iniOf(interp.rt, inst).set(str(interp.expr(e, 0)), str(interp.expr(e, 1)), str(interp.expr(e, 2))); } },
    11: { executeInstance(interp, e, inst) { iniOf(interp.rt, inst).deleteItem(inst.ext.group, str(interp.expr(e, 0))); } },
    12: { executeInstance(interp, e, inst) { iniOf(interp.rt, inst).deleteItem(str(interp.expr(e, 0)), str(interp.expr(e, 1))); } },
    13: { executeInstance(interp, e, inst) { iniOf(interp.rt, inst).deleteGroup(str(interp.expr(e, 0))); } },
  },
  expressions: {
    0: (ev, st, tok, inst) => (inst ? profileInt(iniOf(ev.interp.rt, inst).get(inst.ext.group, inst.ext.item)) : 0),
    1: (ev, st, tok, inst) => (inst ? iniOf(ev.interp.rt, inst).get(inst.ext.group, inst.ext.item) : ''),
    2: (ev, st, tok, inst) => { const [i] = ev.args(st, 1); return inst ? profileInt(iniOf(ev.interp.rt, inst).get(inst.ext.group, str(i))) : 0; },
    3: (ev, st, tok, inst) => { const [g, i] = ev.args(st, 2); return inst ? profileInt(iniOf(ev.interp.rt, inst).get(str(g), str(i))) : 0; },
    4: (ev, st, tok, inst) => { const [i] = ev.args(st, 1); return inst ? iniOf(ev.interp.rt, inst).get(inst.ext.group, str(i)) : ''; },
    5: (ev, st, tok, inst) => { const [g, i] = ev.args(st, 2); return inst ? iniOf(ev.interp.rt, inst).get(str(g), str(i)) : ''; },
  },
};

// ------------------------------------------------------------- kcfile
// Paths go through the VFS (C:\GAME = game folder, C:\WINDOWS). "Run
// application": a Clickteam game of the loaded folder is loaded instead
// (RuntimeCore.executeProgram); anything else is logged and counts as
// failed (Last action OK = false). File selectors are not used by the
// corpus.

const fileState = (inst) => inst.ext;
const done = (inst, ok) => { inst.ext.ok = !!ok; return ok; };

function pathParts(p) {
  const s = str(p).replace(/\//g, '\\');
  const slash = s.lastIndexOf('\\');
  const file = s.slice(slash + 1);
  const dot = file.lastIndexOf('.');
  const drive = /^[a-z]:/i.test(s) ? s.slice(0, 2) : '';
  return { drive, dir: slash >= 0 ? s.slice(drive.length, slash + 1) : '', title: dot > 0 ? file.slice(0, dot) : file, ext: dot > 0 ? file.slice(dot) : '' };
}

// File selectors (13 title, 16/17 file type to open/to save, 18/19 show,
// expression 15 the chosen path, empty after Cancel). They show the files the
// game sees: those of its folder and what it has saved.
function selectFile(interp, e, inst, save) {
  const { vfs } = interp.rt;
  const s = fileState(inst);
  const pattern = str(interp.expr(e, 0));
  const dir = pattern.replace(/[^\\/]*$/, '');
  const type = (save ? s.saveType : s.openType) || '';
  const files = vfs.list(type ? `${dir}*.${type}` : pattern || '*.*');
  s.chosen = '';
  interp.rt.openPopup({
    title: s.title, titleKey: s.title ? undefined : save ? 'dlg.saveAs' : 'dlg.open', text: '',
    files, input: save ? '' : undefined, cancel: 1,
    buttons: [t('btn.ok'), t('btn.cancel')], buttonKeys: ['btn.ok', 'btn.cancel'],
    done: (i, name) => {
      name = str(name).trim();
      if (i !== 0 || !name) return;
      if (type && !/\.[^.\\/]*$/.test(name)) name += `.${type}`;
      const r = vfs.resolve(dir + name);
      if (r) s.chosen = vfs.winPath(r.key);
      // a new file is not known to the file system yet: keep the typed name
      if (r && !vfs.exists(dir + name)) s.chosen = dir + name;
    },
  });
}

const KcFile = {
  create(inst, r, rt) {
    inst.ext = { ok: true, file: true, startDir: rt.vfs.cwd };
  },
  conditions: {
    0: { checkInstance: (interp, e, inst) => !!fileState(inst).ok },
    1: { checkInstance: (interp, e, inst) => interp.rt.vfs.exists(interp.expr(e, 0)) },
    2: { checkInstance: (interp, e, inst) => interp.rt.vfs.isFile(interp.expr(e, 0)) },
    3: { checkInstance: (interp, e, inst) => interp.rt.vfs.isFile(interp.expr(e, 0)) },
    4: { checkInstance: (interp, e, inst) => interp.rt.vfs.isFile(interp.expr(e, 0)) },
    5: { checkInstance: (interp, e, inst) => interp.rt.vfs.isDir(interp.expr(e, 0)) },
  },
  actions: {
    0: { executeInstance(interp, e, inst) { done(inst, interp.rt.vfs.chdir(interp.expr(e, 0))); } },
    1: { executeInstance(interp, e, inst) { interp.rt.vfs.cwd = fileState(inst).startDir; done(inst, true); } },
    2: { executeInstance(interp, e, inst) { done(inst, interp.rt.vfs.mkdir(interp.expr(e, 0))); } },
    3: { executeInstance(interp, e, inst) { done(inst, interp.rt.vfs.rmdir(interp.expr(e, 0))); } },
    4: { executeInstance(interp, e, inst) { done(inst, interp.rt.vfs.write(interp.expr(e, 0), new Uint8Array(0))); } },
    5: { executeInstance(interp, e, inst) { done(inst, interp.rt.vfs.remove(interp.expr(e, 0))); } },
    6: { executeInstance(interp, e, inst) { done(inst, interp.rt.vfs.rename(interp.expr(e, 0), interp.expr(e, 1))); } },
    7: { // append file 0 to file 1
      executeInstance(interp, e, inst) {
        const vfs = interp.rt.vfs;
        const a = vfs.read(interp.expr(e, 0));
        const b = vfs.read(interp.expr(e, 1)) ?? new Uint8Array(0);
        if (!a) { done(inst, false); return; }
        const out = new Uint8Array(a.length + b.length);
        out.set(b); out.set(a, b.length);
        done(inst, vfs.write(interp.expr(e, 1), out));
      },
    },
    8: { executeInstance(interp, e, inst) { done(inst, interp.rt.vfs.copy(interp.expr(e, 0), interp.expr(e, 1))); } },
    9: { executeInstance(interp, e, inst) { done(inst, interp.rt.vfs.rename(interp.expr(e, 0), interp.expr(e, 1))); } },
    10: { // append text to a file
      executeInstance(interp, e, inst) {
        const vfs = interp.rt.vfs;
        const old = vfs.readText(interp.expr(e, 1)) ?? '';
        done(inst, vfs.write(interp.expr(e, 1), old + str(interp.expr(e, 0))));
      },
    },
    11: { executeInstance(interp, e, inst) { fileState(inst).ok = true; } },
    13: { executeInstance(interp, e, inst) { fileState(inst).title = str(interp.expr(e, 0)); } },
    16: { executeInstance(interp, e, inst) { fileState(inst).openType = str(interp.expr(e, 0)).replace(/^\*?\./, ''); } },
    17: { executeInstance(interp, e, inst) { fileState(inst).saveType = str(interp.expr(e, 0)).replace(/^\*?\./, ''); } },
    18: { executeInstance(interp, e, inst) { selectFile(interp, e, inst, false); } },
    19: { executeInstance(interp, e, inst) { selectFile(interp, e, inst, true); } },
    12: {
      executeInstance(interp, e, inst) {
        // ein Spiel aus dem Spielordner wird geladen, sonst nur protokolliert
        done(inst, !!interp.rt.executeProgram?.(str(interp.expr(e, 0)), str(interp.expr(e, 1))));
      },
    },
  },
  expressions: {
    0: (ev, st) => { const [p] = ev.args(st, 1); return ev.interp.rt.vfs.read(p)?.length ?? -1; },
    4: (ev, st) => { const [p] = ev.args(st, 1); return pathParts(p).drive; },
    5: (ev, st) => { const [p] = ev.args(st, 1); return pathParts(p).dir; },
    6: (ev, st) => { const [p] = ev.args(st, 1); return pathParts(p).title; },
    7: (ev, st) => { const [p] = ev.args(st, 1); return pathParts(p).ext; },
    8: (ev, st) => { const [p] = ev.args(st, 1); const r = ev.interp.rt.vfs.resolve(p); return r ? ev.interp.rt.vfs.winPath(r.key) : ''; },
    9: (ev) => ev.interp.rt.vfs.winPath(ev.interp.rt.vfs.cwd),
    12: (ev, st, tok, inst) => (inst?.ext?.ok === false ? 2 : 0),
    14: () => WINDOWS_DIR,
    15: (ev, st, tok, inst) => inst?.ext?.chosen ?? '',
    26: () => `${WINDOWS_DIR}\\SYSTEM`,
  },
};

// "Encryption Object": 0 encrypt, 1 decrypt a file with a number as the key.
// Every byte is raised by the key: the recording that comes with Frikik
// (key 1) starts with "\\usbkflupsjb^", which is "[trajektoria]".
const crypt = (sign) => ({
  executeInstance(interp, e) {
    const { vfs } = interp.rt;
    const file = interp.expr(e, 0), key = num(interp.expr(e, 1)) * sign;
    const data = vfs.read(file);
    if (data) vfs.write(file, Uint8Array.from(data, (b) => (b + key) & 0xff));
  },
});
const Encryption = {
  create(inst) { inst.ext = {}; },
  conditions: {},
  actions: { 0: crypt(1), 1: crypt(-1) },
  expressions: {},
};

export const FILE_EXTENSIONS = {
  encryption: Encryption,
  kcini: KcIni,
  gfini: KcIni,
  kcfile: KcFile,
  gffile: KcFile,
};

export { APP_DRIVE };
