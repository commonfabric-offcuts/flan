import {
  FabricClass, FabricObject, FabricString
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError, FlanSyntaxError } from '@this/error';
import {
  FabricForwarder, FabricRewindableInputStream
} from '@this/std-core';

import { SeparatedStringReader } from '#p/SeparatedStringReader';
import { StreamProtocol } from '#p/StreamProtocol';
import { TerminatedStringReader } from '#p/TerminatedStringReader';
import { ValueStreamReader } from '#p/ValueStreamReader';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/**
 * @typedef {import('#p/TerminatedStringReader').TerminatedPending}
 *   TerminatedPending
 */
/** @typedef {import('#p/ValueStreamReader').FastSeries} FastSeries */
/** @typedef {import('#p/ValueStreamReader').PublicPending} PublicPending */
/** @typedef {import('#x/FabricDataFormat').StreamParser} StreamParser */

/**
 * A stateful reader for a series of values or split strings from a
 * `RewindableInputStream` (or a `Forwarder`), returned by `format.reader(...)`
 * on the five series formats (`fval1`, `fvj1`, `json`, `jsonc`, and `string`).
 *
 * A `FormatReader` has a single method, `.read()`, which returns the next
 * value (or string) in the series, or `void` once the end is reached and on
 * subsequent calls. Each successful `.read()` consumes only the bytes of what
 * it returned, so other reads of the stream can interleave between calls.
 *
 * For a value format over a same-vat `FabricRewindableInputStream`, this
 * object holds the active parser series directly (no `WeakMap`), invalidating
 * and rebuilding cleanly whenever the stream's position, revision, or active
 * `maxBytes` ceiling changes. For a separated `string` split, it delegates to
 * {@link SeparatedStringReader}, holding `#owed` and `#afterCR` on itself.
 * Across vats, a `FormatReader` crosses as a `Forwarder`, like any object.
 */
export class FabricFormatReader extends FabricObject {
  /** @type {string} Format name, for tagging syntax errors. */
  #formatName;

  /** @type {'value'|'separated'|'terminated'} Reader kind. */
  #kind;

  /** @type {FabricRewindableInputStream|FabricForwarder} Underlying stream. */
  #stream;

  /** @type {?StreamParser} Value parser (when `#kind === 'value'`). */
  #parser;

  /** @type {?FastSeries} Same-vat fast-path value series state. */
  #series = null;

  /** @type {?SeparatedStringReader} Separated reader (when `'separated'`). */
  #separated;

  /** @type {boolean} Whether split breaks are newlines (for `'terminated'`). */
  #newline;

  /**
   * @type {boolean} Whether a prior read was interrupted after consuming part
   * of a multi-chunk item; if left `true` by a crash or `Ctrl-C`, the next
   * `.read()` closes the stream and refuses rather than returning a partial
   * tail as a value.
   */
  #aborted = false;

  /**
   * @type {number} Stream `revision` when `#aborted` was set on a same-vat
   * `RewindableInputStream`, so an explicit caller `rewind()` to a pre-entry
   * mark clears the abort while leaving unmarked streams closed on next read.
   */
  #abortedRev = -1;

  /** @type {?PublicPending} Active public-path value-read mark tracker. */
  #publicPending = null;

  /** @type {?TerminatedPending} Active public-path terminated-read tracker. */
  #terminatedPending = null;

  /**
   * Constructs an instance. Use {@link FabricFormatReader.forValue} or
   * {@link FabricFormatReader.forString}.
   *
   * @param {FabricIota} iota The reader's `iota`, of the calling vat.
   * @param {string} formatName Format name (`'fval1'`, `'string'`, etc.).
   * @param {'value'|'separated'|'terminated'} kind Reader kind.
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {?StreamParser} parser Value parser, or `null`.
   * @param {?SeparatedStringReader} separated Separated reader, or `null`.
   * @param {boolean} newline Whether terminated breaks are newlines.
   */
  constructor(iota, formatName, kind, stream, parser, separated, newline) {
    super(iota);

    this.#formatName = formatName;
    this.#kind       = kind;
    this.#stream     = stream;
    this.#parser     = parser;
    this.#separated  = separated;
    this.#newline    = newline;
  }

  //
  // Instance members
  //

  /**
   * Reads the next item using ONLY public stream/mark methods. Exposed for
   * unit tests comparing the same-vat shortcut against the public path.
   *
   * @returns {?BaseFabricValue} The next value, or `null` at EOF.
   */
  readPublic() {
    return this.#inFormat(() => this.#readNext(true));
  }

  /**
   * Applies the model method `read`: reads the next value or string of the
   * series, or `void` (`null`) at the end and on subsequent calls.
   *
   * @returns {?BaseFabricValue} The value, or `null` (`void`) at the end.
   */
  _model_read() {
    return this.#inFormat(() => this.#readNext(false));
  }

