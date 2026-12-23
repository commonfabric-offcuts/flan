import { FlanRuntimeError } from '@this/error';
import { FlanAst, FreeVariables, VarRef } from '@this/flan-ast';

/**
 * What the command-line tools check of a program before running it: that
 * every variable it mentions is one the run binds.
 */
export class ProgramChecks {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Finds the first variable a program mentions which the run does not
   * bind, in the order the variables first appear (as
   * `FreeVariables.occurrencesOf()` gives them), and gives its error.
   *
   * @param {Parameters<typeof FreeVariables.occurrencesOf>[0]} program The
   *   program: a `Program`, or an expression.
   * @param {Iterable<string>} bound The names the run binds.
   * @param {(name: string) => string} [hintOf] Function that gives text to
   *   add to the message for a name, just before its final period (`''` for
   *   none). By default, {@link ProgramChecks.hintOf}.
   * @returns {?{ message: string, span: ?{ path?: string, start?: number,
   *   length?: number } }} The error for the first variable which is not
   *   bound (its message, and the span of where it is first written, or of the
   *   nearest part around that which has one, or `null` for none), or `null` if
   *   every one is bound.
   */
  static unboundOf(program, bound, hintOf = ProgramChecks.hintOf) {
    const names = new Set(bound);

    for (const variable of FreeVariables.occurrencesOf(program)) {
      const name = variable.name;

      if (!names.has(name)) {
        const message = 'Unbound variable: '
          + `\`${VarRef.referenceTextOf(name)}\`${hintOf(name)}.`;

        return { message, span: FlanAst.nearestSpanOf(program, variable) };
      }
    }

    return null;
  }

  /**
   * Gets the text an unbound variable's error adds for a name, just before
   * its final period: the runtime's hint of what to use instead, for the few
   * names which have one (see `FlanRuntimeError.unboundHintOf()`), and
   * otherwise nothing.
   *
   * @param {string} name The name.
   * @returns {string} The text, possibly empty.
   */
  static hintOf(name) {
    return FlanRuntimeError.unboundHintOf(name);
  }

  static {
    Object.freeze(this);
  }
}
