import { FabricArray, FabricInt } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { ArgListExec } from '#p/ArgListExec';
import { LiteralExec } from '#p/LiteralExec';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Evaluates a block's text in a new vat's standard global environment, giving
 * the result, or `null` for `void`.
 *
 * @param {string} text The block's statements.
 * @returns {*} The result value, or `null`.
 */
const run = (text) => {
  const vat = new Vat(ImportSources.CORE);

  return coreVat.prepareExpression(
    FlanParser.parseExpression(`{ ${text} }`, 'program'))
    .evaluateElseNull(vat.globalEnvironment);
};

/**
 * Gets the message of the runtime error thrown by evaluating a block's text.
 *
 * @param {string} text The block's statements.
 * @returns {string} The message.
 */
const messageOf = (text) => {
  try {
    run(text);
  } catch (e) {
    expect(e).toBeInstanceOf(FlanRuntimeError);
    return /** @type {Error} */ (e).message;
  }

  throw new Error('Did not throw.');
};

/**
 * Gets the mark for a definition of a name: `unused` if some text which
 * follows it does not refer to the name, else nothing.
 *
 * @param {string} name The name.
 * @param {string} text The text.
 * @returns {string} The mark, as a prefix for the definition.
 */
const markFor = (name, text) =>
  (new RegExp(`\\b${name}\\b`).test(text) ? '' : 'unused ');

/**
 * Gets the prelude for the checks, for the text which follows it: `v()`
 * produces `void`, `t(x)` logs `x` (or `@v` for `void`) and produces it, and
 * `f` gives its arguments back as an array. Those the text does not use are
 * marked `unused`.
 *
 * @param {string} text The text.
 * @returns {string} The prelude.
 */
const preludeFor = (text) => 'let log = []; '
  + `${markFor('v', text)}fn v() { }; `
  + `${markFor('t', text)}fn t(?x) { log = [...log, x ?? @v]; => ?x }; `
  + `${markFor('f', text)}fn f(...xs, unused ...: kw) => xs; `;

/**
 * Runs a block's text after the prelude for it.
 *
 * @param {string} text The text.
 * @returns {*} The result value, or `null`.
 */
const runAfterPrelude = (text) => run(`${preludeFor(text)} ${text}`);

/**
 * Gets the prelude for the error checks, short so the expected locations are
 * plain, for the text which follows it.
 *
 * @param {string} text The text.
 * @returns {string} The prelude.
 */
const errorPreludeFor = (text) =>
  `${markFor('v', text)}fn v() { }; fn f(...xs) => xs; `;

describe('calls with optional arguments', () => {
  test.each`
    call                       | expected
    ${'f(?1)'}                 | ${'[1]'}
    ${'f(?v())'}               | ${'[]'}
    ${'f(1, ?2)'}              | ${'[1, 2]'}
    ${'f(1, ?v())'}            | ${'[1]'}
    ${'f(?v(), 2)'}            | ${'[2]'}
    ${'f(?1, ?2)'}             | ${'[1, 2]'}
    ${'f(?v(), ?2, ?v())'}     | ${'[2]'}
    ${'f(1, ?v(), 3, ?4)'}     | ${'[1, 3, 4]'}
    ${'f(...[1, 2], ?3)'}      | ${'[1, 2, 3]'}
    ${'f(?1, ...[2])'}         | ${'[1, 2]'}
    ${'f(1, ?2, k: 3)'}        | ${'[1, 2]'}
  `('$call gives $expected', ({ call, expected }) => {
    const got = runAfterPrelude(`=> ${call}`);

    expect(got.equals(run(`=> ${expected}`))).toBe(true);
  });

  test.each`
    call                             | expected
    ${'f(?t(1), t(2), ?t(3))'}       | ${'[1, 2, 3]'}
    ${'f(t(1), ?t(?v()), t(3))'}     | ${'[1, @v, 3]'}
    ${'f(?t(?v()), ?t(?v()))'}       | ${'[@v, @v]'}
  `('evaluates each argument once, in order: $call', ({ call, expected }) => {
    const got = runAfterPrelude(`${call}; => log`);

    expect(got.equals(run(`=> ${expected}`))).toBe(true);
  });

  test('works for method calls', () => {
    const got = runAfterPrelude('const o = [1, 2]; '
      + '=> [o.locate(?2), o.locate(?2, from: ?v()), o.locate(?2, from: 0)]');

    expect(got.equals(run('=> [1, 1, 1]'))).toBe(true);
  });

  // The expected locations are those of the general path (the arguments as
  // an array), checked against a build without the list (where `flan
  // --eval` reports `36-38` and so on, with the source text at hand).
  test.each`
    text                    | message
    ${'f(v(), ?1)'}         | ${'@35+3: Cannot use an expression which produces `void` as a method argument.'}
    ${'f(1, v(), ?1)'}      | ${'@38+3: Cannot use an expression which produces `void` as a method argument.'}
    ${'f(?1, v())'}         | ${'@39+3: Cannot use an expression which produces `void` as a method argument.'}
    ${'f(?{}[@a].class)'}   | ${'@43+12: Cannot use an expression which produces `void` as the receiver of a getter call.'}
    ${'f(1, ?(1 + "a"))'}   | ${'@47+7: Cannot add a value of class `Int` and one of class `String`.'}
  `('locates errors as before: $text', ({ text, message }) => {
    expect(messageOf(`${errorPreludeFor(text)}${text}`))
      .toBe(`program${message}`);
  });

  describe('as translated', () => {
    /**
     * Evaluates a block's text, and tells whether an argument list was
     * evaluated as one (see `ArgListExec`) along the way.
     *
     * @param {string} text The block's statements.
     * @returns {boolean} Whether one was.
     */
    const usedList = (text) => {
      const proto    = ArgListExec.prototype;
      const original = proto.valuesOf;
      let   used     = false;

      proto.valuesOf = function valuesOf(env, ends) {
        used = true;
        return original.call(this, env, ends);
      };

      try {
        runAfterPrelude(text);
      } finally {
        proto.valuesOf = original;
      }

      return used;
    };

    test.each`
      call
      ${'f(?1)'}
      ${'f(1, ?2)'}
      ${'f(?1, ?2)'}
      ${'f(...[1, 2], ?3)'}
      ${'f(...[1])'}
      ${'f(1, ...[2])'}
      ${'f(?1, ...xs)'}
      ${'f(1, ...xs, xs, ...[3])'}
      ${'f(1, 2, k: 3, ...: {})'}
    `('evaluates $call as a list, making no array of its arguments', ({ call }) => {
      expect(usedList(`${markFor('xs', call)}const xs = [2]; => ${call}`))
        .toBe(true);
    });
  });
});

