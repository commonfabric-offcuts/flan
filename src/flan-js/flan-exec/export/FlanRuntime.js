import { FlanArgError } from '@this/error';
import { FlanAst } from '@this/flan-ast';

import { ErrorValues } from '#p/ErrorValues';
import { MethodCaller } from '#p/MethodCaller';
import { Translator } from '#p/Translator';
import { ImportSources } from '#x/ImportSources';
import { PreparedExpression } from '#x/PreparedExpression';
import { PreparedTopLevelProgram } from '#x/PreparedTopLevelProgram';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */
/** @typedef {import('@this/flan-ast').Message} Message */
/** @typedef {import('@this/flan-ast').Block} Block */
/** @typedef {import('@this/flan-ast').Call} Call */
/** @typedef {import('@this/flan-ast').Class} Class */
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
 * @typedef {{ sources?: ImportSources }} PrepareOptions
 * The parameters of evaluation a program or expression is prepared with:
 * `sources`, the import resolution its imports are bound from, whose
 * intrinsics every `Intrinsics` node is bound to (`ImportSources.CORE`,
 * the `core:` sources alone with the standard intrinsics, by default). A
 * vat's (`Vat#prepareExpression()`, `Vat#prepareProgram()`, and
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

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /**
   * Calls a method of a value, as a program's call of it does (`x.m(...)`):
   * for a host which uses the language's objects as a program would, such
   * as `fvi` reading its input with a data format's `read`. The arguments
   * and the result are as the call's in a program; an error is the
   * program's would be, before any of the program's handling (a runtime or
   * syntax error, not an `Error`).
   *
   * @param {BaseFabricValue} receiver The receiver.
   * @param {string} name The method's name.
   * @param {ReadonlyArray<BaseFabricValue>} [args] The positional
   *   arguments; none by default.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` (the default) for none.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  static callMethod(receiver, name, args = [], keywords = null) {
    return new MethodCaller(name).invoke(
      receiver, args, keywords ?? FlanRuntime.#NO_KEYWORDS);
  }

  /**
   * Gets the problem of an error a host met outside any program's
   * evaluation (one of its own reading, say), as the `Error` a program
   * would have been given for it has it: the system problem's pickle,
   * `core.problem.<name>@1`, its payload a record of the problem's facts;
   * for a syntax error, `NotWellFormed`, of the syntax error's facts. So a
   * host can render it as it renders one which reached it as an `Error`.
   *
   * @param {*} error The error.
   * @returns {?FabricPickle} The problem, or `null` if the error is neither
   *   a syntax error nor a runtime error which is a catalogued problem.
   */
  static problemOf(error) {
    return ErrorValues.problemOfElseNull(error);
  }

  /**
   * Prepares a parsed expression for evaluation. An expression has no
   * imports (only a `Program` has).
   *
   * @param {Literal|VarRef|Call|Message|VoidWrangler|Intrinsics|Block|If
   *   |Loop|FlanFunction|Class|IsVoid|Try|Throw|Super|SuperConstruct|StaticRef}
   *   expression The expression, an expression node, as
   *   `FlanParser.parseExpression()` gives it.
   * @param {PrepareOptions} [options] The parameters of evaluation.
   * @returns {PreparedExpression} The expression, ready to evaluate.
   */
  static prepareExpression(expression, options = {}) {
    if (!FlanAst.isExpression(expression)) {
      throw FlanArgError.mustBe('expression',
        'Literal|VarRef|Call|Message|VoidWrangler|Intrinsics|Block|If|Loop'
        + '|Function|IsVoid');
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
   * @param {PrepareOptions} [options] The parameters of evaluation.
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

    const { sources = ImportSources.CORE, ...rest } = options;
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FlanArgError.unknownOption('options', unknown[0]);
    } else if (!(sources instanceof ImportSources)) {
      throw FlanArgError.mustBe('options.sources', 'ImportSources');
    }

    return new Translator(sources);
  }

  static {
    Object.freeze(this);
  }
}
