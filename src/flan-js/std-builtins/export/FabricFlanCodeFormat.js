import {
  FabricClass, FabricString, FabricSymbol, SystemIotas
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError, SourceName } from '@this/error';
import { FlanParser } from '@this/flan-parse';

import { WholeStreamReader } from '#p/WholeStreamReader';
import { FabricDataFormat } from '#x/FabricDataFormat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/FabricDataFormat').StreamParser} StreamParser */

/**
 * Flan code, as a data format, of class `FlanCodeFormat`: read-only, since
 * nothing writes Flan source from values (yet), so it has `readToEnd` and
 * `parse`, and no `reader` or `write`. `readToEnd` takes the whole rest of the
 * input as the text of a Flan program, a block without its braces as a `flan`
 * program file is, and gives its AST, the `Program` node the text parses to
 * (its imports, and its body, a `Block`), as a value, with spans whose `path`
 * is the stream's name.
 */
export class FabricFlanCodeFormat extends FabricDataFormat {
  /**
   * Constructs an instance.
   */
  constructor() {
    super(SystemIotas.sharedExport(
      FabricDataFormat.SOURCE, FabricFlanCodeFormat.NAME));
  }

  //
  // Instance members
  //

  /** @override */
  parseWhole(source, path) {
    return FlanParser.parseProgram(source, path);
  }

  /**
   * Applies the model method `parse`: parses a whole text as Flan and gives
   * its AST, with spans whose `path` is the text's designation (see
   * {@link FabricDataFormat.parseArgs}), as `readToEnd` of the same text would
   * (an empty text, for one, is a program with no statements, as it is in a
   * `flan` program file). The keyword `form` says what the text is:
   * `@program` (the default), a program as a `flan` program file is, its
   * body a `Block`;
   * `@topLevel`, a top-level program as `fvi` runs one; or `@expression`, a
   * program whose body is one expression. The keyword `prelude`, a string,
   * is import statements which the program is parsed after, as if it began
   * with them (see the manual's page on `vats`); the imports of them it
   * uses are its own. The keyword `itemName`, a symbol, is for `@topLevel`
   * only: the name the value the program runs against is bound to (`@it`,
   * as `fvi` binds it); without it, the program runs against no value.
   *
   * @param {BaseFabricValue} text The text, a `string` or `blob`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {BaseFabricValue} The AST: a `Program` node.
   */
  _model_parse(text, keywords = null) {
    return this._prot_inFormat(() => {
      // The keyword arguments are checked in key order, and then together.
      const form     = FabricFlanCodeFormat.#formOf(keywords);
      const itemName = FabricFlanCodeFormat.#itemNameOf(keywords);
      const path     = FabricDataFormat.parsePathOf(keywords);
      const prelude  = FabricFlanCodeFormat.#preludeOf(keywords);

      if ((itemName !== null) && (form !== 'topLevel')) {
        throw FlanRuntimeError.optionWrongValue('form',
          '`@topLevel` with `itemName`', `\`@${form}\``, 'keyword');
      }

      const source = FabricDataFormat.parseTextOf(text, path);

      switch (form) {
        case 'topLevel': {
          return FlanParser.parseTopLevelProgram(
            source, path, itemName, prelude);
        }

        case 'expression': {
          const program = FlanParser.parseEvalProgram(
            source, path, prelude);

          if (program.body.kind === 'block') {
            throw FlanRuntimeError.optionWrongValue('form',
              'for one expression', '`@expression` for statements',
              'keyword');
          }

          return program;
        }

        default: {
          return (prelude.length === 0)
            ? this.parseWhole(source, path)
            : FlanParser.parseProgram(source, path, {}, prelude);
        }
      }
    });
  }

  /**
   * Applies the model method `readToEnd`: reads the whole rest of an input
   * stream as a Flan program, and gives its AST. The input is then at its end.
   *
   * @param {BaseFabricValue} stream The stream, an `InputStream` or
   *   `Forwarder`.
   * @returns {BaseFabricValue} The AST: a `Program` node.
   */
  _model_readToEnd(stream) {
    const input = FabricDataFormat.inputStreamArg('readToEnd', 1, stream);

    return this._prot_inFormat(
      () => WholeStreamReader.readWhole(input, FabricFlanCodeFormat.#PARSER));
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'FlanCodeFormat';

  /** @type {FabricClass} The class of these objects, `FlanCodeFormat`. */
  static CLASS = FabricClass.define('FlanCodeFormat', FabricDataFormat.CLASS);

  /** @type {string} The format's name. */
  static NAME = 'flanCode';

  /** @type {ReadonlyArray<string>} The forms `parse` takes. */
  static #FORMS = Object.freeze(['program', 'topLevel', 'expression']);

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

  /**
   * Gets the form a `parse` is of, from its keyword arguments.
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keywords.
   * @returns {string} The form: `program` (without the keyword),
   *   `topLevel`, or `expression`.
   * @throws {FlanRuntimeError} Thrown if `form` is not one of them.
   */
  static #formOf(keywords) {
    const value = keywords?.get('form') ?? null;

    if (value === null) {
      return 'program';
    } else if (!(value instanceof FabricSymbol)) {
      throw FlanRuntimeError.optionClass(
        'form', ['Symbol'], value.className, 'keyword');
    } else if (!FabricFlanCodeFormat.#FORMS.includes(value.string)) {
      throw FlanRuntimeError.optionWrongValue('form',
        '`@program`, `@topLevel`, or `@expression`',
        `\`@${value.string}\``, 'keyword');
    }

    return value.string;
  }

  /**
   * Gets the imports of the prelude a `parse` is given, from its keyword
   * arguments.
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keywords.
   * @returns {Array<*>} The imports: none, without the keyword.
   * @throws {FlanRuntimeError} Thrown if `prelude` is not a string.
   */
  static #preludeOf(keywords) {
    const value = keywords?.get('prelude') ?? null;

    if (value === null) {
      return [];
    } else if (!(value instanceof FabricString)) {
      throw FlanRuntimeError.optionClass(
        'prelude', ['String'], value.className, 'keyword');
    }

    return FlanParser.parseImports(value.text, SourceName.PRELUDE);
  }

  /**
   * Gets the name a top-level program's value is bound to, from a `parse`'s
   * keyword arguments.
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keywords.
   * @returns {?string} The name, or `null` without the keyword.
   * @throws {FlanRuntimeError} Thrown if `itemName` is not a symbol.
   */
  static #itemNameOf(keywords) {
    const value = keywords?.get('itemName') ?? null;

    if (value === null) {
      return null;
    } else if (!(value instanceof FabricSymbol)) {
      throw FlanRuntimeError.optionClass(
        'itemName', ['Symbol'], value.className, 'keyword');
    }

    return value.string;
  }

  static {
    this._prot_keywordArgs('parse', ['path', 'form', 'prelude', 'itemName']);
    Object.freeze(this);
  }
}
