import { FabricBlob } from '@this/data-model';
import { Sha256 } from '@this/sha256';

import { ByteSink } from '#p/ByteSink';
import { StreamCollector } from '#p/StreamCollector';

const SIZE = ByteSink.BUFFER_SIZE;

/**
 * A destination which records what a sink does with it: each call, and the
 * bytes of each, copied. Its "digest" is the stream it got.
 */
class Recorder {
  /** @type {Array<string>} The calls, in order. */
  calls = [];

  /** @type {Array<Uint8Array>} Each `update()`'s argument, as passed. */
  updates = [];

  /** @type {Array<number>} The bytes so far. */
  bytes = [];

  create() {
    this.calls.push('create');
    return {
      update: (bytes) => {
        this.calls.push(`update ${bytes.length}`);
        this.updates.push(bytes);
        this.#keep(bytes);
      },
      digest: () => {
        this.calls.push('digest');
        return Uint8Array.from(this.bytes);
      }
    };
  }

  digest(bytes) {
    this.calls.push(`one-shot ${bytes.length}`);
    this.#keep(bytes);
    return Uint8Array.from(this.bytes);
  }

  #keep(bytes) {
    for (const b of bytes) {
      this.bytes.push(b);
    }
  }
}

const hex    = (bytes) =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const filled = (length, from = 0) =>
  Uint8Array.from({ length }, (_unused, i) => (from + i) & 0xff);

