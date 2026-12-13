import { FabricInt } from '@this/data-model';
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
 * Prelude for the checks: `v()` produces `void`, `t(x)` logs `x` (or `@v`
 * for `void`) and produces it, and `f` and `o.m` give their arguments back as
 * an array.
 */
const PRELUDE = 'let log = []; '
  + 'fn v() { }; '
  + 'fn t(?x) { log = [...log, x ?? @v]; => ?x }; '
  + 'fn f(...xs, ...: kw) => xs; ';

/** Prelude for the error checks, short so the expected locations are plain. */
const ERROR_PRELUDE = 'fn v() { }; fn f(...xs, ...: kw) => xs; ';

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
    const got = run(`${PRELUDE} => ${call}`);

    expect(got.equals(run(`=> ${expected}`))).toBe(true);
  });

  test.each`
    call                             | expected
    ${'f(?t(1), t(2), ?t(3))'}       | ${'[1, 2, 3]'}
    ${'f(t(1), ?t(?v()), t(3))'}     | ${'[1, @v, 3]'}
    ${'f(?t(?v()), ?t(?v()))'}       | ${'[@v, @v]'}
  `('evaluates each argument once, in order: $call', ({ call, expected }) => {
    const got = run(`${PRELUDE} ${call}; => log`);

    expect(got.equals(run(`=> ${expected}`))).toBe(true);
  });

  test('works for method calls', () => {
    const got = run(`${PRELUDE} const o = [1, 2]; `
      + '=> [o.locate(?2), o.locate(?2, from: ?v()), o.locate(?2, from: 0)]');

    expect(got.equals(run('=> [1, 1, 1]'))).toBe(true);
  });

  // The expected locations are those of the general path (the arguments as
  // an array), checked against a build without the list (where `flan
  // --eval` reports `45-47` and so on, with the source text at hand).
  test.each`
    text                    | message
    ${'f(v(), ?1)'}         | ${'@44+3: Cannot use an expression which produces `void` as a method argument.'}
    ${'f(1, v(), ?1)'}      | ${'@47+3: Cannot use an expression which produces `void` as a method argument.'}
    ${'f(?1, v())'}         | ${'@48+3: Cannot use an expression which produces `void` as a method argument.'}
    ${'f(?{}[@a].type)'}    | ${'@45+11: Cannot use an expression which produces `void` as the receiver of a getter call.'}
    ${'f(1, ?(1 + "a"))'}   | ${'@49+7: Cannot add values of different types: `int`, `string`.'}
  `('locates errors as before: $text', ({ text, message }) => {
    expect(messageOf(`${ERROR_PRELUDE}${text}`)).toBe(`program${message}`);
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

      proto.valuesOf = function valuesOf(env) {
        used = true;
        return original.call(this, env);
      };

      try {
        run(text);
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
    `('evaluates $call as a list, making no array of its arguments', ({ call }) => {
      expect(usedList(`${PRELUDE} => ${call}`)).toBe(true);
    });

    test.each`
      call
      ${'f(...[1])'}
      ${'f(1, ...[2])'}
      ${'f(?1, ...xs)'}
    `('leaves $call to the arguments\' expression', ({ call }) => {
      expect(usedList(`${PRELUDE} const xs = [2]; => ${call}`)).toBe(false);
    });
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

  test('omits optional arguments which produce `void`, in order', () => {
    const a    = counted(one);
    const b    = counted(null);
    const c    = counted(two);
    const list = new ArgListExec([
      { exec: a.exec, opt: false, method: 'm',  span: null },
      { exec: b.exec, opt: true,  method: null, span: null },
      { exec: c.exec, opt: true,  method: null, span: null }
    ], span);

    expect(list.valuesOf(/** @type {*} */ (null))).toEqual([one, two]);
    expect([a.count(), b.count(), c.count()]).toEqual([1, 1, 1]);
    expect(list.span).toBe(span);
  });

  test('throws for a plain argument which produces `void`, at its place', () => {
    const list = new ArgListExec([
      { exec: new LiteralExec(one, null), opt: false, method: 'm', span: null },
      { exec: counted(null).exec, opt: false, method: 'm', span }
    ], null);

    expect(() => list.valuesOf(/** @type {*} */ (null))).toThrow(
      'p@5+3: Cannot use an expression which produces `void` as a method '
        + 'argument.');
  });

  test('words that error by the form its method is the sugar for', () => {
    const list = new ArgListExec([
      { exec: counted(null).exec, opt: false, method: 'op ()', span }
    ], null);

    expect(() => list.valuesOf(/** @type {*} */ (null))).toThrow(
      'p@5+3: Cannot use an expression which produces `void` as a call '
        + 'argument.');
  });
});
