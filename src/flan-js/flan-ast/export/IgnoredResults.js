import { FlanArgError, FlanInternalError } from '@this/error';

import { AstWalk } from '#p/AstWalk';
import { Block } from '#x/Block';
import { VarId } from '#x/VarId';
import { VarRef } from '#x/VarRef';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/Block').Block} BlockNode */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * @typedef {'if'|'try'|'finally'|'while'|'block'|'namedBlock'}
 *   IgnoredConstruct
 * The construct whose value a stated result would give, as an error message
 * names it: an `if`; a `try`; the `finally` of a `try`; the block of a
 * `while`; a block written bare; or a named `block`.
 */

/**
 * @typedef {{
 *   kind:           'result'|'break',
 *   construct:      IgnoredConstruct,
 *   name:           ?string,
 *   lastInFunction: boolean,
 *   path:           ReadonlyArray<string|number>,
 *   span:           ?FlanSpan
 * }} IgnoredResult A stated result which is not used: `kind`, whether it is a
 * block's result (a `=>`) or a call of a breaker with a value (a `break` with
 * one); `construct`, what it would give the value of; `name`, the named block's
 * name, for a `namedBlock`, else `null`; `lastInFunction`, whether the
 * construct is the last statement of a function's body, a body with no result
 * of its own (where `return` is what gives the function's result), or of a bare
 * block which is, in turn; `path`, the steps from the root to the result's
 * node, the innermost result where the result is a block with a result of its
 * own (fields and array indexes, as an AST error's path is written); and
 * `span`, the span of that node, or of the nearest node around it with one, or
 * `null`.
 */

/**
 * @typedef {{ id: VarId, discarded: boolean, parent: ?Scope }} Scope
 * A link of the chain of breakers in scope, the innermost first: the `id` which
 * a block binds its breaker under, and whether that block's value is
 * `discarded`. (How to name the block is worked out from the `id`, only when a
 * finding is explained.)
 */

/**
 * @typedef {null|{ construct: ?IgnoredConstruct, lastInFunction: boolean }}
 *   Discard
 * Whether a node's value is discarded, and if so, by what: `null` for a value
 * which is used; else `construct`, the construct which a stated result in the
 * node would give the value of (for an `if`'s blocks, the `if`, or the
 * `while` a desugared `if` is the body of), or `null` when the node is a
 * statement and names itself; and `lastInFunction`, as
 * {@link IgnoredResult} has it.
 */

/**
 * The analysis which finds stated results which are not used, from the tree
 * alone, as the manual's page on blocks describes it (its section "Blocks"): a
 * block's result (`=>`), or a breaker call with a value
 * (`break <name> => <value>`, a loop's `break <value>`), which gives the value
 * of a construct whose value is discarded. A value is discarded where it is a
 * statement of a block (not its result), or the block of a `Loop`; and so is
 * the value of the blocks of an `if` whose value is discarded. Everywhere else
 * (a result, an argument, a variable's value, a function's expression, a
 * `Program`'s body, a test), the value is used. A top-level program's
 * statements are arguments of its emit function in the tree, so their values
 * are used; a `while`'s block, the `then` of the `if` inside its `Loop`, is
 * discarded always.
 *
 * A call of a breaker refers to the innermost block around it, in the text,
 * which binds a breaker of its id, through any functions between them. A call
 * with no argument (`break`, `continue`, `break <name>`) states no result.
 */
export class IgnoredResults {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {Discard} The discarding used when only finding: discarded, without
   * what discards the value (which is worked out only when explaining a
   * finding).
   */
  static #DISCARDED = Object.freeze({ construct: null, lastInFunction: false });

