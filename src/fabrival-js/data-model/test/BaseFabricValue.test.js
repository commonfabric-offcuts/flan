import { Fval1Parser } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricBytes, FabricFloat,
  FabricGlobals, FabricHash, FabricInstance, FabricInteger, FabricNull,
  FabricRecord, FabricString, FabricSymbol, FabricUndefined
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError, FabrivalSyntaxError }
  from '@this/error';
import { Environment, Expression } from '@this/expression';
import { Fid1 } from '@this/hash-fid1';
import { Sha256 } from '@this/sha256';

const env = (value) => Environment.EMPTY.with('value', value);

const int    = (n) => new FabricInteger(BigInt(n));
const str    = (s) => new FabricString(s);
const sym    = (s) => new FabricSymbol(s);
const parse  = (text) => Fval1Parser.parseOne(text);
const sample = () => parse('[1, "two", 3., true, null, undefined, [void], {}, [:0x 01:], @sym, #T@1(1), [: h: AA :]]');

beforeAll(async () => {
  BaseFabricValue.registerHashAlgorithm(Fid1);
  await Sha256.init();
});

describe('BaseFabricValue', () => {
  test('is abstract', () => {
    expect(() => new BaseFabricValue()).toThrow(FabrivalArgumentError);
  });

  test('knows all nineteen types', () => {
    expect(BaseFabricValue.typeNames).toStrictEqual([
      'array', 'boolean', 'bytes', 'durationDay', 'durationNsec', 'epochDay', 'epochNsec', 'float', 'hash',
      'instance', 'integer', 'keyPair', 'null', 'record', 'regExp', 'string', 'symbol', 'unavailable', 'undefined'
    ]);
    expect(BaseFabricValue.classForTypeName('string')).toBe(FabricString);
    expect(() => BaseFabricValue.classForTypeName('florp')).toThrow(FabrivalArgumentError);
  });

  test('every registered type has the primitive form unless its class opts out', () => {
    // Derived from the registry: the three structural types opt out in their
    // own classes; every other class inherits the base's `true`.
    for (const typeName of BaseFabricValue.typeNames) {
      const cls      = BaseFabricValue.classForTypeName(typeName);
      const expected = !['array', 'record', 'instance'].includes(typeName);

      expect(cls.HAS_PRIMITIVE_FORM).toBe(expected);
      expect(BaseFabricValue.hasPrimitiveForm(typeName)).toBe(expected);
    }
    expect(BaseFabricValue.HAS_PRIMITIVE_FORM).toBe(true);
    expect(BaseFabricValue.hasPrimitiveForm('florp')).toBe(false);
  });

  test('every value has a `_model_type` and a `typeName`', () => {
    const items = sample().items();

    while (items.next()) {
      const value = items.element;

      expect(value).toBeInstanceOf(BaseFabricValue);
      expect(value)
        .toBeInstanceOf(BaseFabricValue.classForTypeName(value.typeName));
      expect(value._model_type).toBeInstanceOf(FabricSymbol);
      expect(value._model_type.string).toBe(value.typeName);
      expect(Object.isFrozen(value)).toBe(true);
    }
  });

  test('`_model_type` values are shared', () => {
    expect(int(1)._model_type).toBe(int(2)._model_type);
    expect(int(1)._model_type._model_type).toBe(sym('x')._model_type);
    expect(int(1)._model_type).not.toBe(str('x')._model_type);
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
    expect(str('\u{6f22}')._model_displayWidth.value).toBe(2n);
  });

  test('unsupported model accessors throw runtime errors', () => {
    const cases = [
      [int(1),   ['bytes', 'displayWidth', 'length', 'payload', 'size', 'string', 'tag', 'value']],
      [str('x'), ['bytes', 'payload', 'string', 'tag', 'value']],
      [parse('{}'),             ['bytes', 'displayWidth', 'length', 'payload', 'string', 'tag']],
      [parse('[]'),             ['bytes', 'displayWidth', 'payload', 'string', 'tag']],
      [parse('#T@1(1)'),   ['bytes', 'displayWidth', 'length', 'size', 'string']],
      [parse('[: h: AA :]'),    ['displayWidth', 'length', 'payload', 'size', 'string']],
      [parse('@s'),             ['bytes', 'displayWidth', 'length', 'payload', 'size', 'tag']],
      [FabricNull.INSTANCE,     ['bytes', 'displayWidth', 'length', 'payload', 'size', 'string', 'tag', 'value']]
    ];

    for (const [value, names] of cases) {
      for (const name of names) {
        expect(() => Expression.parse(`value.${name}`).evaluate(env(value)))
          .toThrow(`Cannot get \`.${name}\` of a value of type \`${value.typeName}\`.`);
      }
    }
  });

  test('every `_model_` getter a class defines is reachable as that accessor', () => {
    // Derived from the classes, not from a list: whatever `_model_<name>`
    // getters a value's class (or its ancestors) define, `.name` reaches.
    const samples = [
      int(1), str('x'), parse('{ a: 1 }'), parse('[1]'), parse('#T@1(1)'),
      parse('[: h: AA :]'), parse('[:0x 00:]'), parse('@s'), parse('2.5'),
      parse('true'), FabricNull.INSTANCE, parse('undefined'),
      parse('##epochDay(7)'), parse('##regExp { source: "a", flags: "", flavor: "es2025" }'),
      FabricGlobals.from({ env: {}, argv: ['fvi'], args: [] })
    ];

    for (const value of samples) {
      const names = new Set();
      let proto = Object.getPrototypeOf(value);
      for (; proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
        for (const name of Object.getOwnPropertyNames(proto)) {
          const desc = Object.getOwnPropertyDescriptor(proto, name);
          if (name.startsWith('_model_') && desc.get) {
            names.add(name.slice('_model_'.length));
          }
        }
      }

      expect(names.has('type')).toBe(true);
      for (const name of names) {
        const result = Expression.parse(`value.${name}`).evaluate(env(value));
        expect(result).toBeInstanceOf(BaseFabricValue);
        expect(result.equals(value[`_model_${name}`])).toBe(true);
      }
    }
  });

  test('host-object members are not accessors', () => {
    const value = parse('[1]');

    for (const name of ['constructor', 'toString', 'hasOwnProperty', 'valueOf', 'length', 'elements']) {
      if (name === 'length') {
        continue; // An array does have `.length`.
      }
      expect(() => Expression.parse(`value.${name}`).evaluate(env(value)))
        .toThrow(`Cannot get \`.${name}\` of a value of type \`array\`.`);
    }
    expect(() => Expression.parse('value.__proto__').evaluate(env(value)))
      .toThrow(FabrivalSyntaxError);
    for (const name of ['constructor', 'toString', 'hasOwnProperty', 'get', 'equals', 'bracket']) {
      expect(() => Expression.parse(`value.${name}()`).evaluate(env(value)))
        .toThrow(`Cannot call \`.${name}()\` on a value of type \`array\`.`);
    }
  });

  test('the base class defines only the model members every value has', () => {
    const modelNames = Object.getOwnPropertyNames(BaseFabricValue.prototype)
      .filter((n) => n.startsWith('_model_'))
      .sort();
    expect(modelNames).toStrictEqual(['_model_hashUsing', '_model_type']);
  });

  test('bracket access checks the key type', () => {
    expect('_model_[]' in int(1)).toBe(false);
    expect(() => Expression.parse('value[0]').evaluate(env(int(1)))).toThrow(FabrivalRuntimeError);
    expect(() => parse('{ 1: "x" }')['_model_[]'](int(1))).toThrow(FabrivalRuntimeError);
    expect(() => parse('[1]')['_model_[]'](str('0'))).toThrow(FabrivalRuntimeError);
    expect(() => parse('"ab"')['_model_[]'](str('0'))).toThrow(FabrivalRuntimeError);
    expect(() => parse('[:0x 00:]')['_model_[]'](str('0'))).toThrow(FabrivalRuntimeError);
    expect(() => parse('[1]')['_model_[]'](0n)).toThrow(FabrivalArgumentError);
  });

  test('bracket access checks the range', () => {
    expect(() => parse('[1]')['_model_[]'](int(1))).toThrow(FabrivalRuntimeError);
    expect(() => parse('[1]')['_model_[]'](int(-1))).toThrow(FabrivalRuntimeError);
    expect(() => parse('[void]')['_model_[]'](int(0))).toThrow(FabrivalRuntimeError);
    expect(() => parse('{ a: 1 }')['_model_[]'](str('b'))).toThrow(FabrivalRuntimeError);
    expect(parse('{ a: 1 }')['_model_[]'](str('a')).value).toBe(1n);
    expect(parse('[:0x 00ff:]')['_model_[]'](int(1)).value).toBe(255n);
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
    expect(() => new FabricInteger(1)).toThrow(FabrivalArgumentError);
    expect(() => new FabricFloat(1n)).toThrow(FabrivalArgumentError);
    expect(() => new FabricString(1)).toThrow(FabrivalArgumentError);
    expect(() => new FabricBytes([1])).toThrow(FabrivalArgumentError);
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
    expect(() => new FabricHash(sym('h'), new FabricBytes(new Uint8Array(0)))).toThrow(FabrivalArgumentError);
    expect(() => new FabricHash('h', new FabricBytes(new Uint8Array([1]))))
      .toThrow('`tag` must be of type `FabricSymbol`.');
    expect(() => new FabricHash(str('h'), new FabricBytes(new Uint8Array([1]))))
      .toThrow(FabrivalArgumentError);
  });

  test('bytes are copied in and out', () => {
    const source = new Uint8Array([1, 2, 3]);
    const bytes  = new FabricBytes(source);

    source[0] = 99;
    expect([...bytes.value]).toStrictEqual([1, 2, 3]);

    bytes.value[0] = 99;
    expect([...bytes.value]).toStrictEqual([1, 2, 3]);
    expect(bytes.length).toBe(3);
    expect(bytes.size).toBe(3);
  });

  test('records keep the last of duplicate keys and iterate in key order', () => {
    const record = new FabricRecord([['b', int(1)], ['a', int(2)], ['b', int(3)]]);

    expect(record.size).toBe(2);
    expect(record._model_size.value).toBe(2n);
    expect(record.sortedKeys).toStrictEqual(['a', 'b']);
    expect([...record.entries()].map(([k, v]) => [k, v.value])).toStrictEqual([['a', 2n], ['b', 3n]]);
    expect(record.getOrNull('b').value).toBe(3n);
    expect(record.getOrNull('c')).toBeNull();
  });

  test('model accessors yield values; implementation getters yield JS', () => {
    const instance = parse('#Donut@2 { filled: false }');
    expect(instance._model_tag).toBeInstanceOf(FabricSymbol);
    expect(instance._model_tag.string).toBe('Donut@2');
    expect(instance.tag).toBe(instance._model_tag);
    expect(instance.tag.equals(sym('Donut@2'))).toBe(true);
    expect(instance._model_payload).toBeInstanceOf(FabricRecord);
    expect(instance.payload).toBe(instance._model_payload);

    const hash = parse('[: h: AAEC :]');
    expect(hash._model_tag).toBeInstanceOf(FabricSymbol);
    expect(hash._model_tag.string).toBe('h');
    expect(hash.tag).toBe(hash._model_tag);
    expect(hash._model_bytes).toBeInstanceOf(FabricBytes);
    expect(hash.bytes).toBe(hash._model_bytes);
    expect(hash.bytes._model_length.value).toBe(3n);
    expect(hash.bytes.length).toBe(3);

    expect(parse('@s')._model_string.value).toBe('s');
    expect(parse('@s').string).toBe('s');
    expect(parse('[void, 1]')._model_length.value).toBe(2n);
    expect(parse('[void, 1]').length).toBe(2);
    expect(parse('[void, 1]')._model_size.value).toBe(1n);
    expect(parse('[void, 1]').size).toBe(1);
    expect(parse('"a\u{1f600}"')._model_length.value).toBe(2n);
    expect(parse('"a\u{1f600}"').length).toBe(2);
    expect(parse('"a\u{1f600}"')['_model_[]'](int(1)).value).toBe('\u{1f600}');
  });
});

