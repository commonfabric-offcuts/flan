import { FabricString, FabricSymbol, IotaFactory } from '@this/data-model';
import { FabricDataFormat, FabricDataFormats } from '@this/std-builtins';
import {
  FabricForwarder, FabricInputStream, FabricRewindableInputStream,
  FabricStreamMark
} from '@this/std-core';
import { Utf8 } from '@this/util';

/**
 * Makes a stream which is named `own` over a source which is named `source`.
 *
 * @param {Uint8Array} bytes What it reads.
 * @returns {FabricInputStream} The stream.
 */
function plainOver(bytes) {
  let at = 0;

  return new FabricInputStream(
    new IotaFactory().makeIota('own'),
    FabricInputStream.makeState({
      read: (buffer) => {
        const count = Math.min(buffer.length, bytes.length - at);

        buffer.set(bytes.subarray(at, at + count));
        at += count;
        return count;
      }
    }, 'source'));
}

/**
 * Wraps a stream in a rewindable one.
 *
 * @param {FabricInputStream} stream The stream.
 * @returns {FabricRewindableInputStream} The rewindable one.
 */
function rewindable(stream) {
  const iotas = new IotaFactory();

  return new FabricRewindableInputStream(iotas.makeIota('own'), iotas, stream);
}

/**
 * Makes a forwarder to a stream, or to a mark of one, as another vat has.
 *
 * @param {*} target The stream or mark.
 * @returns {FabricForwarder} The forwarder.
 */
function forwarderTo(target) {
  return new FabricForwarder(
    new IotaFactory().makeIota('own'), {},
    (name, args) => {
      const result = target[`_model_${name}`](...args);

      return (result instanceof FabricStreamMark)
        ? forwarderTo(result)
        : result;
    },
    target.sourceName ?? null);
}

/**
 * Gets the message of what a function throws.
 *
 * @param {() => *} func The function.
 * @returns {string} The message, or `''` if it throws nothing.
 */
function messageOf(func) {
  try {
    func();
    return '';
  } catch (e) {
    return /** @type {Error} */ (e).message;
  }
}

/**
 * Gets a data format.
 *
 * @param {string} name Its name.
 * @returns {*} The format.
 */
const format = (name) => FabricDataFormats.forNameElseNull(name);

/**
 * Reads once with a reader of a format, made in a vat.
 *
 * @param {string} name The format's name.
 * @param {*} stream The stream.
 * @param {Array<[string, FabricSymbol]>} [keywords] The reader's keyword
 *   arguments.
 * @returns {*} What it reads.
 */
const readOnce = (name, stream, keywords = []) =>
  FabricDataFormat._testing_withIotaFactory(
    new IotaFactory(),
    () => format(name)._model_reader(stream, new Map(keywords))._model_read());

/**
 * Makes the ways to read a format of values.
 *
 * @param {string} name The format's name.
 * @returns {Array<{ name: string, read: (stream: *) => * }>} The ways.
 */
const waysOf = (name) => [
  { name: `${name}.reader`, read: (stream) => readOnce(name, stream) },
  {
    name: `${name}.readToEnd`,
    read: (stream) => format(name)._model_readToEnd(stream)
  }
];

/** @type {Array<{ name: string, read: (stream: *) => * }>} Ways to read. */
const WAYS = [
  ...waysOf('fval1'),
  ...waysOf('json'),
  ...waysOf('jsonc'),
  {
    name: 'flanCode.readToEnd',
    read: (stream) => format('flanCode')._model_readToEnd(stream)
  },
  {
    name: 'string.readToEnd',
    read: (stream) => format('string')._model_readToEnd(stream)
  },
  ...['newlineSeparated', 'newlineTerminated'].map((split) => ({
    name: `string.reader, ${split}`,
    read: (stream) =>
      readOnce('string', stream, [['split', new FabricSymbol(split)]])
  }))
];

/** @type {Array<[string, (bytes: Uint8Array) => *]>} Streams, by name. */
const STREAMS = [
  ['a rewindable stream', (bytes) => rewindable(plainOver(bytes))],
  ['a forwarder', (bytes) => forwarderTo(rewindable(plainOver(bytes)))]
];

describe.each(STREAMS)('from %s', (label_unused, streamOver) => {
  describe.each(WAYS)('$name', ({ name, read }) => {
    test('locates text which is not well-formed UTF-8 by the source', () => {
      const stream = streamOver(Uint8Array.of(0x22, 0xff, 0x22, 0x0a));

      expect(messageOf(() => read(stream))).toMatch(/^source:1:2: /);
    });

    if (!name.startsWith('string')) {
      test('locates a syntax error by the source', () => {
        const stream = streamOver(Utf8.encode(' ]'));

        expect(messageOf(() => read(stream))).toMatch(/^source:1:2: /);
      });
    }

    test('names a closed stream by its own name', () => {
      const stream = rewindable(plainOver(Utf8.encode('1')));

      stream._model_close();
      expect(messageOf(() => read(stream)))
        .toBe('Cannot read from `own`: it is closed.');
    });
  });
});

test('the text of a `parse` is located by its `path`, not by a stream', () => {
  const parse = (keywords) => messageOf(
    () => format('json')._model_parse(new FabricString(' ]'), keywords));

  expect(parse(new Map([['path', new FabricString('mine')]])))
    .toMatch(/^mine:1:2: /);
});
