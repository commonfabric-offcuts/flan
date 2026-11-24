import { FabrivalInternalError } from '@this/error';

import { AccessExec } from '#p/AccessExec';
import { ConstructionExec } from '#p/ConstructionExec';
import { DeclarationExec } from '#p/DeclarationExec';
import { ExpressionExec } from '#p/ExpressionExec';
import { LiteralExec } from '#p/LiteralExec';
import { PartExec } from '#p/PartExec';
import { ProgramExec } from '#p/ProgramExec';
import { SpreadExec } from '#p/SpreadExec';
import { VariableExec } from '#p/VariableExec';
import { VoidWranglerExec } from '#p/VoidWranglerExec';

/** @typedef {import('@this/flan-ast').Access} Access */
/** @typedef {import('@this/flan-ast').Construction} Construction */
/** @typedef {import('@this/flan-ast').Declaration} Declaration */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Part} Part */
/** @typedef {import('@this/flan-ast').Spread} Spread */
/** @typedef {import('@this/flan-ast').VoidEntry} VoidEntry */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */
/** @typedef {import('@this/flan-ast').Expression} Expression */
/** @typedef {import('@this/flan-ast').Program} Program */
/** @typedef {import('@this/flan-ast').Variable} Variable */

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
 * any number of evaluations, in any environments.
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
   * @returns {ExpressionExec} Its translation.
   */
  static translateExpression(expression) {
    return new ExpressionExec(
      Translator.#translatePrimary(expression.primary),
      expression.accesses.map((access) => Translator.#translateAccess(access)),
      expression.span);
  }

  /**
   * Translates a program.
   *
   * @param {Program} program The program.
   * @returns {ProgramExec} Its translation.
   */
  static translateProgram(program) {
    return new ProgramExec(program.statements.map((statement) =>
      Translator.#translateStatement(statement)), program.span);
  }

  /**
   * Translates a getter call, a method call, a bracket form, or a call.
   *
   * @param {Access} access The access.
   * @returns {AccessExec} Its translation.
   */
  static #translateAccess(access) {
    const args = (access.form === 'getter')
      ? []
      : access.args.map((arg) => Translator.#translateArgument(arg));

    return new AccessExec(access, args);
  }

  /**
   * Translates an argument of a method call or a call, or a bracket form's
   * key.
   *
   * @param {Literal|Construction|Part|Spread} arg The argument.
   * @returns {LiteralExec|ConstructionExec|PartExec|SpreadExec} Its
   *   translation.
   */
  static #translateArgument(arg) {
    switch (arg.kind) {
      case 'construction': {
        return Translator.#translateConstruction(arg);
      }

      case 'literal': {
        return new LiteralExec(arg.value);
      }

      case 'part': {
        return Translator.#translatePart(arg);
      }

      case 'spread': {
        return Translator.#translateSpread(arg);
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
   * @returns {ConstructionExec} Its translation.
   */
  static #translateConstruction(construction) {
    const parts = construction.parts.map((part) => {
      if (typeof part === 'number') {
        // A run of holes.
        return part;
      } else if (Array.isArray(part)) {
        // A record entry: a key, a plain string or a part, and a value.
        const [key, value] = part;

        return [
          (typeof key === 'string') ? key : Translator.#translatePart(key),
          Translator.#translateEntryValue(value)
        ];
      }

      return Translator.#translateEntryValue(part);
    });

    return new ConstructionExec(construction, parts);
  }

  /**
   * Translates what stands at a value position of a construction: an array
   * element, a record value, a spread, or an instance tag or payload.
   *
   * @param {Literal|Construction|Part|Spread|VoidEntry} value The value.
   * @returns {?(LiteralExec|ConstructionExec|PartExec|SpreadExec)} Its
   *   translation, or `null` for a `void` entry.
   */
  static #translateEntryValue(value) {
    return (value.kind === 'voidEntry')
      ? null
      : Translator.#translateArgument(value);
  }

  /**
   * Translates an expression at a position, or an argument.
   *
   * @param {Part} part The part.
   * @returns {PartExec} Its translation.
   */
  static #translatePart(part) {
    return new PartExec(part,
      Translator.translateExpression(part.expression));
  }

  /**
   * Translates an expression's `primary`.
   *
   * @param {Variable|Literal|Construction|Expression|VoidWrangler} primary
   *   The `primary`.
   * @returns {VariableExec|LiteralExec|ConstructionExec|ExpressionExec
   *   |VoidWranglerExec} Its translation.
   */
  static #translatePrimary(primary) {
    switch (primary.kind) {
      case 'construction': {
        return Translator.#translateConstruction(primary);
      }

      case 'expression': {
        return Translator.translateExpression(primary);
      }

      case 'literal': {
        return new LiteralExec(primary.value);
      }

      case 'variable': {
        return new VariableExec(primary);
      }

      case 'voidWrangler': {
        return new VoidWranglerExec(primary.operands.map((operand) =>
          Translator.translateExpression(operand)));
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
   * @returns {SpreadExec} Its translation.
   */
  static #translateSpread(spread) {
    return new SpreadExec(spread,
      Translator.translateExpression(spread.expression));
  }

  /**
   * Translates a statement of a program.
   *
   * @param {Expression|Declaration} statement The statement.
   * @returns {ExpressionExec|DeclarationExec} Its translation.
   */
  static #translateStatement(statement) {
    switch (statement.kind) {
      case 'declaration': {
        return new DeclarationExec(statement,
          Translator.translateExpression(statement.expression));
      }

      case 'expression': {
        return Translator.translateExpression(statement);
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
