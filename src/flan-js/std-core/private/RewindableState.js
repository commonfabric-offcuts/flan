import { FlanArgError, FlanRuntimeError } from '@this/error';

import { InputStreamState } from '#p/InputStreamState';

/** @typedef {import('#p/InputStreamState').ByteSource} ByteSource */
/**
 * @typedef {import('#p/InputStreamState').InputStreamSnapshot}
 *   InputStreamSnapshot
 */
/**
 * @typedef {{ readonly position: number, readonly isLive: boolean }}
 *   RewindMark
 * An opaque handle to a live or released mark on a {@link RewindableState}:
 * `position` is the byte offset in the input as a whole where the mark was
 * placed, and `isLive` is whether the mark has not been released or
 * invalidated and the stream is still open.
 */
/**
 * @typedef {{ live: boolean, position: number, snapshot: InputStreamSnapshot,
 *   maxBytes: number, ceiling: number, handle: RewindMark }} MarkRecord
 * Internal bookkeeping for a mark on a {@link RewindableState}.
 */

/**
 * The mutable state of a rewindable input stream wrapper, held apart from any
 * `FabricObject` wrapper so that wrapping an existing `RewindableInputStream`
 * in the same vat shares one wrapped stream, one inner reading state, one
 * recorded byte history, and one set of live marks. Across vats, a
 * `RewindableInputStream` crosses as a `Forwarder`, keeping this state private
 * to the vat that created the wrapper.
 *
 * The wrapper counts bytes, lines, and columns from its own start (`byte: 0`,
 * `line: 1`, `column: 1`), whatever was read from the wrapped stream before
 * wrapping. It owns its own {@link InputStreamState} (`#inner`) over a
 * recording/replaying {@link ByteSource} (`#replaySource`) that pulls from
 * the wrapped {@link InputStreamState} (`#wrapped`) via
 * {@link InputStreamState#readSome} (never waiting for more than one
 * underlying read). Plain `InputStreamState` holds no marks or limit state;
 * all history retention, rewinding, and `maxBytes` enforcement live here.
 *
 * Recorded bytes are packed into fixed-size 64 KiB blocks (`#history`),
 * filling the last block before allocating another, so replay locates any byte
 * offset in O(1) arithmetic regardless of how small the wrapped source's reads
 * were, and backing memory stays bounded by the recorded byte count plus at
 * most two partial blocks (one leading slack, one trailing capacity).
 *
 * Invariants:
 *
 * * `#inner.position + #inner.available === #cursor`, where `#cursor` is the
 *   absolute byte offset of the next byte `#replaySource` will deliver.
 * * Unmarked (`#marks.length === 0`): `#historyStart === #cursor <=
 *   #historyEnd`, so `#history` holds only an unconsumed replay tail from an
 *   earlier rewind, and is empty once drained.
 * * Marked (`#marks.length > 0`): `#historyStart <= markFloor <=
 *   #inner.position <= #cursor <= #historyEnd`, where `markFloor` is the
 *   earliest live mark's position.
 * * When `#history.length === 0`, `#historyStart === #historyEnd`,
 *   `#baseOffset === 0`, and `#tailFill === 0`. Otherwise `#historyStart <
 *   #historyEnd`, byte `p` in `[#historyStart .. #historyEnd)` lives at
 *   block `Math.floor(rel / #BLOCK_SIZE)` and offset `rel % #BLOCK_SIZE`
 *   where `rel = (p - #historyStart) + #baseOffset`, and `#tailFill` is the
 *   filled length (`1 .. #BLOCK_SIZE`) of the last block.
 * * On `rewind()`, `#inner` is replaced with a fresh `InputStreamState` over
 *   `#replaySource` seeded from the mark's snapshot, and `#cursor` moves back
 *   to the mark's position.
 * * Every live mark has `ceiling = position + maxBytes` (or `Infinity`). The
 *   effective ceiling is the minimum across live marks; `#replaySource` hands
 *   out no byte past it and, when `remaining === 0`, peeks at most one byte
 *   from `#wrapped` to distinguish EOF (returning `0`) from exceeding the
 *   limit (preserving that byte in `#history` and throwing a
 *   `FlanRuntimeError`).
 */
export class RewindableState {
  /** @type {InputStreamState} The wrapped stream's state. */
  #wrapped;

  /**
   * @type {?string} Stream name for errors raised when pulling from
   * {@link #wrapped}, or `null`.
   */
  #path;

