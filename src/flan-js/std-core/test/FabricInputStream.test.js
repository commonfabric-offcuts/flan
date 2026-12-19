import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricBlob, FabricBoolean, FabricInt, FabricIota,
  FabricObject, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FabricDataFormats } from '@this/std-builtins';
import { FabricInputStream } from '@this/std-core';
import { Utf8 } from '@this/util';

/**
 * Makes a byte source over the given bytes, which gives at most `chunk`
 * bytes per read, and records the size of each buffer it is asked to fill.
 *
 * @param {Array<number>|Uint8Array} bytes The bytes.
 * @param {number} [chunk] The most bytes per read.
 * @returns {{ source: { read: (buffer: Uint8Array) => number },
 *   reads: Array<number> }} The source and the record.
 */
const sourceOver = (bytes, chunk = Infinity) => {
  const all   = Uint8Array.from(bytes);
  const reads = [];
  let   at    = 0;

  const source = {
    read: (buffer) => {
      const count = Math.min(buffer.length, all.length - at, chunk);

      reads.push(buffer.length);
      buffer.set(all.subarray(at, at + count));
      at += count;

      return count;
    }
  };

  return { source, reads };
};

/**
 * Makes an input stream over the given bytes.
 *
 * @param {Array<number>|Uint8Array} bytes The bytes.
 * @param {number} [chunk] The most bytes per read of its source.
 * @returns {FabricInputStream} The stream.
 */
const streamOver = (bytes, chunk = Infinity) => new FabricInputStream(
  new FabricIota(-5n, 'in'), sourceOver(bytes, chunk).source);

/**
 * Reads up to a count of bytes from a stream, as `readBytes()`.
 *
 * @param {FabricInputStream} stream The stream.
 * @param {number|bigint} count The count.
 * @returns {?BaseFabricValue} What it gives.
 */
const readBytes = (stream, count) =>
  stream._model_readBytes(FabricInt.from(count));

/**
 * Gets the bytes of a blob, as an array of numbers.
 *
 * @param {?BaseFabricValue} blob The blob.
 * @returns {Array<number>} The bytes.
 */
const bytesOf = (blob) => {
  expect(blob).toBeInstanceOf(FabricBlob);

  const { value } = /** @type {FabricBlob} */ (blob);

  return [...value];
};