  /**
   * @type {IgnoredResult} What a finding is when only finding: a stand-in,
   * the finding being made in full by a walk which explains it.
   */
  static #FOUND = Object.freeze({
    kind: 'result', construct: 'block', name: null, lastInFunction: false,
    path: Object.freeze([]), span: null
  });

  /**
   * Finds the stated results in a tree (a program's, an expression's, or any
   * node's) which are not used, depth first in each node's field order, as the
   * class header describes them.
   *
   * @param {FlanNode} node The root.
   * @returns {Array<IgnoredResult>} All of them, in order.
   */
  static allOf(node) {
    if (typeof node?.kind !== 'string') {
      throw FlanArgError.mustBe('node', 'a node of a parsed program');
    }

    // Find, making nothing for an error's sake; then, only if there is a
    // finding, walk again explaining it (its construct, wording, and path).
    if (IgnoredResults.#visit(node, null, null, null, null, null) === null) {
      return [];
    }

    /** @type {Array<IgnoredResult>} */
    const found = [];

    IgnoredResults.#visit(node, null, [], found, null, null);

    return found;
  }

  /**
   * Finds the first of what {@link #allOf} does.
   *
   * @param {FlanNode} node The root.
   * @returns {?IgnoredResult} The first, or `null` if there is none.
   */
  static firstOf(node) {
    return IgnoredResults.allOf(node)[0] ?? null;
  }

  /**
   * Composes the message for an ignored result, without its location, as the
   * manual's errors page catalogs it.
   *
   * @param {IgnoredResult} found The ignored result.
   * @returns {string} The message.
   */
  static messageOf(found) {
    const { construct, kind, lastInFunction, name } = found;
    let   text;

    if (kind === 'result') {
      switch (construct) {
        case 'if': {
          text = 'Cannot use a `=>` statement in an `if` whose value is not '
            + 'used';
          break;
        }

        case 'try': {
          text = 'Cannot use a `=>` statement in a `try` whose value is not '
            + 'used';
          break;
        }

        case 'finally': {
          text = 'Cannot use a `=>` statement in the `finally` of a `try`, '
            + 'whose value is never used';
          break;
        }

        case 'while': {
          text = 'Cannot use a `=>` statement in the block of a `while`, '
            + 'whose value is never used';
          break;
        }

        case 'namedBlock': {
          text = 'Cannot use a `=>` statement in'
            + ` \`block ${VarRef.referenceTextOf(/** @type {string} */ (name))}\`,`
            + ' whose value is not used';
          break;
        }

        default: {
          text = 'Cannot use a `=>` statement in a block whose value is not '
            + 'used';
          break;
        }
      }
    } else {
      switch (construct) {
        case 'while': {
          text = 'Cannot `break` with a value out of a `while` whose value '
            + 'is not used';
          break;
        }

        case 'namedBlock': {
          const shown = VarRef.referenceTextOf(/** @type {string} */ (name));

          text = `Cannot \`break ${shown}\` with a value out of `
            + `\`block ${shown}\`, whose value is not used`;
          break;
        }

        default: {
          text = 'Cannot break with a value out of a block whose value is '
            + 'not used';
          break;
        }
      }
    }

    return lastInFunction
      ? `${text}; to give the function's result, use \`return\`.`
      : `${text}.`;
  }

  /**
   * Looks up the innermost breaker of an id.
   *
   * @param {?Scope} scope The scope.
   * @param {import('#x/VarId').Id} id The id.
   * @returns {?Scope} Its link, or `null` if that is no breaker's around.
   */
  static #lookup(scope, id) {
    for (let at = scope; at !== null; at = at.parent) {
      if (at.id === id) {
        return at;
      }
    }

    return null;
  }

  /**
   * Gets how a stated result in a block names the construct it would give
   * the value of, from the block's breaker, when the block is a statement.
   *
   * @param {?VarId} breakerId The id of the block's breaker, or `null`.
   * @returns {{ construct: IgnoredConstruct, name: ?string }} The naming.
   */
  static #namingOf(breakerId) {
    if (breakerId === VarId.BREAK) {
      return { construct: 'while', name: null };
    } else if (breakerId?.role === VarId.BREAKER_ROLE) {
      return { construct: 'namedBlock', name: breakerId.name };
    }

    return { construct: 'block', name: null };
  }

  /**
   * Visits the nodes of a list, each with the same discarding.
   *
   * @param {ReadonlyArray<FlanNode>} nodes The nodes.
   * @param {Discard} discard How their values are discarded.
   * @param {?Array<string|number>} path The list's path, when explaining;
   *   `null` when only finding.
   * @param {?Array<IgnoredResult>} results What to add each one found to, when
   *   explaining; `null` when only finding.
   * @param {?Scope} scope The scope.
   * @param {?FlanSpan} span The nearest span around.
   * @returns {?IgnoredResult} When only finding, the first found; or else
   *   `null`.
   */
  static #visitAll(nodes, discard, path, results, scope, span) {
    for (let i = 0; i < nodes.length; i++) {
      const found = IgnoredResults.#visit(nodes[i], discard,
        AstWalk.step(path, i), results, scope, span);

      if (found !== null) {
        return found;
      }
    }

    return null;
  }

  /**
   * Visits a node: finds the stated results in it which are not used. When only
   * finding (`path` is `null`), this stops at the first, and nothing is made
   * for an error's sake: a discarding is the shared {@link #DISCARDED}, and a
   * finding is {@link #FOUND}. When explaining (`path` is the node's path), the
   * same walk goes on to the end, and adds each finding to the `results`, in
   * full.
   *
   * @param {FlanNode} node The node.
   * @param {Discard} discard Whether its value is discarded, and by what.
   * @param {?Array<string|number>} path Its path from the root, when
   *   explaining; `null` when only finding.
   * @param {?Array<IgnoredResult>} results What to add each one found to, when
   *   explaining; `null` when only finding.
   * @param {?Scope} scope The breakers in scope around it.
   * @param {?FlanSpan} outerSpan The nearest span around it.
   * @returns {?IgnoredResult} When only finding, the first found; or else
   *   `null`.
   */
  static #visit(node, discard, path, results, scope, outerSpan) {
    const span  = node.span ?? outerSpan;
    const visit = (/** @type {FlanNode} */ n, /** @type {Discard} */ d,
        /** @type {?Scope} */ s, /** @type {string|number} */ a,
        /** @type {string|number|undefined} */ b = undefined,
        /** @type {string|number|undefined} */ c = undefined) =>
      IgnoredResults.#visit(n, d, AstWalk.step(path, a, b, c), results, s,
        span);

    switch (node.kind) {
      case 'block': {
        return IgnoredResults.#visitBlock(node, discard, path, results, scope,
          span);
      }

      case 'call': {
        // A call whose message is not a `Message` node may pass a value.
        const { args } = node;

        return IgnoredResults.#breakIn(node,
          (args === null) || (args.length !== 0), path, results, scope, span)
          ?? visit(node.target, null, scope, 'target')
          ?? visit(node.message, null, scope, 'message');
      }

      case 'message': {
        const found = node.argsAreLiterals
          ? null
          : IgnoredResults.#visitAll(node.args, null,
            AstWalk.step(path, 'args'), results, scope, span);

        if (found !== null) {
          return found;
        }

        const { keywords } = node;

        if (keywords !== null) {
          // The keyword arguments' expressions, the odd elements.
          for (let i = 1; i < keywords.length; i += 2) {
            const kwFound = visit(/** @type {*} */ (keywords[i]), null, scope,
              'keywords', i);

            if (kwFound !== null) {
              return kwFound;
            }
          }
        }

        return null;
      }

      case 'class': {
        // Its superclass expression is a value used, in the scope around the
        // class statement.
        const superFound = visit(node.superclass, null, scope, 'superclass');

        if (superFound !== null) {
          return superFound;
        }

        return IgnoredResults.#visitFunction(node.instanceConstructor,
          AstWalk.step(path, 'instanceConstructor'), results, scope, span,
          false)
          ?? IgnoredResults.#visitAll(node.instanceMethods, null,
            AstWalk.step(path, 'instanceMethods'), results, scope, span)
          ?? IgnoredResults.#visitAll(node.instanceFuncs, null,
            AstWalk.step(path, 'instanceFuncs'), results, scope, span)
          ?? IgnoredResults.#visitFunction(node.staticConstructor,
            AstWalk.step(path, 'staticConstructor'), results, scope, span,
            false)
          ?? IgnoredResults.#visitAll(node.staticMethods, null,
            AstWalk.step(path, 'staticMethods'), results, scope, span)
          ?? IgnoredResults.#visitAll(node.staticFuncs, null,
            AstWalk.step(path, 'staticFuncs'), results, scope, span);
      }

      case 'function': {
        return IgnoredResults.#visitFunction(node, path, results, scope,
          outerSpan, true);
      }

      case 'if': {
        // An `if` whose value is discarded discards its blocks' values, which
        // a stated result in them would give as the `if`'s.
        const branch = ((discard === null) || (path === null))
          ? discard
          : {
            construct:      discard.construct ?? 'if',
            lastInFunction: discard.lastInFunction
          };

        return visit(node.test, null, scope, 'test')
          ?? visit(node.then, branch, scope, 'then')
          ?? ((node.else === null)
            ? null
            : visit(node.else, branch, scope, 'else'));
      }

      case 'guardCheck':
      case 'isVoid':
      case 'varDef':
      case 'varSet': {
        return visit(node.expr, null, scope, 'expr');
      }

      case 'staticRef': {
        return visit(node.target, null, scope, 'target');
      }

      case 'superConstruct': {
        return visit(node.args, null, scope, 'args')
          ?? ((node.keywords === null)
            ? null
            : visit(node.keywords, null, scope, 'keywords'));
      }

      case 'throw': {
        return visit(node.problem, null, scope, 'problem')
          ?? ((node.keywords === null)
            ? null
            : visit(node.keywords, null, scope, 'keywords'));
      }

      case 'try': {
        // A `try` whose value is discarded discards its body's and handler's
        // values, as an `if` does its blocks'; its `finally`'s value is always
        // discarded.
        const branch = ((discard === null) || (path === null))
          ? discard
          : {
            construct:      discard.construct ?? 'try',
            lastInFunction: discard.lastInFunction
          };

        return visit(node.body, branch, scope, 'body')
          ?? ((node.handler === null)
            ? null
            : visit(node.handler, branch, scope, 'handler'))
          ?? ((node.finally === null)
            ? null
            : visit(node.finally,
              IgnoredResults.#discarding(path, 'finally', false), scope,
              'finally'));
      }

      case 'loop': {
        // A loop's block is evaluated again and again, and its value is
        // discarded each time.
        return visit(node.expr,
          IgnoredResults.#discarding(path, null, false), scope, 'expr');
      }

      case 'program': {
        return visit(node.body, null, scope, 'body');
      }

      case 'voidWrangler': {
        return IgnoredResults.#visitAll(node.operands, null,
          AstWalk.step(path, 'operands'), results, scope, span);
      }

      case 'import':
      case 'intrinsics':
      case 'literal':
      case 'moduleExport':
      case 'super':
      case 'varRef': {
        return null;
      }

      default: {
        throw FlanInternalError.unexpectedNodeKind(
          /** @type {{ kind: string }} */ (node).kind);
      }
    }
  }

  /**
   * Checks whether a call is a breaker call with a value (one which gives the
   * breaker's block a value) whose block's value is discarded.
   *
   * @param {import('#x/Call').Call} node The call.
   * @param {boolean} hasValue Whether it passes a value.
   * @param {?Array<string|number>} path Its path from the root, when
   *   explaining; `null` when only finding.
   * @param {?Array<IgnoredResult>} results What to add each one found to, when
   *   explaining; `null` when only finding.
   * @param {?Scope} scope The breakers in scope around it.
   * @param {?FlanSpan} span Its span, or the nearest around it.
   * @returns {?IgnoredResult} When only finding, the finding, if it is one; or
   *   else `null`.
   */
  static #breakIn(node, hasValue, path, results, scope, span) {
    const { target } = node;

    if (!hasValue || (node.name !== Block.BREAK_METHOD)
        || (target.kind !== 'varRef')) {
      return null;
    }

    const found = IgnoredResults.#lookup(scope, target.id);

    if ((found === null) || !found.discarded) {
      return null;
    } else if (path === null) {
      return IgnoredResults.#FOUND;
    }

    const naming = IgnoredResults.#namingOf(found.id);

    results?.push(Object.freeze({
      kind:           'break',
      construct:      naming.construct,
      name:           naming.name,
      lastInFunction: false,
      path:           Object.freeze(path),
      span
    }));

    return null;
  }

  /**
   * Visits a block: its result, when its value is discarded, is a stated result
   * which is not used; its statements' values are discarded; and its breaker,
   * if any, is bound for what is in it.
   *
   * @param {BlockNode} node The block.
   * @param {Discard} discard Whether its value is discarded, and by what.
   * @param {?Array<string|number>} path Its path from the root, when
   *   explaining; `null` when only finding.
   * @param {?Array<IgnoredResult>} results What to add each one found to, when
   *   explaining; `null` when only finding.
   * @param {?Scope} scope The breakers in scope around it.
   * @param {?FlanSpan} span Its span, or the nearest around it.
   * @param {boolean} [isFunctionBody] Whether it is a function's body.
   * @returns {?IgnoredResult} When only finding, the first found; or else
   *   `null`.
   */
  static #visitBlock(node, discard, path, results, scope, span,
      isFunctionBody = false) {
    const { breakerId, funcs, result, statements, vars } = node;

    if ((discard !== null) && (result !== null)) {
      if (path === null) {
        return IgnoredResults.#FOUND;
      }

      const named = (discard.construct === null)
        ? IgnoredResults.#namingOf(breakerId)
        : { construct: discard.construct, name: null };

      // Located at the innermost result: a result which is a block with a
      // result of its own (as a declaration after a statement nests one)
      // gives the value that result gives.
      const resultPath = [...path, 'result'];
      let   at         = result;

      while ((at.kind === 'block') && (at.result !== null)) {
        at = at.result;
        resultPath.push('result');
      }

      results?.push(Object.freeze({
        kind:           'result',
        construct:      named.construct,
        name:           named.name,
        lastInFunction: discard.lastInFunction,
        path:           Object.freeze(resultPath),
        span:           at.span ?? result.span ?? span
      }));
    }

    const inner = (breakerId === null)
      ? scope
      : { id: breakerId, discarded: discard !== null, parent: scope };

    for (const [i, v] of vars.entries()) {
      const varFound = IgnoredResults.#visit(v, null,
        AstWalk.step(path, 'vars', i), results, inner, span);

      if (varFound !== null) {
        return varFound;
      }
    }

    const found = IgnoredResults.#visitAll(funcs, null,
      AstWalk.step(path, 'funcs'), results, inner, span);

    if (found !== null) {
      return found;
    }

    // A `while`'s inner block's statement is the `if` whose `then` is the
    // `while`'s block, which a stated result in it would give as the
    // `while`'s.
    const isContinue = (breakerId === VarId.CONTINUE);
    const lastIndex  = statements.length - 1;

    for (let i = 0; i <= lastIndex; i++) {
      const statement = statements[i];
      const stDiscard = (path === null)
        ? IgnoredResults.#DISCARDED
        : {
          construct:      /** @type {?IgnoredConstruct} */ (
            (isContinue && (statement.kind === 'if')) ? 'while' : null),
          lastInFunction: isFunctionBody && (i === lastIndex)
            && (result === null)
        };
      const stPath  = AstWalk.step(path, 'statements', i);
      // A function's body's last statement, when it is a bare block (as a
      // declaration after a statement nests one), ends the body in turn.
      const stFound = (stDiscard?.lastInFunction
          && (statement.kind === 'block') && (statement.breakerId === null))
        ? IgnoredResults.#visitBlock(/** @type {BlockNode} */ (statement),
          stDiscard, stPath, results, inner, statement.span ?? span, true)
        : IgnoredResults.#visit(statement, stDiscard, stPath, results, inner,
          span);

      if (stFound !== null) {
        return stFound;
      }
    }

    return (result === null)
      ? null
      : IgnoredResults.#visit(result, null,
        AstWalk.step(path, 'result'), results, inner, span);
  }

  /**
   * Visits a function: the block or expression which is its body.
   *
   * @param {FlanFunction} node The function.
   * @param {?Array<string|number>} path Its path from the root, when
   *   explaining; `null` when only finding.
   * @param {?Array<IgnoredResult>} results What to add each one found to, when
   *   explaining; `null` when only finding.
   * @param {?Scope} scope The breakers in scope around it.
   * @param {?FlanSpan} outerSpan The nearest span around it.
   * @param {boolean} givesValue Whether it may give a value, as a class's
   *   constructor and static constructor may not.
   * @returns {?IgnoredResult} When only finding, the first found; or else
   *   `null`.
   */
  static #visitFunction(node, path, results, scope, outerSpan, givesValue) {
    const exprPath = AstWalk.step(path, 'expr');
    const span     = node.span ?? outerSpan;
    const { expr } = node;

    return (expr.kind === 'block')
      ? IgnoredResults.#visitBlock(/** @type {BlockNode} */ (expr), null,
        exprPath, results, scope, expr.span ?? span, givesValue)
      : IgnoredResults.#visit(expr, null, exprPath, results, scope, span);
  }

  /**
   * Makes a discarding: the shared {@link #DISCARDED} when only finding, else
   * one which has what discards the value.
   *
   * @param {?Array<string|number>} path The path, `null` when only finding.
   * @param {?IgnoredConstruct} construct The construct.
   * @param {boolean} lastInFunction Whether it is last in a function's body.
   * @returns {Discard} The discarding.
   */
  static #discarding(path, construct, lastInFunction) {
    return (path === null)
      ? IgnoredResults.#DISCARDED
      : { construct, lastInFunction };
  }

  static {
    Object.freeze(this);
  }
}
