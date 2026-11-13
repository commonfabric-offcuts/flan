import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  BaseJsonParser, JsonParser, JsonReader, JsonStringifier, JsonTokenizer,
  JsoncParser
} from '@this/codec-json';
import { FabricFloat, FabricRecord } from '@this/data-model';
import { FabrivalInternalError, FabrivalSyntaxError } from '@this/error';
import { CharStream } from '@this/lexer';
import { FormatLimits } from '@this/util';

const compact = (value) =>
  Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);

/** The two concrete parsers, each test below running against both. */
const PARSERS = [
  { name: 'JsonParser',  Parser: JsonParser },
  { name: 'JsoncParser', Parser: JsoncParser }
];

/**
 * Makes a chunk source delivering a text in chunks of varying small sizes.
 *
 * @param {string} text The text.
 * @yields {string} The chunks.
 */
function* chunky(text) {
  let size = 1;

  for (let at = 0; at < text.length; /* empty */) {
    yield text.slice(at, at + size);
    at   += size;
    size  = (size % 3) + 1;
  }
}

/**
 * Makes a chunk source delivering each of some lines as its own chunk, as a
 * producer writing a line at a time does, and counting the chunks pulled
 * from it so far.
 *
 * @param {Array<string>} lines The lines.
 * @returns {{ chunks: Iterator<string>, pulled: () => number }} The source:
 *   its chunks, and a function telling how many of them have been pulled.
 */
function lineSource(lines) {
  let pulled = 0;

  const chunks = (function* chunksOf() {
    for (const line of lines) {
      pulled++;
      yield line;
    }
  })();

  return { chunks, pulled: () => pulled };
}