  /** @type {ByteSource} Recording/replaying source feeding {@link #inner}. */
  #replaySource;

  /** @type {InputStreamState} The wrapper's own reading state. */
  #inner;

  /** @type {Array<MarkRecord>} Live marks, in creation order. */
  #marks = [];

  /** @type {Map<RewindMark, MarkRecord>} Lookup from mark handle to record. */
  #markRecords = new Map();

  /**
   * @type {number} Absolute byte offset of the next byte
   * {@link #replaySource} will deliver to {@link #inner}.
   */
  #cursor;

  /**
   * @type {Array<Uint8Array>} Fixed-size 64 KiB blocks packing recorded bytes
   * covering `[#historyStart .. #historyEnd)`.
   */
  #history = [];

  /** @type {number} Absolute byte offset of the first byte in `#history`. */
  #historyStart;

  /**
   * @type {number} Absolute byte offset just past the last byte in `#history`.
   */
  #historyEnd;

  /**
   * @type {number} Byte offset within `#history[0]` where `#historyStart`
   * sits (`0 <= #baseOffset < #BLOCK_SIZE`; `0` when `#history` is empty).
   */
  #baseOffset = 0;

  /**
   * @type {number} Number of valid bytes in the last block of `#history`
   * (`1 .. #BLOCK_SIZE` when non-empty; `0` when `#history` is empty).
   */
  #tailFill = 0;

  /** @type {boolean} Whether this wrapper state has been closed. */
  #closed = false;

  /**
   * @type {boolean} Whether a multi-field history/mark mutation is currently
   * in progress; if a stack overflow or `Ctrl-C` interrupts partway through,
   * the wrapper closes itself rather than continuing inconsistent.
   */
  #inMutation = false;

  /**
   * @type {?{ byte: number, line: number, column: number }} The location
   * captured when this wrapper closed (or noticed its wrapped stream closed),
   * or `null` while still open.
   */
  #closedLocation = null;

  /**
   * Constructs an instance over a wrapped stream's state.
   *
   * @param {InputStreamState} wrapped The wrapped stream's state.
   * @param {?string} [path] The stream's name for read errors, or `null`.
   */
  constructor(wrapped, path = null) {
    if (!(wrapped instanceof InputStreamState)) {
      throw FlanArgError.mustBe('wrapped', 'InputStreamState');
    }

    this.#wrapped      = wrapped;
    this.#path         = path;
    this.#cursor       = 0;
    this.#historyStart = 0;
    this.#historyEnd   = 0;
    this.#replaySource = {
      read:  (into) => this.#readFromReplayOrWrapped(into),
      close: () => this.close(),
      get isTerminal() {
        return wrapped.isTerminal;
      },
      get closed() {
        return wrapped.closed;
      }
    };
    this.#inner = new InputStreamState(this.#replaySource);

    if (wrapped.closed) {
      this.#clearOnClose();
    }
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the wrapper or its wrapped stream is closed.
   */
  get closed() {
    if (this.#inMutation) {
      this.close();
    }

    return this.#closed || this.#wrapped.closed;
  }

  /**
   * @returns {number} Number of 64 KiB backing blocks currently allocated in
   * `#history`.
   */
  get historyBlockCount() {
    return this.#history.length;
  }

  /**
   * @returns {number} Number of recorded bytes currently retained in
   * `#history`.
   */
  get historyBytes() {
    return this.#historyEnd - this.#historyStart;
  }

  /**
   * @returns {InputStreamState} The wrapper's inner reading state (clearing
   * retained history first if the wrapped stream closed externally).
   */
  get inner() {
    if (this.#inMutation) {
      this.close();
    } else if (this.#wrapped.closed && !this.#closed) {
      this.#clearOnClose();
    }

    return this.#inner;
  }

  /**
   * @returns {boolean} Whether the wrapped stream's bytes come from a
   * terminal.
   */
  get isTerminal() {
    return this.#wrapped.isTerminal;
  }

  /**
   * @returns {{ byte: number, line: number, column: number }} The `0`-based
   * byte offset and `1`-based line and column of the next byte to be read,
   * counted from where this wrapper started. Readable whether or not the
   * stream is closed.
   */
  get location() {
    if (this.#inMutation) {
      this.close();
    } else if (this.#wrapped.closed && !this.#closed) {
      this.#clearOnClose();
    }

    return this.#closedLocation ?? this.#locationOfInner();
  }

