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
