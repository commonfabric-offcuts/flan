import { Fval1Parser } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricBlob, FabricBoolean, FabricClass,
  FabricFloat, FabricFunction, FabricHash, FabricInt, FabricNull,
  FabricPickle, FabricQuant, FabricRecord, FabricString, FabricSymbol,
  FabricUndefined
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { Fid1 } from '@this/hash-fid1';
import { Sha256 } from '@this/sha256';
import { FabricDataFormats } from '@this/std-builtins';
import { withSpanText } from 'flan-tester/unit/spanText.js';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Parses the text of an expression, from a source named `test`, and prepares
 * it for evaluation; a runtime error from it says, in its message, what text
 * its span covers (see `withSpanText()`).
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression, as `withSpanText()` wraps it.
 */
const prepare = (text) => withSpanText(text,
  coreVat.prepareExpression(FlanParser.parseExpression(text, 'test')));

const env = (value) => coreVat.globalEnvironment.with('value', value);

const int    = (n) => new FabricInt(BigInt(n));
const str    = (s) => new FabricString(s);
const sym    = (s) => new FabricSymbol(s);
const parse  = (text) => Fval1Parser.parseOne(text);
const sample = () => parse('[1, "two", 3.0, true, #char("c"), null, undefined, [hole], {}, #0x[01], @sym, #T@1(1), #base64 [h: AA], #quant(u: 1), #.m(1, k: 2)]');

beforeAll(async () => {
  BaseFabricValue.registerHashAlgorithm(Fid1);
  await Sha256.init();
});

