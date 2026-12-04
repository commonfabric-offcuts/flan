import {
  BaseFabricValue, FabricBoolean, FabricInt, FabricIota, FabricSymbol
} from '@this/data-model';
import { FlanRuntime, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricIntrinsics } from '@this/std-core';

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof FlanRuntime.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  FlanRuntime.prepareExpression(FlanParser.parseExpression(text));

/** A print sink which prints nothing. */
const QUIET_SINK = Object.freeze({
  printStr:   () => null,
  printValue: () => null
});

/**
 * Makes a vat with both of its streams.
 *
 * @returns {Vat} The vat.
 */
const newVat = () => new Vat({ stdout: QUIET_SINK, stderr: QUIET_SINK });

/**
 * Evaluates an expression in a vat's standard global environment.
 *
 * @param {Vat} vat The vat.
 * @param {string} text The expression.
 * @returns {*} The result.
 */
const evaluate = (vat, text) =>
  prepare(text).evaluate(vat.globalEnvironment);

/**
 * Gets one of the intrinsics object's methods, bound to it.
 *
 * @param {string} name The method's name.
 * @returns {Function} The method.
 */
const methodOf = (name) => {
  const object = /** @type {*} */ (FabricIntrinsics.INSTANCE);
  const method = object[`_model_${name}`];

  return Object.defineProperty(method.bind(object), 'length',
    { value: method.length });
};

/** An `int`, the lesser of two. */
const ONE = new FabricInt(1n);

/** An `int`, the greater of two. */
const TWO = new FabricInt(2n);

