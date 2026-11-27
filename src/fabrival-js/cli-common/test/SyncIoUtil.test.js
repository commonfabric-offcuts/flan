import { FabrivalArgumentError } from '@this/fabrival';

import { SyncIoUtil } from '#x/SyncIoUtil';

/**
 * Makes an error as a descriptor call throws it, with a `code`.
 *
 * @param {string} code The code, such as `EAGAIN`.
 * @returns {Error} The error.
 */
function errorWithCode(code) {
  return Object.assign(new Error(code), { code });
}

/**
 * Makes a stand-in descriptor call that gives scripted results in turn: it
 * returns a number, and throws a string as an error with that code.
 *
 * @param {Array<number|string>} results The results, in order.
 * @returns {{ call: () => number, remaining: () => number }} The call, and
 *   how many results it has not yet given.
 */
function scripted(results) {
  let at = 0;

  return {
    call: () => {
      const result = results[at++];

      if (typeof result === 'string') {
        throw errorWithCode(result);
      }

      return result;
    },
    remaining: () => results.length - at
  };
}

/**
 * Makes a stand-in for a non-blocking pipe being written: each write takes
 * at most what the pipe has room for, and a write when it is full fails
 * with `EAGAIN`. The reader drains it between some writes, as a slow reader
 * would.
 *
 * @param {number} capacity How many bytes the pipe holds.
 * @param {number} drainEvery Every how many write calls the reader drains
 *   the pipe.
 * @returns {{
 *   writeOnce: (bytes: Uint8Array, offset: number, length: number) => number,
 *   received: () => Uint8Array }} The pipe: its write call, and all that it
 *   has taken.
 */
function slowPipe(capacity, drainEvery) {
  const chunks = [];
  let   held   = 0;
  let   calls  = 0;

  return {
    writeOnce: (bytes, offset, length) => {
      calls++;

      if ((calls % drainEvery) === 0) {
        held = 0;
      }

      const count = Math.min(length, capacity - held);

      if (count === 0) {
        throw errorWithCode('EAGAIN');
      }

      chunks.push(bytes.slice(offset, offset + count));
      held += count;

      return count;
    },
    received: () => {
      const result = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let   at     = 0;

      for (const chunk of chunks) {
        result.set(chunk, at);
        at += chunk.length;
      }

      return result;
    }
  };
}

/**
 * Makes some bytes of a recognizable pattern.
 *
 * @param {number} length How many.
 * @returns {Uint8Array} The bytes.
 */
function patternBytes(length) {
  return Uint8Array.from({ length }, (_unused, i) => (i * 7 + (i >> 8)) & 0xff);
}

describe('SyncIoUtil.writeAll()', () => {
  test('writes all of several megabytes through a pipe of 64 KiB', () => {
    const bytes  = patternBytes(3 * 1024 * 1024 + 17);
    const pipe   = slowPipe(64 * 1024, 3);
    const pauses = [];

    SyncIoUtil.writeAll(bytes, pipe.writeOnce, (msec) => pauses.push(msec));

    const received = pipe.received();

    expect(received.length).toBe(bytes.length);
    expect(received.every((b, i) => b === bytes[i])).toBe(true);
    expect(pauses.length).toBeGreaterThan(0);
  });

  test('pauses longer for each full pipe in a row, then starts over', () => {
    const write  =
      scripted([8, 'EAGAIN', 'EAGAIN', 'EAGAIN', 0, 4, 'EAGAIN', 4]);
    const pauses = [];

    SyncIoUtil.writeAll(
      patternBytes(16), write.call, (msec) => pauses.push(msec));

    expect(write.remaining()).toBe(0);
    expect(pauses).toStrictEqual([0.25, 0.5, 1, 2, 0.25]);
  });

  test('pauses at most 500 milliseconds', () => {
    const pauses = [];
    let   calls  = 0;

    SyncIoUtil.writeAll(
      patternBytes(1),
      () => {
        calls++;

        if (calls <= 20) {
          throw errorWithCode('EAGAIN');
        }

        return 1;
      },
      (msec) => pauses.push(msec));

    expect(pauses.length).toBe(20);
    expect(Math.max(...pauses)).toBe(500);
    expect(pauses.slice(-3)).toStrictEqual([500, 500, 500]);
  });

  test('passes each write the part of the bytes not yet taken', () => {
    const seen = [];

    SyncIoUtil.writeAll(
      patternBytes(10),
      (bytes_unused, offset, length) => {
        seen.push([offset, length]);
        return Math.min(length, 4);
      },
      () => {
        throw new Error('No pause expected.');
      });

    expect(seen).toStrictEqual([[0, 10], [4, 6], [8, 2]]);
  });

  test('makes no write for no bytes', () => {
    SyncIoUtil.writeAll(
      new Uint8Array(0),
      () => {
        throw new Error('No write expected.');
      },
      () => {
        throw new Error('No pause expected.');
      });
  });

  test('throws any other failure, as after a partial write to a closed pipe', () => {
    const write = scripted([5, 'EPIPE']);
    const run   = () => SyncIoUtil.writeAll(
      patternBytes(10),
      write.call,
      () => {
        // @emptyBlock
      });

    expect(run).toThrow('EPIPE');
    expect(write.remaining()).toBe(0);
  });

  test('throws an argument error for bad arguments', () => {
    const noop = () => 0;

    // @ts-expect-error: a string for a `Uint8Array`, on purpose
    expect(() => SyncIoUtil.writeAll('x', noop, noop))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: `null` for a function, on purpose
    expect(() => SyncIoUtil.writeAll(new Uint8Array(1), null, noop))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: `null` for a function, on purpose
    expect(() => SyncIoUtil.writeAll(new Uint8Array(1), noop, null))
      .toThrow(FabrivalArgumentError);
  });
});

describe('SyncIoUtil.readSome()', () => {
  test('returns what one read returns', () => {
    expect(SyncIoUtil.readSome(() => 7, () => 0)).toBe(7);
    expect(SyncIoUtil.readSome(() => 0, () => 0)).toBe(0);
  });

  test('pauses while there is nothing to read yet', () => {
    const read   = scripted(['EAGAIN', 'EAGAIN', 'EAGAIN', 3]);
    const pauses = [];
    const count  = SyncIoUtil.readSome(read.call, (msec) => pauses.push(msec));

    expect(count).toBe(3);
    expect(pauses).toStrictEqual([0.25, 0.5, 1]);
  });

  test('takes `EOF` as the end of the input', () => {
    const count = SyncIoUtil.readSome(
      () => {
        throw errorWithCode('EOF');
      },
      () => 0);

    expect(count).toBe(0);
  });

  test('throws any other failure', () => {
    const run = () => SyncIoUtil.readSome(
      () => {
        throw errorWithCode('EIO');
      },
      () => 0);

    expect(run).toThrow('EIO');
  });

  test('throws an argument error for bad arguments', () => {
    // @ts-expect-error: `null` for a function, on purpose
    expect(() => SyncIoUtil.readSome(null, () => 0))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: `null` for a function, on purpose
    expect(() => SyncIoUtil.readSome(() => 0, null))
      .toThrow(FabrivalArgumentError);
  });
});