describe('BaseFabricValue', () => {
  test('is abstract', () => {
    expect(() => new BaseFabricValue()).toThrow(FlanArgError);
  });

  test('has all seventeen types', () => {
    expect(BaseFabricValue.typeNames).toStrictEqual([
      'array', 'blob', 'boolean', 'char', 'float', 'hash', 'int', 'iota',
      'message', 'null', 'object', 'pickle', 'quant', 'record', 'string',
      'symbol', 'undefined'
    ]);
    expect(BaseFabricValue.classForTypeName('string')).toBe(FabricString);
    expect(() => BaseFabricValue.classForTypeName('florp')).toThrow(FlanArgError);
  });

  test('every value has the model method `get class` and a `typeName`', () => {
    const items = sample().items();

    while (items.next()) {
      const value = items.element;

      expect(value).toBeInstanceOf(BaseFabricValue);
      expect(value)
        .toBeInstanceOf(BaseFabricValue.classForTypeName(value.typeName));
      expect(value['_model_get class']()).toBeInstanceOf(FabricClass);
      expect(value['_model_get class']().classNameString)
        .toBe(value.className);
      expect(Object.isFrozen(value)).toBe(true);
    }
  });

  test('`displayWidth` on a string counts cells, not code points', () => {
    const widthOf = (text) => str(text).displayWidth;

    expect(widthOf('ab')).toBe(2);
    expect(widthOf('\u{6f22}\u{5b57}')).toBe(4);
    expect(widthOf('\u{e9}')).toBe(1);
    expect(widthOf('e\u{301}')).toBe(1);
    expect(widthOf('\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}')).toBe(2);
    expect(widthOf('\u{200d}')).toBe(0);
    expect(widthOf('a\nb')).toBe(2);
    expect(str('\u{6f22}')['_model_get displayWidth']().value).toBe(2n);
  });

  test('unsupported model getters throw runtime errors', () => {
    /** @type {Array<[BaseFabricValue, Array<string>]>} */
    const cases = [
      [int(1),   ['blob', 'displayWidth', 'length', 'payload', 'size', 'string', 'tag', 'value']],
      [str('x'), ['blob', 'payload', 'string', 'tag', 'value']],
      [parse('{}'),             ['blob', 'displayWidth', 'length', 'payload', 'string', 'tag']],
      [parse('[]'),             ['blob', 'displayWidth', 'payload', 'string', 'tag']],
      [parse('#T@1(1)'),   ['blob', 'displayWidth', 'length', 'size', 'string']],
      [parse('#base64 [h: AA]'),    ['displayWidth', 'length', 'payload', 'size', 'string']],
      [parse('#quant(u: 1)'),   ['blob', 'displayWidth', 'length', 'payload', 'size', 'string', 'tag']],
      [parse('@s'),             ['blob', 'displayWidth', 'length', 'payload', 'size', 'tag']],
      [FabricNull.INSTANCE,     ['blob', 'displayWidth', 'length', 'payload', 'size', 'string', 'tag', 'value']]
    ];

    for (const [value, names] of cases) {
      for (const name of names) {
        expect(() => prepare(`value.${name}`).evaluate(env(value)))
          .toThrow(`Cannot get \`.${name}\` of a value of class \`${value.className}\`.`);
      }
    }
  });

  test('every `get` method a class defines is reachable as that getter call', () => {
    // Derived from the classes, not from a list: whatever members named
    // `_model_get <name>` a value's class (or its ancestors) define, `.name`
    // reaches, and so does the method call `."get <name>"()`.
    const samples = [
      int(1), str('x'), parse('{ a: 1 }'), parse('[1]'), parse('#T@1(1)'),
      parse('#base64 [h: AA]'), parse('#quant(u: 1)'), parse('#0x[00]'),
      parse('@s'), parse('2.5'), parse('#.m(1, k: 2)'),
      parse('true'), FabricNull.INSTANCE, parse('undefined'),
      /** @type {BaseFabricValue} */ (FabricDataFormats.forNameElseNull('json'))
    ];

    for (const value of samples) {
      const names = new Set();
      let proto = Object.getPrototypeOf(value);
      for (; proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
        for (const name of Object.getOwnPropertyNames(proto)) {
          if (name.startsWith('_model_get ')) {
            names.add(name.slice('_model_get '.length));
          }
        }
      }

      expect(names.has('class')).toBe(true);
      for (const name of names) {
        const result = prepare(`value.${name}`).evaluate(env(value));
        const called =
          prepare(`value."get ${name}"()`).evaluate(env(value));
        expect(result).toBeInstanceOf(BaseFabricValue);
        expect(result.equals(value[`_model_get ${name}`]())).toBe(true);
        expect(called.equals(result)).toBe(true);
      }
    }
  });

  test('host-object members are not getters', () => {
    const value = parse('[1]');

    for (const name of ['constructor', 'toString', 'hasOwnProperty', 'valueOf', 'length', 'elements', '__proto__', '_impl_typeName']) {
      if (name === 'length') {
        continue; // An array does have `.length`.
      }
      expect(() => prepare(`value.${name}`).evaluate(env(value)))
        .toThrow(`Cannot get \`.${name}\` of a value of class \`Array\`.`);
    }
    for (const name of ['constructor', 'toString', 'hasOwnProperty', 'get', 'equals', 'bracket']) {
      expect(() => prepare(`value.${name}()`).evaluate(env(value)))
        .toThrow(`Cannot call \`.${name}()\` on a value of class \`Array\`.`);
    }
  });

  test('the base class defines only the model members every value has', () => {
    const modelNames = Object.getOwnPropertyNames(BaseFabricValue.prototype)
      .filter((n) => n.startsWith('_model_'))
      .sort();
    expect(modelNames).toStrictEqual([
      '_model_get class', '_model_hash', '_model_op :<=>:',
      '_model_op :==:', '_model_op <=>', '_model_op ==', '_model_op as'
    ]);
  });

  test('`op as` and a class\'s `op as from` are defaults, giving no answer', () => {
    const defaultAs = /** @type {*} */ (BaseFabricValue.prototype)['_model_op as'];
    const asFrom    = /** @type {*} */ (FabricClass.prototype)['_model_op as from'];
    const intAs     = /** @type {*} */ (new FabricInt(1n))['_model_op as'];

    expect(BaseFabricValue.isDefaultMethod(defaultAs)).toBe(true);
    expect(BaseFabricValue.isDefaultMethod(asFrom)).toBe(true);
    expect(BaseFabricValue.isDefaultMethod(intAs)).toBe(false);
    expect(defaultAs.call(FabricBoolean.TRUE, FabricClass.ANY)).toBeNull();
    expect(asFrom.call(FabricClass.ANY, FabricBoolean.TRUE)).toBeNull();
  });

  test('the method `op :==:` returns what `equals()` does, as a `boolean`', () => {
    const pairs = [
      ['1', '1', true], ['1', '2', false], ['nan', 'nan', true],
      ['-0.0', '0.0', false], ['1.0', '1.0', true], ['"a"', '"a"', true],
      ['[1, { a: nan }]', '[1, { a: nan }]', true],
      ['[1, "x"]', '[1, 2]', false], ['[hole]', '[undefined]', false],
      ['{ a: 1, b: 2 }', '{ b: 2, a: 1 }', true], ['@a', '@b', false]
    ];

    for (const [one, two, expected] of pairs) {
      const a      = parse(one);
      const b      = parse(two);
      const result = a['_model_op :==:'](b);

      expect(result).toBe(expected ? FabricBoolean.TRUE : FabricBoolean.FALSE);
      expect(a.equals(b)).toBe(expected);
    }
  });

  test('the method `op :==:` takes one argument, a value of any type', () => {
    expect(int(1)['_model_op :==:']).toHaveLength(1);
    expect(int(1)['_model_op :==:'](str('x'))).toBe(FabricBoolean.FALSE);
    expect(int(1)['_model_op :==:'](new FabricFloat(1)))
      .toBe(FabricBoolean.FALSE);
    expect(() => int(1)['_model_op :==:'](/** @type {*} */ (1n))).toThrow(
      FlanArgError);
  });

  test('the method `op ==` returns what `op :==:` does for the types with no parts but `float`', () => {
    const pairs = [
      ['null', 'null', true], ['undefined', 'undefined', true],
      ['true', 'true', true], ['true', 'false', false],
      ['1', '1', true], ['1', '2', false], ['"a"', '"a"', true],
      ['"a"', '"b"', false], ['1.0', '1.0', true], ['1.0', '2.0', false],
      ['@a', '@a', true], ['@a', '@b', false],
      ['#0x[01 02]', '#0x[01 02]', true], ['#0x[01 02]', '#0x[01]', false]
    ];

    for (const [one, two, expected] of pairs) {
      const a = parse(one);
      const b = parse(two);

      expect(a.equals(b)).toBe(expected);
      expect(a['_model_op =='](b)).toBe(
        expected ? FabricBoolean.TRUE : FabricBoolean.FALSE);
      expect(a.compareIntraType(b) === 0).toBe(expected);
    }
  });

  test('a `hash` is equal by `op ==` as its tag and payload are, with no error', () => {
    const one   = parse('#0x[sha256: 01 02]');
    const same  = parse('#0x[sha256: 01 02]');
    const other = parse('#0x[sha256: 01 03]');
    const fid   = parse('#0x[fid1: 01 02]');

    expect(one.compareIntraType(same)).toBe(0);
    expect(one.compareIntraType(other)).toBe(-1);
    expect(one.compareIntraType(fid)).toBe(1);
    expect(fid.compareIntraType(one)).toBe(-1);
    expect(one['_model_op =='](fid)).toBe(FabricBoolean.FALSE);
    expect(one.equals(fid)).toBe(false);
  });

  test('a `float` is equal by `op ==` as IEEE 754 has it', () => {
    const nan      = new FabricFloat(NaN);
    const zero     = new FabricFloat(0);
    const negative = new FabricFloat(-0);

    expect(nan['_model_op =='](nan)).toBe(FabricBoolean.FALSE);
    expect(nan['_model_op =='](new FabricFloat(NaN))).toBe(FabricBoolean.FALSE);
    expect(nan['_model_op =='](zero)).toBe(FabricBoolean.FALSE);
    expect(zero['_model_op =='](nan)).toBe(FabricBoolean.FALSE);
    expect(negative['_model_op =='](zero)).toBe(FabricBoolean.TRUE);
    expect(zero['_model_op =='](negative)).toBe(FabricBoolean.TRUE);
    expect(zero['_model_op =='](zero)).toBe(FabricBoolean.TRUE);
    expect(nan.compareIntraType(nan)).toBeNaN();

    // The other rule, for comparison.
    expect(nan.equals(nan)).toBe(true);
    expect(negative.equals(zero)).toBe(false);
  });

  test('a `quant` is equal by `op ==` as its number is by `op ==`, given one unit', () => {
    const quant = (text) => parse(`#quant(${text})`);
    const rows  = [
      // [one, two, `equals()`, `op ==`]
      ['m: nan', 'm: nan', true, false],
      ['m: -0.0', 'm: 0.0', false, true],
      ['m: 0.0', 'm: 0.0', true, true],
      ['m: 1.5', 'm: 1.5', true, true],
      ['m: 1.5', 'm: 2.5', false, false],
      ['m: 1', 'm: 1', true, true],
      ['m: 1', 'm: 2', false, false]
    ];

    for (const [one, two, equal, intra] of rows) {
      const a = quant(one);
      const b = quant(two);

      expect(a.equals(b)).toBe(equal);
      expect(a.compareIntraType(b) === 0).toBe(intra);
      expect(b.compareIntraType(a) === 0).toBe(intra);
    }

    // One and the same value is compared like any two.
    const nan = quant('m: nan');

    expect(nan.compareIntraType(nan)).toBeNaN();
    expect(nan['_model_op =='](nan)).toBe(FabricBoolean.FALSE);
    expect(nan.equals(nan)).toBe(true);
    expect(() => quant('m: 1.0').compareIntraType(new FabricFloat(1))).toThrow(
      'Cannot compare a value of class `Quant` with one of class `Float`.');
  });

  test('two `quant`s of different units, or of an `int` and a `float`, cannot be compared by `op ==`', () => {
    const quant = (text) => parse(`#quant(${text})`);

    for (const [one, two] of [['m: 1.0', 's: 1.0'], ['m: nan', 's: nan'], ['m: 1', 's: 2']]) {
      expect(() => quant(one).compareIntraType(quant(two))).toThrow(
        'Cannot compare quants of different units: `m`, `s`.');
      expect(() => quant(two).compareIntraType(quant(one))).toThrow(
        'Cannot compare quants of different units: `s`, `m`.');
      expect(quant(one).equals(quant(two))).toBe(false);
    }

    expect(() => quant('m: 1').compareIntraType(quant('m: 1.0'))).toThrow(
      'Cannot compare a value of class `Int` with one of class `Float`.');
    expect(() => quant('m: nan').compareIntraType(quant('m: 1'))).toThrow(
      'Cannot compare a value of class `Float` with one of class `Int`.');
    // The unit is checked first.
    expect(() => quant('m: 1').compareIntraType(quant('s: 1.0'))).toThrow(
      'Cannot compare quants of different units: `m`, `s`.');
  });

  test('the method `op ==` takes one argument, of the receiver\'s type', () => {
    const message =
      'Cannot compare a value of class `Int` with one of class `String`.';

    expect(int(1)['_model_op ==']).toHaveLength(1);
    expect(() => int(1)['_model_op =='](str('x'))).toThrow(message);
    expect(() => int(1)['_model_op =='](str('x')))
      .toThrow(FlanRuntimeError);
    expect(() => int(1).compareIntraType(new FabricFloat(1))).toThrow(
      'Cannot compare a value of class `Int` with one of class `Float`.');
    expect(() => new FabricFloat(1).compareIntraType(int(1))).toThrow(
      'Cannot compare a value of class `Float` with one of class `Int`.');
    expect(() => int(1)['_model_op =='](/** @type {*} */ (1n))).toThrow(
      FlanArgError);
  });

  test('there is no method `op !=`', () => {
    const value = /** @type {*} */ (int(1));

    expect(value['_model_op !=']).toBeUndefined();
    expect(value.notEqualsIntraType).toBeUndefined();
  });

  describe('a value with parts compares each pair of them by the left one\'s method `op :==:`', () => {
    /** @type {Array<Array<BaseFabricValue>>} */
    let calls = [];

    /** Integer whose method records its calls. */
    class RecorderInt extends FabricInt {
      /** @override */
      ['_model_op :==:'](other) {
        calls.push([this, other]);
        return super['_model_op :==:'](other);
      }
    }

    /** Symbol whose method records its calls. */
    class RecorderSymbol extends FabricSymbol {
      /** @override */
      ['_model_op :==:'](other) {
        calls.push([this, other]);
        return super['_model_op :==:'](other);
      }
    }

    /** Integer whose method finds it equal to any integer. */
    class AgreeableInt extends FabricInt {
      /** @override */
      ['_model_op :==:'](other_unused) {
        return FabricBoolean.TRUE;
      }
    }

    const BLOB = new FabricBlob(new Uint8Array([1]));

    /**
     * Makes an array with a hole on each side of its one element.
     *
     * @param {BaseFabricValue} part The element.
     * @returns {FabricArray} The array.
     */
    const holey = (part) => {
      const elements = [];

      elements[1]     = part;
      elements.length = 3;

      return new FabricArray(elements);
    };

    beforeEach(() => {
      calls = [];
    });

    test.each`
      label                    | make
      ${'an array'}            | ${(part) => new FabricArray([int(0), part])}
      ${'an array with holes'} | ${(part) => holey(part)}
      ${'a record'}            | ${(part) => new FabricRecord([['a', int(0)], ['b', part]])}
      ${'a pickle'}            | ${(part) => new FabricPickle(sym('T@1'), part)}
      ${'a quant'}             | ${(part) => new FabricQuant(sym('u'), part)}
      ${'containers in turn'}  | ${(part) => new FabricArray([new FabricRecord([['a', new FabricPickle(sym('T@1'), part)]])])}
    `('$label calls the method of its own part, with the other\'s', ({ make }) => {
      const mine   = new RecorderInt(1n);
      const theirs = int(1);
      const differ = int(2);

      expect(make(mine).equals(make(theirs))).toBe(true);
      expect(calls).toStrictEqual([[mine, theirs]]);
      expect(calls[0][0]).toBe(mine);
      expect(calls[0][1]).toBe(theirs);

      expect(make(mine).equals(make(differ))).toBe(false);
      expect(calls).toHaveLength(2);
      expect(calls[1][1]).toBe(differ);

      // The other way round, the method called is the other's own.
      expect(make(theirs).equals(make(mine))).toBe(true);
      expect(calls).toHaveLength(2);

      // Through the method and through `equals()` alike.
      expect(make(mine)['_model_op :==:'](make(theirs)))
        .toBe(FabricBoolean.TRUE);
      expect(calls).toHaveLength(3);
    });

    test.each`
      label            | make
      ${'a pickle'}    | ${(tag) => new FabricPickle(tag, int(1))}
      ${'a quant'}     | ${(tag) => new FabricQuant(tag, int(1))}
      ${'a hash'}      | ${(tag) => new FabricHash(tag, BLOB)}
    `('$label calls the method of its own tag or unit', ({ make }) => {
      const mine   = new RecorderSymbol('t');
      const theirs = sym('t');

      expect(make(mine).equals(make(theirs))).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).toBe(mine);
      expect(calls[0][1]).toBe(theirs);
      expect(make(mine).equals(make(sym('u')))).toBe(false);
      expect(calls).toHaveLength(2);
    });

    test('does not call the method for a part of another type', () => {
      const mine = new RecorderInt(1n);

      expect(new FabricArray([mine]).equals(new FabricArray([str('1')])))
        .toBe(false);
      expect(new FabricArray([mine])
        .equals(new FabricArray([new FabricFloat(1)]))).toBe(false);
      expect(new FabricQuant(sym('u'), mine)
        .equals(new FabricQuant(sym('u'), new FabricFloat(1)))).toBe(false);
      expect(calls).toStrictEqual([]);
    });

    test('takes the method\'s result as the part\'s', () => {
      const agreeable = new AgreeableInt(1n);

      expect(new FabricArray([agreeable]).equals(new FabricArray([int(2)])))
        .toBe(true);
      expect(new FabricArray([int(2)]).equals(new FabricArray([agreeable])))
        .toBe(false);
      expect(new FabricRecord([['a', agreeable]])
        .equals(new FabricRecord([['a', int(2)]]))).toBe(true);
      expect(agreeable.equals(int(2))).toBe(true);
      expect(agreeable.equals(str('2'))).toBe(false);
    });
  });

  test('every model member is a method', () => {
    const samples = [
      int(1), str('x'), parse('{ a: 1 }'), parse('[1]'), parse('#T@1(1)'),
      parse('#base64 [h: AA]'), parse('#quant(u: 1)'), parse('#0x[00]'),
      parse('@s'), parse('#.m(1, k: 2)'),
      /** @type {BaseFabricValue} */ (FabricDataFormats.forNameElseNull('json'))
    ];

    for (const value of samples) {
      let proto = Object.getPrototypeOf(value);
      for (; proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
        for (const name of Object.getOwnPropertyNames(proto)) {
          if (name.startsWith('_model_')) {
            const desc = Object.getOwnPropertyDescriptor(proto, name);
            expect(typeof desc.value).toBe('function');
          }
        }
      }
    }
  });

  test('bracket access checks the key\'s class', () => {
    expect('_model_op []' in int(1)).toBe(false);
    expect(() => prepare('value[0]').evaluate(env(int(1)))).toThrow(FlanRuntimeError);
    expect(() => parse('{ 1: "x" }')['_model_op []'](int(1))).toThrow(FlanRuntimeError);
    expect(() => parse('[1]')['_model_op []'](str('0'))).toThrow(FlanRuntimeError);
    expect(() => parse('"ab"')['_model_op []'](str('0'))).toThrow(FlanRuntimeError);
    expect(() => parse('#0x[00]')['_model_op []'](str('0'))).toThrow(FlanRuntimeError);
    expect(() => parse('[1]')['_model_op []'](0n)).toThrow(FlanArgError);
  });

  test('bracket access gives `null` (for `void`) where there is nothing', () => {
    expect(parse('[1]')['_model_op []'](int(1))).toBeNull();
    expect(parse('[1]')['_model_op []'](int(-1))).toBeNull();
    expect(parse('[hole]')['_model_op []'](int(0))).toBeNull();
    expect(parse('{ a: 1 }')['_model_op []'](str('b'))).toBeNull();
    expect(parse('{ a: 1 }')['_model_op []'](str('a')).value).toBe(1n);
    expect(parse('#0x[00ff]')['_model_op []'](int(1)).value).toBe(255n);
  });

  test('equality is structural and type-strict', () => {
    expect(parse('[1, { a: [hole, 2.0] }]').equals(parse('[1, { a: [hole, 2.0] }]'))).toBe(true);
    expect(parse('[1, { a: [hole, 2.0] }]').equals(parse('[1, { a: [hole, hole] }]'))).toBe(false);
    expect(int(1).equals(new FabricFloat(1))).toBe(false);
    expect(parse('1.0').equals(parse('1.0'))).toBe(true);
    expect(parse('-0.0').equals(parse('0.0'))).toBe(false);
    expect(parse('nan').equals(parse('nan'))).toBe(true);
    expect(parse('@a').equals(parse('@"a"'))).toBe(true);
    expect(parse('{ a: 1 }').equals(parse('{ "a": 1 }'))).toBe(true);
    expect(parse('{ a: 1 }').equals(parse('{ a: 1, b: 2 }'))).toBe(false);
    // @ts-expect-error: a bigint for a value, on purpose
    expect(() => int(1).equals(1n)).toThrow(FlanArgError);
  });
});

