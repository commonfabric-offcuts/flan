import { Fval1Stringifier, Fval1Writer } from '@this/codec-fval1';
import {
  FabricArray, FabricBlob, FabricHash, FabricInt, FabricIota, FabricNull,
  FabricPickle, FabricQuant, FabricRecord, FabricSymbol, FabricUserClass,
  FabricUserObject
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { TextSink } from '@this/output';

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
    expect(out.text).toBe('[#<Odd Tag:pickle>(1),#base64[<a b:hash>:AQ],#quant[<c d:quantUnit>:1]]');
    expect(() => new Fval1Writer(new TextSink(), 1, tagText)
      .writeCompact(new FabricArray([pickle])))
      .toThrow(FlanRuntimeError);
  });
});

describe('Fval1Writer, writing state', () => {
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
   * Writes a value in compact form, with identity, and with state or not.
   *
   * @param {*} value The value.
   * @param {boolean} state Whether to write state.
   * @returns {string} The text.
   */
  const write = (value, state) => {
    const out = new TextSink();

    new Fval1Writer(out, 10, undefined, true, state).writeCompact(value);
    return out.text;
  };

  test('writes an object\'s state only when asked, `void`s left out', () => {
    const obj = objectWith([['x', new FabricInt(1n)], ['y', null]]);

    expect(write(obj, false)).toBe('#P(5)');
    expect(write(obj, true)).toBe('#P(5) {x:1}');
  });

  test('writes an object by its class and its sequence number, and a class as `#Class(...)`', () => {
    const obj  = objectWith([]);
    const anon = objectWith([], '(anonymous)');

    expect(write(obj, false)).toBe('#P(5)');
    expect(write(obj.userClass, false)).toBe('#Class(P)');
    expect(write(obj.userClass.metaclass, false))
      .toBe('#Class("metaclass P")');
    expect(write(anon, false)).toBe('#"(anonymous)"(5)');
    expect(write(anon.userClass, false)).toBe('#Class("(anonymous)")');
  });
});
