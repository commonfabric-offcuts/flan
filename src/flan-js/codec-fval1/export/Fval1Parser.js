import { FlanSyntaxError } from '@this/error';
import { BaseValueParser } from '@this/fval-syntax';
import { TagSyntax } from '@this/util';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/lexer').Token} Token */

/**
 * Parser for FVAL1, the strict interchange syntax, per the manual's FVAL1
 * chapter (`docs/manual/formats/fval1/`) and the type pages of its data model
 * chapter (`docs/manual/data-model/`). Use the static methods
 * {@link #parseOne} and {@link #parseStream}; an instance is the state of one
 * parse.
 *
 * The value productions are {@link BaseValueParser}'s. This class adds the
 * document level (a series of values, or exactly one, each optionally preceded
 * by the format prefix `fval1:`) and the FVAL1 tag rule: a pickle tag must
 * fit the type tag syntax and a hash tag the tag syntax (both `@this/util`'s
 * `TagSyntax`), written unquoted. A quoted tag, or an unquoted one beyond its
 * syntax (`widget` for a pickle, `com.example.Draft` for either), is a syntax
 * error here; such tags are Flan's, which reads them in an expression. FVAL1
 * admits no parts inside a compound literal (it leaves
 * {@link BaseValueParser#_impl_parsePart} unimplemented), so a `(` is the
 * same syntax error at every value position as anywhere else a value is
 * required.
 *
 * Both entry points take the read options of `@this/lexer`'s `CharStream`,
 * of which `errors` chooses between `located` errors (the default: line and
 * column, at the cost of keeping the text of the value being read) and
 * `minimal` ones (the message and the index of the value being read, keeping
 * only the token at hand). Well-formed text is read the same way, at the
 * same speed, either way.
 */
export class Fval1Parser extends BaseValueParser {
  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * @returns {number} How much of the text has been consumed, in UTF-16 code
   * units from its start.
   */
  get consumedLength() {
    return this._prot_stream.position;
  }

  /**
   * @returns {number} The earliest position this parser can still rewind to,
   * in UTF-16 code units from the text's start.
   */
  get rewindFloor() {
    return this._prot_stream.rewindFloor;
  }

  /**
   * Parses the whole text as a series of zero or more values, yielding each as
   * it is parsed. The iterator throws a syntax error at the point where it
   * finds one, after yielding all earlier values.
   *
   * @yields {BaseFabricValue} Each value, in order.
   */
  *parseAll() {
    const stream = this._prot_stream;

    for (;;) {
      stream.beginValue();

      const { token, prefixed } = this.#topLevelToken();

      if (token.kind === 'end') {
        if (prefixed) {
          throw FlanSyntaxError.noValue(token.location);
        }
        return;
      }

      // FVAL1 admits no parts, so there are no computed values.
      yield /** @type {BaseFabricValue} */ (this._prot_valueFrom(token));
    }
  }

  /**
   * Parses the whole text, which must contain exactly one value (with
   * whitespace and comments allowed around it).
   *
   * @returns {BaseFabricValue} The value.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not
   *   exactly one value.
   */
  parseExactlyOne() {
    this._prot_stream.beginValue();

    const { token: first } = this.#topLevelToken();

    if (first.kind === 'end') {
      throw FlanSyntaxError.noValue(first.location);
    }

    // FVAL1 admits no parts, so there are no computed values.
    const result =
      /** @type {BaseFabricValue} */ (this._prot_valueFrom(first));
    const next   = this._prot_next();

    if (next.kind !== 'end') {
      throw next.isCloser()
        ? FlanSyntaxError.unmatchedCloser(next.text, next.location)
        : FlanSyntaxError.unexpectedTokenAfter(
          next.text, 'the value', next.location);
    }

    return result;
  }

  /**
   * Parses the next value of a series, for a reader which takes the values
   * one at a time and may go on to read the text after one some other way:
   * consumes the whitespace and comments before the value, and the value,
   * and nothing after it (though it may have looked past it, as far as the
   * syntax needs to see where the value ends). {@link #consumedLength} then
   * says how much text that was.
   *
   * @returns {?BaseFabricValue} The value, or `null` if the text has none
   *   left (with only whitespace and comments, if anything, before its end).
   */
  parseNext() {
    this._prot_stream.beginValue();

    const { token, prefixed } = this.#topLevelToken();

    if (token.kind === 'end') {
      if (prefixed) {
        throw FlanSyntaxError.noValue(token.location);
      }

      return null;
    }

    // FVAL1 admits no parts, so there are no computed values.
    return /** @type {BaseFabricValue} */ (this._prot_valueFrom(token));
  }

