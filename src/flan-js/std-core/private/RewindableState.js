import { FabricBlob } from '@this/data-model';
import { FlanArgError, FlanRuntimeError, FlanSyntaxError } from '@this/error';

import { ByteTally } from '#p/ByteTally';
import { InputStreamState } from '#p/InputStreamState';

/** @typedef {import('#p/InputStreamState').ByteSource} ByteSource */
/**
 * @typedef {{ readonly position: number, readonly isLive: boolean }}
 *   RewindMark
 * An opaque handle to a live or released mark on a {@link RewindableState}:
 * `position` is the byte offset from where the wrapper started where the mark
 * was placed, and `isLive` is whether the mark has not been released or
 * invalidated and the stream is still open.
 */
/**
 * @typedef {{ position: number, tally: ByteTally,
 *   maxBytes: number, ceiling: number, handle: RewindMark }} MarkRecord
 * Internal bookkeeping for a mark on a {@link RewindableState}.
 */
/**
 * @typedef {{ byte: number, line: number, column: number }} StreamLocation
 * A `0`-based byte offset and `1`-based line and column in a stream.
 */
/**
 * @typedef {{ byte: number, line: number, column: number, afterCR: boolean }}
 *   StreamOrigin
 * A stream location together with whether the immediately preceding byte was a
 * carriage return (`0x0d`), as parser `origin` options take it.
 */

/**
 * The mutable state of a rewindable input stream wrapper, held apart from any
 * `FabricObject` wrapper so that wrapping an existing `RewindableInputStream`
 * in the same vat shares one wrapped stream, one reading cursor, one recorded
 * byte history, and one set of live marks. Across vats, a
 * `RewindableInputStream` crosses as a `Forwarder`, keeping this state private
 * to the vat that created the wrapper.
 *
 * The wrapper owns its own fixed-size 64 KiB block ring (`#blocks`) and line
 * and column counter (`#tally`), pulling directly from the wrapped
 * {@link InputStreamState} (`#wrapped`) via {@link InputStreamState#readSome}
 * (never waiting for more than one underlying read), with no inner
 * `InputStreamState`. It counts bytes, lines, and columns from its own start
 * (`byte: 0`, `line: 1`, `column: 1`), whatever was read from the wrapped
 * stream before wrapping.
 *
 * Invariants:
 *
 * * `#historyStart <= #tallied <= #cursor <= #historyEnd`.
 * * `#tally` holds the line and column count over `[0 .. #tallied)`.
 * * When `#blocks.length === 0`, `#historyStart === #historyEnd`,
 *   `#baseOffset === 0`, and `#tailFill === 0`. Otherwise `#historyStart <
 *   #historyEnd`, byte `p` in `[#historyStart .. #historyEnd)` lives at block
 *   `Math.floor(rel / #BLOCK_SIZE)` and offset `rel % #BLOCK_SIZE` where
 *   `rel = (p - #historyStart) + #baseOffset`, and `#tailFill` is the filled
 *   length (`1 .. #BLOCK_SIZE`) of the last block.
 * * Unmarked (`#marks.length === 0`): `#historyStart === #cursor <=
 *   #historyEnd`, so `#blocks` holds only an unconsumed replay or lookahead
 *   tail, and is empty once drained.
 * * Marked (`#marks.length > 0`): `#historyStart <= markFloor <= #cursor <=
 *   #historyEnd`, where `markFloor` is the earliest live mark's position.
 * * Every live mark has `ceiling = position + maxBytes` (or `Infinity`). The
 *   effective ceiling is the minimum across live marks; no read hands out a
 *   byte past it and, at the ceiling, peeks at most one byte from `#wrapped`
 *   to distinguish EOF from exceeding the limit (preserving that byte in
 *   `#blocks` and throwing `MarkLimitExceeded`).
 */
export class RewindableState {
  /** @type {InputStreamState} The wrapped stream's state. */
  #wrapped;

  /**
   * @type {?string} Stream name for errors raised when pulling from
   * {@link #wrapped}, or `null`.
   */
  #path;

  /**
   * @type {Array<Uint8Array>} Fixed 64 KiB blocks covering
   * `[#historyStart .. #historyEnd)`.
   */
  #blocks = [];

