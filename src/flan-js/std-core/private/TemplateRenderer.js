import {
  BaseFabricValue, FabricArray, FabricChar, FabricInt, FabricObject,
  FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { PrintFormat, ValuePrinter } from '@this/std-print';
import {
  FlanText, MessageText, StringEscapes, TextBuilder
} from '@this/text-syntax';
import { TextWidth } from '@this/text-width';
import { StringUtil } from '@this/util';

/** @typedef {import('@this/data-model').Caller} Caller */

/**
 * The built-in interpolator: what the intrinsics object's method
 * `interpolate`, which a template calls, does with the template's literal
 * pieces and the records of its holes (see the manual's Flan page,
 * "Templates"). The literal pieces are cooked by a string's backslash
 * escapes (`StringEscapes.cook()`), a template's text being raw. Each hole's
 * value is rendered by its directive (none, `quote`, or a data format's
 * name, writing with that format), or, with the keyword `array`, each of its
 * elements is, and they are joined as it says; the rendering is then cut to
 * its `maxWidth` and padded to its `minWidth`, both in display columns; and
 * the text is the pieces with the holes' renderings between them.
 */

/**
 * @typedef {{
 *   sep: string, lastSep: string, pairSep: string, open: string,
 *   close: string, empty: string, map: ?Caller
 * }} ArraySpec
 * How a hole's `array` keyword says to render an array, with each fallback
 * resolved: the separators, the delimiters, the rendering of an empty
 * array, and what calls the function to map each element with, if any.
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

  /** @type {string} The keyword of how a hole renders an array. */
  static #ARRAY = 'array';

  /**
   * @type {string} What the `array` keyword's value must be, as its
   * problems word it.
   */
  static #ARRAY_EXPECTED = 'a record of how to render an array';

  /**
   * @type {ReadonlyArray<string>} The keys of the `array` keyword's record
   * whose values are `string`s.
   */
  static #ARRAY_TEXT_KEYS =
    Object.freeze(['sep', 'lastSep', 'pairSep', 'open', 'close', 'empty']);

  /**
   * @type {Set<string>} The keywords every data-format directive takes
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
   * records of its holes. An error which is only about a hole says which
   * hole it is, by number, since its location is the whole template's.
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

    const max     = StringUtil.MAX_LENGTH;
    const builder = new TextBuilder();

    builder.add(texts[0]);

    for (let i = 0; i < holes.length; i++) {
      const rendered = TemplateRenderer.#render(holes[i], i + 1);
      const next     = texts[i + 1];

      if ((builder.length + rendered.length + next.length) > max) {
        // Past the bound on strings, which the engine would reach first.
        throw FlanRuntimeError.textTooLong(max);
      }

      builder.add(rendered);
      builder.add(next);
    }

    return new FabricString(builder.text);
  }

  /**
   * Gets the texts of the literal pieces, cooked by a string's backslash
   * escapes. A piece the parser made is always one which cooks; one which
   * does not (in an AST made otherwise than by parsing) is an error about
   * the pieces.
   *
   * @param {BaseFabricValue} pieces The pieces.
   * @returns {Array<string>} Their texts.
   */
  static #piecesOf(pieces) {
    BaseFabricValue.mustBeValue(pieces);

    if (!(pieces instanceof FabricArray)) {
      throw FlanRuntimeError.methodArgClass(
        TemplateRenderer.#METHOD, 1, 'Array', pieces.className);
    }

    const result = [];

    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces.getElseNull(i);

      if (!(piece instanceof FabricString)) {
        throw FlanRuntimeError.methodArgValue(TemplateRenderer.#METHOD, 1,
          'an array of `string`s',
          (piece === null)
            ? `a hole at index ${i}`
            : `a value of class \`${MessageText.contentOf(piece.className)}\` at index ${i}`);
      }

      const cooked = StringEscapes.cook(piece.text);

      if ('error' in cooked) {
        throw FlanRuntimeError.templateEscape(
          TemplateRenderer.#escapeWhy(cooked.error), i);
      }

      result.push(cooked.text);
    }

    return result;
  }

  /**
   * Words what is wrong with an escape in a literal piece, as a string's
   * syntax error words it.
   *
   * @param {{ kind: string, char?: string, hex?: string }} error What
   *   `StringEscapes.cook()` says of it.
   * @returns {string} The words, a sentence.
   */
  static #escapeWhy(error) {
    switch (error.kind) {
      case 'brace': {
        return 'Expected `{` after `\\u`.';
      }

      case 'unicode': {
        return 'Invalid `\\u{...}` escape.';
      }

      case 'range': {
        return `Code point out of range: \`\\u{${error.hex}}\`.`;
      }

      case 'end': {
        return 'A `\\` ends it.';
      }

      default: {
        return `Invalid escape: \`\\${error.char}\`.`;
      }
    }
  }

  /**
   * Renders one hole.
   *
   * @param {BaseFabricValue} hole The hole's record.
   * @param {number} number Which of the template's holes it is (1-based).
   * @returns {string} The rendering.
   */
  static #render(hole, number) {
    const { value, name, keywords } = TemplateRenderer.#partsOf(hole, number);
    const widths  = new Map();

    /** @type {Array<[string, BaseFabricValue]>} */
    const options = [];

    /** @type {?ArraySpec} */
    let arraySpec = null;

    if (!keywords.every(([key]) => TemplateRenderer.#takesKeyword(name, key))) {
      throw TemplateRenderer.#keywordError(name, keywords, number);
    }

    for (const [key, keywordValue] of keywords) {
      if ((key === TemplateRenderer.#MIN_WIDTH)
          || (key === TemplateRenderer.#MAX_WIDTH)) {
        widths.set(key, TemplateRenderer.#widthOf(key, keywordValue));
      } else if (key === TemplateRenderer.#ARRAY) {
        arraySpec = TemplateRenderer.#arraySpecOf(keywordValue);
      } else {
        options.push([key, keywordValue]);
      }
    }

    const min = widths.get(TemplateRenderer.#MIN_WIDTH) ?? null;
    const max = widths.get(TemplateRenderer.#MAX_WIDTH) ?? null;

    if ((min !== null) && (max !== null) && (max < min)) {
      throw FlanRuntimeError.templateMaxBelowMin(max, min, number);
    }

    let text = (arraySpec === null)
      ? TemplateRenderer.#textOf(value, name, options, number)
      : TemplateRenderer.#arrayTextOf(value, arraySpec, name, options, number);

    if (max !== null) {
      text = TemplateRenderer.#truncated(text, Number(max));
    }

    if (min !== null) {
      const width = BigInt(TextWidth.of(text));

      if (width < min) {
        const padding = min - width;

        if ((BigInt(text.length) + padding) > BigInt(StringUtil.MAX_LENGTH)) {
          // Past the bound on strings, which padding would reach.
          throw FlanRuntimeError.textTooLong(StringUtil.MAX_LENGTH);
        }

        text = FlanText.join(text, ' '.repeat(Number(padding)));
      }
    }

    return text;
  }

  /**
   * Gets how a hole's `array` keyword says to render an array: from its
   * value, a record of `sep` (required), `lastSep`, `pairSep`, `open`,
   * `close`, and `empty`, each a `string`, and `map`, a callable, each but
   * `sep` optional. A missing one falls back: `pairSep` to `lastSep`, and
   * both to `sep`; `open` and `close` to nothing; and `empty` to `open` and
   * `close` together.
   *
   * @param {BaseFabricValue} value The keyword's value.
   * @returns {ArraySpec} How to render the array.
   */
  static #arraySpecOf(value) {
    const key = TemplateRenderer.#ARRAY;
    const bad = (/** @type {string} */ why) =>
      FlanRuntimeError.optionNotWellFormed(key,
        TemplateRenderer.#ARRAY_EXPECTED, why, 'keyword');

    if (!(value instanceof FabricRecord)) {
      throw FlanRuntimeError.optionClass(key, ['Record'], value.className,
        'keyword');
    }

    const unknown = BaseFabricValue.keysNotTakenElseNull(value.keys(),
      (k) => (TemplateRenderer.#ARRAY_TEXT_KEYS.includes(k) || (k === 'map')));

    if (unknown !== null) {
      const list = MessageText.listOf(unknown, 'and');

      throw bad((unknown.length === 1)
        ? `It has an unknown key, ${list}.`
        : `It has unknown keys, ${list}.`);
    }

    /** @type {Map<string, string>} */
    const texts = new Map();
    let   map   = null;

    for (const [k, v] of value.entries()) {
      if (TemplateRenderer.#ARRAY_TEXT_KEYS.includes(k)) {
        if (!(v instanceof FabricString)) {
          throw bad(
            `Its \`${k}\` must be a \`String\`; got a value of class`
            + ` \`${MessageText.contentOf(v.className)}\`.`);
        }

        texts.set(k, v.text);
      } else {
        // `map`: anything which can be called, as a call of it calls it.
        map = (v instanceof FabricObject) ? v.callerElseNull() : null;

        if (map === null) {
          throw bad('Its `map` must be callable; got a value of class'
            + ` \`${MessageText.contentOf(v.className)}\`.`);
        }
      }
    }

    const sep = texts.get('sep');

    if (sep === undefined) {
      throw bad('It has no `sep`.');
    }

    const lastSep = texts.get('lastSep') ?? sep;
    const open    = texts.get('open') ?? '';
    const close   = texts.get('close') ?? '';

    return Object.freeze({
      sep,
      lastSep,
      pairSep: texts.get('pairSep') ?? lastSep,
      open,
      close,
      empty:   texts.get('empty') ?? FlanText.join(open, close),
      map
    });
  }

  /**
   * Renders a hole's value as its `array` keyword says, before the widths
   * apply: each element (or what `map` gives for it) rendered by the
   * directive, as {@link #textOf} renders a value, between the delimiters,
   * with `sep` between them, but `lastSep` between the last two of three or
   * more, and `pairSep` between two; or `empty`, for no elements. A hole
   * with no value renders as nothing.
   *
   * @param {?BaseFabricValue} value The value, or `null` for none.
   * @param {ArraySpec} spec How to render the array.
   * @param {?string} name The directive, or `null` for none.
   * @param {Array<[string, BaseFabricValue]>} options The data format's
   *   keyword arguments.
   * @param {number} number Which of the template's holes it is (1-based).
   * @returns {string} The rendering.
   */
  static #arrayTextOf(value, spec, name, options, number) {
    TemplateRenderer.#checkDirective(name, number);

    if (value === null) {
      return '';
    } else if (!(value instanceof FabricArray)) {
      throw FlanRuntimeError.templateArrayNotArray(value.className, number);
    }

    const count = value.length;

    if (value.size !== count) {
      const holes = value.items();

      // There is a hole, so this stops at it.
      while (holes.next() && (holes.holeCount === 0)) {
        // Past an element.
      }

      throw FlanRuntimeError.templateArrayHasHole(holes.index, number);
    }

    if (count === 0) {
      return spec.empty;
    }

    const max     = StringUtil.MAX_LENGTH;
    const builder = new TextBuilder();

    builder.add(spec.open);

    if (spec.map !== null) {
      FabricObject.noteCallback();
    }

    const items = value.items();

    while (items.next()) {
      const i       = items.index;
      const element = /** @type {BaseFabricValue} */ (items.element);
      let   item    = element;

      if (spec.map !== null) {
        const mapped = spec.map([FabricInt.from(i), element]);

        if (mapped === null) {
          throw FlanRuntimeError.templateArrayMapVoid(i, number);
        }

        item = mapped;
      }

      const sep  = TemplateRenderer.#sepBefore(i, count, spec);
      const text = TemplateRenderer.#textOf(item, name, options, number);

      if ((builder.length + sep.length + text.length) > max) {
        // Past the bound on strings, which the engine would reach first.
        throw FlanRuntimeError.textTooLong(max);
      }

      builder.add(sep);
      builder.add(text);
    }

    if ((builder.length + spec.close.length) > max) {
      throw FlanRuntimeError.textTooLong(max);
    }

    builder.add(spec.close);

    return builder.text;
  }

  /**
   * Gets the separator before an element of an array rendered by an
   * `array` keyword: none before the first; `pairSep` before the second of
   * two; `lastSep` before the last of three or more; and otherwise `sep`.
   *
   * @param {number} at The element's index.
   * @param {number} count How many elements there are.
   * @param {ArraySpec} spec How to render the array.
   * @returns {string} The separator.
   */
  static #sepBefore(at, count, spec) {
    if (at === 0) {
      return '';
    } else if (at < (count - 1)) {
      return spec.sep;
    }

    return (count === 2) ? spec.pairSep : spec.lastSep;
  }

  /**
   * Checks that a hole's directive is one there is.
   *
   * @param {?string} name The directive, or `null` for none.
   * @param {number} number Which of the template's holes it is (1-based).
   * @throws {FlanRuntimeError} Thrown if it is not.
   */
  static #checkDirective(name, number) {
    if ((name !== null) && (name !== TemplateRenderer.#QUOTE)
        && !PrintFormat.FORMATS.includes(name)) {
      throw FlanRuntimeError.templateUnknownDirective(name, number);
    }
  }

  /**
   * Gets the error for a hole with a keyword its directive does not take:
   * an unknown directive's error, if the directive is unknown, and otherwise
   * the error which names every keyword of the hole which its directive does
   * not take.
   *
   * @param {?string} name The directive, or `null` for none.
   * @param {ReadonlyArray<[string, BaseFabricValue]>} keywords The hole's
   *   keyword arguments.
   * @param {number} number Which of the template's holes it is (1-based).
   * @returns {FlanRuntimeError} The error.
   */
  static #keywordError(name, keywords, number) {
    if ((name !== null) && (name !== TemplateRenderer.#QUOTE)
        && !PrintFormat.FORMATS.includes(name)) {
      return FlanRuntimeError.templateUnknownDirective(name, number);
    }

    return FlanRuntimeError.templateKeyword(name,
      BaseFabricValue.keysNotTaken(keywords.map(([key]) => key),
        (key) => TemplateRenderer.#takesKeyword(name, key)),
      number);
  }

  /**
   * Gets the parts of a hole's record: its value (`null` for none: an
   * optional value which produced `void`), its directive name (`null` for
   * none), and its keyword arguments.
   *
   * @param {BaseFabricValue} hole The record.
   * @param {number} number Which of the template's holes it is (1-based).
   * @returns {{ value: ?BaseFabricValue, name: ?string,
   *   keywords: Array<[string, BaseFabricValue]> }} The parts.
   */
  static #partsOf(hole, number) {
    BaseFabricValue.mustBeValue(hole);

    // Which argument of `interpolate` the hole is: the pieces are the first.
    const index = number + 1;

    const expected = 'a record of a hole\'s `value`, `name`, and `keywords`';

    if (!(hole instanceof FabricRecord)) {
      throw FlanRuntimeError.methodArgClass(
        TemplateRenderer.#METHOD, index, 'Record', hole.className);
    }

    for (const key of hole.keys()) {
      if (!TemplateRenderer.#HOLE_KEYS.has(key)) {
        const keys = BaseFabricValue.keysNotTaken(hole.keys(),
          (k) => TemplateRenderer.#HOLE_KEYS.has(k));
        const list = MessageText.listOf(keys, 'and');

        throw FlanRuntimeError.methodArgValue(TemplateRenderer.#METHOD,
          index, expected,
          (keys.length === 1)
            ? `a record with the key ${list}`
            : `a record with the keys ${list}`);
      }
    }

    const nameValue     = hole.getElseNull('name');
    const keywordsValue = hole.getElseNull('keywords');

    if ((nameValue !== null) && !(nameValue instanceof FabricSymbol)) {
      throw FlanRuntimeError.methodArgValue(TemplateRenderer.#METHOD,
        index, expected,
        `a \`name\` of class \`${MessageText.contentOf(nameValue.className)}\``);
    } else if ((keywordsValue !== null)
        && !(keywordsValue instanceof FabricRecord)) {
      throw FlanRuntimeError.methodArgValue(TemplateRenderer.#METHOD,
        index, expected,
        `\`keywords\` of class \`${MessageText.contentOf(keywordsValue.className)}\``);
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
   * compact; with `quote`, a `string` as an FVAL1 string literal; in either of
   * those, a `char` as the string of just it; with a data format's name, as
   * that format writes it, compact unless a `layout` says otherwise. A hole
   * with no value renders as nothing.
   *
   * @param {?BaseFabricValue} value The value, or `null` for none.
   * @param {?string} name The directive, or `null` for none.
   * @param {Array<[string, BaseFabricValue]>} options The data format's
   *   keyword arguments.
   * @param {number} number Which of the template's holes it is (1-based).
   * @returns {string} The rendering.
   */
  static #textOf(value, name, options, number) {
    TemplateRenderer.#checkDirective(name, number);

    if (value === null) {
      return '';
    } else if ((value instanceof FabricChar)
        && ((name === null) || (name === TemplateRenderer.#QUOTE))) {
      return TemplateRenderer.#textOf(
        new FabricString(value.text), name, options, number);
    } else if (name === null) {
      return (value instanceof FabricString)
        ? value.text
        : TemplateRenderer.#print(value, PrintFormat.DEBUG, []);
    } else if (name === TemplateRenderer.#QUOTE) {
      if (!(value instanceof FabricString)) {
        throw FlanRuntimeError.templateQuoteNotString(
          value.className, number);
      }

      return TemplateRenderer.#print(value, PrintFormat.FVAL1, []);
    }

    return TemplateRenderer.#print(value, name, options);
  }

  /**
   * Prints a value in a format to text, compact unless the options give a
   * layout (or the format has only one), or give an `indent` or `maxLines`,
   * which asks for the indented layout.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} format The format.
   * @param {Array<[string, BaseFabricValue]>} options The options.
   * @returns {string} The text.
   */
  static #print(value, format, options) {
    const all = [...options];

    if ((format !== PrintFormat.FVJ1)
        && !options.some(([key]) => (key === PrintFormat.KEY_LAYOUT)
          || (key === PrintFormat.KEY_INDENT)
          || (key === PrintFormat.KEY_MAX_LINES))) {
      all.push([PrintFormat.KEY_LAYOUT, new FabricSymbol(PrintFormat.COMPACT)]);
    }

    const printer = (options.length === 0)
      ? TemplateRenderer.#plainPrinter(format, all)
      : new ValuePrinter(
        PrintFormat.fromOptions(new FabricRecord(all), format, 'keyword'));

    return printer.textOf(value);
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

    const builder = new TextBuilder();
    let   width   = 0;

    for (const cell of TextWidth.cells(text)) {
      if ((width + cell.width) > max) {
        break;
      }

      builder.add(cell.text);
      width += cell.width;
    }

    return builder.text;
  }

  /**
   * Gets a width keyword's value, which must be a non-negative `int`.
   *
   * @param {string} key The keyword.
   * @param {BaseFabricValue} value Its value.
   * @returns {bigint} The width.
   */
  static #widthOf(key, value) {
    if (!(value instanceof FabricInt)) {
      throw FlanRuntimeError.optionClass(key, ['Int'], value.className,
        'keyword');
    } else if (value.value < 0n) {
      throw FlanRuntimeError.optionNegative(key, value.value, 'keyword');
    }

    return value.value;
  }

  /**
   * Indicates whether a hole takes a keyword: every hole takes the widths and
   * `array`, and one with a data format's directive takes that format's
   * keywords too: for `debug`, the limits past which it cuts its text short
   * among them.
   *
   * @param {?string} name The hole's directive, or `null` for none.
   * @param {string} key The keyword.
   * @returns {boolean} `true` iff it does.
   */
  static #takesKeyword(name, key) {
    return (key === TemplateRenderer.#MIN_WIDTH)
      || (key === TemplateRenderer.#MAX_WIDTH)
      || (key === TemplateRenderer.#ARRAY)
      || ((name !== null) && PrintFormat.FORMATS.includes(name)
        && TemplateRenderer.#FORMAT_KEYWORDS.has(key))
      || ((name === PrintFormat.DEBUG) && PrintFormat.LIMIT_KEYS.includes(key));
  }

  static {
    Object.freeze(this);
  }
}
