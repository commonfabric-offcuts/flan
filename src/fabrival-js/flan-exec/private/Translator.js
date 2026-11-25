import { FabrivalInternalError } from '@this/error';

import { AccessExec } from '#p/AccessExec';
import { ConstructionExec } from '#p/ConstructionExec';
import { ExpressionExec } from '#p/ExpressionExec';
import { LiteralExec } from '#p/LiteralExec';
import { PartExec } from '#p/PartExec';
import { ProgramExec } from '#p/ProgramExec';
import { SpreadExec } from '#p/SpreadExec';
import { VarDefExec } from '#p/VarDefExec';
import { VarRefExec } from '#p/VarRefExec';
import { VoidWranglerExec } from '#p/VoidWranglerExec';

/** @typedef {import('@this/flan-ast').Access} Access */
/** @typedef {import('@this/flan-ast').Construction} Construction */
/** @typedef {import('@this/flan-ast').VarDef} VarDef */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Part} Part */
/** @typedef {import('@this/flan-ast').Spread} Spread */
/** @typedef {import('@this/flan-ast').VoidEntry} VoidEntry */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */
/** @typedef {import('@this/flan-ast').Expression} Expression */
/** @typedef {import('@this/flan-ast').Program} Program */
/** @typedef {import('@this/flan-ast').VarRef} VarRef */
/**
 * @typedef {{ path?: string, start?: number, length?: number }} FlanSpan A
 * node's span, as `@this/flan-ast` defines it.
 */

/**
 * The translation of a parsed program or expression (an AST, whose nodes are
 * data and do nothing) into the internal objects which evaluate it: one for
 * each node, of a class for that node's kind (`ExpressionExec` for an
 * `Expression`, and so on), each of which evaluates its own part of the whole
 * and holds what it needs for that, made ready once. This is the one place
 * which tells nodes apart by their `kind`; what each kind does when it is
 * evaluated is the business of its internal object's class. The internal
 * objects are particular to this implementation, and the AST is not: it is
 * what parsing a program produces, whatever runs it.
 *
 * Translation depends on nothing but the AST, so the same translation serves
 * any number of evaluations, in any environments. A node's span may leave its
 * `path` to be inherited from the nearest enclosing node's; translation
 * fills each one in, so that what an error reports names its source.
 */
export class Translator {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Translates an expression.
   *
   * @param {Expression} expression The expression.
   * @param {?string} [path] The path its span inherits, or `null` for
   *   none.
   * @returns {ExpressionExec} Its translation.
   */
  static translateExpression(expression, path = null) {
    const span  = Translator.#spanOf(expression, path);
    const inner = span?.path ?? path;

    return new ExpressionExec(
      Translator.#translatePrimary(expression.primary, inner),
      expression.accesses.map((access) =>
        Translator.#translateAccess(access, inner)),
      span);
  }

  /**
   * Translates a program.
   *
   * @param {Program} program The program.
   * @returns {ProgramExec} Its translation.
   */
  static translateProgram(program) {
    const span  = Translator.#spanOf(program, null);
    const inner = span?.path ?? null;

    return new ProgramExec(program.statements.map((statement) =>
      Translator.#translateStatement(statement, inner)), span);
  }

  /**
   * Translates a getter call, a method call, a bracket form, or a call.
   *
   * @param {Access} access The access.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @returns {AccessExec} Its translation.
   */
  static #translateAccess(access, path) {
    const span  = Translator.#spanOf(access, path);
    const inner = span?.path ?? path;
    const args  = (access.form === 'getter')
      ? []
      : access.args.map((arg) => Translator.#translateArgument(arg, inner));

    return new AccessExec(access, args, span);
  }

  /**
   * Translates an argument of a method call or a call, or a bracket form's
   * key.
   *
   * @param {Literal|Construction|Part|Spread} arg The argument.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @returns {LiteralExec|ConstructionExec|PartExec|SpreadExec} Its
   *   translation.
   */
  static #translateArgument(arg, path) {
    switch (arg.kind) {
      case 'construction': {
        return Translator.#translateConstruction(arg, path);
      }

      case 'literal': {
        return new LiteralExec(arg.value);
      }

      case 'part': {
        return Translator.#translatePart(arg, path);
      }

      case 'spread': {
        return Translator.#translateSpread(arg, path);
      }

      default: {
        throw Translator.#unexpected(arg);
      }
    }
  }

  /**
   * Translates a construction, with its parts.
   *
   * @param {Construction} construction The construction.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @returns {ConstructionExec} Its translation.
   */
  static #translateConstruction(construction, path) {
    const span  = Translator.#spanOf(construction, path);
    const inner = span?.path ?? path;
    const parts = construction.parts.map((part) => {
      if (typeof part === 'number') {
        // A run of holes.
        return part;
      } else if (Array.isArray(part)) {
        // A record entry: a key, a plain string or a part, and a value.
        const [key, value] = part;

        return [
          (typeof key === 'string')
            ? key
            : Translator.#translatePart(key, inner),
          Translator.#translateEntryValue(value, inner)
        ];
      }

      return Translator.#translateEntryValue(part, inner);
    });

    return new ConstructionExec(construction, parts, span);
  }

  /**
   * Translates what stands at a value position of a construction: an array
   * element, a record value, a spread, or an instance tag or payload.
   *
   * @param {Literal|Construction|Part|Spread|VoidEntry} value The value.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @returns {?(LiteralExec|ConstructionExec|PartExec|SpreadExec)} Its
   *   translation, or `null` for a `void` entry.
   */
  static #translateEntryValue(value, path) {
    return (value.kind === 'voidEntry')
      ? null
      : Translator.#translateArgument(value, path);
  }

