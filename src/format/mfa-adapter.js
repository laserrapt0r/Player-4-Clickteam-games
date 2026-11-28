// Adapts the MFA parser's output to the exe/GameData model that the
// viewer and runtime consume. Differences handled here:
//  - app info fields -> header object
//  - images carry raw pixel data -> decode to RGBA (first frame's palette)
//  - MFA item handles are per-frame -> namespaced into a global map
//  - animation directions are sparse lists -> 32-slot arrays
//  - item properties live flat on the item -> wrapped as .properties

import { parseMfa, decodeImageRGBA } from './mfa.js';

const key = (frameIdx, handle) => ((frameIdx + 1) << 16) | (handle & 0xffff);

export function adaptMfa(u8) {
  const mfa = parseMfa(u8);

  const gd = {
    isMfa: true,
    unicode: true,
    productBuild: mfa.buildVersion || 292,
    twoFivePlus: false,
    name: mfa.name || '',
    author: mfa.author || '',
    copyright: mfa.copyright || '',
    header: {
      windowWidth: mfa.windowWidth,
      windowHeight: mfa.windowHeight,
      frameRate: mfa.frameRate || 50,
      initialScore: mfa.initialScore ?? 0,
      initialLives: mfa.initialLives ?? 3,
      numberOfFrames: mfa.frames.length,
      borderColor: mfa.borderColor,
      controls: mfa.controls || [],
      flags: {},
      newFlags: {},
    },
    globalValues: { items: (mfa.globalValues || []).map((v) => v?.value ?? v ?? 0) },
    globalStrings: { items: (mfa.globalStrings || []).map((s) => s?.value ?? s ?? '') },
    frameItems: new Map(),
    frames: [],
    images: new Map(),
    sounds: mfa.sounds || [],
    music: mfa.music || [],
    fonts: mfa.fonts || [],
  };

  // decode images with the first available palette
  const palette = mfa.frames.find((f) => f.palette)?.palette || null;
  for (const [handle, img] of mfa.images) {
    let rgba = null;
    try {
      rgba = decodeImageRGBA(img, palette);
    } catch { /* keep null; runtime treats as empty */ }
    gd.images.set(handle, {
      handle,
      width: img.width,
      height: img.height,
      hotspotX: img.hotspotX,
      hotspotY: img.hotspotY,
      actionX: img.actionX,
      actionY: img.actionY,
      transparent: img.transparent,
      rgba: rgba && rgba.rgba ? rgba.rgba : rgba,
    });
  }

  mfa.frames.forEach((frame, fi) => {
    const items = frame.items instanceof Map
      ? [...frame.items.values()]
      : (frame.items || []);
    for (const item of items) {
      gd.frameItems.set(key(fi, item.handle), adaptItem(item));
    }
    gd.frames.push({
      name: frame.name,
      width: frame.width,
      height: frame.height,
      background: frame.background,
      flags: frame.flags,
      palette: frame.palette,
      layers: frame.layers || [],
      instances: (frame.instances || []).map((inst) => ({
        handle: inst.handle,
        objectInfo: key(fi, inst.itemHandle),
        x: inst.x,
        y: inst.y,
        parentType: inst.parentType,
        layer: inst.layer || 0,
      })),
      eventsData: null,              // MFA events are pre-parsed, not raw
      mfaEvents: frame.events || null,
    });
  });

  return gd;
}

function adaptItem(item) {
  const properties = {
    flags: item.objectFlags,
    newFlags: item.newObjectFlags,
    qualifiers: item.qualifiers || [],
    values: item.values || [],
    strings: item.strings || [],
    movements: item.movements || [],
    backColor: item.backgroundColor,
    width: item.width,
    height: item.height,
    obstacleType: item.obstacleType,
    collisionMode: item.collisionMode,
    image: item.image ?? item.iconHandle,
    shape: item.shape,
    counter: item.counter,
    counters: item.counters,
    text: item.paragraphs
      ? { paragraphs: item.paragraphs.map((p) => ({ ...p, value: p.value ?? p.str })) }
      : item.text,
    animations: adaptAnimations(item.animations),
  };
  return {
    handle: item.handle,
    objectType: item.objectType,
    name: item.name,
    flags: item.flags,
    inkEffect: item.inkEffect,
    inkEffectValue: item.inkEffectParameter,
    properties,
  };
}

function adaptAnimations(anims) {
  if (!anims) return null;
  const out = new Map();
  const entries = anims instanceof Map ? [...anims.entries()] : Object.entries(anims);
  for (const [idx, anim] of entries) {
    if (!anim) continue;
    const directions = new Array(32).fill(null);
    for (const dir of anim.directions || []) {
      if (dir && dir.index >= 0 && dir.index < 32) directions[dir.index] = dir;
    }
    out.set(Number(idx), { ...anim, directions });
  }
  return out;
}
