// Menüleiste der Anwendung (Zustand, DOM-frei; Anzeige in widgets.js).
//
// Vorlage aus den Spieldaten (src/format/menu.js). Angezeigt wird sie wie
// im Original, wenn der App-Kopf "Menüleiste" setzt und nicht "Menü nicht
// anzeigen" (Fusion/MMF 1.x: Flags 0x100/0x80; TGF/CnC und Klik & Play:
// dasselbe Wort bei 0x100 im Dateikopf, header.menuFlagsWord – am Original
// unter Wine: SP Mario 0x8480 und xmas 0x8482 ohne, SP Master Mind 0x8560
// und Komando Kent X2 0x8301 mit Leiste; K&P: BAR 0x0164 mit, Cdplay
// 0x0064 ohne, prowler 0x03E4 "nicht anzeigen"). Ohne gespeicherte Vorlage
// liefern die Leser das Standardmenü der Laufzeit (menu.js
// defaultMenuData). In Bild-/Animationsframes von Klik & Play fehlt die
// Leiste (begone: Frame 1 ohne, Frame 2 mit) – frameChanged().
// Tastenkürzel (ACCEL) gelten nur bei angezeigter Leiste und nicht in
// Eingabefeldern (input.js reicht deren Tasten nicht weiter).
//
// Auswahl eines Eintrags (Klick oder Kürzel) wird bis zum nächsten Tick
// gepuffert und löst dann "Menü gewählt" (MenuSelected, Parameter = id) aus.
// Die Standardbefehle der Clickteam-Laufzeit (ids 1009–1025) führt der
// Player selbst aus, sofern das Spiel die id nicht mit eigenen
// MenuSelected-Ereignissen behandelt (sf2 nutzt 1020 "Play Sounds" für
// seinen Mixer).

import { parseMenu, menuCommands, exeHasMenuResource } from '../format/menu.js';
import { isTgfRuntimeExe } from '../format/tgf.js';

export const MENU_CMD = {
  QUIT: 1009, NEW: 1010, PASSWORD: 1011, PAUSE: 1012, PLAYERS: 1013,
  SAMPLES: 1020, MUSIC: 1021, HIDE: 1022, HELP: 1023, ABOUT: 1024, FULLSCREEN: 1025,
};

// Menü-Parameter (Code 48): Befehls-id
export function menuParam(e) {
  const v = e.params?.[0]?.value;
  return Number(v && typeof v === 'object' ? (v.id ?? v.value) : v);
}

// The standard menu of The Games Factory / Click & Create is not in the game
// file: it is MENU resource 350 (with ACCELERATORS 550) of the stand-alone
// runtime EXE. Runtimes built without that resource show no menu bar unless
// the game stores a menu of its own. Measured on the originals under Wine:
//  - The Pyro Guy v2 and Legends of the Darkstone (no menu in the game,
//    no MENU resource in the EXE): no bar, although the head asks for one;
//  - South Park Master Mind (no menu in the game, MENU 350 in the EXE): bar;
//    with the resource renamed to 351 in a copy of the EXE: no bar, the
//    window keeps its outer size (the playfield area grows by the bar);
//  - Quest for the Wonton Soup II (menu in the game, no MENU resource): bar
//    with the game's own entries.
// The player only knows the runtime EXE when it lies beside the game
// (game.externalFiles); without it the head flag decides as before.
function runtimeWithoutMenu(game) {
  if (!game?.menuFromRuntime || !game.externalFiles) return false;
  let found = false;
  for (const [name, data] of game.externalFiles) {
    if (!/\.exe$/i.test(name) || !isTgfRuntimeExe(data)) continue;
    if (exeHasMenuResource(data) !== false) return false;
    found = true;
  }
  return found;
}

export function menuDisplayed(game) {
  if (runtimeWithoutMenu(game)) return false;
  const f = game?.header?.flags || {};
  if (typeof f.menuBar === 'boolean') return f.menuBar && !f.dontDisplayMenu;
  const v = f.value ?? game?.header?.menuFlagsWord;
  if (typeof v === 'number') return (v & 0x100) !== 0 && (v & 0x80) === 0;
  return true;
}

export class MenuState {
  constructor(game) {
    this.menu = null;
    try { this.menu = parseMenu(game?.menuData); } catch { this.menu = null; }
    this.items = new Map(); // id -> { checked, disabled, text }
    for (const it of menuCommands(this.menu)) this.items.set(it.id, { checked: it.checked, disabled: it.disabled, text: it.text });
    // die Laufzeit hakt "Samples/Musik abspielen" beim Start an (Ton an)
    for (const id of [MENU_CMD.SAMPLES, MENU_CMD.MUSIC]) { const st = this.items.get(id); if (st) st.checked = true; }
    this.displayable = !!this.menu && menuDisplayed(game); // Kürzel aktiv
    this.visible = this.displayable;
    this.accels = this.menu?.accels || [];
    this.queue = [];
    this.version = 0;
    this.selected = []; // Protokoll für Tests: [{ id, text, tick }]
  }

  get present() { return !!this.menu; }

  state(id) { return this.items.get(Number(id)); }

  setChecked(id, on) { const s = this.state(id); if (s && s.checked !== on) { s.checked = on; this.version++; } }
  setDisabled(id, off) { const s = this.state(id); if (s && s.disabled !== off) { s.disabled = off; this.version++; } }
  setVisible(on) { on = !!on && !!this.menu; if (this.visible !== on) { this.visible = on; this.version++; } }

  // Framewechsel: Bild- und Animationsframes von Klik & Play (knpKind 2/3)
  // laufen ohne Menüleiste und ohne deren Kürzel
  frameChanged(frame) {
    const media = frame?.knpKind === 2 || frame?.knpKind === 3;
    if (media === !!this.mediaFrame) return;
    this.mediaFrame = media;
    if (media) { this.wasVisible = this.visible; this.wasDisplayable = this.displayable; this.displayable = false; this.setVisible(false); }
    else { this.displayable = !!this.wasDisplayable; this.setVisible(this.wasVisible); }
  }

  // Klick in der Leiste bzw. Kürzel; gesperrte Einträge tun nichts (Windows)
  select(id) {
    const s = this.state(id);
    if (!s || s.disabled) return false;
    this.queue.push(Number(id));
    return true;
  }

  // gedrückte Tasten (VK) dieses Ticks -> Befehle (nur bei sichtbarer Leiste)
  pollAccelerators(input) {
    if (!this.displayable || !this.accels.length || !input?.pressed?.size) return;
    const ctrl = input.isDown?.(17), shift = input.isDown?.(16), alt = input.isDown?.(18);
    const used = [];
    for (const vk of input.pressed) {
      for (const a of this.accels) {
        // auch ohne FVIRTKEY sind die Codes im Korpus VK-Codes (Buchstaben,
        // F4 = 115 bei "Alt+F4")
        if (a.key !== vk || a.ctrl !== !!ctrl || a.shift !== !!shift || a.alt !== !!alt) continue;
        this.select(a.id);
        used.push(vk);
      }
    }
    // TranslateAccelerator verbraucht die Taste: kein "Taste gedrückt" im
    // Spiel (nepro: F4 = Menü „Frame Editor“, nicht zusätzlich das
    // KeyPressed(F4)-Ereignis „HTML Converter“)
    for (const vk of used) input.pressed.delete?.(vk);
  }

  take() {
    const q = this.queue;
    this.queue = [];
    return q;
  }
}