  /**
   * @returns {ByteSource} The wrapped stream's underlying byte source.
   */
  get source() {
    return this.#wrapped.source;
  }

  /**
   * Closes the wrapper and its wrapped stream, freeing recorded history and
   * invalidating all live marks. Closing a closed wrapper does nothing.
   */
  close() {
    this.#inMutation = false;

    if (!this.#closed) {
      this.#clearOnClose();
      this.#inner.close();
      this.#wrapped.close();
    }
  }

  /**
   * Places a mark at the current reading position.
   *
   * @param {number} [maxBytes] Optional non-negative integer byte limit for
   *   bytes reads may look at past this mark, or `Infinity` (the default) for
   *   no limit.
   * @param {?string} [path] The calling stream's name, for errors, or `null`.
   * @returns {RewindMark} The mark handle.
   * @throws {FlanArgError} Thrown if `maxBytes` is not a non-negative integer
   *   or `Infinity`.
   * @throws {FlanRuntimeError} Thrown if the stream is closed.
   */
  mark(maxBytes = Infinity, path = this.#path) {
    if ((maxBytes !== Infinity)
        && (!Number.isInteger(maxBytes) || (maxBytes < 0))) {
      throw FlanArgError.mustBe(
        'maxBytes', 'non-negative integer or Infinity');
    }

    if (this.closed) {
      this.#clearOnClose();
      throw FlanRuntimeError.streamClosed(path, true);
    }

    const wasEmpty = (this.#marks.length === 0);
    const snap     = this.#inner.snapshot(wasEmpty);

    this.#inMutation = true;

    try {
      if (wasEmpty) {
        const buffered = /** @type {Uint8Array} */ (snap.buffered);

        if (buffered.length > 0) {
          this.#prependHistory(buffered);
        } else if (this.#history.length === 0) {
          this.#historyStart = snap.position;
          this.#historyEnd   = snap.position;
        }
      }

      const ceiling = (maxBytes === Infinity)
        ? Infinity
        : (snap.position + maxBytes);
      const self = this;

      /** @type {MarkRecord} */
      const record = {
        live:     true,
        position: snap.position,
        snapshot: snap,
        maxBytes,
        ceiling,
        handle:   /** @type {*} */ (null)
      };

      const handle = Object.freeze({
        get position() {
          return record.position;
        },
        get isLive() {
          return record.live && !self.closed;
        }
      });

      record.handle = handle;
      this.#marks.push(record);
      this.#markRecords.set(handle, record);

      // If `#inner` already buffered bytes past the new ceiling, reset `#inner`
      // at `snap` so those already-saved bytes sit in `#history` and are
      // governed by the new limit (dropping any cached parser series).
      if (ceiling < this.#cursor) {
        this.#inner  = new InputStreamState(this.#replaySource, snap);
        this.#cursor = snap.position;
      }

      this.#inMutation = false;
      return handle;
    } catch (e) {
      this.close();
      throw e;
    }
  }

  /**
   * Releases a mark, freeing any recorded history blocks no longer needed by
   * other live marks or unconsumed replay. Idempotent, and a no-op once
   * closed.
   *
   * @param {RewindMark} mark The mark handle.
   */
  release(mark) {
    if (this.#inMutation) {
      this.close();
      return;
    }

    if (this.#wrapped.closed && !this.#closed) {
      this.#clearOnClose();
      return;
    }

    const record = this.#markRecords.get(mark);

    if ((record === undefined) || !record.live) {
      return;
    }

    this.#inMutation = true;

    try {
      record.live = false;
      this.#markRecords.delete(mark);

      const idx = this.#marks.indexOf(record);

      if (idx >= 0) {
        this.#marks.splice(idx, 1);
      }

      this.#trimHistory();
      this.#inMutation = false;
    } catch (e) {
      this.close();
      throw e;
    }
  }

  /**
   * Rewinds the wrapper to a live mark, keeping that mark live and
   * invalidating any marks strictly past its position.
   *
   * @param {RewindMark} mark The mark handle.
   * @param {?string} [path] The calling stream's name, for errors, or `null`.
   * @throws {FlanRuntimeError} Thrown if the stream is closed or the mark has
   *   been released or invalidated.
   */
  rewind(mark, path = this.#path) {
    if (this.closed) {
      this.#clearOnClose();
      throw FlanRuntimeError.streamClosed(path, true);
    }

    const record = this.#markRecords.get(mark);

    if ((record === undefined) || !record.live) {
      throw FlanRuntimeError.markReleased();
    }

    this.#inMutation = true;

    try {
      const kept = [];

      for (const other of this.#marks) {
        if (other.position > record.position) {
          other.live = false;
          this.#markRecords.delete(other.handle);
        } else {
          kept.push(other);
        }
      }

      this.#marks      = kept;
      this.#inner      = new InputStreamState(this.#replaySource,
        record.snapshot);
      this.#cursor     = record.position;
      this.#inMutation = false;
    } catch (e) {
      this.close();
      throw e;
    }
  }

