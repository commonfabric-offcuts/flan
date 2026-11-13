import { Fval1Stringifier } from '@this/codec-fval1';
import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { IntfOutputSink, Span, SpanSink, TextSink } from '@this/output';
import { StringUtil, TagSyntax } from '@this/util';

/**
 * Converter from values to the `debug` output form, per the manual's
 * `debug.md`: a write-only stringification which never fails. It is FVAL1
 * wherever FVAL1 can write the value, in the same two forms (compact and simple
 * indented, never prefixed), and differs only in the tags FVAL1 cannot carry: a
 * tag that still fits the broader unquoted syntax the value parser reads
 * (`core.Globals`, `a.b`) is written as it is, and any other (`Odd Tag`, `x-y`)
 * is quoted as a string. So a runtime value such as `globals` is written as the
 * instance it is.
 *
 * The layout is FVAL1's own: this class is a {@link Fval1Stringifier} which
 * overrides only how a tag is written and how deep it writes (with no limit
 * on nesting, since the form is never read back), so the two cannot drift
 * apart, and the FVAL1 writer pays nothing for this one's existence.
 */
export class DebugStringifier extends Fval1Stringifier {
  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Gets the most levels of nesting this writer writes: no limit, since the
   * `debug` form is never read back. A value nested deep enough to exhaust
   * the engine's call stack ends the write with the engine's own error.
   *
   * @override
   * @returns {number} `Infinity`.
   */
  _impl_maxDepth() {
    return Infinity;
  }

  /** @override */
  _impl_tagText(tag, isHash_unused) {
    return TagSyntax.isUnquoted(tag)
      ? tag
      : `"${StringUtil.escapeContent(tag)}"`;
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} All the format names. */
  static FORMATS = Object.freeze([
    Fval1Stringifier.COMPACT, Fval1Stringifier.SIMPLE_INDENTED
  ]);

  /**
   * @type {DebugStringifier} The instance the static entry points write
   * with.
   */
  static #INSTANCE = new DebugStringifier();

  /**
   * Converts a value to text in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [format] The format name, one of {@link #FORMATS}.
   *   Default {@link Fval1Stringifier.SIMPLE_INDENTED}.
   * @returns {string} The text, with no trailing newline.
   */
  static stringify(value, format = Fval1Stringifier.SIMPLE_INDENTED) {
    const out = new TextSink();

    DebugStringifier.#write(value, format, out);
    return out.text;
  }

  /**
   * Converts a value to spans in the given format. The spans' text, joined,
   * is the text {@link DebugStringifier.stringify} produces.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [format] The format name, one of {@link #FORMATS}.
   *   Default {@link Fval1Stringifier.SIMPLE_INDENTED}.
   * @returns {ReadonlyArray<Span>} The spans.
   */
  static spans(value, format = Fval1Stringifier.SIMPLE_INDENTED) {
    const out = new SpanSink();

    DebugStringifier.#write(value, format, out);
    return out.spans;
  }

  /**
   * Writes a value in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} format The format name, one of {@link #FORMATS}.
   * @param {IntfOutputSink} out Where to write.
   */
  static #write(value, format, out) {
    if (!DebugStringifier.FORMATS.includes(format)) {
      throw FabrivalArgumentError.unknownFormat(format);
    }

    DebugStringifier.#INSTANCE.write(value, format, out);
  }

  static {
    Object.freeze(this);
  }
}
