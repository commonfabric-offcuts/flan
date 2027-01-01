import { FlanRuntimeError } from '@this/error';
import { FlanAst, UnboundNames, VarRef } from '@this/flan-ast';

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
   * Finds the variables a program mentions which the run does not bind, in the
   * order they first appear (as `UnboundNames.allOf()` gives them), and gives
   * the error of each.
   *
   * @param {Parameters<typeof UnboundNames.allOf>[0]} program The program: a
   *   `Program`, or an expression.
   * @param {Iterable<string>} bound The names the run binds.
   * @param {(name: string) => string} [hintOf] Function that gives text to
   *   add to the message for a name, just before its final period (`''` for
   *   none). By default, {@link ProgramChecks.hintOf}.
   * @returns {Array<{ message: string, span: ?{ path?: string,
   *   start?: number, length?: number } }>} The error for each variable which
   *   is not bound: its message, and the span of where it is first written, or
   *   of the nearest part around that which has one, or `null` for none.
   */
  static allUnboundOf(program, bound, hintOf = ProgramChecks.hintOf) {
    const names  = new Set(bound);
    const spanOf = FlanAst.nearestSpanGetterOf(program);

    return UnboundNames.allOf(program, (name) => names.has(name))
      .map((variable) => {
        const { id } = variable;
        const hint   = (typeof id === 'string') ? hintOf(id) : '';

        return {
          message: 'Unbound variable: '
            + `\`${VarRef.variableTextOf(id)}\`${hint}.`,
          span: spanOf(variable)
        };
      });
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