  /**
   * Runs `work`, tagging any `FlanSyntaxError` with `#formatName`.
   *
   * @template T
   * @param {() => T} work The reading work.
   * @returns {T} What `work` returns.
   */
  #inFormat(work) {
    try {
      return work();
    } catch (e) {
      throw (e instanceof FlanSyntaxError)
        ? FlanSyntaxError.withFormat(e, this.#formatName)
        : e;
    }
  }

  /**
   * Dispatches one read of this reader, optionally forcing the public path.
   *
   * @param {boolean} forcePublic Whether to bypass the same-vat shortcut.
   * @returns {?BaseFabricValue} The value, or `null` at EOF.
   */
  #readNext(forcePublic) {
    switch (this.#kind) {
      case 'value': {
        const parser = /** @type {StreamParser} */ (this.#parser);

        if (!forcePublic
            && (this.#stream instanceof FabricRewindableInputStream)) {
          return this.#readValueFast(this.#stream, parser);
        }

        return this.#readValuePublic(parser);
      }

      case 'separated': {
        const sep  = /** @type {SeparatedStringReader} */ (this.#separated);
        const text = forcePublic ? sep.readPublic() : sep.read();

        return (text === null) ? null : new FabricString(text);
      }

      default: {
        const text = this.#readTerminated(forcePublic);

        return (text === null) ? null : new FabricString(text);
      }
    }
  }

  /**
   * Recovers from an interrupted public-path value read or fails closed if a
   * previous read was aborted mid-item, then runs
   * {@link ValueStreamReader.readNextPublic}.
   *
   * @param {StreamParser} parser The format's parser.
   * @returns {?BaseFabricValue} The value, or `null` at EOF.
   */
  #readValuePublic(parser) {
    this.#checkNotAborted();

    const oldPending = this.#publicPending;

    if (oldPending !== null) {
      this.#publicPending = null;

      if (oldPending.releasedFirst) {
        for (const m of oldPending.marks) {
          try {
            m.release();
          } catch {
            // Best-effort cleanup before closing.
          }
        }

        StreamProtocol.closeStream(this.#stream);
        throw FlanRuntimeError.streamClosed(this.#stream.name, true);
      }

      const firstMark = oldPending.marks[0] ?? null;

      try {
        if (firstMark !== null) {
          firstMark.rewind();
        }
      } finally {
        for (const m of oldPending.marks) {
          try {
            m.release();
          } catch {
            // Best-effort cleanup.
          }
        }
      }
    }

    /** @type {PublicPending} */
    const pending = { marks: [], releasedFirst: false };

    this.#publicPending = pending;

    try {
      const value = ValueStreamReader.readNextPublic(
        this.#stream, parser, pending);

      this.#publicPending = null;

      return value;
    } catch (e) {
      this.#publicPending = null;

      if (!StreamProtocol.isOrdinaryError(e) && pending.releasedFirst) {
        this.#aborted    = true;
        this.#abortedRev = (this.#stream instanceof FabricRewindableInputStream)
          ? this.#stream.rewindState.revision
          : -1;
      }

      throw e;
    }
  }

  /**
   * Recovers from an interrupted terminated-string read or fails closed if a
   * previous read was aborted mid-line, then delegates to
   * {@link TerminatedStringReader}.
   *
   * @param {boolean} forcePublic Whether to force the public path.
   * @returns {?string} The string, or `null` at EOF.
   */
  #readTerminated(forcePublic) {
    this.#checkNotAborted();

    const oldPending = this.#terminatedPending;

    if (oldPending !== null) {
      this.#terminatedPending = null;

      if (oldPending.consumedPrior) {
        if (oldPending.mark !== null) {
          try {
            oldPending.mark.release();
          } catch {
            // Best-effort cleanup before closing.
          }
        }

        StreamProtocol.closeStream(this.#stream);
        throw FlanRuntimeError.streamClosed(this.#stream.name, true);
      }

      if (oldPending.mark !== null) {
        try {
          oldPending.mark.rewind();
        } finally {
          oldPending.mark.release();
        }
      }
    }

    if (!forcePublic && (this.#stream instanceof FabricRewindableInputStream)) {
      const state     = this.#stream.rewindState;
      const onMidItem = () => {
        this.#aborted    = true;
        this.#abortedRev = state.revision;
      };

      try {
        const text = TerminatedStringReader.read(
          this.#stream, this.#newline, onMidItem);

        this.#aborted = false;

        return text;
      } catch (e) {
        if (StreamProtocol.isOrdinaryError(e)) {
          this.#aborted = false;
        }

        throw e;
      }
    }

    /** @type {TerminatedPending} */
    const pending = { mark: null, consumedPrior: false };

    this.#terminatedPending = pending;

    try {
      const text = TerminatedStringReader.readPublic(
        this.#stream, this.#newline, pending);

      this.#terminatedPending = null;

      return text;
    } catch (e) {
      this.#terminatedPending = null;

      if (!StreamProtocol.isOrdinaryError(e) && pending.consumedPrior) {
        this.#aborted    = true;
        this.#abortedRev = (this.#stream instanceof FabricRewindableInputStream)
          ? this.#stream.rewindState.revision
          : -1;
      }

      throw e;
    }
  }

  /**
   * Fails closed if a prior read was aborted mid-item, unless the underlying
   * same-vat stream was explicitly rewound to a caller mark since the abort.
   */
  #checkNotAborted() {
    if (!this.#aborted) {
      return;
    }

    if ((this.#stream instanceof FabricRewindableInputStream)
        && (this.#stream.rewindState.revision !== this.#abortedRev)) {
      this.#aborted = false;
      return;
    }

    StreamProtocol.closeStream(this.#stream);
    throw FlanRuntimeError.streamClosed(this.#stream.name, true);
  }

  /**
   * Same-vat fast path for reading the next value of a series, storing the
   * active series directly in `#series`.
   *
   * @param {FabricRewindableInputStream} stream The stream.
   * @param {StreamParser} parser The format's parser.
   * @returns {?BaseFabricValue} The value, or `null` at EOF.
   */
  #readValueFast(stream, parser) {
    const state = stream.rewindState;
    const path  = stream.name;

    this.#checkNotAborted();
    state.checkOpen(path);

    let series = this.#series;

    this.#series = null;

    if ((series === null)
        || (series.path !== path)
        || (series.at !== state.position)
        || (series.rev !== state.revision)
        || ((series.originBytes + series.fed) > state.effectiveCeiling)) {
      const origin    = state.origin;
      const onMidItem = () => {
        this.#aborted    = true;
        this.#abortedRev = state.revision;
      };

      series = {
        parser,
        path,
        reader:      null,
        chunks:      [],
        chars:       0,
        bytes:       0,
        fed:         0,
        at:          state.position,
        rev:         state.revision,
        originBytes: state.position
      };
      series.reader = new (/** @type {*} */ (parser))(
        ValueStreamReader.textChunksFast(state, series, path, onMidItem), path,
        { origin });
    }

    let value;

    try {
      value = series.reader.parseNext();

      const chars = series.reader.consumedLength;
      const bytes = ValueStreamReader.bytesThroughSeries(series, chars);

      state.consume(bytes - series.bytes);
      this.#aborted = false;

      const pos = state.position;
      const rev = state.revision;

      series.chars = chars;
      series.bytes = bytes;
      series.at    = pos;
      series.rev   = rev;
      ValueStreamReader.dropConsumedSeries(series);
      this.#series = series;
    } catch (e) {
      if (StreamProtocol.isOrdinaryError(e)) {
        this.#aborted = false;
      }

      throw e;
    }

    return value;
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'FormatReader';

  /** @type {FabricClass} The class of these objects, `FormatReader`. */
  static CLASS = FabricClass.define('FormatReader');

  /**
   * Constructs a `FormatReader` for a `string` split.
   *
   * @param {FabricIota} iota The reader's `iota`, of the calling vat.
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {boolean} newline Whether breaks are newlines rather than null.
   * @param {boolean} terminated Whether each string includes its break.
   * @returns {FabricFormatReader} The reader.
   */
  static forString(iota, stream, newline, terminated) {
    if (!(stream instanceof FabricRewindableInputStream)
        && !(stream instanceof FabricForwarder)) {
      throw FlanArgError.mustBe(
        'stream', 'FabricRewindableInputStream or FabricForwarder');
    }

    const separated = terminated
      ? null
      : new SeparatedStringReader(stream, newline);

    return new FabricFormatReader(
      iota, 'string', terminated ? 'terminated' : 'separated',
      stream, null, separated, newline);
  }

  /**
   * Constructs a `FormatReader` for a value format (`fval1`, `fvj1`, `json`,
   * `jsonc`).
   *
   * @param {FabricIota} iota The reader's `iota`, of the calling vat.
   * @param {string} formatName The format's name.
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {StreamParser} parser The format's parser.
   * @returns {FabricFormatReader} The reader.
   */
  static forValue(iota, formatName, stream, parser) {
    if (!(stream instanceof FabricRewindableInputStream)
        && !(stream instanceof FabricForwarder)) {
      throw FlanArgError.mustBe(
        'stream', 'FabricRewindableInputStream or FabricForwarder');
    }

    return new FabricFormatReader(
      iota, formatName, 'value', stream, parser, null, false);
  }

  static {
    Object.freeze(this);
  }
}