describe('singletons and constructors', () => {
  test('null, undefined, and the booleans are singletons', () => {
    expect(() => new FabricNull()).toThrow(/exactly one/);
    expect(() => new FabricUndefined()).toThrow(/exactly one/);
    expect(() => new FabricBoolean(true)).toThrow(/exactly two/);
    expect(FabricBoolean.from(true)).toBe(FabricBoolean.TRUE);
    expect(FabricBoolean.from(false)).toBe(FabricBoolean.FALSE);
    expect(FabricBoolean.TRUE.value).toBe(true);
    expect(FabricBoolean.FALSE.value).toBe(false);
    // @ts-expect-error: a number for a boolean, on purpose
    expect(() => FabricBoolean.from(1)).toThrow(FlanArgError);
  });

  test('constructors validate their arguments', () => {
    // @ts-expect-error: a number for a bigint, on purpose
    expect(() => new FabricInt(1)).toThrow(FlanArgError);
    // @ts-expect-error: a bigint for a number, on purpose
    expect(() => new FabricFloat(1n)).toThrow(FlanArgError);
    // @ts-expect-error: a number for a string, on purpose
    expect(() => new FabricString(1)).toThrow(FlanArgError);
    // @ts-expect-error: an array of numbers for a `Uint8Array`, on purpose
    expect(() => new FabricBlob([1])).toThrow(FlanArgError);
    expect(() => new FabricArray([1n])).toThrow(FlanArgError);
    expect(() => new FabricRecord([[1, int(1)]]))
      .toThrow(FlanArgError);
    expect(() => new FabricRecord([['a', 1n]])).toThrow(FlanArgError);
    // @ts-expect-error: a number for a symbol's name, on purpose
    expect(() => new FabricSymbol(1)).toThrow(FlanArgError);
    // @ts-expect-error: a bigint for a value, on purpose
    expect(() => new FabricPickle(sym('T'), 1n)).toThrow(FlanArgError);
    // @ts-expect-error: a number for a symbol, on purpose
    expect(() => new FabricPickle(1, int(1))).toThrow(FlanArgError);
    // @ts-expect-error: a string for a symbol, on purpose
    expect(() => new FabricPickle('T', int(1))).toThrow('`tag` must be of type `FabricSymbol`.');
    // @ts-expect-error: a `FabricString` for a symbol, on purpose
    expect(() => new FabricPickle(str('T'), int(1))).toThrow(FlanArgError);
    // @ts-expect-error: a `Uint8Array` for a blob, on purpose
    expect(() => new FabricHash(sym('h'), new Uint8Array([1]))).toThrow(FlanArgError);
    // @ts-expect-error: a string for a symbol, on purpose
    expect(() => new FabricHash('h', new FabricBlob(new Uint8Array([1]))))
      .toThrow('`tag` must be of type `FabricSymbol`.');
    // @ts-expect-error: a `FabricString` for a symbol, on purpose
    expect(() => new FabricHash(str('h'), new FabricBlob(new Uint8Array([1]))))
      .toThrow(FlanArgError);
  });

  test('bytes are copied in and out', () => {
    const source = new Uint8Array([1, 2, 3]);
    const blob   = new FabricBlob(source);

    source[0] = 99;
    expect([...blob.value]).toStrictEqual([1, 2, 3]);

    blob.value[0] = 99;
    expect([...blob.value]).toStrictEqual([1, 2, 3]);
    expect(blob.length).toBe(3);
    expect(blob.size).toBe(3);
  });

  test('model getters yield values; implementation getters yield JS', () => {
    const pickle = parse('#Donut@2 { filled: false }');
    expect(pickle['_model_get tag']()).toBeInstanceOf(FabricSymbol);
    expect(pickle['_model_get tag']().string).toBe('Donut@2');
    expect(pickle.tag).toBe(pickle['_model_get tag']());
    expect(pickle.tag.equals(sym('Donut@2'))).toBe(true);
    expect(pickle['_model_get payload']()).toBeInstanceOf(FabricRecord);
    expect(pickle.payload).toBe(pickle['_model_get payload']());

    const hash = parse('#base64 [h: AAEC]');
    expect(hash['_model_get tag']()).toBeInstanceOf(FabricSymbol);
    expect(hash['_model_get tag']().string).toBe('h');
    expect(hash.tag).toBe(hash['_model_get tag']());
    expect(hash['_model_get blob']()).toBeInstanceOf(FabricBlob);
    expect(hash.blob).toBe(hash['_model_get blob']());
    expect(hash.blob['_model_get length']().value).toBe(3n);
    expect(hash.blob.length).toBe(3);

    expect(parse('@s')['_model_get string']().value).toBe('s');
    expect(sym('s')['_model_get string']()).toBeInstanceOf(FabricString);
    expect(parse('@s').string).toBe('s');
    expect(new FabricSymbol('t').string).toBe('t');
    expect(parse('[hole, 1]')['_model_get length']().value).toBe(2n);
    expect(parse('[hole, 1]').length).toBe(2);
    expect(parse('[hole, 1]')['_model_get size']().value).toBe(1n);
    expect(parse('[hole, 1]').size).toBe(1);
    expect(parse('"a\u{1f600}"')['_model_get length']().value).toBe(2n);
    expect(parse('"a\u{1f600}"').length).toBe(2);
    expect(parse('"a\u{1f600}"')['_model_op []'](int(1)).value).toBe(0x1f600);
  });
});

