import { BaseFabricValue } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { IntfOutputSink, Span, SpanKind, SpanSink, TextSink } from '@this/output';

import { JsonWriter } from '#p/JsonWriter';

/**
 * Converter from values to JSON text, as the manual's `json.md` specifies:
 * by default an indented form in the vein of the value syntax's simple
 * indented form (two-space indentation, one element or member per line, an
 * opening bracket on the line that introduces it, a closing bracket on a line
 * of its own, and an empty array or object on one line), or else the compact
 * form, with no whitespace at all. JSON and JSONC are written
 * identically (a writer has no comments to write), so this is the one writer
 * for both. The text comes either plain ({@link JsonStringifier.stringify})
 * or as a sequence of spans ({@link JsonStringifier.spans}), each a piece of
 * text with its kind, which a renderer may style; or it goes into a sink the
 * caller gives ({@link JsonStringifier.write}), such as one that passes it on
 * as it is made. Each lays the value out with the private `JsonWriter`, which
 * writes to an {@link IntfOutputSink}; they differ only in the sink they give
 * it, so the plain path builds no spans at all.
 *
 * Only `null`, booleans, strings, finite floats, records, and hole-free
 * arrays have a JSON form. Anything else, an `int` included, is a
 * runtime error: JSON has one kind of number, and it is the float, so a
 * conversion would hide the type. Death before confusion!
 *
 * A value nested deeper than JSON is read (`FormatLimits.MAX_DEPTH` levels,
 * each array and object a level) is a runtime error, so that what is written
 * reads back.
 */
export class JsonStringifier {
  //
  // Static members
  //

  /** @type {string} Form name: the indented form. */
  static INDENTED = 'indented';

  /** @type {string} Form name: the compact form, with no whitespace at all. */
  static COMPACT = 'compact';

  /** @type {ReadonlyArray<string>} The form names. */
  static FORMS = Object.freeze([
    JsonStringifier.INDENTED, JsonStringifier.COMPACT
  ]);

  /**
   * @type {string} The JSONC prefix: the comment which goes on a line of its
   * own before each `jsonc` value written with the prefix, a widely used
   * convention for marking text as JSONC (an Emacs-style `-*-` mode line in
   * a `//` comment), and one of the mode lines jsonc.org's draft gives.
   */
  static JSONC_PREFIX = '// -*- jsonc -*-';

  /**
   * @type {number} The number of spaces per level of the indented form, when
   * the caller gives none.
   */
  static DEFAULT_INDENT = JsonWriter.DEFAULT_INDENT;

  /**
   * Converts a value to JSON text.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [form] The form, one of {@link #FORMS}. Default
   *   {@link #INDENTED}.
   * @param {number} [indent] The number of spaces per level of the indented
   *   form, a positive integer. Default
   *   {@link JsonStringifier.DEFAULT_INDENT}.
   * @returns {string} The text, with no trailing newline.
   * @throws {FlanRuntimeError} Thrown if the value has no JSON form.
   */
  static stringify(value, form = JsonStringifier.INDENTED,
      indent = JsonStringifier.DEFAULT_INDENT) {
    const out = new TextSink();

    JsonStringifier.#write(value, form, out, indent);
    return out.text;
  }

  /**
   * Converts a value to the spans of its JSON text. The spans' text, joined,
   * is the text {@link JsonStringifier.stringify} produces.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [form] The form, one of {@link #FORMS}. Default
   *   {@link #INDENTED}.
   * @param {number} [indent] The number of spaces per level of the indented
   *   form, a positive integer. Default
   *   {@link JsonStringifier.DEFAULT_INDENT}.
   * @returns {ReadonlyArray<Span>} The spans.
   * @throws {FlanRuntimeError} Thrown if the value has no JSON form.
   */
  static spans(value, form = JsonStringifier.INDENTED,
      indent = JsonStringifier.DEFAULT_INDENT) {
    const out = new SpanSink();

    JsonStringifier.#write(value, form, out, indent);
    return out.spans;
  }

  /**
   * Gets the spans of the JSONC prefix, {@link #JSONC_PREFIX}, as one
   * `prefix` span (so it colors as the `fval1:` prefix does), without the
   * newline which follows it.
   *
   * @returns {ReadonlyArray<Span>} The spans.
   */
  static jsoncPrefixSpans() {
    return Object.freeze(
      [new Span(SpanKind.PREFIX, JsonStringifier.JSONC_PREFIX)]);
  }

  /**
   * Writes a value's JSON text in the given form into a sink: what
   * {@link JsonStringifier.stringify} and {@link JsonStringifier.spans} make,
   * written to the sink as it is made, with no trailing newline. With a sink
   * that passes its text on (`TextPassSink`, `AnsiPassSink`), the text goes
   * out as it is made, and a value that has no JSON form has had the text
   * before the point of failure written.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} form The form, one of {@link #FORMS}.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} [indent] The number of spaces per level of the indented
   *   form, a positive integer. Default
   *   {@link JsonStringifier.DEFAULT_INDENT}.
   * @throws {FlanRuntimeError} Thrown if the value has no JSON form.
   */
  static write(value, form, out,
      indent = JsonStringifier.DEFAULT_INDENT) {
    if (typeof out?.emit !== 'function') {
      throw FlanArgError.mustBe('out', 'IntfOutputSink');
    }

    JsonStringifier.#write(value, form, out, indent);
  }

  /**
   * Writes a value in the given form.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} form The form, one of {@link #FORMS}.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} indent The number of spaces per level of the indented
   *   form.
   * @throws {FlanRuntimeError} Thrown if the value has no JSON form.
   */
  static #write(value, form, out, indent) {
    BaseFabricValue.mustBeValue(value);

    switch (form) {
      case JsonStringifier.INDENTED: {
        new JsonWriter(out).writeIndented(value, indent);
        return;
      }

      case JsonStringifier.COMPACT: {
        new JsonWriter(out).writeCompact(value);
        return;
      }
    }

    throw FlanArgError.unknownFormat(form);
  }

  static {
    Object.freeze(this);
  }
}