describe.each(PARSERS)('$name.parseOne()', ({ Parser }) => {
  test.each`
    text                                    | literal
    ${'null'}                               | ${'null'}
    ${'true'}                               | ${'true'}
    ${'false'}                              | ${'false'}
    ${'42'}                                 | ${'42.'}
    ${'-0'}                                 | ${'-0.'}
    ${'0.5'}                                | ${'0.5'}
    ${'1e3'}                                | ${'1000.'}
    ${'1E-7'}                               | ${'1e-7'}
    ${'1e-400'}                             | ${'0.'}
    ${'"s"'}                                | ${'"s"'}
    ${'""'}                                 | ${'""'}
    ${'"\\"\\\\\\/\\b\\f\\n\\r\\t"'}        | ${'"\\"\\\\/\\u{8}\\u{c}\\n\\r\\t"'}
    ${'"\\u00e9\\u0041"'}                   | ${'"éA"'}
    ${'"\\ud83c\\udf89"'}                   | ${'"🎉"'}
    ${'"漢字 😀"'}                           | ${'"漢字 😀"'}
    ${'[]'}                                 | ${'[]'}
    ${'[1, [2, []], "x"]'}                  | ${'[1., [2., []], "x"]'}
    ${'{}'}                                 | ${'{}'}
    ${'{"a": 1, "b": {"c": null}}'}         | ${'{ a: 1., b: { c: null } }'}
    ${'{"b": 1, "a": 2}'}                   | ${'{ a: 2., b: 1. }'}
    ${'{"/x": 1, "": 2, "a b": 3}'}         | ${'{ "/x": 1., "": 2., "a b": 3. }'}
    ${' \t\r\n[ 1 , 2 ] \n'}                | ${'[1., 2.]'}
  `('reads $text as $literal', ({ text, literal }) => {
    const value    = Parser.parseOne(text);
    const expected = Fval1Parser.parseOne(literal);

    expect(compact(value)).toBe(compact(expected));
    expect(value.equals(expected)).toBe(true);
  });

  test('reads every number as a float, never an integer', () => {
    for (const text of ['0', '1', '-1', '123456789012345678901234567890']) {
      const value = Parser.parseOne(text);
      expect(value).toBeInstanceOf(FabricFloat);
      expect(value.typeName).toBe('float');
    }
  });

  test('reads negative zero as the float negative zero', () => {
    expect(Object.is(Parser.parseOne('-0').value, -0)).toBe(true);
    expect(Object.is(Parser.parseOne('-0.0e0').value, -0)).toBe(true);
  });

  test('reads an object as a record with the keys as written', () => {
    const value = Parser.parseOne('{"z": 1, "a": [true]}');

    expect(value).toBeInstanceOf(FabricRecord);
    expect(value.sortedKeys).toStrictEqual(['a', 'z']);
  });

  test('reads from a chunked source identically', () => {
    const text    = '{"a": [1, 2.5e10, "x\\u00e9y", {"b": null}], "c": false}';
    const whole   = Parser.parseOne(text);
    const chunked = Parser.parseOne(chunky(text));

    expect(chunked.equals(whole)).toBe(true);
  });

  test.each`
    text                      | message
    ${''}                     | ${'1:1: Expected a value; found none.'}
    ${'   '}                  | ${'1:4: Expected a value; found none.'}
    ${'1 2'}                  | ${'1:3: Unexpected token `2`; expected end of input after the value.'}
    ${'[1,]'}                 | ${'1:4: Unexpected token `]`; expected a value.'}
    ${'[1 2]'}                | ${'1:4: Unexpected token `2`; expected `,` or `]`.'}
    ${'{"a":1,}'}             | ${'1:8: Unexpected token `}`; expected a string key.'}
    ${'{a:1}'}                | ${'1:2: Unexpected word: `a`.'}
    ${'{"a" 1}'}              | ${'1:6: Unexpected token `1`; expected `:`.'}
    ${'{"a":1,"a":2}'}        | ${'1:8: Duplicate key: `a`.'}
    ${"'a'"}                  | ${"1:1: Unexpected character: `'`."}
    ${'01'}                   | ${'1:1: Invalid number: `01`.'}
    ${'+1'}                   | ${'1:1: Unexpected character: `+`.'}
    ${'1.'}                   | ${'1:1: Invalid number: `1.`.'}
    ${'.5'}                   | ${'1:1: Unexpected character: `.`.'}
    ${'1e'}                   | ${'1:1: Invalid number: `1e`.'}
    ${'0x10'}                 | ${'1:2: Unexpected word: `x10`.'}
    ${'1e400'}                | ${'1:1: Number out of range: `1e400`.'}
    ${'-1e400'}               | ${'1:1: Number out of range: `-1e400`.'}
    ${'NaN'}                  | ${'1:1: Unexpected word: `NaN`.'}
    ${'Infinity'}             | ${'1:1: Unexpected word: `Infinity`.'}
    ${'True'}                 | ${'1:1: Unexpected word: `True`.'}
    ${'undefined'}            | ${'1:1: Unexpected word: `undefined`.'}
    ${'"a'}                   | ${'1:3: Unterminated string.'}
    ${'"a\\x"'}               | ${'1:3: Invalid escape: `\\x`.'}
    ${'"\\u12"'}              | ${'1:2: Invalid `\\u` escape; four hex digits must follow.'}
    ${'"a\tb"'}               | ${'1:3: Control character in a string must be escaped.'}
    ${'"a\nb"'}               | ${'1:3: Control character in a string must be escaped.'}
    ${'[1, 2'}                | ${'1:6: Expected `,` or `]`.'}
    ${'{"a": 1'}              | ${'1:8: Expected `,` or `}`.'}
    ${'fval1: 1'}             | ${'1:1: Unexpected word: `fval1`.'}
    ${'#0b64[x:AQID]'}        | ${'1:1: Unexpected character: `#`.'}
  `('throws a syntax error for $text', ({ text, message }) => {
    expect(() => Parser.parseOne(text)).toThrow(FabrivalSyntaxError);
    expect(() => Parser.parseOne(text)).toThrow(message);
  });

  test('carries the source path into locations', () => {
    expect(() => Parser.parseOne('[1,]', 'x.json'))
      .toThrow('x.json:1:4: Unexpected token `]`; expected a value.');
  });
});

describe.each(PARSERS)('$name.parseStream()', ({ Parser }) => {
  test('yields each value in order, with whitespace or nothing between', () => {
    const values = [...Parser.parseStream('1 "a"\n[2]{"b":3}null')];
    expect(values.map(compact)).toStrictEqual(['1.', '"a"', '[2.]', '{b:3.}', 'null']);
  });

  test('yields nothing for whitespace only, or nothing', () => {
    expect([...Parser.parseStream('')]).toStrictEqual([]);
    expect([...Parser.parseStream(' \n\t\r')]).toStrictEqual([]);
  });

  test('throws at the bad value after yielding the good ones', () => {
    const got = [];
    const run = () => {
      for (const value of Parser.parseStream('1 2 [3,] 4')) {
        got.push(compact(value));
      }
    };
    expect(run).toThrow('1:8: Unexpected token `]`; expected a value.');
    expect(got).toStrictEqual(['1.', '2.']);
  });

  test('yields each value before reading past the line that ends it', () => {
    const lines = [
      '1\n', '-0.5e1\n', '"a\\u0041"\n', 'true\n', 'null\n', '[1, [2]]\n',
      '{"b": 3, "c": {}}\n'
    ];
    const source   = lineSource(lines);
    const iterator = Parser.parseStream(source.chunks);

    for (const [i, line] of lines.entries()) {
      const { value, done } = iterator.next();

      expect(done).toBe(false);
      expect(compact(value)).toBe(compact(Parser.parseOne(line)));
      expect(source.pulled()).toBe(i + 1);
    }

    expect(iterator.next().done).toBe(true);
  });
});

describe('JsoncParser', () => {
  test.each`
    text                                               | literal
    ${'// c\n1'}                                       | ${'1.'}
    ${'1 // c'}                                        | ${'1.'}
    ${'1// c'}                                         | ${'1.'}
    ${'/* c */ 1'}                                     | ${'1.'}
    ${'1/* c */'}                                      | ${'1.'}
    ${'/**/1/**/'}                                     | ${'1.'}
    ${'[1,/* c */2 // d\n,3]'}                         | ${'[1., 2., 3.]'}
    ${'{/* k */"a"/* c */:/* v */1/* e */}'}            | ${'{ a: 1. }'}
    ${'{"a": 1 // one\n, "b": 2 /* two */}'}            | ${'{ a: 1., b: 2. }'}
    ${'/* multi\nline\n*/ [ // x\n ]'}                 | ${'[]'}
    ${'"// not a comment"'}                            | ${'"// not a comment"'}
    ${'"/* nor this */"'}                              | ${'"/* nor this */"'}
    ${'// a\r// b\r\n1'}                               | ${'1.'}
  `('reads $text as $literal', ({ text, literal }) => {
    const value    = JsoncParser.parseOne(text);
    const expected = Fval1Parser.parseOne(literal);

    expect(value.equals(expected)).toBe(true);
  });

  test.each`
    text               | message
    ${'/* c'}          | ${'1:1: Unterminated block comment.'}
    ${'[1, /* c'}      | ${'1:5: Unterminated block comment.'}
    ${'/ 1'}           | ${'1:1: Unexpected character: `/`.'}
    ${'[1,] // c'}     | ${'1:4: Unexpected token `]`; expected a value.'}
    ${'# c\n1'}        | ${'1:1: Unexpected character: `#`.'}
    ${'// c'}          | ${'1:5: Expected a value; found none.'}
  `('throws a syntax error for $text', ({ text, message }) => {
    expect(() => JsoncParser.parseOne(text)).toThrow(message);
  });

  test('allows comments between the values of a stream', () => {
    const values = [...JsoncParser.parseStream('// a\n1 /* b */ 2 // c')];
    expect(values.map(compact)).toStrictEqual(['1.', '2.']);
  });

  test('allows a comment where the stream ends', () => {
    expect([...JsoncParser.parseStream('// only')]).toStrictEqual([]);
    expect([...JsoncParser.parseStream('/* only */')]).toStrictEqual([]);
  });
});

describe('JsonParser', () => {
  test.each`
    text               | message
    ${'// c\n1'}       | ${'1:1: Unexpected character: `/`.'}
    ${'1 // c'}        | ${'1:3: Unexpected character: `/`.'}
    ${'/* c */ 1'}     | ${'1:1: Unexpected character: `/`.'}
    ${'[1, /* c */ 2]'} | ${'1:5: Unexpected character: `/`.'}
  `('throws a syntax error for comments: $text', ({ text, message }) => {
    expect(() => JsonParser.parseOne(text)).toThrow(message);
  });
});

describe('BaseJsonParser', () => {
  test('is abstract', () => {
    expect(() => BaseJsonParser.parseOne('1')).toThrow(FabrivalInternalError);
    expect(() => new BaseJsonParser('1')).toThrow('_impl_newTokenizer');
  });

  test('is the base of both concrete parsers', () => {
    expect(new JsonParser('1')).toBeInstanceOf(BaseJsonParser);
    expect(new JsoncParser('1')).toBeInstanceOf(BaseJsonParser);
  });
});

describe.each(PARSERS)('$name with the `errors` read option', ({ Parser }) => {
  test('minimal: the bare message and the value index', () => {
    const text = '1\n{"a": 1, "a": 2}';
    /** @type {*} */
    let   caught = null;

    try {
      [...Parser.parseStream(text, null, { errors: 'minimal' })];
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FabrivalSyntaxError);
    expect(caught.message).toBe('Duplicate key: `a`.');
    expect([caught.line, caught.column, caught.valueIndex])
      .toStrictEqual([null, null, 1]);
    expect(() => Parser.parseOne(text, null, { errors: 'located' }))
      .toThrow('2:1: Unexpected token `{`; expected end of input after the value.');
  });
});

describe('nesting depth', () => {
  const MAX = FormatLimits.MAX_DEPTH;

  /**
   * Makes the text of `count` levels, each opened by `open` and closed by
   * `close`, around `inner`.
   *
   * @param {string} open The text that opens a level.
   * @param {string} inner The text at the bottom.
   * @param {string} close The text that closes a level.
   * @param {number} count How many levels.
   * @returns {string} The text.
   */
  const nest = (open, inner, close, count) =>
    open.repeat(count) + inner + close.repeat(count);

  /**
   * Gets the message of the nesting error located at a column of the first
   * line.
   *
   * @param {number} column The column.
   * @returns {string} The message.
   */
  const tooDeepAt = (column) =>
    `1:${column}: Nesting too deep: more than ${MAX} levels.`;

  /**
   * Reads a text and writes it back as compact JSON.
   *
   * @param {*} Parser The parser class.
   * @param {string|Iterator<string>} source The text.
   * @returns {string} The JSON.
   */
  const roundTrip = (Parser, source) =>
    JsonStringifier.stringify(Parser.parseOne(source), JsonStringifier.COMPACT);

  /**
   * Gets what a function throws.
   *
   * @param {() => *} fn The function.
   * @returns {*} What it throws.
   */
  const thrownBy = (fn) => {
    try {
      fn();
    } catch (e) {
      return e;
    }
    throw new Error('Expected a throw.');
  };

  describe.each(PARSERS)('$name', ({ Parser }) => {
    test.each`
      label        | open        | inner  | close
      ${'arrays'}  | ${'['}      | ${''}  | ${']'}
      ${'objects'} | ${'{"a":'}  | ${'1'} | ${'}'}
      ${'mixed'}   | ${'[1,{"a":'} | ${'2'} | ${'}]'}
    `('$label: read at the limit, and a syntax error one level past it at its opening token, whole or in chunks', ({ open, inner, close }) => {
      // `mixed` opens two levels at a time.
      const per     = (open === '[1,{"a":') ? 2 : 1;
      const atLimit = nest(open, inner, close, MAX / per);
      const past    = (per === 1)
        ? nest(open, inner, close, MAX + 1)
        : nest(open, `[${inner}]`, close, MAX / per);
      const column  = ((MAX / per) * open.length) + 1;

      expect(roundTrip(Parser, atLimit)).toBe(atLimit);
      expect(roundTrip(Parser, chunky(atLimit))).toBe(atLimit);
      expect(() => Parser.parseOne(past)).toThrow(tooDeepAt(column));
      expect(() => Parser.parseOne(chunky(past))).toThrow(tooDeepAt(column));
    });

    test('an empty array or object is a level', () => {
      expect(roundTrip(Parser, nest('[', '{}', ']', MAX - 1)))
        .toBe(nest('[', '{}', ']', MAX - 1));
      expect(() => Parser.parseOne(nest('[', '{}', ']', MAX)))
        .toThrow(tooDeepAt(MAX + 1));
    });

    test('closes levels as it goes: siblings each reach the limit', () => {
      const sibling = nest('[', '', ']', MAX - 1);
      const array   = `[${sibling},${sibling}]`;
      const object  = `{"a":${sibling},"b":${sibling}}`;

      expect(roundTrip(Parser, array)).toBe(array);
      expect(roundTrip(Parser, object)).toBe(object);
      expect(() => Parser.parseOne(`[${sibling},${nest('[', '', ']', MAX)}]`))
        .toThrow(tooDeepAt(sibling.length + 2 + MAX));
    });

    test('throws a syntax error for text far past the limit at the same opening token', () => {
      expect(() => Parser.parseOne(nest('[', '', ']', 100_000)))
        .toThrow(tooDeepAt(MAX + 1));
      expect(() => Parser.parseOne(nest('{"a":', '1', '}', 100_000)))
        .toThrow(tooDeepAt((MAX * 5) + 1));
    });

    test('with minimal errors, throws a syntax error with the bare message', () => {
      const error = thrownBy(() =>
        Parser.parseOne(nest('[', '', ']', MAX + 1), 'f', { errors: 'minimal' }));

      expect(error).toBeInstanceOf(FabrivalSyntaxError);
      expect(error.message).toBe(`Nesting too deep: more than ${MAX} levels.`);
      expect([error.line, error.column]).toStrictEqual([null, null]);
    });

    test('counts each value of a series afresh', () => {
      const atLimit = nest('[', '', ']', MAX);

      expect([...Parser.parseStream(`${atLimit}\n${atLimit}`)].length).toBe(2);
      expect(() => [...Parser.parseStream(`${atLimit}\n${nest('[', '', ']', MAX + 1)}`)])
        .toThrow(`2:${MAX + 1}: Nesting too deep: more than ${MAX} levels.`);
    });
  });

  test('JSONC: locates the syntax error through comments', () => {
    const text = '[ /* a */ '.repeat(MAX) + '\n  // one more:\n  [1]'
      + ']'.repeat(MAX);

    expect(() => JsoncParser.parseOne(text))
      .toThrow(`3:3: Nesting too deep: more than ${MAX} levels.`);
  });

  test('`JsonReader` reads to the depth it is given, and past it throws the syntax error for the limit on values', () => {
    const reader = (text, maxDepth) =>
      new JsonReader(new JsonTokenizer(new CharStream(text)), maxDepth);

    expect(reader('[[[1]]]', 3).readValue().kind).toBe('array');
    expect(() => reader('[[[[1]]]]', 3).readValue()).toThrow(tooDeepAt(4));
    expect(() => reader('[]', 0).readValue()).toThrow(tooDeepAt(1));
    expect(reader('1', 0).readValue().kind).toBe('number');
    expect(() => reader('1', -1)).toThrow('maxDepth');
  });

  test('`JsonReader` reads the next value after a read that threw inside arrays, with none of those arrays open', () => {
    const reader =
      new JsonReader(new JsonTokenizer(new CharStream('[[1 } [2] [[3]]')), 2);

    expect(() => reader.readValue()).toThrow('`,` or `]`');

    const second = reader.readValue();
    const third  = reader.readValue();

    expect(second.items.map((item) => item.value)).toEqual([2]);
    expect(third.items[0].items[0].value).toBe(3);
  });
});
