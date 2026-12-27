import {
  BaseFabricValue, FabricFunction, FabricInt, FabricIota
} from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  Arg, Call, FlanAst, FreeVariables, Function, Literal, VarRef
} from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/**
 * Makes `Arg`s of plain records of their fields.
 *
 * @param {*} records The records, each `{ name, kind, key? }`.
 * @returns {Array<Arg>} The argument declarations.
 */
const argsOf = (records) => records.map(
  (/** @type {*} */ r) => Arg.of(r.name, r.kind,
    (r.key === undefined) ? {} : { key: r.key }));

/**
 * Gets plain records of the fields of `Arg`s, for comparing.
 *
 * @param {ReadonlyArray<Arg>} argDecls The argument declarations.
 * @returns {Array<*>} The records, each `{ name, kind, key? }`.
 */
const shapeOf = (argDecls) => argDecls.map((a) => ({
  name: a.name, kind: a.argKind, ...((a.key === null) ? {} : { key: a.key })
}));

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

  return coreVat.prepareExpression(FlanParser.parseExpression(`{ ${text} }`))
    .evaluateElseNull(vat.globalEnvironment);
};

/**
 * Gets the message of the error thrown by a function, and checks its class.
 *
 * @param {function(): *} fn The function.
 * @param {*} errorClass The class the error must be.
 * @returns {string} The message.
 */
const messageOf = (fn, errorClass) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(errorClass);
    return /** @type {Error} */ (e).message;
  }

  throw new Error('Did not throw.');
};

/**
 * Gets the JS numbers of an array value of `int`s.
 *
 * @param {*} value The array value.
 * @returns {Array<*>} The elements.
 */
const elementsOf = (value) => {
  const result = [];

  for (let i = 0; i < value.length; i++) {
    result.push(Number(value.getElseNull(i).value));
  }

  return result;
};