  /**
   * @type {?Uint8Array} Single recycled 64 KiB block kept when `#blocks`
   * empties while open, avoiding repeated 64 KiB allocations during streaming.
   */
  #spareBlock = null;

  /** @type {number} Absolute byte offset of the first byte in `#blocks`. */
  #historyStart = 0;

  /**
   * @type {number} Absolute byte offset just past the last byte in `#blocks`.
   */
  #historyEnd = 0;

  /**
   * @type {number} Byte offset within `#blocks[0]` where `#historyStart` sits
   * (`0 <= #baseOffset < #BLOCK_SIZE`; `0` when `#blocks` is empty).
   */
  #baseOffset = 0;

  /**
   * @type {number} Number of valid bytes in the last block of `#blocks`
   * (`1 .. #BLOCK_SIZE` when non-empty; `0` when `#blocks` is empty).
   */
  #tailFill = 0;

  /** @type {number} Current reading position, in bytes from wrapper start. */
  #cursor = 0;

  /** @type {number} Bytes through which `#tally` has counted (`<= #cursor`). */
  #tallied = 0;

  /** @type {ByteTally} Line and column counter through `#tallied`. */
  #tally = new ByteTally();

  /** @type {boolean} Whether `#wrapped` has reached EOF. */
  #ended = false;

  /** @type {boolean} Whether this wrapper state has been closed. */
  #closed = false;

  /**
   * @type {boolean} Whether a direct read from `#wrapped` was interrupted
   * before `#tally` and `#cursor` could finish accounting for the consumed
   * bytes; if left `true` by a stack overflow or `Ctrl-C`, the next access
   * closes the stream rather than continuing with a drifted location.
   */
  #corrupted = false;

  /**
   * @type {?StreamLocation} Location captured when this wrapper closed (or
   * noticed its wrapped stream closed), or `null` while open.
   */
  #closedLocation = null;

  /** @type {Array<MarkRecord>} Live marks, in creation order. */
  #marks = [];

  /** @type {Map<RewindMark, MarkRecord>} Lookup from mark handle to record. */
  #markRecords = new Map();

  /**
   * @type {number} Monotonic counter bumped on `rewind()` and `close()`, so a
   * same-vat format reader's cached series invalidates even when rewound to
   * the same position.
   */
  #revision = 0;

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

