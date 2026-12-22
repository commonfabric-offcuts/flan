import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Parser, Fvj1Stringifier } from '@this/codec-fvj1';
import { JsonParser } from '@this/codec-json';
import { FlanSyntaxError } from '@this/error';
import { FormatLimits } from '@this/util';

const compact = (value) =>
  Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);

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
 * Runs a function which is expected to throw, and returns what it threw.
 *
 * @param {Function} fn The function.
 * @returns {*} The thrown value, or `null` if nothing was thrown.
 */
function thrownBy(fn) {
  try {
    fn();
    return null;
  } catch (e) {
    return e;
  }
}

describe('Fvj1Parser.parseOne()', () => {
  test.each`
    text                                              | literal
    ${'fvj1:42'}                                      | ${'42.0'}
    ${'fvj1:{"/BigInt@1":"Kg"}'}                      | ${'42'}
    ${'fvj1:{"/SpecialNumber@1":"+Infinity"}'}        | ${'infinity'}
    ${'fvj1:"\\ud83c\\udf89\\u0041\\/"'}              | ${'"🎉A/"'}
    ${'fvj1:[1,{"/hole":1},{"/hole":2},"x"]'}         | ${'[1.0, hole * 3, "x"]'}
    ${'fvj1:{"/object":{"/a":{"/Bytes@1":"AQ"}}}'}    | ${'{ "/a": #0x [01] }'}
    ${'fvj1:{"/quote":{"/Bytes@1":"AQ"}}'}            | ${'{ "/Bytes@1": "AQ" }'}
    ${'fvj1:{"/Future@2":{"x":null}}'}                | ${'#Future@2 { x: null }'}
    ${'fvj1:{"/Bytes@1":"AQ=="}'}                     | ${'#0x [01]'}
    ${'fvj1:{"/Bytes@1":"AQI="}'}                     | ${'#0x [0102]'}
    ${'fvj1:{"/object":{"/a":{"/quote":{"/b":1}}}}'}  | ${'{ "/a": { "/b": 1.0 } }'}
    ${'fvj1:{"/quote":{"/object":{"/x":1}}}'}         | ${'{ "/object": { "/x": 1.0 } }'}
    ${'fvj1:{"/object":{}}'}                          | ${'{}'}
    ${'fvj1:{"/quote":{"/Undefined@1":null}}'}        | ${'{ "/Undefined@1": null }'}
    ${'fvj1:{"/Link@1":{"/object":{"/Bytes@1":{"/BigInt@1":"AQ"}}}}'} | ${'#Link@1 { "/Bytes@1": 1 }'}
    ${'fvj1:{"/Error@1":{"message":"m","type":"TypeError"}}'} | ${'#Error@1 { message: "m", type: "TypeError" }'}
    ${'  fvj1:  [ 1 ]  '}                             | ${'[1.0]'}
    ${'fvj1:{"/EpochNsec@2":"AA"}'}                   | ${'#EpochNsec@2("AA")'}
    ${'fvj1:{"/EpochNsec@1":"_w"}'}                   | ${'#quant[epochNsec: -1]'}
    ${'fvj1:{"/EpochDay@1":"TiA"}'}                   | ${'#quant[epochDay: 20000]'}
    ${'fvj1:{"/DurationNsec@1":"AA"}'}                | ${'#quant[durationNsec: 0]'}
    ${'fvj1:{"/DurationDay@1":"AP8"}'}                | ${'#quant[durationDay: 255]'}
    ${'fvj1:[{"/EpochDay@1":"Bw"}]'}                  | ${'[#quant[epochDay: 7]]'}
    ${'fvj1:{"/widget@1":1}'}                         | ${'#widget@1(1.0)'}
    ${'fvj1:{"/quote@1":{"a":1}}'}                    | ${'#quote@1 { a: 1.0 }'}
    ${'fvj1:{"/Sys.Boop@1":1}'}                       | ${'#Sys.Boop@1(1.0)'}
    ${'fvj1:{"/Link@1":{"/x@1":1}}'}                  | ${'#Link@1(#x@1(1.0))'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"sha256"}}'} | ${'#base64 [sha256: AA]'}
    ${'fvj1:{"/a_b@1":1}'}                            | ${'#a_b@1(1.0)'}
    ${'fvj1:{"/_@1":null}'}                           | ${'#_@1(null)'}
    ${'fvj1:{"/A.b_c.D_@2":[]}'}                      | ${'#A.b_c.D_@2 []'}
    ${'fvj1:{"/_sys.beep_x.Boop_@1":1}'}              | ${'#_sys.beep_x.Boop_@1(1.0)'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"my_hash"}}'} | ${'#base64 [my_hash: AA]'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"_"}}'}     | ${'#base64 [_: AA]'}
    ${'fvj1:{"a_b":{"/Symbol@1":"_x"}}'}              | ${'{ a_b: @_x }'}
  `('reads $text as $literal', ({ text, literal }) => {
    const value = Fvj1Parser.parseOne(text);
    expect(compact(value)).toBe(compact(Fval1Parser.parseOne(literal)));
    expect(value.equals(Fval1Parser.parseOne(literal))).toBe(true);
  });

  test('reads from a chunked source identically', () => {
    const text = 'fvj1:[{"/Hash@1":{"hash":"AAECAwQFBgcI","tag":"fid"}},{"/hole":3},100000,"a\\u0001"]';
    const whole = Fvj1Parser.parseOne(text);
    const chunked = Fvj1Parser.parseOne(chunky(text));

    expect(chunked.equals(whole)).toBe(true);
    expect(Fvj1Stringifier.stringify(chunked)).toBe(text);
  });

  test.each`
    text                                       | message
    ${'42'}                                    | ${'1:1: Expected the `fvj1:` prefix.'}
    ${'fvj1:-0'}                               | ${'1:6: Negative zero must be written as `SpecialNumber@1`.'}
    ${'fvj1:1e400'}                            | ${'1:6: Number out of range: `1e400`.'}
    ${'fvj1:{"a":1,"a":2}'}                    | ${'1:13: Duplicate key: `a`.'}
    ${'fvj1:{"/":1}'}                          | ${'1:7: Reserved key `/` must name a tag.'}
    ${'fvj1:{"/Bytes@1\\n":1}'}                | ${'1:7: Reserved key `/Bytes@1\\n` must be a type tag.'}
    ${'fvj1:{"/hole":1}'}                      | ${'1:7: `/hole` must be an array element.'}
    ${'fvj1:[{"/hole":0}]'}                    | ${'1:16: `/hole` must be a positive integer.'}
    ${'fvj1:[{"/hole":4294967296}]'}           | ${'1:16: Array too long: more than 4294967295 elements.'}
    ${'fvj1:[1,{"/hole":4294967295}]'}         | ${'1:18: Array too long: more than 4294967295 elements.'}
    ${'fvj1:{"/Undefined@1":1}'}               | ${'1:22: Bad state for `Undefined@1`: expected `null`.'}
    ${'fvj1:{"/BigInt@1":"AAA"}'}              | ${'1:19: Bad state for `BigInt@1`: integer bytes are not minimal.'}
    ${'fvj1:{"/BigInt@1":"__8"}'}              | ${'1:19: Bad state for `BigInt@1`: integer bytes are not minimal.'}
    ${'fvj1:{"/BigInt@1":"AH8"}'}              | ${'1:19: Bad state for `BigInt@1`: integer bytes are not minimal.'}
    ${'fvj1:{"/BigInt@1":"_4A"}'}              | ${'1:19: Bad state for `BigInt@1`: integer bytes are not minimal.'}
    ${'fvj1:{"/EpochDay@1":"__8"}'}            | ${'1:21: Bad state for `EpochDay@1`: integer bytes are not minimal.'}
    ${'fvj1:{"/DurationNsec@1":"AH8"}'}        | ${'1:25: Bad state for `DurationNsec@1`: integer bytes are not minimal.'}
    ${'fvj1:{"/Bytes@1":"AQ="}'}               | ${'1:18: Bad state for `Bytes@1`: Invalid base64url padding.'}
    ${'fvj1:{"/Bytes@1":"AA="}'}               | ${'1:18: Bad state for `Bytes@1`: Invalid base64url padding.'}
    ${'fvj1:{"/Bytes@1":"AAA=="}'}             | ${'1:18: Bad state for `Bytes@1`: Invalid base64url padding.'}
    ${'fvj1:{"/Bytes@1":"AAAA="}'}             | ${'1:18: Bad state for `Bytes@1`: Invalid base64url padding.'}
    ${'fvj1:{"/Bytes@1":"=="}'}                | ${'1:18: Bad state for `Bytes@1`: Invalid base64url padding.'}
    ${'fvj1:{"/Bytes@1":"AQ I"}'}              | ${'1:18: Bad state for `Bytes@1`: Invalid base64url character: ` `.'}
    ${'fvj1:{"/Bytes@1":"AR"}'}                | ${'1:18: Bad state for `Bytes@1`: Non-canonical base64url: leftover bits are not zero.'}
    ${'fvj1:{"/Bytes@1":"A="}'}                | ${'1:18: Bad state for `Bytes@1`: Invalid base64url padding.'}
    ${'fvj1:{"/Bytes@1":"A+AAA"}'}             | ${'1:18: Bad state for `Bytes@1`: Invalid base64url length.'}
    ${'fvj1:{"/Bytes@1":"A+"}'}                | ${'1:18: Bad state for `Bytes@1`: Invalid base64url character: `+`.'}
    ${'fvj1:{"/Bytes@1":"AAA\u{1f600}"}'}      | ${'1:18: Bad state for `Bytes@1`: Invalid base64url character: `\u{1f600}`.'}
    ${'fvj1:{"/Bytes@1":"AAAA\u{1f600}"}'}     | ${'1:18: Bad state for `Bytes@1`: Invalid base64url length.'}
    ${'fvj1:{"/Bytes@1":"A\u{1f600}="}'}       | ${'1:18: Bad state for `Bytes@1`: Invalid base64url padding.'}
    ${'fvj1:{"/Bytes@1":"AA\u{1f600}="}'}      | ${'1:18: Bad state for `Bytes@1`: Invalid base64url character: `\u{1f600}`.'}
    ${'fvj1:{"/Hash@1":{"hash":"AAA\u{1f600}","tag":"x"}}'} | ${'1:25: Bad state for `Hash@1`: Invalid base64url character: `\u{1f600}`.'}
    ${'fvj1:{"/BigInt@1":"\u{1f600}"}'}        | ${'1:19: Bad state for `BigInt@1`: Invalid base64url length.'}
    ${'fvj1:[{"/hole":-1}]'}                   | ${'1:16: `/hole` must be a positive integer.'}
    ${'fvj1:{"/sys..Boop@1":1}'}               | ${'1:7: Reserved key `/sys..Boop@1` must be a type tag.'}
    ${'fvj1:{"/sys.Boop":1}'}                  | ${'1:7: Reserved key `/sys.Boop` must be a type tag.'}
    ${'fvj1:{"/widget":1}'}                    | ${'1:7: Reserved key `/widget` must be a type tag.'}
    ${'fvj1:{"/fid1":1}'}                      | ${'1:7: Reserved key `/fid1` must be a type tag.'}
    ${'fvj1:{"/EpochNsec":"AA"}'}              | ${'1:7: Reserved key `/EpochNsec` must be a type tag.'}
    ${'fvj1:{"/sys$x.Boop@1":1}'}              | ${'1:7: Reserved key `/sys$x.Boop@1` must be a type tag.'}
    ${'fvj1:{"/1_@1":1}'}                      | ${'1:7: Reserved key `/1_@1` must be a type tag.'}
    ${'fvj1:{"/_.x":1}'}                       | ${'1:7: Reserved key `/_.x` must be a type tag.'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"_.x"}}'} | ${'1:36: Bad state for `Hash@1`: `tag` is outside the tag syntax.'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"a b"}}'} | ${'1:36: Bad state for `Hash@1`: `tag` is outside the tag syntax.'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":""}}'} | ${'1:36: Bad state for `Hash@1`: `tag` is outside the tag syntax.'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"a.b"}}'} | ${'1:36: Bad state for `Hash@1`: `tag` is outside the tag syntax.'}
    ${'fvj1:{"/SpecialNumber@1":0}'}           | ${'1:26: Bad state for `SpecialNumber@1`: expected a string.'}
    ${'fvj1:{"/KeyPair@1":"a"}'}               | ${'1:20: Bad state for `KeyPair@1`: expected an object.'}
    ${'fvj1:{"/KeyPair@1":{"algorithm":"a","publicKey":{"/Bytes@1":"AQ"}}}'} | ${'1:20: Bad state for `KeyPair@1`: missing property `privateKey`.'}
    ${'fvj1:{"/KeyPair@1":{"algorithm":"A","privateKey":"AA","publicKey":"AQ"}}'} | ${'1:50: Bad state for `KeyPair@1`: `privateKey` must be a `Bytes@1` value.'}
    ${'fvj1:{"/Unavailable@1":{"errorKind":"network","message":null,"reason":"error"}}'} | ${'1:57: Bad state for `Unavailable@1`: `message` must be a string.'}
    ${'fvj1:{"/Unavailable@1":{"message":"m","reason":"pending"}}'} | ${'1:24: Bad state for `Unavailable@1`: Unavailable reason `pending` does not take a message.'}
    ${'fvj1:{"/object":{"a":1},"b":2}'}        | ${'1:7: Reserved key `/object` must be the only key of its object.'}
    ${'fvj1:{"/Link@1":{"/x.y":1}}'}           | ${'1:18: Reserved key `/x.y` must be a type tag.'}
    ${'fvj1:{"/Link@1":{"/x":1}}'}             | ${'1:18: Reserved key `/x` must be a type tag.'}
    ${'fvj1:{"/Abc@0":1}'}                     | ${'1:7: Reserved key `/Abc@0` must be a type tag.'}
    ${'fvj1:{"/Abc@12345678901":1}'}           | ${'1:7: Reserved key `/Abc@12345678901` must be a type tag.'}
    ${'fvj1:{"/a.a.a.a.a.a.a.a.a.a.a@1":1}'}   | ${'1:7: Reserved key `/a.a.a.a.a.a.a.a.a.a.a@1` must be a type tag.'}
    ${'fvj1:{"/Hash@1":{"hash":"AA","tag":"a@12345678901"}}'} | ${'1:36: Bad state for `Hash@1`: `tag` is outside the tag syntax.'}
    ${'fvj1:"a\\u00"'}                         | ${'1:8: Invalid `\\u` escape; four hex digits must follow.'}
    ${'fvj1:"a\\tb"'}                          | ${'1:8: Control character in a string must be escaped.'}
    ${'fvj1:1 2'}                              | ${'1:8: Unexpected token `2` after the value.'}
    ${'fvj1:1 ]'}                              | ${'1:8: Unmatched `]`.'}
    ${'fvj1:}'}                                | ${'1:6: Unmatched `}`.'}
    ${'fvj1:'}                                 | ${'1:6: Expected a value.'}
  `('throws a syntax error for $text', ({ text, message }) => {
    const unescaped = text.replace('\\t', '\t');
    const error = thrownBy(() => Fvj1Parser.parseOne(unescaped));
    expect(error).toBeInstanceOf(FlanSyntaxError);
    expect(error.message).toBe(message);
  });

  test('carries the source path into locations', () => {
    const error = thrownBy(() => Fvj1Parser.parseOne('42', 'in.txt'));
    expect(error.message).toBe('in.txt:1:1: Expected the `fvj1:` prefix.');
  });
});

