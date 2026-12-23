// Virtual file system for extensions that open files by name (KCINI/GFINI,
// kcfile, KCLIST/KCCOMBO file lists, KCEDIT load/save, KCMCI).
//
// Layout (Windows paths, case-insensitive):
//   C:\GAME\      the folder of the loaded game: every file of the dropped
//                 folder/zip/installer (game.externalFiles, relative paths)
//   C:\WINDOWS\   empty at start; INI files without a path land here like
//                 GetPrivateProfileString does it
// Writes (new/changed/deleted files) go to an overlay that is kept in
// localStorage per game ("knp-vfs:<game>"), so saved games and settings
// survive a reload. Without localStorage (Node tests) the overlay lives in
// memory only.
//
// Keys are lower-case absolute paths without drive, '/'-separated
// ("/game/save.ini"); entries keep the original spelling for listings.

export const APP_DRIVE = 'C:';
export const APP_DIR = '\\GAME\\';

// A sound file for audio.js: the named path in the virtual file system,
// else the file of that name in the game folder
export function soundFile(rt, name) {
  const path = String(name).replace(/^"|"$/g, '');
  const key = path.split(/[\\/]/).pop().toLowerCase();
  const data = rt.vfs?.read(path) ?? rt.vfs?.read(`${APP_DRIVE}${APP_DIR}${key}`);
  return data ? { external: true, handle: `mci:${key}`, name: key, data, flags: 0 } : null;
}
export const WINDOWS_DIR = 'C:\\WINDOWS';

const enc = (s) => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 255;
  return out;
};
export const bytesToText = (b) => {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
};
export const textToBytes = enc;
const b64 = (bytes) => btoa(bytesToText(bytes));
const unb64 = (s) => enc(atob(s));

function storage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

