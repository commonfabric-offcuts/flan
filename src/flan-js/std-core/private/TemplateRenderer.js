import {
  BaseFabricValue, FabricArray, FabricInt, FabricObject, FabricRecord,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { PrintFormat, ValuePrinter } from '@this/std-print';
import { TextWidth } from '@this/text-width';
import { StringUtil } from '@this/util';

/**
 * The built-in interpolator: what the intrinsics object's method
 * `interpolate`, which a template calls, does with the template's literal
 * pieces and the records of its holes (see the manual's Flan page,
 * "Templates"). Each hole's value is rendered by its directive (none, `quote`,
 * or a data format's name, writing with that format), then cut to its
 * `maxWidth` and padded to its `minWidth`, both in display columns; and the
 * text is the pieces with the holes' renderings between them.
 */
export class TemplateRenderer {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The method name, for errors about its arguments. */
  static #METHOD = 'interpolate';

  /** @type {string} The directive which quotes a `string`. */
  static #QUOTE = 'quote';

  /** @type {string} The keyword of a hole's least width. */
  static #MIN_WIDTH = 'minWidth';

  /** @type {string} The keyword of a hole's most width. */
  static #MAX_WIDTH = 'maxWidth';

  /**
   * @type {Set<string>} The keywords a data-format directive takes
   * besides the widths: those of its `write()`, less `incrementalWrites`,
   * which means nothing for text made whole.
   */
  static #FORMAT_KEYWORDS = new Set([
    PrintFormat.KEY_LAYOUT, PrintFormat.KEY_INDENT, PrintFormat.KEY_PREFIXED,
    'palette', PrintFormat.KEY_WIDTH
  ]);

  /** @type {Set<string>} The keys a hole's record may have. */
  static #HOLE_KEYS = new Set(['value', 'name', 'keywords']);

  /** @type {Map<string, ValuePrinter>} Printers made so far, by options. */
  static #printers = new Map();

  /**
   * Interpolates: the text of a template, from its literal pieces and the
   * records of its holes. An error about a hole is about its argument of
   * `interpolate` (see `FlanRuntimeError.arg`), so that the call locates
   * it at the hole.
   *
   * @param {BaseFabricValue} pieces The literal pieces, an `array` of
   *   `string`s, one more than the holes.
   * @param {Array<BaseFabricValue>} holes The holes' records, each
   *   `{ value?, name?, keywords? }`.
   * @returns {FabricString} The text.
   * @throws {FlanRuntimeError} Thrown if a hole's directive is unknown,
   *   it has a keyword its directive does not take, or its value cannot be
   *   rendered as asked; if the text would be longer than a string may be;
   *   or if the arguments are not as a template makes
   *   them (in an AST made otherwise than by parsing).
   */
  static interpolate(pieces, holes) {
    const texts = TemplateRenderer.#piecesOf(pieces);

    if (texts.length !== (holes.length + 1)) {
      throw FlanRuntimeError.templateHoleCount(texts.length, holes.length);
    }

    const max    = StringUtil.MAX_LENGTH;
    let   result = texts[0];

    for (let i = 0; i < holes.length; i++) {
      // The hole is argument `i + 2`: the pieces are the first.
      const rendered = TemplateRenderer.#render(holes[i], i + 2);
      const next     = texts[i + 1];

      if ((result.length + rendered.length + next.length) > max) {
        // Past the bound on strings, which the engine would reach first.
        throw FlanRuntimeError.textTooLong(max);
      }

      result += rendered + next;
    }

    return new FabricString(result);
  }

  /**
   * Gets the texts of the literal pieces.
   *
   * @param {BaseFabricValue} pieces The pieces.
   * @returns {Array<string>} Their texts.
   */
  static #piecesOf(pieces) {
    BaseFabricValue.mustBeValue(pieces);

    if (!(pieces instanceof FabricArray)) {
      throw FlanRuntimeError.methodArgType(
        TemplateRenderer.#METHOD, 1, 'array', pieces.typeName);
    }

    const result = [];

    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces.getElseNull(i);

      if (!(piece instanceof FabricString)) {
        throw FlanRuntimeError.methodArgValue(TemplateRenderer.#METHOD, 1,
          'an array of `string`s',
          (piece === null)
            ? `a hole at index ${i}`
            : `a value of type \`${piece.typeName}\` at index ${i}`);
      }

      result.push(piece.value);
    }

    return result;
  }

  /**
   * Renders one hole.
   *
   * @param {BaseFabricValue} hole The hole's record.
   * @param {number} index Which argument of `interpolate` it is.
   * @returns {string} The rendering.
   */
  static #render(hole, index) {
    const { value, name, keywords } = TemplateRenderer.#partsOf(hole, index);
    const widths  = new Map();

    /** @type {Array<[string, BaseFabricValue]>} */
    const options = [];

    for (const [key, keywordValue] of keywords) {
      if ((key === TemplateRenderer.#MIN_WIDTH)
          || (key === TemplateRenderer.#MAX_WIDTH)) {
        widths.set(key, TemplateRenderer.#widthOf(key, keywordValue, index));
      } else if ((name !== null) && (name !== TemplateRenderer.#QUOTE)
          && TemplateRenderer.#FORMAT_KEYWORDS.has(key)
          && PrintFormat.FORMATS.includes(name)) {
        options.push([key, keywordValue]);
      } else {
        throw TemplateRenderer.#keywordError(name, key, index);
      }
    }

    const min = widths.get(TemplateRenderer.#MIN_WIDTH) ?? null;
    const max = widths.get(TemplateRenderer.#MAX_WIDTH) ?? null;

    if ((min !== null) && (max !== null) && (max < min)) {
      throw FlanRuntimeError.templateMaxBelowMin(max, min, index);
    }

    let text = TemplateRenderer.#textOf(value, name, options, index);

    if (max !== null) {
      text = TemplateRenderer.#truncated(text, Number(max));
    }

    if (min !== null) {
      const width = BigInt(TextWidth.of(text));

      if (width < min) {
        const padding = min - width;

        if ((BigInt(text.length) + padding) > BigInt(StringUtil.MAX_LENGTH)) {
          // Past the bound on strings, which padding would reach.
          throw FlanRuntimeError.forArg(
            FlanRuntimeError.textTooLong(StringUtil.MAX_LENGTH),
            TemplateRenderer.#METHOD, index);
        }

        text += ' '.repeat(Number(padding));
      }
    }

    return text;
  }

  /**
   * Gets the error for a keyword a hole's directive does not take: an
   * unknown directive's error, if the directive is unknown.
   *
   * @param {?string} name The directive, or `null` for none.
   * @param {string} key The keyword.
   * @param {number} index Which argument of `interpolate` the hole is.
   * @returns {FlanRuntimeError} The error.
   */
  static #keywordError(name, key, index) {
    if ((name !== null) && (name !== TemplateRenderer.#QUOTE)
        && !PrintFormat.FORMATS.includes(name)) {
      return FlanRuntimeError.templateUnknownDirective(name, index);
    }

    return FlanRuntimeError.templateKeyword(name, key, index);
  }

  /**
   * Gets the parts of a hole's record: its value (`null` for none: an
   * optional value which produced `void`), its directive name (`null` for
   * none), and its keyword arguments.
   *
   * @param {BaseFabricValue} hole The record.
   * @param {number} index Which argument of `interpolate` it is.
   * @returns {{ value: ?BaseFabricValue, name: ?string,
   *   keywords: Array<[string, BaseFabricValue]> }} The parts.
   */
  static #partsOf(hole, index) {
    BaseFabricValue.mustBeValue(hole);

    const expected = 'a record of a hole\'s `value`, `name`, and `keywords`';

    if (!(hole instanceof FabricRecord)) {
      throw FlanRuntimeError.methodArgType(
        TemplateRenderer.#METHOD, index, 'record', hole.typeName);
    }

    for (const key of hole.keys()) {
      if (!TemplateRenderer.#HOLE_KEYS.has(key)) {
        throw FlanRuntimeError.methodArgValue(TemplateRenderer.#METHOD,
          index, expected, `a record with the key \`${key}\``);
      }
    }

    const nameValue     = hole.getElseNull('name');
    const keywordsValue = hole.getElseNull('keywords');

    if ((nameValue !== null) && !(nameValue instanceof FabricSymbol)) {
      throw FlanRuntimeError.methodArgValue(TemplateRenderer.#METHOD,
        index, expected, `a \`name\` of type \`${nameValue.typeName}\``);
    } else if ((keywordsValue !== null)
        && !(keywordsValue instanceof FabricRecord)) {
      throw FlanRuntimeError.methodArgValue(TemplateRenderer.#METHOD,
        index, expected,
        `\`keywords\` of type \`${keywordsValue.typeName}\``);
    }

    return {
      value:    hole.getElseNull('value'),
      name:     (nameValue === null) ? null : nameValue.string,
      keywords: (keywordsValue === null) ? [] : [...keywordsValue.entries()]
    };
  }

  /**
   * Renders a hole's value by its directive, before the widths apply: with
   * none, a `string` as its content and anything else in the `debug` form,
   * compact; with `quote`, a `string` as an FVAL1 string literal; with a
   * data format's name, as that format writes it, compact unless a `layout`
   * says otherwise. A hole with no value renders as nothing.
   *
   * @param {?BaseFabricValue} value The value, or `null` for none.
   * @param {?string} name The directive, or `null` for none.
   * @param {Array<[string, BaseFabricValue]>} options The data format's
   *   keyword arguments.
   * @param {number} index Which argument of `interpolate` the hole is.
   * @returns {string} The rendering.
   */
  static #textOf(value, name, options, index) {
    if ((name !== null) && (name !== TemplateRenderer.#QUOTE)
        && !PrintFormat.FORMATS.includes(name)) {
      throw FlanRuntimeError.templateUnknownDirective(name, index);
    } else if (value === null) {
      return '';
    } else if (name === null) {
      return (value instanceof FabricString)
        ? value.value
        : TemplateRenderer.#print(value, PrintFormat.DEBUG, [], index);
    } else if (name === TemplateRenderer.#QUOTE) {
      if (!(value instanceof FabricString)) {
        const className =
          (value instanceof FabricObject) ? value.className : null;

        throw FlanRuntimeError.templateQuoteNotString(
          value.typeName, className, index);
      }

      return TemplateRenderer.#print(value, PrintFormat.FVAL1, [], index);
    }

    return TemplateRenderer.#print(value, name, options, index);
  }

  /**
   * Prints a value in a format to text, compact unless the options give a
   * layout (or the format has only one), or give an `indent`, which asks for
   * the indented layout.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} format The format.
   * @param {Array<[string, BaseFabricValue]>} options The options.
   * @param {number} index Which argument of `interpolate` the hole is.
   * @returns {string} The text.
   */
  static #print(value, format, options, index) {
    const all = [...options];

    if ((format !== PrintFormat.FVJ1)
        && !options.some(([key]) => (key === PrintFormat.KEY_LAYOUT)
          || (key === PrintFormat.KEY_INDENT))) {
      all.push([PrintFormat.KEY_LAYOUT, new FabricSymbol(PrintFormat.COMPACT)]);
    }

    try {
      const printer = (options.length === 0)
        ? TemplateRenderer.#plainPrinter(format, all)
        : new ValuePrinter(
          PrintFormat.fromOptions(new FabricRecord(all), format, 'keyword'));

      return printer.textOf(value);
    } catch (e) {
      throw FlanRuntimeError.forArg(e, TemplateRenderer.#METHOD, index);
    }
  }

  /**
   * Gets the printer for a format with no options of the hole's own, made
   * once for each format.
   *
   * @param {string} format The format.
   * @param {Array<[string, BaseFabricValue]>} all The options to make it
   *   with.
   * @returns {ValuePrinter} The printer.
   */
  static #plainPrinter(format, all) {
    let printer = TemplateRenderer.#printers.get(format);

    if (printer === undefined) {
      printer = new ValuePrinter(
        PrintFormat.fromOptions(new FabricRecord(all), format, 'keyword'));
      TemplateRenderer.#printers.set(format, printer);
    }

    return printer;
  }

  /**
   * Cuts a text to at most a width, in display columns, at a boundary of its
   * grapheme clusters: a cluster which would go past the width is left out,
   * with everything after it. An escape sequence, of no width, is kept.
   *
   * @param {string} text The text.
   * @param {number} max The width.
   * @returns {string} The text, cut.
   */
  static #truncated(text, max) {
    if (TextWidth.of(text) <= max) {
      return text;
    }

    let result = '';
    let width  = 0;

    for (const cell of TextWidth.cells(text)) {
      if ((width + cell.width) > max) {
        break;
      }

      result += cell.text;
      width  += cell.width;
    }

    return result;
  }

  /**
   * Gets a width keyword's value, which must be a non-negative `int`.
   *
   * @param {string} key The keyword.
   * @param {BaseFabricValue} value Its value.
   * @param {number} index Which argument of `interpolate` the hole is.
   * @returns {bigint} The width.
   */
  static #widthOf(key, value, index) {
    if (!(value instanceof FabricInt)) {
      throw FlanRuntimeError.forArg(
        FlanRuntimeError.optionType(key, ['int'], value.typeName, 'keyword'),
        TemplateRenderer.#METHOD, index);
    } else if (value.value < 0n) {
      throw FlanRuntimeError.forArg(
        FlanRuntimeError.optionNegative(key, value.value, 'keyword'),
        TemplateRenderer.#METHOD, index);
    }

    return value.value;
  }

  static {
    Object.freeze(this);
  }
}