describe('keyword arguments', () => {
  test.each([
    ['fn f(a, k: v) => [a, v]; => f(1, k: 2)',                    [1, 2]],
    ['fn f(a, k: ?v) => [a, v ?? 0]; => f(1)',                    [1, 0]],
    ['fn f(:a, :?b) => [a, b ?? 0]; const a = 3; => f(:a)',       [3, 0]],
    ['fn f(:a, :?b) => [a, b]; const a = 3; const b = 4; => f(:?b, :a)',
      [3, 4]],
    ['fn f(...xs, k: v) => [...xs, v]; => f(1, 2, k: 3)',         [1, 2, 3]],
    ['fn f(x:y) => [y]; => f(x:5)',                               [5]],
    ['fn f(k: ?v) => [v ?? 9]; => f(k: ?{}[@a])',                 [9]],
    ['fn f(k: ?v) => [v ?? 9]; => f(k: ?{ a: 1 }[@a])',           [1]]
  ])('`%s` is %j', (text, expected) => {
    expect(elementsOf(run(text))).toStrictEqual(expected);
  });

  test('evaluates keyword arguments after positional ones, in order', () => {
    const result = run('let log = []; fn n(x) { log = [...log, x]; return x }; '
      + 'fn f(unused a, unused k: v, unused j: w) => 0; '
      + 'f(n(1), j: n(2), k: n(3)); => log');

    expect(elementsOf(result)).toStrictEqual([1, 2, 3]);
  });

  test.each([
    ['fn f(k: x) => x; f()',
      'Function `f` requires the keyword argument `k`.'],
    ['fn f(k: x) => x; f(k: 1, j: 2)',
      'Function `f` does not take the keyword argument `j`.'],
    ['fn f() => 1; f(k: 1)', 'Function `f` does not take the keyword argument `k`.'],
    ['(fn (k: x) => x)(j: 1)', 'Function does not take the keyword argument `j`.'],
    ['[1].concat(k: 1)', 'Method `.concat()` does not take the keyword argument `k`.'],
    ['fn f(k: x) => x; f(k: ?void)',
      'Function `f` requires the keyword argument `k`.']
  ])('`%s` is the runtime error %j', (text, message) => {
    const got = messageOf(() => run(text), FlanRuntimeError);

    expect(got.endsWith(`: ${message}`)).toBe(true);
  });

  test.each([
    ['fn f(k: x) => x; f(k: 1, 2)',
      'Cannot put a positional argument after a keyword argument.'],
    ['fn f(k: x) => x; f(k: 1, k: 2)',
      'Cannot give the keyword argument `k` twice.'],
    ['fn f(k: x, a) => x',
      'Cannot put the positional argument `a` after a keyword argument.'],
    ['fn f(k: x, k: y) => x', 'Cannot declare the keyword argument `k` twice.'],
    ['fn f(a, k: a) => a', 'Cannot declare `a` twice.']
  ])('`%s` is the syntax error %j', (text, message) => {
    expect(messageOf(() => FlanParser.parseExpression(`{ ${text} }`),
      FlanSyntaxError)).toContain(message);
  });

  test('a call with plain keyword arguments is a `Call` with `keywords`',
    () => {
      const node = /** @type {Call} */ (FlanAst.withoutSpans(
        FlanParser.parseExpression('f(1, k: x, :y)')));

      expect(node).toBeInstanceOf(Call);
      const keywords = /** @type {ReadonlyArray<*>} */ (node.keywords);

      expect(keywords.length).toBe(4);
      expect(keywords[0]).toBe('k');
      expect(keywords[1].equals(VarRef.of('x'))).toBe(true);
      expect(keywords[2]).toBe('y');
      expect(keywords[3].equals(VarRef.of('y'))).toBe(true);
      expect(FreeVariables.of(node)).toStrictEqual(['f', 'x', 'y']);
      const args = /** @type {*} */ (node.args);

      expect(node.equals(Call.of(VarRef.of('f'), 'op ()', [...args],
        null, ['k', VarRef.of('x'), 'y', VarRef.of('y')]))).toBe(true);
      expect(node.equals(Call.of(VarRef.of('f'), 'op ()', [...args])))
        .toBe(false);
    });

  test('a `Call` with no keyword arguments has none as a value', () => {
    const node = Call.of(VarRef.of('f'), 'op ()', [], null, []);

    expect(node.keywords).toBe(null);
    expect(node.equals(Call.of(VarRef.of('f'), 'op ()', []))).toBe(true);
  });

  test('a call with an optional keyword argument has a message made as it '
    + 'runs, with keyword arguments', () => {
    const node    = /** @type {Call} */ (FlanAst.withoutSpans(
      FlanParser.parseExpression('f(1, k: ?x)')));
    const message = /** @type {*} */ (node.message);

    expect(node).toBeInstanceOf(Call);
    expect(node.staticMessage).toBeNull();
    expect(node.name).toBe('op ()');
    expect(message.name).toBe('message');
    expect(message.args).toHaveLength(3);
    expect(FreeVariables.of(node)).toStrictEqual(['f', 'x']);
    expect(message.args[1]).toBeInstanceOf(Literal);
    expect(node.equals(Call.applyOf(VarRef.of('f'), 'op ()', message.args[1],
      null, message.args[2]))).toBe(true);
    expect(node.equals(Call.applyOf(VarRef.of('f'), 'op ()',
      message.args[1]))).toBe(false);
  });

  test('a call with a spread and plain keywords has a message made as it '
    + 'runs', () => {
    const node = /** @type {Call} */ (
      FlanParser.parseExpression('f(...xs, k: 1)'));

    expect(node.staticMessage).toBeNull();
  });

  test.each([
    ['not an array',   'k'],
    ['an odd length',  ['k', VarRef.of('x'), 'j']],
    ['a non-string key', [VarRef.of('k'), VarRef.of('x')]],
    ['a non-node value', ['k', 1]],
    ['a repeated key', ['k', VarRef.of('x'), 'k', VarRef.of('y')]]
  ])('a `Call` checks its keywords: %s', (label_unused, keywords) => {
    // @ts-expect-error: bad keywords, on purpose
    expect(() => Call.of(VarRef.of('f'), 'm', [], null, keywords))
      .toThrow(FlanArgError);
  });

  test('a call checks that its message is an expression', () => {
    // @ts-expect-error: a string for the message, on purpose
    expect(() => Call.ofMessage(VarRef.of('f'), 'm'))
      .toThrow(FlanArgError);
  });

  test('a `Function` node holds declared keyword arguments with their keys', () => {
    const fn = Function.of(null, argsOf([
      { name: 'a', kind: 'required' },
      { name: 'v', kind: 'keyword', key: 'k' },
      { name: 'w', kind: 'optKeyword', key: 'j' }
    ]), VarRef.of('a'));

    expect(shapeOf(fn.args)[1])
      .toStrictEqual({ name: 'v', kind: 'keyword', key: 'k' });
  });

  test.each([
    [[{ name: 'v', kind: 'keyword' }]],
    [[{ name: 'v', kind: 'required', key: 'k' }]],
    [[{ name: 'v', kind: 'keyword', key: 'k' }, { name: 'a', kind: 'required' }]],
    [[{ name: 'v', kind: 'keyword', key: 'k' },
      { name: 'w', kind: 'keyword', key: 'k' }]],
    [[{ name: 'r', kind: 'rest' }, { name: 's', kind: 'rest' }]]
  ])('a `Function` node throws for argument declarations %j', (argDecls) => {
    expect(() => Function.of(null, argsOf(argDecls), VarRef.of('a')))
      .toThrow(FlanArgError);
  });
});

