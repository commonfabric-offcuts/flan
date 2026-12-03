import { FabrivalArgumentError } from '@this/error';
import { FlanParser } from '@this/flan-parse';

import { FabricDataFormat } from '#x/FabricDataFormat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/FabricInputStream').StreamParser} StreamParser */

/**
 * Flan code, as a data format: read-only, since nothing writes Flan source
 * from values (yet), so it has a `read` and no `write`. A read takes the
 * whole rest of the input as the text of a Flan program, a block without its
 * braces as a `flan` program file is, and gives its AST, the `Block` node the
 * text parses to, as a value, with spans whose `path` is the stream's name.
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
    return FlanParser.parseBlock(source, path);
  }

  /**
   * Applies the model method `read`: reads the whole rest of an input stream
   * as a Flan program, and gives its AST. The input is then at its end.
   *
   * @param {BaseFabricValue} stream The stream, an `InputStream`.
   * @returns {BaseFabricValue} The AST: a `Block` node.
   */
  _model_read(stream) {
    const input = FabricDataFormat.inputStreamArgument('read', 1, stream);

    return input.readWhole(FlanCodeDataFormat.#PARSER);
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
      throw FabrivalArgumentError.mustBe('format', 'a format of series');
    },
    parseOne:  (source, path, options) =>
      FlanParser.parseBlock(source, path, options)
  });

  static {
    Object.freeze(this);
  }
}
