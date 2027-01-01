import { AstWalk } from '#p/AstWalk';
import { Block } from '#x/Block';

/** @typedef {import('#x/Call').Call} Call */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/**
 * The calls of a block's breaker which are in tail position in the block,
 * found from the tree's structure alone, for evaluating them without the
 * breaker: such a call, `#ident("break k").break(v)` (as `return v` and
 * `break k v` are written), ends the block with `v` just as the block
 * producing `v` as its result would, so it can be evaluated that way, with
 * no escape thrown and caught. The block itself needs no breaker at all when
 * every reference to its breaker is such a call.
 *
 * A position is a tail position of the block if what is evaluated there is
 * the last thing the block evaluates, and its value (or the escape made
 * there) is what the block produces: the block's result; the result of a
 * block (with no breaker of its own) in tail position, or, if it has no
 * result, its last statement, when moving that statement into the result's
 * place cannot change what the block produces (see {@link #isTailForm});
 * the `then` and `else` of an `if` in tail position; and the body and the
 * handler of a `try` in tail position (its `finally` expression, if any, is
 * evaluated after the `try`'s value is produced either way). Nothing within
 * a loop, a `finally` expression, a block with a breaker of its own, a
 * function, or any other node is in tail position.
 *
 * A call with no value is another matter where a result on its way out must be
 * a value (one not marked `=> ?`): it leaves that result, which has no say in
 * it, where the same `void` as the result itself is an error. So such a call is
 * left out, as if it weren't in tail position.
 *
 * A breaker's call is one of the form the parser makes: a call of the method
 * `break`, with at most one argument and no keyword arguments, on a
 * reference to the breaker's name which no declaration inside the block
 * hides. If a declaration inside the block hides the name at a call in tail
 * position, nothing is found, and the block is evaluated as written.
 */
export class TailBreaks {
  /** @type {Readonly<Set<Call>>} The breaker's calls in tail position. */
  #calls;

  /**
   * @type {Readonly<Set<Block>>} The blocks (the block itself among them, or
   * blocks in its tail positions) whose last statement is in tail position,
   * evaluated as if it were the block's result.
   */
  #moved;

  /**
   * @type {boolean} Whether the breaker is referred to other than by the
   * calls in tail position.
   */
  #needsBreaker;

  /**
   * Constructs an instance.
   *
   * @param {Readonly<Set<Call>>} calls The breaker's calls in tail position.
   * @param {Readonly<Set<Block>>} moved The blocks whose last statement is in
   *   tail position.
   * @param {boolean} needsBreaker Whether the breaker is referred to other
   *   than by those calls.
   */
  constructor(calls, moved, needsBreaker) {
    this.#calls        = calls;
    this.#moved        = moved;
    this.#needsBreaker = needsBreaker;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {Readonly<Set<Call>>} The breaker's calls in tail position. */
  get calls() {
    return this.#calls;
  }

  /**
   * @returns {Readonly<Set<Block>>} The blocks whose last statement is in tail
   * position.
   */
  get moved() {
    return this.#moved;
  }

  /**
   * @returns {boolean} Whether the breaker is referred to other than by the
   * calls in tail position.
   */
  get needsBreaker() {
    return this.#needsBreaker;
  }

  //
  // Static members
  //

  /**
   * Finds the calls of a block's breaker in tail position in the block.
   *
   * @param {Block} block The block.
   * @param {boolean} mayBeVoid Whether what the block produces as its result
   *   may be `void`.
   * @returns {?TailBreaks} What was found, or `null` if the block has no
   *   breaker or no call of it in tail position.
   */
  static of(block, mayBeVoid) {
    const name = block.breakerName;

    if (name === null) {
      return null;
    }

    /** @type {Set<Call>} */
    const calls = new Set();
    /** @type {Set<Block>} */
    const moved = new Set();

    TailBreaks.#blockTail(block, name, mayBeVoid, calls, moved);

    if (calls.size === 0) {
      return null;
    }

    // The references to the breaker: a walk of the block's contents as a
    // block with no breaker, so that a reference which no declaration inside
    // hides is to this block's breaker.
    const targets  = new Set([...calls].map((c) => c.target));
    const contents = Block.of([...block.statements], block.result,
      block.span, null, [...block.vars], [...block.funcs]);
    let   hidden   = false;
    let   others   = false;

    AstWalk.firstOf(contents, null, new Set(), null,
      (node, path_unused, shadow) => {
        if ((node.kind === 'varRef') && (node.name === name)) {
          if (/** @type {Set<string>} */ (shadow).has(name)) {
            if (targets.has(node)) {
              hidden = true;
            }
          } else if (!targets.has(node)) {
            others = true;
          }
        }

        return null;
      });

    if (hidden) {
      return null;
    }

    return new TailBreaks(calls, moved, others);
  }

  /**
   * Finds the breaker's calls in tail position in a block (the breaker's own,
   * or one with no breaker of its own in tail position).
   *
   * @param {Block} block The block.
   * @param {string} name The breaker's name.
   * @param {boolean} mayBeVoid Whether the value here may be `void`.
   * @param {Set<Call>} calls Where to add the calls found.
   * @param {Set<Block>} moved Where to add the blocks whose last statement is
   *   in tail position.
   */
  static #blockTail(block, name, mayBeVoid, calls, moved) {
    if (block.result !== null) {
      TailBreaks.#tail(block.result, name, mayBeVoid, calls, moved);
      return;
    }

    const { statements } = block;
    const last           = statements[statements.length - 1];

    if ((last === undefined)
        || !TailBreaks.#isTailForm(last, name, mayBeVoid)) {
      return;
    }

    const lastCalls = new Set();
    const lastMoved = new Set();

    TailBreaks.#tail(last, name, mayBeVoid, lastCalls, lastMoved);

    if (lastCalls.size !== 0) {
      moved.add(block);

      for (const c of lastCalls) {
        calls.add(c);
      }

      for (const b of lastMoved) {
        moved.add(b);
      }
    }
  }