describe('FabricInputStream', () => {
  test('is an object of the class `InputStream`', () => {
    const iota   = new FabricIota(-5n, 'in');
    const stream = new FabricInputStream(iota, sourceOver([]).source);

    expect(stream).toBeInstanceOf(FabricObject);
    expect(stream.typeName).toBe('object');
    expect(stream.name).toBe('in');
    expect(stream.iota).toBe(iota);
    expect(FabricInputStream.CLASS_NAME).toBe('InputStream');
    expect(stream['_model_get class']()).toBe(FabricInputStream.CLASS);
    expect(FabricInputStream.CLASS.iota.sequence).toBeLessThan(0n);
    expect(Object.isFrozen(stream)).toBe(true);
    expect(stream.equals(stream)).toBe(true);
    expect(stream.equals(streamOver([]))).toBe(false);
  });

  test('checks its source', () => {
    const iota = new FabricIota(-5n);

    expect(() => new FabricInputStream(iota, /** @type {*} */ (null)))
      .toThrow(FlanArgError);
    expect(() => new FabricInputStream(iota, /** @type {*} */ ({})))
      .toThrow(FlanArgError);
  });

  test('reads nothing until a method asks', () => {
    const { source, reads } = sourceOver([1, 2]);

    new FabricInputStream(new FabricIota(-5n), source);
    expect(reads).toStrictEqual([]);
  });

  test('`readByte()` gives each byte as an `int`, then `void`', () => {
    const stream = streamOver([0, 1, 255, 128]);

    for (const byte of [0n, 1n, 255n, 128n]) {
      const got = stream._model_readByte();

      expect(got).toBeInstanceOf(FabricInt);
      expect(/** @type {FabricInt} */ (got).value).toBe(byte);
    }

    expect(stream._model_readByte()).toBeNull();
    expect(stream._model_readByte()).toBeNull();
  });

  test('`readBytes()` gives up to the count, fewer only at the end, then `void`', () => {
    const stream = streamOver([1, 2, 3, 4, 5]);

    expect(bytesOf(readBytes(stream, 2))).toStrictEqual([1, 2]);
    expect(bytesOf(readBytes(stream, 10))).toStrictEqual([3, 4, 5]);
    expect(readBytes(stream, 1)).toBeNull();
    expect(bytesOf(readBytes(stream, 0))).toStrictEqual([]);
  });

  test('`readBytes()` reads until it has the count, across a source\'s short reads', () => {
    const stream = streamOver([1, 2, 3, 4, 5, 6, 7], 2);

    expect(bytesOf(readBytes(stream, 5)))
      .toStrictEqual([1, 2, 3, 4, 5]);
    expect(bytesOf(readBytes(stream, 5)))
      .toStrictEqual([6, 7]);
  });

  test('`readBytes(0)` reads nothing', () => {
    const { source, reads } = sourceOver([1]);
    const stream = new FabricInputStream(new FabricIota(-5n), source);

    expect(bytesOf(readBytes(stream, 0))).toStrictEqual([]);
    expect(reads).toStrictEqual([]);
  });

  test('`readBytes()` takes a count larger than any input', () => {
    const stream = streamOver([1, 2]);

    expect(bytesOf(readBytes(stream, 2n ** 80n)))
      .toStrictEqual([1, 2]);
  });

  test('`readBytes()` checks its count', () => {
    const stream = streamOver([1]);

    expect(() => stream._model_readBytes(new FabricString('1')))
      .toThrow(FlanRuntimeError);
    expect(() => stream._model_readBytes(new FabricString('1')))
      .toThrow('Argument 1 of `.readBytes()` must be an `Int`; got a value of class `String`.');
    expect(() => readBytes(stream, -1))
      .toThrow('Argument 1 of `.readBytes()` must not be negative; got `-1`.');
  });

  test('`readSome()` gives what has arrived without waiting for more', () => {
    const { source, reads } = sourceOver([1, 2, 3, 4, 5, 6, 7], 2);
    const stream = new FabricInputStream(new FabricIota(-5n), source);

    // One underlying short read returns 2 bytes even when 10 were asked for.
    expect(bytesOf(stream._model_readSome(FabricInt.from(10))))
      .toStrictEqual([1, 2]);
    expect(reads).toHaveLength(1);

    // Next call pulls one more short read; limit caps what is returned.
    expect(bytesOf(stream._model_readSome(FabricInt.from(1))))
      .toStrictEqual([3]);
    expect(reads).toHaveLength(2);

    // Already-buffered byte is returned without another underlying read.
    expect(bytesOf(stream._model_readSome(FabricInt.from(10))))
      .toStrictEqual([4]);
    expect(reads).toHaveLength(2);

    // Huge maxBytes behaves like unbounded for a single read.
    expect(bytesOf(stream._model_readSome(FabricInt.from(2n ** 80n))))
      .toStrictEqual([5, 6]);
    expect(bytesOf(stream._model_readSome(FabricInt.from(10))))
      .toStrictEqual([7]);
    expect(stream._model_readSome(FabricInt.from(10))).toBeNull();
  });

  test('`readSome(0)` reads nothing and `readSome()` checks its argument and closed state', () => {
    const { source, reads } = sourceOver([1]);
    const stream = new FabricInputStream(new FabricIota(-5n), source);

    expect(bytesOf(stream._model_readSome(FabricInt.from(0))))
      .toStrictEqual([]);
    expect(reads).toStrictEqual([]);

    expect(() => stream._model_readSome(new FabricString('1')))
      .toThrow('Argument 1 of `.readSome()` must be an `Int`; got a value of class `String`.');
    expect(() => stream._model_readSome(FabricInt.from(-1)))
      .toThrow('Argument 1 of `.readSome()` must not be negative; got `-1`.');

    stream._model_close();
    expect(() => stream._model_readSome(FabricInt.from(0)))
      .toThrow('Cannot read from an input stream: it is closed.');
    expect(() => stream._model_readSome(FabricInt.from(4)))
      .toThrow('Cannot read from an input stream: it is closed.');
  });

  test('`readAll()` gives the rest, then an empty `blob`', () => {
    const stream = streamOver([1, 2, 3], 1);

    expect(/** @type {FabricInt} */ (stream._model_readByte()).value).toBe(1n);
    expect(bytesOf(stream._model_readAll())).toStrictEqual([2, 3]);
    expect(bytesOf(stream._model_readAll())).toStrictEqual([]);
    expect(stream._model_readByte()).toBeNull();
  });

  test('stops asking its source once it has said the input ended', () => {
    const { source, reads } = sourceOver([1]);
    const stream = new FabricInputStream(new FabricIota(-5n), source);

    stream._model_readAll();
    const count = reads.length;

    stream._model_readAll();
    stream._model_readByte();
    readBytes(stream, 3);
    expect(reads).toHaveLength(count);
  });

  test('keeps its place across reads of a long input, as many reads of the source', () => {
    const length = 300_000;
    const bytes  = new Uint8Array(length).map((v_unused, i) => i % 251);
    const stream = streamOver(bytes, 1000);
    const first  = bytesOf(readBytes(stream, 100_001));
    const byte   = /** @type {FabricInt} */ (stream._model_readByte()).value;
    const rest   = bytesOf(stream._model_readAll());

    expect(first).toStrictEqual([...bytes.subarray(0, 100_001)]);
    expect(byte).toBe(BigInt(bytes[100_001]));
    expect(rest).toStrictEqual([...bytes.subarray(100_002)]);
  });

  test('a blob it gives does not change as it reads on', () => {
    const stream = streamOver([1, 2, 3, 4], 1);
    const first  = readBytes(stream, 2);

    stream._model_readAll();
    expect(bytesOf(first)).toStrictEqual([1, 2]);
  });

  test.each`
    label                      | isTerminal   | expected
    ${'no fact'}               | ${undefined} | ${false}
    ${'not a terminal'}        | ${false}     | ${false}
    ${'a terminal'}            | ${true}      | ${true}
    ${'a non-boolean fact'}    | ${'yes'}     | ${false}
  `('gives `isTerminal` $expected for $label, also when closed', ({ isTerminal, expected }) => {
    const source = { read: () => 0 };

    if (isTerminal !== undefined) {
      source.isTerminal = isTerminal;
    }

    const stream = new FabricInputStream(new FabricIota(-5n), source);
    const want   = expected ? FabricBoolean.TRUE : FabricBoolean.FALSE;

    expect(stream['_model_get isTerminal']()).toBe(want);
    stream._model_close();
    expect(stream['_model_get isTerminal']()).toBe(want);
    expect(stream['_model_get columns']).toBeUndefined();
  });
});

/**
 * Makes an input stream over the given text, as UTF-8.
 *
 * @param {string} text The text.
 * @param {number} [chunk] The most bytes per read of its source.
 * @returns {FabricInputStream} The stream.
 */
const streamOfText = (text, chunk = Infinity) =>
  streamOver(Utf8.encode(text), chunk);