describe('Fvj1Parser.parseStream()', () => {
  test('yields each value in order, with whitespace or nothing between', () => {
    const values = [...Fvj1Parser.parseStream('fvj1:1 fvj1:[2]fvj1:"x"\nfvj1:{"/Symbol@1":"s"}')];
    expect(values.map(compact)).toStrictEqual(['1.0', '[2.0]', '"x"', '@s']);
  });

  test('yields nothing for whitespace only', () => {
    expect([...Fvj1Parser.parseStream('  \n ')]).toStrictEqual([]);
  });

  test('throws at the bad value after yielding the good ones', () => {
    const iterator = Fvj1Parser.parseStream('fvj1:1 fvj1:{');
    expect(compact(iterator.next().value)).toBe('1.0');
    expect(() => iterator.next()).toThrow(FlanSyntaxError);
  });

  test('yields each value before reading past the line that ends it', () => {
    const lines = [
      'fvj1:1\n', 'fvj1:[2, "x"]\n', 'fvj1:{"/Symbol@1":"s"}\n',
      'fvj1:{"a": {"/BigInt@1":"AQ"}}\n'
    ];
    const source   = lineSource(lines);
    const iterator = Fvj1Parser.parseStream(source.chunks);

    for (const [i, line] of lines.entries()) {
      const { value, done } = iterator.next();

      expect(done).toBe(false);
      expect(compact(value)).toBe(compact(Fvj1Parser.parseOne(line)));
      expect(source.pulled()).toBe(i + 1);
    }

    expect(iterator.next().done).toBe(true);
  });
});

