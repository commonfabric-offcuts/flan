import { FlanArgError } from '@this/error';
import { FlanParser } from '@this/flan-parse';

import { FabricDataFormat } from '#x/FabricDataFormat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/std-core').StreamParser} StreamParser */

/**
 * Flan code, as a data format: read-only, since nothing writes Flan source
 * from values (yet), so it has a `read` and no `write`. A read takes the
 * whole rest of the input as the text of a Flan program, a block without its
 * braces as a `flan` program file is, and gives its AST, the `Program` node
 * the text parses to (its imports, and its body, a `Block`), as a value,
 * with spans whose `path` is the stream's name.
 */
export class FlanCodeDataFormat extends FabricDataFormat {
  /**
   * Constructs an instance.
   */
  constructor() {
    super(FlanCodeDataFormat.NAME);
  }

  //
  // Instance members
  //

  /** @override */
  parseWhole(source, path) {
    return FlanParser.parseProgram(source, path);
  }

  /**
   * Applies the model method `parse`: parses a whole text as a Flan program
   * and gives its AST, with spans whose `path` is the text's designation
   * (see {@link FabricDataFormat.parseArgs}), as a `read` of the same text
   * would (an empty text, for one, is a syntax error, as it is in a `flan`
   * program file).
   *
   * @param {BaseFabricValue} text The text, a `string` or `blob`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {BaseFabricValue} The AST: a `Program` node.
   */
  _model_parse(text, keywords = null) {
    return this._prot_inFormat(() => {
      const args = FabricDataFormat.parseArgs(text, keywords);

      return this.parseWhole(args.text, args.path);
    });
  }

  /**
   * Applies the model method `read`: reads the whole rest of an input stream
   * as a Flan program, and gives its AST. The input is then at its end.
   *
   * @param {BaseFabricValue} stream The stream, an `InputStream`.
   * @returns {BaseFabricValue} The AST: a `Program` node.
   */
  _model_read(stream) {
    const input = FabricDataFormat.inputStreamArg('read', 1, stream);

    return this._prot_inFormat(
      () => input.readWhole(FlanCodeDataFormat.#PARSER));
  }

  //
  // Static members
  //

  /** @type {string} The format's name. */
  static NAME = 'flanCode';

  /**
   * @type {StreamParser} The parser a read reads the rest of a stream with:
   * the whole text as a program, located from the stream's origin. A program
   * is never one of a series, so it has no `parseNext()` to speak of.
   */
  static #PARSER = Object.freeze({
    parseNext: () => {
      throw FlanArgError.mustBe('format', 'a format of series');
    },
    parseOne:  (source, path, options) =>
      FlanParser.parseProgram(source, path, options)
  });

  static {
    this._prot_keywordArgs('parse', ['path']);
    Object.freeze(this);
  }
}
