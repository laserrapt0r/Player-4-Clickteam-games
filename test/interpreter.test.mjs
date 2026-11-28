// Event interpreter test (DOM-free):
//  1) Behavioral test against pong.exe frame 4 ("Frame 4", the 1-player
//     pong): music on start, scoring when the ball leaves the playfield,
//     win handling at counter==10, space -> frame jump.
//  2) Smoke sweep: construct an EventInterpreter for every frame of every
//     game under the corpus root; report unimplemented opcodes
//     (interpreter.missing) across the corpus.
// Usage: node test/interpreter.test.mjs [corpus-root]
// Corpus root: argument, else $KNP_KORPUS, else /k/sp/SPGames_knp (the
// container mount used by the docker commands in docs/ENTWICKLUNG.md).

import { KORPUS } from './korpus.mjs';
import { strict as assert } from 'node:assert';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openExe } from '../src/format/exe.js';
import { GameData } from '../src/format/gamedata.js';
import { ByteReader } from '../src/format/bytereader.js';
import { LOADERS } from '../src/format/loaders/index.js';
import { parseEvents } from '../src/format/loaders/events.js';
import { FrameState } from '../src/runtime/framestate.js';
import { EventInterpreter } from '../src/runtime/events/interpreter.js';

// --------------------------------------------------------------- headless rt

class FakeInput {
  constructor() {
    this.down = new Set();
    this.pressed = new Set();
    this.anyPressed = false;
    this.mouseX = 0;
    this.mouseY = 0;
    this.mouseDown = [false, false, false];
    this.mouseClicked = [false, false, false];
    this.mouseDblClicked = [false, false, false];
  }

  isDown(vk) { return this.down.has(vk); }
  wasPressed(vk) { return this.pressed.has(vk); }

  // same shape as Input.playerKeys (used by the movements module)
  playerKeys() {
    return {
      up: 38, down: 40, left: 37, right: 39,
      button1: 16, button2: 17, button3: 32, button4: 13,
    };
  }

  press(vk) {
    this.down.add(vk);
    this.pressed.add(vk);
    this.anyPressed = true;
  }

  release(vk) { this.down.delete(vk); }

  endTick() {
    this.pressed.clear();
    this.anyPressed = false;
    this.mouseClicked = [false, false, false];
    this.mouseDblClicked = [false, false, false];
  }
}

class FakeAudio {
  constructor() {
    this.samples = [];   // {handle, loops, channel}
    this.music = [];     // {handle, loops}
    this.stops = [];
  }

  playSample(handle, { loops = 1, channel = -1 } = {}) {
    this.samples.push({ handle, loops, channel });
  }

  playMusic(handle, loops = 1) { this.music.push({ handle, loops }); }
  stopMusic() { this.stops.push('music'); }
  stopAllSamples() { this.stops.push('samples'); }
  stopAll() { this.stopMusic(); this.stopAllSamples(); }
}

class HeadlessRuntime {
  constructor(game, { movements = null, log = () => {} } = {}) {
    this.game = game;
    this.log = log;
    this.input = new FakeInput();
    this.audio = new FakeAudio();
    const header = game.header || {};
    this.frameRate = header.frameRate || 50;
    this.players = [];
    for (let i = 0; i < 4; i++) {
      this.players.push({
        score: header.initialScore ?? 0,
        lives: header.initialLives ?? 3,
        keys: { up: 38, down: 40, left: 37, right: 39, button1: 16, button2: 17, button3: 32, button4: 13 },
      });
    }
    this.globalValues = (game.globalValues?.items || []).slice();
    this.globalStrings = (game.globalStrings?.items || []).slice();
    this.movementsModule = movements;
    this.frameIndex = -1;
    this.frameState = null;
    this.events = null;
    this.qualifiers = new Map();
    this.tickCount = 0;
    this.time = 0;
    this.pendingFrameJump = null;
    this.jumps = [];
    this.ended = false;
  }

  startFrame(index) {
    const frame = this.game.frames[index];
    this.frameIndex = index;
    this.tickCount = 0;
    this.time = 0;
    this.frameState = new FrameState(this, frame);
    this.events = null;
    if (frame.eventsData) {
      const parsed = parseEvents(new ByteReader(frame.eventsData), {
        unicode: this.game.unicode,
        build: this.game.productBuild,
        twoFivePlus: this.game.twoFivePlus,
      });
      this.buildQualifiers(parsed);
      this.events = new EventInterpreter(this, parsed);
    }
    this.frameState.populate();
  }

  buildQualifiers(parsed) {
    this.qualifiers = new Map();
    for (const q of parsed.qualifiers || []) {
      const members = [];
      for (const [handle, item] of this.game.frameItems) {
        const quals = item.properties?.qualifiers || [];
        if (item.objectType === q.type && quals.includes(q.qualifier)) members.push(handle);
      }
      this.qualifiers.set(q.qualifier & 2047, members);
    }
  }

