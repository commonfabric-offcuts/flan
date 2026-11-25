import { FabrivalInternalError } from '@this/error';

import { AstPayload } from '#p/AstPayload';
import { Access } from '#x/Access';
import { Construction } from '#x/Construction';
import { Expression } from '#x/Expression';
import { Literal } from '#x/Literal';
import { Part } from '#x/Part';
import { Program } from '#x/Program';
import { Spread } from '#x/Spread';
import { VarDef } from '#x/VarDef';
import { VarRef } from '#x/VarRef';
import { VoidEntry } from '#x/VoidEntry';
import { VoidWrangler } from '#x/VoidWrangler';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/**
 * Operations on Flan AST nodes as the values they are, per the manual's page
 * on Flan AST types: each node is an instance whose tag is in the
 * {@link FlanAst.NAMESPACE} namespace.
 */
export class FlanAst {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The tag namespace of the Flan AST types. */
  static NAMESPACE = AstPayload.NAMESPACE;

  /**
   * Gets a node with a `path` in its span: the same node, with its span's
   * `path` replaced by or set to the given one. For a node taken out of a
   * larger tree, whose span (or whose nodes' spans) left `path` to be
   * inherited from a node it is no longer inside.
   *
   * @template {FlanNode} T
   * @param {T} node The node.
   * @param {string} path The path.
   * @returns {T} The node with the path.
   */
  static withPath(node, path) {
    return FlanAst.withSpan(node, { ...node.span, path });
  }

  /**
   * Gets a node with a different span of its own: the same node, its fields
   * and the nodes inside it unchanged, with the given span in place of its
   * own.
   *
   * @template {FlanNode} T
   * @param {T} node The node.
   * @param {?FlanSpan} span The span, or `null` for none.
   * @returns {T} The node with the span.
   */
  static withSpan(node, span) {
    return /** @type {T} */ (FlanAst.#rebuild(node, (n) => n, span));
  }

  /**
   * Gets a node without its span, nor any span in the nodes inside it: what
   * two parses of equal texts from different sources, or at different
   * places in one, have in common.
   *
   * @template {FlanNode} T
   * @param {T} node The node.
   * @returns {T} The same node with no spans: an equal one where it had
   *   none.
   */
  static withoutSpans(node) {
    return /** @type {T} */ (FlanAst.#withoutSpans(node));
  }

  /**
   * Makes a node like a given one, with the nodes inside it mapped by a
   * function and with a given span of its own.
   *
   * @param {FlanNode} node The node.
   * @param {(node: FlanNode) => FlanNode} map The mapping of the nodes
   *   directly inside it.
   * @param {?FlanSpan} span The span for the new node, or `null` for none.
   * @returns {FlanNode} The new node.
   */
  static #rebuild(node, map, span) {
    const mapAll =
      (/** @type {ReadonlyArray<*>} */ list) => list.map((n) => map(n));

    switch (node.kind) {
      case 'access': {
        const { form } = node;

        switch (form) {
          case 'getter': {
            return Access.getter(node.name, span);
          }

          case 'bracket': {
            return Access.bracket(/** @type {*} */ (map(node.key)), span);
          }

          case 'call': {
            return Access.call(/** @type {*} */ (mapAll(node.args)), span);
          }

          default: {
            return Access.method(node.name,
              /** @type {*} */ (mapAll(node.args)), span);
          }
        }
      }

      case 'construction': {
        const parts = node.parts.map((part) => {
          if (typeof part === 'number') {
            return part;
          } else if (Array.isArray(part)) {
            const [key, value] = part;

            return [
              (typeof key === 'string') ? key : map(key),
              map(value)
            ];
          }

          return map(part);
        });

        return Construction.of(node.type, /** @type {*} */ (parts), span);
      }

      case 'varDef': {
        return VarDef.of(node.name,
          /** @type {Expression} */ (map(node.expression)), span);
      }

      case 'expression': {
        return Expression.of(
          /** @type {*} */ (map(node.primary)),
          /** @type {Array<Access>} */ (mapAll(node.accesses)), span);
      }

      case 'literal': {
        return Literal.of(node.value, span);
      }

      case 'part': {
        return Part.of(node.position,
          /** @type {Expression} */ (map(node.expression)), span);
      }

      case 'program': {
        return Program.of(/** @type {*} */ (mapAll(node.statements)), span);
      }

      case 'spread': {
        return Spread.of(node.position,
          /** @type {Expression} */ (map(node.expression)), span);
      }

      case 'varRef': {
        return VarRef.of(node.name, span);
      }

      case 'voidEntry': {
        return VoidEntry.of(span);
      }

      case 'voidWrangler': {
        return VoidWrangler.of(
          /** @type {Array<Expression>} */ (mapAll(node.operands)), span);
      }

      default: {
        throw FabrivalInternalError.unexpectedNodeKind(
          /** @type {*} */ (node).kind);
      }
    }
  }

  /**
   * Does the work of {@link #withoutSpans}.
   *
   * @param {FlanNode} node The node.
   * @returns {FlanNode} The node with no spans.
   */
  static #withoutSpans(node) {
    return FlanAst.#rebuild(node, FlanAst.#withoutSpans, null);
  }

  static {
    Object.freeze(this);
  }
}
