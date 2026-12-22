import { FlanInternalError } from '@this/error';

import { Call } from '#x/Call';
import { Class } from '#x/Class';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/**
 * A walk of a tree of AST nodes, depth first in each node's field order,
 * with the names declared around each node (which hide what is outside),
 * for the checks made of a parsed or read tree (`ClassChecks`,
 * `LoopBreaks`).
 */
export class AstWalk {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {symbol} What a visitor gives to find nothing at a node and not
   * walk into it, as for a part of the tree it has walked itself.
   */
  static SKIP = Symbol('AstWalk.SKIP');

  /**
   * Gets the path of a call within a chain of calls (see `Call.chainOf()`),
   * a number of steps `target` in from the chain's last call, when paths are
   * kept; for a walk which keeps none, gives `null` and makes nothing.
   *
   * @param {?ReadonlyArray<string|number>} path The path of the chain's last
   *   call, or `null` for none kept.
   * @param {number} depth How many steps `target` in.
   * @returns {?ReadonlyArray<string|number>} The path, or `null`.
   */
  static chainPathOf(path, depth) {
    if ((path === null) || (depth === 0)) {
      return path;
    }

    const result = [...path];

    for (let i = 0; i < depth; i++) {
      result.push('target');
    }

    return result;
  }

  /**
   * Gets the nearest span at each call of a chain of calls (see
   * `Call.chainOf()`), as a walk along its targets has them: each call's
   * own, or, for one which has none, the nearest at the call it is the target
   * of.
   *
   * @param {ReadonlyArray<Call>} chain The calls, innermost first.
   * @param {?FlanSpan} span The nearest span at the chain's last call.
   * @returns {Array<?FlanSpan>} The spans, parallel to the calls.
   */
  static chainSpansOf(chain, span) {
    const spans = new Array(chain.length);
    let   at    = span;

    spans[chain.length - 1] = span;

    for (let i = chain.length - 2; i >= 0; i--) {
      at       = chain[i].span ?? at;
      spans[i] = at;
    }

    return spans;
  }

