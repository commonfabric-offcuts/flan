import {
  FabricBlob, FabricInt, FabricRecord
} from '@this/data-model';
import {
  FlanRuntimeError, FlanSyntaxError, ProblemCatalog
} from '@this/error';
import {
  FabricForwarder, FabricInputStream, FabricRewindableInputStream,
  FabricStreamMark
} from '@this/std-core';
import { LineTally, Utf8, Utf8Decoder } from '@this/util';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {{ byte: number, line: number, column: number, afterCR: boolean }}
 *   StreamOrigin
 */
/**
 * @typedef {{ rewind: () => void, release: () => void }} PublicMark
 */

/**
 * Low-level protocol and UTF-8 / break helpers shared by the format readers:
 * calling and validating the public methods of `InputStream`,
 * `RewindableInputStream`, and `StreamMark` (`location`, `mark`, `readSome`,
 * `readBytes`, `rewind`, `release`), decoding UTF-8 across chunk boundaries,
 * and scanning for line or null breaks.
 */
export class StreamProtocol {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {number} Maximum bytes pulled per read once ramped up. */
  static BLOCK_SIZE = 65536;

  /** @type {Uint8Array} Shared empty byte slice. */
  static EMPTY_BYTES = new Uint8Array(0);

  /** @type {number} Initial piece size for series and split reads. */
  static FIRST_PIECE_SIZE = 256;

  /** @type {ReadonlyMap<string, BaseFabricValue>} Empty keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /**
   * @type {?{ decode: (bytes: Uint8Array) => string }} Stateless single-chunk
   * fatal UTF-8 decoder (preserving BOM), when the host provides
   * `TextDecoder`, else `null`.
   */
  static #SINGLE_DECODER = (typeof globalThis.TextDecoder === 'function')
    ? new globalThis.TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    : null;