describe('calls with spread arguments', () => {
  test.each`
    call                               | expected
    ${'f(...xs)'}                      | ${'[1, 2]'}
    ${'f(0, ...xs, 3)'}                | ${'[0, 1, 2, 3]'}
    ${'f(...xs, ?v(), ...xs)'}         | ${'[1, 2, 1, 2]'}
    ${'f(...[], ?0, ...xs, ...[3])'}   | ${'[0, 1, 2, 3]'}
    ${'f(..."ab", ...{ k: 1 })'}       | ${'["a", "b", { key: @k, value: 1 }]'}
  `('$call gives $expected', ({ call, expected }) => {
    const got =
      runAfterPrelude(`${markFor('xs', call)}const xs = [1, 2]; => ${call}`);

    expect(got.equals(run(`=> ${expected}`))).toBe(true);
  });

  // An argument the method rejects is located at the piece of the arguments
  // which gave it, a spread's operand for an element of a spread; a hole is
  // about the arguments together, located at the argument list.
  test.each`
    text                                   | where                      | position
    ${'{}.with(?v(), x, 2)'}               | ${'x'}                     | ${1}
    ${'{}.with(...[@a, 1], x, 2)'}         | ${'x'}                     | ${3}
    ${'{}.with(@a, 1, ...xs)'}             | ${'xs'}                    | ${3}
    ${'{}.with(...xs, ...xs)'}             | ${'xs'}                    | ${1}
    ${'{}.with(?v(), ...[@a, x], ...xs)'}  | ${'xs'}                    | ${3}
    ${'{}.with(?x, 2)'}                    | ${'?x'}                    | ${1}
    ${'{}.with(@a, x, ...[hole], 2)'}      | ${'(@a, x, ...[hole], 2)'} | ${null}
  `('locates an error about an argument at $where: $text', ({ text, where, position }) => {
    const prelude = `${markFor('v', text)}fn v() { }; `
      + `${markFor('x', text)}const x = 1; `
      + `${markFor('xs', text)}const xs = [3, 4]; `;
    // As `run()` wraps it.
    const source  = `{ ${prelude}${text} }`;
    const start   = source.indexOf(where, source.indexOf(text));
    const problem = (position === null)
      ? 'Arguments must not have holes; index 2 is a hole.'
      : `Argument ${position} of \`.with()\` must be a \`Symbol\` or a `
        + '`String`; got a value of class `Int`.';

    expect(messageOf(`${prelude}${text}`))
      .toBe(`program@${start}+${where.length}: ${problem}`);
  });
});

