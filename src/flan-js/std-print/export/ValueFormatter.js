import { DebugStringifier } from '@this/codec-debug';
import { Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Stringifier } from '@this/codec-fvj1';
import { JsonStringifier } from '@this/codec-json';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { Span, SpanKind } from '@this/output';
import { AnsiRenderer, Palette } from '@this/std-tty';

import { PrintFormat } from '#x/PrintFormat';

/** @typedef {import('@this/codec-fval1').CutLimits} CutLimits */
/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/PrintTextStyle').PrintTextStyle} PrintTextStyle */
/** @typedef {import('@this/output').IntfOutputSink} IntfOutputSink */
/**
 * @typedef {{ format: string, indented: boolean, prefixed: boolean,
 *   indent?: number, showsState?: boolean, limits?: CutLimits }} TypeFormat
 * What says how a value is written: a `PrintFormat`, or anything with its
 * properties; with no `indent`, the indented layout has
 * `PrintFormat.DEFAULT_INDENT` spaces per level, and with no `limits`, the
 * `debug` format has its default ones.
 */

/**
 * Writing of a value in any of the formats there are, by a format given as
 * data (a `PrintFormat`): the one place that goes from a format's name, its
 * layout, and its prefix to the stringifier which writes it. It makes the
 * text whole, the spans whole (for styled output), or writes into a sink.
 * The prefix is part of each value's text: `fval1:` before an FVAL1 value,
 * and the JSONC prefix on a line of its own before a `jsonc` value (only
 * `jsonc` takes one of the two JSON formats).
 *
 * It is also where a `PrintFormat`'s style (a `PrintStyle`, which a data
 * format's `write()` makes from its style keyword arguments) becomes a
 * renderer: {@link ValueFormatter.rendererFor} checks the style's palette
 * and the format's width, which `PrintFormat` leaves to it. `ValuePrinter`
 * holds a format's renderer and prints values by it, which is what a
 * stream's print sink does for a printed value.
 */
export class ValueFormatter {
  //
  // Static members
  //

  /**
   * @type {Palette} A palette with no entries, for laying text out with
   * nothing styled.
   */
  static #NO_PALETTE = new Palette([]);

  /**
   * Converts a string to the text which a stream's `printStr()` writes for
   * it: the string itself with no style, and otherwise the string as one
   * span of the style, rendered by the renderer's own
   * rules (at no width limit, so nothing is wrapped or padded): each line's
   * text begins with the style's sequence and ends reset, and a newline is
   * written bare. A style which gives no property a value writes the string
   * as it is.
   *
   * @param {string} text The string.
   * @param {?PrintTextStyle} style The style, or `null` for plain text.
   * @returns {string} The text.
   * @throws {FlanRuntimeError} Thrown if the style record is not
   *   well-formed.
   */
  static printedStringOf(text, style) {
    if (style === null) {
      return text;
    }

    let spanStyle;

    try {
      spanStyle = Palette.styleFromValue(style.style);
    } catch (e) {
      if (e instanceof FlanArgError) {
        throw FlanRuntimeError.optionNotWellFormed(
          'style', 'a style record', e.message, 'print');
      }
      throw e;
    }

    if (spanStyle.isEmpty || (text === '')) {
      return text;
    }

    // One kind stands for the text, and the palette styles just that kind.
    const kind     = SpanKind.STRING;
    const renderer = new AnsiRenderer(
      new Palette([[kind.name, spanStyle]]),
      { width: AnsiRenderer.UNLIMITED_WIDTH });
    const spans    = [];

    for (const [index, line] of text.split('\n').entries()) {
      if (index !== 0) {
        spans.push(new Span(SpanKind.WHITESPACE, '\n'));
      }

      if (line !== '') {
        spans.push(new Span(kind, line));
      }
    }

    return renderer.render(spans);
  }

