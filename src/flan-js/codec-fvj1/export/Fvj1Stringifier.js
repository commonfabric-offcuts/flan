import { BaseFabricValue } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { IntfOutputSink, Span, SpanSink, TextSink } from '@this/output';

import { Fvj1Writer } from '#p/Fvj1Writer';

/**
 * Converter from values to the FVJ1 encoding in its canonical form, per the
 * manual's `fvj1.md`: `fvj1:` followed by compact JSON with keys in code
 * point order. The text comes either plain
 * ({@link Fvj1Stringifier.stringify}) or as a sequence of spans
 * ({@link Fvj1Stringifier.spans}), each a piece of text with its kind, which
 * a renderer may style; or it goes into a sink the caller gives
 * ({@link Fvj1Stringifier.write}), such as one that passes it on as it is
 * made. Each encodes with the private `Fvj1Writer`, which writes to an
 * `IntfOutputSink`; they differ only in the sink they give it, so the plain
 * path builds no spans at all.
 *
 * A value nested deeper than FVJ1 is read (`FormatLimits.MAX_DEPTH` levels,
 * counted as the reader counts them: each array, record, pickle, and message
 * a level, and an escape or a standard type's state none, a message's
 * arguments being an array and a record within it) is a runtime error, so
 * that what is written reads back.
 */
export class Fvj1Stringifier {
  //
  // Static members
  //

  /**
   * Converts a value to its FVJ1 encoding.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The encoded text, with no trailing newline.
   * @throws {FlanRuntimeError} Thrown if the value cannot be encoded: a
   *   pickle whose tag the format cannot carry.
   */
  static stringify(value) {
    const out = new TextSink();

    new Fvj1Writer(out).write(value);
    return out.text;
  }

  /**
   * Converts a value to the spans of its FVJ1 encoding. The spans' text,
   * joined, is the text {@link Fvj1Stringifier.stringify} produces.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {ReadonlyArray<Span>} The spans.
   * @throws {FlanRuntimeError} Thrown if the value cannot be encoded.
   */
  static spans(value) {
    const out = new SpanSink();

    new Fvj1Writer(out).write(value);
    return out.spans;
  }

  /**
   * Writes a value's FVJ1 encoding into a sink: what
   * {@link Fvj1Stringifier.stringify} and {@link Fvj1Stringifier.spans} make,
   * written to the sink as it is made, with no trailing newline. With a sink
   * that passes its text on (`TextPassSink`, `AnsiPassSink`), the text goes
   * out as it is made, and a value that cannot be encoded has had the text
   * before the point of failure written.
   *
   * @param {BaseFabricValue} value The value.
   * @param {IntfOutputSink} out Where to write.
   * @throws {FlanRuntimeError} Thrown if the value cannot be encoded.
   */
  static write(value, out) {
    if (typeof out?.emit !== 'function') {
      throw FlanArgError.mustBe('out', 'IntfOutputSink');
    }

    new Fvj1Writer(out).write(value);
  }

  static {
    Object.freeze(this);
  }
}
