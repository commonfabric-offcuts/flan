import { FabricArray } from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';
import { IntfOutputSink, SpanKind } from '@this/output';
import { FormatLimits } from '@this/util';

import { JsonText } from '#x/JsonText';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * Writer of a value as JSON text, in the indented or the compact form, to an
 * {@link IntfOutputSink}, for `JsonStringifier`. The layout counts the depth
 * down as it descends, and throws at the container that would pass
 * `FormatLimits.MAX_DEPTH`, before writing any of its text; it is recursive,
 * so it writes a value within the limit with the engine's call stack. An
 * instance is the state of one write.
 */
export class JsonWriter {
  /** @type {IntfOutputSink} Where to write. */
  #out;

  /**
   * Constructs an instance, the state of one write.
   *
   * @param {IntfOutputSink} out Where to write.
   */
  constructor(out) {
    this.#out = out;
  }

  //
  // Instance members
  //

  /**
   * Writes a value in the compact form: no whitespace anywhere.
   *
   * @param {BaseFabricValue} value The value.
   * @throws {FabrivalRuntimeError} Thrown if the value has no JSON form.
   */
  writeCompact(value) {
    this.#compact(value, FormatLimits.MAX_DEPTH);
  }

  /**
   * Writes a value in the indented form, its first line placed by the caller.
   *
   * @param {BaseFabricValue} value The value.
   * @throws {FabrivalRuntimeError} Thrown if the value has no JSON form.
   */
  writeIndented(value) {
    this.#indented(value, '', FormatLimits.MAX_DEPTH);
  }

  /**
   * Writes a value with no structure of its own, which is the same in both
   * forms.
   *
   * @param {BaseFabricValue} value The value.
   * @throws {FabrivalRuntimeError} Thrown if the value has no JSON form.
   */
  #atom(value) {
    const out = this.#out;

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
        out.emit(SpanKind.FLOAT, JsonWriter.#floatText(value.value));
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
   * @param {number} levels How many more levels of nesting may open here.
   */
  #compact(value, levels) {
    const out = this.#out;

    switch (value.typeName) {
      case 'array': {
        JsonWriter.#checkLevels(levels);

        const items = value.items();
        out.emit(SpanKind.DELIMITER, '[');
        while (items.next()) {
          if (items.index !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          this.#compact(JsonWriter.#elementOf(items), levels - 1);
        }
        out.emit(SpanKind.DELIMITER, ']');
        return;
      }

      case 'record': {
        JsonWriter.#checkLevels(levels);

        const keys = value.sortedKeys;
        out.emit(SpanKind.DELIMITER, '{');
        for (let i = 0; i < keys.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.emit(SpanKind.KEY, JsonText.stringText(keys[i]));
          out.emit(SpanKind.PUNCTUATION, ':');
          this.#compact(value.getOrNull(keys[i]), levels - 1);
        }
        out.emit(SpanKind.DELIMITER, '}');
        return;
      }

      default: {
        this.#atom(value);
        return;
      }
    }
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
   * @param {number} levels How many more levels of nesting may open here.
   */
  #indented(value, indent, levels) {
    const out = this.#out;

    switch (value.typeName) {
      case 'array': {
        JsonWriter.#checkLevels(levels);

        const items = value.items();
        const inner = indent + JsonWriter.#INDENT;
        out.emit(SpanKind.DELIMITER, '[');
        while (items.next()) {
          if (items.index !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.newline(inner);
          this.#indented(
            JsonWriter.#elementOf(items), inner, levels - 1);
        }
        if (items.index !== 0) {
          out.newline(indent);
        }
        out.emit(SpanKind.DELIMITER, ']');
        return;
      }

      case 'record': {
        JsonWriter.#checkLevels(levels);

        const keys  = value.sortedKeys;
        const inner = indent + JsonWriter.#INDENT;
        out.emit(SpanKind.DELIMITER, '{');
        for (let i = 0; i < keys.length; i++) {
          if (i !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.newline(inner);
          out.emit(SpanKind.KEY, JsonText.stringText(keys[i]));
          out.emit(SpanKind.PUNCTUATION, ':');
          out.emit(SpanKind.WHITESPACE, ' ');
          this.#indented(value.getOrNull(keys[i]), inner, levels - 1);
        }
        if (keys.length !== 0) {
          out.newline(indent);
        }
        out.emit(SpanKind.DELIMITER, '}');
        return;
      }

      default: {
        this.#atom(value);
        return;
      }
    }
  }

  //
  // Static members
  //

  /** @type {string} One level of indentation. */
  static #INDENT = '  ';

  /**
   * Checks that an array or object may open where the given number of levels
   * may still open, throwing if none may.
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

  static {
    Object.freeze(this);
  }
}
