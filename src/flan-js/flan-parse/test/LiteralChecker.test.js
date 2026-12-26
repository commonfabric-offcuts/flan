import { FlanSyntaxError } from '@this/error';
import { FlanParser } from '@this/flan-parse';

const parse = (text) => FlanParser.parseExpression(text);

describe('a literal of which no value can be made', () => {
  test.each`
    text                         | message
    ${'#(3)(1)'}                 | ${'1:3: Pickle tag must be a `Symbol`; got a value of class `Int`.'}
    ${'#T@1(void)'}              | ${'1:6: Cannot use an expression which produces `void` as the pickle payload.'}
    ${'#quant(m: "x")'}          | ${'1:11: Quant value must be an `Int` or a `Float`; got a value of class `String`.'}
    ${'#quant((x): ("x"))'}      | ${'1:14: Quant value must be an `Int` or a `Float`; got a value of class `String`.'}
    ${'#hash[(3): x]'}           | ${'1:8: Hash tag must be a `Symbol`; got a value of class `Int`.'}
    ${'#char(void)'}             | ${'1:7: Cannot use an expression which produces `void` as the char content.'}
    ${'#char([(97)])'}           | ${'1:7: Char content must be a `Char`, an `Int`, a `String`, or a `Symbol`; got a value of class `Array`.'}
    ${'#.("m")()'}               | ${'1:4: Message name must be a `Symbol`; got a value of class `String`.'}
    ${'#.m(x, void)'}            | ${'1:8: Cannot use an expression which produces `void` as a message argument.'}
    ${'#.m(k: void)'}            | ${'1:8: Cannot use an expression which produces `void` as a keyword argument.'}
    ${'#.m(...[1, hole])'}       | ${'1:8: Arguments must not have holes; index 1 is a hole.'}
    ${'#.(3)(...3)'}             | ${'1:4: Message name must be a `Symbol`; got a value of class `Int`.'}
    ${'#.(3)(1 2)'}              | ${'1:9: Unexpected token `2`; expected `,` or `)`.'}
    ${'[x, void]'}               | ${'1:5: Cannot use an expression which produces `void` as an array element.'}
    ${'[hole * "x"]'}            | ${'1:9: Hole count must be a positive integer.'}
    ${'[hole * (-1)]'}           | ${'1:10: Hole count must be a positive integer.'}
    ${'[hole * (4294967296)]'}   | ${'1:10: Array too long: more than 4294967295 elements.'}
    ${'[x, hole * 4294967295]'}  | ${'1:12: Array too long: more than 4294967295 elements.'}
    ${'[?x, 1, hole * 4294967295]'} | ${'1:16: Array too long: more than 4294967295 elements.'}
    ${'[hole * 4294967295, 1]'}  | ${'1:21: Array too long: more than 4294967295 elements.'}
    ${'[hole * 4294967295, x]'}  | ${'1:21: Array too long: more than 4294967295 elements.'}
    ${'[..."ab", hole * (4294967294)]'} | ${'1:11: Array too long: more than 4294967295 elements.'}
    ${'[...{ a: 1, b: 2 }, hole * (4294967294)]'} | ${'1:21: Array too long: more than 4294967295 elements.'}
    ${'[("a"): x]'}              | ${'1:3: Index must be an `Int`; got a value of class `String`.'}
    ${'[(-1): hole]'}            | ${'1:3: An indexed entry\'s index must not be negative; got `-1`.'}
    ${'[4294967295: x]'}         | ${'1:2: Array too long: more than 4294967295 elements.'}
    ${'[x, ...3]'}               | ${'1:8: Cannot convert a value of class `Int` to class `Array`.'}
    ${'{ (3): x }'}              | ${'1:4: Record key must be a `Symbol` or a `String`; got a value of class `Int`.'}
    ${'{ (3): delete }'}         | ${'1:4: Record key must be a `Symbol` or a `String`; got a value of class `Int`.'}
    ${'{ a: void }'}             | ${'1:6: Cannot use an expression which produces `void` as a record\'s value.'}
    ${'{ ...[1] }'}              | ${'1:6: Cannot convert a value of class `Array` to class `Record`: element 0 is not a `{ key, value }` record.'}
    ${'[void, ...3]'}            | ${'1:2: Cannot use an expression which produces `void` as an array element.'}
    ${'f(...3)'}                 | ${'1:6: Cannot convert a value of class `Int` to class `Array`.'}
    ${'f(...: "x")'}             | ${'1:8: Cannot convert a value of class `String` to class `Record`.'}
    ${'f((3): 1)'}               | ${'1:4: Record key must be a `Symbol` or a `String`; got a value of class `Int`.'}
  `('is a syntax error: $text', ({ text, message }) => {
    expect(() => parse(text)).toThrow(message);
    expect(() => parse(text)).toThrow(FlanSyntaxError);
  });

  test('is one if its key is too long for a symbol', () => {
    expect(() => parse(`{ ("${'a'.repeat(1025)}"): 1 }`))
      .toThrow('1:4: `symbol` too long: more than 1024 code points.');
    expect(() => parse(`{ ("${'a'.repeat(1024)}"): 1 }`)).not.toThrow();
    // The record may be without these.
    expect(() => parse(`{ ("${'a'.repeat(1025)}"): ?x }`)).not.toThrow();
    expect(() => parse(`{ ("${'a'.repeat(1025)}"): delete }`)).not.toThrow();
    expect(() => parse(`f(("${'a'.repeat(1025)}"): ?x)`)).not.toThrow();
  });
});

describe('a literal whose value can be made, or may be', () => {
  test.each([
    '#quant((@m): (1))', '#quant(m: "1"[0])', '#(@"bad tag!")(1)',
    '#char("a" + 1)', '#.(@m)(?void, k: ?void)', '[hole * (0)]',
    '[hole * 4294967295]', '[hole * 4294967295, ...x]',
    '[...x, hole * 4294967295]', '[hole * 4294967295, ?x]',
    '[hole * 4294967295, hole * (x)]', '[hole * 4294967295, 4: x]',
    '[..."a😀", hole * (4294967293)]', '[...{ a: 1 }, hole * (4294967294)]',
    '[4294967294: x]', '[(0): ?void]', '[?void]',
    '[void ?? 1]', '[(void) ?? 1]', '[void?]', '[..."ab"]', '[...{ a: 1 }]',
    '[...#0x[01]]', '{ a: 1, ("a"): 2 }', '{ a: ?void }',
    '{ ...[{ key: @a, value: 1 }] }', 'f(void)', 'f(...[1])',
    '[block k {}]', '`$quote{1}`'
  ])('is no syntax error: `%s`', (text) => {
    expect(() => parse(text)).not.toThrow();
  });
});
