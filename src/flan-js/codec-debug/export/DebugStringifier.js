import {
  CutLimits, Fval1Stringifier, Fval1Writer
} from '@this/codec-fval1';
import { BaseFabricValue } from '@this/data-model';
import { FlanArgError } from '@this/error';
import {
  IntfOutputSink, LimitSink, Span, SpanKind, SpanSink, TextSink
} from '@this/output';
import { StringUtil, TagSyntax } from '@this/util';

import { ObjectWalk } from '#p/ObjectWalk';

/**
 * What the breaker of a `LimitSink` throws to end a write at the limit on its
 * text: not an error, and caught only by the write which made it (see
 * {@link DebugStringifier}'s `#write()`). It is a plain object rather than an
 * `Error`, since it never needs a stack.
 */
class TextLimitSignal {
  // @defaultConstructor

  static {
    Object.freeze(this);
  }
}

/**
 * Converter from values to the `debug` output form, per the manual's
 * `debug.md`: a write-only stringification of any value. It is FVAL1
 * wherever FVAL1 can write the value, in the same two forms (compact and simple
 * indented, never prefixed), and differs only in the tags FVAL1 cannot carry: a
 * tag that still fits the unquoted syntax Flan reads in its place
 * (`com.example.Draft`, `a.b`) is written as it is, and any other (`Odd Tag`,
 * `x-y`, and a pickle tag that is a single identifier with no version, such
 * as `widget`) is quoted as a string.
 *
 * The layout is FVAL1's own: we write with `@this/codec-fval1`'s
 * `Fval1Writer`, given our own way of writing a tag, so the two cannot drift
 * apart, and the FVAL1 writer pays nothing for this one's existence.
 *
 * The form is never read back, so a value which is large is cut short, past
 * limits which the caller may give (`CutLimits`). The writer cuts the value's
 * parts, and the text as a whole is cut by a `LimitSink` between the writer and
 * the caller's sink. With no limit on depth, a value nested deep enough to
 * exhaust the engine's call stack ends the write with the engine's own error.
 *
 * Each `iota` and object which the text would have more than once is labeled:
 * written once, with a label, and by that label alone after that. So where the
 * text shows the state of objects, that of objects which lead to one another
 * ends, and one which many others hold is written out once. `ObjectWalk` finds
 * them, before the first of them is written; a value with none has no walk.
 */
export class DebugStringifier {
  //
  // Static members
  //

  /** @type {string} Format name: compact single-line form, FVAL1's. */
  static COMPACT = Fval1Stringifier.COMPACT;

  /** @type {string} Format name: indented form, FVAL1's. */
  static INDENTED = Fval1Stringifier.INDENTED;

  /**
   * @type {number} The number of spaces per level of the indented form, when
   * the caller gives none.
   */
  static DEFAULT_INDENT = Fval1Writer.DEFAULT_INDENT;

  /**
   * @type {CutLimits} The limits past which the compact form is cut short, when
   * the caller gives none. Each is enough for what a person reads of a value,
   * and few enough that the rest does not hide it: 50 levels are 25 of pickles
   * of records, as an AST has; 100 items are some screens of lines; and 1000
   * code points are some lines of a terminal. The whole text, which has no
   * lines to count, may be 100000 code points.
   */
  static #COMPACT_LIMITS = new CutLimits(50, 100, 1000, 100000);

  /**
   * @type {CutLimits} The limits past which the indented form is cut short,
   * when the caller gives none: those of the compact form, but that the whole
   * text is limited by its lines. 1000 are some twenty screens, and enough for
   * 100 records of 5 properties.
   */
  static #INDENTED_LIMITS = new CutLimits(50, 100, 1000, Infinity, 1000);

  /** @type {ReadonlyArray<string>} All the format names. */
  static FORMATS = Object.freeze([
    DebugStringifier.COMPACT, DebugStringifier.INDENTED
  ]);

  /**
   * Gets the limits past which the text is cut short when the caller gives
   * none. The compact form, which is all one line, has a limit on the code
   * points of the whole text, and the indented one, on its lines.
   *
   * @param {string} format The format name, one of {@link #FORMATS}.
   * @returns {CutLimits} The limits.
   * @throws {FlanArgError} Thrown if the format is not one of
   *   {@link #FORMATS}.
   */
  static defaultLimitsOf(format) {
    switch (format) {
      case DebugStringifier.COMPACT: {
        return DebugStringifier.#COMPACT_LIMITS;
      }

      case DebugStringifier.INDENTED: {
        return DebugStringifier.#INDENTED_LIMITS;
      }

      default: {
        throw FlanArgError.unknownFormat(format);
      }
    }
  }

  /**
   * Converts a value to text in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [format] The format name, one of {@link #FORMATS}.
   *   Default {@link #INDENTED}.
   * @param {number} [indent] The number of spaces per level of the indented
   *   form, a positive integer. Default
   *   {@link DebugStringifier.DEFAULT_INDENT}.
   * @param {boolean} [showsState] Whether to write an object's state (a
   *   user-defined class's object's instance variables) after its
   *   identity, as a host's own rendering of results does. Default `false`.
   * @param {?CutLimits} [limits] The limits past which the text is cut short,
   *   or `null`, the default, for {@link DebugStringifier.defaultLimitsOf} the
   *   format.
   * @returns {string} The text, with no trailing newline.
   */
  static stringify(value, format = DebugStringifier.INDENTED,
      indent = DebugStringifier.DEFAULT_INDENT, showsState = false,
      limits = null) {
    const out = new TextSink();

    DebugStringifier.#write(value, format, out, indent, showsState, limits);
    return out.text;
  }

