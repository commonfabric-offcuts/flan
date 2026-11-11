import { BaseFabricValue, FabricArray } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { IntfOutputSink, Span, SpanKind, SpanSink, TextSink } from '@this/output';
import { FormatLimits } from '@this/util';

import { JsonText } from '#x/JsonText';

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
 * text with its kind, which a renderer may style. Both lay the value out with
 * the same code, which writes to an {@link IntfOutputSink}; the two differ
 * only in the sink they pass it, so the plain path builds no spans at all.
 *
 * Only `null`, booleans, strings, finite floats, records, and hole-free
 * arrays have a JSON form. Anything else, an `integer` included, is a
 * runtime error: JSON has one kind of number, and it is the float, so a
 * conversion would hide the type. Death before confusion!
 *
 * A value nested deeper than JSON is read (`FormatLimits.MAX_DEPTH` levels,
 * each array and object a level) is refused, so that what is written reads
 * back: the depth is counted down as the layout descends, and the container
 * that would pass the limit is refused before any of its text is written.
 * The layout is recursive, so a value within the limit is written with the
 * engine's call stack.
 */
export class JsonStringifier {
  //
  // Static members
  //

  /** @type {string} Form name: the indented form. */
  static SIMPLE_INDENTED = 'simple-indented';

  /** @type {string} Form name: the compact form, with no whitespace at all. */
  static COMPACT = 'compact';

  /** @type {ReadonlyArray<string>} The form names. */
  static FORMS = Object.freeze([
    JsonStringifier.SIMPLE_INDENTED, JsonStringifier.COMPACT
  ]);

  /**
   * @type {string} The mode-line comment which `--write-format=jsonc:prefixed`
   * puts on the first line of its output, a widely used convention for
   * marking a file as JSONC (an Emacs-style `-*-` mode line in a `//`
   * comment).
   */
  static JSONC_MODE_LINE = '// -*- jsonc -*-';

  /** @type {string} One level of indentation. */
  static #INDENT = '  ';

  /**
   * Converts a value to JSON text.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [form] The form, one of {@link #FORMS}. Default
   *   {@link #SIMPLE_INDENTED}.
   * @returns {string} The text, with no trailing newline.
   * @throws {FabrivalRuntimeError} Thrown if the value has no JSON form.
   */
  static stringify(value, form = JsonStringifier.SIMPLE_INDENTED) {
    const out = new TextSink();

    JsonStringifier.#write(value, form, out);
    return out.text;
  }

  /**
   * Converts a value to the spans of its JSON text. The spans' text, joined,
   * is the text {@link JsonStringifier.stringify} produces.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [form] The form, one of {@link #FORMS}. Default
   *   {@link #SIMPLE_INDENTED}.
   * @returns {ReadonlyArray<Span>} The spans.
   * @throws {FabrivalRuntimeError} Thrown if the value has no JSON form.
   */
  static spans(value, form = JsonStringifier.SIMPLE_INDENTED) {
    const out = new SpanSink();

    JsonStringifier.#write(value, form, out);
    return out.spans;
  }

  /**
   * Gets the spans of the JSONC mode line, {@link #JSONC_MODE_LINE}, as one
   * `prefix` span (so it colors as the `fval1:` prefix does), without a
   * newline.
   *
   * @returns {ReadonlyArray<Span>} The spans.
   */
  static modeLineSpans() {
    return Object.freeze(
      [new Span(SpanKind.PREFIX, JsonStringifier.JSONC_MODE_LINE)]);
  }

  /**
   * Writes a value with no structure of its own, which is the same in both
   * forms.
   *
   * @param {BaseFabricValue} value The value.
   * @param {IntfOutputSink} out Where to write.
   * @throws {FabrivalRuntimeError} Thrown if the value has no JSON form.
   */
  static #atom(value, out) {
    const type = value.typeName;

    switch (type) {
      case 'null': {
        out.emit(SpanKind.NULL, 'null');
        return;
      }

      case 'boolean': {
        out.emit(SpanKind.BOOLEAN, value.value ? 'true' : 'false');
        return;
      }

      case 'string': {
        out.emit(SpanKind.STRING, JsonText.stringText(value.value));
        return;
      }

      case 'float': {
        out.emit(SpanKind.FLOAT, JsonStringifier.#floatText(value.value));
        return;
      }
    }

    // Every other type: no JSON form, no conversion. Death before confusion!
    throw FabrivalRuntimeError.jsonCannotWriteType(type);
  }