  /**
   * Closes an input stream or forwarder (best-effort for a forwarder whose
   * target lacks `.close()`).
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   */
  static closeStream(stream) {
    if (stream instanceof FabricRewindableInputStream) {
      stream.rewindState.close();
    } else if (stream instanceof FabricInputStream) {
      stream.state.close();
    } else {
      try {
        stream.forward('close', [], StreamProtocol.#NO_KEYWORDS);
      } catch {
        // Best-effort close on a forwarder; caller still raises `StreamClosed`.
      }
    }
  }

  /**
   * Decodes a complete single-chunk UTF-8 slice without allocating a decoder.
   *
   * @param {Uint8Array} slice The bytes.
   * @returns {string} The decoded text.
   */
  static decodeSingle(slice) {
    return (StreamProtocol.#SINGLE_DECODER !== null)
      ? StreamProtocol.#SINGLE_DECODER.decode(slice)
      : Utf8.decode(slice);
  }

  /**
   * Decodes `bytes` through `decoder`, tracking up to 3 trailing incomplete
   * UTF-8 bytes across chunk boundaries so invalid sequences split across
   * chunks report the exact starting byte offset.
   *
   * @param {Utf8Decoder} decoder The UTF-8 decoder.
   * @param {Uint8Array} pending Trailing incomplete bytes from prior chunk.
   * @param {Uint8Array} bytes Fresh chunk bytes.
   * @param {number} byteStart `decoder.byteOffset` before this chunk.
   * @param {number} rawEnd Cumulative raw bytes fed through this chunk.
   * @returns {{ text: string, pending: Uint8Array, problem: ?number }} Result.
   */
  static decodeWithPending(decoder, pending, bytes, byteStart, rawEnd) {
    let text;
    let problem = null;

    try {
      text = decoder.decode(bytes);
    } catch (e) {
      if (!(e instanceof FlanSyntaxError)) {
        throw e;
      }

      if (pending.length === 0) {
        const found = Utf8Decoder.problemOf(bytes);
        const end   = found?.offset ?? bytes.length;

        problem = byteStart + end;
        text    = (end > 0) ? decoder.decode(bytes.subarray(0, end)) : '';
      } else {
        const combined = new Uint8Array(pending.length + bytes.length);

        combined.set(pending, 0);
        combined.set(bytes, pending.length);

        const found = Utf8Decoder.problemOf(combined);
        const off   = found?.offset ?? combined.length;

        problem = byteStart + off;
        text    = (off > pending.length)
          ? decoder.decode(bytes.subarray(0, off - pending.length))
          : '';
      }

      return { text, pending: StreamProtocol.EMPTY_BYTES, problem };
    }

    const pendingCount = rawEnd - decoder.byteOffset;
    let   nextPending  = StreamProtocol.EMPTY_BYTES;

    if (pendingCount > 0) {
      if (bytes.length >= pendingCount) {
        nextPending = bytes.slice(bytes.length - pendingCount);
      } else {
        nextPending = new Uint8Array(pendingCount);
        const fromOld = pendingCount - bytes.length;

        nextPending.set(pending.subarray(pending.length - fromOld), 0);
        nextPending.set(bytes, fromOld);
      }
    }

    return { text, pending: nextPending, problem };
  }

  /**
   * Determines whether the byte just before `origin` was a carriage return
   * (`\r`), using only the public `location` getter after `firstBytes` has
   * been read from `stream`. Only inspects `stream.location` when the read
   * started at column 1 past byte 0 and `firstBytes` begins with `\n`, so
   * every other read pays nothing.
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @param {StreamOrigin} origin Location before `firstBytes` was read.
   * @param {Uint8Array} firstBytes Non-empty first piece just read.
   * @returns {boolean} Whether `firstBytes[0]` completed a `\r\n` pair.
   */
  static detectAfterCR(stream, origin, firstBytes) {
    if ((origin.byte === 0)
        || (origin.column !== 1)
        || (firstBytes.length === 0)
        || (firstBytes[0] !== 0x0a)) {
      return false;
    }

    const after = StreamProtocol.getLocation(
      /** @type {FabricRewindableInputStream|FabricForwarder} */ (stream));
    let   breaks = 1;

    for (let i = 1; i < firstBytes.length; i++) {
      const b = firstBytes[i];

      if (b === 0x0d) {
        breaks++;
      } else if ((b === 0x0a) && (firstBytes[i - 1] !== 0x0d)) {
        breaks++;
      }
    }

    return after.line < (origin.line + breaks);
  }

  /**
   * Calls the public `location` getter on a rewindable stream or forwarder
   * and validates `{ byte, line, column }`.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @returns {StreamOrigin} Validated origin (`afterCR: false`).
   */
  static getLocation(stream) {
    if (stream instanceof FabricRewindableInputStream) {
      const { byte, line, column } = stream.rewindState.location;

      return { byte, line, column, afterCR: false };
    }

    const raw = stream.forward(
      'get location', [], StreamProtocol.#NO_KEYWORDS);

    return StreamProtocol.#validateLocation(raw);
  }

  /**
   * Calls `get location` on a `Forwarder`, falling back to `{ 0, 1, 1 }` if
   * the forwarded object lacks that getter.
   *
   * @param {FabricForwarder} stream The forwarder.
   * @returns {StreamOrigin} Validated origin, or `{ 0, 1, 1, false }`.
   */
  static getLocationElseDefault(stream) {
    try {
      const raw = stream.forward(
        'get location', [], StreamProtocol.#NO_KEYWORDS);

      return StreamProtocol.#validateLocation(raw);
    } catch (e) {
      if ((e instanceof FlanRuntimeError)
          && ((e.problem?.name === 'ClassLacksMethod')
            || (e.problem?.name === 'ObjectLacksMethod'))) {
        return { byte: 0, line: 1, column: 1, afterCR: false };
      }

      throw e;
    }
  }

  /**
   * Finds the first break byte (`\n`, `\r`, or `\0`) in `bytes`, or `-1`.
   *
   * For newlines, scans in doubling windows (`64, 128, 256, ...`) so neither
   * `\n`-only nor `\r`-only input scans past the next line when the other
   * break byte is absent from a 64 KiB block.
   *
   * @param {Uint8Array} bytes The chunk.
   * @param {boolean} newline Whether breaks are newlines rather than null.
   * @returns {number} Index of first break byte, or `-1`.
   */
  static indexOfBreak(bytes, newline) {
    if (!newline) {
      return bytes.indexOf(0x00);
    }

    const len = bytes.length;
    let   off = 0;
    let   win = 64;

    while (off < len) {
      const end   = Math.min(off + win, len);
      const slice = ((off === 0) && (end === len))
        ? bytes
        : bytes.subarray(off, end);
      const lf    = slice.indexOf(0x0a);
      const cr    = ((lf < 0) ? slice : slice.subarray(0, lf)).indexOf(0x0d);

      if (cr >= 0) {
        return off + cr;
      } else if (lf >= 0) {
        return off + lf;
      }

      off  = end;
      win *= 2;
    }

    return -1;
  }

  /**
   * Indicates whether an error is an ordinary catchable Flan error rather than
   * a vat-ending limit error, engine failure (such as stack overflow), or
   * `Ctrl-C` interrupt.
   *
   * @param {*} error The thrown value.
   * @returns {boolean} `true` if the error is catchable.
   */
  static isOrdinaryError(error) {
    if (error instanceof FlanRuntimeError) {
      return (error.problem === null)
        || !ProblemCatalog.endsRun(error.problem.name);
    } else if (error instanceof FlanSyntaxError) {
      return !error.endsRun;
    }

    return false;
  }

  /**
   * Locates an invalid UTF-8 byte in a single-chunk slice on the cold error
   * path of single-chunk fast-path decoders.
   *
   * @param {StreamOrigin} origin Starting stream origin.
   * @param {boolean} skipped Whether a leading `\n` of `\r\n` was skipped
   *   before `slice`.
   * @param {Uint8Array} slice The invalid slice.
   * @param {?string} path Stream name, or `null`.
   * @returns {FlanSyntaxError} The located syntax error.
   */
  static invalidUtf8From(origin, skipped, slice, path) {
    const found  = Utf8Decoder.problemOf(slice);
    const offset = found?.offset ?? slice.length;
    const tally  = LineTally.startingAt({
      line:    origin.line,
      column:  origin.column,
      afterCR: skipped ? false : origin.afterCR
    });

    if (offset > 0) {
      tally.add(StreamProtocol.decodeSingle(slice.subarray(0, offset)));
    }

    return FlanSyntaxError.invalidUtf8(
      origin.byte + (skipped ? 1 : 0) + offset,
      { path, line: tally.line, column: tally.column });
  }

  /**
   * Calls the public `mark()` method on a rewindable stream or forwarder.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @returns {PublicMark} Validated mark wrapper.
   */
  static mark(stream) {
    if (stream instanceof FabricRewindableInputStream) {
      const state = stream.rewindState;
      const path  = stream.name;
      const m     = state.mark(Infinity, path);

      return {
        rewind:  () => state.rewind(m, path),
        release: () => state.release(m)
      };
    }

    const raw = stream.forward('mark', [], StreamProtocol.#NO_KEYWORDS);

    if (raw instanceof FabricStreamMark) {
      return {
        rewind:  () => raw.rewind(),
        release: () => raw.release()
      };
    } else if (raw instanceof FabricForwarder) {
      return {
        rewind:  () => raw.forward('rewind', [], StreamProtocol.#NO_KEYWORDS),
        release: () => raw.forward('release', [], StreamProtocol.#NO_KEYWORDS)
      };
    }

    throw FlanRuntimeError.methodResult(
      'mark', 'a `StreamMark`', StreamProtocol.#gotText(raw));
  }

  /**
   * Calls the public `readBytes(count)` method and checks it returned a `Blob`
   * of exact length `count`.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {number} count Positive exact byte count.
   */
  static readBytesExact(stream, count) {
    let raw;

    if (stream instanceof FabricRewindableInputStream) {
      raw = stream.rewindState.readBytes(count, stream.name);
    } else if (stream instanceof FabricInputStream) {
      stream.state.checkOpen(stream.name);
      raw = stream.state.readBytes(count, stream.name);
    } else {
      raw = stream.forward(
        'readBytes', [FabricInt.from(count)], StreamProtocol.#NO_KEYWORDS);
    }

    if (!(raw instanceof FabricBlob)) {
      throw FlanRuntimeError.methodResult(
        'readBytes', `a \`Blob\` of ${count} bytes`,
        StreamProtocol.#gotText(raw));
    } else if (raw.value.length !== count) {
      throw FlanRuntimeError.methodResult(
        'readBytes', `a \`Blob\` of ${count} bytes`,
        `a \`Blob\` of ${raw.value.length} bytes`);
    }
  }

  /**
   * Calls the public `readSome(maxBytes)` method and validates that it returns
   * `void` or a non-empty `Blob` of at most `maxBytes` bytes.
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @param {number} maxBytes Positive maximum byte count.
   * @returns {?Uint8Array} Non-empty bytes, or `null` at EOF.
   */
  static readSome(stream, maxBytes) {
    let raw;

    if (stream instanceof FabricRewindableInputStream) {
      raw = stream.rewindState.readSomeBlob(maxBytes, stream.name);
    } else if (stream instanceof FabricInputStream) {
      stream.state.checkOpen(stream.name);
      raw = stream.state.readSomeBlob(maxBytes, stream.name);
    } else {
      raw = stream.forward(
        'readSome', [FabricInt.from(maxBytes)], StreamProtocol.#NO_KEYWORDS);
    }

    if (raw === null) {
      return null;
    } else if (!(raw instanceof FabricBlob)) {
      throw FlanRuntimeError.methodResult(
        'readSome', 'a `Blob` or `void`', StreamProtocol.#gotText(raw));
    } else if (raw.value.length === 0) {
      throw FlanRuntimeError.methodResult(
        'readSome', 'a non-empty `Blob` or `void`', 'an empty `Blob`');
    } else if (raw.value.length > maxBytes) {
      throw FlanRuntimeError.methodResult(
        'readSome', `a \`Blob\` of at most ${maxBytes} bytes`,
        `a \`Blob\` of ${raw.value.length} bytes`);
    }

    return raw.value;
  }

  /**
   * Formats a value's description for `FlanRuntimeError.methodResult`.
   *
   * @param {?BaseFabricValue} value The value, or `null` for `void`.
   * @returns {string} Human-readable description.
   */
  static #gotText(value) {
    return (value === null)
      ? '`void`'
      : `a value of class \`${value.className}\``;
  }

  /**
   * Validates the record returned by `.location`.
   *
   * @param {?BaseFabricValue} raw The raw return value.
   * @returns {StreamOrigin} Validated origin.
   */
  static #validateLocation(raw) {
    const expected = 'a `Record` with `byte`, `line`, and `column`';

    if (!(raw instanceof FabricRecord)) {
      throw FlanRuntimeError.methodResult(
        'get location', expected, StreamProtocol.#gotText(raw));
    }

    const byteVal = raw.getElseNull('byte');
    const lineVal = raw.getElseNull('line');
    const colVal  = raw.getElseNull('column');

    if (!(byteVal instanceof FabricInt)
        || !(lineVal instanceof FabricInt)
        || !(colVal instanceof FabricInt)) {
      throw FlanRuntimeError.methodResult(
        'get location', expected, 'a `Record` with non-`Int` fields');
    }

    const byte   = byteVal.value;
    const line   = lineVal.value;
    const column = colVal.value;
    const max    = BigInt(Number.MAX_SAFE_INTEGER);

    if ((byte < 0n) || (byte > max) || (line < 1n) || (line > max)
        || (column < 1n) || (column > max)) {
      throw FlanRuntimeError.methodResult(
        'get location', expected, 'a `Record` with out-of-range fields');
    }

    return {
      byte:    Number(byte),
      line:    Number(line),
      column:  Number(column),
      afterCR: false
    };
  }

  static {
    Object.freeze(this);
  }
}
