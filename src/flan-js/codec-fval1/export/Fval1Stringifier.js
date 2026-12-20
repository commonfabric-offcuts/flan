import { BaseFabricValue } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { IntfOutputSink, Span, SpanKind, SpanSink, TextSink } from '@this/output';

import { Fval1Writer } from '#x/Fval1Writer';

/**
 * Converter from `FabricValue`s to FVAL1 text, per the manual's FVAL1 chapter:
 * compact single-line form and indented form, each optionally with the
 * `fval1:` prefix. The text comes either plain
 * ({@link Fval1Stringifier.stringify}) or as a sequence of spans
 * ({@link Fval1Stringifier.spans}), each a piece of text with its kind, which a
 * renderer may style; or it goes into a sink the caller gives
 * ({@link Fval1Stringifier.write}), such as one that passes it on as it is
 * made. Each lays the value out with an {@link Fval1Writer}, which writes to an
 * {@link IntfOutputSink}; they differ only in the sink they give it, so the
 * plain path builds no spans at all.
 *
 * FVAL1 is strict: a value with a tag outside its syntax (a pickle tagged
 * `widget`, `com.example.Draft`, or `"Odd Tag"`, none a type tag; a hash tagged
 * `"x-y"`, not a tag) is a runtime error, not quoted. A value nested deeper
 * than FVAL1 is read (`FormatLimits.MAX_DEPTH` levels, counted as the reader
 * counts them) is a runtime error too, so that what is written reads back.
 */
export class Fval1Stringifier {
  //
  // Static members
  //

  /** @type {string} Format name: compact single-line form. */
  static COMPACT = 'compact';

  /** @type {string} Format name: indented form. */
  static INDENTED = 'indented';

  /** @type {string} Format name: compact form with the `fval1:` prefix. */
  static COMPACT_PREFIXED = 'compact:prefixed';

  /**
   * @type {string} Format name: indented form with the `fval1:`
   * prefix.
   */
  static INDENTED_PREFIXED = 'indented:prefixed';

  /** @type {ReadonlyArray<string>} All the format names. */
  static FORMATS = Object.freeze([
    Fval1Stringifier.COMPACT, Fval1Stringifier.INDENTED,
    Fval1Stringifier.COMPACT_PREFIXED, Fval1Stringifier.INDENTED_PREFIXED
  ]);

  /**
   * @type {number} The number of spaces per level of the indented form, when
   * the caller gives none.
   */
  static DEFAULT_INDENT = Fval1Writer.DEFAULT_INDENT;

  /** @type {string} The format prefix, written only by a prefixed format. */
  static #PREFIX = 'fval1:';

  /**
   * Converts a value to text in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [format] The format name, one of {@link #FORMATS}.
   *   Default {@link #INDENTED}.
   * @param {number} [indent] The number of spaces per level of the indented
   *   form, a positive integer. Default
   *   {@link Fval1Stringifier.DEFAULT_INDENT}.
   * @returns {string} The text, with no trailing newline.
   * @throws {FlanRuntimeError} Thrown if the value has a tag outside its
   *   syntax.
   */
  static stringify(value, format = Fval1Stringifier.INDENTED,
      indent = Fval1Stringifier.DEFAULT_INDENT) {
    const out = new TextSink();

    Fval1Stringifier.#write(value, format, out, indent);
    return out.text;
  }

  /**
   * Converts a value to spans in the given format. The spans' text, joined,
   * is the text {@link Fval1Stringifier.stringify} produces.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [format] The format name, one of {@link #FORMATS}.
   *   Default {@link #INDENTED}.
   * @param {number} [indent] The number of spaces per level of the indented
   *   form, a positive integer. Default
   *   {@link Fval1Stringifier.DEFAULT_INDENT}.
   * @returns {ReadonlyArray<Span>} The spans.
   * @throws {FlanRuntimeError} Thrown if the value has a tag outside its
   *   syntax.
   */
  static spans(value, format = Fval1Stringifier.INDENTED,
      indent = Fval1Stringifier.DEFAULT_INDENT) {
    const out = new SpanSink();

    Fval1Stringifier.#write(value, format, out, indent);
    return out.spans;
  }

  /**
   * Writes a value in the given format into a sink: what
   * {@link Fval1Stringifier.stringify} and {@link Fval1Stringifier.spans} make,
   * written to the sink as it is made, with no trailing newline. With a sink
   * that passes its text on (`TextPassSink`, `AnsiPassSink`), the text goes
   * out as it is made, and a value that cannot be written has had the text
   * before the point of failure written.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} format The format name, one of {@link #FORMATS}.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} [indent] The number of spaces per level of the indented
   *   form, a positive integer. Default
   *   {@link Fval1Stringifier.DEFAULT_INDENT}.
   * @throws {FlanRuntimeError} Thrown if the value has a tag outside its
   *   syntax, or nests too deep.
   */
  static write(value, format, out,
      indent = Fval1Stringifier.DEFAULT_INDENT) {
    if (typeof out?.emit !== 'function') {
      throw FlanArgError.mustBe('out', 'IntfOutputSink');
    }

    Fval1Stringifier.#write(value, format, out, indent);
  }

  /**
   * Writes a value in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} format The format name, one of {@link #FORMATS}.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} indent The number of spaces per level of the indented
   *   form.
   * @throws {FlanArgError} Thrown if the format is not one of
   *   {@link #FORMATS}, after checking that the value is one, as the writer
   *   does for every format.
   */
  static #write(value, format, out, indent) {
    switch (format) {
      case Fval1Stringifier.COMPACT: {
        new Fval1Writer(out).writeCompact(value);
        return;
      }

      case Fval1Stringifier.INDENTED: {
        new Fval1Writer(out).writeIndented(value, indent);
        return;
      }

      case Fval1Stringifier.COMPACT_PREFIXED: {
        out.emit(SpanKind.PREFIX, Fval1Stringifier.#PREFIX);
        new Fval1Writer(out).writeCompact(value);
        return;
      }

      case Fval1Stringifier.INDENTED_PREFIXED: {
        out.emit(SpanKind.PREFIX, Fval1Stringifier.#PREFIX);
        out.emit(SpanKind.WHITESPACE, ' ');
        new Fval1Writer(out).writeIndented(value, indent);
        return;
      }
    }

    BaseFabricValue.mustBeValue(value);
    throw FlanArgError.unknownFormat(format);
  }

  static {
    Object.freeze(this);
  }
}
