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
 * `FabricObject` wrapper so that streams remade across vats or wrappers over
 * wrappers share one wrapped stream, one inner reading state, one recorded
 * byte history, and one set of live marks.
 *
 * The wrapper owns its own {@link InputStreamState} (`#inner`) over a
 * recording/replaying {@link ByteSource} (`#replaySource`) that pulls from
 * the wrapped {@link InputStreamState} (`#wrapped`) via
 * {@link InputStreamState#readSome} (never waiting for more than one
 * underlying read). Plain `InputStreamState` holds no marks or limit state;
 * all history retention, rewinding, and `maxBytes` enforcement live here.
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
   * @type {Array<Uint8Array>} Contiguous chunks of recorded bytes covering
   * `[#historyStart .. #historyEnd)`.
   */
  #history = [];

  /** @type {number} Absolute byte offset of the first byte in `#history`. */
  #historyStart;

  /**
   * @type {number} Absolute byte offset just past the last byte in `#history`.
   */
  #historyEnd;

  /** @type {boolean} Whether this wrapper state has been closed. */
  #closed = false;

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

    const init = wrapped.snapshot();

    this.#wrapped      = wrapped;
    this.#path         = path;
    this.#cursor       = init.position;
    this.#historyStart = init.position;
    this.#historyEnd   = init.position;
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
    this.#inner = new InputStreamState(this.#replaySource, init);

    if (wrapped.closed) {
      this.#closed = true;
    }
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the wrapper or its wrapped stream is closed.
   */
  get closed() {
    return this.#closed || this.#wrapped.closed;
  }

  /**
   * @returns {InputStreamState} The wrapper's inner reading state (clearing
   * retained history first if the wrapped stream closed externally).
   */
  get inner() {
    if (this.#wrapped.closed && !this.#closed) {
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
    if (!this.#closed) {
      this.#clearOnClose();
      this.#inner.close();
      this.#wrapped.close();
    }
  }

  /**
   * Places a mark at the current reading position.
   *
   * @param {number} [maxBytes] Optional non-negative byte limit for bytes
   *   reads may look at past this mark, or `Infinity` (the default) for no
   *   limit.
   * @param {?string} [path] The calling stream's name, for errors, or `null`.
   * @returns {RewindMark} The mark handle.
   * @throws {FlanArgError} Thrown if `maxBytes` is not a non-negative number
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

    if (wasEmpty) {
      const buffered = /** @type {Uint8Array} */ (snap.buffered);

      if (buffered.length > 0) {
        this.#history.unshift(buffered);
      }

      this.#historyStart = snap.position;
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

    return handle;
  }

  /**
   * Releases a mark, freeing any recorded history no longer needed by other
   * live marks or unconsumed replay. Idempotent, and a no-op once closed.
   *
   * @param {RewindMark} mark The mark handle.
   */
  release(mark) {
    if (this.#wrapped.closed && !this.#closed) {
      this.#clearOnClose();
      return;
    }

    const record = this.#markRecords.get(mark);

    if ((record === undefined) || !record.live) {
      return;
    }

    record.live = false;
    this.#markRecords.delete(mark);

    const idx = this.#marks.indexOf(record);

    if (idx >= 0) {
      this.#marks.splice(idx, 1);
    }

    this.#trimHistory();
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
      throw new FlanRuntimeError('Cannot rewind to a released mark.');
    }

    const kept = [];

    for (const other of this.#marks) {
      if (other.position > record.position) {
        other.live = false;
        this.#markRecords.delete(other.handle);
      } else {
        kept.push(other);
      }
    }

    this.#marks  = kept;
    this.#inner  = new InputStreamState(this.#replaySource, record.snapshot);
    this.#cursor = record.position;
  }

  /**
   * Gets the total byte length of recorded history chunks currently retained.
   * For unit tests verifying history retention and memory bounds.
   *
   * @returns {number} Retained history bytes.
   */
  _testing_historyBytes() {
    let total = 0;

    for (const chunk of this.#history) {
      total += chunk.length;
    }

    return total;
  }

  /**
   * Marks the state closed, invalidates every live mark, and drops all
   * retained history.
   */
  #clearOnClose() {
    this.#closed = true;

    for (const record of this.#marks) {
      record.live = false;
    }

    this.#marks.length = 0;
    this.#markRecords.clear();
    this.#history.length = 0;
    this.#historyStart   = this.#historyEnd;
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
   * Reads bytes for {@link #replaySource}: replays from {@link #history} when
   * `#cursor < #historyEnd`, otherwise pulls from {@link #wrapped} via
   * `readSome()`, enforcing any active mark limit.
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
        throw new FlanRuntimeError(
          `Cannot read past a mark's limit of ${maxBytes} bytes.`);
      }

      const peek = new Uint8Array(1);
      const got  = this.#wrapped.readSome(peek, this.#path);

      if (got === 0) {
        return 0;
      }

      this.#history.push(peek);
      this.#historyEnd += 1;

      throw new FlanRuntimeError(
        `Cannot read past a mark's limit of ${maxBytes} bytes.`);
    }

    const want = Math.min(into.length, remaining);

    // 1. Replay from `#history` while `#cursor < #historyEnd`.
    if (this.#cursor < this.#historyEnd) {
      let offset = this.#cursor - this.#historyStart;
      let idx    = 0;

      while (offset >= this.#history[idx].length) {
        offset -= this.#history[idx].length;
        idx++;
      }

      const chunk = this.#history[idx];
      const count = Math.min(want, chunk.length - offset);

      into.set(chunk.subarray(offset, offset + count), 0);
      this.#cursor += count;

      if (this.#marks.length === 0) {
        this.#trimHistory();
      }

      return count;
    }

    // 2. Pull fresh bytes from `#wrapped` via `readSome()`.
    const target = (want === into.length) ? into : into.subarray(0, want);
    const got    = this.#wrapped.readSome(target, this.#path);

    if (got === 0) {
      return 0;
    }

    if (this.#marks.length > 0) {
      this.#history.push(target.slice(0, got));
      this.#historyEnd += got;
    } else {
      this.#historyStart += got;
      this.#historyEnd   += got;
    }

    this.#cursor += got;

    return got;
  }

  /**
   * Drops history chunks no longer needed by `#cursor` or any live mark.
   */
  #trimHistory() {
    let floor = this.#cursor;

    for (const record of this.#marks) {
      if (record.position < floor) {
        floor = record.position;
      }
    }

    while ((this.#history.length > 0)
        && ((this.#historyStart + this.#history[0].length) <= floor)) {
      this.#historyStart += this.#history[0].length;
      this.#history.shift();
    }

    if (this.#history.length === 0) {
      this.#historyStart = this.#historyEnd;
    } else {
      const dead = floor - this.#historyStart;

      if (dead >= RewindableState.#TRIM_SLICE_THRESHOLD) {
        // Copy out the live tail so an oversized leading chunk can be GC'd.
        this.#history[0]   = this.#history[0].slice(dead);
        this.#historyStart = floor;
      } else if ((this.#marks.length === 0) && (dead > 0)) {
        // Keep `#historyStart === #cursor` strictly on unmarked replay tails.
        this.#history[0]   = this.#history[0].subarray(dead);
        this.#historyStart = floor;
      }
    }
  }

  //
  // Static members
  //

  /**
   * @type {number} Dead leading bytes in `#history[0]` above which
   * {@link #trimHistory} copies the live tail to let the old buffer be GC'd.
   */
  static #TRIM_SLICE_THRESHOLD = 65536;

  static {
    Object.freeze(this);
  }
}
