import {
  FabricClass, FabricObject, FabricString
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError, FlanSyntaxError } from '@this/error';
import {
  ActiveReads, FabricForwarder, FabricRewindableInputStream
} from '@this/std-core';

import { SeparatedStringReader } from '#p/SeparatedStringReader';
import { StreamProtocol } from '#p/StreamProtocol';
import { TerminatedStringReader } from '#p/TerminatedStringReader';
import { ValueStreamReader } from '#p/ValueStreamReader';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('#p/ValueStreamReader').FastSeries} FastSeries */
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
   * @type {boolean} Whether a read of this reader was stopped partway by a
   * vat-ending crash or `Ctrl-C`; subsequent reads refuse with
   * `StreamReadStopped`.
   */
  #aborted = false;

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
   * Marks this reader closed after an interrupted read and closes its
   * underlying rewindable stream wrapper (without closing a plain stream such
   * as `stdin`).
   */
  abortFromInterrupt() {
    this.#aborted = true;
    this.#series  = null;
    StreamProtocol.abortStream(this.#stream);
  }

  /**
   * Reads the next item using ONLY public stream/mark methods. Exposed for
   * unit tests comparing the same-vat shortcut against the public path.
   *
   * @returns {?BaseFabricValue} The next value, or `null` at EOF.
   */
  readPublic() {
    if (this.#aborted) {
      throw FlanRuntimeError.streamReadStopped(this.#stream.name, true);
    }

    if (ActiveReads.active) {
      return ActiveReads.run(
        this, () => this.#inFormat(() => this.#readNext(true)));
    }

    return this.#inFormat(() => this.#readNext(true));
  }

  /**
   * Applies the model method `read`: reads the next value or string of the
   * series, or `void` (`null`) at the end and on subsequent calls.
   *
   * @returns {?BaseFabricValue} The value, or `null` (`void`) at the end.
   */
  _model_read() {
    if (this.#aborted) {
      throw FlanRuntimeError.streamReadStopped(this.#stream.name, true);
    }

    if (ActiveReads.active) {
      return ActiveReads.run(
        this, () => this.#inFormat(() => this.#readNext(false)));
    }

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

        return ValueStreamReader.readNextPublic(this.#stream, parser);
      }

      case 'separated': {
        const sep  = /** @type {SeparatedStringReader} */ (this.#separated);
        const text = forcePublic ? sep.readPublic() : sep.read();

        return (text === null) ? null : new FabricString(text);
      }

      default: {
        const text = forcePublic
          ? TerminatedStringReader.readPublic(this.#stream, this.#newline)
          : TerminatedStringReader.read(this.#stream, this.#newline);

        return (text === null) ? null : new FabricString(text);
      }
    }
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
    const path  = stream.sourceName;

    // The stream's own name is for an error of the stream itself.
    const { name } = stream;

    state.checkOpen(name);

    let series = this.#series;

    if ((series === null)
        || (series.path !== path)
        || (series.at !== state.position)
        || (series.rev !== state.revision)
        || ((series.originBytes + series.fed) > state.effectiveCeiling)) {
      const origin = state.origin;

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
        ValueStreamReader.textChunksFast(state, series, name), path,
        { origin });
      this.#series = series;
    }

    let value;

    try {
      value = series.reader.parseNext();
    } catch (e) {
      this.#series = null;
      throw e;
    }

    const chars = series.reader.consumedLength;
    const bytes = ValueStreamReader.bytesThroughSeries(series, chars);

    state.consume(bytes - series.bytes);
    series.chars = chars;
    series.bytes = bytes;
    series.at    = state.position;
    series.rev   = state.revision;
    ValueStreamReader.dropConsumedSeries(series);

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