describe('methods', () => {
  test('declare their arity as their argument count', () => {
    expect(BaseFabricValue.prototype._model_hash.length).toBe(1);
    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('fid1');
  });

  test('are variadic only where their class declares them so', () => {
    const call = /** @type {*} */ (FabricFunction.prototype)['_model_op ()'];

    expect(BaseFabricValue.isVariadic(call)).toBe(true);
    expect(BaseFabricValue.isVariadic(BaseFabricValue.prototype._model_hash))
      .toBe(false);
  });

  test('require as many arguments as they declare, or if variadic, as many as their class declares', () => {
    const call = /** @type {*} */ (FabricFunction.prototype)['_model_op ()'];

    class AtLeastTwo extends FabricPickle {
      _model_some(args_unused) { return null; }

      static { this._prot_variadic('some', 2); }
    }

    expect(BaseFabricValue.arityOf(BaseFabricValue.prototype._model_hash))
      .toBe(1);
    expect(BaseFabricValue.arityOf(call)).toBe(0);
    expect(BaseFabricValue.arityOf(AtLeastTwo.prototype._model_some)).toBe(2);
  });

  test('the keys not taken are every one, in key order', () => {
    // `\u{ffff}` before `😀`, by code point (UTF-16 would put `😀` first).
    const given = ['k', '\u{1f600}', 'a', 'j', '\u{ffff}', 'from'];

    expect(BaseFabricValue.keysNotTaken(given))
      .toStrictEqual(['a', 'from', 'j', 'k', '\u{ffff}', '\u{1f600}']);
    expect(BaseFabricValue.keysNotTaken(new Map([['k', 1], ['j', 2]]).keys()))
      .toStrictEqual(['j', 'k']);
    expect(BaseFabricValue.keysNotTaken(given,
      (key) => ((key === 'from') || (key === 'a'))))
      .toStrictEqual(['j', 'k', '\u{ffff}', '\u{1f600}']);
    expect(Object.isFrozen(BaseFabricValue.keysNotTaken(given))).toBe(true);
  });

  test('`keysNotTakenElseNull()` gives the same, or `null` for none', () => {
    const takes = (/** @type {string} */ key) => (key === 'from');

    expect(BaseFabricValue.keysNotTakenElseNull([], takes)).toBeNull();
    expect(BaseFabricValue.keysNotTakenElseNull(['from'], takes)).toBeNull();
    expect(BaseFabricValue.keysNotTakenElseNull(['k', 'from', 'j'], takes))
      .toStrictEqual(['j', 'k']);
  });

  test('declaring a variadic method checks that the class has it', () => {
    class NoSuch extends FabricPickle {
      static declare() { this._prot_variadic('noSuch'); }
    }

    expect(() => NoSuch.declare()).toThrow(FlanArgError);
  });

  test('hash algorithms register by class, once per name', () => {
    class Other {
      static NAME = 'fid1';
      static hash(value) { return Fid1.hash(value); }
    }
    class Twice {
      static NAME = 'test-twice';
      static hash(value) {
        return new FabricHash(sym('test-twice'), Fid1.hash(Fid1.hash(value)).blob);
      }
    }

    expect(() => BaseFabricValue.registerHashAlgorithm(Fid1)).not.toThrow();
    expect(() => BaseFabricValue.registerHashAlgorithm(Other))
      .toThrow('Hash algorithm `fid1` is already registered to a different class.');
    // @ts-expect-error: an algorithm with no `NAME`, on purpose
    expect(() => BaseFabricValue.registerHashAlgorithm({ hash: Fid1.hash }))
      .toThrow('`hasher` must have a `NAME` of type `string`.');
    // @ts-expect-error: an algorithm with no `hash`, on purpose
    expect(() => BaseFabricValue.registerHashAlgorithm({ NAME: 'x' }))
      .toThrow('`hasher` must have a `hash` of type `function`.');

    BaseFabricValue.registerHashAlgorithm(Twice);

    const one = new FabricInt(1n);

    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('test-twice');
    expect(one.hash('test-twice').equals(Twice.hash(one))).toBe(true);
  });

  test('`.hash()` is a method the runtime reaches, and no getter', () => {
    const value = new FabricInt(1n);

    expect(typeof value._model_hash).toBe('function');
    expect(prepare('value.hash(@fid1)').evaluate(env(value))
      .equals(Fid1.hash(value))).toBe(true);
    expect(() => prepare('value.hash').evaluate(env(value)))
      .toThrow('`value.hash`: Cannot get `.hash` of a value of class `Int`.');
  });

  test('`_model_hash()` checks its argument, then hashes', () => {
    const value = new FabricInt(1n);
    const hash  = value._model_hash(sym('fid1'));

    expect(hash).toBeInstanceOf(FabricHash);
    expect(hash.tag.equals(sym('fid1'))).toBe(true);
    expect(hash.blob.length).toBe(32);
    expect(hash.equals(value.hash('fid1'))).toBe(true);
    expect(hash.equals(new FabricInt(2n).hash('fid1'))).toBe(false);
    expect(() => value._model_hash(sym('md5')))
      .toThrow('Unknown hash algorithm: `md5`.');
    expect(() => value._model_hash(str('fid1')))
      .toThrow('Argument 1 of `.hash()` must be a `Symbol`; got a value of class `String`.');
    expect(() => value._model_hash(str('fid1')))
      .toThrow(FlanRuntimeError);
    expect(() => value._model_hash(FabricNull.INSTANCE))
      .toThrow(FlanRuntimeError);
    // @ts-expect-error: a JS string for a value, on purpose
    expect(() => value._model_hash('fid1')).toThrow(FlanArgError);
  });
});