    this.#wrapped = wrapped;
    this.#path    = path;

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
    return this.#closed || this.#corrupted || this.#wrapped.closed;
  }

  /**
   * @returns {number} Effective byte-offset ceiling of all live marks
   * (`Infinity` when no live mark has a finite `maxBytes`).
   */
  get effectiveCeiling() {
    return this.#effectiveLimit().ceiling;
  }

  /**
   * @returns {number} Number of 64 KiB backing blocks currently allocated in
   * `#blocks`.
   */
  get historyBlockCount() {
    return this.#blocks.length;
  }

  /**
   * @returns {number} Number of recorded/buffered bytes currently retained in
   * `#blocks`.
   */
  get historyBytes() {
    return this.#historyEnd - this.#historyStart;
  }

  /**
   * @returns {boolean} Whether the wrapped stream's bytes come from a
   * terminal.
   */
  get isTerminal() {
    return this.#wrapped.isTerminal;
  }

  /**
   * @returns {StreamLocation} The `0`-based byte offset and `1`-based line and
   * column of the next byte to be read, counted from where this wrapper
   * started. Readable whether or not the stream is closed.
   */
  get location() {
    this.#closeIfNeeded();

    if (this.#closedLocation !== null) {
      return this.#closedLocation;
    }

    this.#settle();

    const { line, column } = this.#tally.origin;

    return { byte: this.#cursor, line, column };
  }

  /**
   * @returns {StreamOrigin} Current location plus `afterCR`, for same-vat
   * format readers.
   */
  get origin() {
    this.#settle();

    const { line, column, afterCR } = this.#tally.origin;

    return { byte: this.#cursor, line, column, afterCR };
  }

  /**
   * @returns {number} Current reading position, in bytes from wrapper start.
   */
  get position() {
    return this.#cursor;
  }

  /**
   * @returns {number} Monotonic counter bumped on `rewind()` and `close()`.
   */
  get revision() {
    return this.#revision;
  }

  /**
   * @returns {ByteSource} The wrapped stream's underlying byte source.
   */
  get source() {
    return this.#wrapped.source;
  }

  /**
   * Advances `#cursor` by `count` bytes already present in `#blocks` without
   * trimming (internal, for same-vat format readers that must commit reader
   * state immediately after advancing the cursor and before trimming).
   *
   * @param {number} count Non-negative count of bytes to advance.
   */
  advanceCursor(count) {
    this.#cursor += count;
  }

  /**
   * Checks that the wrapper and its wrapped stream are open.
   *
   * @param {?string} [path] The calling stream's name, for errors, or `null`.
   * @throws {FlanRuntimeError} Thrown if closed.
   */
  checkOpen(path = this.#path) {
    if (this.#closed || this.#corrupted || this.#wrapped.closed) {
      this.#closeIfNeeded();
      throw FlanRuntimeError.streamClosed(path, true);
    }
  }

  /**
   * Closes the wrapper and its wrapped stream, freeing recorded history and
   * invalidating all live marks. Closing a closed wrapper does nothing.
   */
  close() {
    if (!this.#closed) {
      this.#clearOnClose();
      this.#wrapped.close();
    }
  }

  /**
   * Advances the reading cursor by `count` bytes already present in `#blocks`
   * (internal, for same-vat format readers). When `decodedText` is given and
   * `#tally` is aligned with `#cursor`, tallies from the already-decoded text.
   *
   * @param {number} count Non-negative count of bytes to consume.
   * @param {?string} [decodedText] Optional decoded UTF-16 text of those exact
   *   `count` bytes, for fast line/column tallying.
   */
  consume(count, decodedText = null) {
    if (count === 0) {
      return;
    }

    if ((decodedText !== null) && (this.#tallied === this.#cursor)) {
      this.#tally.addText(decodedText);
      this.#cursor  += count;
      this.#tallied  = this.#cursor;
    } else {
      this.#cursor += count;
    }

    if (this.#marks.length === 0) {
      this.#trim();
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

    this.checkOpen(path);
    this.#settle();

    const position = this.#cursor;
    const ceiling  = (maxBytes === Infinity)
      ? Infinity
      : position + maxBytes;

    /** @type {MarkRecord} */
    const record = {
      position,
      tally:    this.#tally.copy(),
      maxBytes,
      ceiling,
      handle:   /** @type {RewindMark} */ (/** @type {*} */ (null))
    };

    const state  = this;
    const handle = Object.freeze({
      get position() {
        return record.position;
      },
      get isLive() {
        return !state.closed && state.#isMarkLive(handle);
      }
    });

    record.handle = handle;
    this.#markRecords.set(handle, record);
    this.#marks[this.#marks.length] = record;

    if (this.#blocks.length === 0) {
      this.#historyStart = position;
      this.#historyEnd   = position;
    }

    return handle;
  }

  /**
   * Peeks a contiguous zero-copy `Uint8Array` view starting at
   * `this.#cursor + offset` (internal, for same-vat format readers), pulling
   * at most one underlying read from `#wrapped` when needed and strictly
   * enforcing all active mark limits.
   *
   * @param {number} offset Non-negative byte offset from `#cursor`.
   * @param {number} maxBytes Positive maximum number of bytes wanted.
   * @param {?string} [path] Stream name for errors, or `null`.
   * @returns {?Uint8Array} A non-empty view (valid until `#blocks` trims past
   *   it), or `null` at EOF.
   * @throws {FlanRuntimeError} Thrown if closed, if a mark limit is exceeded,
   *   or if the underlying source fails.
   */
  peekAt(offset, maxBytes, path = this.#path) {
    this.checkOpen(path);

    return this.#viewAt(this.#cursor + offset, maxBytes, path);
  }

  /**
   * Reads the rest of the input as a `blob`. On `MarkLimitExceeded`, leaves
   * `#cursor` unchanged so live marks and subsequent smaller reads work.
   *
   * @param {?string} [path] Stream name for errors, or `null`.
   * @returns {FabricBlob} The bytes, possibly none.
   */
  readAll(path = this.#path) {
    this.checkOpen(path);

    if ((this.#marks.length === 0) && (this.#cursor === this.#historyEnd)) {
      const blob = this.#wrapped.readAll(path);

      this.#corrupted = true;
      this.#ended     = true;
      this.#tallyDirect(blob.value);
      this.#corrupted = false;

      return blob;
    }

    const pieces = [];
    let   total  = 0;

    for (;;) {
      const view = this.#viewAt(
        this.#cursor + total, RewindableState.#BLOCK_SIZE, path);

      if (view === null) {
        break;
      }

      pieces.push(view);
      total += view.length;
    }

    const out = new Uint8Array(total);
    let   at  = 0;

    for (const p of pieces) {
      out.set(p, at);
      at += p.length;
    }

    const blob = new FabricBlob(out);

    this.#advance(total);

    return blob;
  }

  /**
   * Reads the next byte.
   *
   * @param {?string} [path] Stream name for errors, or `null`.
   * @returns {?number} The byte (`0` through `255`), or `null` at EOF.
   */
  readByte(path = this.#path) {
    this.checkOpen(path);

    if ((this.#marks.length === 0) && (this.#cursor === this.#historyEnd)) {
      const byte = this.#wrapped.readByte(path);

      if (byte === null) {
        this.#ended = true;

        return null;
      }

      this.#corrupted              = true;
      RewindableState.#ONE_BYTE[0] = byte;
      this.#tallyDirect(RewindableState.#ONE_BYTE);
      this.#corrupted              = false;

      return byte;
    }

    const view = this.#viewAt(this.#cursor, 1, path);

    if (view === null) {
      return null;
    }

    const byte = view[0];

    this.#advance(1);

    return byte;
  }

  /**
   * Reads up to `limit` bytes, fewer only at EOF. The caller has checked that
   * the stream is open and `limit > 0`. On `MarkLimitExceeded`, leaves
   * `#cursor` unchanged.
   *
   * @param {number} limit Positive count of bytes wanted.
   * @param {?string} [path] Stream name for errors, or `null`.
   * @returns {?FabricBlob} The bytes, or `null` at EOF.
   */
  readBytes(limit, path = this.#path) {
    this.checkOpen(path);

    if ((this.#marks.length === 0) && (this.#cursor === this.#historyEnd)) {
      const blob = this.#wrapped.readBytes(limit, path);

      if (blob === null) {
        this.#ended = true;

        return null;
      }

      this.#corrupted = true;
      this.#tallyDirect(blob.value);
      this.#corrupted = false;

      return blob;
    }

    const first = this.#viewAt(this.#cursor, limit, path);

    if (first === null) {
      return null;
    }

    if (first.length === limit) {
      const blob = new FabricBlob(first);

      this.#advance(limit);

      return blob;
    }

    const pieces = [first];
    let   total  = first.length;

    while (total < limit) {
      const view = this.#viewAt(this.#cursor + total, limit - total, path);

      if (view === null) {
        break;
      }

      pieces.push(view);
      total += view.length;
    }

    const out = new Uint8Array(total);
    let   at  = 0;

    for (const p of pieces) {
      out.set(p, at);
      at += p.length;
    }

    const blob = new FabricBlob(out);

    this.#advance(total);

    return blob;
  }

  /**
   * Reads what has arrived as a `blob` (1..`limit` bytes) without waiting for
   * more than one underlying read, or `null` at EOF. The caller has checked
   * that the stream is open and `limit > 0`.
   *
   * @param {number} limit Positive maximum count of bytes wanted.
   * @param {?string} [path] Stream name for errors, or `null`.
   * @returns {?FabricBlob} The bytes, or `null` at EOF.
   */
  readSomeBlob(limit, path = this.#path) {
    this.checkOpen(path);

    if ((this.#marks.length === 0) && (this.#cursor === this.#historyEnd)) {
      const blob = this.#wrapped.readSomeBlob(limit, path);

      if (blob === null) {
        this.#ended = true;

        return null;
      }

      this.#corrupted = true;
      this.#tallyDirect(blob.value);
      this.#corrupted = false;

      return blob;
    }

    const view = this.#viewAt(this.#cursor, limit, path);

    if (view === null) {
      return null;
    }

    const blob = new FabricBlob(view);

    this.#advance(view.length);

    return blob;
  }

  /**
   * Releases a mark, freeing any recorded history blocks no longer needed by
   * `#cursor` or earlier live marks. Releasing an already released or
   * invalidated mark, or releasing on a closed stream, is a no-op.
   *
   * @param {RewindMark} mark The mark handle.
   */
  release(mark) {
    this.#closeIfNeeded();

    const record = this.#markRecords.get(mark);

    if (record === undefined) {
      return;
    }

    const kept = [];

    if (this.#marks.length > 1) {
      for (const other of this.#marks) {
        if (other !== record) {
          kept.push(other);
        }
      }
    }

    this.#markRecords.delete(mark);
    this.#marks = kept;
    this.#trim();
  }

  /**
   * Rewinds the wrapper's reading position and line/column tally back to where
   * `mark` was placed. The mark stays live; any live marks strictly past its
   * position are invalidated.
   *
   * @param {RewindMark} mark The mark handle.
   * @param {?string} [path] Stream name for errors, or `null`.
   * @throws {FlanRuntimeError} Thrown if the stream is closed or the mark has
   *   been released or invalidated.
   */
  rewind(mark, path = this.#path) {
    this.checkOpen(path);

    const record = this.#markRecords.get(mark);

    if (record === undefined) {
      throw FlanRuntimeError.markReleased();
    }

    const tallyCopy = record.tally.copy();
    const kept      = [];

    for (const other of this.#marks) {
      if (other.position <= record.position) {
        kept.push(other);
      }
    }

    /** @type {?Map<RewindMark, MarkRecord>} */
    let nextMarkRecords = null;

    if (kept.length < this.#marks.length) {
      nextMarkRecords = new Map();

      for (const other of kept) {
        nextMarkRecords.set(other.handle, other);
      }
    }

    if (nextMarkRecords !== null) {
      this.#markRecords = nextMarkRecords;
    }

    this.#marks   = kept;
    this.#cursor  = record.position;
    this.#tallied = record.position;
    this.#tally   = tallyCopy;
    this.#revision++;
  }

  /**
   * Trims `#blocks` up to `#cursor` when no marks are live (internal, paired
   * with {@link #advanceCursor}).
   */
  trimIfUnmarked() {
    if (this.#marks.length === 0) {
      this.#trim();
    }
  }

  /**
   * Builds a `FlanSyntaxError.invalidUtf8` located at `this.#cursor + offset`,
   * counting lines and columns over bytes in `#blocks` without mutating
   * `#tally`.
   *
   * @param {number} offset Non-negative byte offset from `#cursor`.
   * @param {?string} [path] Stream name for errors, or `null`.
   * @returns {FlanSyntaxError} The syntax error.
   */
  utf8ErrorAt(offset, path = this.#path) {
    this.#settle();

    const tally = this.#tally.copy();

    this.#addRangeToTally(tally, this.#cursor, this.#cursor + offset);

    const { line, column } = tally.origin;

    return FlanSyntaxError.invalidUtf8(
      this.#cursor + offset, { path, line, column });
  }

  /**
   * Feeds bytes in `[from .. to)` (which must lie within
   * `[#historyStart .. #historyEnd]`) into `tally`.
   *
   * @param {ByteTally} tally The tally to advance.
   * @param {number} from Start byte offset.
   * @param {number} to End byte offset.
   */
  #addRangeToTally(tally, from, to) {
    const blockSize = RewindableState.#BLOCK_SIZE;
    let   at        = from;

    while (at < to) {
      const rel      = (at - this.#historyStart) + this.#baseOffset;
      const blockIdx = Math.floor(rel / blockSize);
      const inBlock  = rel - (blockIdx * blockSize);
      const take     = Math.min(blockSize - inBlock, to - at);

      tally.add(this.#blocks[blockIdx], inBlock, inBlock + take);
      at += take;
    }
  }

  /**
   * Advances `#cursor` by `count` bytes already in `#blocks` and trims
   * `#blocks` if unmarked.
   *
   * @param {number} count Number of bytes consumed.
   */
  #advance(count) {
    this.#cursor += count;

    if (this.#marks.length === 0) {
      this.#trim();
    }
  }

  /**
   * Captures the location, marks the state closed, invalidates every live
   * mark, bumps `#revision`, and drops all retained history.
   */
  #clearOnClose() {
    if (this.#closedLocation === null) {
      this.#settle();

      const { line, column } = this.#tally.origin;

      this.#closedLocation = { byte: this.#cursor, line, column };
    }

    this.#closed        = true;
    this.#corrupted     = false;
    this.#revision++;
    this.#marks.length  = 0;
    this.#blocks.length = 0;
    this.#spareBlock    = null;
    this.#historyStart  = this.#historyEnd;
    this.#baseOffset    = 0;
    this.#tailFill      = 0;
    this.#markRecords.clear();
  }

  /**
   * Closes this wrapper if a direct read was interrupted mid-tally, or clears
   * retained state if the wrapped stream closed underneath it.
   */
  #closeIfNeeded() {
    if (this.#corrupted && !this.#closed) {
      this.close();
    } else if (this.#wrapped.closed && !this.#closed) {
      this.#clearOnClose();
    }
  }

  /**
   * Checks whether a mark handle is currently live in `#markRecords`.
   *
   * @param {RewindMark} handle The mark handle.
   * @returns {boolean} Whether it is live.
   */
  #isMarkLive(handle) {
    return this.#markRecords.has(handle);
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
   * Pulls at most one chunk (capped at `remaining`) from `#wrapped` directly
   * into the tail block of `#blocks`.
   *
   * @param {number} remaining Positive maximum bytes allowed by active marks.
   * @param {?string} path Stream name for errors, or `null`.
   * @returns {number} Number of bytes read (`0` at EOF).
   */
  #pullBlock(remaining, path) {
    const blockSize = RewindableState.#BLOCK_SIZE;
    const needNew   = (this.#blocks.length === 0)
      || (this.#tailFill === blockSize);
    const block     = needNew
      ? (this.#spareBlock ?? new Uint8Array(blockSize))
      : this.#blocks[this.#blocks.length - 1];
    const offset    = needNew ? 0 : this.#tailFill;
    const space     = Math.min(blockSize - offset, remaining);
    const slice     = block.subarray(offset, offset + space);
    const got       = this.#wrapped.readSome(slice, path);

    if (got === 0) {
      this.#ended = true;

      return 0;
    }

    if (needNew) {
      this.#spareBlock                  = null;
      this.#blocks[this.#blocks.length] = block;
      this.#tailFill                    = got;
    } else {
      this.#tailFill += got;
    }

    this.#historyEnd += got;

    return got;
  }

  /**
   * Settles `#tally` through `#cursor`.
   */
  #settle() {
    if (this.#tallied < this.#cursor) {
      this.#settleTo(this.#cursor);
    }
  }

  /**
   * Advances `#tally` and `#tallied` block by block through `target`, keeping
   * them aligned after every atomic `ByteTally.add()` call so an interruption
   * mid-loop never causes double-counting.
   *
   * @param {number} target Target byte offset (`<= #historyEnd`).
   */
  #settleTo(target) {
    const blockSize = RewindableState.#BLOCK_SIZE;

    while (this.#tallied < target) {
      const rel      = (this.#tallied - this.#historyStart) + this.#baseOffset;
      const blockIdx = Math.floor(rel / blockSize);
      const inBlock  = rel - (blockIdx * blockSize);
      const take     = Math.min(blockSize - inBlock, target - this.#tallied);

      this.#tally.add(this.#blocks[blockIdx], inBlock, inBlock + take);
      this.#tallied += take;
    }
  }

  /**
   * Tallies bytes read directly from `#wrapped` while unmarked and unbuffered.
   *
   * @param {Uint8Array} bytes The bytes read.
   */
  #tallyDirect(bytes) {
    const len = bytes.length;

    if (len === 0) {
      return;
    }

    this.#tally.add(bytes, 0, len);
    this.#cursor       += len;
    this.#tallied       = this.#cursor;
    this.#historyStart  = this.#cursor;
    this.#historyEnd    = this.#cursor;
  }

  /**
   * Settles `#tally` through `floor` and drops leading blocks strictly before
   * `floor` in a single `splice()`.
   */
  #trim() {
    if (this.#blocks.length === 0) {
      this.#historyStart = this.#historyEnd;
      return;
    }

    let floor = this.#cursor;

    for (const record of this.#marks) {
      if (record.position < floor) {
        floor = record.position;
      }
    }

    if (this.#tallied < floor) {
      this.#settleTo(floor);
    }

    if (floor >= this.#historyEnd) {
      this.#spareBlock    = this.#blocks[0];
      this.#blocks.length = 0;
      this.#historyStart  = this.#historyEnd;
      this.#baseOffset    = 0;
      this.#tailFill      = 0;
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
      const spare      = this.#blocks[0];
      const nextBlocks = ((this.#blocks.length - drop) === 1)
        ? [this.#blocks[drop]]
        : this.#blocks.slice(drop);

      this.#spareBlock   = spare;
      this.#blocks       = nextBlocks;
      this.#historyStart = floor;
      this.#baseOffset   = totalOff - (drop * blockSize);
      return;
    }

    this.#historyStart = floor;
    this.#baseOffset   = totalOff;
  }

  /**
   * Returns a contiguous zero-copy view starting at `absOffset` (up to
   * `maxBytes`), pulling at most one chunk from `#wrapped` if
   * `absOffset === #historyEnd` and enforcing active mark limits.
   *
   * @param {number} absOffset Absolute byte offset (`<= #historyEnd`).
   * @param {number} maxBytes Positive maximum bytes wanted.
   * @param {?string} path Stream name for errors, or `null`.
   * @returns {?Uint8Array} The view, or `null` at EOF.
   */
  #viewAt(absOffset, maxBytes, path) {
    const { ceiling, maxBytes: limit } = this.#effectiveLimit();
    const remaining                    = ceiling - absOffset;

    if (remaining <= 0) {
      if (absOffset < this.#historyEnd) {
        throw FlanRuntimeError.markLimitExceeded(limit);
      }

      if (this.#ended) {
        return null;
      }

      const blockSize = RewindableState.#BLOCK_SIZE;
      const needNew   = (this.#blocks.length === 0)
        || (this.#tailFill === blockSize);
      const fresh     = needNew
        ? (this.#spareBlock ?? new Uint8Array(blockSize))
        : null;
      const peek      = new Uint8Array(1);
      const got       = this.#wrapped.readSome(peek, path);

      if (got === 0) {
        this.#ended = true;

        return null;
      }

      if (fresh !== null) {
        fresh[0]                          = peek[0];
        this.#spareBlock                  = null;
        this.#blocks[this.#blocks.length] = fresh;
        this.#tailFill                    = 1;
      } else {
        this.#blocks[this.#blocks.length - 1][this.#tailFill] = peek[0];
        this.#tailFill++;
      }

      this.#historyEnd++;

      throw FlanRuntimeError.markLimitExceeded(limit);
    }

    if (absOffset === this.#historyEnd) {
      if (this.#ended || (this.#pullBlock(remaining, path) === 0)) {
        return null;
      }
    }

    const blockSize = RewindableState.#BLOCK_SIZE;
    const rel       = (absOffset - this.#historyStart) + this.#baseOffset;
    const blockIdx  = Math.floor(rel / blockSize);
    const inBlock   = rel - (blockIdx * blockSize);
    const avail     = Math.min(
      blockSize - inBlock,
      this.#historyEnd - absOffset,
      remaining);
    const count     = Math.min(maxBytes, avail);

    return this.#blocks[blockIdx].subarray(inBlock, inBlock + count);
  }

  //
  // Static members
  //

  /** @type {number} Fixed size of each history block, in bytes. */
  static #BLOCK_SIZE = 65536;

  /** @type {Uint8Array} Single-byte scratch array for unmarked `readByte`. */
  static #ONE_BYTE = new Uint8Array(1);

  static {
    Object.freeze(this);
  }
}
