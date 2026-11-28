// Expression evaluator on raw token sequences (DOM-free, no corpus).
// Clickteam token streams: the opening parenthesis of a function call is
// part of the function token ("Random(" 640 ")"), arguments are separated
// by Virgule tokens, grouping uses an explicit Parenthesis token.
// Usage: node test/expressions.test.mjs

import { strict as assert } from 'node:assert';
import { Evaluator } from '../src/runtime/events/expressions.js';

const missing = [];
const interp = {
  random: () => 0.5,
  globals: [7, 11, 13],
  getGlobalValue(i) { return this.globals[i] ?? 0; },
  getGlobalString: (i) => ['eins', 'zwei'][i] ?? '',
  reportMissing: (kind, t, n) => missing.push(`${kind} ${t}/${n}`),
  exprInstance: (oi) => ({ 5: { x: 100, y: 40, values: [3, 9], strings: ['a'], flags: [], actionPoint: () => [0, 0] } })[oi],
  rt: { game: { extensions: [] }, input: { mouseX: 12, mouseY: 34 }, frameState: { width: 640, height: 480 } },
};
const ev = new Evaluator(interp);

// token helpers
const L = (value) => ({ objectType: -1, num: 0, value });
const S = (value) => ({ objectType: -1, num: 3, value });
const fn = (num) => ({ objectType: -1, num });
const OPEN = { objectType: -1, num: -1 };
const CLOSE = { objectType: -1, num: -2 };
const COMMA = { objectType: -1, num: -3 };
const PLUS = { objectType: 0, num: 2 };
const MINUS = { objectType: 0, num: 4 };
const MUL = { objectType: 0, num: 6 };
const RANDOM = fn(1);
const GLOBAL = fn(2); // GlobalValueExpression(n), 1-based
const MIN = fn(40);
const MAX = fn(41);
const LEFT = fn(19);
const STRLEN = fn(22);
const XMOUSE = { objectType: -6, num: 0 };
const obj = (num, extra = {}) => ({ objectType: 2, num, objectInfo: 5, ...extra });

const run = (...items) => ev.evaluate({ items });
let n = 0;
function check(name, got, want) {
  assert.deepEqual(got, want, `${name}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
  n++;
}

check('Random(640)', run(RANDOM, L(640), CLOSE), 320);
check('Random(640) + 5', run(RANDOM, L(640), CLOSE, PLUS, L(5)), 325);
check('5 + Random(10) * 2', run(L(5), PLUS, RANDOM, L(10), CLOSE, MUL, L(2)), 15);
check('Random(-4)', run(RANDOM, MINUS, L(4), CLOSE), 0);
check('Random(100 + 20)', run(RANDOM, L(100), PLUS, L(20), CLOSE), 60);
check('GlobalValue(2)', run(GLOBAL, L(2), CLOSE), 11);
check('GlobalValue(1) + GlobalValue(3)', run(GLOBAL, L(1), CLOSE, PLUS, GLOBAL, L(3), CLOSE), 20);
check('Min(4, 9)', run(MIN, L(4), COMMA, L(9), CLOSE), 4);
check('Max(Min(4, 9), 2 * 3) + 1',
  run(MAX, MIN, L(4), COMMA, L(9), CLOSE, COMMA, L(2), MUL, L(3), CLOSE, PLUS, L(1)), 7);
check('(1 + 2) * 3', run(OPEN, L(1), PLUS, L(2), CLOSE, MUL, L(3)), 9);
check('Random((1 + 2) * 4)', run(RANDOM, OPEN, L(1), PLUS, L(2), CLOSE, MUL, L(4), CLOSE), 6);
check('Left$("Hallo", 3)', run(LEFT, S('Hallo'), COMMA, L(3), CLOSE), 'Hal');
check('Len("abc") + Len("de")', run(STRLEN, S('abc'), CLOSE, PLUS, STRLEN, S('de'), CLOSE), 5);
check('XMouse + 1 (no arguments)', run(XMOUSE, PLUS, L(1)), 13);
check('X("obj") - Y("obj")', run(obj(11), MINUS, obj(1)), 60);
check('Alterable Value B', run(obj(16, { value: 1 }), PLUS, L(1)), 10);
check('Alterable Value(index 0) of obj', run(obj(30), L(0), CLOSE, MUL, L(2)), 6);
check('Random(X("obj")) * 2', run(RANDOM, obj(11), CLOSE, MUL, L(2)), 100);
// unknown function with arguments: its list is dropped, the rest survives
check('Unknown(1, 2) + 3', run(fn(39), L(1), COMMA, L(2), CLOSE, PLUS, L(3)), 3);
check('Random(Unknown(7)) + 3', run(RANDOM, fn(39), L(7), CLOSE, CLOSE, PLUS, L(3)), 3);
// unknown value without arguments followed by an operator
check('UnknownValue + 4', run({ objectType: -3, num: 13 }, PLUS, L(4)), 4);
assert.ok(missing.includes('expression -1/39'), 'missing expression reported');

console.log(`expressions.test: ${n} Fälle OK`);
