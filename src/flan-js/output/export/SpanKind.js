import { FlanArgError } from '@this/error';

/**
 * The kinds of span a stringifier emits: what role a piece of output text
 * plays, which is what a renderer styles by. The instances are the frozen
 * statics of this class; there are no others.
 */
export class SpanKind {
  /** @type {string} The kind's name. */
  #name;

  /**
   * Constructs an instance. Only the static initializers of this class call
   * this; afterwards, construction is an error.
   *
   * @param {string} name The kind's name.
   */
  constructor(name) {
    if (SpanKind.ALL !== undefined) {
      throw FlanArgError.limitedInstances(
        'SpanKind', 'SpanKind.ALL', SpanKind.ALL.length);
    }

    this.#name = name;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The kind's name. */
  get name() {
    return this.#name;
  }

  //
  // Static members
  //

  /**
   * @type {SpanKind} A separator: a comma, a colon, or the `*` of a hole
   * run, in either syntax.
   */
  static PUNCTUATION = new SpanKind('punctuation');

  /**
   * @type {SpanKind} A delimiter: a bracket or brace (including the brackets of
   * a `blob` or `hash` value), or a parenthesis, around the payload of a
   * pickle, around the arguments of a message, around the unit and the value of
   * a `quant`, around the string of a `char`, or in the `debug` form, around
   * what tells an identity-bearing value from others of its class; in FVJ1 and
   * JSON, a bracket or brace.
   */
  static DELIMITER = new SpanKind('delimiter');

  /**
   * @type {SpanKind} A record key, or a keyword of a message's keyword
   * arguments, each quoted or not; or an FVJ1 or JSON object key.
   */
  static KEY = new SpanKind('key');

  /**
   * @type {SpanKind} A string, quotes included; for a multi-line string,
   * each of its lines which has text: the opening run of quotes, each content
   * line after its indentation, and the closing run, with the `-` before it
   * if there is one. The string within a `char` too.
   */
  static STRING = new SpanKind('string');

  /**
   * @type {SpanKind} An `int`, including the count of a hole run, the value
   * of a `quant`, and in the `debug` form, the sequence number of an
   * identity-bearing value.
   */
  static INT = new SpanKind('int');

  /**
   * @type {SpanKind} A float, the words `nan`, `infinity`, and `-infinity`
   * among them, including the value of a `quant`; a JSON number, in FVJ1 and
   * JSON; and FVJ1's special-number states.
   */
  static FLOAT = new SpanKind('float');

  /** @type {SpanKind} A boolean, `true` or `false`; FVJ1's too. */
  static BOOLEAN = new SpanKind('boolean');

  /**
   * @type {SpanKind} The absence words `null` and `undefined`, and FVJ1's
   * `null`.
   */
  static NULL = new SpanKind('null');

  /**
   * @type {SpanKind} A keyword of FVAL: `hole`, alone or in a hole run; the
   * `#` and base that begin a `blob` or `hash` value (`#0x`, `#base64`); and
   * the `#char` and `#quant` that begin a `char` and a `quant` value.
   */
  static KEYWORD = new SpanKind('keyword');

  /**
   * @type {SpanKind} A name: a pickle's `#` and tag, a message's `#.` and
   * name, a hash algorithm tag, a `quant`'s unit, and in the `debug` form,
   * the `#` and class name of an identity-bearing value; and FVJ1's tag and
   * escape keys such as `"/Bytes@1"`, and a hash's `tag` state.
   */
  static TYPE = new SpanKind('type');

  /**
   * @type {SpanKind} The digits of a `blob` or hash: the hex of a `blob` and
   * the base64url of a `hash` value, a span for each run of digits between
   * the spaces and line breaks the layout puts among them; and FVJ1's
   * base64url state strings.
   */
  static BLOB = new SpanKind('blob');

  /**
   * @type {SpanKind} A symbol, `@` included; in the `debug` form, the name of
   * an identity-bearing value's `iota`, quoted or not; or FVJ1's symbol
   * state.
   */
  static SYMBOL = new SpanKind('symbol');

  /**
   * @type {SpanKind} Internal whitespace: the spaces inside forms and
   * between tokens, and newlines, each newline a span of its own.
   */
  static WHITESPACE = new SpanKind('whitespace');

  /** @type {SpanKind} The leading whitespace of a line in indented output. */
  static INDENT = new SpanKind('indent');

  /**
   * @type {SpanKind} The spaces from the last character of a line through
   * the output width. No stringifier emits this; a renderer which has the
   * width synthesizes it, when the palette gives it a background.
   */
  static RIGHT_MARGIN = new SpanKind('rightMargin');

  /**
   * @type {SpanKind} The spaces of a one-space border around the whole
   * rendering. No stringifier emits this; a renderer draws the border, as
   * spans of this kind, when the palette names the kind.
   */
  static BORDER = new SpanKind('border');

  /**
   * @type {SpanKind} A format's prefix, where it is written: FVJ1's `fvj1:`,
   * FVAL1's `fval1:`, and JSONC's `// -*- jsonc -*-`.
   */
  static PREFIX = new SpanKind('prefix');

  /**
   * @type {SpanKind} The `\\` which ends a piece of a wrapped line that is
   * continued on the next. No stringifier emits this; a renderer which
   * wraps writes it.
   */
  static CONTINUATION = new SpanKind('continuation');

  /** @type {ReadonlyArray<SpanKind>} All the kinds. */
  static ALL = Object.freeze([
    SpanKind.PUNCTUATION, SpanKind.DELIMITER, SpanKind.KEY, SpanKind.STRING,
    SpanKind.INT, SpanKind.FLOAT, SpanKind.BOOLEAN, SpanKind.NULL,
    SpanKind.KEYWORD,
    SpanKind.TYPE, SpanKind.BLOB, SpanKind.SYMBOL, SpanKind.WHITESPACE,
    SpanKind.INDENT, SpanKind.RIGHT_MARGIN, SpanKind.BORDER, SpanKind.PREFIX,
    SpanKind.CONTINUATION
  ]);

  /**
   * Gets the kind with the given name.
   *
   * @param {string} name The name.
   * @returns {SpanKind} The kind.
   * @throws {FlanArgError} Thrown if there is no such kind.
   */
  static forName(name) {
    const result = SpanKind.ALL.find((k) => k.name === name);

    if (result === undefined) {
      throw FlanArgError.unknownSpanKind([String(name)]);
    }

    return result;
  }

  /**
   * Indicates whether there is a kind with the given name.
   *
   * @param {string} name The name.
   * @returns {boolean} `true` iff there is.
   */
  static isName(name) {
    return SpanKind.ALL.some((k) => k.name === name);
  }

  static {
    Object.freeze(this);
  }
}
