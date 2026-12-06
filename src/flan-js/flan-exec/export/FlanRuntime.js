import { FlanArgError } from '@this/error';
import { FabricIntrinsics } from '@this/std-core';

import { Translator } from '#p/Translator';
import { ImportSources } from '#x/ImportSources';
import { PreparedExpression } from '#x/PreparedExpression';
import { PreparedTopLevelProgram } from '#x/PreparedTopLevelProgram';

/** @typedef {import('@this/flan-ast').Apply} Apply */
/** @typedef {import('@this/flan-ast').Block} Block */
/** @typedef {import('@this/flan-ast').Call} Call */
/** @typedef {import('@this/flan-ast').If} If */
/** @typedef {import('@this/flan-ast').Intrinsics} Intrinsics */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Loop} Loop */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').IsVoid} IsVoid */
/** @typedef {import('@this/flan-ast').VarRef} VarRef */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */

/**
 * @typedef {{ intrinsics?: FabricIntrinsics, sources?: ImportSources }}
 *   PrepareOptions
 * The parameters of evaluation a program or expression is prepared with:
 * `intrinsics`, the intrinsics, which every `Intrinsics` node is bound to
 * (`FabricIntrinsics.STANDARD` by default); and `sources`, the import
 * sources its imports are bound from (`ImportSources.CORE`, the `core:`
 * sources alone, by default). A vat's (`Vat#prepareExpression()` and
 * `Vat#prepareTopLevelProgram()`) are its own.
 */

/**
 * The entry point of the language runtime: it makes a parsed program or
 * expression (which is data, and does nothing) ready for evaluation. Preparing
 * one translates it, once, into internal objects which evaluate it; the
 * result evaluates it in any number of environments. Preparing binds what
 * the parameters of evaluation give: the intrinsics, and what each import
 * imports. An import whose source or name is not there is an error now,
 * before anything is evaluated.
 */
export class FlanRuntime {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Prepares a parsed expression for evaluation.
   *
   * @param {Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If
   *   |Loop|FlanFunction|IsVoid}
   *   expression The expression, an expression node, as
   *   `FlanParser.parseExpression()` gives it.
   * @param {PrepareOptions} [options] The parameters of evaluation.
   * @returns {PreparedExpression} The expression, ready to evaluate.
   * @throws {import('@this/error').FlanRuntimeError} Thrown if an import's
   *   source or name is not there.
   */
  static prepareExpression(expression, options = {}) {
    return new PreparedExpression(expression,
      FlanRuntime.#translatorFor(options));
  }

  /**
   * Prepares a parsed top-level program for running.
   *
   * @param {FlanFunction} program The program, as
   *   `FlanParser.parseTopLevelProgram()` gives it.
   * @param {PrepareOptions} [options] The parameters of evaluation.
   * @returns {PreparedTopLevelProgram} The program, ready to run.
   * @throws {import('@this/error').FlanRuntimeError} Thrown if an import's
   *   source or name is not there.
   */
  static prepareTopLevelProgram(program, options = {}) {
    return new PreparedTopLevelProgram(program,
      FlanRuntime.#translatorFor(options));
  }

  /**
   * Makes the translator for the given options.
   *
   * @param {PrepareOptions} options The options.
   * @returns {Translator} The translator.
   */
  static #translatorFor(options) {
    if ((options === null) || (typeof options !== 'object')) {
      throw FlanArgError.mustBe('options', 'object');
    }

    const {
      intrinsics = FabricIntrinsics.STANDARD,
      sources = ImportSources.CORE,
      ...rest
    } = options;
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FlanArgError.unknownOption('options', unknown[0]);
    } else if (!(intrinsics instanceof FabricIntrinsics)) {
      throw FlanArgError.mustBe('options.intrinsics', 'FabricIntrinsics');
    } else if (!(sources instanceof ImportSources)) {
      throw FlanArgError.mustBe('options.sources', 'ImportSources');
    }

    return new Translator(intrinsics, sources);
  }

  static {
    Object.freeze(this);
  }
}
