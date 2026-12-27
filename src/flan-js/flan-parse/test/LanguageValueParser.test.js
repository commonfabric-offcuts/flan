import {
  FabricArray, FabricBlob, FabricHash, FabricInt, FabricPickle, FabricQuant,
  FabricSymbol
} from '@this/data-model';
import { FlanInternalError, FlanSyntaxError } from '@this/error';
import { Call, Literal } from '@this/flan-ast';
import { BaseValueParser } from '@this/fval-syntax';

import { LanguageValueParser } from '#p/LanguageValueParser';
import { NodeBox } from '#p/NodeBox';

/**
 * The parser, with no expressions but values between brackets or parentheses.
 */
class ValuesParser extends LanguageValueParser {
  /** @override */
  _impl_parseExpression() {
    return this._impl_parseBracketExpression();
  }

  /** @override */
  _impl_parseBracketExpression() {
    const start = this._prot_stream.position;
    const value = /** @type {*} */ (this.parseValue());

    return Literal.of(value, this._prot_spanOf(start));
  }
}

// A computed value comes back in a `NodeBox` (see that class), which we open.
const parse = (text) => {
  const result = new ValuesParser(text).parseValue();

  return (result instanceof NodeBox) ? result.node : result;
};

describe('LanguageValueParser', () => {
  test('is a value parser', () => {
    expect(new LanguageValueParser('1')).toBeInstanceOf(BaseValueParser);
  });

  test.each`
    text                    | message
    ${'{ a: 1, a: 2 }'}     | ${'1:9: Duplicate key: `a`.'}
    ${'[{ a: 1, "a": 2 }]'} | ${'1:10: Duplicate key: `a`.'}
  `('throws a syntax error for a duplicate key in a record literal: $text', ({ text, message }) => {
    expect(() => parse(text)).toThrow(message);
    expect(() => parse(text)).toThrow(FlanSyntaxError);
  });

  test('reads a record key in the tag syntax, as FVAL1 does', () => {
    const record = parse('{ Tag@1: 1, com.example.Thing@2: 2, a: 3, 10: 4 }');

    expect([...record.keys()])
      .toStrictEqual(['10', 'Tag@1', 'a', 'com.example.Thing@2']);
    expect(() => parse('{ a.b: 1 }')).toThrow('1:3: Invalid record key: `a.b`.');
    expect(() => parse('{ a .b@1: 1 }'))
      .toThrow('1:5: Unexpected token `.`; expected `:`.');
    expect(() => parse('{ @sym: 1 }'))
      .toThrow('1:3: Unexpected token `@sym`; expected a record key.');
  });

  test('reads an identifier record key within the length limit only', () => {
    // The tokenizer flags the first as an identifier (`Token`'s
    // `isIdentifier`), and not the second, which `TagSyntax` tests and finds
    // too long, a syntax error.
    const name = (n) => 'a'.repeat(n);

    expect([...parse(`{ ${name(100)}: 1 }`).keys()]).toStrictEqual([name(100)]);
    expect(() => parse(`{ ${name(101)}: 1 }`))
      .toThrow(`1:3: Invalid record key: \`${name(101)}\`.`);
  });

  test('reads an unquoted tag within the size limits only', () => {
    const parts = (n) => Array.from({ length: n }, () => 'a').join('.');
    const name  = 'a'.repeat(101);

    expect(parse(`#${parts(10)}[1]`).tag.string).toBe(parts(10));
    expect(parse(`#${parts(10)}@1[1]`).tag.string).toBe(`${parts(10)}@1`);
    expect(parse(`#base64 [${parts(10)}: AQ]`).tag.string).toBe(parts(10));
    expect(() => parse(`#base64 [${parts(11)}: AQ]`))
      .toThrow(`1:10: Invalid tag: \`${parts(11)}\`.`);
    expect(() => parse(`#${parts(11)}@1[1]`))
      .toThrow(`1:2: Invalid tag: \`${parts(11)}@1\`.`);
    expect(() => parse(`#${parts(11)}[1]`))
      .toThrow(`1:2: Invalid tag: \`${parts(11)}\`.`);
    expect(() => parse(`#${name}[1]`)).toThrow(`1:2: Invalid tag: \`${name}\`.`);
    expect(() => parse('#a.b@12345678901[1]'))
      .toThrow('1:2: Invalid tag version: `a.b@12345678901`.');
    expect(parse(`#"${name}"[1]`).tag.string).toBe(name);
  });

  test('reads `delete` as a record entry\'s value, making the record the calls it desugars to', () => {
    const call = parse('{ a: 1, b: delete }');

    expect(call).toBeInstanceOf(Call);
    expect(call.name).toBe('without');
    // An array with a computed value in it is the call it desugars to.
    expect(parse('[{ a: delete }]')).toBeInstanceOf(Call);
    expect(parse('{ a: [hole] }').typeName).toBe('record');
  });

  test('leaves the expression inside a part to a subclass', () => {
    expect(() => new LanguageValueParser('[(1)]').parseValue())
      .toThrow(FlanInternalError);
    expect(parse('[1]').typeName).toBe('array');
  });

  test('leaves the expression in a pickle payload\'s parentheses to a subclass', () => {
    expect(() => new LanguageValueParser('#Abc@1(1)').parseValue())
      .toThrow(FlanInternalError);
    expect(parse('#Abc@1 [1]').typeName).toBe('pickle');
  });

  test.each`
    text                       | tag
    ${'#Abc@1 [1]'}            | ${'Abc@1'}
    ${'#"Odd Tag" [1]'}        | ${'Odd Tag'}
    ${'#"" [1]'}               | ${''}
    ${'#"0x" [1]'}             | ${'0x'}
    ${'#"Abc@1" [1]'}          | ${'Abc@1'}
    ${'#"widget" [1]'}         | ${'widget'}
    ${'#com.example.Draft [1]'}   | ${'com.example.Draft'}
    ${'#a.b.c [1]'}            | ${'a.b.c'}
  `('reads the pickle tag of $text, beyond FVAL1 or not', ({ text, tag }) => {
    const expected = new FabricPickle(
      new FabricSymbol(tag), new FabricArray([new FabricInt(1n)]));

    expect(parse(text).equals(expected)).toBe(true);
  });

  test.each`
    text                      | tag
    ${'#base64 [fid1: AA]'}   | ${'fid1'}
    ${'#base64 ["x-y": AA]'}  | ${'x-y'}
    ${'#0x ["x-y" : 00]'}     | ${'x-y'}
    ${'#base64 [a.b: AA]'}    | ${'a.b'}
    ${'#0x [a.b // c\n: 00]'} | ${'a.b'}
  `('reads the hash tag of $text, beyond FVAL1 or not', ({ text, tag }) => {
    const expected = new FabricHash(
      new FabricSymbol(tag), new FabricBlob(new Uint8Array([0])));

    expect(parse(text).equals(expected)).toBe(true);
  });

  test.each`
    text                        | unit
    ${'#quant (epochDay: 7)'}   | ${'epochDay'}
    ${'#quant ("x-y": 7)'}      | ${'x-y'}
    ${'#quant ("": 7)'}         | ${''}
    ${'#quant (a.b: 7)'}        | ${'a.b'}
    ${'#quant (a.b // c\n: 7)'} | ${'a.b'}
  `('reads the `quant` unit of $text, beyond FVAL1 or not', ({ text, unit }) => {
    const expected = new FabricQuant(new FabricSymbol(unit), new FabricInt(7n));

    expect(parse(text).equals(expected)).toBe(true);
  });

  test.each`
    text                  | message
    ${'#quant (x 1)'}     | ${'1:11: Unexpected token `1`; expected `:`.'}
    ${'#hash [x 1]'}      | ${'1:10: Unexpected token `1`; expected `:`.'}
    ${'#hash [[1]: 1]'}   | ${'1:8: Unexpected token `[`; expected a tag.'}
    ${'#hash(1)'}         | ${'1:6: Unexpected token `(`; expected `[`.'}
    ${'#quant [x: 1]'}    | ${'1:8: Cannot use a `[` after `#quant`: write `#quant(<unit>: <value>)`.'}
    ${'#quant'}           | ${'1:7: Expected `(`.'}
  `('throws for a `quant` or a `#hash[...]` which is not whole: $text', ({ text, message }) => {
    expect(() => parse(text)).toThrow(message);
    expect(() => parse(text)).toThrow(FlanSyntaxError);
  });

  test.each`
    text                      | message
    ${'#char("")'}            | ${'1:7: A `char` must be one code point; got a `string` of 0 code points.'}
    ${'#char("ab")'}          | ${'1:7: A `char` must be one code point; got a `string` of 2 code points.'}
    ${'[1, #char("ab")]'}     | ${'1:11: A `char` must be one code point; got a `string` of 2 code points.'}
    ${'#char("ab"'}           | ${'1:7: A `char` must be one code point; got a `string` of 2 code points.'}
    ${'#char(-1)'}            | ${'1:7: Code point out of range: `-1`.'}
    ${'#char(0x110000)'}      | ${'1:7: Code point out of range: `1114112`.'}
    ${'#char(1.0)'}           | ${'1:7: Char content must be a `Char`, an `Int`, a `String`, or a `Symbol`; got a value of class `Float`.'}
    ${'#char(@ab)'}           | ${'1:7: A `char` must be one code point; got a `symbol` of 2 code points.'}
    ${'#char([1])'}           | ${'1:7: Char content must be a `Char`, an `Int`, a `String`, or a `Symbol`; got a value of class `Array`.'}
  `('throws a syntax error for a `#char()` form with an invalid literal argument: $text', ({ text, message }) => {
    expect(() => parse(text)).toThrow(message);
    expect(() => parse(text)).toThrow(FlanSyntaxError);
  });

  test.each`
    text                      | tag
    ${'#widget [1]'}          | ${'widget'}
    ${'#Foo(1)'}              | ${'Foo'}
    ${'#x1 { a: 1 }'}         | ${'x1'}
    ${'#Foo'}                 | ${'Foo'}
    ${'#Foo + 1'}             | ${'Foo'}
    ${'#foo-bar(1)'}          | ${'foo'}
    ${'#Quant(x: 1)'}         | ${'Quant'}
    ${'#quants(1)'}           | ${'quants'}
    ${'#Char("a")'}           | ${'Char'}
    ${'#char_("a")'}          | ${'char_'}
    ${'#Base64[AA]'}          | ${'Base64'}
    ${'#base64s(1)'}          | ${'base64s'}
    ${'#_x(1)'}               | ${'_x'}
    ${'#_ [1]'}               | ${'_'}
    ${'#a_b(1)'}              | ${'a_b'}
    ${'#base64_x[AQ]'}        | ${'base64_x'}
    ${'#base64_[AQ]'}         | ${'base64_'}
    ${'#quant_(x: 1)'}        | ${'quant_'}
    ${`#${'a'.repeat(100)}`}  | ${'a'.repeat(100)}
    ${`#_${'_'.repeat(99)}`}  | ${'_'.repeat(100)}
  `('throws a syntax error for an unquoted pickle tag that is an identifier: $text', ({ text, tag }) => {
    const message =
      `1:2: The pickle tag \`${tag}\` must be quoted: write \`#"${tag}"\`.`;

    expect(() => parse(text)).toThrow(message);
    expect(() => parse(text)).toThrow(FlanSyntaxError);
    expect(() => parse(`[1, ${text}]`)).toThrow(message.replace('1:2:', '1:6:'));
  });

  test.each`
    text                     | message
    ${'#1abc(1)'}            | ${'1:2: Invalid tag: `1abc`.'}
    ${'#a.1(1)'}             | ${'1:2: Invalid tag: `a.1`.'}
    ${'#Abc@0(1)'}           | ${'1:2: Invalid tag version: `Abc@0`.'}
    ${'#a.b@0(1)'}           | ${'1:2: Invalid tag version: `a.b@0`.'}
    ${'#base64 [a.b@0: AA]'} | ${'1:10: Invalid tag version: `a.b@0`.'}
    ${'#base64 [a@01: AA]'}  | ${'1:10: Invalid tag version: `a@01`.'}
    ${'#Abc@(1)'}            | ${'1:2: Invalid tag version: `Abc@`.'}
    ${'#a.1_(1)'}            | ${'1:2: Invalid tag: `a.1_`.'}
    ${'#_x@0(1)'}            | ${'1:2: Invalid tag version: `_x@0`.'}
  `('still throws a syntax error for a malformed unquoted tag: $text', ({ text, message }) => {
    expect(() => parse(text)).toThrow(message);
    expect(() => parse(text)).toThrow(FlanSyntaxError);
  });
});
