import { FabricInt } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { KeywordListExec } from '#p/KeywordListExec';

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
 * `g` gives its keyword arguments back as a record. Those the text does not
 * use are marked `unused`.
 *
 * @param {string} text The text.
 * @returns {string} The prelude.
 */
const preludeFor = (text) => 'let log = []; '
  + `${markFor('v', text)}fn v() { }; `
  + `${markFor('t', text)}fn t(?x) { log = [...log, x ?? @v]; => ?x }; `
  + `${markFor('g', text)}fn g(unused ...xs, ...: kw) => kw; `;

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
const errorPreludeFor = (text) => `${markFor('v', text)}fn v() { }; `
  + `${markFor('g', text)}fn g(...: kw) => kw; `;

describe('calls with optional keyword arguments', () => {
  test.each`
    call                                 | expected
    ${'g(k: ?1)'}                        | ${'{ k: 1 }'}
    ${'g(k: ?v())'}                      | ${'{}'}
    ${'g(a: 1, k: ?2)'}                  | ${'{ a: 1, k: 2 }'}
    ${'g(k: ?v(), z: 3, a: ?4)'}         | ${'{ a: 4, z: 3 }'}
    ${'g(z: x, k: ?2, n: 3, m: "s")'}    | ${'{ k: 2, m: "s", n: 3, z: 10 }'}
    ${'g(:?x, :?y)'}                     | ${'{ x: 10 }'}
    ${'g(1, ?v(), k: ?2)'}               | ${'{ k: 2 }'}
    ${'g(k: ?1, ...: { q: 9 })'}         | ${'{ k: 1, q: 9 }'}
  `('$call gives $expected', ({ call, expected }) => {
    const got = runAfterPrelude(`${markFor('x', call)}const x = 10; `
      + `${markFor('y', call)}const ?y = v(); => ${call}`);

    expect(got.equals(run(`=> ${expected}`))).toBe(true);
  });

  test.each`
    call                                               | expected
    ${'g(z: t(1), a: ?t(2), m: t(3), b: ?t(?v()))'}    | ${'[1, 2, 3, @v]'}
    ${'g(t(0), k: ?t(1), j: t(2))'}                    | ${'[0, 1, 2]'}
  `('evaluates each value once, in order: $call', ({ call, expected }) => {
    const got = runAfterPrelude(`${call}; => log`);

    expect(got.equals(run(`=> ${expected}`))).toBe(true);
  });

  test('works for method calls', () => {
    const got = runAfterPrelude('const o = [1, 2, 1]; '
      + '=> [o.locate(1, from: ?1), o.locate(1, from: ?v())]');

    expect(got.equals(run('=> [2, 0]'))).toBe(true);
  });

  // The expected messages and locations are those of the general path (the
  // keyword arguments as a record), checked against a build without the list
  // (where `flan --eval` reports `41-43` and so on, with the source text at
  // hand). The unknown keywords are named in the order of a record's keys.
  test.each`
    text                                     | message
    ${'g(k: v(), j: ?1)'}                    | ${'@40+3: Cannot use an expression which produces `void` as a method argument.'}
    ${'g(j: ?1, k: v())'}                    | ${'@47+3: Cannot use an expression which produces `void` as a method argument.'}
    ${'g(k: ?{}[@a].class)'}                 | ${'@48+12: Cannot use an expression which produces `void` as the receiver of a getter call.'}
    ${'g(k: ?(1 + "a"))'}                    | ${'@49+7: Cannot add a value of class `Int` and one of class `String`.'}
    ${'fn h(x) => x; h(1, zz: ?2, aa: 3)'}   | ${'@63+19: Function `h` does not take the keyword arguments `aa` and `zz`.'}
    ${'[1].locate(1, from: ?"x")'}           | ${'@49+25: Keyword argument `from` must be an `Int`; got a value of class `String`.'}
  `('reports errors as before: $text', ({ text, message }) => {
    expect(messageOf(`${errorPreludeFor(text)}${text}`))
      .toBe(`program${message}`);
  });

  describe('as translated', () => {
    /**
     * Evaluates a block's text, and tells whether keyword arguments were
     * evaluated as a list (see `KeywordListExec`) along the way.
     *
     * @param {string} text The block's statements.
     * @returns {boolean} Whether they were.
     */
    const usedList = (text) => {
      const proto    = KeywordListExec.prototype;
      const original = proto.mapOf;
      let   used     = false;

      proto.mapOf = function mapOf(env) {
        used = true;
        return original.call(this, env);
      };

      try {
        runAfterPrelude(text);
      } finally {
        proto.mapOf = original;
      }

      return used;
    };

    test.each`
      call
      ${'g(k: ?1)'}
      ${'g(a: 1, k: ?2)'}
      ${'g(k: ?1, n: 2, m: x)'}
      ${'g(1, ?2, k: 3)'}
      ${'g(:?x)'}
    `('evaluates $call as a list, making no record of its keywords', ({ call }) => {
      expect(usedList(`${markFor('x', call)}const x = 1; => ${call}`))
        .toBe(true);
    });

    test.each`
      call
      ${'g(k: 1)'}
      ${'g(k: ?1, ...: r)'}
      ${'g(...: r, k: ?1)'}
    `('leaves $call to the general path', ({ call }) => {
      expect(usedList(`${markFor('r', call)}const r = { q: 1 }; => ${call}`))
        .toBe(false);
    });
  });
});

describe('KeywordListExec', () => {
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

  test('omits optional keywords which produce `void`, in key order', () => {
    const z    = counted(one);
    const b    = counted(null);
    const a    = counted(two);
    const list = new KeywordListExec([
      { key: 'z', exec: z.exec, opt: false, method: 'm',  span: null },
      { key: 'b', exec: b.exec, opt: true,  method: null, span: null },
      { key: 'a', exec: a.exec, opt: true,  method: null, span: null }
    ], span);
    const map  = list.mapOf(/** @type {*} */ (null));

    expect([...map.entries()]).toEqual([['a', two], ['z', one]]);
    expect([z.count(), b.count(), a.count()]).toEqual([1, 1, 1]);
    expect(list.span).toBe(span);
  });

  test('throws for a plain keyword which produces `void`, at its place', () => {
    const list = new KeywordListExec([
      { key: 'k', exec: counted(null).exec, opt: false, method: 'm', span }
    ], null);

    expect(() => list.mapOf(/** @type {*} */ (null))).toThrow(
      'p@5+3: Cannot use an expression which produces `void` as a method '
        + 'argument.');
  });
});
