import { FlanInternalError, FlanRuntimeError } from '@this/error';
import { VarRef } from '@this/flan-ast';

import { Evaluation } from '#p/Evaluation';
import { Variable } from '#p/Variable';

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */
/** @typedef {import('#p/LexicalScope').SlotRef} SlotRef */
/** @typedef {import('#p/TypedVariable').TypedVariable} TypedVariable */

/**
 * The executable form of a `VarSet`: what evaluating an assignment does,
 * which is to evaluate its expression, which must produce a value (unless the
 * assignment is optional, where `void` may be given to a variable declared
 * optional), and store it into its statically resolved slot (directly in
 * `frame.locals` for an uncaptured local `let`, or through a shared
 * {@link Variable} cell for a captured `let`, instance/static variable, or
 * external variable). One of the internal objects that `Translator` makes from
 * a parsed program.
 */
export class VarSetExec {
  /** @type {string} The name, which may be any string. */
  #name;

  /**
   * @type {'localValue'|'localCell'|'typedLocalCell'|'captureCell'
   *   |'typedCaptureCell'|'external'|'notMutable'}
   * How the target binding is written.
   */
  #kind;

  /**
   * @type {number} The slot index in `locals` or `captures` (`-1` if not
   * mutable).
   */
  #slot;

  /**
   * @type {boolean} For an uncaptured local `let` (`localValue`), whether the
   * variable was declared optional (`let ?<name>`).
   */
  #varOpt;

  /** @type {ExpressionExec} The expression. */
  #expr;

  /** @type {boolean} Whether the assignment may give the variable `void`. */
  #opt;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * @type {string} What the value is for, with its article, in the error for
   * an expression which produces none.
   */
  #use;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name assigned.
   * @param {SlotRef} slotRef The target binding's resolved slot.
   * @param {ExpressionExec} expr The assignment's expression, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {boolean} [opt] Whether the assignment may give the variable
   *   `void` (`false` by default).
   * @param {?string} [use] What the value is for, with its article, in the
   *   error for an expression which produces none, or `null` (the default)
   *   for an assignment's.
   */
  constructor(name, slotRef, expr, span, opt = false, use = null) {
    this.#name   = name;
    this.#slot   = slotRef.slot;
    this.#varOpt = slotRef.opt;
    this.#expr   = expr;
    this.#span   = span;
    this.#opt    = opt;
    this.#use    = use ?? VarSetExec.#VALUE_USE;

    if (!slotRef.mutable) {
      this.#kind = 'notMutable';
    } else if (slotRef.kind === 'external') {
      this.#kind = 'external';
    } else if (slotRef.kind === 'localValue') {
      this.#kind = 'localValue';
    } else if (slotRef.kind === 'localCell') {
      this.#kind = slotRef.typed ? 'typedLocalCell' : 'localCell';
    } else if (slotRef.kind === 'captureCell') {
      this.#kind = slotRef.typed ? 'typedCaptureCell' : 'captureCell';
    } else {
      throw FlanInternalError.unexpectedState(
        `mutable binding \`${name}\` resolved to slot kind `
        + `\`${slotRef.kind}\``);
    }

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Evaluates the expression in the given frame, and stores its value in the
   * target slot or variable cell. A runtime error carries the assignment's
   * span, if it does not have one already.
   *
   * @param {ExecFrame} frame The activation frame.
   * @throws {FlanRuntimeError} Thrown if the name is not bound to a
   *   variable, or the expression fails, or it produces `void` where that is
   *   not allowed: unless the assignment is optional, or the variable is
   *   not declared optional.
   */
  execute(frame) {
    try {
      switch (this.#kind) {
        case 'localValue': {
          if (this.#opt && this.#varOpt) {
            frame.locals[this.#slot] = this.#expr.evaluateElseNull(frame);
          } else {
            const use = this.#opt ? VarSetExec.#NOT_OPT_USE : this.#use;

            frame.locals[this.#slot] =
              Evaluation.valueOf(this.#expr, frame, use);
          }
          break;
        }

        case 'localCell': {
          this.#assignCell(frame.locals[this.#slot], frame);
          break;
        }

        case 'typedLocalCell': {
          this.#assignTypedCell(frame.locals[this.#slot], frame);
          break;
        }

        case 'captureCell': {
          this.#assignCell(frame.captures[this.#slot], frame);
          break;
        }

        case 'typedCaptureCell': {
          this.#assignTypedCell(frame.captures[this.#slot], frame);
          break;
        }

        case 'external': {
          const bound = frame.captures[this.#slot];

          if (!(bound instanceof Variable)) {
            throw FlanRuntimeError.notAVariable(
              VarRef.referenceTextOf(this.#name));
          }

          this.#assignCell(bound, frame);
          break;
        }

        default: {
          throw FlanRuntimeError.notAVariable(
            VarRef.referenceTextOf(this.#name));
        }
      }
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Promotes this assignment from an unboxed local value to a {@link Variable}
   * cell, called by `LexicalScope` during translation when a nested closure
   * captures the binding.
   */
  promoteToCell() {
    if (this.#kind !== 'localValue') {
      throw FlanInternalError.unexpectedState(
        `cannot promote \`VarSetExec\` of kind \`${this.#kind}\` to a cell`);
    }

    this.#kind = 'localCell';
  }

  /**
   * Evaluates the expression and assigns it to an untyped {@link Variable}
   * cell.
   *
   * @param {Variable} variable The cell.
   * @param {ExecFrame} frame The activation frame.
   */
  #assignCell(variable, frame) {
    if (this.#opt && variable.opt) {
      variable.value = this.#expr.evaluateElseNull(frame);
    } else {
      const use = this.#opt ? VarSetExec.#NOT_OPT_USE : this.#use;

      variable.value = Evaluation.valueOf(this.#expr, frame, use);
    }
  }

  /**
   * Evaluates the expression and assigns it through a {@link TypedVariable}
   * cell's checking store.
   *
   * @param {TypedVariable} variable The typed cell.
   * @param {ExecFrame} frame The activation frame.
   */
  #assignTypedCell(variable, frame) {
    let value;

    if (this.#opt && variable.opt) {
      value = this.#expr.evaluateElseNull(frame);
    } else {
      const use = this.#opt ? VarSetExec.#NOT_OPT_USE : this.#use;

      value = Evaluation.valueOf(this.#expr, frame, use);
    }

    variable.setChecked(value, this.#span);
  }

  //
  // Static members
  //

  /**
   * @type {string} What an assignment's value is for, with its article, in
   * the error for an expression which produces none.
   */
  static #VALUE_USE = 'the value of an assignment';

  /**
   * @type {string} What an optional assignment's value is for, when its
   * variable is not declared optional, in the error for an expression which
   * produces none. (A parsed program never makes such an assignment: the
   * parser rejects it.)
   */
  static #NOT_OPT_USE =
    'the value of a variable not declared with `?`';

  static {
    Object.freeze(this);
  }
}