  /**
   * Makes the renderer for a format's style and width, or `null` if it has
   * neither, in which case its text is just its plain text. The renderer has
   * the style's palette, which is the whole of the palette (a kind it does
   * not name is not styled, and each color is written as given); for a
   * format with a
   * width and no style, the palette is empty, so that the text is laid out
   * and nothing is styled: no escape sequence is written, and neither a
   * right margin nor a border. Nothing is detected and nothing is supplied.
   *
   * @param {PrintFormat} format The format.
   * @returns {?AnsiRenderer} The renderer, or `null` for plain text which is
   *   not laid out.
   * @throws {FlanRuntimeError} Thrown if the palette record is not
   *   well-formed, if the width is not one a renderer takes, or if the palette
   *   names `border` and the width is no limit.
   */
  static rendererFor(format) {
    const { style, width } = format;

    /** @type {?Palette} */
    let palette = null;

    // The options are checked in key order, as their classes were.
    if (style !== null) {
      try {
        palette = Palette.fromValue(style.palette);
      } catch (e) {
        if (e instanceof FlanArgError) {
          throw FlanRuntimeError.optionNotWellFormed(
            'palette', 'a palette record', e.message, 'print');
        }
        throw e;
      }
    }

    if ((width !== AnsiRenderer.UNLIMITED_WIDTH)
        && !AnsiRenderer.isWidthInRange(width)) {
      throw FlanRuntimeError.optionWrongValue('width',
        `an integer from ${AnsiRenderer.MIN_WIDTH} through`
        + ` ${AnsiRenderer.MAX_WIDTH}, or \`@none\``,
        String(width), 'print');
    } else if (palette === null) {
      // An empty palette makes every span bare.
      return (width === AnsiRenderer.UNLIMITED_WIDTH)
        ? null
        : new AnsiRenderer(ValueFormatter.#NO_PALETTE, { width });
    }

    if ((width === AnsiRenderer.UNLIMITED_WIDTH)
        && palette.has(SpanKind.BORDER.name)) {
      throw FlanRuntimeError.printBorderNeedsWidth();
    }

    return new AnsiRenderer(palette, { width });
  }

  /**
   * Converts a value to spans in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {TypeFormat} format The format.
   * @returns {ReadonlyArray<Span>} The spans.
   */
  static spansOf(value, format) {
    const { indented, prefixed } = format;
    const indent = format.indent ?? PrintFormat.DEFAULT_INDENT;

    switch (format.format) {
      case PrintFormat.FVJ1: {
        return Fvj1Stringifier.spans(value);
      }

      case PrintFormat.JSON:
      case PrintFormat.JSONC: {
        const spans = JsonStringifier.spans(value,
          indented ? JsonStringifier.INDENTED : JsonStringifier.COMPACT,
          indent);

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
          ? Fval1Stringifier.INDENTED
          : Fval1Stringifier.COMPACT, indent, format.showsState ?? false,
        format.limits);
      }

      default: {
        return Fval1Stringifier.spans(
          value, ValueFormatter.#fvalFormatName(indented, prefixed), indent);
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
    const indent = format.indent ?? PrintFormat.DEFAULT_INDENT;

    switch (format.format) {
      case PrintFormat.FVJ1: {
        return Fvj1Stringifier.stringify(value);
      }

      case PrintFormat.JSON:
      case PrintFormat.JSONC: {
        const text = JsonStringifier.stringify(value,
          indented ? JsonStringifier.INDENTED : JsonStringifier.COMPACT,
          indent);

        return prefixed ? `${JsonStringifier.JSONC_PREFIX}\n${text}` : text;
      }

      case PrintFormat.DEBUG: {
        return DebugStringifier.stringify(value, indented
          ? Fval1Stringifier.INDENTED
          : Fval1Stringifier.COMPACT, indent, format.showsState ?? false,
        format.limits);
      }

      default: {
        return Fval1Stringifier.stringify(
          value, ValueFormatter.#fvalFormatName(indented, prefixed), indent);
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
    const indent = format.indent ?? PrintFormat.DEFAULT_INDENT;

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
          indented ? JsonStringifier.INDENTED : JsonStringifier.COMPACT,
          out, indent);
        return;
      }

      case PrintFormat.DEBUG: {
        DebugStringifier.write(value, indented
          ? Fval1Stringifier.INDENTED
          : Fval1Stringifier.COMPACT, out, indent, format.showsState ?? false,
        format.limits);
        return;
      }

      default: {
        Fval1Stringifier.write(value,
          ValueFormatter.#fvalFormatName(indented, prefixed), out, indent);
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
        ? Fval1Stringifier.INDENTED_PREFIXED
        : Fval1Stringifier.INDENTED;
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