  /**
   * Packs `bytes[0 .. length)` into the tail of `#history`, filling the last
   * 64 KiB block before allocating another.
   *
   * @param {Uint8Array} bytes Source bytes.
   * @param {number} length Positive number of bytes to append.
   */
  #appendHistory(bytes, length) {
    const blockSize = RewindableState.#BLOCK_SIZE;
    let   srcOff    = 0;

    while (srcOff < length) {
      if ((this.#history.length === 0) || (this.#tailFill === blockSize)) {
        this.#history.push(new Uint8Array(blockSize));
        this.#tailFill = 0;
      }

      const block = this.#history[this.#history.length - 1];
      const take  = Math.min(blockSize - this.#tailFill, length - srcOff);

      block.set(bytes.subarray(srcOff, srcOff + take), this.#tailFill);
      this.#tailFill   += take;
      this.#historyEnd += take;
      srcOff           += take;
    }
  }

  /**
   * Captures the location, marks the state closed, invalidates every live
   * mark, and drops all retained history.
   */
  #clearOnClose() {
    this.#closedLocation ??= this.#locationOfInner();
    this.#closed           = true;

    for (const record of this.#marks) {
      record.live = false;
    }

    this.#marks.length   = 0;
    this.#markRecords.clear();
    this.#history.length = 0;
    this.#historyStart   = this.#historyEnd;
    this.#baseOffset     = 0;
    this.#tailFill       = 0;
  }

  /**
   * Computes the tightest active mark limit across all live marks (breaking
   * ceiling ties in favor of the smaller `maxBytes`).
   *
   * @returns {{ ceiling: number, maxBytes: number }} The effective limit.
   */
  #effectiveLimit() {
    let ceiling  = Infinity;
    let maxBytes = Infinity;

    for (const record of this.#marks) {
      if ((record.ceiling < ceiling)
          || ((record.ceiling === ceiling) && (record.maxBytes < maxBytes))) {
        ceiling  = record.ceiling;
        maxBytes = record.maxBytes;
      }
    }

    return { ceiling, maxBytes };
  }

  /**
   * Computes the current location from {@link #inner}'s snapshot.
   *
   * @returns {{ byte: number, line: number, column: number }} The location.
   */
  #locationOfInner() {
    const snap             = this.#inner.snapshot();
    const { line, column } = snap.tally.origin;