/**
 * Reads a value from a stream, as a data format's `read()` does, with options
 * written as FVAL1, and gives it as compact FVAL1. The options' key `format`
 * (a symbol), which is no read option, names the data format (FVAL1 with
 * none), and is taken out of the options the format's `read()` gets.
 *
 * @param {FabricInputStream} stream The stream.
 * @param {?string} [options] The options, as FVAL1 text, or `null` for none.
 * @returns {?string} The value, as compact FVAL1, or `null` for none.
 */
const readValue = (stream, options = null) => {
  let   format  = 'fval1';
  let   rest    = null;

  if (options !== null) {
    const parsed = Fval1Parser.parseOne(options);

    if (parsed instanceof FabricRecord) {
      const name = parsed.getElseNull('format');

      if (name !== null) {
        format = /** @type {*} */ (name).string;
      }

      rest = parsed._model_without(new FabricSymbol('format'));
    } else {
      rest = parsed;
    }
  }

  const dataFormat =
    /** @type {*} */ (FabricDataFormats.forNameElseNull(format));
  // The rest of the options are the keyword arguments of `read()`.
  const value = (rest === null)
    ? dataFormat._model_read(stream)
    : dataFormat._model_read(stream,
      new Map(/** @type {*} */ (rest).entries()));

  return (value === null)
    ? null
    : Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);
};

/**
 * Reads values from a stream until it has none, as {@link readValue} does.
 *
 * @param {FabricInputStream} stream The stream.
 * @param {?string} [options] The options, as FVAL1 text, or `null` for none.
 * @returns {Array<string>} The values, as compact FVAL1.
 */
const readValues = (stream, options = null) => {
  const result = [];

  for (let value = readValue(stream, options); value !== null;
    value = readValue(stream, options)) {
    result.push(value);
  }

  return result;
};

/**
 * Gets the byte `readByte()` gives, as a number.
 *
 * @param {FabricInputStream} stream The stream.
 * @returns {?number} The byte, or `null` for none.
 */
const readByte = (stream) => {
  const got = stream._model_readByte();

  return (got === null) ? null : Number(/** @type {FabricInt} */ (got).value);
};