describe('methods', () => {
  test('declare their arity as their parameter count', () => {
    expect(BaseFabricValue.prototype._model_hashUsing.length).toBe(1);
    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('fid1');
    expect(BaseFabricValue.DEFAULT_HASH_ALGORITHM).toBe('fid1');
  });

  test('hash algorithms register by class, once per name', () => {
    class Other {
      static NAME = 'fid1';
      static hash(value) { return Fid1.hash(value); }
    }
    class Twice {
      static NAME = 'test-twice';
      static hash(value) {
        return new FabricHash(sym('test-twice'), Fid1.hash(Fid1.hash(value)).bytes);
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

    const one = new FabricInteger(1n);

    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('test-twice');
    expect(one.hashUsing('test-twice').equals(Twice.hash(one))).toBe(true);
  });

  test('`.hash` is applied by the evaluator with its default, with no member of its own', () => {
    const value = new FabricInteger(1n);

    expect('_model_hash' in value).toBe(false);
    expect(Expression.parse('value.hash').evaluate(env(value), { defaultHashAlgorithm: 'fid1' })
      .equals(Fid1.hash(value))).toBe(true);
    expect(Expression.parse('value.hash').evaluate(env(value))
      .equals(Fid1.hash(value))).toBe(true);
  });

  test('`_model_hashUsing()` checks its argument, then hashes', () => {
    const value = new FabricInteger(1n);
    const hash  = value._model_hashUsing(sym('fid1'));

    expect(hash).toBeInstanceOf(FabricHash);
    expect(hash.tag.equals(sym('fid1'))).toBe(true);
    expect(hash.bytes.length).toBe(32);
    expect(hash.equals(value.hashUsing('fid1'))).toBe(true);
    expect(hash.equals(new FabricInteger(2n).hashUsing('fid1'))).toBe(false);
    expect(() => value._model_hashUsing(sym('md5')))
      .toThrow('Unknown hash algorithm: `md5`.');
    expect(() => value._model_hashUsing(str('fid1')))
      .toThrow('Argument 1 of `.hashUsing()` must be a value of type `symbol`; got `string`.');
    expect(() => value._model_hashUsing(str('fid1')))
      .toThrow(FabrivalRuntimeError);
    expect(() => value._model_hashUsing(FabricNull.INSTANCE))
      .toThrow(FabrivalRuntimeError);
    expect(() => value._model_hashUsing('fid1')).toThrow(FabrivalArgumentError);
  });
});

describe('depth and its limit', () => {
  const nestedArrays = (n) => {
    let v = FabricNull.INSTANCE;
    for (let i = 0; i < n; i++) {
      v = new FabricArray([v]);
    }
    return v;
  };

  const tag      = sym('T@1');
  const tooDeep  = (max) => new FabrivalArgumentError(`Nesting too deep: more than ${max} levels.`);

  describe('.MAX_DEPTH', () => {
    test('is 2^10, the depth FVJ1 guarantees', () => {
      expect(BaseFabricValue.MAX_DEPTH).toBe(1024);
    });

    test('is lowered while a `_testing_withMaxDepth()` function runs, and restored after', () => {
      const max = BaseFabricValue._testing_withMaxDepth(
        3, () => BaseFabricValue.MAX_DEPTH);

      expect(max).toBe(3);
      expect(BaseFabricValue.MAX_DEPTH).toBe(1024);
    });

    test('is restored when a `_testing_withMaxDepth()` function throws', () => {
      expect(() => BaseFabricValue._testing_withMaxDepth(3, () => {
        throw new Error('boom');
      })).toThrow('boom');
      expect(BaseFabricValue.MAX_DEPTH).toBe(1024);
    });
  });

  describe('.depth', () => {
    test.each`
    text                                  | depth
    ${'1'}                                | ${0}
    ${'"x"'}                              | ${0}
    ${'[: 0x 01 :]'}                      | ${0}
    ${'##keyPair { algorithm: "A", publicKey: [: 0x 01 :], privateKey: [: 0x 02 :] }'} | ${0}
    ${'[]'}                               | ${1}
    ${'{}'}                               | ${1}
    ${'[1, 2]'}                           | ${1}
    ${'[[]]'}                             | ${2}
    ${'[void * 3, [[1]], [2]]'}           | ${3}
    ${'{ a: [], b: { c: [] } }'}          | ${3}
    ${'#T@1(1)'}                          | ${1}
    ${'#T@1 []'}                          | ${2}
    ${'#T@1 { message: "x" }'}            | ${2}
    ${'#T@1(#T@1([]))'}                   | ${3}
    `('of `$text` is $depth', ({ text, depth }) => {
      expect(parse(text).depth).toBe(depth);
    });

    test('of an array made by a builder counts its deepest element', () => {
      const builder = new FabricArray.Builder();

      builder.addElement(int(1));
      builder.addHoles(5);
      builder.addElement(nestedArrays(4));
      builder.addElement(str('x'));

      expect(builder.build().depth).toBe(5);
      expect(builder.build().depth).toBe(1);
    });

    test('of an array made from a sparse JS array counts its deepest element', () => {
      const elements = [];

      elements[0]    = int(1);
      elements[5000] = nestedArrays(3);

      expect(new FabricArray(elements).depth).toBe(4);
    });

    test('of a globals counts the three levels it holds its arguments in', () => {
      const globals = FabricGlobals.from({ env: {}, argv: [], args: [int(1)] });

      expect(globals.depth).toBe(3);
    });
  });

  describe('construction', () => {
    test('makes a value as deep as the limit', () => {
      expect(nestedArrays(1024).depth).toBe(1024);
    });

    test.each`
    what                             | make
    ${'an array'}                    | ${(v) => new FabricArray([v])}
    ${'a sparse array'}              | ${(v) => { const a = []; a[9000] = v; return new FabricArray(a); }}
    ${'a record'}                    | ${(v) => new FabricRecord([['a', int(1)], ['b', v]])}
    ${'an instance'}                 | ${(v) => new FabricInstance(tag, v)}
    ${'an array, by a builder'}      | ${(v) => { const b = new FabricArray.Builder(); b.addElement(v); return b.build(); }}
    `('refuses $what one level past the limit', ({ make }) => {
      BaseFabricValue._testing_withMaxDepth(3, () => {
        expect(make(nestedArrays(2)).depth).toBe(3);
        expect(() => make(nestedArrays(3))).toThrow(tooDeep(3));
      });
    });

    test('refuses an array one level past the real limit', () => {
      expect(() => new FabricArray([nestedArrays(1024)]))
        .toThrow(tooDeep(1024));
    });

    test('refuses a too-deep element as a builder is given it', () => {
      BaseFabricValue._testing_withMaxDepth(3, () => {
        const builder = new FabricArray.Builder();

        builder.addElement(nestedArrays(2));
        expect(() => builder.addElement(nestedArrays(3))).toThrow(tooDeep(3));
        expect(builder.build().depth).toBe(3);
      });
    });

    test('refuses even an empty container past a limit of zero', () => {
      BaseFabricValue._testing_withMaxDepth(0, () => {
        expect(() => new FabricArray([])).toThrow(tooDeep(0));
        expect(() => new FabricArray.Builder().build()).toThrow(tooDeep(0));
        expect(() => new FabricRecord([])).toThrow(tooDeep(0));
        expect(() => new FabricInstance(tag, int(1))).toThrow(tooDeep(0));
      });
    });
  });

  describe('equality at the limit', () => {
    test('compares values as deep as the limit', () => {
      expect(nestedArrays(1024).equals(nestedArrays(1024))).toBe(true);
      expect(nestedArrays(1024).equals(nestedArrays(1023))).toBe(false);
    });
  });
});
