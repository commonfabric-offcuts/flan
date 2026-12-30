import { FlanArgError } from '@this/error';

import { AstWalk } from '#p/AstWalk';
import { NameScope } from '#p/NameScope';
import { VarRef } from '#x/VarRef';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#p/NameScope').NamesInScope} NamesInScope */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/**
 * @typedef {{
 *   name: string,
 *   node: FlanNode,
 *   path: ?ReadonlyArray<string|number>,
 *   span: ?FlanSpan
 * }} OwnDeclarationUse
 * A use of a name in its own declaration's expression: `name`, the name;
 * `node`, the use, a `VarRef` or a `VarSet`; `path`, the steps from the root to
 * that (as an AST error's path is written; `null` only within the check, while
 * only finding, before a second walk says where); and `span`, the span of the
 * use, or of the nearest node around it with one, or `null`.
 */

/**
 * The check that no `const` or `let` declaration uses the name it declares
 * in its own expression (see the manual's page on declarations): within a
 * `Block`'s `VarDef`'s `expr`, a `VarRef` or a `VarSet` of the `VarDef`'s
 * name, which no binding inside the `expr` hides, is the error, in a function
 * inside the `expr` as much as anywhere else in it. A function's own name in
 * its own expression, and a function or class statement's name in its own
 * code, are other bindings, which this does not concern. This is the one place
 * the rule is checked, for a tree parsed from text and for one read from data
 * alike.
 */
export class OwnDeclarationUses {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Finds the uses in a tree, depth first in each node's field order, of a name
   * in its own declaration's expression.
   *
   * @param {FlanNode} root The tree's root.
   * @returns {Array<OwnDeclarationUse>} All of them, in order.
   */
  static allOf(root) {
    if (typeof root?.kind !== 'string') {
      throw FlanArgError.mustBe('root', 'a node of a parsed program');
    }

    // Find, making no paths for an error's sake; then, only if something is
    // found, walk again with paths, to say where.
    const none = new Set();

    if (OwnDeclarationUses.#walk(root, null, null, none, null,
      (use) => use) === null) {
      return [];
    }

    /** @type {Array<OwnDeclarationUse>} */
    const found = [];

    OwnDeclarationUses.#walk(root, [], null, none, null, (use) => {
      found.push(use);
      return null;
    });

    return found;
  }

  /**
   * Finds the first of what {@link #allOf} does.
   *
   * @param {FlanNode} root The tree's root.
   * @returns {?OwnDeclarationUse} The first, or `null` if there is none.
   */
  static firstOf(root) {
    return OwnDeclarationUses.allOf(root)[0] ?? null;
  }

  /**
   * Composes the message for a use, without its location, as the manual's
   * page on declarations catalogs it.
   *
   * @param {OwnDeclarationUse} found The use.
   * @returns {string} The message.
   */
  static messageOf(found) {
    return `Cannot use \`${VarRef.referenceTextOf(found.name)}\` in its own `
      + 'declaration.';
  }

  /**
   * Walks a tree, or a part of one, for the uses of a name in its own
   * declaration's expression. The names declared around the start reach back
   * only to the innermost declaration's expression the start is in (or to
   * the root): what is declared outside that has been taken out of the
   * pending names already; outside every declaration's expression, where
   * no name is pending, they are not kept. Each `Block` is walked here, part
   * by part, rather than by `AstWalk`, since each of its `VarDef`s'
   * expressions is in a scope of its own: the names before it, and its own
   * pending.
   *
   * @param {FlanNode} start Where to start.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {?NamesInScope} shadow The names declared around it, back to the
   *   innermost declaration's expression it is in, or `null` where no name
   *   is pending.
   * @param {Set<string>} pending The names of the declarations whose
   *   expressions it is in, which no binding between hides.
   * @param {?FlanSpan} outerSpan The nearest span around it.
   * @param {(use: OwnDeclarationUse) => ?OwnDeclarationUse} note Function
   *   called with each, which gives it back to end the walk with it, or `null`
   *   to go on.
   * @returns {?OwnDeclarationUse} What `note` ended the walk with, or `null`.
   */
  static #walk(start, path, shadow, pending, outerSpan, note) {
    return AstWalk.firstOf(start, path, shadow, outerSpan,
      (node, at, inScope, span) => {
        switch (node.kind) {
          case 'block': {
            return OwnDeclarationUses.#walkBlock(node, at, inScope, pending,
              span, note) ?? AstWalk.SKIP;
          }

          case 'varRef':
          case 'varSet': {
            return (pending.has(node.name)
                && !(/** @type {NamesInScope} */ (inScope)).has(node.name))
              ? note({
                name: node.name, node, path: at, span: node.span ?? span
              })
              : null;
          }

          default: {
            return null;
          }
        }
      });
  }

  /**
   * Walks a `Block` for the uses of a name in its own declaration's
   * expression: each `VarDef`'s expression, in which the names of the
   * `VarDef`s before it are declared and its own is pending; then the rest
   * of the block, in which all of its names are declared.
   *
   * @param {*} block The block.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {?NamesInScope} shadow The names declared around it, back to the
   *   innermost declaration's expression it is in, or `null` where no name
   *   is pending.
   * @param {Set<string>} pending The names pending around it.
   * @param {?FlanSpan} span Its span, or the nearest around.
   * @param {(use: OwnDeclarationUse) => ?OwnDeclarationUse} note As in
   *   {@link #walk}.
   * @returns {?OwnDeclarationUse} What `note` ended the walk with, or `null`.
   */
  static #walkBlock(block, path, shadow, pending, span, note) {
    const walk = (/** @type {*} */ n, /** @type {?NamesInScope} */ s,
        /** @type {Set<string>} */ p, /** @type {string} */ a,
        /** @type {number|undefined} */ b = undefined,
        /** @type {string|undefined} */ c = undefined) =>
      OwnDeclarationUses.#walk(n, AstWalk.step(path, a, b, c), s, p, span,
        note);

    // The names declared so far, kept only where a name is pending around
    // the block.
    const before = (shadow === null) ? null : new NameScope(shadow);

    if ((before !== null) && (block.breakerName !== null)) {
      before.add(block.breakerName);
    }

    for (let i = 0; i < block.vars.length; i++) {
      const { name, guard, expr } = block.vars[i];

      // In its own guard and expression, a declaration's name is pending, and
      // so is each name pending around the block which nothing between hides.
      const inner = (before === null)
        ? new Set()
        : new Set([...pending].filter((n) => !before.has(n)));

      inner.add(name);

      const got = ((guard === null)
        ? null
        : walk(guard, new Set(), inner, 'vars', i, 'guard'))
        ?? walk(expr, new Set(), inner, 'vars', i, 'expr');

      if (got !== null) {
        return got;
      }

      before?.add(name);
    }

    const all = (before === null)
      ? null
      : new NameScope(before,
        block.funcs.map((/** @type {*} */ f) => f.name));
    const walkAll = (/** @type {ReadonlyArray<*>} */ list,
        /** @type {string} */ field) => {
      for (let i = 0; i < list.length; i++) {
        const got = walk(list[i], all, pending, field, i);

        if (got !== null) {
          return got;
        }
      }

      return null;
    };

    return walkAll(block.funcs, 'funcs')
      ?? walkAll(block.statements, 'statements')
      ?? ((block.result === null)
        ? null
        : walk(block.result, all, pending, 'result'));
  }

  static {
    Object.freeze(this);
  }
}
