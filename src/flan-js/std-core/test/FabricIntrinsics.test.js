import {
  BaseFabricValue, FabricBoolean, FabricClass, FabricFloat, FabricInt,
  FabricIota, FabricObject, FabricString, FabricSymbol, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricBreaker, FabricForwarder, FabricIntrinsics } from '@this/std-core';
import { StringUtil } from '@this/util';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/** @typedef {import('@this/flan-exec').Vat['globalEnvironment']} Environment */

/**
 * Gets the environment the expressions here are evaluated in: a vat's
 * global environment, which binds no names, with the vat's built-in objects
 * and its intrinsics bound under their names, as a program would import
 * them (from `cap:` and `core:intrinsics`).
 *
 * @param {Vat} vat The vat.
 * @returns {Environment} The environment.
 */
const envOf = (vat) => {
  let env = vat.globalEnvironment.with('intrinsics', vat.intrinsics);

  for (const name of ['exit', 'fileSystem', 'stderr', 'stdin',
    'stdout', 'terminal']) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  coreVat.prepareExpression(FlanParser.parseExpression(text));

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
const newVat = () => new Vat(
  StandardImports.of({ stdout: QUIET_SINK, stderr: QUIET_SINK }));

/**
 * Evaluates an expression in a vat's standard global environment.
 *
 * @param {Vat} vat The vat.
 * @param {string} text The expression.
 * @returns {*} The result.
 */
const evaluate = (vat, text) =>
  prepare(text).evaluate(envOf(vat));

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

/**
 * A class whose method `op as from` converts an `int` to one of its objects,
 * and gives no answer (`void`) for anything else; or, for a `string`,
 * answers wrongly, with the `string` itself.
 */
class ThingClass extends FabricClass {
  /**
   * @param {BaseFabricValue} value The value.
   * @returns {?BaseFabricValue} The answer.
   */
  ['_model_op as from'](value) {
    if (value instanceof FabricInt) {
      return new Thing(new FabricIota(-901n, `thing ${value.value}`));
    }

    return (value instanceof FabricString) ? value : null;
  }
}

/** The class of `Thing` objects, a subclass of `Any`. */
const THING_CLASS = new ThingClass(
  new FabricIota(-900n, 'Thing'), 'Thing', FabricClass.ANY);

/** The objects of {@link THING_CLASS}. */
class Thing extends FabricObject {
  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Thing';

  /** @type {FabricClass} The class of these objects. */
  static CLASS = THING_CLASS;
}

/** @type {FabricClass} The class `Int`. */
const INT_CLASS = /** @type {FabricClass} */ (
  FabricClass.typeClassForNameElseNull('Int'));

/** @type {FabricClass} The class `Float`. */
const FLOAT_CLASS = /** @type {FabricClass} */ (
  FabricClass.typeClassForNameElseNull('Float'));

/** @type {FabricClass} The class `Array`. */
const ARRAY_CLASS = /** @type {FabricClass} */ (
  FabricClass.typeClassForNameElseNull('Array'));

/** An `int`, the lesser of two. */
const ONE = new FabricInt(1n);

/** An `int`, the greater of two. */
const TWO = new FabricInt(2n);

/**
 * Makes a forwarder whose cross-vat calls are recorded and answered by a
 * function, as the object it stands for would answer them.
 *
 * @param {Array<*>} calls Where each call goes, as its method's name, its
 *   positional arguments, and its count of keyword arguments.
 * @param {(name: string, args: ReadonlyArray<BaseFabricValue>) =>
 *   ?BaseFabricValue} answer What answers each call.
 * @returns {FabricForwarder} The forwarder.
 */
const forwarderOf = (calls, answer) => new FabricForwarder(
  new IotaFactory().makeIota('Far'), null,
  (name, args, keywords) => {
    calls.push([name, args, keywords.size]);
    return answer(name, args);
  });

describe('FabricIntrinsics', () => {
  test('the intrinsics object is an object of class `Intrinsics`', () => {
    const object = FabricIntrinsics.INSTANCE;

    expect(object.typeName).toBe('object');
    expect(object.className).toBe('Intrinsics');
    expect(object.name).toBe('intrinsics');
    expect(object.equals(object)).toBe(true);
    expect(Object.isFrozen(FabricIntrinsics)).toBe(true);
    expect(evaluate(newVat(), 'intrinsics.class')).toBe(FabricIntrinsics.CLASS);
    expect(FabricIntrinsics.CLASS.iota.sequence).toBeLessThan(0n);
  });

  test('a vat\'s own copy makes the vat\'s `iota`s with `iota()`', () => {
    const factory = new IotaFactory();
    const own     = FabricIntrinsics.STANDARD.forVat(factory);
    const exit    = /** @type {FabricBreaker} */ (own.vatExit);

    expect(own).not.toBe(FabricIntrinsics.STANDARD);
    expect(own).toBeInstanceOf(FabricIntrinsics);
    expect(own.isStandard).toBe(true);
    expect(own.vatIotas).toBe(factory);
    expect(exit).toBeInstanceOf(FabricBreaker);
    expect(exit.isExit).toBe(true);
    expect(own['_model_get exit']()).toBe(exit);
    expect(own.iota.name).toBe(FabricIntrinsics.NAME);
    expect(own.iota.sequence).toBe(0n);
    expect(exit.iota.sequence).toBe(1n);
    expect(exit.iota.name).toBe(FabricBreaker.EXIT_NAME);
    expect(FabricIntrinsics.STANDARD.iota.sequence).toBeLessThan(0n);
    expect(FabricIntrinsics.STANDARD.compare(own)).toBe(-1);
    expect(own.compare(FabricIntrinsics.STANDARD)).toBe(1);

    const first = own._model_iota().sequence;

    expect(own.iota.sequence).toBeLessThan(first);
    expect(factory.makeIota().sequence).toBe(first + 1n);
    expect(own._model_iota().sequence).toBe(first + 2n);
    expect(() => FabricIntrinsics.STANDARD.forVat(/** @type {*} */ (null)))
      .toThrow(FlanArgError);
  });

  test('a copy of a derived set keeps its replacements', () => {
    const derived = FabricIntrinsics.STANDARD.withOverrides({
      'infix +': () => new FabricInt(0n)
    });
    const factory = new IotaFactory();
    const own     = derived.forVat(factory);

    // It stands in the standard set's place.
    expect(derived.iota.sequence)
      .toBe(FabricIntrinsics.STANDARD.iota.sequence);
    expect(derived.iota.name).toBe('intrinsics');
    expect(own).toBeInstanceOf(derived.constructor);
    expect(own.isStandard).toBe(false);
    expect(own['_model_infix +'](new FabricInt(1n), new FabricInt(2n)))
      .toStrictEqual(new FabricInt(0n));
  });

  test('the standard set, of no vat, has no `iota` to make, and no `exit`',
    () => {
      expect(FabricIntrinsics.STANDARD.vatIotas).toBeNull();
      expect(FabricIntrinsics.STANDARD.vatExit).toBeNull();
      expect(() => FabricIntrinsics.STANDARD._model_iota())
        .toThrow(FlanRuntimeError);
      expect(() => FabricIntrinsics.STANDARD['_model_get exit']())
        .toThrow(FlanRuntimeError);
    });

  test('operators and computed literals are calls of its methods', () => {
    const vat = newVat();

    const program = coreVat.prepareTopLevelProgram(
      FlanParser.parseTopLevelProgram(
        '(fn (intrinsics) => [intrinsics, 1 :<: 2])(5)'));
    /** @type {Array<*>} */
    const results = [];

    program.run(envOf(vat), (r) => { results.push(r); });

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

    test('sends the method to a forwarder, which forwards it', () => {
      /** @type {Array<*>} */
      const calls     = [];
      const forwarder = forwarderOf(calls, () => TWO);

      expect(methodOf('infix +')(forwarder, ONE)).toBe(TWO);
      expect(methodOf('infix <<')(forwarder, TWO)).toBe(TWO);
      expect(calls).toStrictEqual([['op +', [ONE], 0], ['op <<', [TWO], 0]]);
    });

    test('a value with no such method is a runtime error, named as Flan writes it', () => {
      expect(() => methodOf('infix *')(FabricBoolean.TRUE, ONE))
        .toThrow('Cannot call `."op *"()` on a value of class `Boolean`.');
    });

    test('works on `float`s, which follow IEEE 754', () => {
      expect(evaluate(newVat(), '1.5 + 2.25').value).toBe(3.75);
      expect(evaluate(newVat(), '1.0 / 0.0').value).toBe(Infinity);
    });

    test('operands of two classes are a runtime error', () => {
      expect(() => evaluate(newVat(), '1.5 + 1'))
        .toThrow('Cannot add a value of class `Float` and one of class `Int`.');
    });

    test('the operators are calls of them, by precedence and from the left', () => {
      const vat = newVat();

      expect(evaluate(vat, '1 + 2 * 3 - 8 / 4 / 2').value).toBe(6n);
      expect(evaluate(vat, '(1 + 2) * 3').value).toBe(9n);
      expect(evaluate(vat, '1-1').value).toBe(0n);
    });
  });

  describe('the coercion method `infix as`', () => {
    const as = methodOf('infix as');

    test.each`
    from                         | type       | expected
    ${new FabricInt(5n)}         | ${'float'} | ${new FabricFloat(5)}
    ${new FabricFloat(-4)}       | ${'int'}   | ${new FabricInt(-4n)}
    ${new FabricFloat(-0)}       | ${'int'}   | ${new FabricInt(0n)}
    ${new FabricInt(2n ** 53n)}  | ${'float'} | ${new FabricFloat(2 ** 53)}
    `('converts `$from` to the class of `$type` exactly', ({ from, type, expected }) => {
      const result = as(from, BaseFabricValue.typeClassOf(type));

      expect(result.typeName).toBe(type);
      expect(result.equals(expected)).toBe(true);
    });

    test('a value already of the type, or an instance of the class, is itself', () => {
      const five  = new FabricInt(5n);
      const thing = new Thing(new FabricIota(-902n, 'it'));

      expect(as(five, INT_CLASS)).toBe(five);
      expect(as(thing, THING_CLASS)).toBe(thing);
      expect(as(thing, FabricClass.ANY)).toBe(thing);
    });

    test('sends `op instanceof from` and `op as from` to a forwarder as the class', () => {
      /** @type {Array<*>} */
      const calls     = [];
      const thing     = new Thing(new FabricIota(-903n, 'far'));
      const forwarder = forwarderOf(calls, (name, args) =>
        (name === 'op as from')
          ? thing
          : FabricBoolean.from(args[0] === thing));

      expect(as(ONE, forwarder)).toBe(thing);
      expect(calls.map((c) => c[0])).toStrictEqual(
        ['op instanceof from', 'op as from', 'op instanceof from']);
      expect(as(thing, forwarder)).toBe(thing);
    });

    test('sends `op as` to a forwarded value', () => {
      /** @type {Array<*>} */
      const calls     = [];
      const forwarder = forwarderOf(calls, () => ONE);

      expect(as(forwarder, INT_CLASS)).toBe(ONE);
      expect(calls).toStrictEqual([['op as', [INT_CLASS], 0]]);
    });

    test('an inexact conversion is the value\'s side\'s error', () => {
      expect(() => as(new FabricFloat(1.5), INT_CLASS))
        .toThrow('Cannot convert a value of class `Float` to class `Int`: it is not integral.');
      expect(() => as(new FabricFloat(NaN), INT_CLASS))
        .toThrow('Cannot convert a value of class `Float` to class `Int`: it is not finite.');
      expect(() => as(new FabricInt((2n ** 53n) + 1n), FLOAT_CLASS))
        .toThrow('Cannot convert a value of class `Int` to class `Float`: it is too large to be exact.');
    });

    test('with no answer from the value, the target class\'s `op as from` converts', () => {
      const result = as(new FabricInt(7n), THING_CLASS);

      expect(result).toBeInstanceOf(Thing);
      expect(/** @type {*} */ (result).iota.name).toBe('thing 7');
    });

    test('with no answer from either side, it is an error naming both', () => {
      expect(() => as(FabricBoolean.TRUE, THING_CLASS))
        .toThrow('Cannot convert a value of class `Boolean` to class `Thing`.');
      expect(() => as(new FabricString('5'), INT_CLASS))
        .toThrow('Cannot convert a value of class `String` to class `Int`.');
      expect(() => as(new Thing(new FabricIota(-903n, 'x')), INT_CLASS))
        .toThrow('Cannot convert a value of class `Thing` to class `Int`.');
    });

    test('an answer not of the target is an error', () => {
      expect(() => as(new FabricString('x'), THING_CLASS)).toThrow(
        'The method `"op as from"` converting to class `Thing` produced'
          + ' a value of class `String`.');
    });

    test('the target must be a class', () => {
      expect(() => as(ONE, TWO)).toThrow(
        'The target of an `as` must be a class; got a value of class `Int`.');
      expect(() => as(ONE, new FabricSymbol('float'))).toThrow(
        'The target of an `as` must be a class; got a value of class `Symbol`.');
    });

    test('a data type\'s class stands for its type', () => {
      expect(as(ONE, FLOAT_CLASS).equals(new FabricFloat(1))).toBe(true);
      expect(as(new FabricString('ab'), ARRAY_CLASS).typeName).toBe('array');
    });

    test('the operator `as` is a call of it, the coercion operator', () => {
      const vat = newVat();

      expect(evaluate(vat, '4.0 as (0).class').value).toBe(4n);
      expect(evaluate(vat, '(5 as (0.0).class) + 1.5').value).toBe(6.5);
      expect(evaluate(vat, '4.0 as (0).class as (0.0).class').value).toBe(4);
      expect(() => prepare('5 as x + 1'))
        .toThrow('Cannot mix `as` with `+` without parentheses.');
      expect(() => prepare('5 as x instanceof y'))
        .toThrow('Cannot mix `as` with `instanceof` without parentheses.');
      expect(() => prepare('5 as x && true'))
        .toThrow('Cannot mix `as` with `&&` without parentheses.');
      expect(() => prepare('[as]')).toThrow('Unexpected word: `as`.');
    });

    test('the numbers\' `op as` gives no answer for another type', () => {
      const vat = newVat();

      expect(evaluate(vat, '(5)."op as"("".class) ?? @none').string)
        .toBe('none');
      expect(evaluate(vat, '(5.0)."op as"((0.0).class) ?? @none').string)
        .toBe('none');
      expect(evaluate(vat, '(5)."op as"(@float) ?? @none').string)
        .toBe('none');
      expect(evaluate(vat, '(5)."op as"(intrinsics.Function) ?? @none').string)
        .toBe('none');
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
    ['1', '1.0', false],
    ['1.0', '1.0', true],
    ['nan', 'nan', true],
    ['-0.0', '0.0', false],
    ['"a"', '"a"', true],
    ['"1"', '1', false],
    ['null', 'undefined', false],
    ['[1, { a: nan }]', '[1, { a: nan }]', true],
    ['[1, "x"]', '[1, 2]', false],
    ['[1, [2]]', '[1, { a: 2 }]', false],
    ['[hole]', '[undefined]', false],
    ['[hole, 1]', '[hole, 1]', true],
    ['{ a: 1, b: 2 }', '{ b: 2, a: 1 }', true],
    ['stdout', 'stdout', true],
    ['stdout', 'stdout.iota', false],
    ['stdout.iota', 'stdout.iota', true],
    ['intrinsics.iota()', 'intrinsics.iota()', false],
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
      `Cannot call \`."${name}"()\` on a value of class \`Int\`.`);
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
    ['1.0', '1.0', true],
    ['nan', 'nan', false],
    ['nan', '1.0', false],
    ['-0.0', '0.0', true],
    ['infinity', 'infinity', true],
    ['"a"', '"a"', true],
    ['null', 'null', true],
    ['#0x[01]', '#0x[01]', true],
    ['#0x[h: 01]', '#0x[h: 02]', false],
    ['#0x[h: 01]', '#0x[g: 01]', false],
    ['[1, 2]', '[1, 2]', true],
    ['[1, 2]', '[1, 3]', false],
    ['[nan]', '[nan]', true],
    ['[-0.0]', '[0.0]', false],
    ['[1]', '[1, 2]', false],
    ['[]', '[]', true],
    ['[1, "x"]', '[2, 5]', false],
    ['{ a: [1] }', '{ a: [1.0] }', false],
    ['{ a: 1 }', '{ a: 1, b: 2 }', false],
    ['{ a: 1 }', '{ b: 1 }', false],
    ['#T@1(1)', '#U@1(1)', false],
    ['[hole, 1]', '[hole, 1]', true],
    ['[hole, 1]', '[0, 1]', false],
    ['{ a: 1, b: [2.0] }', '{ b: [2.0], a: 1 }', true],
    ['{ a: 1 }', '{ a: 2 }', false],
    ['#T@1(1)', '#T@1(1)', true],
    ['#T@1(1)', '#T@1(2)', false],
    ['#quant(m: nan)', '#quant(m: nan)', false],
    ['#quant(m: -0.0)', '#quant(m: 0.0)', true],
    ['#quant(m: 1)', '#quant(m: 2)', false],
    ['stderr', 'stderr', true],
    ['stdout.iota', 'stdout.iota', true],
    ['intrinsics.iota()', 'intrinsics.iota()', false],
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
    ['1', '1.0', 'Int', 'Float'],
    ['1.0', '1', 'Float', 'Int'],
    ['"1"', '1', 'String', 'Int'],
    ['null', 'undefined', 'Null', 'Undefined'],
    ['[1]', '{ a: 1 }', 'Array', 'Record'],
    ['stdout', 'stdout.iota', 'OutputStream', 'Iota'],
    ['@a', '"a"', 'Symbol', 'String']
  ])('`infix ==` and `infix !=` of %s and %s are errors', (a, b, first, second) => {
    const vat     = newVat();
    const message = `Cannot compare a value of class \`${first}\` with one`
      + ` of class \`${second}\`.`;

    expect(() => evaluate(vat, `intrinsics."infix =="(${a}, ${b})`))
      .toThrow(message);
    expect(() => evaluate(vat, `intrinsics."infix !="(${a}, ${b})`))
      .toThrow(message);
  });

  test.each([
    ['[1]', '{ a: 1 }',
      'Cannot compare a value of class `Array` with one of class `Record`.'],
    ['#quant(m: 1.0)', '#quant(s: 1.0)',
      'Cannot compare quants of different units: `m`, `s`.'],
    ['#quant(m: 1)', '#quant(m: 1.0)',
      'Cannot compare a value of class `Int` with one of class `Float`.']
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
    ['-0.0', '0.0', false, true, false, true],
    ['nan', 'nan', false, false, false, false],
    ['nan', '1.0', false, false, false, false],
    ['1.0', 'nan', false, false, false, false],
    ['"a"', '"b"', true, true, false, false],
    ['false', 'true', true, true, false, false],
    ['null', 'null', false, true, false, true],
    ['[1, 2]', '[1, 3]', true, true, false, false],
    ['[1, 2]', '[1, 2]', false, true, false, true],
    ['[2, 0]', '[1, 9]', false, false, true, true],
    ['[nan]', '[nan]', false, true, false, true],
    ['[-0.0]', '[0.0]', true, true, false, false],
    ['[1, nan]', '[2, nan]', true, true, false, false],
    ['[1, nan]', '[1, nan]', false, true, false, true],
    ['[nan, 1]', '[nan, 2]', true, true, false, false],
    ['[1]', '[1, 0]', true, true, false, false],
    ['[1, "x"]', '[2, 5]', true, true, false, false],
    ['[1]', '[1.0]', false, false, true, true],
    ['[hole, 1]', '[0, 1]', true, true, false, false],
    ['[hole, 2]', '[hole, 1]', false, false, true, true],
    ['{ a: 1, b: 2 }', '{ b: 3, a: 1 }', true, true, false, false],
    ['{ a: 1, b: nan }', '{ a: 0, b: 1.0 }', false, false, true, true],
    ['{ a: 1, b: nan }', '{ a: 1, b: 1.0 }', false, false, true, true],
    ['{ a: 9 }', '{ b: 0 }', true, true, false, false],
    ['#T@1(1)', '#T@1(2)', true, true, false, false],
    ['#T@1(2)', '#U@1(1)', true, true, false, false],
    ['#quant(m: 1.0)', '#quant(m: 2.0)', true, true, false, false],
    ['#quant(m: nan)', '#quant(m: 2.0)', false, false, false, false],
    ['#0x[g: 02]', '#0x[h: 01]', true, true, false, false],
    ['#0x[h: 01]', '#0x[h: 01 00]', true, true, false, false],
    ['intrinsics.iota()', 'intrinsics.iota()', true, true, false, false],
    ['stderr', 'stdout', true, true, false, false],
    ['stderr.iota', 'stdout.iota', true, true, false, false],
    ['stdout', 'stderr', false, false, true, true]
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
        .evaluateElseNull(envOf(vat)));
    const meth = /** @type {*} */ (
      prepare(`(${a})."op <=>"(${b})`)
        .evaluateElseNull(envOf(vat)));

    expect((func === null) ? null : func.string).toBe(want);
    expect((meth === null) ? null : meth.string).toBe(want);
    expect(evaluate(vat, `intrinsics."infix =="(${a}, ${b})`).value)
      .toBe(want === '==');
  });

  test('the quaternary compare produces `void` for an unordered pair', () => {
    const vat = newVat();

    expect(evaluate(vat, 'intrinsics."infix <=>"(nan, 1.0) ?? @unordered').string)
      .toBe('unordered');
    expect(evaluate(vat, 'intrinsics."infix <=>"(2.0, 1.0) ?? @unordered').string)
      .toBe('>');
    expect(evaluate(vat, '#quant(m: nan)."op <=>"(#quant(m: 1.0)) ?? @unordered').string)
      .toBe('unordered');
    expect(evaluate(vat, '[nan]."op <=>"([nan]) ?? @unordered').string)
      .toBe('==');
    expect(() => evaluate(vat, 'intrinsics."infix <=>"(nan, 1.0)')).toThrow(
      'produces `void`');
  });

  test.each(['<', '<=', '>', '>='])('`op %s` is not a method', (name) => {
    expect(() => evaluate(newVat(), `(1)."op ${name}"(2)`)).toThrow(
      `Cannot call \`."op ${name}"()\` on a value of class \`Int\`.`);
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
      'Cannot call `."op !="()` on a value of class `Int`.');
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

  test('the method `pickleFrom` is a method of two arguments', () => {
    const method = methodOf('pickleFrom');
    const result = /** @type {*} */ (method(new FabricSymbol('A@1'), ONE));

    expect(method).toBeInstanceOf(Function);
    expect(method.length).toBe(2);
    expect(result.typeName).toBe('pickle');
    expect(result.tag.string).toBe('A@1');
    expect(result.payload).toBe(ONE);
  });

  test('the method `pickleFrom` makes a pickle of its tag and payload', () => {
    const vat = newVat();

    expect(evaluate(vat, 'intrinsics.pickleFrom(@Abc@1, [1, 2])')
      .equals(evaluate(vat, '#Abc@1 [1, 2]'))).toBe(true);
    expect(evaluate(vat, 'intrinsics.pickleFrom(@a.b, null)').tag.string).toBe('a.b');
  });

  test('the method `pickleFrom` checks its arguments', () => {
    const vat = newVat();

    expect(() => evaluate(vat, 'intrinsics.pickleFrom(@Abc@1)')).toThrow(
      'Method `.pickleFrom()` takes 2 arguments; got 1.');
    expect(() => evaluate(vat, 'intrinsics.pickleFrom("Abc@1", 1)')).toThrow(
      'Pickle tag must be a `Symbol`; got a value of class `String`.');
  });

  test.each([
    ['intrinsics.quantFrom(@m, 1)', '#quant(m: 1)'],
    ['intrinsics.quantFrom(@m, 1.0)', '#quant(m: 1.0)'],
    ['intrinsics.quantFrom(@m, nan)', '#quant(m: nan)'],
    ['intrinsics.quantFrom(@m, -0.0)', '#quant(m: -0.0)'],
    ['intrinsics.quantFrom(@"a b", 3)', '#quant("a b": 3)'],
    ['intrinsics.quantFrom(@"", 3)', '#quant("": 3)'],
    ['intrinsics.hashFrom(@fid1, #0x[0102])', '#0x[fid1: 0102]'],
    ['intrinsics.hashFrom(@"a b", #0x[])', '#0x["a b":]'],
    ['intrinsics.hashFrom(@"", #0x[00])', '#0x["": 00]'],
    ['intrinsics.charFrom(97)', '#char("a")'],
    ['intrinsics.charFrom("a")', '#char("a")'],
    ['intrinsics.charFrom(@a)', '#char("a")'],
    ['intrinsics.charFrom("\\u{d800}")', '#char(0xd800)']
  ])('`%s` is what `%s` is', (call, literal) => {
    const vat = newVat();

    expect(evaluate(vat, call).equals(evaluate(vat, literal))).toBe(true);
  });

  test.each([
    ['intrinsics.quantFrom("m", 1)',
      'Quant unit must be a `Symbol`; got a value of class `String`.'],
    ['intrinsics.quantFrom(@m, "1")',
      'Quant value must be an `Int` or a `Float`; got a value of class '
      + '`String`.'],
    ['intrinsics.quantFrom(@m)', 'Method `.quantFrom()` takes 2 arguments; got 1.'],
    ['intrinsics.hashFrom("m", #0x[])',
      'Hash tag must be a `Symbol`; got a value of class `String`.'],
    ['intrinsics.hashFrom(@m, "ab")',
      'Hash payload must be a `Blob`; got a value of class `String`.'],
    ['intrinsics.hashFrom(@m)',
      'Method `.hashFrom()` takes 2 arguments; got 1.'],
    ['intrinsics.charFrom("ab")',
      'A `char` must be one code point; got a `string` of 2 code points.'],
    ['intrinsics.charFrom(-1)', 'Code point out of range: `-1`.'],
    ['intrinsics.charFrom(@ab)',
      'A `char` must be one code point; got a `symbol` of 2 code points.'],
    ['intrinsics.charFrom([97])',
      'Char content must be an `Int`, a `String`, or a `Symbol`; got a value '
      + 'of class `Array`.'],
    ['intrinsics.charFrom()', 'Method `.charFrom()` takes 1 argument; got 0.']
  ])('`%s` is an error', (call, message) => {
    expect(() => evaluate(newVat(), call)).toThrow(message);
  });

  test('a pickle with an expression in it is a call of the method `pickleFrom`', () => {
    const vat = newVat();

    expect(evaluate(vat, '#Abc@1([1][0])')
      .equals(evaluate(vat, 'intrinsics.pickleFrom(@Abc@1, [1][0])')))
      .toBe(true);
  });
  test('the method `message` is a method of two arguments and an optional third', () => {
    const method = methodOf('message');
    const result = /** @type {*} */ (
      method(new FabricSymbol('m'), evaluate(newVat(), '[1]')));

    expect(method).toBeInstanceOf(Function);
    expect(method.length).toBe(2);
    expect(BaseFabricValue.optArgsOf(
      /** @type {*} */ (FabricIntrinsics.INSTANCE)._model_message)).toBe(1);
    expect(result.typeName).toBe('message');
    expect(result.name.string).toBe('m');
    expect(result.keywords.size).toBe(0);
  });

  test('the method `message` makes a message of its parts', () => {
    const vat = newVat();

    expect(evaluate(vat, 'intrinsics.message(@m, [1], { k: 2 })')
      .equals(evaluate(vat, '#.m(1, k: 2)'))).toBe(true);
    expect(evaluate(vat, 'intrinsics.message(@m, [])')
      .equals(evaluate(vat, '#.m()'))).toBe(true);
  });

  test('the method `message` checks its arguments', () => {
    const vat = newVat();

    expect(() => evaluate(vat, 'intrinsics.message(@m)')).toThrow(
      'Method `.message()` takes 2 or 3 arguments; got 1.');
    expect(() => evaluate(vat, 'intrinsics.message("m", [])')).toThrow(
      'Message name must be a `Symbol`; got a value of class `String`.');
    expect(() => evaluate(vat, 'intrinsics.message(@m, {})')).toThrow(
      'Arguments must be an `Array`; got a value of class `Record`.');
    expect(() => evaluate(vat, 'intrinsics.message(@m, [], [])')).toThrow(
      'Keyword arguments must be a `Record`; got a value of class `Array`.');
    expect(() => evaluate(vat, 'intrinsics.message(@m, [1, hole * 2, 3])'))
      .toThrow('Arguments must not have holes; index 1 is a hole.');
  });

  test('the method `array` takes any number of arguments', () => {
    const method = methodOf('array');
    const result = /** @type {*} */ (method([ONE, TWO, ONE]));

    expect(BaseFabricValue.isVariadic(
      /** @type {*} */ (FabricIntrinsics.INSTANCE)._model_array)).toBe(true);
    expect(result.typeName).toBe('array');
    expect(result.length).toBe(3);
    expect(result.size).toBe(3);
    expect(/** @type {*} */ (method([])).length).toBe(0);
  });

  test('the method `array` makes a dense array of its arguments, in order', () => {
    const vat = newVat();

    expect(evaluate(vat, 'intrinsics.array(1, "a", @b, [2])')
      .equals(evaluate(vat, '[1, "a", @b, [2]]'))).toBe(true);
    expect(evaluate(vat, 'intrinsics.array(...[1, 2], 3, ...[])')
      .equals(evaluate(vat, '[1, 2, 3]'))).toBe(true);
    expect(evaluate(vat, 'intrinsics.array()').length).toBe(0);
    expect(() => evaluate(vat, 'intrinsics.array(...[1, hole])')).toThrow(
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
      .equals(evaluate(vat, '[hole * 3]'))).toBe(true);
    expect(evaluate(vat, 'intrinsics.emptyArray(4294967295)').length)
      .toBe(4294967295);
  });

  test('the method `emptyArray` checks its argument', () => {
    const vat = newVat();

    expect(() => evaluate(vat, 'intrinsics.emptyArray("3")')).toThrow(
      'Argument 1 of `.emptyArray()` must be an `Int`; got a value of class `String`.');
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
    expect(/** @type {*} */ (methodOf('record')([])).size).toBe(0);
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
      'Argument 1 of `.record()` must be a `Symbol` or a `String`; got a'
        + ' value of class `Int`.');
  });

  describe('the instance-test method `infix instanceof`', () => {
    const instanceOf = methodOf('infix instanceof');

    test('asks the class, for any value', () => {
      expect(instanceOf(ONE, INT_CLASS)).toBe(FabricBoolean.TRUE);
      expect(instanceOf(ONE, FabricClass.VALUE)).toBe(FabricBoolean.TRUE);
      expect(instanceOf(ONE, FabricClass.OBJECT)).toBe(FabricBoolean.FALSE);
      expect(instanceOf(new FabricFloat(1), INT_CLASS))
        .toBe(FabricBoolean.FALSE);
      expect(instanceOf(INT_CLASS, FabricClass.CLASS)).toBe(FabricBoolean.TRUE);
    });

    test('sends `op instanceof from` to a forwarder, which forwards it', () => {
      /** @type {Array<*>} */
      const calls     = [];
      const forwarder = forwarderOf(calls, () => FabricBoolean.TRUE);

      expect(instanceOf(ONE, forwarder)).toBe(FabricBoolean.TRUE);
      expect(calls).toStrictEqual([['op instanceof from', [ONE], 0]]);
    });

    test('the right-hand side must answer `op instanceof from`', () => {
      expect(() => instanceOf(ONE, TWO)).toThrow(
        'Cannot use `instanceof` with a value of class `Int`: it is not a'
          + ' class.');
    });

    test('the operator `instanceof` is a call of it, a comparison operator', () => {
      const vat = newVat();

      expect(evaluate(vat, '1 instanceof (0).class').value).toBe(true);
      expect(evaluate(vat, '"a" instanceof (0).class').value).toBe(false);
      expect(evaluate(vat, '(1 instanceof (0).class) && true').value)
        .toBe(true);
      expect(evaluate(vat, '1 instanceof (0).class && true').value)
        .toBe(true);
      expect(evaluate(vat, '(4.0 as (0).class) instanceof (0).class').value)
        .toBe(true);
      expect(() => prepare('x instanceof y == true'))
        .toThrow('Cannot chain comparison operators.');
      expect(() => prepare('x instanceof y instanceof z'))
        .toThrow('Cannot chain comparison operators.');
      expect(() => prepare('x instanceof y as z')).toThrow(
        'Cannot mix `instanceof` with `as` without parentheses.');
      expect(() => prepare('!x instanceof y'))
        .toThrow('Cannot mix `!` with `instanceof` without parentheses.');
      expect(() => prepare('-x instanceof y'))
        .toThrow('Cannot mix `-` with `instanceof` without parentheses.');
      expect(() => prepare('[instanceof]'))
        .toThrow('Unexpected word: `instanceof`.');
    });
  });

  describe('the method `interpolate`', () => {
    /**
     * Evaluates an expression to a JS string, the value of a `string`.
     *
     * @param {string} text The expression.
     * @returns {string} The string.
     */
    const textOf = (text) =>
      /** @type {FabricString} */ (evaluate(newVat(), text)).value;

    test('takes any number of arguments', () => {
      expect(BaseFabricValue.isVariadic(/** @type {*} */
        (FabricIntrinsics.INSTANCE)._model_interpolate)).toBe(true);
    });

    test('joins the pieces with the holes\' renderings', () => {
      expect(textOf('intrinsics.interpolate(["a", "b", "c"],'
        + ' { value: "x" }, { value: [1, @y] })')).toBe('axb[1,@y]c');
      expect(textOf('intrinsics.interpolate([""])')).toBe('');
      expect(textOf('intrinsics.interpolate(["<", ">"], {})')).toBe('<>');
    });

    test('applies the widths, by display columns', () => {
      expect(textOf('`${"ab", minWidth: 4}|`')).toBe('ab  |');
      expect(textOf('`${"abc", maxWidth: 2}|`')).toBe('ab|');
      expect(textOf('`${"\u{4e00}\u{4e00}", maxWidth: 3}|`'))
        .toBe('\u{4e00}|');
      expect(textOf('`${"\u{4e00}", minWidth: 3}|`')).toBe('\u{4e00} |');
    });

    test('renders a hole with no value, which asked for that, as nothing', () => {
      expect(textOf('`[${?void}]`')).toBe('[]');
      expect(() => evaluate(newVat(), '`[${void}]`')).toThrow(
        'Cannot use an expression which produces `void` as a method'
          + ' argument.');
    });

    test('rejects a keyword or a width it does not take', () => {
      const vat = newVat();

      expect(() => evaluate(vat, '`${1, foo: 1}`')).toThrow(
        'Template hole 1: a hole without a directive takes no keyword argument'
          + ' `foo`.');
      expect(() => evaluate(vat, '`${1, minWidth: -1}`')).toThrow(
        'Keyword argument `minWidth` must not be negative; got `-1`.');
      expect(() => evaluate(vat, '`${1, maxWidth: 1, minWidth: 2}`')).toThrow(
        'Template hole 1: keyword argument `maxWidth` must not be less than'
          + ' `minWidth` (`2`); got `1`.');
    });

    test('renders by a hole\'s directive', () => {
      expect(textOf('`$quote{"a\\"b"}`')).toBe('"a\\"b"');
      expect(textOf('`$fval1{[1, "x"]}|$json{[1.5]}|$debug{"s"}|${"s"}`'))
        .toBe('[1,"x"]|[1.5]|"s"|s');
      expect(textOf('`$fval1{[1], layout: @indented}`')).toBe('[\n  1\n]');
      expect(textOf('`$fval1{1, prefixed: true, minWidth: 9}|`'))
        .toBe('fval1:1  |');
      expect(textOf('intrinsics.interpolate(["", ""],'
        + ' { value: "x", name: @quote })')).toBe('"x"');
    });

    test('rejects an unknown directive, or a keyword or value it does not take', () => {
      const vat = newVat();

      expect(() => evaluate(vat, '`$nope{1}`')).toThrow(
        'Template hole 1: unknown directive `nope`.');
      expect(() => evaluate(vat, '`$quote{1}`')).toThrow(
        'Template hole 1: directive `quote` needs a `String` or a `Char`; got a value of'
          + ' class `Int`.');
      expect(() => evaluate(vat, '`$quote{"x", layout: @compact}`')).toThrow(
        'Template hole 1: directive `quote` takes no keyword argument'
          + ' `layout`.');
      expect(() => evaluate(vat, '`$fval1{1, incrementalWrites: true}`'))
        .toThrow('Template hole 1: directive `fval1` takes no keyword argument'
          + ' `incrementalWrites`.');
      expect(() => evaluate(vat, '`$json{1}`')).toThrow(
        'Cannot write a value of class `Int` as JSON.');
    });

    test('renders an array element by element, with `array`', () => {
      const seps = '{ lastSep: ", or ", pairSep: " or ", sep: ", " }';

      expect(textOf(`\`\${[], array: ${seps}}|\``)).toBe('|');
      expect(textOf(`\`\${["a"], array: ${seps}}\``)).toBe('a');
      expect(textOf(`\`\${["a", "b"], array: ${seps}}\``)).toBe('a or b');
      expect(textOf(`\`\${["a", "b", "c"], array: ${seps}}\``))
        .toBe('a, b, or c');
      expect(textOf('`${["a", "b"], array: { lastSep: "&", sep: "," }}`'))
        .toBe('a&b');
      expect(textOf('`${["a", "b", "c"], array: { sep: "," }}`'))
        .toBe('a,b,c');
      expect(textOf('`${[1, "x"], array: { close: ")", open: "(", sep: "," }}`'))
        .toBe('(1,x)');
      expect(textOf('`${[], array: { close: ")", open: "(", sep: "," }}`'))
        .toBe('()');
      expect(textOf(
        '`${[], array: { close: ")", empty: "-", open: "(", sep: "," }}`'))
        .toBe('-');
      expect(textOf('`$quote{["a", "b"], array: { sep: " " }}`'))
        .toBe('"a" "b"');
      expect(textOf(
        '`$quote{[1, 2], array: { map: fn (i, x) => `${i}${x}`, sep: " " }}`'))
        .toBe('"01" "12"');
      expect(textOf('`${["ab", "cd"], array: { sep: "," }, maxWidth: 4}|`'))
        .toBe('ab,c|');
      expect(textOf('`[${?void, array: { sep: "," }}]`')).toBe('[]');
    });

    test('rejects an `array` which is not as it must be', () => {
      const vat  = newVat();
      const must = 'Keyword argument `array` must be a record of how to'
        + ' render an array: ';

      expect(() => evaluate(vat, '`${1, array: { sep: "," }}`')).toThrow(
        'Template hole 1: keyword `array` needs an `Array`; got a value of'
          + ' class `Int`.');
      expect(() => evaluate(vat, '`${[1, hole], array: { sep: "," }}`'))
        .toThrow('Template hole 1: keyword `array` needs an `array` with no'
          + ' holes; index 1 is a hole.');
      expect(() => evaluate(vat,
        '`${[1], array: { map: fn (-, -) => ?void, sep: "," }}`')).toThrow(
        'Template hole 1: keyword `array`\'s `map` must give a value; got'
          + ' `void` for index 0.');
      expect(() => evaluate(vat, '`${[1], array: 1}`')).toThrow(
        'Keyword argument `array` must be a `Record`; got a value of class'
          + ' `Int`.');
      expect(() => evaluate(vat, '`${[1], array: {}}`'))
        .toThrow(`${must}It has no \`sep\`.`);
      expect(() => evaluate(vat, '`${[1], array: { open: 1, sep: "," }}`'))
        .toThrow(`${must}Its \`open\` must be a \`String\`; got a value of`
          + ' class `Int`.');
      expect(() => evaluate(vat, '`${[1], array: { map: 1, sep: "," }}`'))
        .toThrow(`${must}Its \`map\` must be callable; got a value of class`
          + ' `Int`.');
      expect(() => evaluate(vat, '`${[1], array: { x: 1, sep: "," }}`'))
        .toThrow(`${must}It has an unknown key, \`x\`.`);
    });

    test('rejects text longer than a string may be, before making it', () => {
      const vat = newVat();

      StringUtil._testing_withMaxLength(10, () => {
        expect(textOf('`${"abc", minWidth: 8}|`')).toBe('abc     |');
        expect(() => evaluate(vat, '`${"abc", minWidth: 11}`')).toThrow(
          'Text too long: more than 10 UTF-16 code units.');
        expect(() => evaluate(vat, '`abcdef${"ghijk"}`')).toThrow(
          'Text too long: more than 10 UTF-16 code units.');
        expect(() => evaluate(vat,
          '`${["abcd", "efgh"], array: { sep: "...." }}`')).toThrow(
          'Text too long: more than 10 UTF-16 code units.');
        expect(() => evaluate(vat,
          '`${["abcd", "efgh"], array: { close: "..", sep: "," }}`')).toThrow(
          'Text too long: more than 10 UTF-16 code units.');
      });
    });

    test('cooks the pieces by a string\'s backslash escapes', () => {
      expect(textOf('intrinsics.interpolate(["a\\\\nb\\\\u{41}", "\\\\\\\\"],'
        + ' { value: 1 })')).toBe('a\nbA1\\');
      expect(textOf('`a\\n${1}\\t`')).toBe('a\n1\t');
    });

    test('rejects pieces and holes no template makes', () => {
      const vat = newVat();

      expect(() => evaluate(vat, 'intrinsics.interpolate(["a\\\\q"])'))
        .toThrow('Template piece 0 has an invalid escape: Invalid escape:'
          + ' `\\q`.');
      expect(() => evaluate(vat,
        'intrinsics.interpolate(["", "a\\\\"], { value: 1 })'))
        .toThrow('Template piece 1 has an invalid escape: A `\\` ends it.');

      expect(() => evaluate(vat, 'intrinsics.interpolate(["a"], {})'))
        .toThrow('Method `.interpolate()` needs one more piece than holes;'
          + ' got 1 and 1.');
      expect(() => evaluate(vat, 'intrinsics.interpolate([1])')).toThrow(
        'Argument 1 of `.interpolate()` must be an array of `string`s; got'
          + ' a value of class `Int` at index 0.');
      expect(() => evaluate(vat, 'intrinsics.interpolate(["", ""], 1)'))
        .toThrow('Argument 2 of `.interpolate()` must be a `Record`; got a'
          + ' value of class `Int`.');
    });
  });
});