describe('equals() of deeply nested values', () => {
  const DEPTH = BaseFabricValue.MAX_EQUALS_DEPTH;
  const TAG   = sym('T@1');

  /**
   * Makes a value nested to a depth, its levels cycling through the given
   * kinds, around a value at the bottom.
   *
   * @param {Array<string>} kinds The kinds of level, in the order they repeat:
   *   `array`, `record`, `pickle`, or `holes` (an array with a hole before
   *   its element).
   * @param {BaseFabricValue} inner The value at the bottom.
   * @param {number} [depth] The depth; by default the limit, `DEPTH`.
   * @returns {BaseFabricValue} The value.
   */
  const nest = (kinds, inner, depth = DEPTH) => {
    let value = inner;

    for (let i = 0; i < depth; i++) {
      switch (kinds[i % kinds.length]) {
        case 'array': {
          value = new FabricArray([value]);
          break;
        }

        case 'record': {
          value = new FabricRecord([['a', value], ['b', int(i)]]);
          break;
        }

        case 'pickle': {
          value = new FabricPickle(TAG, value);
          break;
        }

        case 'holes': {
          const elements = [];
          elements[1] = value;
          value = new FabricArray(elements);
          break;
        }
      }
    }

    return value;
  };

  test('has a limit of 512 levels', () => {
    expect(DEPTH).toBe(512);
  });

  test.each`
    label          | kinds
    ${'arrays'}    | ${['array']}
    ${'records'}   | ${['record']}
    ${'pickles'}   | ${['pickle']}
    ${'mixed'}     | ${['array', 'record', 'pickle', 'holes']}
  `('throws for $label one level past the limit, and not at it', ({ kinds }) => {
    const MESSAGE =
      'Cannot compare the values: nesting too deep: more than 512 levels.';
    const one     = nest(kinds, int(1), DEPTH + 1);
    const same    = nest(kinds, int(1), DEPTH + 1);
    const other   = nest(kinds, int(2), DEPTH + 1);
    const deeper  = nest(kinds, int(1), DEPTH + 100);
    const deepest = nest(kinds, int(1), DEPTH + 100);

    const pairs   =
      [[one, same], [same, one], [one, other], [deeper, deepest]];

    for (const [a, b] of pairs) {
      expect(() => a.equals(b)).toThrow(FlanRuntimeError);
      expect(() => a.equals(b)).toThrow(MESSAGE);
      expect(() => a['_model_op :==:'](b)).toThrow(MESSAGE);
    }

    // The count of levels is as it was after an error: values at the limit
    // still compare.
    expect(nest(kinds, int(1)).equals(nest(kinds, int(1)))).toBe(true);
    expect(nest(kinds, int(1)).equals(nest(kinds, int(2)))).toBe(false);
  });

  test('counts an empty container as a level, and nothing else', () => {
    const empties = (depth) => nest(['array'], new FabricArray([]), depth - 1);
    const quants  = (depth) => {
      return nest(['record'], new FabricQuant(sym('u'), int(1)), depth);
    };

    expect(empties(DEPTH).equals(empties(DEPTH))).toBe(true);
    expect(() => empties(DEPTH + 1).equals(empties(DEPTH + 1)))
      .toThrow(FlanRuntimeError);
    expect(quants(DEPTH).equals(quants(DEPTH))).toBe(true);
  });

  test('does not throw when the comparison is settled above the limit', () => {
    const deep   = nest(['array'], int(1), DEPTH * 2);
    const deeper = nest(['array'], int(1), DEPTH * 2);

    // The two differ at the top.
    expect(new FabricArray([deep, int(1)]).equals(new FabricArray([deeper])))
      .toBe(false);
    expect(new FabricArray([int(1), deep])
      .equals(new FabricArray([int(2), deeper]))).toBe(false);
    expect(new FabricRecord([['a', deep]])
      .equals(new FabricRecord([['b', deeper]]))).toBe(false);
    expect(new FabricPickle(TAG, deep)
      .equals(new FabricPickle(sym('U@1'), deeper))).toBe(false);
    expect(deep.equals(new FabricRecord([['a', deeper]]))).toBe(false);

    // A value is equal to itself, whatever is in it.
    expect(deep.equals(deep)).toBe(true);
    expect(new FabricArray([deep]).equals(new FabricArray([deep]))).toBe(true);
  });

  test('counts the levels of each part separately', () => {
    // Wide and deep: every element is at the limit, and none is past it.
    const wide = () => {
      const elements = [];

      for (let i = 0; i < 20; i++) {
        elements.push(nest(['array', 'record'], int(i), DEPTH - 1));
      }

      return new FabricArray(elements);
    };

    expect(wide().equals(wide())).toBe(true);
  });

  test.each`
    label          | kinds
    ${'arrays'}    | ${['array']}
    ${'records'}   | ${['record']}
    ${'pickles'}   | ${['pickle']}
    ${'mixed'}     | ${['array', 'record', 'pickle', 'holes']}
  `('compares $label at the limit: equal, and differing only at the bottom, either way round', ({ kinds }) => {
    const one   = nest(kinds, int(1));
    const same  = nest(kinds, int(1));
    const other = nest(kinds, int(2));
    const type  = nest(kinds, str('1'));

    expect(one.equals(same)).toBe(true);
    expect(same.equals(one)).toBe(true);
    expect(one.equals(one)).toBe(true);
    expect(one.equals(other)).toBe(false);
    expect(other.equals(one)).toBe(false);
    expect(one.equals(type)).toBe(false);
    expect(type.equals(one)).toBe(false);
  });

  test('finds a difference partway down: a tag, a key, or the kind of container', () => {
    /**
     * Makes arrays nested to a depth around an inner value, with one level
     * halfway down made by a function instead.
     *
     * @param {(v: BaseFabricValue) => BaseFabricValue} middle Makes the
     *   middle level.
     * @returns {BaseFabricValue} The value.
     */
    const withMiddle = (middle) => {
      /** @type {BaseFabricValue} */
      let value = int(1);

      for (let i = 0; i < DEPTH; i++) {
        value = (i === (DEPTH / 2)) ? middle(value) : new FabricArray([value]);
      }

      return value;
    };

    const base = withMiddle((v) => new FabricPickle(TAG, v));
    const pairs = [
      withMiddle((v) => new FabricPickle(sym('U@1'), v)),
      withMiddle((v) => new FabricRecord([['a', v]])),
      withMiddle((v) => new FabricArray([v]))
    ];

    const same = withMiddle((v) => new FabricPickle(TAG, v));

    expect(base.equals(same)).toBe(true);

    for (const other of pairs) {
      expect(base.equals(other)).toBe(false);
      expect(other.equals(base)).toBe(false);
    }

    const keyed = (key) => withMiddle((v) => new FabricRecord([[key, v]]));

    expect(keyed('a').equals(keyed('a'))).toBe(true);
    expect(keyed('a').equals(keyed('b'))).toBe(false);
    expect(keyed('b').equals(keyed('a'))).toBe(false);
  });

  test('compares values that share parts', () => {
    // Each is at the limit, with the record around it.
    const inner  = (n) => nest(['array'], int(n), DEPTH - 1);
    const shared = inner(1);
    const a      = new FabricRecord([['x', shared], ['y', shared]]);
    const b      = new FabricRecord([['x', shared], ['y', inner(1)]]);
    const c      = new FabricRecord([['x', shared], ['y', inner(3)]]);

    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(false);
  });
});