  /**
   * Translates an expression at a position, or an argument.
   *
   * @param {Part} part The part.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @returns {PartExec} Its translation.
   */
  static #translatePart(part, path) {
    const span = Translator.#spanOf(part, path);

    return new PartExec(part,
      Translator.translateExpression(part.expression, span?.path ?? path),
      span);
  }

  /**
   * Translates an expression's `primary`.
   *
   * @param {VarRef|Literal|Construction|Expression|VoidWrangler} primary
   *   The `primary`.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @returns {VarRefExec|LiteralExec|ConstructionExec|ExpressionExec
   *   |VoidWranglerExec} Its translation.
   */
  static #translatePrimary(primary, path) {
    switch (primary.kind) {
      case 'construction': {
        return Translator.#translateConstruction(primary, path);
      }

      case 'expression': {
        return Translator.translateExpression(primary, path);
      }

      case 'literal': {
        return new LiteralExec(primary.value);
      }

      case 'varRef': {
        return new VarRefExec(primary, Translator.#spanOf(primary, path));
      }

      case 'voidWrangler': {
        const inner = Translator.#spanOf(primary, path)?.path ?? path;

        return new VoidWranglerExec(primary.operands.map((operand) =>
          Translator.translateExpression(operand, inner)));
      }

      default: {
        throw Translator.#unexpected(primary);
      }
    }
  }

  /**
   * Translates a spread.
   *
   * @param {Spread} spread The spread.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @returns {SpreadExec} Its translation.
   */
  static #translateSpread(spread, path) {
    const span = Translator.#spanOf(spread, path);

    return new SpreadExec(spread,
      Translator.translateExpression(spread.expression, span?.path ?? path),
      span);
  }

  /**
   * Gets a node's span with the path it inherits filled in, if it has none
   * of its own: what an error at the node reports.
   *
   * @param {{ span: ?FlanSpan }} node The node.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @returns {?FlanSpan} The span, or `null` if the node has none.
   */
  static #spanOf(node, path) {
    const span = node.span;

    return ((span === null) || (path === null) || (span.path !== undefined))
      ? span
      : Object.freeze({ ...span, path });
  }

  /**
   * Translates a statement of a program.
   *
   * @param {Expression|VarDef} statement The statement.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @returns {ExpressionExec|VarDefExec} Its translation.
   */
  static #translateStatement(statement, path) {
    switch (statement.kind) {
      case 'varDef': {
        const span  = Translator.#spanOf(statement, path);
        const inner = span?.path ?? path;

        return new VarDefExec(statement,
          Translator.translateExpression(statement.expression, inner),
          span, Translator.#spanOf(statement.expression, inner));
      }

      case 'expression': {
        return Translator.translateExpression(statement, path);
      }

      default: {
        throw Translator.#unexpected(statement);
      }
    }
  }

  /**
   * Makes the error for a node of a kind which cannot stand where it does.
   *
   * @param {never} node The node.
   * @returns {FabrivalInternalError} The error.
   */
  static #unexpected(node) {
    return FabrivalInternalError.unexpectedNodeKind(
      /** @type {{ kind: string }} */ (node).kind);
  }

  static {
    Object.freeze(this);
  }
}
