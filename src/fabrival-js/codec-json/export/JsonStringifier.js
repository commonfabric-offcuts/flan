import { BaseFabricValue, Hole } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { Span, SpanKind } from '@this/output';

import { JsonText } from '#x/JsonText';

/**
 * Converter from values to JSON text, as the manual's `json.md` specifies:
 * by default an indented form in the vein of the value syntax's simple
 * indented form (two-space indentation, one element or member per line, an
 * opening bracket on the line that introduces it, a closing bracket on a line
 * of its own, and an empty array or object on one line), or else the compact
 * form, with no whitespace at all. JSON and JSONC are written
 * identically (a writer has no comments to write), so this is the one writer
 * for both. The text comes as a sequence of spans
 * ({@link JsonStringifier.spans}), each a piece of text with its kind, which
 * a renderer may style; {@link JsonStringifier.stringify} is the spans' text
 * joined.
 *
 * Only `null`, booleans, strings, finite floats, records, and hole-free
 * arrays have a JSON form. Anything else, an `integer` included, is a
 * runtime error: JSON has one kind of number, and it is the float, so a
 * conversion would hide the type. Death before confusion!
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

  /** @type {Span} The span for a comma. */
  static #COMMA = new Span(SpanKind.PUNCTUATION, ',');

  /** @type {Span} The span for a colon. */
  static #COLON = new Span(SpanKind.PUNCTUATION, ':');

  /** @type {Span} The span for one space. */
  static #SPACE = new Span(SpanKind.WHITESPACE, ' ');

  /** @type {Span} A newline, which is always a span of its own. */
  static #NEWLINE = new Span(SpanKind.WHITESPACE, '\n');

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
    return Span.textOf(JsonStringifier.spans(value, form));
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
    BaseFabricValue.mustBeValue(value);

    switch (form) {
      case JsonStringifier.SIMPLE_INDENTED: {
        return Object.freeze(JsonStringifier.#indented(value, 0));
      }

      case JsonStringifier.COMPACT: {
        return Object.freeze(JsonStringifier.#compact(value));
      }
    }

    throw FabrivalArgumentError.unknownFormat(form);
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
   * Converts a value to spans in compact form: no whitespace anywhere.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Array<Span>} The spans.
   */
  static #compact(value) {
    const type = value.typeName;

    JsonStringifier.#refuseRuntimeValue(value);

    switch (type) {
      case 'null':
      case 'boolean':
      case 'string':
      case 'float': {
        return JsonStringifier.#indented(value, 0);
      }

      case 'array': {
        const items = value.elements.map((e) => {
          if (e instanceof Hole) {
            throw FabrivalRuntimeError.jsonCannotWriteHoles();
          }
          return JsonStringifier.#compact(e);
        });
        return JsonStringifier.#joined(items, '[', ']');
      }

      case 'record': {
        const members = [...value.entries()].map(([key, v]) => [
          new Span(SpanKind.KEY, JsonText.stringText(key)),
          JsonStringifier.#COLON,
          ...JsonStringifier.#compact(v)
        ]);
        return JsonStringifier.#joined(members, '{', '}');
      }
    }

    // Every other type: no JSON form, no conversion. Death before confusion!
    throw FabrivalRuntimeError.jsonCannotWriteType(type);
  }

  /**
   * Lays out already-converted items as a bracketed, comma-separated
   * sequence with no whitespace.
   *
   * @param {Array<Array<Span>>} items The items.
   * @param {string} open The opening bracket.
   * @param {string} close The closing bracket.
   * @returns {Array<Span>} The spans.
   */
  static #joined(items, open, close) {
    const d      = (text) => new Span(SpanKind.DELIMITER, text);
    const result = [d(open)];

    for (const [i, item] of items.entries()) {
      if (i !== 0) {
        result.push(JsonStringifier.#COMMA);
      }
      result.push(...item);
    }

    result.push(d(close));
    return result;
  }

  /**
   * Refuses a runtime value (the runtime library's `globals`), which JSON
   * has no form for; the message names it as what it is rather than as an
   * instance. Death before confusion!
   *
   * @param {BaseFabricValue} value The value.
   */
  static #refuseRuntimeValue(value) {
    const name = value.runtimeName;

    if (name !== null) {
      throw FabrivalRuntimeError.cannotWriteRuntimeValue(name, 'JSON');
    }
  }

  /**
   * Converts a value to spans at the given nesting level. The first line of
   * the result carries no indentation (the caller places it); subsequent
   * lines are indented relative to `level`.
   *
   * @param {BaseFabricValue} value The value.
   * @param {number} level The nesting level.
   * @returns {Array<Span>} The spans.
   */
  static #indented(value, level) {
    const type = value.typeName;

    JsonStringifier.#refuseRuntimeValue(value);

    switch (type) {
      case 'null': {
        return [new Span(SpanKind.NULL, 'null')];
      }

      case 'boolean': {
        return [new Span(SpanKind.BOOLEAN, value.value ? 'true' : 'false')];
      }

      case 'string': {
        return [new Span(SpanKind.STRING, JsonText.stringText(value.value))];
      }

      case 'float': {
        return [JsonStringifier.#floatSpan(value.value)];
      }

      case 'array': {
        const items = value.elements.map((e) => {
          if (e instanceof Hole) {
            throw FabrivalRuntimeError.jsonCannotWriteHoles();
          }
          return JsonStringifier.#indented(e, level + 1);
        });
        return JsonStringifier.#multiline(items, '[', ']', level);
      }

      case 'record': {
        const members = [...value.entries()].map(([key, v]) => [
          new Span(SpanKind.KEY, JsonText.stringText(key)),
          JsonStringifier.#COLON,
          JsonStringifier.#SPACE,
          ...JsonStringifier.#indented(v, level + 1)
        ]);
        return JsonStringifier.#multiline(members, '{', '}', level);
      }
    }

    // Every other type: no JSON form, no conversion. Death before confusion!
    throw FabrivalRuntimeError.jsonCannotWriteType(type);
  }

  /**
   * Makes the span for a float, which must be finite: JSON has no NaN and no
   * infinities, and neither is converted to anything.
   *
   * @param {number} value The float.
   * @returns {Span} The span.
   */
  static #floatSpan(value) {
    if (Number.isNaN(value)) {
      throw FabrivalRuntimeError.jsonCannotWriteFloat('nan');
    } else if (value === Infinity) {
      throw FabrivalRuntimeError.jsonCannotWriteFloat('infinity');
    } else if (value === -Infinity) {
      throw FabrivalRuntimeError.jsonCannotWriteFloat('-infinity');
    }

    return new Span(SpanKind.FLOAT, JsonText.floatText(value));
  }

  /**
   * Lays out already-converted items as a bracketed, multi-line sequence:
   * each on its own line one level in, the closing bracket on its own line
   * at the given level; or both brackets alone when there are no items.
   *
   * @param {Array<Array<Span>>} items The items.
   * @param {string} open The opening bracket.
   * @param {string} close The closing bracket.
   * @param {number} level The nesting level of the brackets.
   * @returns {Array<Span>} The spans.
   */
  static #multiline(items, open, close, level) {
    const d = (text) => new Span(SpanKind.DELIMITER, text);

    if (items.length === 0) {
      return [d(open), d(close)];
    }

    const result = [d(open)];

    for (const [i, item] of items.entries()) {
      if (i !== 0) {
        result.push(JsonStringifier.#COMMA);
      }
      result.push(...JsonStringifier.#newline(level + 1), ...item);
    }

    result.push(...JsonStringifier.#newline(level), d(close));
    return result;
  }

  /**
   * Makes the spans that start a new line at the given level: a newline,
   * then the indentation if there is any.
   *
   * @param {number} level The nesting level.
   * @returns {Array<Span>} The spans.
   */
  static #newline(level) {
    return (level === 0)
      ? [JsonStringifier.#NEWLINE]
      : [
        JsonStringifier.#NEWLINE,
        new Span(SpanKind.INDENT, JsonStringifier.#INDENT.repeat(level))
      ];
  }

  static {
    Object.freeze(this);
  }
}