    return { byte: snap.position, line, column };
  }

  /**
   * Prepends `bytes` (already buffered in `#inner` before the first mark) in
   * front of `#history` while preserving fixed-size block alignment.
   *
   * @param {Uint8Array} bytes Non-empty buffered bytes immediately preceding
   *   `#historyStart`.
   */
  #prependHistory(bytes) {
    const len = bytes.length;

    if (this.#history.length === 0) {
      this.#historyStart -= len;
      this.#historyEnd    = this.#historyStart;
      this.#baseOffset    = 0;
      this.#tailFill      = 0;
      this.#appendHistory(bytes, len);
      return;
    }

    if (len <= this.#baseOffset) {
      this.#baseOffset   -= len;
      this.#historyStart -= len;
      this.#history[0].set(bytes, this.#baseOffset);
      return;
    }

    const blockSize = RewindableState.#BLOCK_SIZE;
    let   remaining = len;

    if (this.#baseOffset > 0) {
      const tailStart = remaining - this.#baseOffset;

      this.#history[0].set(bytes.subarray(tailStart, remaining), 0);
      remaining = tailStart;
    }

    const extra         = Math.ceil(remaining / blockSize);
    const newBaseOffset = (extra * blockSize) - remaining;
    const prefix        = new Array(extra);
    let   srcOff        = 0;

    for (let i = 0; i < extra; i++) {
      const block = new Uint8Array(blockSize);
      const start = (i === 0) ? newBaseOffset : 0;
      const take  = blockSize - start;

      block.set(bytes.subarray(srcOff, srcOff + take), start);
      prefix[i] = block;
      srcOff   += take;
    }

    this.#history       = prefix.concat(this.#history);
    this.#baseOffset    = newBaseOffset;
    this.#historyStart -= len;
  }

  /**
   * Reads bytes for {@link #replaySource}: replays from {@link #history} in
   * O(1) when `#cursor < #historyEnd`, otherwise pulls from {@link #wrapped}
   * via `readSome()`, enforcing any active mark limit.
   *
   * @param {Uint8Array} into Destination buffer supplied by `#inner`.
   * @returns {number} Number of bytes written (`0` at EOF).
   * @throws {FlanRuntimeError} Thrown if an active mark limit would be
   *   exceeded, or if `#wrapped` fails to read or is closed.
   */
  #readFromReplayOrWrapped(into) {
    const { ceiling, maxBytes } = this.#effectiveLimit();
    const remaining             = ceiling - this.#cursor;

    if (remaining <= 0) {
      // At or past the active ceiling: distinguish EOF from exceeding the
      // limit by peeking at most one byte (preserving it in `#history`).
      if (this.#cursor < this.#historyEnd) {
        throw FlanRuntimeError.markLimitExceeded(maxBytes);
      }

      const peek = new Uint8Array(1);
      const got  = this.#wrapped.readSome(peek, this.#path);

      if (got === 0) {
        return 0;
      }

      this.#appendHistory(peek, 1);

      throw FlanRuntimeError.markLimitExceeded(maxBytes);
    }

    const want = Math.min(into.length, remaining);

    // 1. Replay from `#history` in O(1) while `#cursor < #historyEnd`.
    if (this.#cursor < this.#historyEnd) {
      this.#inMutation = true;

      try {
        const blockSize = RewindableState.#BLOCK_SIZE;
        const rel       = (this.#cursor - this.#historyStart)
          + this.#baseOffset;
        const blockIdx  = Math.floor(rel / blockSize);
        const inBlock   = rel - (blockIdx * blockSize);
        const avail     = Math.min(
          blockSize - inBlock,
          this.#historyEnd - this.#cursor);
        const count     = Math.min(want, avail);

        into.set(
          this.#history[blockIdx].subarray(inBlock, inBlock + count), 0);
        this.#cursor += count;

        if (this.#marks.length === 0) {
          this.#trimHistory();
        }

        this.#inMutation = false;
        return count;
      } catch (e) {
        this.close();
        throw e;
      }
    }

    // 2. Pull fresh bytes from `#wrapped` via `readSome()` (outside
    // `#inMutation` so `Ctrl-C` while waiting for input does not close the
    // stream).
    const target = (want === into.length) ? into : into.subarray(0, want);
    const got    = this.#wrapped.readSome(target, this.#path);

    if (got === 0) {
      return 0;
    }

    this.#inMutation = true;

    try {
      if (this.#marks.length > 0) {
        this.#appendHistory(target, got);
      } else {
        this.#historyStart += got;
        this.#historyEnd   += got;
      }

      this.#cursor    += got;
      this.#inMutation = false;
      return got;
    } catch (e) {
      this.close();
      throw e;
    }
  }

  /**
   * Drops leading history blocks no longer needed by `#cursor` or any live
   * mark in a single `splice()`.
   */
  #trimHistory() {
    if (this.#history.length === 0) {
      this.#historyStart = this.#historyEnd;
      return;
    }

    let floor = this.#cursor;

    for (const record of this.#marks) {
      if (record.position < floor) {
        floor = record.position;
      }
    }

    if (floor >= this.#historyEnd) {
      this.#history.length = 0;
      this.#historyStart   = this.#historyEnd;
      this.#baseOffset     = 0;
      this.#tailFill       = 0;
      return;
    }

    const dead = floor - this.#historyStart;

    if (dead <= 0) {
      return;
    }

    const blockSize = RewindableState.#BLOCK_SIZE;
    const totalOff  = this.#baseOffset + dead;
    const drop      = Math.floor(totalOff / blockSize);

    if (drop > 0) {
      this.#history.splice(0, drop);
    }

    this.#historyStart = floor;
    this.#baseOffset   = totalOff - (drop * blockSize);
  }

  //
  // Static members
  //

  /** @type {number} Fixed size of each recorded history block, in bytes. */
  static #BLOCK_SIZE = 65536;

  static {
    Object.freeze(this);
  }
}