describe('reading values through a data format', () => {
  test('reads FVAL1 by default, a value per call, then `void`', () => {
    const stream = streamOfText('  123\n[1, 2]{a: 1} // c\n"x" @y\n');

    expect(readValues(stream)).toStrictEqual(
      ['123', '[1,2]', '{a:1}', '"x"', '@y']);
    expect(readValue(stream)).toBeNull();
  });

  test.each`
    format       | text                            | values
    ${'@fval1'}  | ${'fval1: 1 #0x[00]'}           | ${['1', '#0x[00]']}
    ${'@fvj1'}   | ${'fvj1:[1, "x"]\nfvj1:2'}      | ${['[1.0,"x"]', '2.0']}
    ${'@json'}   | ${'[1, "x"] {"a": null}'}       | ${['[1.0,"x"]', '{a:null}']}
    ${'@jsonc'}  | ${'// a\n1 /* b */ 2 // c\n'}   | ${['1.0', '2.0']}
  `('reads the format $format', ({ format, text, values }) => {
    expect(readValues(streamOfText(text), `{ format: ${format} }`))
      .toStrictEqual(values);
  });

  test('reads a value whose bytes arrive one by one, and characters of any width', () => {
    const stream = streamOfText('["é", "€", "😀"] "ü"', 1);

    expect(readValues(stream)).toStrictEqual(['["é","€","😀"]', '"ü"']);
  });

  test('leaves the bytes after the value for the next read, whatever they are', () => {
    const stream = streamOver([...Utf8.encode('"é"\n'), 0xff, 0x00]);

    expect(readValue(stream)).toBe('"é"');
    expect(readByte(stream)).toBe(0x0a);
    expect(bytesOf(stream._model_readAll())).toStrictEqual([0xff, 0x00]);
  });

  test('starts where a byte read stopped, and a byte read where it stopped', () => {
    const stream = streamOfText('[1]{a: 1}\n 2 3');

    expect(readValue(stream)).toBe('[1]');
    expect(readByte(stream)).toBe(0x7b);
    expect(() => readValue(stream)).toThrow('in:1:5: Unknown format prefix `a:`.');
  });

  test('reads in the format each call asks for', () => {
    const stream = streamOfText('1 2\nthree\n[4]');

    expect(readValue(stream)).toBe('1');
    expect(readValue(stream, '{ format: @json }')).toBe('2.0');
    expect(readValue(stream, '{ format: @string }')).toBe('""');
    expect(readValue(stream, '{ format: @string }')).toBe('"three"');
    expect(readValue(stream)).toBe('[4]');
  });

  test('reads many values from one block of the source, each in time for its size', () => {
    const count  = 20_000;
    const stream = streamOfText('1 '.repeat(count));

    expect(readValues(stream)).toHaveLength(count);
  });

  test('locates a syntax error in the input as a whole, across earlier reads', () => {
    const stream = streamOfText('1\n[2]\r\n x ]');

    expect(readValue(stream)).toBe('1');
    expect(readByte(stream)).toBe(0x0a);
    expect(readValue(stream)).toBe('[2]');
    expect(readByte(stream)).toBe(0x0d);
    expect(() => readValue(stream)).toThrow('in:3:2: Unexpected word: `x`.');
  });

  test('counts a column per character, and a line break split between reads once', () => {
    const stream = streamOfText('"é😀" ]');

    expect(readValue(stream)).toBe('"é😀"');
    expect(() => readValue(stream)).toThrow('in:1:6: Unmatched `]`.');

    const pair = streamOfText('\r\n ]');

    expect(readByte(pair)).toBe(0x0d);
    expect(() => readValue(pair)).toThrow('in:2:2: Unmatched `]`.');
  });

  test('locates bytes which are not UTF-8 in the input as a whole, once the parser reaches them', () => {
    const stream = streamOver([0x31, 0x0a, 0x32, 0x20, 0xff, 0x33]);

    expect(readValue(stream)).toBe('1');
    expect(readValue(stream)).toBe('2');
    expect(() => readValue(stream))
      .toThrow('in:2:3: Invalid UTF-8 byte sequence at byte 4.');

    const cut = streamOver([0x22, 0x61, 0xc3]);

    expect(() => readValue(cut))
      .toThrow('in:1:3: Invalid UTF-8 byte sequence at byte 2.');
  });

  test('has no path in its errors when it has no name', () => {
    const stream = new FabricInputStream(
      new FabricIota(-5n), sourceOver(Utf8.encode(' ]')).source);

    expect(() => readValue(stream)).toThrow(/^1:2: Unmatched `\]`\.$/);
  });

  test.each`
    split                   | text           | values
    ${null}                 | ${'a\nb\r\nc'} | ${['"a"', '"b"', '"c"']}
    ${null}                 | ${'a\nb\n'}    | ${['"a"', '"b"', '""']}
    ${null}                 | ${''}          | ${['""']}
    ${'@newlineSeparated'}  | ${'\r\r\n'}    | ${['""', '""', '""']}
    ${'@newlineTerminated'} | ${'x\ny\rz\r\n'} | ${['"x\\n"', '"y\\r"', '"z\\r\\n"']}
    ${'@newlineTerminated'} | ${'a\nb'}      | ${['"a\\n"', '"b"']}
    ${'@newlineTerminated'} | ${''}          | ${[]}
    ${'@nullSeparated'}     | ${'a\0b\nc\0'} | ${['"a"', '"b\\nc"', '""']}
    ${'@nullTerminated'}    | ${'a\0b'}      | ${['"a\\u{0}"', '"b"']}
  `('reads `string` split as $split: $text', ({ split, text, values }) => {
    const options = (split === null)
      ? '{ format: @string }'
      : `{ format: @string, split: ${split} }`;

    expect(readValues(streamOfText(text, 1), options)).toStrictEqual(values);
  });

  test('a `-separated` newline read gives a string at a carriage return whose next byte is not read yet, and skips a newline after it on the next read', () => {
    const options        = '{ format: @string }';
    const { source, reads } = sourceOver(Utf8.encode('a\r\nb\r'), 2);
    const stream         = new FabricInputStream(new FabricIota(-5n), source);

    // The source gives `a\r` first: the string comes without another read.
    expect(readValue(stream, options)).toBe('"a"');
    expect(reads.length).toBe(1);

    // `\nb` is next: its newline is the rest of the first break.
    expect(readValue(stream, options)).toBe('"b"');
    expect(readValue(stream, options)).toBe('""');
    expect(readValue(stream, options)).toBeNull();
  });

  test('a `\r\n` split across reads is one break, but another read between them takes the newline', () => {
    const options = '{ format: @string }';
    const stream  = streamOfText('a\r\nb', 2);

    expect(readValue(stream, options)).toBe('"a"');
    expect(readByte(stream)).toBe(0x0a);
    expect(readValue(stream, options)).toBe('"b"');
  });

  test('a `-separated` string read gives the final empty string only after a separator it read', () => {
    const options = '{ format: @string }';
    const stream  = streamOfText('a\n');

    expect(readValue(stream, options)).toBe('"a"');
    expect(readByte(stream)).toBeNull();
    expect(readValue(stream, options)).toBe('""');
    expect(readValue(stream, options)).toBeNull();

    const taken = streamOfText('a\nb');

    expect(readValue(taken, options)).toBe('"a"');
    expect(readByte(taken)).toBe(0x62);
    expect(readValue(taken, options)).toBeNull();
  });

  test('locates `string` input which is not UTF-8 in the input as a whole', () => {
    const stream = streamOver([0x61, 0x0a, 0x62, 0xc0, 0x0a]);
    const string = /** @type {*} */ (FabricDataFormats.forNameElseNull('string'));

    expect(string._model_read(stream)).toStrictEqual(new FabricString('a'));
    expect(() => string._model_read(stream))
      .toThrow('in:2:2: Invalid UTF-8 byte sequence at byte 3.');
  });

  test.each`
    format      | text                                 | value
    ${'@fval1'} | ${'// a\n{a: 1} /* b */\n'}           | ${'{a:1}'}
    ${'@fvj1'}  | ${'fvj1:{"/Symbol@1":"s"}\n'}         | ${'@s'}
    ${'@json'}  | ${' [1, "x"] '}                      | ${'[1.0,"x"]'}
    ${'@jsonc'} | ${'/* a */ 2 // b'}                  | ${'2.0'}
  `('with `toEnd`, reads the rest of the input as exactly one value: $format', ({ format, text, value }) => {
    const stream = streamOfText(text, 1);

    expect(readValue(stream, `{ format: ${format}, toEnd: true }`)).toBe(value);
    expect(readValue(stream)).toBeNull();
    expect(readByte(stream)).toBeNull();
  });

  test('with `toEnd`, starts where the last read stopped', () => {
    const stream = streamOfText('1 [2,\n 3]  ');

    expect(readValue(stream)).toBe('1');
    expect(readValue(stream, '{ toEnd: true }')).toBe('[2,3]');
  });

  test.each`
    text          | message
    ${''}         | ${'in:1:1: Expected a value; found none.'}
    ${'  // c\n'} | ${'in:2:1: Expected a value; found none.'}
    ${'1 2'}      | ${'in:1:3: Unexpected token `2` after the value.'}
    ${'[1] ]'}    | ${'in:1:5: Unmatched `]`.'}
  `('with `toEnd`, rejects input which is not exactly one value: $text', ({ text, message }) => {
    expect(() => readValue(streamOfText(text), '{ toEnd: true }'))
      .toThrow(message);
  });

  test('with `toEnd`, locates an error in the input as a whole, across earlier reads', () => {
    const stream = streamOfText('1\n[2]\r\n x ]');

    expect(readValue(stream)).toBe('1');
    expect(() => readValue(stream, '{ toEnd: true }'))
      .toThrow('in:3:2: Unexpected token `x` after the value.');
  });

  test('with `toEnd`, reads the rest of `string` input as one string, empty at the end', () => {
    const options = '{ format: @string, toEnd: true }';
    const stream  = streamOfText('a\nb\r\nc\0\n', 1);

    expect(readValue(stream, '{ format: @string }')).toBe('"a"');
    expect(readValue(stream, options)).toBe('"b\\r\\nc\\u{0}\\n"');
    expect(readValue(stream, options)).toBe('""');
    expect(readValue(stream, '{ format: @string }')).toBeNull();
    expect(readValue(streamOfText(''), options)).toBe('""');
  });

  test('with `toEnd`, locates `string` input which is not UTF-8 in the input as a whole', () => {
    const stream = streamOver([0x61, 0x0a, 0x62, 0xc0, 0x0a]);

    expect(readValue(stream, '{ format: @string }')).toBe('"a"');
    expect(() => readValue(stream, '{ format: @string, toEnd: true }'))
      .toThrow('in:2:2: Invalid UTF-8 byte sequence at byte 3.');
  });

  test('with `toEnd: false`, reads as with no `toEnd`', () => {
    const stream = streamOfText('1 2');

    expect(readValue(stream, '{ toEnd: false }')).toBe('1');
    expect(readValue(stream, '{ format: @string, split: @nullSeparated, toEnd: false }'))
      .toBe('" 2"');
  });

  // These call `read()` directly, as the runtime does once it has checked the
  // keywords against those `read()` declares (a call from Flan with an
  // undeclared keyword gets the runtime's "takes no keyword argument").
  test.each`
    options                                    | message
    ${'{ format: @string, split: @comma }'}    | ${'Unknown read split: `comma`.'}
    ${'{ split: @nullSeparated }'}             | ${'Cannot use the keyword argument `split` with the format `fval1`.'}
    ${'{ format: @json, split: @nullTerminated }'} | ${'Cannot use the keyword argument `split` with the format `json`.'}
    ${'{ formats: @json }'}                    | ${'Unknown keyword argument: `formats`.'}
    ${'{ toEnd: @yes }'}                       | ${'Keyword argument `toEnd` must be a `Boolean`; got a value of class `Symbol`.'}
    ${'{ format: @string, split: @nullTerminated, toEnd: true }'} | ${'Cannot use the keyword argument `split` with `toEnd: true`.'}
  `('checks its keyword arguments: $options', ({ options, message }) => {
    const stream = streamOfText('1');

    expect(() => readValue(stream, options)).toThrow(FlanRuntimeError);
    expect(() => readValue(stream, options)).toThrow(message);
    expect(readValue(stream)).toBe('1');
  });

  test('`read` declares the keyword arguments it takes', () => {
    const keywordsOf = (name) => BaseFabricValue.keywordArgsOf(
      /** @type {*} */ (FabricDataFormats.forNameElseNull(name))._model_read);

    expect(keywordsOf('fval1')).toStrictEqual(['toEnd']);
    expect(keywordsOf('string')).toStrictEqual(['split', 'toEnd']);
  });

  test('has no model method `readValue`', () => {
    expect(/** @type {*} */ (FabricInputStream.prototype)._model_readValue)
      .toBeUndefined();
  });

  test('keeps its byte buffer bounded while reading a large multi-chunk value', () => {
    const item  = `"${'café 😀 '.repeat(120)}"`;
    const body  = `[${Array.from({ length: 400 }, () => item).join(',')}]`;
    const bytes = Utf8.encode(body);

    // Append raw non-UTF-8 bytes right after the value to verify trailing
    // bytes stay intact for subsequent reads.
    const full = new Uint8Array(bytes.length + 3);

    full.set(bytes, 0);
    full.set([0x0a, 0xff, 0x00], bytes.length);

    const stream = streamOver(full, 65536);
    const got    = readValue(stream);

    expect(got).toBe(body);
    expect(bytes.length).toBeGreaterThan(512 * 1024);
    expect(stream._testing_bufferLength()).toBeLessThanOrEqual(256 * 1024);
    expect(readByte(stream)).toBe(0x0a);
    expect(bytesOf(stream._model_readAll())).toStrictEqual([0xff, 0x00]);
  });

  test('locates a syntax or UTF-8 error accurately after releasing chunks during a large value', () => {
    const prefix = `[${Array.from(
      { length: 200 }, () => `"${'é😀a'.repeat(300)}"`).join(',')}]`;
    const cols   = [...prefix].length;

    // A syntax error right after a large single-line value.
    const afterSyntax = streamOfText(`${prefix} ]`, 65536);

    expect(readValue(afterSyntax)).toBe(prefix);
    expect(afterSyntax._testing_bufferLength()).toBeLessThanOrEqual(256 * 1024);
    expect(() => readValue(afterSyntax))
      .toThrow(`in:1:${cols + 2}: Unmatched \`]\`.`);

    // A UTF-8 error right after a large value, split across chunks.
    const prefixBytes = Utf8.encode(`${prefix}\n`);
    const badBytes    = new Uint8Array(prefixBytes.length + 2);

    badBytes.set(prefixBytes, 0);
    badBytes.set([0x20, 0xff], prefixBytes.length);

    const afterUtf8 = streamOver(badBytes, 65536);

    expect(readValue(afterUtf8)).toBe(prefix);
    expect(() => readValue(afterUtf8)).toThrow(
      `in:2:2: Invalid UTF-8 byte sequence at byte ${prefixBytes.length + 1}.`);
  });

  test('handles a multi-byte UTF-8 sequence split across a chunk boundary during a large value', () => {
    // Pad the opening string so a 3-byte UTF-8 character (`€`) straddles the
    // 64 KiB boundary, followed by many more items so earlier chunks release.
    const head   = `["${'a'.repeat(65530)}"`;
    const mid    = `,"€${'b'.repeat(200)}"`;
    const tail   = Array.from({ length: 200 }, () => `,"${'c'.repeat(1000)}"`)
      .join('');
    const valid  = `${head}${mid}${tail}]`;
    const stream = streamOfText(valid, 65536);

    expect(readValue(stream)).toBe(valid);
    expect(stream._testing_bufferLength()).toBeLessThanOrEqual(256 * 1024);

    // Now corrupt the continuation byte across the 64 KiB boundary.
    const bad = Utf8.encode(valid);
    const at  = Utf8.encode(head).length + 2; // Lead byte of `€` (0xe2).

    bad[at + 1] = 0x20;

    const broken = streamOver(bad, 65536);

    expect(() => readValue(broken)).toThrow(
      `in:1:${at + 1}: Invalid UTF-8 byte sequence at byte ${at}.`);
  });

  test('with `toEnd`, streams a large value with a bounded byte buffer', () => {
    const body   = `"${'naïve 😀 '.repeat(40_000)}"`;
    const bytes  = Utf8.encode(body);
    const stream = streamOver(bytes, 65536);

    expect(readValue(stream, '{ toEnd: true }')).toBe(body);
    expect(stream._testing_bufferLength()).toBeLessThanOrEqual(131072);
    expect(readValue(stream)).toBeNull();
    expect(readByte(stream)).toBeNull();
  });

  test('with `toEnd`, locates a syntax or UTF-8 error deep in a large value, and reports syntax errors before later read failures', () => {
    // Deep syntax error after multiple released chunks.
    const items = Array.from(
      { length: 250 }, () => `"${'café '.repeat(200)}"`).join(',\n');
    const badSyntax    = `[${items},\n  )]`;
    const syntaxStream = streamOfText(badSyntax, 65536);

    expect(() => readValue(syntaxStream, '{ toEnd: true }'))
      .toThrow('in:251:3: Unexpected token `)`; expected a value.');
    expect(syntaxStream._testing_bufferLength()).toBeLessThanOrEqual(131072);

    // Deep UTF-8 error after multiple released chunks.
    const goodPrefix = Utf8.encode(`[${items},\n"x`);
    const badUtf8    = new Uint8Array(goodPrefix.length + 3);

    badUtf8.set(goodPrefix, 0);
    badUtf8.set([0xff, 0x22, 0x5d], goodPrefix.length);

    const utf8Stream = streamOver(badUtf8, 65536);

    expect(() => readValue(utf8Stream, '{ toEnd: true }')).toThrow(
      `in:251:3: Invalid UTF-8 byte sequence at byte ${goodPrefix.length}.`);
    expect(utf8Stream._testing_bufferLength()).toBeLessThanOrEqual(131072);

    // Syntax error in the first chunk is reported before a later source read
    // error (`EIO`).
    let calls = 0;
    const earlyFail = new FabricInputStream(new FabricIota(-5n, 'in'), {
      read: (buffer) => {
        calls++;

        if (calls === 1) {
          const chunk = Utf8.encode('[1, )]');

          buffer.set(chunk);
          return chunk.length;
        }

        throw new Error('EIO');
      }
    });

    expect(() => readValue(earlyFail, '{ toEnd: true }'))
      .toThrow('in:1:5: Unexpected token `)`; expected a value.');
    expect(calls).toBe(1);
  });

  test('counts CR and CRLF breaks inside and split across released chunks accurately', () => {
    // Place a `\r\n` pair directly across the 64 KiB boundary (CR at byte
    // 65535, LF at byte 65536), plus standalone `\r`, `\n`, and `\r\n` breaks
    // before and after it, so chunks are released mid-value.
    const first   = `"${'a'.repeat(65530)}"`;
    // `[` (1) + first (65532) + `,` (1) + ` ` (1) = 65535 bytes before `\r\n`.
    const breaks  = ['\r', '\r\n', '\n'];
    const before  = `[${first}, \r`;
    const rest    = `\n"b",\r"c",\r\n${
      Array.from({ length: 200 },
        (_unused, i) => `"${'x'.repeat(1000)}"${breaks[i % 3]}`).join(',')
    },"end"]`;
    const full    = `${before}${rest} ]`;
    const stream  = streamOfText(full, 65536);

    expect(Utf8.encode(before).length).toBe(65536);
    expect(readValue(stream)).not.toBeNull();
    expect(stream._testing_bufferLength()).toBeLessThanOrEqual(256 * 1024);

    // Count expected line and column over `before + rest` (before ` ]`):
    // 1 (`\r\n` across boundary) + 1 (`\r`) + 1 (`\r\n`) + 200 (loop) = 203
    // breaks -> line 204; after the last break sits `,"end"]` (7 chars) + ` `
    // (1 char) -> `]` is at column 9.
    expect(() => readValue(stream)).toThrow('in:204:9: Unmatched `]`.');
  });

  test('a failed value read leaves the stream usable for later reads and close', () => {
    const body   = `[${Array.from(
      { length: 200 }, () => `"${'a'.repeat(1000)}"`).join(',')}, )] tail`;
    const stream = streamOfText(body, 65536);

    expect(() => readValue(stream))
      .toThrow('Unexpected token `)`; expected a value.');

    // Where a later read resumes is unspecified; it must still read cleanly
    // to the end of the input and allow closing.
    const rest = stream._model_readAll();

    expect(rest).toBeInstanceOf(FabricBlob);
    expect(stream._model_readByte()).toBeNull();
    expect(readValue(stream)).toBeNull();
    expect(stream._model_close()).toBeNull();
    expect(stream.closed).toBe(true);
  });
});