  /**
   * Converts a value to spans in the given format. The spans' text, joined,
   * is the text {@link DebugStringifier.stringify} produces.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [format] The format name, one of {@link #FORMATS}.
   *   Default {@link #INDENTED}.
   * @param {number} [indent] The number of spaces per level of the indented
   *   form, a positive integer. Default
   *   {@link DebugStringifier.DEFAULT_INDENT}.
   * @param {boolean} [showsState] Whether to write an object's state (a
   *   user-defined class's object's instance variables) after its
   *   identity, as a host's own rendering of results does. Default `false`.
   * @param {?CutLimits} [limits] The limits past which the text is cut short,
   *   or `null`, the default, for {@link DebugStringifier.defaultLimitsOf} the
   *   format.
   * @returns {ReadonlyArray<Span>} The spans.
   */
  static spans(value, format = DebugStringifier.INDENTED,
      indent = DebugStringifier.DEFAULT_INDENT, showsState = false,
      limits = null) {
    const out = new SpanSink();

    DebugStringifier.#write(value, format, out, indent, showsState, limits);
    return out.spans;
  }

  /**
   * Writes a value in the given format into a sink: what
   * {@link DebugStringifier.stringify} and {@link DebugStringifier.spans}
   * make, written to the sink as it is made, with no trailing newline. With a
   * sink that passes its text on (`TextPassSink`, `AnsiPassSink`), the text
   * goes out as it is made, so a value deep enough to exhaust the engine's
   * call stack has had the text before that point written.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} format The format name, one of {@link #FORMATS}.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} [indent] The number of spaces per level of the indented
   *   form, a positive integer. Default
   *   {@link DebugStringifier.DEFAULT_INDENT}.
   * @param {boolean} [showsState] Whether to write an object's state (a
   *   user-defined class's object's instance variables) after its
   *   identity, as a host's own rendering of results does. Default `false`.
   * @param {?CutLimits} [limits] The limits past which the text is cut short,
   *   or `null`, the default, for {@link DebugStringifier.defaultLimitsOf} the
   *   format.
   */
  static write(value, format, out,
      indent = DebugStringifier.DEFAULT_INDENT, showsState = false,
      limits = null) {
    if (typeof out?.emit !== 'function') {
      throw FlanArgError.mustBe('out', 'IntfOutputSink');
    }

    DebugStringifier.#write(value, format, out, indent, showsState, limits);
  }

  /**
   * Writes a value in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} format The format name, one of {@link #FORMATS}.
   * @param {IntfOutputSink} out Where to write.
   * @param {number} indent The number of spaces per level of the indented
   *   form.
   * @param {boolean} showsState Whether to write an object's state (a
   *   user-defined class's object's instance variables) after its
   *   identity, as a host's own rendering of results does.
   * @param {?CutLimits} givenLimits The limits past which the text is cut
   *   short, or `null` for the format's default ones.
   * @throws {FlanArgError} Thrown if the format is not one of
   *   {@link #FORMATS}.
   */
  static #write(value, format, out, indent, showsState, givenLimits) {
    const limits = givenLimits ?? DebugStringifier.defaultLimitsOf(format);

    if (!(limits instanceof CutLimits)) {
      throw FlanArgError.mustBe('limits', 'CutLimits');
    }

    const writeTo = (sink) => {
      const writer = new Fval1Writer(sink, Infinity, DebugStringifier.#tagText,
        () => new ObjectWalk(value, showsState, limits), limits);

      if (format === DebugStringifier.COMPACT) {
        writer.writeCompact(value);
      } else {
        writer.writeIndented(value, indent);
      }
    };

    if ((limits.maxText === Infinity) && (limits.maxLines === Infinity)) {
      writeTo(out);
      return;
    }

    const signal = new TextLimitSignal();
    let   passed = /** @type {?string} */ (null);

    const limited =
      new LimitSink(out, limits.maxText, limits.maxLines, (limit) => {
        passed = limit;
        throw signal;
      });

    try {
      writeTo(limited);
      limited.end();
    } catch (e) {
      if (e !== signal) {
        throw e;
      }

      // How long the whole would be is not known without writing it.
      const spaced = (format === DebugStringifier.INDENTED);
      const [count, unit] = (passed === LimitSink.LINES)
        ? [limits.maxLines, 'line']
        : [limits.maxText, 'character'];

      if (spaced && !limited.isEmpty) {
        out.newline('');
      }

      out.emit(SpanKind.KEYWORD, `...${spaced ? ' ' : ''}cut at ${count}`
        + ` ${unit}${(count === 1) ? '' : 's'}`);
    }
  }

  /**
   * Makes the output text of a tag: the tag itself if it fits the unquoted
   * syntax Flan reads in its place, and otherwise the tag quoted as a string.
   *
   * @param {string} tag The tag's text, its symbol's string.
   * @param {string} kind The kind of tag: `pickle`, `hash`, or
   *   `quantUnit`.
   * @param {boolean} spaced Whether the output is indented.
   * @returns {string} The text.
   */
  static #tagText(tag, kind, spaced) {
    const unquoted = (kind === 'pickle')
      ? TagSyntax.isUnquotedPickleTag(tag)
      : TagSyntax.isUnquoted(tag);

    return unquoted
      ? tag
      : `"${StringUtil.escapeContent(tag, spaced)}"`;
  }

  static {
    Object.freeze(this);
  }
}
