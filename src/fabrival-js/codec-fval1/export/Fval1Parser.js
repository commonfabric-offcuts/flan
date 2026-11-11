import { FabrivalSyntaxError } from '@this/error';
import { BaseValueParser } from '@this/parser';
import { StackOverflow, TagSyntax } from '@this/util';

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
 * by the format prefix `fval1:`) and the FVAL1 tag rule: an instance tag must
 * fit the type tag syntax and a hash tag the tag syntax (both `@this/util`'s
 * `TagSyntax`), written unquoted. A quoted tag, or an unquoted one beyond its
 * syntax (`widget` for an instance, `core.Globals` for either), is a syntax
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

  /**
   * Parses the whole text as a series of zero or more values, yielding each as
   * it is parsed. A syntax error is thrown from the iterator at the point it
   * is found, after all earlier values have been yielded.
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
          throw FabrivalSyntaxError.noValue(token.location);
        }
        return;
      }

      yield this.#valueFrom(token);
    }
  }

  /**
   * Parses the whole text, which must contain exactly one value (with
   * whitespace and comments allowed around it).
   *
   * @returns {BaseFabricValue} The value.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not
   *   exactly one value.
   */
  parseExactlyOne() {
    this._prot_stream.beginValue();

    const { token: first } = this.#topLevelToken();

    if (first.kind === 'end') {
      throw FabrivalSyntaxError.noValue(first.location);
    }

    const result = this.#valueFrom(first);
    const next   = this._prot_next();

    if (next.kind !== 'end') {
      throw this._prot_mismatch(next, 'end of input after the value');
    }

    return result;
  }

  /**
   * Refuses a tag outside the FVAL1 tag rule: quoted, or unquoted but not in
   * its syntax (the type tag syntax for an instance tag, the tag syntax for a
   * hash tag).
   *
   * @override
   * @param {string} tag The tag.
   * @param {Token} token The tag's token, as written.
   * @param {boolean} isHash Whether it is a hash algorithm tag.
   */
  _impl_checkTag(tag, token, isHash) {
    const fits = isHash ? TagSyntax.isTag(tag) : TagSyntax.isTypeTag(tag);

    if ((token.kind !== 'string') && fits) {
      return;
    }

    throw isHash
      ? FabrivalSyntaxError.fval1HashTagOutsideSyntax(
        token.text, token.location)
      : FabrivalSyntaxError.fval1InstanceTagOutsideSyntax(
        token.text, token.location);
  }

  /**
   * Parses one top-level value whose first token has been read. This is
   * where every value is read from, so it is where the engine's stack
   * overflow, if a caller leaves too little of the stack for the value,
   * becomes a syntax error.
   *
   * @param {Token} token The first token.
   * @returns {BaseFabricValue} The value.
   */
  #valueFrom(token) {
    // FVAL1 admits no parts, so there are no constructions.
    try {
      return /** @type {BaseFabricValue} */ (this._prot_valueFrom(token));
    } catch (e) {
      throw StackOverflow.translate(
        e, () => FabrivalSyntaxError.nestingOutOfStack(this._prot_location()));
    }
  }

  /**
   * Reads the first token of a top-level value, consuming the format prefix
   * `fval1:` if one is written there (see `_prot_consumeFormatPrefix()`).
   *
   * @returns {{ token: Token, prefixed: boolean }} The first token of the
   *   value (or the `end` token), and whether a prefix preceded it.
   * @throws {FabrivalSyntaxError} Thrown if the prefix is not `fval1:`.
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
      throw FabrivalSyntaxError.unknownFormatPrefix(prefix, token.location);
    }

    return { token: this._prot_next(), prefixed: true };
  }

  //
  // Static members
  //

  /** @type {string} The word of the one recognized format prefix. */
  static #FORMAT_PREFIX_WORD = 'fval1';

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
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not
   *   exactly one value.
   */
  static parseOne(source, path = null, options = {}) {
    return new Fval1Parser(source, path, options).parseExactlyOne();
  }

  /**
   * Parses text as a series of zero or more values, yielding each as it is
   * parsed. A syntax error is thrown from the iterator at the point it is
   * found, after all earlier values have been yielded.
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