describe('FabricInputStream reading from a failing source', () => {
  /**
   * Makes a stream whose source gives some bytes, and then throws.
   *
   * @param {*} thrown What the source throws.
   * @param {?string} [name] The stream's name.
   * @returns {FabricInputStream} The stream.
   */
  const failingStream = (thrown, name = 'in') => {
    let given = false;
    const source = {
      read: (buffer) => {
        if (given) {
          throw thrown;
        }

        given = true;
        buffer[0] = 0x31;

        return 1;
      }
    };

    return new FabricInputStream(new FabricIota(-5n, name), source);
  };

  test('makes a host error a runtime error, for every read', () => {
    const error = new Error('EIO');

    for (const read of [
      (s) => s._model_readAll(),
      (s) => readBytes(s, 2),
      (s) => readValue(s),
      (s) => readValue(s, '{ format: @string }')
    ]) {
      const stream = failingStream(error);

      expect(() => read(stream)).toThrow(FlanRuntimeError);
    }

    expect(() => failingStream(error)._model_readAll())
      .toThrow('Cannot read from `in`: EIO.');
    expect(() => failingStream('broken', null)._model_readAll())
      .toThrow('Cannot read from an input stream: broken.');
  });

  test('keeps what it read before the failure', () => {
    const stream = failingStream(new Error('nope'));

    expect(readByte(stream)).toBe(0x31);
    expect(() => readByte(stream)).toThrow('Cannot read from `in`: nope');
  });

  test('passes a library error through as it is', () => {
    const error = FlanRuntimeError.textTooLong(1);

    expect(() => failingStream(error)._model_readAll()).toThrow(error);
  });

  test('`close` closes the source once, and after it every read is an error', () => {
    let   closes = 0;
    const source = {
      ...sourceOver([1, 2, 3]).source,
      close: () => { closes++; }
    };
    const stream = new FabricInputStream(new FabricIota(-5n, 'in'), source);
    const closed =
      new FlanRuntimeError('Cannot read from `in`: it is closed.');

    expect(stream._model_readByte()?.equals(new FabricInt(1n))).toBe(true);
    expect(stream.closed).toBe(false);
    expect(stream._model_close()).toBeNull();
    expect(stream._model_close()).toBeNull();
    expect(stream.closed).toBe(true);
    expect(closes).toBe(1);
    expect(() => stream._model_readByte()).toThrow(closed);
    expect(() => stream._model_readBytes(new FabricInt(0n))).toThrow(closed);
    expect(() => stream._model_readAll()).toThrow(closed);
    expect(() => readValue(stream)).toThrow(closed);
  });

  test('is closed from the start over a source which says it is `closed`', () => {
    let   reads  = 0;
    let   closes = 0;
    const source = {
      read:   () => { reads++; return 0; },
      close:  () => { closes++; },
      closed: true
    };
    const stream = new FabricInputStream(new FabricIota(-5n, 'in'), source);
    const closed =
      new FlanRuntimeError('Cannot read from `in`: it is closed.');

    expect(stream.closed).toBe(true);
    expect(() => stream._model_readByte()).toThrow(closed);
    expect(() => stream._model_readAll()).toThrow(closed);
    expect(() => readValue(stream)).toThrow(closed);
    expect(stream._model_close()).toBeNull();
    expect(reads).toBe(0);
    expect(closes).toBe(0);
  });

  test('is closed once its source comes to say it is `closed`, bytes held or not', () => {
    const source = { ...sourceOver([1, 2, 3]).source, closed: false };
    const stream = new FabricInputStream(new FabricIota(-5n, 'in'), source);

    expect(stream._model_readByte()?.equals(new FabricInt(1n))).toBe(true);
    expect(stream.closed).toBe(false);

    source.closed = true;
    expect(stream.closed).toBe(true);
    expect(() => stream._model_readByte())
      .toThrow(new FlanRuntimeError('Cannot read from `in`: it is closed.'));
  });

  test('`close` of a stream with no name, or a source with no `close`, is fine', () => {
    const stream = new FabricInputStream(
      new FabricIota(-5n), sourceOver([1]).source);

    stream._model_close();
    expect(() => stream._model_readAll())
      .toThrow(new FlanRuntimeError(
        'Cannot read from an input stream: it is closed.'));
  });
});

