import { Fval1Stringifier, Fval1Writer } from '@this/codec-fval1';
import { BaseFabricValue } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { IntfOutputSink, Span, SpanSink, TextSink } from '@this/output';
import { StringUtil, TagSyntax } from '@this/util';

import { ObjectWalk } from '#p/ObjectWalk';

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
 * `Fval1Writer`, given our own way of writing a tag and no limit on nesting
 * (the form is never read back), so the two cannot drift apart, and the FVAL1
 * writer pays nothing for this one's existence. A value nested deep enough to
 * exhaust the engine's call stack ends the write with the engine's own error.
 *
 * Each `iota` and object which the text comes to more than once is labeled:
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

  /** @type {ReadonlyArray<string>} All the format names. */
  static FORMATS = Object.freeze([
    DebugStringifier.COMPACT, DebugStringifier.INDENTED
  ]);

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
   * @returns {string} The text, with no trailing newline.
   */
  static stringify(value, format = DebugStringifier.INDENTED,
      indent = DebugStringifier.DEFAULT_INDENT, showsState = false) {
    const out = new TextSink();

    DebugStringifier.#write(value, format, out, indent, showsState);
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
   * @returns {ReadonlyArray<Span>} The spans.
   */
  static spans(value, format = DebugStringifier.INDENTED,
      indent = DebugStringifier.DEFAULT_INDENT, showsState = false) {
    const out = new SpanSink();

    DebugStringifier.#write(value, format, out, indent, showsState);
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
   */
  static write(value, format, out,
      indent = DebugStringifier.DEFAULT_INDENT, showsState = false) {
    if (typeof out?.emit !== 'function') {
      throw FlanArgError.mustBe('out', 'IntfOutputSink');
    }

    DebugStringifier.#write(value, format, out, indent, showsState);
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
   * @throws {FlanArgError} Thrown if the format is not one of
   *   {@link #FORMATS}.
   */
  static #write(value, format, out, indent, showsState) {
    if (!DebugStringifier.FORMATS.includes(format)) {
      throw FlanArgError.unknownFormat(format);
    }

    const writer = new Fval1Writer(out, Infinity, DebugStringifier.#tagText,
      () => new ObjectWalk(value, showsState));

    if (format === DebugStringifier.COMPACT) {
      writer.writeCompact(value);
    } else {
      writer.writeIndented(value, indent);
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
