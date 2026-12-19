import { FlanInternalError, FlanRuntimeError } from '@this/error';
import { VarRef } from '@this/flan-ast';

import { Cell } from '#p/Cell';
import { Environment } from '#p/Environment';
import { Evaluation } from '#p/Evaluation';
import { GuardCheck } from '#p/GuardCheck';
import { GuardedCell } from '#p/GuardedCell';

/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */
/** @typedef {import('#p/LexicalScope').SlotRef} SlotRef */

/**
 * The executable form of a `VarSet`: what evaluating an assignment does,
 * which is to evaluate its expression, which must produce a value (unless the
 * assignment is optional, where `void` may be given to a variable declared
 * optional), and store it into its statically resolved slot (directly in
 * `frame.locals` for an uncaptured local `let`, or through a shared
 * {@link Cell} or {@link GuardedCell} for a captured or guarded `let`,
 * instance/static variable, or external cell). One of the internal objects
 * that `Translator` makes from a parsed program.
 */
export class VarSetExec {
  /** @type {string} The name, which may be any string. */
  #name;

  /**
   * @type {'localValue'|'localCell'|'guardedLocalCell'|'checkedLocalCell'
   *   |'initGuardedLocalCell'|'captureCell'|'guardedCaptureCell'
   *   |'checkedCaptureCell'|'initGuardedCaptureCell'
   *   |'bindPendingGuardedCaptureCell'|'slotCheckedCaptureCell'
   *   |'external'|'notMutable'}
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
   * @type {?ExpressionExec} The guard expression to evaluate and check a
   * `const` class member's initializer against, or `null` for none.
   */
  #guard;

  /**
   * @type {number} Hidden local slot holding a pre-evaluated `const` class
   * member guard (for constructor-body or static-block assignments), or `-1`
   * for none.
   */
  #guardSlot;