  attachMovement(instance) {
    if (!this.movementsModule) return;
    const movements = instance.item.properties?.movements;
    if (!movements || !movements.length) return;
    instance.movement = this.movementsModule.createMovement(this, instance, movements[0]);
    instance.movement?.ready?.();
  }

  // action API used by the interpreter
  jumpToFrame(index) { this.pendingFrameJump = index; }
  nextFrame() { this.jumpToFrame(this.frameIndex + 1); }
  previousFrame() { this.jumpToFrame(Math.max(0, this.frameIndex - 1)); }
  restartFrame() { this.jumpToFrame(this.frameIndex); }
  restartApplication() { this.jumpToFrame(0); }
  endApplication() { this.ended = true; }

  tick() {
    this.tickCount++;
    this.time = this.tickCount / this.frameRate;
    for (const inst of [...this.frameState.instances]) {
      if (inst.destroying === true) continue;
      if (inst.movement && inst.movementEnabled) inst.movement.update();
      if (inst.animations) inst.updateAnimation(1);
    }
    if (this.events) this.events.loop();
    if (this.pendingFrameJump !== null) {
      this.jumps.push(this.pendingFrameJump);
      this.pendingFrameJump = null; // recorded only; no actual frame switch
    }
    this.input.endTick();
  }
}

function parseGame(buf) {
  const { reader } = openExe(buf);
  const gd = new GameData();
  gd.read(reader, { loaders: LOADERS });
  return gd;
}

// ------------------------------------------------------- part 1: pong frame 4

const root = process.argv[2] ?? KORPUS;
const pongPath = join(root, 'South Pong', 'pong.exe');
console.log(`=== pong: ${pongPath} (frame 4) ===`);
const pong = parseGame(new Uint8Array(await readFile(pongPath)));

// Movements are deliberately NOT attached here: the ball is driven manually
// so the assertions are deterministic regardless of the movement module.
const rt = new HeadlessRuntime(pong, { movements: null });
rt.startFrame(3);
assert.ok(rt.events, 'frame 4 has an event interpreter');

// discover the relevant objects from the parsed event table
const parsed = rt.events.parsed;
let ballHandle = null;
let scoringGroups = []; // {dirs, counterHandle}
let winGroup = null;    // {counterHandle, textHandle}
for (const g of parsed.groups) {
  const c0 = g.conditions[0];
  if (!c0) continue;
  if (c0.objectType === 2 && c0.num === -12) { // Active.LeavingPlayfield
    const counterAct = g.actions.find((a) => a.objectType === 7);
    if (counterAct) {
      ballHandle = c0.objectInfo;
      scoringGroups.push({ dirs: c0.parameters[0].value, counterHandle: counterAct.objectInfo });
    }
  }
  if (c0.objectType === 7 && c0.num === -81 && !winGroup) { // CompareCounter
    const textAct = g.actions.find((a) => a.objectType === 3 && a.num === 81);
    const destroyActs = g.actions.filter((a) => a.num === 24 && a.objectType === 2);
    if (textAct && destroyActs.length) {
      winGroup = {
        counterHandle: c0.objectInfo,
        textHandle: textAct.objectInfo,
        textPos: textAct.parameters[0].value.position,
        destroyed: destroyActs.map((a) => a.objectInfo),
      };
    }
  }
}
assert.ok(ballHandle !== null, 'found ball handle from LeavingPlayfield groups');
assert.ok(winGroup, 'found win group (CompareCounter -> Destroy + DisplayText)');
// the scoring group whose counter is the win group's counter
const scoring = scoringGroups.find((s) => s.counterHandle === winGroup.counterHandle);
assert.ok(scoring, 'scoring group feeds the win counter');
console.log(`ball=obj#${ballHandle} counter=obj#${winGroup.counterHandle} ` +
  `dirs=${scoring.dirs} winText=obj#${winGroup.textHandle}`);

// (1) first tick: StartOfFrame group plays music
rt.tick();
assert.ok(rt.audio.music.length > 0, 'music started on first loop');
console.log(`ok: first loop played music (handle ${rt.audio.music[0].handle})`);

// (2) drive the ball out of the playfield through the scoring border.
// PLAYFIELD_FLAGS: 1=Left 2=Right 4=Up 8=Down.
const ball = rt.frameState.getInstances(ballHandle)[0];
assert.ok(ball, 'ball instance exists');
const counter = rt.frameState.getInstances(winGroup.counterHandle)[0];
assert.ok(counter, 'counter instance exists');
assert.equal(counter.counterValue, 0, 'counter starts at 0');

const fieldW = rt.frameState.width;
const fieldH = rt.frameState.height;
function pushBallOut(dirs) {
  // inside first, snapshot, then move partially over the border
  ball.setPosition(fieldW / 2, fieldH / 2);
  rt.tick();
  if (dirs & 4) ball.setPosition(fieldW / 2, -1);            // up
  else if (dirs & 8) ball.setPosition(fieldW / 2, fieldH + 1); // down
  else if (dirs & 1) ball.setPosition(-1, fieldH / 2);        // left
  else ball.setPosition(fieldW + 1, fieldH / 2);              // right
  rt.tick();
}