describe('Fvj1Parser.parseNext()', () => {
  test('consumes the whitespace before a value, and the value, and nothing after it', () => {
    const text = ' fvj1:[1, 2] fvj1:3';
    const { value, length } = Fvj1Parser.parseNext(text);

    expect(compact(value)).toBe('[1.0,2.0]');
    expect(text.slice(length)).toBe(' fvj1:3');
  });

  test('gives `null` at the end, having consumed everything', () => {
    expect(Fvj1Parser.parseNext('  ')).toStrictEqual({ value: null, length: 2 });
  });

  test('reads no further than the first character which is not the prefix', () => {
    const source = lineSource(['f', 'v', '1', ':', '1']);
    const error  = thrownBy(() => Fvj1Parser.parseNext(source.chunks));

    expect(error.message).toBe('1:1: Expected the `fvj1:` prefix.');
    expect(source.pulled()).toBe(3);
  });

  test('reads no further into a chunk source than the value needs', () => {
    const source = lineSource(['fvj1:[1,\n', '2]\n', 'fvj1:3\n']);

    expect(Fvj1Parser.parseNext(source.chunks).length).toBe(11);
    expect(source.pulled()).toBe(2);
  });

  test('locates an error from the `origin` read option', () => {
    expect(() => Fvj1Parser.parseNext(' ]', 'in', { origin: { line: 4, column: 2 } }))
      .toThrow('in:4:3: ');
  });
});

