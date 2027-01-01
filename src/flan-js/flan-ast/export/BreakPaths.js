import { FabricSymbol } from '@this/data-model';

import { AstWalk } from '#p/AstWalk';
import { Block } from '#x/Block';

/** @typedef {import('#x/Call').Call} Call */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/**
 * The calls of a block's breaker which can end the block without an escape,
 * found from the tree's structure alone: such a call, `#ident("break
 * k").break(v)` (as `return v`, `break k v`, `break`, and `continue` are
 * written), stands where every expression from it up to the block passes
 * its value along unused or as its own value, so that the call's evaluation
 * can be a "breaking" value handed back up that path, which each expression
 * on it hands on and the block takes as what it produces, rather than an
 * escape thrown and caught. The calls in tail position (see `TailBreaks`),
 * which need not even that, are left out.
 *
 * A call is on such a path if every node from the block down to it is in one
 * of these places: a statement or the result of a block (one with a breaker
 * of its own included); the `then` or `else` of an `if`; the expression of a
 * loop; or the body, handler, or `finally` expression of a `try`. Nothing
 * within a function, or within any other node (an argument, a declaration's
 * expression, an `if`'s test), is.
 *
 * A breaker's call is one of the form the parser makes: a call of the method
 * `break`, with at most one argument and no keyword arguments, on a
 * reference to the breaker's name which no declaration inside the block
 * hides. Each node on the path from just inside the block to such a call, the
 * call included, is noted as one whose value may be a breaking value, so that
 * its evaluation checks for one; the evaluation of any other node need not.
 */
export class BreakPaths {
  /**
   * @type {Readonly<Set<Call>>} The breaker's calls which can end the block
   * by handing a breaking value back.
   */
  #calls;

  /**
   * @type {Readonly<Set<FlanNode>>} The nodes on the paths from just inside
   * the block to those calls, the calls included.
   */
  #onPath;

  /**
   * @type {boolean} Whether the breaker is referred to other than by those
   * calls and the calls in tail position, or assigned to, which is an error.
   */
  #needsBreaker;

  /**
   * @type {boolean} Whether the breaker is referred to other than to call its
   * `break`.
   */
  #isReachable;

