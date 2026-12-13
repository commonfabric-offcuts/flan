import { FlanArgError, FlanInternalError } from '@this/error';

import { AstWalk } from '#p/AstWalk';
import { Block } from '#x/Block';
import { Loop } from '#x/Loop';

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
 * }} IgnoredResult
 * A stated result which goes nowhere: `kind`, whether it is a block's result
 * (a `=>`) or a call of a breaker with a value (a `break` with one);
 * `construct`, what it would give the value of; `name`, the named block's
 * name, for a `namedBlock`, else `null`; `lastInFunction`, whether the
 * construct is the last statement of a function's body, a body with no
 * result of its own (where `return` is what gives the function's result);
 * `path`, the steps from the root to the result's node (fields and array
 * indexes, as an AST error's path is written); and `span`, the span of the
 * result's node, or of the nearest node around it with one, or `null`.
 */

/**
 * @typedef {{
 *   name:   string,
 *   entry:  ?{ discarded: boolean },
 *   parent: ?Scope
 * }} Scope
 * A link of the chain of names in scope, as far as breakers go: a breaker
 * bound by a block (`entry`, whether that block's value is discarded; how to
 * name the block is worked out from the breaker's name, only when a finding
 * is explained), or any other binding of the name (`entry` `null`), which
 * hides a breaker of the name around it.
 */

/**
 * @typedef {null|{
 *   construct:      ?IgnoredConstruct,
 *   name?:          ?string,
 *   lastInFunction: boolean
 * }} Discard
 * Whether a node's value is discarded, and if so, by what: `null` for a value
 * which is used; else `construct`, the construct which a stated result in the
 * node would give the value of (for an `if`'s blocks, the `if`, or the
 * `while` a desugared `if` is the body of), or `null` when the node is a
 * statement and names itself; `name`, the named block's name, for a
 * `namedBlock` (absent otherwise); and `lastInFunction`, as
 * {@link IgnoredResult} has it.
 */

/**
 * The analysis of stated results which go nowhere, judged from the tree
 * alone, as the manual's Flan page describes it (its section "Blocks"): a
 * block's result (`=>`), or a breaker call with a value (`break <name> =>
 * <value>`, a loop's `break <value>`), which gives the value of a construct
 * whose value is discarded. A value is discarded where it is a statement of
 * a block (not its result), or the block of a `Loop`; and so is the value of
 * the blocks of an `if` whose value is discarded, and the value of a nested
 * block (see {@link #isNested}) where its outer block's is. Everywhere else
 * (a result, an argument, a variable's value, a function's expression, a
 * `Program`'s body, a test), the value is used. A top-level program's
 * statements are arguments of its emit function in the tree, so their values
 * are used; a `while`'s block, the `then` of the `if` inside its `Loop`, is
 * discarded always.
 *
 * Breakers are found by Flan's scoping: a call `#ident("break <name>")
 * .break(...)` refers to the innermost block which binds the breaker
 * `break <name>` around it, in the text, through any functions between them,
 * unless a declaration, a parameter, or an import of that name is nearer.
 * A call with no argument (`break`, `continue`, `break <name>`)
 * states no result.
 */
export class IgnoredResults {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The breaker name a `while`'s outer block binds. */
  static #BREAK_BREAK = Block.breakerNameOf(Loop.BREAK_KEYWORD);

  /** @type {string} The breaker name a `while`'s inner block binds. */
  static #BREAK_CONTINUE = Block.breakerNameOf(Loop.CONTINUE_KEYWORD);

  /**
   * @type {Discard} The discarding used when only finding: discarded, with
   * nothing said of by what (worked out only when explaining a finding).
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
   * @type {{ discarded: boolean }} A breaker's entry, for a block whose value
   * is discarded.
   */
  static #DISCARDED_ENTRY = Object.freeze({ discarded: true });

  /**
   * @type {{ discarded: boolean }} A breaker's entry, for a block whose value
   * is used.
   */
  static #USED_ENTRY = Object.freeze({ discarded: false });

  /**
   * Finds the first stated result in a tree (a program's, an expression's,
   * or any node's) which goes nowhere, depth first in each node's field
   * order, as the class header describes them.
   *
   * @param {FlanNode} node The root.
   * @returns {?IgnoredResult} The first, or `null` if there is none.
   */
  static firstOf(node) {
    if (typeof node?.kind !== 'string') {
      throw FlanArgError.mustBe('node', 'a node of a parsed program');
    }

    // Find, making nothing for an error's sake; then, only if there is a
    // finding, walk again explaining it (its construct, wording, and path).
    return (IgnoredResults.#visit(node, null, null, null, null) === null)
      ? null
      : IgnoredResults.#visit(node, null, [], null, null);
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
          text = `Cannot use a \`=>\` statement in \`block ${name}\`, whose `
            + 'value is not used';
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
          text = `Cannot \`break ${name}\` with a value out of `
            + `\`block ${name}\`, whose value is not used`;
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
   * Looks up the innermost binding of a name, as far as breakers go.
   *
   * @param {?Scope} scope The scope.
   * @param {string} name The name.
   * @returns {?Scope} Its link, or `null` if it is not bound.
   */
  static #lookup(scope, name) {
    for (let at = scope; at !== null; at = at.parent) {
      if (at.name === name) {
        return at;
      }
    }

    return null;
  }

  /**
   * Gets how a stated result in a block names the construct it would give
   * the value of, from the block's breaker, when the block is a statement.
   *
   * @param {?string} breaker The block's breaker name, or `null`.
   * @returns {{ construct: IgnoredConstruct, name: ?string }} The naming.
   */
  static #namingOf(breaker) {
    if (breaker === IgnoredResults.#BREAK_BREAK) {
      return { construct: 'while', name: null };
    } else if ((breaker !== null)
        && (breaker !== IgnoredResults.#BREAK_CONTINUE)
        && breaker.startsWith(Block.breakerNameOf(''))) {
      const name = breaker.slice(Block.breakerNameOf('').length);

      // `break return` is a function's, and no `block` can be named it.
      if (name !== 'return') {
        return { construct: 'namedBlock', name };
      }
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
   * @param {?Scope} scope The scope.
   * @param {?FlanSpan} span The nearest span around.
   * @returns {?IgnoredResult} The first found, or `null`.
   */
  static #visitAll(nodes, discard, path, scope, span) {
    for (let i = 0; i < nodes.length; i++) {
      const found = IgnoredResults.#visit(nodes[i], discard,
        AstWalk.step(path, i), scope, span);

      if (found !== null) {
        return found;
      }
    }

    return null;
  }

  /**
   * Visits a node: finds the first stated result in it which goes nowhere.
   * When only finding (`path` is `null`), nothing is made for an error's
   * sake: a discarding is the shared {@link #DISCARDED}, and a finding is
   * {@link #FOUND}; when explaining (`path` is the node's path), the same
   * walk gives the finding in full.
   *
   * @param {FlanNode} node The node.
   * @param {Discard} discard Whether its value is discarded, and by what.
   * @param {?Array<string|number>} path Its path from the root, when
   *   explaining; `null` when only finding.
   * @param {?Scope} scope The names in scope around it.
   * @param {?FlanSpan} outerSpan The nearest span around it.
   * @returns {?IgnoredResult} The first found, or `null`.
   */
  static #visit(node, discard, path, scope, outerSpan) {
    const span  = node.span ?? outerSpan;
    const visit = (/** @type {FlanNode} */ n, /** @type {Discard} */ d,
        /** @type {?Scope} */ s, /** @type {string|number} */ a,
        /** @type {string|number|undefined} */ b = undefined,
        /** @type {string|number|undefined} */ c = undefined) =>
      IgnoredResults.#visit(n, d, AstWalk.step(path, a, b, c), s,
        span);

    switch (node.kind) {
      case 'apply': {
        return IgnoredResults.#breakIn(node, true, path, scope, span)
          ?? visit(node.target, null, scope, 'target')
          ?? visit(node.args, null, scope, 'args')
          ?? ((node.keywords === null)
            ? null
            : visit(node.keywords, null, scope, 'keywords'));
      }

      case 'block': {
        return IgnoredResults.#visitBlock(node, discard, path, scope, span);
      }

      case 'call': {
        const found =
          IgnoredResults.#breakIn(node, node.args.length !== 0, path, scope,
            span)
          ?? visit(node.target, null, scope, 'target')
          ?? (node.argsAreLiterals
            ? null
            : IgnoredResults.#visitAll(node.args, null,
              AstWalk.step(path, 'args'), scope, span));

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

        // In a class's code, its own name, `this`, the instance variables,
        // and the helper functions hide breakers of those names.
        let inner = { name: node.ownName, entry: null, parent: scope };

        inner = { name: 'this', entry: null, parent: inner };

        for (const v of node.instanceVars) {
          inner = { name: v.name, entry: null, parent: inner };
        }

        for (const f of [...node.instanceFuncs, ...node.staticFuncs]) {
          inner = { name: /** @type {string} */ (f.name), entry: null,
            parent: inner };
        }

        for (const v of node.staticVars) {
          inner = { name: v.name, entry: null, parent: inner };
        }

        return visit(node.instanceConstructor, null, inner,
          'instanceConstructor')
          ?? IgnoredResults.#visitAll(node.instanceMethods, null,
            AstWalk.step(path, 'instanceMethods'), inner, span)
          ?? IgnoredResults.#visitAll(node.instanceFuncs, null,
            AstWalk.step(path, 'instanceFuncs'), inner, span)
          ?? IgnoredResults.#visitStaticConstructor(node.staticConstructor,
            AstWalk.step(path, 'staticConstructor'), inner, span)
          ?? IgnoredResults.#visitAll(node.staticMethods, null,
            AstWalk.step(path, 'staticMethods'), inner, span)
          ?? IgnoredResults.#visitAll(node.staticFuncs, null,
            AstWalk.step(path, 'staticFuncs'), inner, span);
      }

      case 'function': {
        // The parameters and the function's own name hide breakers of those
        // names.
        let inner = scope;

        if (node.name !== null) {
          inner = { name: node.name, entry: null, parent: inner };
        }

        for (const p of node.params) {
          inner = { name: p.name, entry: null, parent: inner };
        }

        const { expr } = node;

        return (expr.kind === 'block')
          ? IgnoredResults.#visitBlock(/** @type {BlockNode} */ (expr), null,
            AstWalk.step(path, 'expr'), inner, expr.span ?? span, true)
          : visit(expr, null, inner, 'expr');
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
        // values, as an `if` does its blocks'; its `finally`'s value goes
        // nowhere always. The catch name hides a breaker of its name in the
        // handler.
        const branch = ((discard === null) || (path === null))
          ? discard
          : {
            construct:      discard.construct ?? 'try',
            lastInFunction: discard.lastInFunction
          };
        const inner = (node.catchName === null)
          ? scope
          : { name: node.catchName, entry: null, parent: scope };

        return visit(node.body, branch, scope, 'body')
          ?? ((node.handler === null)
            ? null
            : visit(node.handler, branch, inner, 'handler'))
          ?? ((node.finally === null)
            ? null
            : visit(node.finally,
              IgnoredResults.#discarding(path, 'finally', false), scope,
              'finally'));
      }

      case 'loop': {
        // A loop's block is evaluated time and again, and its value each time
        // goes nowhere.
        return visit(node.expr,
          IgnoredResults.#discarding(path, null, false), scope, 'expr');
      }

      case 'program': {
        let inner = scope;

        for (const name of node.importedNames) {
          inner = { name, entry: null, parent: inner };
        }

        return visit(node.body, null, inner, 'body');
      }

      case 'voidWrangler': {
        return IgnoredResults.#visitAll(node.operands, null,
          AstWalk.step(path, 'operands'), scope, span);
      }

      case 'import':
      case 'intrinsics':
      case 'literal':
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
   * @param {import('#x/Call').Call|import('#x/Apply').Apply} node The call.
   * @param {boolean} hasValue Whether it passes a value.
   * @param {?Array<string|number>} path Its path from the root, when
   *   explaining; `null` when only finding.
   * @param {?Scope} scope The names in scope around it.
   * @param {?FlanSpan} span Its span, or the nearest around it.
   * @returns {?IgnoredResult} The finding, or `null`.
   */
  static #breakIn(node, hasValue, path, scope, span) {
    const { target } = node;

    if (!hasValue || (node.name !== Block.BREAK_METHOD)
        || (target.kind !== 'varRef')) {
      return null;
    }

    const entry = IgnoredResults.#lookup(scope, target.name)?.entry ?? null;

    if ((entry === null) || !entry.discarded) {
      return null;
    } else if (path === null) {
      return IgnoredResults.#FOUND;
    }

    const naming = IgnoredResults.#namingOf(target.name);

    return Object.freeze({
      kind:           'break',
      construct:      naming.construct,
      name:           naming.name,
      lastInFunction: false,
      path:           Object.freeze(path),
      span
    });
  }

  /**
   * Visits a class's static constructor, as a function: but each block among
   * its body's statements (each a static block, as the parser makes it) is
   * visited as a function's body is, its value not discarded, as the
   * constructor's body's is not.
   *
   * @param {FlanFunction} node The static constructor.
   * @param {?Array<string|number>} path Its path from the root, when
   *   explaining; `null` when only finding.
   * @param {?Scope} scope The names in scope around it.
   * @param {?FlanSpan} span The nearest span around it.
   * @returns {?IgnoredResult} The first found, or `null`.
   */
  static #visitStaticConstructor(node, path, scope, span) {
    const body = node.expr;

    if ((body.kind !== 'block') || (body.breaker !== null)
        || (body.vars.length !== 0) || (body.funcs.length !== 0)) {
      return IgnoredResults.#visit(node, null, path, scope, span);
    }

    const at = AstWalk.step(path, 'expr');

    for (const [i, statement] of body.statements.entries()) {
      const stPath = AstWalk.step(at, 'statements', i);
      const found  = (statement.kind === 'block')
        ? IgnoredResults.#visitBlock(/** @type {BlockNode} */ (statement),
          null, stPath, scope, statement.span ?? span, true)
        : IgnoredResults.#visit(statement,
          IgnoredResults.#discarding(stPath, null, false), stPath, scope,
          span);

      if (found !== null) {
        return found;
      }
    }

    return (body.result === null)
      ? null
      : IgnoredResults.#visit(body.result, null,
        AstWalk.step(at, 'result'), scope, span);
  }

  /**
   * Visits a block: its result, when its value is discarded, is a stated
   * result which goes nowhere; its statements' values are discarded; and its
   * breaker, if any, is bound for what is in it.
   *
   * @param {BlockNode} node The block.
   * @param {Discard} discard Whether its value is discarded, and by what.
   * @param {?Array<string|number>} path Its path from the root, when
   *   explaining; `null` when only finding.
   * @param {?Scope} scope The names in scope around it.
   * @param {?FlanSpan} span Its span, or the nearest around it.
   * @param {boolean} [isFunctionBody] Whether it is a function's body.
   * @returns {?IgnoredResult} The first found, or `null`.
   */
  static #visitBlock(node, discard, path, scope, span, isFunctionBody = false) {
    const { breaker, funcs, result, statements, vars } = node;
    const nested = IgnoredResults.#isNested(node);

    if ((discard !== null) && (result !== null) && !nested) {
      if (path === null) {
        return IgnoredResults.#FOUND;
      }

      const named = (discard.construct === null)
        ? IgnoredResults.#namingOf(breaker)
        : { construct: discard.construct, name: discard.name ?? null };

      return Object.freeze({
        kind:           'result',
        construct:      named.construct,
        name:           named.name,
        lastInFunction: discard.lastInFunction,
        path:           Object.freeze([...path, 'result']),
        span:           result.span ?? span
      });
    }

    let inner = scope;

    if (breaker !== null) {
      inner = {
        name:   breaker,
        entry:  (discard !== null)
          ? IgnoredResults.#DISCARDED_ENTRY
          : IgnoredResults.#USED_ENTRY,
        parent: inner
      };
    }

    for (const v of vars) {
      inner = { name: v.name, entry: null, parent: inner };
    }

    for (const f of funcs) {
      inner = { name: /** @type {string} */ (f.name), entry: null,
        parent: inner };
    }

    const found = IgnoredResults.#visitAll(vars, null,
      AstWalk.step(path, 'vars'), inner, span)
      ?? IgnoredResults.#visitAll(funcs, null,
        AstWalk.step(path, 'funcs'), inner, span);

    if (found !== null) {
      return found;
    }

    // A `while`'s inner block's statement is the `if` whose `then` is the
    // `while`'s block, which a stated result in it would give as the
    // `while`'s.
    const isContinue = (breaker === IgnoredResults.#BREAK_CONTINUE);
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
      const stFound = IgnoredResults.#visit(statement, stDiscard,
        AstWalk.step(path, 'statements', i), inner, span);

      if (stFound !== null) {
        return stFound;
      }
    }

    const resultPath = AstWalk.step(path, 'result');

    if (result === null) {
      return null;
    } else if (!nested) {
      return IgnoredResults.#visit(result, null, resultPath, inner, span);
    } else if (discard === null) {
      // A nested block is the rest of this one: of a function's body, too.
      return IgnoredResults.#visitBlock(/** @type {BlockNode} */ (result),
        null, resultPath, inner, result.span ?? span, isFunctionBody);
    }

    // A nested block's value is discarded where this one's is, by what
    // discards this one, which it names as this one would be named.
    const passed = ((path === null) || (discard.construct !== null))
      ? discard
      : {
        ...IgnoredResults.#namingOf(breaker),
        lastInFunction: discard.lastInFunction
      };

    return IgnoredResults.#visit(result, passed, resultPath, inner, span);
  }

  /**
   * Checks whether a block's result is a nested block, as the parser makes
   * one for a declaration after a statement (or a `const` or `let` after a
   * function statement), per the manual's page on Flan AST types: the
   * result is a `Block` with no breaker which begins with a definition (its
   * `vars` or `funcs` not empty), and the block's `resultOpt` is `true`,
   * passing the nested block's result through. Such a result is the rest of
   * the block, not a stated result.
   *
   * @param {BlockNode} node The block.
   * @returns {boolean} Whether its result is a nested block.
   */
  static #isNested(node) {
    const { result } = node;

    if (!node.resultOpt || (result?.kind !== 'block')) {
      return false;
    }

    const inner = /** @type {BlockNode} */ (result);

    return (inner.breaker === null)
      && ((inner.vars.length !== 0) || (inner.funcs.length !== 0));
  }

  /**
   * Makes a discarding: the shared {@link #DISCARDED} when only finding,
   * else one which says by what.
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
