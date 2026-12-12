import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricMessage, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError } from '@this/error';

/** @typedef {import('@this/data-model').FabricArray} FabricArray */

const sym   = (s) => new FabricSymbol(s);
const parse = (text) => Fval1Parser.parseOne(text);
const array = (text) => /** @type {FabricArray} */ (parse(text));

describe('FabricMessage', () => {
  test('holds its name and its arguments, and is frozen', () => {
    const name     = sym('round');
    const args     = array('[2]');
    const keywords = /** @type {FabricRecord} */ (parse('{ mode: @half }'));
    const m        = new FabricMessage(name, args, keywords);

    expect(m.typeName).toBe('message');
    expect(m.name).toBe(name);
    expect(m.args).toBe(args);
    expect(m.keywords).toBe(keywords);
    expect(m['_model_get name']()).toBe(name);
    expect(m['_model_get args']()).toBe(args);
    expect(m['_model_get keywords']()).toBe(keywords);
    expect(m['_model_get type']().equals(sym('message'))).toBe(true);
    expect(Object.isFrozen(m)).toBe(true);
  });

  test('has no keyword arguments when given none', () => {
    const m = new FabricMessage(sym('m'), array('[1]'));

    expect(m.keywords.size).toBe(0);
    expect(m.equals(parse('#.m(1)'))).toBe(true);
  });

  test.each`
    name                     | args                          | keywords                | message
    ${'m'}                   | ${parse('[]')}                | ${parse('{}')}          | ${'`name` must be of type `FabricSymbol`.'}
    ${new FabricString('m')} | ${parse('[]')}                | ${parse('{}')}          | ${'`name` must be of type `FabricSymbol`.'}
    ${sym('m')}              | ${[]}                         | ${parse('{}')}          | ${'`args` must be of type `FabricArray`.'}
    ${sym('m')}              | ${parse('{}')}                | ${parse('{}')}          | ${'`args` must be of type `FabricArray`.'}
    ${sym('m')}              | ${parse('[1, hole]')}         | ${parse('{}')}          | ${'`args` must have no holes.'}
    ${sym('m')}              | ${parse('[]')}                | ${parse('[]')}          | ${'`keywords` must be of type `FabricRecord`.'}
    ${sym('m')}              | ${parse('[]')}                | ${null}                 | ${'`keywords` must be of type `FabricRecord`.'}
  `('throws an argument error for parts of the wrong types: $message', ({ name, args, keywords, message }) => {
    expect(() => new FabricMessage(name, args, keywords)).toThrow(FlanArgError);
    expect(() => new FabricMessage(name, args, keywords)).toThrow(message);
  });

  test.each`
    a                       | b                       | equal
    ${'#.m(1, k: 2)'}       | ${'#.m(1, k: 2)'}       | ${true}
    ${'#.m(1, a: 1, b: 2)'} | ${'#.m(1, b: 2, a: 1)'} | ${true}
    ${'#.m()'}              | ${'#."m"()'}            | ${true}
    ${'#.m(nan)'}           | ${'#.m(nan)'}           | ${true}
    ${'#.m(1)'}             | ${'#.m(1.0)'}           | ${false}
    ${'#.m(1)'}             | ${'#.n(1)'}             | ${false}
    ${'#.m(1)'}             | ${'#.m(k: 1)'}          | ${false}
    ${'#.m(k: 1)'}          | ${'#.m(j: 1)'}          | ${false}
    ${'#.m(1)'}             | ${'[1]'}                | ${false}
    ${'#.m()'}              | ${'#Message@1 { args: [], keywords: {}, name: "m" }'} | ${false}
  `('`$a` equals `$b`: $equal', ({ a, b, equal }) => {
    expect(parse(a).equals(parse(b))).toBe(equal);
    expect(parse(b).equals(parse(a))).toBe(equal);
  });

  test.each`
    a                 | b
    ${'#.a()'}        | ${'#.b()'}
    ${'#.a(k: 9)'}    | ${'#.a([])'}
    ${'#.a(1)'}       | ${'#.a(1, k: 0)'}
    ${'#.a(1, k: 0)'} | ${'#.a(1, 2)'}
    ${'#.a(j: 1)'}    | ${'#.a(k: 1)'}
    ${'#.b()'}        | ${'#."op +"()'}
  `('orders `$a` before `$b`', ({ a, b }) => {
    expect(parse(a).compare(parse(b))).toBe(-1);
    expect(parse(b).compare(parse(a))).toBe(1);
  });

  test('is a container, and so are its arguments', () => {
    expect(FabricMessage.IS_CONTAINER).toBe(true);
    expect(new FabricMessage(sym('m'), array('[1]'), new FabricRecord([]))
      .equals(parse('#.m(1)'))).toBe(true);
  });
});