describe('ArgListExec', () => {
  const one  = new FabricInt(1n);
  const two  = new FabricInt(2n);
  const span = Object.freeze({ path: 'p', start: 5, length: 3 });

  /**
   * Makes an expression's translation which produces a given value, and
   * counts its evaluations.
   *
   * @param {?FabricInt} value The value, or `null` for `void`.
   * @returns {{ exec: *, count: () => number }} The translation and its count.
   */
  const counted = (value) => {
    let count = 0;
    const exec = {
      span: null,
      evaluateElseNull: () => {
        count++;
        return value;
      }
    };

    return { exec, count: () => count };
  };

  /**
   * Makes a piece of a list.
   *
   * @param {*} exec The piece's expression, translated.
   * @param {'one'|'opt'|'spread'} kind Its kind.
   * @param {object} [more] Its other fields, where not `null`.
   * @returns {*} The piece.
   */
  const piece = (exec, kind, more = {}) =>
    ({ exec, kind, method: null, span: null, step: null, ...more });

  /**
   * Makes a span starting at a position.
   *
   * @param {number} start The start.
   * @returns {*} The span.
   */
  const at = (start) => Object.freeze({ path: 'p', start, length: 1 });

  /**
   * Makes an array from runs of elements and holes.
   *
   * @param {...(FabricInt|number)} items Each an element, or a count of
   *   holes.
   * @returns {FabricArray} The array.
   */
  const arrayOf = (...items) => {
    const builder = new FabricArray.Builder();

    for (const item of items) {
      if (typeof item === 'number') {
        builder.addHoles(item);
      } else {
        builder.addElement(item);
      }
    }

    return builder.build();
  };

  /** The frame for an evaluation, which nothing here uses. */
  const frame = /** @type {*} */ (null);

  test('omits optional arguments which produce `void`, in order', () => {
    const a    = counted(one);
    const b    = counted(null);
    const c    = counted(two);
    const list = new ArgListExec([
      piece(a.exec, 'one', { method: 'm' }),
      piece(b.exec, 'opt'),
      piece(c.exec, 'opt')
    ], span);

    expect(list.valuesOf(frame, null)).toEqual([one, two]);
    expect([a.count(), b.count(), c.count()]).toEqual([1, 1, 1]);
    expect(list.span).toBe(span);
  });

  test('throws for a plain argument which produces `void`, at its place', () => {
    const list = new ArgListExec([
      piece(new LiteralExec(one, null), 'one', { method: 'm' }),
      piece(counted(null).exec, 'one', { method: 'm', span })
    ], null);

    expect(() => list.valuesOf(frame, null)).toThrow(
      'p@5+3: Cannot use an expression which produces `void` as a method '
        + 'argument.');
  });

  test('words that error by the form its method is the sugar for', () => {
    const list = new ArgListExec([
      piece(counted(null).exec, 'one', { method: 'op ()', span })
    ], null);

    expect(() => list.valuesOf(frame, null)).toThrow(
      'p@5+3: Cannot use an expression which produces `void` as a call '
        + 'argument.');
  });

  test('gives a spread\'s elements, and records where each piece ends', () => {
    const pair = arrayOf(one, two);
    const list = new ArgListExec([
      piece(new LiteralExec(pair, null), 'spread'),
      piece(counted(null).exec, 'opt'),
      piece(new LiteralExec(pair, null), 'spread')
    ], null);
    const ends = [];

    expect(list.tracksEnds).toBe(true);
    expect(list.valuesOf(frame, ends)).toEqual([one, two, one, two]);
    expect(ends).toEqual([2, 2, 4]);
  });

  test('gives the index of the first hole, having evaluated every piece', () => {
    const holes = arrayOf(one, 1, two);
    const last  = counted(one);
    const list  = new ArgListExec([
      piece(new LiteralExec(one, null), 'one'),
      piece(new LiteralExec(holes, null), 'spread'),
      piece(new LiteralExec(holes, null), 'spread'),
      piece(last.exec, 'one', { method: 'm' })
    ], null);

    expect(list.valuesOf(frame, null)).toBe(2);
    expect(last.count()).toBe(1);
  });

  test('throws for arguments longer than an array may be, at the call which would make them', () => {
    const long = arrayOf(FabricArray.MAX_LENGTH);
    const list = new ArgListExec([
      piece(new LiteralExec(one, null), 'one'),
      piece(new LiteralExec(long, null), 'spread', { step: span })
    ], null);

    expect(() => list.valuesOf(frame, null)).toThrow(
      `p@5+3: Array too long: more than ${FabricArray.MAX_LENGTH} elements.`);
  });

  test.each`
    position | expected
    ${1}     | ${0}
    ${2}     | ${1}
    ${3}     | ${1}
    ${4}     | ${1}
    ${5}     | ${2}
    ${6}     | ${3}
  `('says which piece gave argument $position, with one piece of a variable count', ({ position, expected }) => {
    const list = new ArgListExec([
      piece(new LiteralExec(one, at(0)), 'one'),
      piece(new LiteralExec(one, at(1)), 'spread'),
      piece(new LiteralExec(one, at(2)), 'one'),
      piece(new LiteralExec(one, at(3)), 'one')
    ], span);

    expect(list.tracksEnds).toBe(false);
    expect(list.spanOfArg(position, 6, null)).toEqual(at(expected));
  });

  test('says which piece gave an argument, from the ends it recorded', () => {
    const list = new ArgListExec([
      piece(counted(null).exec, 'opt', { span: at(0) }),
      piece(new LiteralExec(one, at(1)), 'spread'),
      piece(counted(one).exec, 'opt', { span: at(2) })
    ], span);
    const ends = [0, 3, 4];

    expect(list.spanOfArg(1, 4, ends)).toEqual(at(1));
    expect(list.spanOfArg(3, 4, ends)).toEqual(at(1));
    expect(list.spanOfArg(4, 4, ends)).toEqual(at(2));
    expect(list.spanOfArg(5, 4, ends)).toBe(span);
  });
});