  /**
   * Walks a tree depth first in each node's field order, with the names
   * declared around each node (which hide what is outside), calling a
   * visitor on each node until it finds something. A block's breaker, if it
   * has one, is among the names declared within it. The visitor may give
   * {@link AstWalk.SKIP} to find nothing at a node and not walk into it.
   *
   * A walk which only needs to know whether there is something keeps no
   * path (`path` `null`), so that nothing is made for an error's sake; a
   * check walks that way first, and again with a path (`[]` at the root)
   * only once it has found something, to say where. A walk whose visitor
   * does not use the names in scope keeps none (`shadow` `null`).
   *
   * @param {FlanNode} node The node.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` to keep
   *   none.
   * @param {?Set<string>} shadow The names declared around it, or `null` to
   *   keep none.
   * @param {?FlanSpan} outerSpan The nearest span around it.
   * @param {(node: *, path: ?ReadonlyArray<string|number>,
   *   shadow: ?Set<string>, span: ?FlanSpan) => *} visit The visitor, which
   *   gives what it found, `null` for nothing, or {@link AstWalk.SKIP}.
   * @returns {*} What the visitor found first, or `null`.
   */
  static firstOf(node, path, shadow, outerSpan, visit) {
    const span  = node.span ?? outerSpan;
    const found = visit(node, path, shadow, span);

    if (found === AstWalk.SKIP) {
      return null;
    } else if (found !== null) {
      return found;
    }

    const walk = (/** @type {*} */ n, /** @type {?Set<string>} */ s,
        /** @type {string|number} */ a,
        /** @type {string|number|undefined} */ b = undefined,
        /** @type {string|number|undefined} */ c = undefined) =>
      AstWalk.firstOf(n, AstWalk.step(path, a, b, c), s, span, visit);
    const walkAll = (/** @type {ReadonlyArray<*>} */ list,
        /** @type {string} */ field, /** @type {?Set<string>} */ s) => {
      for (let i = 0; i < list.length; i++) {
        const got = walk(list[i], s, field, i);

        if (got !== null) {
          return got;
        }
      }

      return null;
    };
    const plus = (/** @type {() => Iterable<string>} */ namesOf) =>
      (shadow === null) ? null : new Set([...shadow, ...namesOf()]);

    switch (node.kind) {
      case 'block': {
        const inner = plus(() => [
          ...((node.breakerName === null) ? [] : [node.breakerName]),
          ...node.vars.map((/** @type {*} */ v) => v.name),
          ...node.funcs.map((/** @type {*} */ f) => f.name)]);

        for (let i = 0; i < node.vars.length; i++) {
          const v   = node.vars[i];
          const got = ((v.guard === null)
            ? null
            : walk(v.guard, inner, 'vars', i, 'guard'))
            ?? walk(v.expr, inner, 'vars', i, 'expr');

          if (got !== null) {
            return got;
          }
        }

        return walkAll(node.funcs, 'funcs', inner)
          ?? walkAll(node.statements, 'statements', inner)
          ?? ((node.result === null)
            ? null
            : walk(node.result, inner, 'result'));
      }

      case 'call': {
        return AstWalk.#chainFirstOf(node, path, shadow, span, visit);
      }

      case 'message': {
        const got =
          node.argsAreLiterals ? null : walkAll(node.args, 'args', shadow);

        if (got !== null) {
          return got;
        }

        const { keywords } = node;

        if (keywords !== null) {
          for (let i = 1; i < keywords.length; i += 2) {
            const kwGot = walk(keywords[i], shadow, 'keywords', i);

            if (kwGot !== null) {
              return kwGot;
            }
          }
        }

        return null;
      }

      case 'class': {
        // Its superclass expression is outside its code, in the scope
        // around the class statement.
        const superGot = walk(node.superclass, shadow, 'superclass');

        if (superGot !== null) {
          return superGot;
        }

        // The names of a class's members, instance and static alike, are
        // all declared around its code (each is the one meaning of its name
        // in the class).
        // The class's own name is bound in its code too (as a function's is
        // in its expression): a class expression's only there.
        const inner = plus(() => [Class.THIS_NAME, node.ownName,
          ...node.instanceVars.map((/** @type {*} */ v) => v.name),
          ...node.instanceFuncs.map((/** @type {*} */ f) => f.name),
          ...node.staticVars.map((/** @type {*} */ v) => v.name),
          ...node.staticFuncs.map((/** @type {*} */ f) => f.name)]);

        const varGuards = (/** @type {ReadonlyArray<*>} */ vars,
            /** @type {string} */ field) => {
          for (let i = 0; i < vars.length; i++) {
            const guard = vars[i].guard;

            if (guard !== null) {
              const hit = walk(guard, inner, field, i, 'guard');

              if (hit !== null) {
                return hit;
              }
            }
          }

          return null;
        };

        const got = varGuards(node.instanceVars, 'instanceVars')
          ?? walk(node.instanceConstructor, inner, 'instanceConstructor')
          ?? walkAll(node.instanceMethods, 'instanceMethods', inner)
          ?? walkAll(node.instanceFuncs, 'instanceFuncs', inner);

        if ((got !== null) || !node.hasStatics) {
          return got;
        }

        return varGuards(node.staticVars, 'staticVars')
          ?? walk(node.staticConstructor, inner, 'staticConstructor')
          ?? walkAll(node.staticMethods, 'staticMethods', inner)
          ?? walkAll(node.staticFuncs, 'staticFuncs', inner);
      }

      case 'function': {
        // Each argument's guard and the result guard resolve in the scope
        // around the function, not among its declared arguments or a function
        // expression's own name.
        for (let i = 0; i < node.args.length; i++) {
          const guard = node.args[i].guard;

          if (guard !== null) {
            const got = walk(guard, shadow, 'args', i, 'guard');

            if (got !== null) {
              return got;
            }
          }
        }

        if (node.resultGuard !== null) {
          const got = walk(node.resultGuard, shadow, 'resultGuard');

          if (got !== null) {
            return got;
          }
        }

        // The declared arguments (but for a placeholder, which declares no
        // name),
        // and the function's own name (`(anonymous)` for an anonymous one),
        // are declared in its expression; a class's member, and a top-level
        // program's function, declare no name of their own there.
        const inner = plus(() => {
          const names = node.args.flatMap((/** @type {*} */ a) =>
            (a.name === null) ? [] : [a.name]);

          if (node.bindsOwnName) {
            names.push(node.ownName);
          }

          return names;
        });

        return walk(node.expr, inner, 'expr');
      }

      case 'arg': {
        return (node.guard === null) ? null : walk(node.guard, shadow, 'guard');
      }

      case 'optionalGuard': {
        return walk(node.guard, shadow, 'guard');
      }

      case 'if': {
        return walk(node.test, shadow, 'test')
          ?? walk(node.then, shadow, 'then')
          ?? ((node.else === null) ? null : walk(node.else, shadow, 'else'));
      }

      case 'isVoid':
      case 'loop':
      case 'varSet': {
        return walk(node.expr, shadow, 'expr');
      }

      case 'varDef': {
        return ((node.guard === null)
          ? null
          : walk(node.guard, shadow, 'guard'))
          ?? walk(node.expr, shadow, 'expr');
      }

      case 'program': {
        return walk(node.body, plus(() => node.importedNames), 'body');
      }

      case 'staticRef': {
        return walk(node.target, shadow, 'target');
      }

      case 'superConstruct': {
        return walk(node.args, shadow, 'args')
          ?? ((node.keywords === null)
            ? null
            : walk(node.keywords, shadow, 'keywords'));
      }

      case 'throw': {
        return walk(node.problem, shadow, 'problem')
          ?? ((node.keywords === null)
            ? null
            : walk(node.keywords, shadow, 'keywords'));
      }

      case 'try': {
        return walk(node.body, shadow, 'body')
          ?? ((node.handler === null)
            ? null
            : walk(node.handler,
              (node.catchName === null)
                ? shadow
                : plus(() => /** @type {Array<string>} */ ([node.catchName])),
              'handler'))
          ?? ((node.finally === null)
            ? null
            : walk(node.finally, shadow, 'finally'));
      }

      case 'voidWrangler': {
        return walkAll(node.operands, 'operands', shadow);
      }

      case 'import':
      case 'intrinsics':
      case 'literal':
      case 'super':
      case 'varRef':
      case 'voidGuard': {
        return null;
      }

      default: {
        throw FlanInternalError.unexpectedNodeKind(
          /** @type {{ kind: string }} */ (node).kind);
      }
    }
  }