describe('FabricIntrinsics', () => {
  test('the intrinsics object is an object of class `Intrinsics`', () => {
    const object = FabricIntrinsics.INSTANCE;

    expect(object.typeName).toBe('object');
    expect(object.className).toBe('Intrinsics');
    expect(object.name).toBe('intrinsics');
    expect(object.equals(object)).toBe(true);
    expect(Object.isFrozen(FabricIntrinsics)).toBe(true);
    expect(evaluate(newVat(), 'intrinsics.class')).toBe(FabricIntrinsics.CLASS);
    expect(FabricIntrinsics.CLASS.iota.sequence).toBe(-11n);
  });

  test('operators and computed literals are calls of its methods', () => {
    const vat = newVat();

    const program = FlanRuntime.prepareTopLevelProgram(
      FlanParser.parseTopLevelProgram(
        'const intrinsics = 5; [intrinsics, 1 :<: 2]'));
    /** @type {Array<*>} */
    const results = [];

    program.run(vat.globalEnvironment, (r) => { results.push(r); });

    const [result] = results;

    expect(/** @type {*} */ (result).equals(evaluate(vat, '[5, true]')))
      .toBe(true);
    expect(evaluate(vat, '1 :==: 1')).toBe(FabricBoolean.TRUE);
    expect(evaluate(vat, '#A@1([1][0])').tag.string).toBe('A@1');
  });

  describe('the arithmetic and bitwise methods', () => {
    test.each`
    name         | a     | b     | expected
    ${'infix +'} | ${7n} | ${2n} | ${9n}
    ${'infix -'} | ${7n} | ${2n} | ${5n}
    ${'infix *'} | ${7n} | ${2n} | ${14n}
    ${'infix /'} | ${7n} | ${2n} | ${3n}
    ${'infix %'} | ${7n} | ${2n} | ${1n}
    ${'infix **'} | ${7n} | ${2n} | ${49n}
    ${'infix <<'} | ${7n} | ${2n} | ${28n}
    ${'infix >>'} | ${7n} | ${2n} | ${1n}
    ${'infix &'} | ${7n} | ${2n} | ${2n}
    ${'infix ^'} | ${7n} | ${2n} | ${5n}
    ${'infix |'} | ${7n} | ${2n} | ${7n}
    `('`$name` calls the first value\'s method with the second', ({ name, a, b, expected }) => {
      const result = methodOf(name)(new FabricInt(a), new FabricInt(b));

      expect(result).toBeInstanceOf(FabricInt);
      expect(result.value).toBe(expected);
    });

    test('a value with no such method is a runtime error, named as Flan writes it', () => {
      expect(() => methodOf('infix *')(FabricBoolean.TRUE, ONE))
        .toThrow('Cannot call `."op *"()` on a value of type `boolean`.');
    });

    test('works on `float`s, which follow IEEE 754', () => {
      expect(evaluate(newVat(), '1.5 + 2.25').value).toBe(3.75);
      expect(evaluate(newVat(), '1. / 0.').value).toBe(Infinity);
    });

    test('operands of two types are a runtime error', () => {
      expect(() => evaluate(newVat(), '1.5 + 1'))
        .toThrow('Cannot add values of different types: `float`, `int`.');
    });

    test('the operators are calls of them, by precedence and from the left', () => {
      const vat = newVat();

      expect(evaluate(vat, '1 + 2 * 3 - 8 / 4 / 2').value).toBe(6n);
      expect(evaluate(vat, '(1 + 2) * 3').value).toBe(9n);
      expect(evaluate(vat, '1-1').value).toBe(0n);
    });
  });

  test('the inter-type equality methods are methods of two arguments', () => {
    const equal = methodOf('infix :==:');
    const not   = methodOf('infix :!=:');

    expect(equal).toBeInstanceOf(Function);
    expect(equal.length).toBe(2);
    expect(equal(ONE, ONE)).toBe(FabricBoolean.TRUE);
    expect(equal(ONE, TWO)).toBe(FabricBoolean.FALSE);
    expect(equal(TWO, ONE)).toBe(FabricBoolean.FALSE);
    expect(not).toBeInstanceOf(Function);
    expect(not.length).toBe(2);
    expect(not(ONE, ONE)).toBe(FabricBoolean.FALSE);
    expect(not(ONE, TWO)).toBe(FabricBoolean.TRUE);
    expect(not(TWO, ONE)).toBe(FabricBoolean.TRUE);
  });

  test.each([
    ['1', '1', true],
    ['1', '2', false],
    ['1', '1.', false],
    ['1.', '1.0', true],
    ['nan', 'nan', true],
    ['-0.', '0.', false],
    ['"a"', '"a"', true],
    ['"1"', '1', false],
    ['null', 'undefined', false],
    ['[1, { a: nan }]', '[1, { a: nan }]', true],
    ['[1, "x"]', '[1, 2]', false],
    ['[1, [2]]', '[1, { a: 2 }]', false],
    ['[void]', '[undefined]', false],
    ['[void, 1]', '[void, 1]', true],
    ['{ a: 1, b: 2 }', '{ b: 2, a: 1 }', true],
    ['iota', 'iota', true],
    ['iota', 'iota.iota', false],
    ['iota.iota', 'iota.iota', true],
    ['iota()', 'iota()', false],
    ['stdout', 'stderr', false],
    ['stdout', 'stdout', true]
  ])('`infix :==:` of %s and %s is %p, and `infix :!=:` the opposite', (a, b, expected) => {
    const vat = newVat();

    expect(evaluate(vat, `intrinsics."infix :==:"(${a}, ${b})`).value)
      .toBe(expected);
    expect(evaluate(vat, `intrinsics."infix :!=:"(${a}, ${b})`).value)
      .toBe(!expected);
    expect(evaluate(vat, `intrinsics."infix :==:"(${b}, ${a})`).value)
      .toBe(expected);
  });

  test('the inter-type equality methods check their argument count', () => {
    const vat = newVat();

    expect(() => evaluate(vat, 'intrinsics."infix :==:"(1)')).toThrow(
      'Method `."infix :==:"()` takes 2 arguments; got 1.');
    expect(() => evaluate(vat, 'intrinsics."infix :!=:"(1, 2, 3)')).toThrow(
      'Method `."infix :!=:"()` takes 2 arguments; got 3.');
  });

  test.each([
    ['infix :<:', true],
    ['infix :<=:', true],
    ['infix :>:', false],
    ['infix :>=:', false],
    ['infix :<=>:', '<']
  ])('the inter-type ordering method `%s` is a method of two arguments', (name, answer) => {
    const method = methodOf(name);
    const result = method(ONE, TWO);

    expect(method).toBeInstanceOf(Function);
    expect(method.length).toBe(2);
    expect((result instanceof FabricSymbol) ? result.string : result.value)
      .toBe(answer);
    expect(() => evaluate(newVat(), `intrinsics."${name}"(1)`)).toThrow(
      `Method \`."${name}"()\` takes 2 arguments; got 1.`);
    expect(() => evaluate(newVat(), `(1)."${name}"(2)`)).toThrow(
      `Cannot call \`."${name}"()\` on a value of type \`int\`.`);
  });

  test('the intra-type equality methods are methods of two arguments', () => {
    const equal = methodOf('infix ==');
    const not   = methodOf('infix !=');

    expect(equal).toBeInstanceOf(Function);
    expect(equal.length).toBe(2);
    expect(equal(ONE, ONE)).toBe(FabricBoolean.TRUE);
    expect(equal(ONE, TWO)).toBe(FabricBoolean.FALSE);
    expect(equal(TWO, ONE)).toBe(FabricBoolean.FALSE);
    expect(not).toBeInstanceOf(Function);
    expect(not.length).toBe(2);
    expect(not(ONE, ONE)).toBe(FabricBoolean.FALSE);
    expect(not(ONE, TWO)).toBe(FabricBoolean.TRUE);
    expect(not(TWO, ONE)).toBe(FabricBoolean.TRUE);
  });

  test.each([
    ['1', '1', true],
    ['1', '2', false],
    ['1.', '1.0', true],
    ['nan', 'nan', false],
    ['nan', '1.', false],
    ['-0.', '0.', true],
    ['infinity', 'infinity', true],
    ['"a"', '"a"', true],
    ['null', 'null', true],
    ['#0x[01]', '#0x[01]', true],
    ['#0x[h: 01]', '#0x[h: 02]', false],
    ['#0x[h: 01]', '#0x[g: 01]', false],
    ['[1, 2]', '[1, 2]', true],
    ['[1, 2]', '[1, 3]', false],
    ['[nan]', '[nan]', false],
    ['[void, 1]', '[void, 1]', true],
    ['[void, 1]', '[0, 1]', false],
    ['{ a: 1, b: [2.] }', '{ b: [2.0], a: 1 }', true],
    ['{ a: 1 }', '{ a: 2 }', false],
    ['#T@1(1)', '#T@1(1)', true],
    ['#T@1(1)', '#T@1(2)', false],
    ['#quant[m: nan]', '#quant[m: nan]', false],
    ['#quant[m: -0.]', '#quant[m: 0.]', true],
    ['#quant[m: 1]', '#quant[m: 2]', false],
    ['iota', 'iota', true],
    ['iota.iota', 'iota.iota', true],
    ['iota()', 'iota()', false],
    ['stdout', 'stderr', false],
    ['stdout', 'stdout', true]
  ])('`infix ==` of %s and %s is %p, and `infix !=` the opposite', (a, b, expected) => {
    const vat = newVat();

    expect(evaluate(vat, `intrinsics."infix =="(${a}, ${b})`).value)
      .toBe(expected);
    expect(evaluate(vat, `intrinsics."infix !="(${a}, ${b})`).value)
      .toBe(!expected);
    expect(evaluate(vat, `intrinsics."infix =="(${b}, ${a})`).value)
      .toBe(expected);
  });

  test.each([
    ['1', '1.', 'int', 'float'],
    ['1.', '1', 'float', 'int'],
    ['"1"', '1', 'string', 'int'],
    ['null', 'undefined', 'null', 'undefined'],
    ['[1]', '{ a: 1 }', 'array', 'record'],
    ['iota', 'iota.iota', 'object', 'iota'],
    ['@a', '"a"', 'symbol', 'string']
  ])('`infix ==` and `infix !=` of %s and %s are errors', (a, b, first, second) => {
    const vat     = newVat();
    const message =
      `Cannot compare values of different types: \`${first}\`, \`${second}\`.`;

    expect(() => evaluate(vat, `intrinsics."infix =="(${a}, ${b})`))
      .toThrow(message);
    expect(() => evaluate(vat, `intrinsics."infix !="(${a}, ${b})`))
      .toThrow(message);
  });

  test.each([
    ['[nan]', '[]',
      'Cannot compare arrays of different lengths: 1, 0.'],
    ['[1, "x"]', '[2, 5]',
      'Cannot compare values of different types: `string`, `int`.'],
    ['{ a: 1 }', '{ a: 1, b: 2 }',
      'Cannot compare records of different keys: only one has `b`.'],
    ['#T@1(1)', '#U@1(1)',
      'Cannot compare instances of different tags: `T@1`, `U@1`.'],
    ['stdout', 'iota',
      'Cannot compare objects of different classes: `OutputStream`, `Function`.'],
    ['#quant[m: 1.]', '#quant[s: 1.]',
      'Cannot compare quants of different units: `m`, `s`.'],
    ['#quant[m: 1]', '#quant[m: 1.]',
      'Cannot compare values of different types: `int`, `float`.'],
    ['{ a: [1] }', '{ a: [1.] }',
      'Cannot compare values of different types: `int`, `float`.']
  ])('the intra-type methods of %s and %s are the error %p', (a, b, message) => {
    const vat = newVat();

    for (const name of ['<', '<=', '>', '>=', '<=>']) {
      expect(() => evaluate(vat, `intrinsics."infix ${name}"(${a}, ${b})`))
        .toThrow(message);
    }

    expect(() => evaluate(vat, `(${a})."op <=>"(${b})`)).toThrow(message);

    expect(() => evaluate(vat, `intrinsics."infix =="(${a}, ${b})`))
      .toThrow(message);
    expect(() => evaluate(vat, `intrinsics."infix !="(${a}, ${b})`))
      .toThrow(message);
    expect(() => evaluate(vat, `(${a})."op =="(${b})`)).toThrow(message);
  });

  test('the intra-type equality methods check their argument count', () => {
    const vat = newVat();

    expect(() => evaluate(vat, 'intrinsics."infix =="(1)')).toThrow(
      'Method `."infix =="()` takes 2 arguments; got 1.');
    expect(() => evaluate(vat, 'intrinsics."infix !="(1, 2, 3)')).toThrow(
      'Method `."infix !="()` takes 2 arguments; got 3.');
  });

  test('the methods `infix ==` and `infix !=` call the method `op ==` of the first argument', () => {
    const equal = (/** @type {*} */ a, /** @type {*} */ b) =>
      methodOf('infix ==')(a, b);
    const not   = (/** @type {*} */ a, /** @type {*} */ b) =>
      methodOf('infix !=')(a, b);
    const calls = [];

    /** Value whose method records its calls. */
    class Recorder extends FabricIota {
      /** @override */
      ['_model_op =='](other) {
        calls.push(other);
        return super['_model_op =='](other);
      }
    }

    const one = new Recorder(100n);
    const two = new FabricIota(101n);

    expect(equal(one, two)).toBe(FabricBoolean.FALSE);
    expect(calls).toStrictEqual([two]);
    expect(not(one, two)).toBe(FabricBoolean.TRUE);
    expect(calls).toStrictEqual([two, two]);
    expect(not(one, one)).toBe(FabricBoolean.FALSE);
    expect(calls).toStrictEqual([two, two, one]);
    expect(equal(two, one)).toBe(FabricBoolean.FALSE);
    expect(calls).toHaveLength(3);
  });

  test.each([
    ['infix <', true], ['infix <=', true], ['infix >', false],
    ['infix >=', false], ['infix <=>', '<']
  ])('the intra-type ordering method `%s` is a method of two arguments', (name, answer) => {
    const vat    = newVat();
    const method = methodOf(name);
    const result = method(ONE, TWO);

    expect(method).toBeInstanceOf(Function);
    expect(method.length).toBe(2);
    expect((result instanceof FabricSymbol) ? result.string : result.value)
      .toBe(answer);
    expect(evaluate(vat, `intrinsics."${name}"(1, 2)`).equals(result))
      .toBe(true);
    expect(() => evaluate(vat, `intrinsics."${name}"(2, 1)`)).not.toThrow();
    expect(() => evaluate(vat, `intrinsics."${name}"(1)`)).toThrow(
      `Method \`."${name}"()\` takes 2 arguments; got 1.`);
  });

  test.each([
    // [a, b, `<`, `<=`, `>`, `>=`]
    ['1', '2', true, true, false, false],
    ['2', '2', false, true, false, true],
    ['3', '2', false, false, true, true],
    ['1.5', '2.5', true, true, false, false],
    ['-0.', '0.', false, true, false, true],
    ['nan', 'nan', false, false, false, false],
    ['nan', '1.', false, false, false, false],
    ['1.', 'nan', false, false, false, false],
    ['"a"', '"b"', true, true, false, false],
    ['false', 'true', true, true, false, false],
    ['null', 'null', false, true, false, true],
    ['[1, 2]', '[1, 3]', true, true, false, false],
    ['[1, 2]', '[1, 2]', false, true, false, true],
    ['[2, 0]', '[1, 9]', false, false, true, true],
    ['[nan]', '[nan]', false, false, false, false],
    ['[1, nan]', '[2, nan]', true, true, false, false],
    ['[1, nan]', '[1, nan]', false, false, false, false],
    ['[nan, 1]', '[nan, 2]', false, false, false, false],
    ['[void, 1]', '[0, 1]', true, true, false, false],
    ['[void, 2]', '[void, 1]', false, false, true, true],
    ['{ a: 1, b: 2 }', '{ b: 3, a: 1 }', true, true, false, false],
    ['{ a: 1, b: nan }', '{ a: 0, b: 1. }', false, false, true, true],
    ['{ a: 1, b: nan }', '{ a: 1, b: 1. }', false, false, false, false],
    ['#T@1(1)', '#T@1(2)', true, true, false, false],
    ['#quant[m: 1.]', '#quant[m: 2.]', true, true, false, false],
    ['#quant[m: nan]', '#quant[m: 2.]', false, false, false, false],
    ['#0x[g: 02]', '#0x[h: 01]', true, true, false, false],
    ['#0x[h: 01]', '#0x[h: 01 00]', true, true, false, false],
    ['iota()', 'iota()', true, true, false, false],
    ['stdout', 'stderr', false, false, true, true],
    ['iota.iota', 'stdout.iota', false, false, true, true]
  ])('the intra-type ordering methods of %s and %s are %p, %p, %p, %p', (a, b, ...expected) => {
    const vat = newVat();

    ['<', '<=', '>', '>='].forEach((name, i) => {
      expect(evaluate(vat, `intrinsics."infix ${name}"(${a}, ${b})`).value)
        .toBe(expected[i]);
    });

    // The quaternary compare says the same: a symbol, or `void`.
    const [lt, le, gt, ge] = expected;
    let   want     = null;

    if (lt) {
      want = '<';
    } else if (gt) {
      want = '>';
    } else if (le && ge) {
      want = '==';
    }

    const func = /** @type {*} */ (
      prepare(`intrinsics."infix <=>"(${a}, ${b})`)
        .evaluateElseNull(vat.globalEnvironment));
    const meth = /** @type {*} */ (
      prepare(`(${a})."op <=>"(${b})`)
        .evaluateElseNull(vat.globalEnvironment));

    expect((func === null) ? null : func.string).toBe(want);
    expect((meth === null) ? null : meth.string).toBe(want);
    expect(evaluate(vat, `intrinsics."infix =="(${a}, ${b})`).value)
      .toBe(want === '==');
  });

  test('the quaternary compare produces `void` for an unordered pair', () => {
    const vat = newVat();

    expect(evaluate(vat, 'intrinsics."infix <=>"(nan, 1.) ?? @unordered').string)
      .toBe('unordered');
    expect(evaluate(vat, 'intrinsics."infix <=>"(2., 1.) ?? @unordered').string)
      .toBe('>');
    expect(evaluate(vat, '[nan]."op <=>"([nan]) ?? @unordered').string)
      .toBe('unordered');
    expect(() => evaluate(vat, 'intrinsics."infix <=>"(nan, 1.)')).toThrow(
      'produces `void`');
  });

  test.each(['<', '<=', '>', '>='])('`op %s` is not a method', (name) => {
    expect(() => evaluate(newVat(), `(1)."op ${name}"(2)`)).toThrow(
      `Cannot call \`."op ${name}"()\` on a value of type \`int\`.`);
  });

  test('the intra-type ordering methods call the method `op <=>` of the first argument', () => {
    const calls = [];

    /** Value whose method records its calls. */
    class Recorder extends FabricIota {
      /** @override */
      ['_model_op <=>'](other) {
        calls.push(other);
        return super['_model_op <=>'](other);
      }
    }

    const one = new Recorder(100n);
    const two = new FabricIota(101n);

    for (const name of ['<', '<=', '>', '>=']) {
      const method = methodOf(`infix ${name}`);

      expect(method(one, two))
        .toBe(FabricBoolean.from(name.startsWith('<')));
      expect(calls.pop()).toBe(two);
      method(two, one);
      expect(calls).toHaveLength(0);
    }

    const quaternary = methodOf('infix <=>');

    expect(/** @type {*} */ (quaternary(one, two)).string).toBe('<');
    expect(calls.pop()).toBe(two);
  });

  test('`op !=` is not a method', () => {
    expect(() => evaluate(newVat(), '(1)."op !="(2)')).toThrow(
      'Cannot call `."op !="()` on a value of type `int`.');
  });

  test('the method `infix :==:` calls the method `op :==:` of the first argument', () => {
    const vat   = newVat();
    const func  = methodOf('infix :==:');
    const calls = [];

    /** Value whose method records its calls. */
    class Recorder extends FabricIota {
      /** @override */
      ['_model_op :==:'](other) {
        calls.push(other);
        return super['_model_op :==:'](other);
      }
    }

    const one = new Recorder(100n);
    const two = new FabricIota(101n);

    expect(func(one, two)).toBe(FabricBoolean.FALSE);
    expect(calls).toStrictEqual([two]);
    expect(func(one, evaluate(vat, '1'))).toBe(FabricBoolean.FALSE);
    expect(calls).toHaveLength(1);
    expect(func(two, one)).toBe(FabricBoolean.FALSE);
    expect(calls).toHaveLength(1);
  });

  test('the method `instance` is a method of two arguments', () => {
    const method = methodOf('instance');
    const result = /** @type {*} */ (method(new FabricSymbol('A@1'), ONE));

    expect(method).toBeInstanceOf(Function);
    expect(method.length).toBe(2);
    expect(result.typeName).toBe('instance');
    expect(result.tag.string).toBe('A@1');
    expect(result.payload).toBe(ONE);
  });

  test('the method `instance` makes an instance of its tag and payload', () => {
    const vat = newVat();

    expect(evaluate(vat, 'intrinsics.instance(@Abc@1, [1, 2])')
      .equals(evaluate(vat, '#Abc@1 [1, 2]'))).toBe(true);
    expect(evaluate(vat, 'intrinsics.instance(@a.b, null)').tag.string).toBe('a.b');
  });

  test('the method `instance` checks its arguments', () => {
    const vat = newVat();

    expect(() => evaluate(vat, 'intrinsics.instance(@Abc@1)')).toThrow(
      'Method `.instance()` takes 2 arguments; got 1.');
    expect(() => evaluate(vat, 'intrinsics.instance("Abc@1", 1)')).toThrow(
      'Instance tag must be a value of type `symbol`; got `string`.');
  });

  test('an instance with an expression in it is a call of the method `instance`', () => {
    const vat = newVat();

    expect(evaluate(vat, '#Abc@1([1][0])')
      .equals(evaluate(vat, 'intrinsics.instance(@Abc@1, [1][0])')))
      .toBe(true);
  });
  test('the method `array` takes any number of arguments', () => {
    const method = methodOf('array');
    const result = /** @type {*} */ (method(ONE, TWO, ONE));

    expect(BaseFabricValue.isVariadic(
      /** @type {*} */ (FabricIntrinsics.INSTANCE)._model_array)).toBe(true);
    expect(result.typeName).toBe('array');
    expect(result.length).toBe(3);
    expect(result.size).toBe(3);
    expect(/** @type {*} */ (method()).length).toBe(0);
  });

  test('the method `array` makes a dense array of its arguments, in order', () => {
    const vat = newVat();

    expect(evaluate(vat, 'intrinsics.array(1, "a", @b, [2])')
      .equals(evaluate(vat, '[1, "a", @b, [2]]'))).toBe(true);
    expect(evaluate(vat, 'intrinsics.array(...[1, 2], 3, ...[])')
      .equals(evaluate(vat, '[1, 2, 3]'))).toBe(true);
    expect(evaluate(vat, 'intrinsics.array()').length).toBe(0);
    expect(() => evaluate(vat, 'intrinsics.array(...[1, void])')).toThrow(
      'Arguments must not have holes; index 1 is a hole.');
  });

  test('the method `emptyArray` is a method of one argument', () => {
    const method = methodOf('emptyArray');
    const result = /** @type {*} */ (method(TWO));

    expect(method.length).toBe(1);
    expect(BaseFabricValue.isVariadic(
      /** @type {*} */ (FabricIntrinsics.INSTANCE)._model_emptyArray))
      .toBe(false);
    expect(result.typeName).toBe('array');
    expect(result.length).toBe(2);
    expect(result.size).toBe(0);
  });

  test('the method `emptyArray` makes an array of holes of the given length', () => {
    const vat = newVat();

    expect(evaluate(vat, 'intrinsics.emptyArray(0)').length).toBe(0);
    expect(evaluate(vat, 'intrinsics.emptyArray(3)')
      .equals(evaluate(vat, '[void * 3]'))).toBe(true);
    expect(evaluate(vat, 'intrinsics.emptyArray(4294967295)').length)
      .toBe(4294967295);
  });

  test('the method `emptyArray` checks its argument', () => {
    const vat = newVat();

    expect(() => evaluate(vat, 'intrinsics.emptyArray("3")')).toThrow(
      'Argument 1 of `.emptyArray()` must be a value of type `int`; got `string`.');
    expect(() => evaluate(vat, 'intrinsics.emptyArray(-1)')).toThrow(
      'Argument 1 of `.emptyArray()` must not be negative; got `-1`.');
    expect(() => evaluate(vat, 'intrinsics.emptyArray(4294967296)')).toThrow(
      'Array too long: more than 4294967295 elements.');
    expect(() => evaluate(vat, 'intrinsics.emptyArray()')).toThrow(
      'Method `.emptyArray()` takes 1 argument; got 0.');
  });

  test('the method `record` takes any number of arguments', () => {
    expect(BaseFabricValue.isVariadic(
      /** @type {*} */ (FabricIntrinsics.INSTANCE)._model_record)).toBe(true);
    expect(/** @type {*} */ (methodOf('record')()).size).toBe(0);
  });

  test('the method `record` is `with` on an empty record', () => {
    const vat = newVat();

    expect(evaluate(vat, 'intrinsics.record(@a, 1, "b", 2, @a, 3)')
      .equals(evaluate(vat, '{ a: 3, b: 2 }'))).toBe(true);
    expect(evaluate(vat, 'intrinsics.record(@a, 1)')
      .equals(evaluate(vat, '{}.with(@a, 1)'))).toBe(true);
    expect(() => evaluate(vat, 'intrinsics.record(@a)')).toThrow(
      'Method `.record()` takes an even number of arguments; got 1.');
    expect(() => evaluate(vat, 'intrinsics.record(1, 2)')).toThrow(
      'Argument 1 of `.record()` must be a value of type `symbol` or `string`;'
        + ' got `int`.');
  });
});
