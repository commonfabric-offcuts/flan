import { FlanArgError } from '@this/error';
import { FlanAst } from '@this/flan-ast';

import { IotaPlan } from '#p/IotaPlan';
import { RewindableInputStreamConstructor } from '#p/RewindableInputStreamConstructor';
import { Translator } from '#p/Translator';
import { ImportSources } from '#x/ImportSources';
import { PreparedExpression } from '#x/PreparedExpression';
import { PreparedTopLevelProgram } from '#x/PreparedTopLevelProgram';

/** @typedef {import('@this/flan-ast').Message} Message */
/** @typedef {import('@this/flan-ast').Block} Block */
/** @typedef {import('@this/flan-ast').Call} Call */
/** @typedef {import('@this/flan-ast').Class} Class */
/** @typedef {import('@this/flan-ast').GuardCheck} GuardCheck */
/** @typedef {import('@this/flan-ast').If} If */
/** @typedef {import('@this/flan-ast').Intrinsics} Intrinsics */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Loop} Loop */
/** @typedef {import('@this/flan-ast').Program} Program */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').IsVoid} IsVoid */
/** @typedef {import('@this/flan-ast').Throw} Throw */
/** @typedef {import('@this/flan-ast').StaticRef} StaticRef */
/** @typedef {import('@this/flan-ast').Super} Super */
/** @typedef {import('@this/flan-ast').SuperConstruct} SuperConstruct */
/** @typedef {import('@this/flan-ast').Try} Try */
/** @typedef {import('@this/flan-ast').VarRef} VarRef */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */

/**
 * @typedef {{ sources?: ImportSources, iotaPlan?: IotaPlan }} PrepareOptions
 * The options of evaluation a program or expression is prepared with:
 * `iotaPlan`, which `iota`s the objects its code makes get
 * (`IotaPlan.PROGRAM`, a program's, by default); and `sources`, the import
 * resolution its imports are bound from, whose intrinsics every `Intrinsics`
 * node is bound to (`ImportSources.CORE`, the `core:` sources alone with the
 * standard intrinsics, by default). A vat's (`Vat#prepareExpression()`,
 * `Vat#prepareProgram()`, and `Vat#prepareTopLevelProgram()`) are its own.
 */

/**
 * The entry point of the language runtime: it makes a parsed program or
 * expression (which is data, and does nothing) ready for evaluation. Preparing
 * one translates it, once, into internal objects which evaluate it; the
 * result evaluates it in any number of environments. Preparing binds what
 * the options of evaluation give: the intrinsics, and what each import
 * imports. An import whose source or name is not there is an error now,
 * before anything is evaluated.
 */
export class FlanRuntime {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Prepares a parsed expression for evaluation. An expression has no
   * imports (only a `Program` has).
   *
   * @param {Literal|VarRef|Call|Message|VoidWrangler|Intrinsics|Block|If
   *   |Loop|FlanFunction|Class|IsVoid|GuardCheck|Try|Throw|Super
   *   |SuperConstruct|StaticRef} expression The expression, an expression
   *   node, as `FlanParser.parseExpression()` gives it.
   * @param {PrepareOptions} [options] The options of evaluation.
   * @returns {PreparedExpression} The expression, ready to evaluate.
   */
  static prepareExpression(expression, options = {}) {
    if (!FlanAst.isExpression(expression)) {
      throw FlanArgError.mustBe('expression',
        'Literal|VarRef|Call|Message|VoidWrangler|Intrinsics|Block|If|Loop'
        + '|Function|IsVoid|GuardCheck');
    }

    return new PreparedExpression(expression,
      FlanRuntime.#translatorFor(options));
  }

  /**
   * Prepares a parsed program whose body is an expression (as `flan` runs
   * one) for evaluation: evaluating it evaluates the body, with the
   * program's imports bound around it.
   *
   * @param {Program} program The program, as `FlanParser.parseProgram()`
   *   gives it.
   * @param {PrepareOptions} [options] The options of evaluation.
   * @returns {PreparedExpression} The program, ready to evaluate.
   * @throws {import('@this/error').FlanRuntimeError} Thrown if an import's
   *   source or name is not there.
   */
  static prepareProgram(program, options = {}) {
    if (program?.kind !== 'program') {
      throw FlanArgError.mustBe('program', 'Program');
    }

    return new PreparedExpression(program,
      FlanRuntime.#translatorFor(options));
  }

  /**
   * Prepares a parsed top-level program, as `fvi` runs one, for running:
   * its body, a function, is run (see `PreparedTopLevelProgram`), with the
   * program's imports bound around it.
   *
   * @param {Program} program The program, as
   *   `FlanParser.parseTopLevelProgram()` gives it.
   * @param {PrepareOptions} [options] The options of evaluation.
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
      iotaPlan = IotaPlan.PROGRAM, sources = ImportSources.CORE, ...rest
    } = options;
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FlanArgError.unknownOption('options', unknown);
    } else if (!(sources instanceof ImportSources)) {
      throw FlanArgError.mustBe('options.sources', 'ImportSources');
    } else if (!(iotaPlan instanceof IotaPlan)) {
      throw FlanArgError.mustBe('options.iotaPlan', 'IotaPlan');
    }

    return new Translator(sources, null, iotaPlan);
  }

  static {
    RewindableInputStreamConstructor.register();
    Object.freeze(this);
  }
}