// "*.mid", "a?c.*" -> RegExp (DOS wildcards, "*.*" matches everything)
export function wildcard(pattern) {
  const p = String(pattern || '*').toLowerCase();
  if (p === '*.*' || p === '*') return /^.*$/;
  const re = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${re.replace(/\\\.\.\*$/, '(\\..*)?')}$`);
}

export class VirtualFS {
  // files: Map(relative path (any case, '/' or '\\') -> Uint8Array)
  constructor(files, gameId = 'game') {
    this.storeKey = `knp-vfs:${gameId}`;
    this.base = new Map();          // key -> { name, data }
    // C:\WINDOWS\TEMP gibt es auf jedem Windows (QuickHtml speichert dort)
    this.dirs = new Set(['/', '/game', '/windows', '/windows/temp']);
    this.dirNames = new Map([['/game', 'GAME'], ['/windows', 'WINDOWS'], ['/windows/temp', 'TEMP']]);
    for (const [rel, data] of files || []) {
      const parts = String(rel).replace(/\\/g, '/').split('/').filter(Boolean);
      const name = `/GAME/${parts.join('/')}`;
      this.base.set(name.toLowerCase(), { name, data });
      this.addDirsOf(name);
    }
    this.overlay = new Map();       // key -> { name, data } | null (deleted)
    this.iniCache = new Map();      // key -> IniFile
    this.dirty = false;
    this.cwd = '/game';
    this.load();
  }

  addDirsOf(name) {
    const parts = name.split('/').filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      const d = `/${parts.slice(0, i).join('/')}`;
      this.dirs.add(d.toLowerCase());
      if (!this.dirNames.has(d.toLowerCase())) this.dirNames.set(d.toLowerCase(), parts[i - 1]);
    }
  }

  load() {
    const st = storage();
    if (!st) return;
    try {
      const raw = JSON.parse(st.getItem(this.storeKey) || 'null');
      if (!raw) return;
      for (const [k, v] of Object.entries(raw.files || {})) {
        this.overlay.set(k, v ? { name: v.n, data: unb64(v.d) } : null);
        if (v) this.addDirsOf(v.n);
      }
      for (const d of raw.dirs || []) { this.dirs.add(d.toLowerCase()); this.addDirsOf(`${d}/x`); }
    } catch { /* corrupt entry: start fresh */ }
  }

  // write-behind: one localStorage write per tick at most
  touch() {
    if (this.dirty) return;
    this.dirty = true;
    const run = () => this.flush();
    if (typeof queueMicrotask === 'function') queueMicrotask(run); else setTimeout(run, 0);
  }

  flush() {
    if (!this.dirty) return;
    this.dirty = false;
    for (const [key, ini] of this.iniCache) {
      if (!ini.dirty) continue;
      ini.dirty = false;
      const cur = this.entry(key);
      this.overlay.set(key, { name: cur?.name ?? ini.name, data: enc(ini.serialize()) });
    }
    const st = storage();
    if (!st) return;
    const files = {};
    for (const [k, v] of this.overlay) files[k] = v ? { n: v.name, d: b64(v.data) } : null;
    const extraDirs = [...this.dirs].filter((d) => d !== '/' && d !== '/game' && d !== '/windows' && d !== '/windows/temp');
    try { st.setItem(this.storeKey, JSON.stringify({ files, dirs: extraDirs })); } catch { /* quota */ }
  }

  // Windows path -> { key, name } (absolute, '/'-separated)
  resolve(path, { iniDefault = false } = {}) {
    let p = String(path ?? '').trim().replace(/^"|"$/g, '').replace(/\\/g, '/');
    if (!p) return null;
    if (iniDefault && !p.includes('/') && !/^[a-z]:/i.test(p)) p = `/WINDOWS/${p}`;
    if (/^[a-z]:/i.test(p)) p = p.slice(2);
    if (!p.startsWith('/')) p = `${this.displayDir(this.cwd)}/${p}`;
    const out = [];
    for (const part of p.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') out.pop(); else out.push(part);
    }
    const name = `/${out.join('/')}`;
    return { key: name.toLowerCase(), name };
  }

  displayDir(key) {
    const parts = key.split('/').filter(Boolean);
    let cur = '';
    return `/${parts.map((p) => { cur += `/${p}`; return this.dirNames.get(cur) ?? p; }).join('/')}`;
  }

  // Windows spelling of a key ("C:\GAME\save.ini")
  winPath(key) {
    const e = this.entry(key) ?? this.iniCache.get(key);
    const slash = key.lastIndexOf('/');
    const name = e?.name ?? (this.dirs.has(key) ? this.displayDir(key)
      : `${this.displayDir(key.slice(0, slash) || '/').replace(/\/$/, '')}/${key.slice(slash + 1)}`);
    return `${APP_DRIVE}${name.replace(/\//g, '\\')}`;
  }

  entry(key) {
    if (this.overlay.has(key)) return this.overlay.get(key);
    return this.base.get(key) ?? null;
  }

  exists(path) { const r = this.resolve(path); return !!r && (this.isFileKey(r.key) || this.dirs.has(r.key)); }
  isFile(path) { const r = this.resolve(path); return !!r && this.isFileKey(r.key); }
  isDir(path) { const r = this.resolve(path); return !!r && this.dirs.has(r.key); }
  isFileKey(key) { return !!this.entry(key) || !!this.iniCache.get(key)?.exists; }

  read(path, opts) {
    const r = this.resolve(path, opts);
    if (!r) return null;
    const ini = this.iniCache.get(r.key);
    if (ini?.dirty) return enc(ini.serialize());
    return this.entry(r.key)?.data ?? null;
  }

  // Datei unter ihrem Pfad, sonst per Pfadende (bis 3 Teile, dann nur der
  // Name) im aktuellen Ordner bzw. irgendwo unter C:\GAME: Spiele speichern
  // Pfade vom Rechner des Autors ("C:\IMSI\CNCreate\Programs\pc arcade\
  // data.ccn", "\cnc32\apps\Net-Edit PRO\Notepad.exe"). -> { key, name, data }
  find(path) {
    const r = this.resolve(path);
    if (!r) return null;
    const direct = this.read(path);
    if (direct) return { key: r.key, name: this.entry(r.key)?.name ?? r.name, data: direct };
    const parts = r.key.split('/').filter(Boolean);
    const keys = [...new Set([...this.base.keys(), ...this.overlay.keys()])]
      .filter((k) => this.entry(k)).sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    const cwd = `${this.cwd}/`;
    for (let n = Math.min(parts.length, 3); n >= 1; n--) {
      const suffix = `/${parts.slice(-n).join('/')}`;
      const hits = keys.filter((k) => k.endsWith(suffix) && k.startsWith('/game/'));
      const hit = hits.find((k) => k.startsWith(cwd)) ?? hits[0];
      if (hit) { const e = this.entry(hit); return { key: hit, name: e.name, data: e.data }; }
    }
    return null;
  }

  readText(path, opts) {
    const b = this.read(path, opts);
    return b ? bytesToText(b) : null;
  }

  write(path, data, opts) {
    const r = this.resolve(path, opts);
    if (!r) return false;
    const parent = r.key.slice(0, r.key.lastIndexOf('/')) || '/';
    if (!this.dirs.has(parent)) return false;
    const bytes = typeof data === 'string' ? enc(data) : data;
    const old = this.entry(r.key);
    this.overlay.set(r.key, { name: old?.name ?? r.name, data: bytes });
    this.iniCache.delete(r.key);
    this.touch();
    return true;
  }

  remove(path) {
    const r = this.resolve(path);
    if (!r || !this.isFileKey(r.key)) return false;
    this.overlay.set(r.key, null);
    this.iniCache.delete(r.key);
    this.touch();
    return true;
  }

  copy(from, to) {
    const data = this.read(from);
    return data ? this.write(to, data.slice()) : false;
  }

  rename(from, to) {
    return this.copy(from, to) && this.remove(from);
  }

  mkdir(path) {
    const r = this.resolve(path);
    if (!r || this.dirs.has(r.key)) return false;
    const parent = r.key.slice(0, r.key.lastIndexOf('/')) || '/';
    if (!this.dirs.has(parent)) return false;
    this.dirs.add(r.key);
    this.dirNames.set(r.key, r.name.split('/').pop());
    this.touch();
    return true;
  }

  rmdir(path) {
    const r = this.resolve(path);
    if (!r || !this.dirs.has(r.key) || ['/', '/game', '/windows', '/windows/temp'].includes(r.key)) return false;
    if (this.list(`${r.name}/*.*`).length || this.listDirs(`${r.name}/*`).length) return false;
    this.dirs.delete(r.key);
    this.touch();
    return true;
  }

  chdir(path) {
    const r = this.resolve(path);
    if (!r || !this.dirs.has(r.key)) return false;
    this.cwd = r.key;
    return true;
  }

  // "C:\GAME\*.mid" -> file names (original spelling) in that folder
  list(pattern) {
    const { dirKey, re } = this.splitPattern(pattern);
    const out = new Map();
    const consider = (key, e) => {
      if (!e) return;
      const slash = key.lastIndexOf('/');
      if ((key.slice(0, slash) || '/') !== dirKey) return;
      const name = e.name.slice(e.name.lastIndexOf('/') + 1);
      if (re.test(name.toLowerCase())) out.set(key, name);
    };
    for (const [k, e] of this.base) if (!this.overlay.has(k)) consider(k, e);
    for (const [k, e] of this.overlay) consider(k, e);
    return [...out.values()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }

  // sub-folder names of the pattern's folder
  listDirs(pattern) {
    const { dirKey, re } = this.splitPattern(pattern);
    const out = [];
    for (const d of this.dirs) {
      if (d === dirKey || d === '/') continue;
      const slash = d.lastIndexOf('/');
      if ((d.slice(0, slash) || '/') !== dirKey) continue;
      const name = this.dirNames.get(d) ?? d.slice(slash + 1);
      if (re.test(name.toLowerCase())) out.push(name);
    }
    return out.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }

  splitPattern(pattern) {
    const r = this.resolve(pattern) ?? this.resolve('*.*');
    const slash = r.key.lastIndexOf('/');
    return { dirKey: r.key.slice(0, slash) || '/', re: wildcard(r.name.slice(r.name.lastIndexOf('/') + 1)) };
  }

  // cached INI file (Windows profile semantics, see IniFile)
  ini(path) {
    const r = this.resolve(path, { iniDefault: true });
    if (!r) return null;
    let f = this.iniCache.get(r.key);
    if (!f) {
      const data = this.entry(r.key)?.data;
      f = new IniFile(data ? bytesToText(data) : '', r.name, this);
      f.exists = !!data;
      this.iniCache.set(r.key, f);
    }
    return f;
  }
}

// GetPrivateProfileString/WritePrivateProfileString semantics: sections and
// keys case-insensitive, values trimmed, order and spelling kept.
export class IniFile {
  constructor(text, name, fs) {
    this.name = name;
    this.fs = fs;
    this.sections = []; // { name, keys: [{ name, value }] }
    let cur = null;
    for (const raw of String(text).split(/\r\n|\r|\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith(';')) continue;
      const m = /^\[([^\]]*)\]/.exec(line);
      if (m) { cur = this.section(m[1], true); continue; }
      const eq = line.indexOf('=');
      if (!cur) cur = this.section('', true);
      if (eq < 0) cur.keys.push({ name: line, value: '' });
      else cur.keys.push({ name: line.slice(0, eq).trim(), value: line.slice(eq + 1).trim() });
    }
    this.dirty = false;
  }

  section(name, create = false) {
    const lower = String(name).toLowerCase();
    let s = this.sections.find((x) => x.name.toLowerCase() === lower);
    if (!s && create) { s = { name: String(name), keys: [] }; this.sections.push(s); }
    return s ?? null;
  }

  get(group, item) {
    const s = this.section(group);
    const lower = String(item).toLowerCase();
    const k = s?.keys.find((x) => x.name.toLowerCase() === lower);
    return k ? k.value : '';
  }

  set(group, item, value) {
    const s = this.section(group, true);
    const lower = String(item).toLowerCase();
    const k = s.keys.find((x) => x.name.toLowerCase() === lower);
    if (k) k.value = String(value); else s.keys.push({ name: String(item), value: String(value) });
    this.changed();
  }

  deleteItem(group, item) {
    const s = this.section(group);
    if (!s) return;
    const lower = String(item).toLowerCase();
    s.keys = s.keys.filter((x) => x.name.toLowerCase() !== lower);
    this.changed();
  }

  deleteGroup(group) {
    const lower = String(group).toLowerCase();
    this.sections = this.sections.filter((x) => x.name.toLowerCase() !== lower);
    this.changed();
  }

  changed() {
    this.exists = true;
    this.dirty = true;
    this.fs?.touch();
  }

  serialize() {
    return this.sections.map((s) => `[${s.name}]\r\n${s.keys.map((k) => `${k.name}=${k.value}\r\n`).join('')}`).join('\r\n');
  }
}

// GetPrivateProfileInt: leading decimal number, otherwise 0
export function profileInt(text) {
  const m = /^\s*([+-]?\d+)/.exec(String(text ?? ''));
  return m ? parseInt(m[1], 10) : 0;
}