describe('ByteSink', () => {
  beforeAll(async () => {
    await Sha256.init();
  });

  test('sends a stream which fits in the buffer in one call, making no hasher', () => {
    const recorder = new Recorder();
    const sink     = new ByteSink(recorder);

    sink.appendBytes(filled(SIZE - 1));
    sink.appendByte(0xab);

    expect(hex(sink.finish())).toBe(hex([...filled(SIZE - 1), 0xab]));
    expect(recorder.calls).toStrictEqual([`one-shot ${SIZE}`]);
  });

  test('makes a hasher once the buffer fills, and sends the rest at the end', () => {
    const recorder = new Recorder();
    const sink     = new ByteSink(recorder);

    sink.appendBytes(filled(SIZE));
    sink.appendByte(0xab);

    expect(hex(sink.finish())).toBe(hex([...filled(SIZE), 0xab]));
    expect(recorder.calls)
      .toStrictEqual(['create', `update ${SIZE}`, 'update 1', 'digest']);
  });

  test('sends a large piece on as it is, after what is buffered', () => {
    const recorder = new Recorder();
    const sink     = new ByteSink(recorder);
    const large    = filled(SIZE + 1, 7);

    sink.appendByte(0x01);
    sink.appendBytes(large);
    sink.appendByte(0x02);

    expect(hex(sink.finish())).toBe(hex([0x01, ...large, 0x02]));
    expect(recorder.calls).toStrictEqual(
      ['create', 'update 1', `update ${SIZE + 1}`, 'update 1', 'digest']);
    expect(recorder.updates[1]).toBe(large);
  });

  test('sends a `blob` value\'s buffer on as it is, after what is buffered, when it does not fit', () => {
    for (const length of [SIZE, SIZE + 1, (2 * SIZE) + 3]) {
      const recorder = new Recorder();
      const sink     = new ByteSink(recorder);
      const payload  = filled(length, 5);
      const value    = new FabricBlob(payload);

      sink.appendByte(0x01);
      sink.appendFabricBlob(value);
      sink.appendByte(0x02);

      expect(hex(sink.finish())).toBe(hex([0x01, ...payload, 0x02]));
      expect(recorder.calls).toStrictEqual(
        ['create', 'update 1', `update ${length}`, 'update 1', 'digest']);
      expect(recorder.updates[1]).toBe(value._unsafe_borrowBuffer());
    }
  });

  test('copies a `blob` value into the buffer when it fits in the space left', () => {
    for (const room of [1, 2, 100, SIZE - 1]) {
      const recorder = new Recorder();
      const sink     = new ByteSink(recorder);
      const payload  = filled(room, 9);

      sink.appendBytes(filled(SIZE - room));
      sink.appendFabricBlob(new FabricBlob(payload));

      expect(hex(sink.finish()))
        .toBe(hex([...filled(SIZE - room), ...payload]));
      expect(recorder.calls).toStrictEqual([`one-shot ${SIZE}`]);
    }
  });

  test('sends a `blob` value one byte too long for the space left on as it is', () => {
    for (const room of [0, 1, 100, SIZE - 1]) {
      const recorder = new Recorder();
      const sink     = new ByteSink(recorder);
      const value    = new FabricBlob(filled(room + 1, 3));

      sink.appendBytes(filled(SIZE - room));
      sink.appendFabricBlob(value);

      expect(hex(sink.finish()))
        .toBe(hex([...filled(SIZE - room), ...filled(room + 1, 3)]));
      expect(recorder.calls).toStrictEqual([
        'create', `update ${SIZE - room}`, `update ${room + 1}`, 'digest'
      ]);
      expect(recorder.updates.at(-1)).toBe(value._unsafe_borrowBuffer());
    }
  });

  test('takes a `blob` value made of others a piece at a time, uncopied', () => {
    const recorder = new Recorder();
    const sink     = new ByteSink(recorder);
    const long     = new FabricBlob(filled(SIZE + 1, 7));
    const other    = new FabricBlob(filled(SIZE + 2, 1));
    const value    = long._model_concat([new FabricBlob(filled(10, 3)), other]);

    sink.appendFabricBlob(value);

    expect(hex(sink.finish())).toBe(hex(value.value));
    expect(recorder.calls).toStrictEqual([
      'create', `update ${SIZE + 1}`, 'update 10', `update ${SIZE + 2}`,
      'digest'
    ]);
    expect(recorder.updates[0]).toBe(long._unsafe_borrowBuffer());
    expect(recorder.updates[2]).toBe(other._unsafe_borrowBuffer());
  });

  test('writes each primitive encoding whole across the buffer\'s end', () => {
    // Each appender, with the buffer filled to each point that leaves it
    // too little room.
    /**
     * @type {Array<{ append: (sink: ByteSink) => *, want: Array<number> }>}
     *   Each appender, and the bytes it appends.
     */
    const appenders = [
      { append: (s) => s.appendFloat64(-0.5),
        want:   [0xbf, 0xe0, 0, 0, 0, 0, 0, 0] },
      { append: (s) => s.appendFloat64(NaN),
        want:   [0x7f, 0xf8, 0, 0, 0, 0, 0, 0] },
      { append: (s) => s.appendLeb128(2 ** 53 - 1),
        want:   [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x0f] },
      { append: (s) => s.appendLeb128(300), want: [0xac, 0x02] },
      { append: (s) => s.appendShortText(0x24, '\u{1f600}', 64),
        want:   [0x24, 0x04, 0xf0, 0x9f, 0x98, 0x80] },
      { append: (s) => s.appendShortText(0x24, 'é'.repeat(32), 64),
        want:   [0x24, 0x40, ...Array(32).fill([0xc3, 0xa9]).flat()] },
      { append: (s) => s.appendBytes(filled(5)), want: [0, 1, 2, 3, 4] }
    ];

    for (const { append, want } of appenders) {
      for (let room = 0; room <= 70; room++) {
        const recorder = new Recorder();
        const sink     = new ByteSink(recorder);

        sink.appendBytes(filled(SIZE - room));
        append(sink);

        expect(hex(sink.finish())).toBe(hex([...filled(SIZE - room), ...want]));
      }
    }
  });

  test('appends no text whose encoding is longer than allowed', () => {
    const sink = new ByteSink(StreamCollector);

    expect(sink.appendShortText(0x24, 'a'.repeat(65), 64)).toBe(false);
    expect(sink.appendShortText(0x24, 'é'.repeat(33), 64)).toBe(false);
    expect(sink.appendShortText(0x24, '\ud800'.repeat(22), 64)).toBe(false);
    expect(sink.appendShortText(0x24, '\ud800'.repeat(21), 64)).toBe(true);
    expect(sink.appendShortText(0x24, '', 64)).toBe(true);
    expect([...sink.finish()])
      .toStrictEqual([0x24, 63, ...Array(21).fill([0xed, 0xa0, 0x80]).flat(),
        0x24, 0]);
  });

  test('digests through `Sha256` as one digest of the whole stream', () => {
    for (const length of [0, 1, SIZE - 1, SIZE, SIZE + 1, (3 * SIZE) + 17]) {
      const bytes = filled(length, length);
      const sink  = new ByteSink(Sha256);

      for (let at = 0; at < length; at += 1000) {
        sink.appendBytes(bytes.subarray(at, at + 1000));
      }

      expect(hex(sink.finish())).toBe(hex(Sha256.digest(bytes)));
    }
  });

  test('can be used no further once finished', () => {
    const sink = new ByteSink(StreamCollector);

    sink.appendByte(1);
    sink.finish();

    expect(() => sink.appendByte(2)).toThrow(TypeError);
    expect(() => sink.finish()).toThrow(TypeError);
  });
});
