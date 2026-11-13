import { BaseFabricValue } from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';
import { Span, SpanSink, TextSink } from '@this/output';

import { Fvj1Writer } from '#p/Fvj1Writer';

/**
 * Converter from values to the FVJ1 encoding in its canonical form, per the
 * manual's `fvj1.md`: `fvj1:` followed by compact JSON with keys in code
 * point order. The text comes either plain
 * ({@link Fvj1Stringifier.stringify}) or as a sequence of spans
 * ({@link Fvj1Stringifier.spans}), each a piece of text with its kind, which
 * a renderer may style. Both encode with the private `Fvj1Writer`, which
 * writes to an `IntfOutputSink`; the two differ only in the sink they give it,
 * so the plain path builds no spans at all.
 *
 * A value nested deeper than FVJ1 is read (`FormatLimits.MAX_DEPTH` levels,
 * counted as the reader counts them: each array, record, and instance a level,
 * and an escape or a standard type's state none) is a runtime error, so that
 * what is written reads back.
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
   * @throws {FabrivalRuntimeError} Thrown if the value cannot be encoded: an
   *   instance whose tag the format cannot carry.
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
   * @throws {FabrivalRuntimeError} Thrown if the value cannot be encoded.
   */
  static spans(value) {
    const out = new SpanSink();

    new Fvj1Writer(out).write(value);
    return out.spans;
  }

  static {
    Object.freeze(this);
  }
}
