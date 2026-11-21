import { Fval1Parser } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricBlob, FabricBoolean, FabricFloat,
  FabricGlobals, FabricHash, FabricInstance, FabricInt, FabricNull,
  FabricQuant, FabricRecord, FabricString, FabricSymbol, FabricUndefined
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { Environment, Expression } from '@this/expression';
import { Fid1 } from '@this/hash-fid1';
import { Sha256 } from '@this/sha256';

const env = (value) => Environment.EMPTY.with('value', value);

const int    = (n) => new FabricInt(BigInt(n));
const str    = (s) => new FabricString(s);
const sym    = (s) => new FabricSymbol(s);
const parse  = (text) => Fval1Parser.parseOne(text);
const sample = () => parse('[1, "two", 3., true, null, undefined, [void], {}, #0x[01], @sym, #T@1(1), #base64 [h: AA], #quant[u: 1]]');

beforeAll(async () => {
  BaseFabricValue.registerHashAlgorithm(Fid1);
  await Sha256.init();
});

describe('BaseFabricValue', () => {
  test('is abstract', () => {
    expect(() => new BaseFabricValue()).toThrow(FabrivalArgumentError);
  });

  test('knows all fifteen types', () => {
    expect(BaseFabricValue.typeNames).toStrictEqual([
      'array', 'blob', 'boolean', 'float', 'hash', 'instance', 'int', 'iota',
      'null', 'object', 'quant', 'record', 'string', 'symbol', 'undefined'
    ]);
    expect(BaseFabricValue.classForTypeName('string')).toBe(FabricString);
    expect(() => BaseFabricValue.classForTypeName('florp')).toThrow(FabrivalArgumentError);
  });

  test('every value has the model method `get type` and a `typeName`', () => {
    const items = sample().items();

    while (items.next()) {
      const value = items.element;

      expect(value).toBeInstanceOf(BaseFabricValue);
      expect(value)
        .toBeInstanceOf(BaseFabricValue.classForTypeName(value.typeName));
      expect(value['_model_get type']()).toBeInstanceOf(FabricSymbol);
      expect(value['_model_get type']().string).toBe(value.typeName);
      expect(Object.isFrozen(value)).toBe(true);
    }
  });

  test('the values of `get type` are shared', () => {
    expect(int(1)['_model_get type']()).toBe(int(2)['_model_get type']());
    expect(int(1)['_model_get type']()['_model_get type']()).toBe(sym('x')['_model_get type']());
    expect(int(1)['_model_get type']()).not.toBe(str('x')['_model_get type']());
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
    const cases = [
      [int(1),   ['blob', 'displayWidth', 'length', 'payload', 'size', 'string', 'tag', 'value']],
      [str('x'), ['blob', 'payload', 'string', 'tag', 'value']],
      [parse('{}'),             ['blob', 'displayWidth', 'length', 'payload', 'string', 'tag']],
      [parse('[]'),             ['blob', 'displayWidth', 'payload', 'string', 'tag']],
      [parse('#T@1(1)'),   ['blob', 'displayWidth', 'length', 'size', 'string']],
      [parse('#base64 [h: AA]'),    ['displayWidth', 'length', 'payload', 'size', 'string']],
      [parse('#quant[u: 1]'),   ['blob', 'displayWidth', 'length', 'payload', 'size', 'string', 'tag']],
      [parse('@s'),             ['blob', 'displayWidth', 'length', 'payload', 'size', 'tag']],
      [FabricNull.INSTANCE,     ['blob', 'displayWidth', 'length', 'payload', 'size', 'string', 'tag', 'value']]
    ];

    for (const [value, names] of cases) {
      for (const name of names) {
        expect(() => Expression.parse(`value.${name}`).evaluate(env(value)))
          .toThrow(`Cannot get \`.${name}\` of a value of type \`${value.typeName}\`.`);
      }
    }
  });

  test('every `get` method a class defines is reachable as that getter call', () => {
    // Derived from the classes, not from a list: whatever members named
    // `_model_get <name>` a value's class (or its ancestors) define, `.name`
    // reaches, and so does the method call `."get <name>"()`.
    const samples = [
      int(1), str('x'), parse('{ a: 1 }'), parse('[1]'), parse('#T@1(1)'),
      parse('#base64 [h: AA]'), parse('#quant[u: 1]'), parse('#0x[00]'),
      parse('@s'), parse('2.5'),
      parse('true'), FabricNull.INSTANCE, parse('undefined'),
      FabricGlobals.from({ env: {}, argv: ['fvi'], args: [] })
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

      expect(names.has('type')).toBe(true);
      for (const name of names) {
        const result = Expression.parse(`value.${name}`).evaluate(env(value));
        const called =
          Expression.parse(`value."get ${name}"()`).evaluate(env(value));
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
      expect(() => Expression.parse(`value.${name}`).evaluate(env(value)))
        .toThrow(`Cannot get \`.${name}\` of a value of type \`array\`.`);
    }
    for (const name of ['constructor', 'toString', 'hasOwnProperty', 'get', 'equals', 'bracket']) {
      expect(() => Expression.parse(`value.${name}()`).evaluate(env(value)))
        .toThrow(`Cannot call \`.${name}()\` on a value of type \`array\`.`);
    }
  });

  test('the base class defines only the model members every value has', () => {
    const modelNames = Object.getOwnPropertyNames(BaseFabricValue.prototype)
      .filter((n) => n.startsWith('_model_'))
      .sort();
    expect(modelNames).toStrictEqual([
      '_model_get type', '_model_hash', '_model_op !=', '_model_op :<=>:',
      '_model_op :==:', '_model_op =='
    ]);
  });

  test('the method `op :==:` says what `equals()` says, as a `boolean`', () => {
    const pairs = [
      ['1', '1', true], ['1', '2', false], ['nan', 'nan', true],
      ['-0.', '0.', false], ['1.', '1.0', true], ['"a"', '"a"', true],
      ['[1, { a: nan }]', '[1, { a: nan }]', true],
      ['[1, "x"]', '[1, 2]', false], ['[void]', '[undefined]', false],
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
      FabrivalArgumentError);
  });

  test('the methods `op ==` and `op !=` say what `op :==:` says for the types with no parts but `float`', () => {
    const pairs = [
      ['null', 'null', true], ['undefined', 'undefined', true],
      ['true', 'true', true], ['true', 'false', false],
      ['1', '1', true], ['1', '2', false], ['"a"', '"a"', true],
      ['"a"', '"b"', false], ['1.', '1.0', true], ['1.', '2.', false],
      ['@a', '@a', true], ['@a', '@b', false],
      ['#0x[01 02]', '#0x[01 02]', true], ['#0x[01 02]', '#0x[01]', false]
    ];

    for (const [one, two, expected] of pairs) {
      const a = parse(one);
      const b = parse(two);

      expect(a.equals(b)).toBe(expected);
      expect(a['_model_op =='](b)).toBe(
        expected ? FabricBoolean.TRUE : FabricBoolean.FALSE);
      expect(a['_model_op !='](b)).toBe(
        expected ? FabricBoolean.FALSE : FabricBoolean.TRUE);
      expect(a.equalsIntraType(b)).toBe(expected);
      expect(a.notEqualsIntraType(b)).toBe(!expected);
    }
  });

  test('an array, a record, and an instance cannot be compared by `op ==` or `op !=`', () => {
    const rows = [
      ['[1, 2]', '[1, 2]', 'array'], ['[]', '[1]', 'array'],
      ['[nan]', '[nan]', 'array'], ['[1, "x"]', '[1, 2]', 'array'],
      ['{ a: 1 }', '{ a: 1 }', 'record'], ['{}', '{ a: 1 }', 'record'],
      ['#T@1(1)', '#T@1(1)', 'instance'], ['#T@1(1)', '#U@2(1)', 'instance']
    ];

    for (const [one, two, type] of rows) {
      const a       = parse(one);
      const b       = parse(two);
      const message = `Cannot compare values of type \`${type}\` within the type.`;

      expect(() => a['_model_op =='](b)).toThrow(message);
      expect(() => a['_model_op !='](b)).toThrow(message);
      expect(() => a['_model_op =='](a)).toThrow(message);
      expect(() => a.equalsIntraType(b)).toThrow(FabrivalRuntimeError);
      expect(() => a.notEqualsIntraType(b)).toThrow(message);
    }

    // The type check comes first.
    expect(() => parse('[1]')['_model_op =='](int(1))).toThrow(
      'Cannot compare values of different types: `array`, `int`.');
    expect(() => int(1)['_model_op !='](parse('{}'))).toThrow(
      'Cannot compare values of different types: `int`, `record`.');
  });

  test('a `hash` is equal by `op ==` as its payload is, given one algorithm tag', () => {
    const one   = parse('#0x[sha256: 01 02]');
    const same  = parse('#0x[sha256: 01 02]');
    const other = parse('#0x[sha256: 01 03]');
    const fid   = parse('#0x[fid1: 01 02]');

    expect(one.equalsIntraType(same)).toBe(true);
    expect(one.notEqualsIntraType(same)).toBe(false);
    expect(one.equalsIntraType(other)).toBe(false);
    expect(one.notEqualsIntraType(other)).toBe(true);
    expect(() => one.equalsIntraType(fid)).toThrow(
      'Cannot compare hashes of different algorithms: `sha256`, `fid1`.');
    expect(() => fid.notEqualsIntraType(one)).toThrow(
      'Cannot compare hashes of different algorithms: `fid1`, `sha256`.');
    expect(one.equals(fid)).toBe(false);
  });

  test('a `float` is equal by `op ==` as IEEE 754 has it', () => {
    const nan      = new FabricFloat(NaN);
    const zero     = new FabricFloat(0);
    const negative = new FabricFloat(-0);

    expect(nan['_model_op =='](nan)).toBe(FabricBoolean.FALSE);
    expect(nan['_model_op !='](nan)).toBe(FabricBoolean.TRUE);
    expect(nan['_model_op =='](new FabricFloat(NaN))).toBe(FabricBoolean.FALSE);
    expect(nan['_model_op =='](zero)).toBe(FabricBoolean.FALSE);
    expect(zero['_model_op !='](nan)).toBe(FabricBoolean.TRUE);
    expect(negative['_model_op =='](zero)).toBe(FabricBoolean.TRUE);
    expect(zero['_model_op !='](negative)).toBe(FabricBoolean.FALSE);
    expect(zero['_model_op =='](zero)).toBe(FabricBoolean.TRUE);
    expect(nan.equalsIntraType(nan)).toBe(false);
    expect(nan.notEqualsIntraType(nan)).toBe(true);

    // The other rule, for comparison.
    expect(nan.equals(nan)).toBe(true);
    expect(negative.equals(zero)).toBe(false);
  });

  test('a `quant` is equal by `op ==` as its number is by `op ==`, given one unit', () => {
    const quant = (text) => parse(`#quant[${text}]`);
    const rows  = [
      // [one, two, `equals()`, `op ==`]
      ['m: nan', 'm: nan', true, false],
      ['m: -0.', 'm: 0.', false, true],
      ['m: 0.', 'm: 0.', true, true],
      ['m: 1.5', 'm: 1.5', true, true],
      ['m: 1.5', 'm: 2.5', false, false],
      ['m: 1', 'm: 1', true, true],
      ['m: 1', 'm: 2', false, false]
    ];

    for (const [one, two, equal, intra] of rows) {
      const a = quant(one);
      const b = quant(two);

      expect(a.equals(b)).toBe(equal);
      expect(a.equalsIntraType(b)).toBe(intra);
      expect(a.notEqualsIntraType(b)).toBe(!intra);
      expect(b.equalsIntraType(a)).toBe(intra);
    }

    // One and the same value is compared like any two.
    const nan = quant('m: nan');

    expect(nan.equalsIntraType(nan)).toBe(false);
    expect(nan['_model_op =='](nan)).toBe(FabricBoolean.FALSE);
    expect(nan['_model_op !='](nan)).toBe(FabricBoolean.TRUE);
    expect(nan.equals(nan)).toBe(true);
    expect(() => quant('m: 1.').equalsIntraType(new FabricFloat(1))).toThrow(
      'Cannot compare values of different types: `quant`, `float`.');
  });

  test('two `quant`s of different units, or of an `int` and a `float`, cannot be compared by `op ==`', () => {
    const quant = (text) => parse(`#quant[${text}]`);

    for (const [one, two] of [['m: 1.', 's: 1.'], ['m: nan', 's: nan'], ['m: 1', 's: 2']]) {
      expect(() => quant(one).equalsIntraType(quant(two))).toThrow(
        'Cannot compare quants of different units: `m`, `s`.');
      expect(() => quant(two).notEqualsIntraType(quant(one))).toThrow(
        'Cannot compare quants of different units: `s`, `m`.');
      expect(quant(one).equals(quant(two))).toBe(false);
    }

    expect(() => quant('m: 1').equalsIntraType(quant('m: 1.'))).toThrow(
      'Cannot compare values of different types: `int`, `float`.');
    expect(() => quant('m: nan').notEqualsIntraType(quant('m: 1'))).toThrow(
      'Cannot compare values of different types: `float`, `int`.');
    // The unit is checked first.
    expect(() => quant('m: 1').equalsIntraType(quant('s: 1.'))).toThrow(
      'Cannot compare quants of different units: `m`, `s`.');
  });

  test('the methods `op ==` and `op !=` take one argument, of the receiver\'s type', () => {
    const message =
      'Cannot compare values of different types: `int`, `string`.';

    expect(int(1)['_model_op ==']).toHaveLength(1);
    expect(int(1)['_model_op !=']).toHaveLength(1);
    expect(() => int(1)['_model_op =='](str('x'))).toThrow(message);
    expect(() => int(1)['_model_op !='](str('x'))).toThrow(message);
    expect(() => int(1)['_model_op =='](str('x')))
      .toThrow(FabrivalRuntimeError);
    expect(() => int(1).equalsIntraType(new FabricFloat(1))).toThrow(
      'Cannot compare values of different types: `int`, `float`.');
    expect(() => new FabricFloat(1).notEqualsIntraType(int(1))).toThrow(
      'Cannot compare values of different types: `float`, `int`.');
    expect(() => int(1)['_model_op =='](/** @type {*} */ (1n))).toThrow(
      FabrivalArgumentError);
    expect(() => int(1)['_model_op !='](/** @type {*} */ (1n))).toThrow(
      FabrivalArgumentError);
  });

  test('the method `op !=` answers the opposite of the receiver\'s method `op ==`', () => {
    /** Integer whose method says it equals any integer. */
    class AgreeableInt extends FabricInt {
      /** @override */
      ['_model_op =='](other_unused) {
        return FabricBoolean.TRUE;
      }
    }

    expect(new AgreeableInt(1n)['_model_op !='](int(2)))
      .toBe(FabricBoolean.FALSE);
    expect(int(1)['_model_op !='](new AgreeableInt(2n)))
      .toBe(FabricBoolean.TRUE);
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

    /** Integer whose method says it equals any integer. */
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
      ${'an instance'}         | ${(part) => new FabricInstance(sym('T@1'), part)}
      ${'a quant'}             | ${(part) => new FabricQuant(sym('u'), part)}
      ${'containers in turn'}  | ${(part) => new FabricArray([new FabricRecord([['a', new FabricInstance(sym('T@1'), part)]])])}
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
      ${'an instance'} | ${(tag) => new FabricInstance(tag, int(1))}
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

    test('takes the method\'s answer as the part\'s', () => {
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
      parse('#base64 [h: AA]'), parse('#quant[u: 1]'), parse('#0x[00]'),
      parse('@s'), FabricGlobals.from({ env: {}, argv: ['fvi'], args: [] })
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

  test('bracket access checks the key type', () => {
    expect('_model_op []' in int(1)).toBe(false);
    expect(() => Expression.parse('value[0]').evaluate(env(int(1)))).toThrow(FabrivalRuntimeError);
    expect(() => parse('{ 1: "x" }')['_model_op []'](int(1))).toThrow(FabrivalRuntimeError);
    expect(() => parse('[1]')['_model_op []'](str('0'))).toThrow(FabrivalRuntimeError);
    expect(() => parse('"ab"')['_model_op []'](str('0'))).toThrow(FabrivalRuntimeError);
    expect(() => parse('#0x[00]')['_model_op []'](str('0'))).toThrow(FabrivalRuntimeError);
    expect(() => parse('[1]')['_model_op []'](0n)).toThrow(FabrivalArgumentError);
  });

  test('bracket access checks the range', () => {
    expect(() => parse('[1]')['_model_op []'](int(1))).toThrow(FabrivalRuntimeError);
    expect(() => parse('[1]')['_model_op []'](int(-1))).toThrow(FabrivalRuntimeError);
    expect(() => parse('[void]')['_model_op []'](int(0))).toThrow(FabrivalRuntimeError);
    expect(() => parse('{ a: 1 }')['_model_op []'](str('b'))).toThrow(FabrivalRuntimeError);
    expect(parse('{ a: 1 }')['_model_op []'](str('a')).value).toBe(1n);
    expect(parse('#0x[00ff]')['_model_op []'](int(1)).value).toBe(255n);
  });

  test('equality is structural and type-strict', () => {
    expect(parse('[1, { a: [void, 2.] }]').equals(parse('[1, { a: [void, 2.0] }]'))).toBe(true);
    expect(parse('[1, { a: [void, 2.] }]').equals(parse('[1, { a: [void, void] }]'))).toBe(false);
    expect(int(1).equals(new FabricFloat(1))).toBe(false);
    expect(parse('1.').equals(parse('1.0'))).toBe(true);
    expect(parse('-0.').equals(parse('0.'))).toBe(false);
    expect(parse('nan').equals(parse('nan'))).toBe(true);
    expect(parse('@a').equals(parse('@"a"'))).toBe(true);
    expect(parse('{ a: 1 }').equals(parse('{ "a": 1 }'))).toBe(true);
    expect(parse('{ a: 1 }').equals(parse('{ a: 1, b: 2 }'))).toBe(false);
    expect(() => int(1).equals(1n)).toThrow(FabrivalArgumentError);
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
    expect(() => FabricBoolean.from(1)).toThrow(FabrivalArgumentError);
  });

  test('constructors validate their arguments', () => {
    expect(() => new FabricInt(1)).toThrow(FabrivalArgumentError);
    expect(() => new FabricFloat(1n)).toThrow(FabrivalArgumentError);
    expect(() => new FabricString(1)).toThrow(FabrivalArgumentError);
    expect(() => new FabricBlob([1])).toThrow(FabrivalArgumentError);
    expect(() => new FabricArray([1n])).toThrow(FabrivalArgumentError);
    expect(() => new FabricRecord([[1, int(1)]]))
      .toThrow(FabrivalArgumentError);
    expect(() => new FabricRecord([['a', 1n]])).toThrow(FabrivalArgumentError);
    expect(() => new FabricSymbol(1)).toThrow(FabrivalArgumentError);
    expect(() => new FabricInstance(sym('T'), 1n)).toThrow(FabrivalArgumentError);
    expect(() => new FabricInstance(1, int(1))).toThrow(FabrivalArgumentError);
    expect(() => new FabricInstance('T', int(1))).toThrow('`tag` must be of type `FabricSymbol`.');
    expect(() => new FabricInstance(str('T'), int(1))).toThrow(FabrivalArgumentError);
    expect(() => new FabricHash(sym('h'), new Uint8Array([1]))).toThrow(FabrivalArgumentError);
    expect(() => new FabricHash('h', new FabricBlob(new Uint8Array([1]))))
      .toThrow('`tag` must be of type `FabricSymbol`.');
    expect(() => new FabricHash(str('h'), new FabricBlob(new Uint8Array([1]))))
      .toThrow(FabrivalArgumentError);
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
    const instance = parse('#Donut@2 { filled: false }');
    expect(instance['_model_get tag']()).toBeInstanceOf(FabricSymbol);
    expect(instance['_model_get tag']().string).toBe('Donut@2');
    expect(instance.tag).toBe(instance['_model_get tag']());
    expect(instance.tag.equals(sym('Donut@2'))).toBe(true);
    expect(instance['_model_get payload']()).toBeInstanceOf(FabricRecord);
    expect(instance.payload).toBe(instance['_model_get payload']());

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
    expect(new FabricSymbol(str('t')).string).toBe('t');
    expect(parse('[void, 1]')['_model_get length']().value).toBe(2n);
    expect(parse('[void, 1]').length).toBe(2);
    expect(parse('[void, 1]')['_model_get size']().value).toBe(1n);
    expect(parse('[void, 1]').size).toBe(1);
    expect(parse('"a\u{1f600}"')['_model_get length']().value).toBe(2n);
    expect(parse('"a\u{1f600}"').length).toBe(2);
    expect(parse('"a\u{1f600}"')['_model_op []'](int(1)).value).toBe('\u{1f600}');
  });
});

describe('methods', () => {
  test('declare their arity as their parameter count', () => {
    expect(BaseFabricValue.prototype._model_hash.length).toBe(1);
    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('fid1');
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
    expect(() => BaseFabricValue.registerHashAlgorithm({ hash: Fid1.hash }))
      .toThrow('`hasher` must have a `NAME` of type `string`.');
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
    expect(Expression.parse('value.hash(@fid1)').evaluate(env(value))
      .equals(Fid1.hash(value))).toBe(true);
    expect(() => Expression.parse('value.hash').evaluate(env(value)))
      .toThrow('In getter call `.hash`: Cannot get `.hash` of a value of type `int`.');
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
      .toThrow('Argument 1 of `.hash()` must be a value of type `symbol`; got `string`.');
    expect(() => value._model_hash(str('fid1')))
      .toThrow(FabrivalRuntimeError);
    expect(() => value._model_hash(FabricNull.INSTANCE))
      .toThrow(FabrivalRuntimeError);
    expect(() => value._model_hash('fid1')).toThrow(FabrivalArgumentError);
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
   *   `array`, `record`, `instance`, or `holes` (an array with a hole before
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

        case 'instance': {
          value = new FabricInstance(TAG, value);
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
    ${'instances'} | ${['instance']}
    ${'mixed'}     | ${['array', 'record', 'instance', 'holes']}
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
      expect(() => a.equals(b)).toThrow(FabrivalRuntimeError);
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
      .toThrow(FabrivalRuntimeError);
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
    expect(new FabricInstance(TAG, deep)
      .equals(new FabricInstance(sym('U@1'), deeper))).toBe(false);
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
    ${'instances'} | ${['instance']}
    ${'mixed'}     | ${['array', 'record', 'instance', 'holes']}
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

    const base = withMiddle((v) => new FabricInstance(TAG, v));
    const pairs = [
      withMiddle((v) => new FabricInstance(sym('U@1'), v)),
      withMiddle((v) => new FabricRecord([['a', v]])),
      withMiddle((v) => new FabricArray([v]))
    ];

    const same = withMiddle((v) => new FabricInstance(TAG, v));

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