describe('`FabricFunction` keyword arguments', () => {
  const iota = new FabricIota(-1n, 'f');

  test('passes the keywords to its body, after the arguments', () => {
    /** @type {Array<*>} */
    let got = [];
    const f = new FabricFunction(iota, 1, (args, keywords) => {
      got = [args, keywords];
      return new FabricInt(0n);
    }, false, 0, [{ key: 'k', opt: true }]);

    f.call([new FabricInt(1n)], new Map([['k', new FabricInt(2n)]]));
    expect(got[0]).toStrictEqual([new FabricInt(1n)]);
    expect(got[1]).toBeInstanceOf(Map);
    expect(f.keywords).toStrictEqual([{ key: 'k', opt: true }]);

    f.call([new FabricInt(1n)]);
    expect(got[1].size).toBe(0);
  });

  test('a function declaring no keyword arguments throws for keywords', () => {
    const f = new FabricFunction(iota, 0, () => new FabricInt(0n));

    expect(f.keywords).toStrictEqual([]);
    expect(messageOf(() => f.call([], new Map([['k', new FabricInt(1n)]])),
      FlanRuntimeError)).toBe('Function `f` does not take the keyword argument `k`.');
    expect(f.call([], new Map())).toStrictEqual(new FabricInt(0n));
  });

  test('throws for bad keyword argument declarations', () => {
    expect(() => new FabricFunction(iota, 0, () => null, false, 0,
      /** @type {*} */ ([{ key: 'k' }]))).toThrow(FlanArgError);
    expect(() => new FabricFunction(iota, 0, () => null, false, 0,
      [{ key: 'k', opt: true }, { key: 'k', opt: false }]))
      .toThrow(FlanArgError);
  });

  test('declares that its `op ()` takes any keywords', () => {
    const member = FabricFunction.prototype['_model_op ()'];

    expect(BaseFabricValue.keywordArgsOf(member)).toBe(null);
  });
});