  /**
   * Writes a value in compact form: no whitespace anywhere.
   *
   * @param {BaseFabricValue} value The value.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} levels How many more levels of nesting may open here.
   */
  static #compact(value, out, levels) {
    switch (value.typeName) {
      case 'array': {
        JsonStringifier.#checkLevels(levels);

        const items = value.items();
        out.emit(SpanKind.DELIMITER, '[');
        while (items.next()) {
          if (items.index !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          JsonStringifier.#compact(
            JsonStringifier.#elementOf(items), out, levels - 1);
        }
        out.emit(SpanKind.DELIMITER, ']');
        return;
      }

      case 'record': {
        JsonStringifier.#checkLevels(levels);

        const keys = value.sortedKeys;
        out.emit(SpanKind.DELIMITER, '{');
        for (let i = 0; i < keys.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.emit(SpanKind.KEY, JsonText.stringText(keys[i]));
          out.emit(SpanKind.PUNCTUATION, ':');
          JsonStringifier.#compact(value.getOrNull(keys[i]), out, levels - 1);
        }
        out.emit(SpanKind.DELIMITER, '}');
        return;
      }

      default: {
        JsonStringifier.#atom(value, out);
        return;
      }
    }
  }

  /**
   * Checks that an array or object may open where the given number of levels
   * may still open, refusing it if none may.
   *
   * @param {number} levels How many more levels of nesting may open.
   * @throws {FabrivalRuntimeError} Thrown if none may.
   */
  static #checkLevels(levels) {
    if (levels === 0) {
      throw FabrivalRuntimeError.cannotWriteTooDeep(FormatLimits.MAX_DEPTH);
    }
  }

  /**
   * Gets the element of an array's current item, which must not be a run of
   * holes: JSON has none.
   *
   * @param {InstanceType<typeof FabricArray.ItemCursor>} items The array's
   *   items, at the one to write.
   * @returns {BaseFabricValue} The element.
   * @throws {FabrivalRuntimeError} Thrown if the item is a run of holes.
   */
  static #elementOf(items) {
    const element = items.element;

    if (element === null) {
      throw FabrivalRuntimeError.jsonCannotWriteHoles();
    }

    return element;
  }

  /**
   * Spells a float, which must be finite: JSON has no NaN and no
   * infinities, and neither is converted to anything.
   *
   * @param {number} value The float.
   * @returns {string} The text.
   * @throws {FabrivalRuntimeError} Thrown if the float is not finite.
   */
  static #floatText(value) {
    if (!Number.isFinite(value)) {
      // Off the hot path: which one it is matters only to the message.
      if (Number.isNaN(value)) {
        throw FabrivalRuntimeError.jsonCannotWriteFloat('nan');
      }
      throw FabrivalRuntimeError.jsonCannotWriteFloat(
        (value > 0) ? 'infinity' : '-infinity');
    }

    return JsonText.floatText(value);
  }

  /**
   * Writes a value in the indented form, at the given indentation. The first
   * line written carries no indentation (the caller places it); subsequent
   * lines are indented relative to `indent`. A non-empty array or object has
   * each element or member on its own line one level in, and its closing
   * bracket on a line of its own; an empty one is both brackets alone.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} indent The indentation of the value's nesting level.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} levels How many more levels of nesting may open here.
   */
  static #indented(value, indent, out, levels) {
    switch (value.typeName) {
      case 'array': {
        JsonStringifier.#checkLevels(levels);

        const items = value.items();
        const inner = indent + JsonStringifier.#INDENT;
        out.emit(SpanKind.DELIMITER, '[');
        while (items.next()) {
          if (items.index !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.newline(inner);
          JsonStringifier.#indented(
            JsonStringifier.#elementOf(items), inner, out, levels - 1);
        }
        if (items.index !== 0) {
          out.newline(indent);
        }
        out.emit(SpanKind.DELIMITER, ']');
        return;
      }

      case 'record': {
        JsonStringifier.#checkLevels(levels);

        const keys  = value.sortedKeys;
        const inner = indent + JsonStringifier.#INDENT;
        out.emit(SpanKind.DELIMITER, '{');
        for (let i = 0; i < keys.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.newline(inner);
          out.emit(SpanKind.KEY, JsonText.stringText(keys[i]));
          out.emit(SpanKind.PUNCTUATION, ':');
          out.emit(SpanKind.WHITESPACE, ' ');
          JsonStringifier.#indented(
            value.getOrNull(keys[i]), inner, out, levels - 1);
        }
        if (keys.length !== 0) {
          out.newline(indent);
        }
        out.emit(SpanKind.DELIMITER, '}');
        return;
      }

      default: {
        JsonStringifier.#atom(value, out);
        return;
      }
    }
  }

  /**
   * Writes a value in the given form.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} form The form, one of {@link #FORMS}.
   * @param {IntfOutputSink} out Where to write.
   * @throws {FabrivalRuntimeError} Thrown if the value has no JSON form.
   */
  static #write(value, form, out) {
    BaseFabricValue.mustBeValue(value);

    switch (form) {
      case JsonStringifier.SIMPLE_INDENTED: {
        JsonStringifier.#indented(value, '', out, FormatLimits.MAX_DEPTH);
        return;
      }

      case JsonStringifier.COMPACT: {
        JsonStringifier.#compact(value, out, FormatLimits.MAX_DEPTH);
        return;
      }
    }

    throw FabrivalArgumentError.unknownFormat(form);
  }

  static {
    Object.freeze(this);
  }
}
