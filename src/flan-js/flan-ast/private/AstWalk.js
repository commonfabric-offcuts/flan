import { FlanInternalError } from '@this/error';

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
   * Walks a tree depth first in each node's field order, with the names
   * declared around each node (which hide what is outside), calling a
   * visitor on each node until it finds something.
   *
   * @param {FlanNode} node The node.
   * @param {ReadonlyArray<string|number>} path Its path.
   * @param {Set<string>} shadow The names declared around it.
   * @param {?FlanSpan} outerSpan The nearest span around it.
   * @param {(node: *, path: ReadonlyArray<string|number>,
   *   shadow: Set<string>, span: ?FlanSpan) => *} visit The visitor, which
   *   gives what it found, or `null` for nothing.
   * @returns {*} What the visitor found first, or `null`.
   */
  static firstOf(node, path, shadow, outerSpan, visit) {
    const span  = node.span ?? outerSpan;
    const found = visit(node, path, shadow, span);

    if (found !== null) {
      return found;
    }

    const walk = (/** @type {*} */ n, /** @type {Array<string|number>} */ at,
        /** @type {Set<string>} */ s = shadow) =>
      AstWalk.firstOf(n, [...path, ...at], s, span, visit);
    const walkAll = (/** @type {ReadonlyArray<*>} */ list, /** @type {string} */
        field, /** @type {Set<string>} */ s = shadow) => {
      for (let i = 0; i < list.length; i++) {
        const got = walk(list[i], [field, i], s);

        if (got !== null) {
          return got;
        }
      }

      return null;
    };
    const plus = (/** @type {Iterable<string>} */ names) =>
      new Set([...shadow, ...names]);

    switch (node.kind) {
      case 'apply': {
        return walk(node.target, ['target']) ?? walk(node.args, ['args'])
          ?? ((node.keywords === null) ? null : walk(node.keywords, ['keywords']));
      }

      case 'block': {
        const inner = plus([...node.vars.map((/** @type {*} */ v) => v.name),
          ...node.funcs.map((/** @type {*} */ f) => f.name)]);

        for (let i = 0; i < node.vars.length; i++) {
          const got = walk(node.vars[i].expr, ['vars', i, 'expr'], inner);

          if (got !== null) {
            return got;
          }
        }

        return walkAll(node.funcs, 'funcs', inner)
          ?? walkAll(node.statements, 'statements', inner)
          ?? ((node.result === null)
            ? null
            : walk(node.result, ['result'], inner));
      }

      case 'call': {
        const got = walk(node.target, ['target'])
          ?? (node.argsAreLiterals ? null : walkAll(node.args, 'args'));

        if (got !== null) {
          return got;
        }

        const { keywords } = node;

        if (keywords !== null) {
          for (let i = 1; i < keywords.length; i += 2) {
            const kwGot = walk(keywords[i], ['keywords', i]);

            if (kwGot !== null) {
              return kwGot;
            }
          }
        }

        return null;
      }

      case 'class': {
        const inner = plus([Class.THIS_NAME,
          ...node.vars.map((/** @type {*} */ v) => v.name),
          ...node.funcs.map((/** @type {*} */ f) => f.name)]);

        for (let i = 0; i < node.vars.length; i++) {
          const { expr } = node.vars[i];

          if (expr !== undefined) {
            const got = walk(expr, ['vars', i, 'expr'], inner);

            if (got !== null) {
              return got;
            }
          }
        }

        return ((node.construct === null)
          ? null
          : walk(node.construct, ['construct'], inner))
          ?? walkAll(node.methods, 'methods', inner)
          ?? walkAll(node.funcs, 'funcs', inner);
      }

      case 'function': {
        const names = node.params.map((/** @type {*} */ p) => p.name);

        if (node.name !== null) {
          names.push(node.name);
        }

        return walk(node.expr, ['expr'], plus(names));
      }

      case 'if': {
        return walk(node.test, ['test']) ?? walk(node.then, ['then'])
          ?? ((node.else === null) ? null : walk(node.else, ['else']));
      }

      case 'isVoid':
      case 'loop':
      case 'varDef':
      case 'varSet': {
        return walk(node.expr, ['expr']);
      }

      case 'program': {
        return walk(node.body, ['body'], plus(node.importedNames));
      }

      case 'throw': {
        return walk(node.problem, ['problem'])
          ?? ((node.keywords === null) ? null : walk(node.keywords, ['keywords']));
      }

      case 'try': {
        return walk(node.body, ['body'])
          ?? ((node.handler === null)
            ? null
            : walk(node.handler, ['handler'],
              (node.catchName === null) ? shadow : plus([node.catchName])))
          ?? ((node.finally === null) ? null : walk(node.finally, ['finally']));
      }

      case 'voidWrangler': {
        return walkAll(node.operands, 'operands');
      }

      case 'import':
      case 'intrinsics':
      case 'literal':
      case 'varRef': {
        return null;
      }

      default: {
        throw FlanInternalError.unexpectedNodeKind(
          /** @type {{ kind: string }} */ (node).kind);
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
