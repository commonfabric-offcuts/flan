import {
  BaseFabricValue, FabricArray, FabricInt, FabricRecord, FabricString,
  FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

/**
 * @typedef {{ path?: string, start?: number, length?: number }} FlanSpan
 * Where a node's source text is, per the manual's page on Flan AST types:
 * the source's path, and the node's first code point and its length in code
 * points, counted from the start of the source. Each field is optional; a
 * node whose span has no `path` takes the nearest enclosing node's.
 */

/**
 * Helpers for making the payloads of the Flan AST types, per the manual's
 * page on them: each node is an instance whose tag is in the
 * `core.flan.ast` namespace and whose payload is a record of its fields,
 * with an optional `span`.
 */
export class AstPayload {
  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The kinds of node which are expressions:
   * those which evaluate to a value (or, for some, to `void`).
   */
  static EXPRESSION_KINDS = Object.freeze([
    'literal', 'varRef', 'call', 'apply', 'voidWrangler', 'intrinsics', 'block',
    'if', 'loop', 'function', 'isVoid'
  ]);

  /**
   * @type {string} The types of the expression nodes, as argument errors
   * name what a node must be.
   */
  static EXPRESSION_TYPES =
    'Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If|Loop'
    + '|Function|IsVoid';

  /**
   * @type {string} The types of the statement nodes (the expression nodes
   * and the definitions), as argument errors name what a node must be.
   */
  static STATEMENT_TYPES =
    `${AstPayload.EXPRESSION_TYPES}|VarDef|FunctionDefs|VarSet`;

  /** @type {string} The tag namespace of the Flan AST types. */
  static NAMESPACE = 'core.flan.ast';

  /**
   * @type {ReadonlyArray<string>} The kinds of node which are statements
   * but not expressions.
   */
  static #STATEMENT_ONLY_KINDS =
    Object.freeze(['varDef', 'functionDefs', 'varSet']);

  /**
   * Tells whether something is an expression node, one of the kinds
   * {@link AstPayload.EXPRESSION_KINDS} names.
   *
   * @param {*} node The thing.
   * @returns {boolean} Whether it is.
   */
  static isExpression(node) {
    return AstPayload.EXPRESSION_KINDS.includes(node?.kind);
  }

  /**
   * Tells whether something is a statement node: an expression node, or one
   * of the kinds which are statements only (a declaration, a run of function
   * definitions, or an assignment).
   *
   * @param {*} node The thing.
   * @returns {boolean} Whether it is.
   */
  static isStatement(node) {
    return AstPayload.isExpression(node)
      || AstPayload.#STATEMENT_ONLY_KINDS.includes(node?.kind);
  }

  /**
   * Makes an `array` of values.
   *
   * @param {ReadonlyArray<BaseFabricValue>} items The elements.
   * @returns {FabricArray} The array.
   */
  static array(items) {
    return new FabricArray(items);
  }

  /**
   * Gets the names a statement declares, for a statement sequence's or a
   * block's check that no name is declared twice: a `VarDef`'s name, or the
   * names of a `FunctionDefs`' functions.
   *
   * @param {*} statement The statement.
   * @returns {?ReadonlyArray<string>} The names, or `null` if the statement
   *   is no declaration.
   */
  static declaredNamesOf(statement) {
    switch (statement?.kind) {
      case 'varDef':       return [statement.name];
      case 'functionDefs': return statement.names;
      default:             return null;
    }
  }

  /**
   * Makes an `int` from a JS number.
   *
   * @param {number} value The value, a safe integer.
   * @returns {FabricInt} The `int`.
   */
  static int(value) {
    return new FabricInt(BigInt(value));
  }

  /**
   * Makes a payload: a record of the given fields, and `span` if there is
   * one.
   *
   * @param {Array<[string, BaseFabricValue]>} fields The fields.
   * @param {?FlanSpan} span The span, or `null` for none.
   * @returns {FabricRecord} The payload.
   */
  static payload(fields, span) {
    return new FabricRecord((span === null)
      ? fields
      : [...fields, ['span', AstPayload.#spanValue(span)]]);
  }

  /**
   * Checks a span given to a node's constructor, and makes the frozen copy
   * the node keeps, with just the fields given. A span with none of the
   * fields is no span.
   *
   * @param {*} span The span, or `null` (or `undefined`) for none.
   * @returns {?FlanSpan} The span, or `null` for none.
   */
  static spanOf(span) {
    if ((span === null) || (span === undefined)) {
      return null;
    } else if (typeof span !== 'object') {
      throw AstPayload.#badSpan();
    }

    const { path, start, length } = span;

    if (((path !== undefined) && (typeof path !== 'string'))
        || ((start !== undefined) && !AstPayload.#isCount(start))
        || ((length !== undefined) && !AstPayload.#isCount(length))) {
      throw AstPayload.#badSpan();
    }

    /** @type {FlanSpan} */
    const result = {};

    if (path !== undefined) {
      result.path = path;
    }

    if (start !== undefined) {
      result.start = start;
    }

    if (length !== undefined) {
      result.length = length;
    }

    return (Object.keys(result).length === 0) ? null : Object.freeze(result);
  }

  /**
   * Makes a `string`.
   *
   * @param {string} value The string.
   * @returns {FabricString} The `string`.
   */
  static string(value) {
    return new FabricString(value);
  }

  /**
   * Makes a `symbol`.
   *
   * @param {string} name The symbol's string.
   * @returns {FabricSymbol} The `symbol`.
   */
  static symbol(name) {
    return new FabricSymbol(name);
  }

  /**
   * Makes the tag of a Flan AST type: `core.flan.ast.<name>@1`.
   *
   * @param {string} name The type's name.
   * @returns {FabricSymbol} The tag.
   */
  static tag(name) {
    return new FabricSymbol(`${AstPayload.NAMESPACE}.${name}@1`);
  }

  /**
   * Makes the error for a span which is not one.
   *
   * @returns {FabrivalArgumentError} The error.
   */
  static #badSpan() {
    return FabrivalArgumentError.mustBe('span',
      '`{ path?: string, start?: number, length?: number }`, counts whole '
      + 'and not negative');
  }

  /**
   * Indicates whether a value is a whole, non-negative, safe JS number.
   *
   * @param {*} value The value.
   * @returns {boolean} `true` iff it is.
   */
  static #isCount(value) {
    return Number.isSafeInteger(value) && (value >= 0);
  }

  /**
   * Makes the `span` field's value.
   *
   * @param {FlanSpan} span The span.
   * @returns {FabricRecord} The record.
   */
  static #spanValue(span) {
    /** @type {Array<[string, BaseFabricValue]>} */
    const fields = [];

    if (span.length !== undefined) {
      fields.push(['length', AstPayload.int(span.length)]);
    }

    if (span.path !== undefined) {
      fields.push(['path', AstPayload.string(span.path)]);
    }

    if (span.start !== undefined) {
      fields.push(['start', AstPayload.int(span.start)]);
    }

    return new FabricRecord(fields);
  }

  static {
    Object.freeze(this);
  }
}