const samplesBefore = rt.audio.samples.length;
pushBallOut(scoring.dirs);
assert.equal(counter.counterValue, 1, 'counter incremented after ball left playfield');
assert.ok(rt.audio.samples.length > samplesBefore, "'drop' sample played");
console.log(`ok: leaving playfield -> counter=1, sample handle ${rt.audio.samples.at(-1).handle}`);

// non-scoring border: counter unchanged, but drop sample still plays
const otherDirs = scoring.dirs === 4 ? 1 : 4;
const before = counter.counterValue;
pushBallOut(otherDirs);
assert.equal(counter.counterValue, before, 'other border does not score');

// (3) score up to 10 -> ball destroyed, win text displayed
while (counter.counterValue < 10
  && rt.frameState.getInstances(ballHandle).length) {
  pushBallOut(scoring.dirs);
}
assert.equal(counter.counterValue, 10, 'counter reached 10');
rt.tick();
assert.equal(rt.frameState.getInstances(ballHandle).length, 0, 'ball destroyed at 10');
const winTexts = rt.frameState.getInstances(winGroup.textHandle);
assert.ok(winTexts.length > 0, 'win text instance exists');
assert.ok(winTexts[0].visible, 'win text visible');
assert.equal(winTexts[0].x, winGroup.textPos.x, 'win text moved to display x');
assert.equal(winTexts[0].y, winGroup.textPos.y, 'win text moved to display y');
console.log(`ok: counter==10 -> ball destroyed, win text at (${winTexts[0].x},${winTexts[0].y})`);

// (4) space (VK 32) -> jump to frame recorded
assert.equal(rt.jumps.length, 0, 'no frame jump before space');
rt.input.press(32);
rt.tick();
assert.ok(rt.jumps.length > 0, 'space caused a frame jump');
assert.equal(rt.jumps[0], 1, 'jump target is frame index 1 (menu, "Frame 2")');
console.log(`ok: space after win -> jumpToFrame(${rt.jumps[0]})`);

console.log('pong frame 4: all assertions passed');

// --------------------------------------------------------- part 2: smoke sweep

console.log(`\n=== smoke sweep: ${root} ===`);

let movementsModule = null;
try {
  movementsModule = await import('../src/runtime/movements/index.js');
} catch {
  console.log('(movements module not present; instances run without movement)');
}

const exes = [];
for (const dir of await readdir(root, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  for (const f of await readdir(join(root, dir.name))) {
    if (f.toLowerCase().endsWith('.exe')) exes.push(join(root, dir.name, f));
  }
}

let framesOk = 0;
let framesTotal = 0;
let gamesOk = 0;
const constructFailures = [];
const tickWarnings = [];
const missingUnion = new Map(); // key -> total occurrences

for (const exe of exes.sort()) {
  let gd;
  try {
    gd = parseGame(new Uint8Array(await readFile(exe)));
  } catch (err) {
    if (err.message.startsWith('exe:')) continue; // not a Fusion game
    constructFailures.push({ exe, frame: -1, err });
    continue;
  }
  let gameOk = true;
  for (let i = 0; i < gd.frames.length; i++) {
    if (!gd.frames[i].eventsData) continue;
    framesTotal++;
    const hrt = new HeadlessRuntime(gd, { movements: movementsModule });
    try {
      hrt.startFrame(i);
      if (!hrt.events) continue;
      for (const [key, count] of hrt.events.missingCounts) {
        missingUnion.set(key, (missingUnion.get(key) ?? 0) + count);
      }
      framesOk++;
      // a couple of ticks as an extra smoke signal (non-fatal)
      try {
        hrt.tick();
        hrt.tick();
        if (hrt.events.errorCount > 0) {
          tickWarnings.push(`${exe} frame ${i}: ${hrt.events.errorCount} group errors`);
        }
      } catch (err) {
        tickWarnings.push(`${exe} frame ${i}: tick threw ${err.message}`);
      }
    } catch (err) {
      gameOk = false;
      constructFailures.push({ exe, frame: i, err });
    }
  }
  if (gameOk) gamesOk++;
}

console.log(`games ok: ${gamesOk}, frames with events: ${framesTotal}, ` +
  `interpreters constructed: ${framesOk}, construction failures: ${constructFailures.length}`);

if (missingUnion.size) {
  console.log(`\nunimplemented opcodes across corpus (${missingUnion.size} distinct):`);
  for (const [key, count] of [...missingUnion.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(count).padStart(6)}  ${key}`);
  }
} else {
  console.log('\nno unimplemented opcodes encountered');
}

if (tickWarnings.length) {
  console.log(`\ntick warnings (${tickWarnings.length}):`);
  for (const w of tickWarnings.slice(0, 20)) console.log(`  ${w}`);
}

if (constructFailures.length) {
  console.log('\nconstruction failures:');
  for (const { exe, frame, err } of constructFailures) {
    console.log(`  ${exe} frame ${frame}: ${err.message}`);
  }
  process.exit(1);
}

console.log('\nsmoke sweep passed (zero construction errors)');