  /**
   * Constructs an instance.
   *
   * @param {Readonly<Set<Call>>} calls The breaker's calls which can end the
   *   block by handing a breaking value back.
   * @param {Readonly<Set<FlanNode>>} onPath The nodes on their paths.
   * @param {boolean} needsBreaker Whether the breaker is referred to
   *   otherwise.
   * @param {boolean} isReachable Whether it is referred to other than to call
   *   its `break`.
   */
  constructor(calls, onPath, needsBreaker, isReachable) {
    this.#calls        = calls;
    this.#onPath       = onPath;
    this.#needsBreaker = needsBreaker;
    this.#isReachable  = isReachable;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {Readonly<Set<Call>>} The breaker's calls which can end the
   * block by handing a breaking value back.
   */
  get calls() {
    return this.#calls;
  }

  /**
   * @returns {Readonly<Set<FlanNode>>} The nodes on the paths from just
   * inside the block to those calls, the calls included: those whose value
   * may be a breaking value.
   */
  get onPath() {
    return this.#onPath;
  }

  /**
   * @returns {boolean} Whether the breaker is referred to other than by
   * those calls and the calls in tail position, or assigned to: if not, no
   * breaker need be made.
   */
  get needsBreaker() {
    return this.#needsBreaker;
  }

  /**
   * @returns {boolean} Whether the breaker is referred to other than to call
   * its method `break`, as `breaker k` does and `break k` does not: if not, no
   * program can reach the breaker, though one may be made (see
   * {@link #needsBreaker}).
   */
  get isReachable() {
    return this.#isReachable;
  }

  //
  // Static members
  //

  /**
   * Finds the calls of a block's breaker which can end it by handing a
   * breaking value back.
   *
   * @param {Block} block The block.
   * @param {Readonly<Set<Call>>} tailCalls The breaker's calls in tail
   *   position (see `TailBreaks`), to leave out.
   * @returns {?BreakPaths} What was found, or `null` if the block has no
   *   breaker.
   */
  static of(block, tailCalls) {
    const name = block.breakerName;

    if (name === null) {
      return null;
    }

    // The references to the breaker: a walk of the block's contents as a
    // block with no breaker, so that a reference which no declaration inside
    // hides is to this block's breaker.
    /** @type {Set<FlanNode>} */
    const refs     = new Set();
    // The references which are the targets of calls of `break`.
    /** @type {Set<FlanNode>} */
    const breaking = new Set();
    // Whether something assigns to it, as no parse gives but an AST may. The
    // error for that is of a name which is bound.
    let   isAssigned = false;
    const contents = Block.of([...block.statements], block.result,
      block.span, null, [...block.vars], [...block.funcs]);

    AstWalk.firstOf(contents, null, new Set(), null,
      (node, path_unused, shadow) => {
        if (((node.kind === 'varRef') || (node.kind === 'varSet'))
            && (node.name === name)
            && !(/** @type {Set<string>} */ (shadow).has(name))) {
          if (node.kind === 'varSet') {
            isAssigned = true;
          } else {
            refs.add(node);
          }
        } else if ((node.kind === 'call')
            && (BreakPaths.#methodNameElseNull(node) === 'break')) {
          breaking.add(node.target);
        }

        return null;
      });

    /** @type {Set<Call>} */
    const calls  = new Set();
    /** @type {Set<FlanNode>} */
    const onPath = new Set();
    /** @type {Array<FlanNode>} */
    const stack  = [];

    const visit = (/** @type {FlanNode} */ node) => {
      stack.push(node);

      if (BreakPaths.#isBreak(node, name)) {
        const call = /** @type {Call} */ (node);

        if (refs.has(call.target) && !tailCalls.has(call)) {
          calls.add(call);

          for (const n of stack) {
            onPath.add(n);
          }
        }
      } else {
        for (const child of BreakPaths.#pathChildren(node)) {
          visit(child);
        }
      }

      stack.pop();
    };

    for (const child of BreakPaths.#pathChildren(block)) {
      visit(child);
    }

    // The breaker is needed if anything refers to it other than the calls
    // found here and the calls in tail position.
    /** @type {Set<FlanNode>} */
    const targets      = new Set([...calls, ...tailCalls].map((c) => c.target));
    const needsBreaker = isAssigned || [...refs].some((r) => !targets.has(r));
    const isReachable  = [...refs].some((r) => !breaking.has(r));

    return new BreakPaths(calls, onPath, needsBreaker, isReachable);
  }

  /**
   * The children of a node which are in the places a path may go through:
   * a block's statements and result, an `if`'s branches, a loop's
   * expression, and a `try`'s body, handler, and `finally` expression.
   *
   * @param {FlanNode} node The node.
   * @returns {Array<FlanNode>} Its children in those places.
   */
  static #pathChildren(node) {
    switch (node.kind) {
      case 'block': {
        return (node.result === null)
          ? [...node.statements]
          : [...node.statements, node.result];
      }

      case 'if': {
        return (node.else === null) ? [node.then] : [node.then, node.else];
      }

      case 'loop': {
        return [node.expr];
      }

      case 'try': {
        const result = [node.body];

        if (node.handler !== null) {
          result.push(node.handler);
        }

        if (node.finally !== null) {
          result.push(node.finally);
        }

        return result;
      }

      default: {
        return [];
      }
    }
  }

  /**
   * Indicates whether a node is a call of the breaker of the given name, of
   * the form the parser makes: a `Message` node of the method `break`, with
   * at most one argument and no keyword arguments, on a reference to the
   * name.
   *
   * @param {FlanNode} node The node.
   * @param {string} name The breaker's name.
   * @returns {boolean} Whether it is.
   */
  static #isBreak(node, name) {
    return (node.kind === 'call')
      && (node.message.kind === 'message')
      && (node.name === 'break')
      && (node.keywords === null)
      && (/** @type {ReadonlyArray<*>} */ (node.args).length <= 1)
      && (node.target.kind === 'varRef')
      && (node.target.name === name);
  }

  /**
   * Gets the name of the method which a call names. A call with an optional
   * argument, as `break k ?v` is, or with a spread, has no message in the tree,
   * but one made at run time, by a call of the intrinsic `message`, whose first
   * argument is the name.
   *
   * @param {Call} node The call.
   * @returns {?string} The name, or `null` if the tree does not have it.
   */
  static #methodNameElseNull(node) {
    if (node.message.kind === 'message') {
      return node.name;
    }

    const message = /** @type {*} */ (node.message);

    if ((message.kind !== 'call') || (message.target.kind !== 'intrinsics')
        || (message.message.kind !== 'message') || (message.name !== 'message')) {
      return null;
    }

    const [name] = message.args;

    return ((name?.kind === 'literal') && (name.value instanceof FabricSymbol))
      ? name.value.string
      : null;
  }

  static {
    Object.freeze(this);
  }
}