describe('Fvj1Parser\'s `errors` read option', () => {
  test('minimal: decoding errors have the bare message, with the value index', () => {
    const text = 'fvj1:1\nfvj1:{"/Bytes@1": 5}';

    for (const errors of ['located', 'minimal']) {
      const values = [];
      /** @type {*} */
      let   caught = null;

      try {
        for (const value of Fvj1Parser.parseStream(text, 'f', { errors })) {
          values.push(value);
        }
      } catch (e) {
        caught = e;
      }

      expect(values.length).toBe(1);
      expect(caught).toBeInstanceOf(FlanSyntaxError);
      expect(caught.valueIndex).toBe(1);
      expect(caught.message).toBe((errors === 'located')
        ? 'f:2:19: Bad state for `Bytes@1`: expected a string.'
        : 'Bad state for `Bytes@1`: expected a string.');
    }
  });
});

describe('Fvj1Parser nesting depth', () => {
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

  // Each row's `open` is `levels` levels of the value. `fval1` is the same
  // value's FVAL1 text at the limit, to compare with.
  test.each`
    label                                   | open                   | inner          | close   | levels | fval1
    ${'arrays'}                             | ${'['}                 | ${''}          | ${']'}  | ${1}   | ${(n) => nest('[', '', ']', n)}
    ${'records'}                            | ${'{"a":'}             | ${'1'}         | ${'}'}  | ${1}   | ${(n) => nest('{a:', '1.0', '}', n)}
    ${'records escaped with `/object`'}     | ${'{"/object":{"/a":'} | ${'1'}         | ${'}}'} | ${1}   | ${(n) => nest('{"/a":', '1.0', '}', n)}
    ${'pickles, scalar state'}              | ${'{"/T@1":'}          | ${'1'}         | ${'}'}  | ${1}   | ${(n) => nest('#T@1(', '1.0', ')', n)}
    ${'pickles, array state'}               | ${'{"/T@1":['}         | ${''}          | ${']}'} | ${2}   | ${(n) => nest('#T@1[', '', ']', n)}
    ${'arrays with a hole'}                 | ${'[{"/hole":1},'}     | ${'1'}         | ${']'}  | ${1}   | ${(n) => nest('[hole,', '1.0', ']', n)}
  `('$label: read at the limit, and a syntax error one level past it where its text starts, whole or in chunks', ({ open, inner, close, levels, fval1 }) => {
    const count   = MAX / levels;
    const atLimit = `fvj1:${nest(open, inner, close, count)}`;
    const past    = `fvj1:${nest(open, inner, close, count + 1)}`;
    const message = tooDeepAt(5 + (count * open.length) + 1);
    const value   = Fval1Parser.parseOne(fval1(count));

    expect(Fvj1Parser.parseOne(atLimit).equals(value)).toBe(true);
    expect(Fvj1Parser.parseOne(chunky(atLimit)).equals(value)).toBe(true);
    expect(() => Fvj1Parser.parseOne(past)).toThrow(message);
    expect(() => Fvj1Parser.parseOne(chunky(past))).toThrow(message);
  });

  test('counts the levels inside `/quote`, and the escape itself as none', () => {
    const atLimit = `fvj1:{"/quote":${nest('{"/a":', '1', '}', MAX)}}`;
    const past    = `fvj1:{"/quote":${nest('[', '', ']', MAX + 1)}}`;

    expect(Fvj1Parser.parseOne(atLimit)
      .equals(Fval1Parser.parseOne(nest('{"/a":', '1.0', '}', MAX))))
      .toBe(true);
    expect(() => Fvj1Parser.parseOne(past)).toThrow(tooDeepAt(15 + MAX + 1));
  });

  test('counts value levels, not JSON levels: a value at the limit may take twice as many JSON levels, and a standard type at the bottom two more', () => {
    const json = nest('{"/object":{"/a":', '{"/Hash@1":{"hash":"AQ","tag":"t"}}', '}}', MAX);
    const fval = nest('{"/a":', '#base64[t:AQ]', '}', MAX);

    expect(Fvj1Parser.parseOne(`fvj1:${json}`)
      .equals(Fval1Parser.parseOne(fval))).toBe(true);
    expect(() => JsonParser.parseOne(json))
      .toThrow(tooDeepAt(((MAX / 2) * 17) + 1));
  });

  test('reads the state of a standard quant unit\'s tag as no level, as any standard type\'s', () => {
    const day   = '{"/EpochDay@1":"AQ"}';
    const text  = `fvj1:${nest('[', day, ']', MAX)}`;
    const value = Fvj1Parser.parseOne(text);

    expect(Fvj1Stringifier.stringify(value)).toBe(text);
    expect(() => Fvj1Parser.parseOne(`fvj1:${nest('[', day, ']', MAX + 1)}`))
      .toThrow(tooDeepAt(5 + MAX + 1));
  });

  test('reads a key pair as two levels, the pickle and its record, and its keys as none', () => {
    const keyPair = '{"/KeyPair@1":{"algorithm":"A","privateKey":{"/Bytes@1":"Ag"},"publicKey":{"/Bytes@1":"AQ"}}}';
    const text    = `fvj1:${nest('[', keyPair, ']', MAX - 2)}`;

    expect(Fvj1Stringifier.stringify(Fvj1Parser.parseOne(text))).toBe(text);
    expect(() => Fvj1Parser.parseOne(`fvj1:${nest('[', keyPair, ']', MAX - 1)}`))
      .toThrow(tooDeepAt(5 + (MAX - 1) + '{"/KeyPair@1":'.length + 1));
  });

  test('throws a syntax error for JSON nested past what any value within the limit takes', () => {
    // The JSON layer stops first here; the error is the same.
    for (const [open, inner, close] of [['[', '', ']'], ['{"/object":{"/a":', '1', '}}'], ['{"/T@1":', '1', '}']]) {
      expect(() => Fvj1Parser.parseOne(`fvj1:${nest(open, inner, close, 100_000)}`))
        .toThrow(/^1:\d+: Nesting too deep: more than 512 levels\.$/);
    }
  });

  test('closes levels as it goes: siblings each reach the limit', () => {
    // Within the record, each value reaches the limit.
    const sibling = nest('[', '', ']', MAX - 1);
    const shorter = nest('[', '', ']', MAX - 2);
    const text    =
      `fvj1:{"a":${sibling},"b":{"/T@1":${shorter}},"c":[${shorter}]}`;

    expect(Fvj1Stringifier.stringify(Fvj1Parser.parseOne(text))).toBe(text);
    expect(() => Fvj1Parser.parseOne(`fvj1:[${sibling},${nest('[', '', ']', MAX)}]`))
      .toThrow(tooDeepAt(5 + sibling.length + 2 + MAX));
  });

  test('with minimal errors, throws a syntax error with the bare message', () => {
    const error = thrownBy(() => Fvj1Parser.parseOne(
      `fvj1:${nest('[', '', ']', MAX + 1)}`, 'f', { errors: 'minimal' }));

    expect(error).toBeInstanceOf(FlanSyntaxError);
    expect(error.message).toBe(`Nesting too deep: more than ${MAX} levels.`);
    expect([error.line, error.column]).toStrictEqual([null, null]);
  });

  test('counts each value of a series afresh', () => {
    const atLimit = `fvj1:${nest('[', '', ']', MAX)}`;

    expect([...Fvj1Parser.parseStream(`${atLimit}\n${atLimit}`)].length).toBe(2);
    expect(() => [...Fvj1Parser.parseStream(`${atLimit}\nfvj1:${nest('[', '', ']', MAX + 1)}`)])
      .toThrow(`2:${5 + MAX + 1}: Nesting too deep: more than ${MAX} levels.`);
  });
});
