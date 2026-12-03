import { FabrivalArgumentError } from '@this/error';

import { Translator } from '#p/Translator';
import { Environment } from '#x/Environment';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {import('#p/StatementSequenceExec').StatementSequenceExec}
 * StatementSequenceExec
 */
/** @typedef {import('@this/flan-ast').StatementSequence} StatementSequence */

/**
 * A parsed statement sequence made ready for evaluation, in any number of
 * environments: what `FlanRuntime.prepareStatementSequence()` returns. Its
 * statements are evaluated in order in one scope, per the manual's Flan page,
 * each `const` binding its name for the statements after it.
 */
export class PreparedStatementSequence {
  /** @type {StatementSequenceExec} The program, translated. */
  #exec;

  /**
   * Constructs an instance. Use `FlanRuntime.prepareStatementSequence()` rather
   * than calling this directly.
   *
   * @param {StatementSequence} program The program.
   */
  constructor(program) {
    if (program?.kind !== 'statementSequence') {
      throw FabrivalArgumentError.mustBe('program', 'StatementSequence');
    }

    this.#exec = Translator.translateStatementSequence(program);
    Object.freeze(this);
  }

  /**
   * Evaluates the statements in order, starting in the given environment,
   * and yields the result of each expression as it is produced: its value,
   * or `null` if it produces none. A declaration yields nothing: its
   * expression is evaluated, and the statements after it are evaluated in an
   * environment with its name bound to the value. A statement is evaluated
   * when its turn comes and not before, so what a statement does (printing,
   * say) happens between the results on either side of it.
   * A statement which fails throws its runtime error from the iteration,
   * and the statements after it are not evaluated.
   *
   * @param {Environment} env The environment, which must bind every name
   *   which `FreeVariables.of()` gives for the program.
   * @yields {?BaseFabricValue} Each expression's result, or `null` for one
   *   which produces `void`.
   */
  *results(env) {
    if (!(env instanceof Environment)) {
      throw FabrivalArgumentError.mustBe('env', 'Environment');
    }

    yield* this.#exec.results(env);
  }

  static {
    Object.freeze(this);
  }
}
