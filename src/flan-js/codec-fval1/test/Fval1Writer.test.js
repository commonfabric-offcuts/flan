import {
  CutLimits, Fval1Parser, Fval1Stringifier, Fval1Writer
} from '@this/codec-fval1';
import {
  FabricArray, FabricBlob, FabricHash, FabricInt, FabricIota, FabricNull,
  FabricPickle, FabricQuant, FabricRecord, FabricSymbol, FabricUserClass,
  FabricUserObject
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { SpanSink, TextSink } from '@this/output';
import { StringUtil } from '@this/util';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

describe('`Fval1Writer`', () => {
  const one      = new FabricInt(1n);
  const pickle   = new FabricPickle(new FabricSymbol('Odd Tag'), one);

  test('writes as FVAL1 does, given only a sink', () => {
    const value = new FabricRecord([['a', new FabricArray([one])]]);
    const out   = new TextSink();

    new Fval1Writer(out).writeIndented(value);
    expect(out.text).toBe(Fval1Stringifier.stringify(value));
    expect(() => new Fval1Writer(new TextSink()).writeCompact(pickle))
      .toThrow(FlanRuntimeError);
  });

  test('writes tags with the function it is given, and to the depth it is given', () => {
    const tagText = (tag, kind) => `<${tag}:${kind}>`;
    const out     = new TextSink();
    const sym     = (s) => new FabricSymbol(s);

    new Fval1Writer(out, 2, tagText).writeCompact(new FabricArray([
      pickle,
      new FabricHash(sym('a b'), new FabricBlob(new Uint8Array([1]))),
      new FabricQuant(sym('c d'), one)
    ]));
    expect(out.text).toBe('[#<Odd Tag:pickle>(1),#base64[<a b:hash>:AQ],#quant(<c d:quantUnit>:1)]');
    expect(() => new Fval1Writer(new TextSink(), 1, tagText)
      .writeCompact(new FabricArray([pickle])))
      .toThrow(FlanRuntimeError);
  });
});

describe('`Fval1Writer`, writing objects', () => {
  /**
   * Makes a stand-in for an object of a user-defined class.
   *
   * @param {Array<[string, *]>} entries Its state.
   * @param {string} [name] The name of its class.
   * @returns {*} The object.
   */
  const objectWith = (entries, name = 'P') => {
    const cls = new FabricUserClass(new FabricIota(4n, name), name, [], false,
      () => FabricNull.INSTANCE, new FabricIota(6n, `metaclass ${name}`));
    const obj = new FabricUserObject(new FabricIota(5n, name), cls);

    obj.setUp(new Map(entries.map(([k, value]) => [k, { value }])),
      new Map());
    return obj;
  };

  /**
   * Writes a value in compact form, with identity.
   *
   * @param {*} value The value.
   * @param {Array<[*, FabricRecord]>} [states] The objects to write with a
   *   state, and the state of each.
   * @param {Array<*>} [labeled] The values to label.
   * @returns {string} The text.
   */
  const write = (value, states = [], labeled = []) => {
    const out = new TextSink();

    new Fval1Writer(out, 10, undefined, () => ({
      repeated: new Set(labeled), states: new Map(states)
    })).writeCompact(value);
    return out.text;
  };

  test('writes the state it is given for an object, and no other', () => {
    const obj   = objectWith([['x', new FabricInt(1n)]]);
    const state = new FabricRecord([['y', new FabricInt(2n)]]);

    expect(write(obj)).toBe('#P(5)');
    expect(write(obj, [[obj, state]])).toBe('#P(5) {y:2}');
    expect(write(obj, [[obj, new FabricRecord([])]])).toBe('#P(5) {}');
  });

  test('labels the values it is given to label, numbered as they are written', () => {
    const obj   = objectWith([]);
    const iota  = new FabricIota(7n);
    const state = new FabricRecord([['i', iota], ['me', obj]]);
    const value = new FabricArray([iota, obj, obj, iota]);

    expect(write(value)).toBe('[#Iota(7),#P(5),#P(5),#Iota(7)]');
    expect(write(value, [], [obj]))
      .toBe('[#Iota(7),#1=#P(5),#1,#Iota(7)]');
    expect(write(value, [[obj, state]], [obj, iota]))
      .toBe('[#1=#Iota(7),#2=#P(5) {i:#1,me:#2},#2,#1]');
  });

  test('makes the walk once, when it reaches the first object, and not for a value with none', () => {
    const obj  = objectWith([]);
    const out  = new TextSink();
    const seen = [];
    const walk = () => {
      seen.push(out.text);
      return { repeated: new Set(), states: new Map() };
    };

    new Fval1Writer(out, 10, undefined, walk)
      .writeCompact(new FabricArray([new FabricInt(1n), obj, obj]));
    expect(out.text).toBe('[1,#P(5),#P(5)]');
    expect(seen).toStrictEqual(['[1,']);

    new Fval1Writer(new TextSink(), 10, undefined, walk)
      .writeCompact(new FabricArray([new FabricInt(1n)]));
    expect(seen.length).toBe(1);
  });

  test('writes an object by its class and its sequence number, and a class as `#Class(...)`', () => {
    const obj  = objectWith([]);
    const anon = objectWith([], '(anonymous)');

    expect(write(obj)).toBe('#P(5)');
    expect(write(obj.userClass)).toBe('#Class(P)');
    expect(write(obj.userClass.metaclass))
      .toBe('#Class("metaclass P")');
    expect(write(anon)).toBe('#"(anonymous)"(5)');
    expect(write(anon.userClass)).toBe('#Class("(anonymous)")');
  });
});

describe('`Fval1Writer`, cutting a value short', () => {
  /**
   * Writes a value cut short past some limits.
   *
   * @param {string|BaseFabricValue} given The value, or its FVAL1.
   * @param {Partial<{ maxDepth: number, maxItems: number, maxLength: number }>}
   *   limits The limits, with none for each which is not given.
   * @returns {[string, string]} Its compact and its indented text.
   */
  const write = (given, limits) => {
    const value     =
      (typeof given === 'string') ? Fval1Parser.parseOne(given) : given;
    const compact   = new TextSink();
    const indented  = new TextSink();
    const cutLimits = new CutLimits(limits.maxDepth ?? Infinity,
      limits.maxItems ?? Infinity, limits.maxLength ?? Infinity);
    const writerTo  = (out) =>
      new Fval1Writer(out, undefined, undefined, null, cutLimits);

    writerTo(compact).writeCompact(value);
    writerTo(indented).writeIndented(value);

    return [compact.text, indented.text];
  };

  test('cuts the items of a container, and not one with just as many', () => {
    expect(write('[1, 2]', { maxItems: 2 })).toStrictEqual(
      ['[1,2]', '[\n  1,\n  2\n]']);
    expect(write('[1, 2, 3, 4]', { maxItems: 2 })).toStrictEqual(
      ['[1,2,...size 4]', '[\n  1,\n  2,\n  ... size 4\n]']);
    expect(write('{ a: 1, b: 2 }', { maxItems: 2 })).toStrictEqual(
      ['{a:1,b:2}', '{\n  a: 1,\n  b: 2\n}']);
    expect(write('{ a: 1, b: 2, c: 3 }', { maxItems: 2 })).toStrictEqual(
      ['{a:1,b:2,...size 3}', '{\n  a: 1,\n  b: 2,\n  ... size 3\n}']);
    expect(write('#T@1 [1, 2]', { maxItems: 1 })).toStrictEqual(
      ['#T@1[1,...size 2]', '#T@1 [\n  1,\n  ... size 2\n]']);
  });

  test('counts a run of holes as one item, and no hole in the size', () => {
    expect(write('[hole * 5, 1, 2]', { maxItems: 2 })[0])
      .toBe('[hole*5,1,...size 2]');
    expect(write('[1, hole * 5, 2]', { maxItems: 1 })[0]).toBe('[1,...size 2]');
    expect(write('[[hole * 5]]', { maxDepth: 1 })[0]).toBe('[[...size 0]]');
  });

  test('counts the positional and keyword arguments of a message together', () => {
    const text = '#.m(1, 2, a: 3, b: 4)';

    expect(write(text, { maxItems: 4 })[0]).toBe('#.m(1,2,a:3,b:4)');
    expect(write(text, { maxItems: 3 })).toStrictEqual(
      ['#.m(1,2,a:3,...size 4)', '#.m(\n  1,\n  2,\n  a: 3,\n  ... size 4\n)']);
    expect(write(text, { maxItems: 2 })[0]).toBe('#.m(1,2,...size 4)');
    expect(write(text, { maxItems: 1 })[0]).toBe('#.m(1,...size 4)');
  });

  test('cuts what is nested too deep, on one line', () => {
    const text = '[[1, 2], { a: 1 }, #T@1(1), #U@1 {}, [], {}, #.m(1), #.n()]';

    expect(write(text, { maxDepth: 1 })).toStrictEqual([
      '[[...size 2],{...size 1},#T@1(...),#U@1(...),[],{},#.m(...size 1),#.n()]',
      '[\n  [... size 2],\n  { ... size 1 },\n  #T@1(...),\n  #U@1(...),\n'
        + '  [],\n  {},\n  #.m(... size 1),\n  #.n()\n]'
    ]);
    // A message is two levels.
    expect(write(text, { maxDepth: 2 })[0])
      .toBe('[[1,2],{a:1},#T@1(1),#U@1{},[],{},#.m(...size 1),#.n()]');
    expect(write(text, { maxDepth: 3 })[0])
      .toBe('[[1,2],{a:1},#T@1(1),#U@1{},[],{},#.m(1),#.n()]');
    expect(write('#T@1 [1]', { maxDepth: 1 })[0]).toBe('#T@1[...size 1]');
  });

  test('cuts a string by code points, saying so after its quotes', () => {
    expect(write('"abc"', { maxLength: 3 })[0]).toBe('"abc"');
    expect(write('{ a: "abcde" }', { maxLength: 3 })).toStrictEqual(
      ['{a:"abc"(...size 5)}', '{\n  a: "abc"(... size 5)\n}']);
    expect(write('"\u{1f600}\u{1f601}\u{1f602}x"', { maxLength: 2 })[0])
      .toBe('"\u{1f600}\u{1f601}"(...size 4)');
    expect(write('"\u{1f600}\u{1f601}"', { maxLength: 2 })[0])
      .toBe('"\u{1f600}\u{1f601}"');
  });

  test('cuts a string with split surrogate pairs by code points too', () => {
    const text = '"a\\u{d83d, de00}b\\u{d83d, ffff, de00}"';

    expect([1, 2, 3, 4, 5, 6, 7].map(
      (maxLength) => write(text, { maxLength })[0])).toStrictEqual([
      '"a"(...size 7)',
      '"a\\u{d83d}"(...size 7)',
      '"a\\u{d83d,de00}"(...size 7)',
      '"a\\u{d83d,de00}b"(...size 7)',
      '"a\\u{d83d,de00}b\\u{d83d}"(...size 7)',
      '"a\\u{d83d,de00}b\\u{d83d}\uffff"(...size 7)',
      '"a\\u{d83d,de00}b\\u{d83d}\uffff\\u{de00}"'
    ]);
  });

  test('writes a string which is cut on several lines if what is left has them', () => {
    expect(write('["ab\\ncd\\n"]', { maxLength: 4 })[1])
      .toBe('[\n  """\n    ab\n    c\n    -"""(... size 6)\n]');
    expect(write('"ab\\ncd"', { maxLength: 3 })[1])
      .toBe('"""\nab\n"""(... size 5)');
    expect(write('"ab\\ncd"', { maxLength: 2 })[1]).toBe('"ab"(... size 5)');
  });

  test('cuts a `blob` by bytes, within its brackets', () => {
    const blob = (n) => `#0x[${'00'.repeat(n)}]`;
    const line = '00000000 '.repeat(7) + '00000000';

    expect(write(blob(6), { maxLength: 6 })[0]).toBe(blob(6));
    expect(write(blob(9), { maxLength: 6 })).toStrictEqual(
      ['#0x[000000000000...size 9]', '#0x[00000000 0000 ... size 9]']);
    expect(write(blob(80), { maxLength: 32 })[1])
      .toBe(`#0x[${line} ... size 80]`);
    expect(write(blob(80), { maxLength: 36 })[1])
      .toBe(`#0x[\n  ${line}\n  00000000\n  ... size 80\n]`);
  });

  test('writes a `blob` made of others as it does one made at once', () => {
    const bytes = Uint8Array.from({ length: 3000 }, (_unused, i) => i & 0xff);
    const long  = new FabricBlob(bytes);
    const made  = long._model_concat([new FabricBlob(Uint8Array.of(5)), long]);
    const whole = new FabricBlob(Uint8Array.from([...bytes, 5, ...bytes]));

    for (const maxLength of [10, 3000, 3001, 3010, 6000, 6001, Infinity]) {
      expect(write(made, { maxLength }))
        .toStrictEqual(write(whole, { maxLength }));
    }
  });

  test('throws for a `blob` too long to write, before it gathers the bytes', () => {
    const blob  = new FabricBlob(new Uint8Array(100));
    const hash  = new FabricHash(new FabricSymbol('fid1'), blob);
    const saved = FabricBlob.prototype._unsafe_borrowBuffer;

    FabricBlob.prototype._unsafe_borrowBuffer = () => {
      throw new Error('The bytes were asked for.');
    };

    try {
      StringUtil._testing_withMaxLength(100, () => {
        const error = FlanRuntimeError.cannotWriteTooLong(100);

        expect(() => new Fval1Writer(new TextSink()).writeCompact(blob))
          .toThrow(error);
        expect(() => new Fval1Writer(new TextSink()).writeCompact(hash))
          .toThrow(error);
        expect(() => new Fval1Writer(new TextSink()).writeIndented(hash))
          .toThrow(error);
      });
    } finally {
      FabricBlob.prototype._unsafe_borrowBuffer = saved;
    }
  });

  test('writes the start of a `blob` as long as one may be', () => {
    let blob = new FabricBlob(new Uint8Array(2 ** 16));

    while (blob.length < (2 ** 31)) {
      blob = blob._model_concat([blob]);
    }

    expect(write(blob, { maxLength: 2 })).toStrictEqual(
      ['#0x[0000...size 2147483648]', '#0x[0000 ... size 2147483648]']);
  });

  test('writes what stands for a part as one `keyword` span', () => {
    const out = new SpanSink();

    new Fval1Writer(out, undefined, undefined, null, new CutLimits(1, 1, 1))
      .writeCompact(Fval1Parser.parseOne('["xy", 2]'));
    expect(out.spans.map((span) => [span.kind.name, span.text])).toStrictEqual([
      ['delimiter', '['], ['string', '"x"'], ['delimiter', '('],
      ['keyword', '...size 2'], ['delimiter', ')'], ['punctuation', ','],
      ['keyword', '...size 2'], ['delimiter', ']']
    ]);
  });
});
