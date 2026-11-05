import { Fval1Stringifier } from '@this/codec-fval1';
import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { IntfOutputSink, Span, SpanSink, TextSink } from '@this/output';
import { IdentifierUtil, StringUtil, TagSyntax } from '@this/util';

/**
 * Converter from values to the `debug` output form, per the manual's
 * `debug.md`: a write-only stringification which never fails. It is FVAL1
 * wherever FVAL1 can write the value, in the same two forms (compact and
 * simple indented, never prefixed), and differs only in the tags FVAL1
 * refuses: a tag that still fits the broader unquoted syntax the value
 * parser reads (`core.Globals`, `Abc@0`) is written as it is, and any other
 * (`Odd Tag`, `x-y`) is quoted as a string. So a runtime value such as
 * `globals` is written as the instance it is.
 *
 * The layout is FVAL1's own: this class is a {@link Fval1Stringifier} which
 * overrides only how a tag is written, so the two cannot drift apart, and
 * the FVAL1 writer pays nothing for this one's existence.
 */
export class DebugStringifier extends Fval1Stringifier {
  // @defaultConstructor

  /** @override */
  _impl_tagText(tag, isHash_unused) {
    return (TagSyntax.isTag(tag) || DebugStringifier.#isUnquotedTag(tag))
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
   * Indicates whether a tag fits the unquoted tag syntax the value parser
   * reads beyond the interchange tag syntax: one or more identifiers joined
   * by `.`, with an optional `@` and whole number version.
   *
   * @param {string} tag The tag.
   * @returns {boolean} `true` iff it can be written unquoted.
   */
  static #isUnquotedTag(tag) {
    const match = /^([^@]*)(?:@(?:0|[1-9][0-9]*))?$/.exec(tag);

    return (match !== null)
      && IdentifierUtil.isHierarchicalIdentifier(match[1]);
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