  /**
   * @type {?FlanSpan} The span to report a guard check error with (for
   * `GuardedCell` writes and `const` class member checks), or `null` for none.
   */
  #checkSpan;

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
   * @param {?ExpressionExec} [guard] The translated guard expression for a
   *   guarded class member's initializer, or `null` (the default) for none.
   * @param {?FlanSpan} [checkSpan] The span to report a guard check error with
   *   when `guard` or `guardSlot` is given (or for a guarded initializer), or
   *   `null` (the default) to use `span`.
   * @param {number} [guardSlot] Hidden local slot holding a pre-evaluated
   *   guard for a guarded `const` class member, or `-1` (the default) for none.
   * @param {boolean} [pendingGuardedArg] Whether this is a constructor
   *   argument's synthetic binding into a deferred guarded `let` member cell
   *   before its declaration runs (`false` by default).
   */
  constructor(name, slotRef, expr, span, opt = false, use = null, guard = null,
      checkSpan = null, guardSlot = -1, pendingGuardedArg = false) {
    this.#name      = name;
    this.#slot      = slotRef.slot;
    this.#varOpt    = slotRef.opt;
    this.#expr      = expr;
    this.#span      = span;
    this.#opt       = opt;
    this.#use       = use ?? VarSetExec.#VALUE_USE;
    this.#guard     = guard;
    this.#guardSlot = guardSlot;
    this.#checkSpan = checkSpan ?? span;

    if (!slotRef.mutable) {
      this.#kind = 'notMutable';
    } else if (slotRef.kind === 'external') {
      this.#kind = 'external';
    } else if (slotRef.kind === 'localValue') {
      this.#kind = 'localValue';
    } else if (slotRef.kind === 'localCell') {
      if (guard !== null) {
        this.#kind = slotRef.guarded
          ? 'initGuardedLocalCell'
          : 'checkedLocalCell';
      } else {
        this.#kind = slotRef.guarded ? 'guardedLocalCell' : 'localCell';
      }
    } else if (slotRef.kind === 'captureCell') {
      if (guardSlot !== -1) {
        this.#kind = 'slotCheckedCaptureCell';
      } else if (guard !== null) {
        this.#kind = slotRef.guarded
          ? 'initGuardedCaptureCell'
          : 'checkedCaptureCell';
      } else if (pendingGuardedArg && slotRef.guarded) {
        this.#kind = 'bindPendingGuardedCaptureCell';
      } else {
        this.#kind = slotRef.guarded ? 'guardedCaptureCell' : 'captureCell';
      }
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
   * target slot or cell. A runtime error carries the assignment's span, if it
   * does not have one already.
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

        case 'guardedLocalCell': {
          this.#assignGuardedCell(frame.locals[this.#slot], frame);
          break;
        }

        case 'checkedLocalCell': {
          this.#assignCheckedCell(frame.locals[this.#slot], frame);
          break;
        }

        case 'initGuardedLocalCell': {
          this.#initGuardedCell(frame.locals[this.#slot], frame);
          break;
        }

        case 'captureCell': {
          this.#assignCell(frame.captures[this.#slot], frame);
          break;
        }

        case 'guardedCaptureCell': {
          this.#assignGuardedCell(frame.captures[this.#slot], frame);
          break;
        }

        case 'checkedCaptureCell': {
          this.#assignCheckedCell(frame.captures[this.#slot], frame);
          break;
        }

        case 'initGuardedCaptureCell': {
          this.#initGuardedCell(frame.captures[this.#slot], frame);
          break;
        }

        case 'bindPendingGuardedCaptureCell': {
          this.#bindPendingGuardedCell(frame.captures[this.#slot], frame);
          break;
        }

        case 'slotCheckedCaptureCell': {
          this.#assignSlotCheckedCell(frame.captures[this.#slot], frame);
          break;
        }

        case 'external': {
          const bound = frame.captures[this.#slot];

          if (bound === Environment.UNBOUND) {
            throw FlanRuntimeError.unboundVariable(
              VarRef.referenceTextOf(this.#name));
          } else if (bound instanceof GuardedCell) {
            this.#assignGuardedCell(bound, frame);
            break;
          } else if (!(bound instanceof Cell)) {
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
   * Promotes this assignment from an unboxed local value to a {@link Cell},
   * called by `LexicalScope` during translation when a nested closure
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
   * Evaluates the expression and assigns it to an unguarded {@link Cell}.
   *
   * @param {Cell} cell The cell.
   * @param {ExecFrame} frame The activation frame.
   */
  #assignCell(cell, frame) {
    if (this.#opt && cell.opt) {
      cell.value = this.#expr.evaluateElseNull(frame);
    } else {
      const use = this.#opt ? VarSetExec.#NOT_OPT_USE : this.#use;

      cell.value = Evaluation.valueOf(this.#expr, frame, use);
    }
  }

  /**
   * Evaluates the expression and assigns it through a {@link GuardedCell}'s
   * checking store.
   *
   * @param {GuardedCell} cell The guarded cell.
   * @param {ExecFrame} frame The activation frame.
   */
  #assignGuardedCell(cell, frame) {
    let value;

    if (this.#opt && cell.opt) {
      value = this.#expr.evaluateElseNull(frame);
    } else {
      const use = this.#opt ? VarSetExec.#NOT_OPT_USE : this.#use;

      value = Evaluation.valueOf(this.#expr, frame, use);
    }

    cell.setChecked(value, this.#checkSpan);
  }

  /**
   * Evaluates a guarded `let` class member's guard first (failing at the
   * guard's span if unbound or `void`), evaluates the initializer expression,
   * and initializes the deferred {@link GuardedCell} with both guard and value
   * (checking any non-`void` value at `#checkSpan`).
   *
   * @param {GuardedCell} cell The deferred guarded cell.
   * @param {ExecFrame} frame The activation frame.
   */
  #initGuardedCell(cell, frame) {
    const guardExpr = /** @type {ExpressionExec} */ (this.#guard);
    const guardSpan = guardExpr.span ?? this.#span;
    let   guard;

    try {
      guard = Evaluation.valueOf(guardExpr, frame, VarSetExec.#GUARD_USE);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, guardSpan);
    }

    let value;

    if (this.#opt && cell.opt) {
      value = this.#expr.evaluateElseNull(frame);
    } else {
      const use = this.#opt ? VarSetExec.#NOT_OPT_USE : this.#use;

      value = Evaluation.valueOf(this.#expr, frame, use);
    }

    cell.initWithValue(guard, value, this.#checkSpan);
  }

  /**
   * Stores a constructor argument's value on a deferred {@link GuardedCell}
   * before its declaration runs (checked when `MemberGuardExec.initCell` sets
   * the guard).
   *
   * @param {GuardedCell} cell The deferred guarded cell.
   * @param {ExecFrame} frame The activation frame.
   */
  #bindPendingGuardedCell(cell, frame) {
    let value;

    if (this.#opt && cell.opt) {
      value = this.#expr.evaluateElseNull(frame);
    } else {
      const use = this.#opt ? VarSetExec.#NOT_OPT_USE : this.#use;

      value = Evaluation.valueOf(this.#expr, frame, use);
    }

    cell.bindPendingArg(value);
  }

  /**
   * Evaluates a guarded `const` class member's guard first (failing at the
   * guard's span if unbound or `void`), evaluates the assigned expression,
   * checks any non-`void` value against the guard at `#checkSpan`, and stores
   * it into the member's {@link Cell}.
   *
   * @param {Cell} cell The cell.
   * @param {ExecFrame} frame The activation frame.
   */
  #assignCheckedCell(cell, frame) {
    const guardExpr = /** @type {ExpressionExec} */ (this.#guard);
    const guardSpan = guardExpr.span ?? this.#span;
    let   guard;

    try {
      guard = Evaluation.valueOf(guardExpr, frame, VarSetExec.#GUARD_USE);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, guardSpan);
    }

    let value;

    if (this.#opt && cell.opt) {
      value = this.#expr.evaluateElseNull(frame);
    } else {
      const use = this.#opt ? VarSetExec.#NOT_OPT_USE : this.#use;

      value = Evaluation.valueOf(this.#expr, frame, use);
    }

    if (value !== null) {
      GuardCheck.check(guard, value, this.#checkSpan);
    }

    cell.value = value;
  }

  /**
   * Evaluates the assigned expression, checks any non-`void` value against the
   * pre-evaluated guard held in `frame.locals[#guardSlot]` at `#checkSpan`,
   * and stores it into the member's {@link Cell}.
   *
   * @param {Cell} cell The cell.
   * @param {ExecFrame} frame The activation frame.
   */
  #assignSlotCheckedCell(cell, frame) {
    const guard = frame.locals[this.#guardSlot];
    let   value;

    if (this.#opt && cell.opt) {
      value = this.#expr.evaluateElseNull(frame);
    } else {
      const use = this.#opt ? VarSetExec.#NOT_OPT_USE : this.#use;

      value = Evaluation.valueOf(this.#expr, frame, use);
    }

    if (value !== null) {
      GuardCheck.check(guard, value, this.#checkSpan);
    }

    cell.value = value;
  }

  //
  // Static members
  //

  /**
   * @type {string} What a guard expression is for, in the error for one which
   * produces `void`.
   */
  static #GUARD_USE = 'the receiver of a method call';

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