  /**
   * Extends a path by up to three steps, when it is kept; for a walk which
   * keeps none (`path` is `null`), gives `null` and makes nothing.
   *
   * @param {?ReadonlyArray<string|number>} path The path.
   * @param {string|number} a A step.
   * @param {string|number} [b] Another step, if any.
   * @param {string|number} [c] A third step, if any.
   * @returns {?Array<string|number>} The extended path, or `null`.
   */
  static step(path, a, b = undefined, c = undefined) {
    if (path === null) {
      return null;
    } else if (b === undefined) {
      return [...path, a];
    } else if (c === undefined) {
      return [...path, a, b];
    }

    return [...path, a, b, c];
  }

  /**
   * Walks the rest of a chain of calls (see `Call.chainOf()`) whose last call
   * has been visited, as {@link #firstOf} walks a call, but with a loop: each
   * call within the chain is visited, from the outermost in, along the
   * targets; then the innermost target is walked, and then each call's
   * message, from the innermost call out. A call for which the visitor gives
   * {@link AstWalk.SKIP} is not walked into, and nor is anything within it.
   *
   * @param {Call} node The chain's last call, visited.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` to keep
   *   none.
   * @param {?Set<string>} shadow The names declared around it, or `null` to
   *   keep none.
   * @param {?FlanSpan} span The nearest span at it.
   * @param {(node: *, path: ?ReadonlyArray<string|number>,
   *   shadow: ?Set<string>, span: ?FlanSpan) => *} visit The visitor.
   * @returns {*} What the visitor found first, or `null`.
   */
  static #chainFirstOf(node, path, shadow, span, visit) {
    const chain = Call.chainOf(node);
    const last  = chain.length - 1;
    const spans = AstWalk.chainSpansOf(chain, span);

    // The innermost call walked into.
    let first = 0;

    for (let i = last - 1; i >= 0; i--) {
      const found = visit(chain[i], AstWalk.chainPathOf(path, last - i),
        shadow, spans[i]);

      if (found === AstWalk.SKIP) {
        first = i + 1;
        break;
      } else if (found !== null) {
        return found;
      }
    }

    if (first === 0) {
      const found = AstWalk.firstOf(chain[0].target,
        AstWalk.chainPathOf(path, last + 1), shadow, spans[0], visit);

      if (found !== null) {
        return found;
      }
    }

    for (let i = first; i <= last; i++) {
      const found = AstWalk.firstOf(chain[i].message,
        AstWalk.step(AstWalk.chainPathOf(path, last - i), 'message'), shadow,
        spans[i], visit);

      if (found !== null) {
        return found;
      }
    }

    return null;
  }

  static {
    Object.freeze(this);
  }
}
