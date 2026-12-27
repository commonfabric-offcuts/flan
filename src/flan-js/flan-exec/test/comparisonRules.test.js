/**
 * Checks every comparison against a model of the manual's rules on comparing
 * values, `ComparisonModel`, which is written only from the page: ordered pairs
 * of values, by the methods of the intrinsics object which the 14 comparison
 * operators call, and by the 4 methods which every value has.
 */

import { ComparisonModel } from './ComparisonModel.js';
import { ModelValue } from './ModelValue.js';

import { FabricClass } from '@this/data-model';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/** @type {Vat} The vat whose intrinsics compare, and whose objects are here. */
const vat = new Vat(ImportSources.CORE);

/** @type {*} The vat's intrinsics object. */
const intrinsics = vat.intrinsics;

/** A string of the unpaired surrogate `U+D800`. */
const SURROGATE = '\u{d800}';

const { HOLE, NULL, UNDEFINED } = ModelValue;

const array   = ModelValue.array.bind(ModelValue);
const blob    = ModelValue.blob.bind(ModelValue);
const boolean = ModelValue.boolean.bind(ModelValue);
const char    = ModelValue.char.bind(ModelValue);
const float   = ModelValue.float.bind(ModelValue);
const hash    = ModelValue.hash.bind(ModelValue);
const int     = ModelValue.int.bind(ModelValue);
const message = ModelValue.message.bind(ModelValue);
const pickle  = ModelValue.pickle.bind(ModelValue);
const quant   = ModelValue.quant.bind(ModelValue);
const record  = ModelValue.record.bind(ModelValue);
const string  = ModelValue.string.bind(ModelValue);
const symbol  = ModelValue.symbol.bind(ModelValue);

/**
 * Makes `iota`s and objects, by a program. Two of the objects' classes have one
 * name, and the first object made is of the second of them.
 *
 * @returns {Array<ModelValue>} The values.
 */
const identityBearing = () => {
  const program = `
    fn make() => class Point {}
    const Early = make()
    const Late = make()
    => [
      intrinsics.iota(), intrinsics.iota(), new Late(), new Early(), new Late(),
      fn () => 1, fn () => 1
    ]`;
  const made    = /** @type {*} */ (
    vat.prepareExpression(FlanParser.parseBlock(program))
      .evaluateElseNull(vat.globalEnvironment
        .with('Object', FabricClass.OBJECT)
        .with('intrinsics', intrinsics)));

  return [
    ['Iota', 1], ['Iota', 2], ['Object', ['Point', 2, 3]],
    ['Object', ['Point', 1, 4]], ['Object', ['Point', 2, 5]],
    ['Object', ['Function', 0, 6]], ['Object', ['Function', 0, 7]]
  ].map(([type, content], i) => {
    const className = (type === 'Object') ? content[0] : type;

    return new ModelValue(/** @type {string} */ (type), content,
      made['_model_op []'](int(i).fabric), `${className} ${i}`, className);
  });
};

/** @type {Array<ModelValue>} Values of every type. */
const VALUES = [
  array(), array(HOLE), array(HOLE, HOLE), array(int(1)), array(int(1), HOLE),
  array(int(1), int(0)), array(HOLE, int(5)), array(int(1), string('a')),
  array(float(NaN)), array(float(-0)), array(float(0)), array(float(1), int(2)),
  array(UNDEFINED), array(quant('m', float(NaN))), array(quant('m', int(1))),
  array(quant('m', float(1))), array(quant('s', int(1))),
  blob(), blob(0), blob(0, 0), blob(255),
  boolean(false), boolean(true),
  char(0), char(0x41), char(0x61), char(0xd83d), char(0xffff), char(0x1f600),
  array(char(0x41)), array(char(0x61)), array(string('a')),
  float(-Infinity), float(-1.5), float(-0), float(0), float(5e-324), float(1),
  float(Infinity), float(NaN),
  hash('a', 255), hash('b', 0), hash('b', 0, 0), hash('b', 1),
  int(-(2n ** 70n)), int(0), int(1), int(2n ** 70n),
  message('a', [], {}), message('a', [int(1)], {}),
  message('a', [int(1)], { k: int(1) }), message('a', [], { k: int(9) }),
  message('a', [float(NaN)], {}), message('b', [], {}),
  NULL,
  pickle('S@1', int(9)), pickle('T@1', int(1)), pickle('T@1', float(1)),
  pickle('T@1', float(NaN)), pickle('T@1', array(int(1))),
  pickle('T@2', int(0)),
  quant('m', int(1)), quant('m', int(2)), quant('m', float(1)),
  quant('m', float(NaN)), quant('m', float(-0)), quant('m', float(0)),
  quant('s', int(1)), quant('s', float(NaN)),
  record({}), record({ a: int(1) }), record({ a: int(9) }),
  record({ b: int(0) }), record({ a: int(1), b: int(0) }),
  record({ b: int(0), a: int(1) }), record({ a: int(1), c: int(0) }),
  record({ a: float(NaN) }), record({ '\u{ffff}': int(1) }),
  record({ '\u{10000}': int(1) }),
  string(''), string('a'), string('ab'), string('b'), string('\u{e9}'),
  string('e\u{301}'), string('\u{ffff}'), string('\u{10000}'),
  string(SURROGATE), string(`${SURROGATE}a`),
  symbol(''), symbol('a'), symbol('ab'), symbol('b'), symbol('\u{ffff}'),
  symbol('\u{10000}'),
  UNDEFINED,
  ...identityBearing()
];