describe('keyword rest arguments and keyword spreads', () => {
  /**
   * Gets the keys and JS numbers of a record value of `int`s, in key order.
   *
   * @param {*} value The record value.
   * @returns {Array<*>} The `[key, number]` pairs.
   */
  const entriesOf = (value) => {
    const result = [];

    for (const [key, v] of value.entries()) {
      result.push([key, Number(v.value)]);
    }

    return result;
  };

  test.each([
    ['fn f(unused k: x, ...: r) => r; => f(k: 1)', []],
    ['fn f(unused k: x, ...: r) => r; => f(k: 1, b: 2, a: 3)',
      [['a', 3], ['b', 2]]],
    ['fn f(...: r) => r; => f(...: { a: 1 }, a: 2)', [['a', 2]]],
    ['fn f(...: r) => r; => f(a: 2, ...: { a: 1, b: 3 })', [['a', 1], ['b', 3]]],
    ['fn f(...: r) => r; => f(...: {})', []]
  ])('binds the keyword rest: %s', (text, expected) => {
    expect(entriesOf(run(text))).toStrictEqual(expected);
  });

  test('forwards keyword arguments through a rest and a spread', () => {
    const result = run('fn inner(k: x, j: y) => [x, y]; '
      + 'fn wrap(...: rest) => inner(k: 1, ...: rest); => wrap(j: 2)');

    expect(elementsOf(result)).toStrictEqual([1, 2]);
  });

  test('a call with a keyword spread has a message made at run time', () => {
    for (const text of ['f(...: r)', 'f(k: 1, ...: r)']) {
      expect(/** @type {Call} */ (FlanParser.parseExpression(text))
        .staticMessage).toBeNull();
    }
  });

  test('a `Function` node holds a keyword rest argument', () => {
    const fn = Function.of(null, argsOf([
      { name: 'a', kind: 'rest' },
      { name: 'v', kind: 'keyword', key: 'k' },
      { name: 'r', kind: 'keywordRest' }
    ]), VarRef.of('a'));

    expect(shapeOf(fn.args)[2])
      .toStrictEqual({ name: 'r', kind: 'keywordRest' });
  });

  test.each([
    [[{ name: 'r', kind: 'keywordRest' }, { name: 'v', kind: 'keyword', key: 'k' }]],
    [[{ name: 'r', kind: 'keywordRest' }, { name: 's', kind: 'keywordRest' }]],
    [[{ name: 'r', kind: 'keywordRest', key: 'k' }]],
    [[{ name: 'r', kind: 'keywordRest' }, { name: 'a', kind: 'required' }]]
  ])('a `Function` node throws for argument declarations %j', (argDecls) => {
    expect(() => Function.of(null, argsOf(argDecls), VarRef.of('a')))
      .toThrow(FlanArgError);
  });

  test.each([
    ['fn f(...: r, a) => 1', 'Unexpected token `a`; expected `)`.'],
    ['fn f(...: r, ...: s) => 1', 'Unexpected token `...`; expected `)`.'],
    ['fn f(a, ...: a) => 1', 'Cannot declare `a` twice.'],
    ['f(...: r, 1)', 'Cannot put a positional argument after a keyword argument.']
  ])('throws for %s', (text, message) => {
    expect(messageOf(() => FlanParser.parseExpression(`{ ${text} }`),
      FlanSyntaxError)).toMatch(message);
  });

  test('a `FabricFunction` with a keyword rest takes any keyword', () => {
    const iota = new FabricIota(-1n, 'f');
    /** @type {?ReadonlyMap<string, *>} */
    let got = null;
    const f = new FabricFunction(iota, 0, (args_unused, keywords) => {
      got = keywords;
      return new FabricInt(0n);
    }, false, 0, null, true);

    expect(f.hasKeywordRest).toBe(true);
    f.call([], new Map([['z', new FabricInt(1n)]]));
    expect(got).toBeInstanceOf(Map);
    expect(/** @type {*} */ (got).get('z')).toStrictEqual(new FabricInt(1n));
    expect(() => new FabricFunction(iota, 0, () => null, false, 0, null,
      /** @type {*} */ ('yes'))).toThrow(FlanArgError);
  });

  test('a function without a keyword rest throws for a spread\'s extra keyword',
    () => {
      expect(messageOf(() => run('fn f(k: x) => x; => f(...: { k: 1, z: 2 })'),
        FlanRuntimeError))
        .toMatch('Function `f` does not take the keyword argument `z`.');
    });
});