describe('FabricInputStream#remake() shared state', () => {
  test('is a distinct stream sharing source, `isTerminal`, and byte reads', () => {
    const source = {
      ...sourceOver([10, 20, 30, 40, 50], 2).source,
      isTerminal: true
    };
    const first  = new FabricInputStream(new FabricIota(-5n, 'stdin'), source);
    const second = first.remake(new FabricIota(0n, 'stdin'));

    expect(second).toBeInstanceOf(FabricInputStream);
    expect(second).not.toBe(first);
    expect(first.equals(second)).toBe(false);
    expect(Object.isFrozen(second)).toBe(true);
    expect(second.source).toBe(source);
    expect(second['_model_get isTerminal']()).toBe(FabricBoolean.TRUE);

    expect(readByte(first)).toBe(10);
    expect(bytesOf(readBytes(second, 2))).toStrictEqual([20, 30]);
    expect(readByte(first)).toBe(40);
    expect(bytesOf(second._model_readAll())).toStrictEqual([50]);
    expect(readByte(first)).toBeNull();
  });

  test('interleaves value reads, look-ahead, byte reads, and line/column counting', () => {
    const first  = streamOfText('1+2\n"é😀"\n[3]\r\n  ]');
    const second = first.remake(new FabricIota(0n, 'in'));

    // `1` leaves look-ahead at `+` in the parser series; `second` takes `+`,
    // which must invalidate the series so `first` reads `2` next.
    expect(readValue(first)).toBe('1');
    expect(readByte(second)).toBe(0x2b);
    expect(readValue(first)).toBe('2');

    // Consecutive value reads across both sides reuse the series cleanly.
    expect(readValue(second)).toBe('"é😀"');
    expect(readValue(first)).toBe('[3]');

    // Split `\r\n` across a byte read on `first` and a value read on `second`.
    expect(readByte(first)).toBe(0x0d);
    expect(() => readValue(second)).toThrow('in:4:3: Unmatched `]`.');
  });

  test('interleaves format switches, `toEnd`, and `readRestText` after value reads', () => {
    const first  = streamOfText('1 2\n3 4');
    const second = first.remake(new FabricIota(0n, 'in'));

    expect(readValue(first)).toBe('1');
    expect(readValue(second, '{ format: @json }')).toBe('2.0');
    expect(readByte(first)).toBe(0x0a);
    expect(readValue(second)).toBe('3');
    expect(readValue(first, '{ toEnd: true }')).toBe('4');
    expect(readByte(second)).toBeNull();

    const textA = streamOfText('1 rest');
    const textB = textA.remake(new FabricIota(1n, 'in'));

    expect(readValue(textA)).toBe('1');
    expect(textB.readRestText()).toBe(' rest');
    expect(readByte(textA)).toBeNull();
  });

  test('shares `-separated` string split state (`\\r\\n` and final empty string)', () => {
    const options = '{ format: @string }';
    const first   = streamOfText('a\r\nb\n', 2);
    const second  = first.remake(new FabricIota(0n, 'in'));

    // `a\r` arrives in the first 2-byte chunk (`#afterReturn = true`).
    expect(readValue(first, options)).toBe('"a"');
    expect(readValue(second, options)).toBe('"b"');
    expect(readValue(first, options)).toBe('""');
    expect(readValue(second, options)).toBeNull();
  });

  test('keeps buffer bounded and locations accurate across large multi-chunk values', () => {
    const prefix = `[${Array.from(
      { length: 200 }, () => `"${'é😀a'.repeat(300)}"`).join(',')}]`;
    const cols   = [...prefix].length;
    const first  = streamOfText(`${prefix} ]`, 65536);
    const second = first.remake(new FabricIota(0n, 'in'));

    expect(readValue(first)).toBe(prefix);
    expect(first._testing_bufferLength()).toBeLessThanOrEqual(256 * 1024);
    expect(second._testing_bufferLength()).toBe(first._testing_bufferLength());
    expect(() => readValue(second))
      .toThrow(`in:1:${cols + 2}: Unmatched \`]\`.`);
  });

  test('reports each stream\'s own name on syntax errors even with a shared series', () => {
    const first  = streamOfText('1 ]');
    const second = first.remake(new FabricIota(0n, 'other'));

    expect(readValue(first)).toBe('1');
    expect(() => readValue(second)).toThrow('other:1:3: Unmatched `]`.');
  });

  test('shares closed state across close from either side and from the host source', () => {
    let   closes = 0;
    const source = {
      ...sourceOver(Utf8.encode('1 2 3')).source,
      close: () => { closes++; }
    };
    const first  = new FabricInputStream(new FabricIota(-5n, 'stdin'), source);
    const second = first.remake(new FabricIota(0n, 'stdin'));
    const third  = second.remake(new FabricIota(1n, 'stdin'));

    // Leave parser look-ahead buffered before closing from `second`.
    expect(readValue(first)).toBe('1');
    second.close();

    expect([first.closed, second.closed, third.closed, closes])
      .toStrictEqual([true, true, true, 1]);
    first.close();
    third.close();
    expect(closes).toBe(1);
    expect(() => readValue(first))
      .toThrow('Cannot read from `stdin`: it is closed.');
    expect(() => readBytes(third, 0))
      .toThrow('Cannot read from `stdin`: it is closed.');

    // Host closing the source via `source.closed = true`.
    let   hostCloses = 0;
    const hostSource = {
      ...sourceOver(Utf8.encode('1 2')).source,
      closed: false,
      close:  () => { hostCloses++; }
    };
    const a = new FabricInputStream(new FabricIota(-5n, 'stdin'), hostSource);
    const b = a.remake(new FabricIota(0n, 'stdin'));

    expect(readValue(a)).toBe('1');
    hostSource.closed = true;
    expect([a.closed, b.closed]).toStrictEqual([true, true]);
    expect(() => readValue(b))
      .toThrow('Cannot read from `stdin`: it is closed.');
    a.close();
    b.close();
    expect(hostCloses).toBe(0);
  });
});
