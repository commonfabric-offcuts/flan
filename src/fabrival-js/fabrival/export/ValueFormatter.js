import { Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Stringifier } from '@this/codec-fvj1';
import { JsonStringifier } from '@this/codec-json';
import { PrintFormat } from '@this/data-model';
import { DebugStringifier } from '@this/debug';
import { Span, SpanKind } from '@this/output';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/output').IntfOutputSink} IntfOutputSink */
/**
 * @typedef {{ format: string, indented: boolean, prefixed: boolean }}
 * TypeFormat What says how a value is written: a `PrintFormat`, or anything
 * with its three properties.
 */

/**
 * Writing of a value in any of the formats there are, by a format given as
 * data (a `PrintFormat`): the one place that goes from a format's name, its
 * layout, and its prefix to the stringifier which writes it. It makes the
 * text whole, the spans whole (for styled output), or writes into a sink.
 * The prefix is part of each value's text: `fval1:` before an FVAL1 value,
 * and the JSONC prefix on a line of its own before a `jsonc` value (only
 * `jsonc` takes one of the two JSON formats).
 */
export class ValueFormatter {
  //
  // Static members
  //

  /**
   * Converts a value to spans in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {TypeFormat} format The format.
   * @returns {ReadonlyArray<Span>} The spans.
   */
  static spansOf(value, format) {
    const { indented, prefixed } = format;

    switch (format.format) {
      case PrintFormat.FVJ1: {
        return Fvj1Stringifier.spans(value);
      }

      case PrintFormat.JSON:
      case PrintFormat.JSONC: {
        const spans = JsonStringifier.spans(value,
          indented ? JsonStringifier.SIMPLE_INDENTED : JsonStringifier.COMPACT);

        return prefixed
          ? Object.freeze([
            ...JsonStringifier.jsoncPrefixSpans(),
            new Span(SpanKind.WHITESPACE, '\n'),
            ...spans
          ])
          : spans;
      }

      case PrintFormat.DEBUG: {
        return DebugStringifier.spans(value, indented
          ? Fval1Stringifier.SIMPLE_INDENTED
          : Fval1Stringifier.COMPACT);
      }

      default: {
        return Fval1Stringifier.spans(
          value, ValueFormatter.#fvalFormatName(indented, prefixed));
      }
    }
  }

  /**
   * Converts a value to plain text in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {TypeFormat} format The format.
   * @returns {string} The text.
   */
  static textOf(value, format) {
    const { indented, prefixed } = format;

    switch (format.format) {
      case PrintFormat.FVJ1: {
        return Fvj1Stringifier.stringify(value);
      }

      case PrintFormat.JSON:
      case PrintFormat.JSONC: {
        const text = JsonStringifier.stringify(value,
          indented ? JsonStringifier.SIMPLE_INDENTED : JsonStringifier.COMPACT);

        return prefixed ? `${JsonStringifier.JSONC_PREFIX}\n${text}` : text;
      }

      case PrintFormat.DEBUG: {
        return DebugStringifier.stringify(value, indented
          ? Fval1Stringifier.SIMPLE_INDENTED
          : Fval1Stringifier.COMPACT);
      }

      default: {
        return Fval1Stringifier.stringify(
          value, ValueFormatter.#fvalFormatName(indented, prefixed));
      }
    }
  }

  /**
   * Writes a value into a sink, in the given format.
   *
   * @param {IntfOutputSink} out Where to write.
   * @param {BaseFabricValue} value The value.
   * @param {TypeFormat} format The format.
   */
  static writeTo(out, value, format) {
    const { indented, prefixed } = format;

    switch (format.format) {
      case PrintFormat.FVJ1: {
        Fvj1Stringifier.write(value, out);
        return;
      }

      case PrintFormat.JSON:
      case PrintFormat.JSONC: {
        if (prefixed) {
          for (const span of JsonStringifier.jsoncPrefixSpans()) {
            out.emit(span.kind, span.text);
          }
          out.newline('');
        }

        JsonStringifier.write(value,
          indented ? JsonStringifier.SIMPLE_INDENTED : JsonStringifier.COMPACT,
          out);
        return;
      }

      case PrintFormat.DEBUG: {
        DebugStringifier.write(value, indented
          ? Fval1Stringifier.SIMPLE_INDENTED
          : Fval1Stringifier.COMPACT, out);
        return;
      }

      default: {
        Fval1Stringifier.write(
          value, ValueFormatter.#fvalFormatName(indented, prefixed), out);
      }
    }
  }

  /**
   * Gets the `Fval1Stringifier` format name for an FVAL1 format.
   *
   * @param {boolean} indented Whether to write the indented form.
   * @param {boolean} prefixed Whether to write the `fval1:` prefix.
   * @returns {string} The format name.
   */
  static #fvalFormatName(indented, prefixed) {
    if (indented) {
      return prefixed
        ? Fval1Stringifier.SIMPLE_INDENTED_PREFIXED
        : Fval1Stringifier.SIMPLE_INDENTED;
    } else {
      return prefixed
        ? Fval1Stringifier.COMPACT_PREFIXED
        : Fval1Stringifier.COMPACT;
    }
  }

  static {
    Object.freeze(this);
  }
}