/**
 * Makes pairs of values which are nested about as deep as the limit.
 *
 * @returns {Array<Array<ModelValue>>} The pairs.
 */
const deepPairs = () => {
  const LIMIT  = 512;
  const one    = int(1);
  const two    = int(2);
  const nest   = (inner, levels, wrap = array) => {
    let value = inner;

    for (let i = 0; i < levels; i++) {
      value = wrap(value);
    }

    return value;
  };
  const twice  = (make) => [make(), make()];
  const rec    = (value) => record({ k: value });
  const pick   = (value) => pickle('T@1', value);
  const mess   = () => message('m', [one], { k: one });

  const [x, y]   = twice(() => nest(one, LIMIT));
  const [xs, ys] = twice(() => nest(one, LIMIT - 1));
  const [rx, ry] = twice(() => nest(one, LIMIT, rec));
  const [px, py] = twice(() => nest(one, LIMIT, pick));

  return [
    // What is at the limit, and what is a level.
    [x, y], [x, x], [x, xs], [xs, x], [xs, ys], [x, nest(two, LIMIT)],
    [rx, ry], [px, py], [x, one],
    twice(() => nest(array(), LIMIT - 1)), twice(() => nest(array(), LIMIT)),
    twice(() => nest(mess(), LIMIT - 2)), twice(() => nest(mess(), LIMIT - 1)),
    twice(() => nest(quant('u', one), LIMIT)),

    // Past it, by the order in which parts are taken, and the same value.
    [array(x), array(y)], [array(x), array(x)], [array(xs), array(ys)],
    [array(rx), array(ry)], [array(px), array(py)], [array(x), array(rx)],
    [array(x), array(y, one)], [array(one, x), array(two, y)],
    [array(x, one), array(y, two)], [array(x, one), array(x, two)],
    [array(HOLE, x, one), array(one, y, HOLE)],
    [array(one, y, HOLE), array(HOLE, x, one)],
    [array(x, HOLE), array(y, one)],
    [array(HOLE, HOLE, x), array(HOLE, one, y)],
    [record({ a: x }), record({ a: y })], [record({ a: x }), record({ a: x })],
    [record({ a: x }), record({ b: y })],
    [record({ a: x }), record({ a: y, b: one })],
    [record({ a: one, b: x }), record({ a: two })],
    [record({ b: one, c: x }), record({ b: two, c: y })],
    [record({ a: x, b: one }), record({ a: y, b: two })],
    [pickle('T@1', x), pickle('T@1', y)], [pickle('T@1', x), pickle('T@1', x)],
    [pickle('T@1', x), pickle('U@1', y)],
    [message('m', [x], { k: one }), message('m', [y], { k: one })],
    [message('m', [x], { k: one }), message('n', [y], { k: one })],
    [message('m', [one, x], { k: one }), message('m', [two, y], { k: one })],
    [message('m', [one], { k: x }), message('m', [one], { k: y })],
    [message('m', [one], { k: x }), message('m', [two], { k: y })]
  ];
};

/**
 * Makes a call, and gives its outcome.
 *
 * @param {function(): *} call What to call. It gives a value, or, as the model
 *   does, a boolean or a string; or `null` or `undefined` for `void`.
 * @returns {string} The result, or the message of the error thrown.
 */
const outcomeOf = (call) => {
  let result;

  try {
    result = call() ?? 'void';
  } catch (e) {
    return /** @type {Error} */ (e).message;
  }

  return `${result.string ?? result.value ?? result}`;
};

/**
 * Compares the values of each pair in every way, and has the model do so too.
 *
 * @param {Array<Array<ModelValue>>} pairs The pairs.
 * @returns {{ differences: Array<string>, outcomes: Set<string> }} A line for
 *   each way in which the two differ, and every outcome which the model had.
 */
const compareAll = (pairs) => {
  const differences = [];
  const outcomes    = new Set();

  for (const [a, b] of pairs) {
    const check = (name, call, model) => {
      const got      = outcomeOf(call);
      const expected = outcomeOf(() => model(a, b));

      outcomes.add(expected);

      if (got !== expected) {
        differences.push(`${a.label.slice(0, 50)} and ${b.label.slice(0, 50)},`
          + ` by \`${name}\`: ${got}; not ${expected}`);
      }
    };

    for (const [name, model] of Object.entries(ComparisonModel.OPERATORS)) {
      check(`infix ${name}`,
        () => intrinsics[`_model_infix ${name}`](a.fabric, b.fabric), model);
    }

    for (const [name, model] of Object.entries(ComparisonModel.METHODS)) {
      check(name,
        () => /** @type {*} */ (a.fabric)[`_model_${name}`](b.fabric), model);
    }
  }

  return { differences, outcomes };
};

test('every pair of values of any type compares as the rules have it', () => {
  const pairs = VALUES.flatMap((a) => VALUES.map((b) => [a, b]));
  const { differences, outcomes } = compareAll(pairs);

  expect(differences).toStrictEqual([]);

  // The values are such that every kind of outcome comes up.
  for (const outcome of ['true', 'false', '<', '==', '>', 'void',
    'Cannot compare a value of class `Int` with one of class `Float`.',
    'Cannot compare quants of different units: `m`, `s`.']) {
    expect(outcomes).toContain(outcome);
  }
});

test('values nested as deep as the limit, and past it, do too', () => {
  const { differences, outcomes } = compareAll(deepPairs());

  expect(differences).toStrictEqual([]);
  expect(outcomes).toContain(
    'Cannot compare the values: nesting too deep: more than 512 levels.');
});