  /**
   * Throws a syntax error for a tag outside the FVAL1 tag rule: quoted, or
   * unquoted but not in its syntax (the type tag syntax for a pickle tag,
   * the tag syntax for a hash tag or a quant's unit).
   *
   * @override
   * @param {string} tag The tag.
   * @param {Token} token The tag's token, as written.
   * @param {string} kind The kind of tag: `pickle`, `hash`, or
   *   `quantUnit`.
   */
  _impl_checkTag(tag, token, kind) {
    const isPickle = (kind === 'pickle');
    const fits     = isPickle
      ? TagSyntax.isTypeTag(tag)
      : TagSyntax.isTag(tag);

    if ((token.kind !== 'string') && fits) {
      return;
    }

    switch (kind) {
      case 'pickle': {
        throw FlanSyntaxError.fval1PickleTagOutsideSyntax(
          token.text, token.location);
      }

      case 'hash': {
        throw FlanSyntaxError.fval1HashTagOutsideSyntax(
          token.text, token.location);
      }

      default: {
        throw FlanSyntaxError.fval1QuantUnitOutsideSyntax(
          token.text, token.location);
      }
    }
  }

  /**
   * Reads the first token of a top-level value, consuming the format prefix
   * `fval1:` if one is written there (see `_prot_consumeFormatPrefix()`).
   *
   * @returns {{ token: Token, prefixed: boolean }} The first token of the
   *   value (or the `end` token), and whether a prefix preceded it.
   * @throws {FlanSyntaxError} Thrown if the prefix is not `fval1:`.
   */
  #topLevelToken() {
    const token = this._prot_next();

    if (token.kind !== 'word') {
      return { token, prefixed: false };
    }

    const prefix = this._prot_consumeFormatPrefix(token);

    if (prefix === null) {
      return { token, prefixed: false };
    } else if (token.text !== Fval1Parser.#FORMAT_PREFIX_WORD) {
      throw FlanSyntaxError.unknownFormatPrefix(prefix, token.location);
    }

    return { token: this._prot_next(), prefixed: true };
  }

  //
  // Static members
  //

  /** @type {string} The word of the one recognized format prefix. */
  static #FORMAT_PREFIX_WORD = 'fval1';

  /**
   * Parses the next value of a series in text, as the instance method
   * `parseNext()` does, and says how much of the text it consumed, so that a
   * reader which takes the values one at a time knows where the next one
   * starts.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {{ errors?: string, origin?: object }} [options] The read
   *   options; see `CharStream.optionsFrom()`.
   * @returns {{ value: ?BaseFabricValue, length: number }} The value (`null`
   *   if there is none), and the length of the text consumed, in UTF-16 code
   *   units: the whitespace and comments before the value, and the value.
   */
  static parseNext(source, path = null, options = {}) {
    const parser = new Fval1Parser(source, path, options);
    const value  = parser.parseNext();

    return { value, length: parser.consumedLength };
  }

  /**
   * Parses text which must contain exactly one value (with whitespace and
   * comments allowed around it).
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {{ errors?: string }} [options] The read options: `errors` is
   *   `located` (the default) or `minimal`; see `CharStream.optionsFrom()`.
   * @returns {BaseFabricValue} The value.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not
   *   exactly one value.
   */
  static parseOne(source, path = null, options = {}) {
    return new Fval1Parser(source, path, options).parseExactlyOne();
  }

  /**
   * Parses text as a series of zero or more values, yielding each as it is
   * parsed. The iterator throws a syntax error at the point where it finds
   * one, after yielding all earlier values.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {{ errors?: string }} [options] The read options: `errors` is
   *   `located` (the default) or `minimal`; see `CharStream.optionsFrom()`.
   *   With `located`, the text of the value being read is kept, so that an
   *   error in it can be located; with `minimal`, only the token at hand.
   * @returns {object} Iterator over the values, in order.
   */
  static parseStream(source, path = null, options = {}) {
    return new Fval1Parser(source, path, options).parseAll();
  }

  static {
    Object.freeze(this);
  }
}