  /**
   * Finds the breaker's calls in tail position in an expression which is
   * itself in tail position.
   *
   * @param {FlanNode} node The expression.
   * @param {string} name The breaker's name.
   * @param {boolean} mayBeVoid Whether the value here may be `void`.
   * @param {Set<Call>} calls Where to add the calls found.
   * @param {Set<Block>} moved Where to add the blocks whose last statement is
   *   in tail position.
   */
  static #tail(node, name, mayBeVoid, calls, moved) {
    switch (node.kind) {
      case 'call': {
        if (TailBreaks.#isBreak(node, name, mayBeVoid)) {
          calls.add(/** @type {Call} */ (node));
        }
        return;
      }

      case 'if': {
        TailBreaks.#tail(node.then, name, mayBeVoid, calls, moved);

        if (node.else !== null) {
          TailBreaks.#tail(node.else, name, mayBeVoid, calls, moved);
        }
        return;
      }

      case 'try': {
        TailBreaks.#tail(node.body, name, mayBeVoid, calls, moved);

        if (node.handler !== null) {
          TailBreaks.#tail(node.handler, name, mayBeVoid, calls, moved);
        }
        return;
      }

      case 'block': {
        if (node.breakerName === null) {
          TailBreaks.#blockTail(node, name,
            mayBeVoid && ((node.result === null) || node.resultOpt), calls,
            moved);
        }
        return;
      }
    }
  }

  /**
   * Indicates whether a statement, evaluated in the place of its block's
   * result instead, would make the block produce what it produces as
   * written: `void` (a statement's value is not used), or an escape by the
   * breaker, which ends the block either way. That holds for a call of the
   * breaker, for an `if` whose branches it holds for (a missing `else`
   * producing `void`), for a `try` whose body and handler (if any) it holds
   * for, and for a block with no breaker whose result it holds for, or which
   * has no result (which produces `void` as a result, its last statement
   * moved or not).
   *
   * @param {FlanNode} node The statement.
   * @param {string} name The breaker's name.
   * @param {boolean} mayBeVoid Whether the value here may be `void`.
   * @returns {boolean} Whether it holds.
   */
  static #isTailForm(node, name, mayBeVoid) {
    switch (node.kind) {
      case 'call': {
        return TailBreaks.#isBreak(node, name, mayBeVoid);
      }

      case 'if': {
        return TailBreaks.#isTailForm(node.then, name, mayBeVoid)
          && ((node.else === null)
            || TailBreaks.#isTailForm(node.else, name, mayBeVoid));
      }

      case 'try': {
        return TailBreaks.#isTailForm(node.body, name, mayBeVoid)
          && ((node.handler === null)
            || TailBreaks.#isTailForm(node.handler, name, mayBeVoid));
      }

      case 'block': {
        if (node.breakerName !== null) {
          return false;
        }

        return (node.result === null)
          || TailBreaks.#isTailForm(node.result, name,
            mayBeVoid && node.resultOpt);
      }

      default: {
        return false;
      }
    }
  }

  /**
   * Indicates whether a node is a call of the breaker of the given name, of
   * the form the parser makes: a `Message` node of the method `break`, with
   * at most one argument and no keyword arguments, on a reference to the
   * name; and with one, where the value there may not be `void`.
   *
   * @param {FlanNode} node The node.
   * @param {string} name The breaker's name.
   * @param {boolean} mayBeVoid Whether the value there may be `void`.
   * @returns {boolean} Whether it is.
   */
  static #isBreak(node, name, mayBeVoid) {
    if ((node.kind !== 'call') || (node.message.kind !== 'message')
        || (node.name !== 'break') || (node.keywords !== null)
        || (node.target.kind !== 'varRef') || (node.target.name !== name)) {
      return false;
    }

    const count = /** @type {ReadonlyArray<*>} */ (node.args).length;

    return (count === 1) || ((count === 0) && mayBeVoid);
  }

  static {
    Object.freeze(this);
  }
}
