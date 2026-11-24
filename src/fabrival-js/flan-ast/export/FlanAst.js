import { FabrivalInternalError } from '@this/error';

import { AstPayload } from '#p/AstPayload';
import { Access } from '#x/Access';
import { Construction } from '#x/Construction';
import { Declaration } from '#x/Declaration';
import { Expression } from '#x/Expression';
import { Literal } from '#x/Literal';
import { Part } from '#x/Part';
import { Program } from '#x/Program';
import { Spread } from '#x/Spread';
import { Variable } from '#x/Variable';
import { VoidEntry } from '#x/VoidEntry';
import { VoidWrangler } from '#x/VoidWrangler';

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
   * Does the work of {@link #withoutSpans}.
   *
   * @param {FlanNode} node The node.
   * @returns {FlanNode} The node with no spans.
   */
  static #withoutSpans(node) {
    const strip    = FlanAst.#withoutSpans;
    const stripAll =
      (/** @type {ReadonlyArray<*>} */ list) => list.map((n) => strip(n));

    switch (node.kind) {
      case 'access': {
        const { form, text } = node;

        switch (form) {
          case 'getter': {
            return Access.getter(text, node.name);
          }

          case 'bracket': {
            return Access.bracket(text,
              /** @type {*} */ (strip(node.key)));
          }

          case 'call': {
            return Access.call(text, /** @type {*} */ (stripAll(node.args)));
          }

          default: {
            return Access.method(text, node.name,
              /** @type {*} */ (stripAll(node.args)));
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
              (typeof key === 'string') ? key : strip(key),
              strip(value)
            ];
          }

          return strip(part);
        });

        return Construction.of(node.type, parts);
      }

      case 'declaration': {
        return Declaration.of(node.name, node.text,
          /** @type {Expression} */ (strip(node.expression)));
      }

      case 'expression': {
        return Expression.of(
          /** @type {*} */ (strip(node.primary)),
          /** @type {Array<Access>} */ (stripAll(node.accesses)));
      }

      case 'literal': {
        return Literal.of(node.value);
      }

      case 'part': {
        return Part.of(node.position, node.text,
          /** @type {Expression} */ (strip(node.expression)));
      }

      case 'program': {
        return Program.of(/** @type {*} */ (stripAll(node.statements)));
      }

      case 'spread': {
        return Spread.of(node.position, node.text,
          /** @type {Expression} */ (strip(node.expression)));
      }

      case 'variable': {
        return Variable.of(node.name);
      }

      case 'voidEntry': {
        return VoidEntry.of();
      }

      case 'voidWrangler': {
        return VoidWrangler.of(
          /** @type {Array<Expression>} */ (stripAll(node.operands)),
          node.texts);
      }

      default: {
        throw FabrivalInternalError.unexpectedNodeKind(
          /** @type {*} */ (node).kind);
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
