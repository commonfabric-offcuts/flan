import { FabrivalInternalError } from '@this/error';
import { FabricIntrinsics } from '@this/std-core';

import { CallExec } from '#p/CallExec';
import { ConstructionExec } from '#p/ConstructionExec';
import { HolesExec } from '#p/HolesExec';
import { LiteralExec } from '#p/LiteralExec';
import { ProgramExec } from '#p/ProgramExec';
import { SpreadExec } from '#p/SpreadExec';
import { VarDefExec } from '#p/VarDefExec';
import { VarRefExec } from '#p/VarRefExec';
import { VoidWranglerExec } from '#p/VoidWranglerExec';

/** @typedef {import('@this/flan-ast').Call} Call */
/** @typedef {import('@this/flan-ast').Construction} Construction */
/** @typedef {import('@this/flan-ast').Intrinsics} Intrinsics */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Program} Program */
/** @typedef {import('@this/flan-ast').Spread} Spread */
/** @typedef {import('@this/flan-ast').VarRef} VarRef */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * @typedef {Literal|VarRef|Construction|Call|VoidWrangler|Intrinsics}
 *   FlanExpression
 * An expression node.
 */

/**
 * The translation of a parsed program or expression (an AST, whose nodes are
 * data and do nothing) into the internal objects which evaluate it: one for
 * each node, of a class for that node's kind (`CallExec` for a `Call`, and so
 * on), each of which evaluates its own part of the whole and holds what it
 * needs for that, made ready once. This is the one place which tells nodes
 * apart by their `kind`, and which says, from where a node stands, what its
 * value is for (a spread in an array construction, a record construction, or
 * a call's arguments); what each kind does when it is evaluated is the
 * business of its internal object's class. The internal objects are
 * particular to this implementation, and the AST is not: it is what parsing a
 * program produces, whatever runs it.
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
   * Translates an expression node.
   *
   * @param {FlanExpression} node The expression.
   * @param {?string} [path] The path its span inherits, or `null` for
   *   none.
   * @returns {ExpressionExec} Its translation.
   */
  static translateExpression(node, path = null) {
    const span  = Translator.#spanOf(node, path);
    const inner = span?.path ?? path;

    switch (node.kind) {
      case 'call': {
        return new CallExec(
          Translator.translateExpression(node.target, inner),
          node.name,
          node.args.map((arg) => Translator.#translateArgument(arg, inner)),
          span);
      }

      case 'construction': {
        return Translator.#translateConstruction(node, span, inner);
      }

      case 'intrinsics': {
        // The intrinsics object itself, as a value: an `Intrinsics` node
        // never consults the environment.
        return new LiteralExec(FabricIntrinsics.INSTANCE, null);
      }

      case 'literal': {
        return new LiteralExec(node.value, span);
      }

      case 'varRef': {
        return new VarRefExec(node, span);
      }

      case 'voidWrangler': {
        return new VoidWranglerExec(
          node.operands.map((operand) =>
            Translator.translateExpression(operand, inner)),
          span);
      }

      default: {
        throw Translator.#unexpected(node);
      }
    }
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

    return new ProgramExec(program.statements.map((statement) => {
      if (statement.kind === 'varDef') {
        const defSpan = Translator.#spanOf(statement, inner);

        return new VarDefExec(statement.name,
          Translator.translateExpression(
            statement.expression, defSpan?.path ?? inner),
          defSpan);
      }

      return Translator.translateExpression(statement, inner);
    }), span);
  }

  /**
   * Translates an argument of a call: an expression, or a spread.
   *
   * @param {FlanExpression|Spread} arg The argument.
   * @param {?string} path The path its span inherits.
   * @returns {ExpressionExec|SpreadExec} Its translation.
   */
  static #translateArgument(arg, path) {
    return (arg.kind === 'spread')
      ? Translator.#translateSpread(arg, 'argument', path)
      : Translator.translateExpression(arg, path);
  }

  /**
   * Translates a construction.
   *
   * @param {Construction} construction The construction.
   * @param {?FlanSpan} span Its span, with its path filled in.
   * @param {?string} path The path its parts' spans inherit.
   * @returns {ConstructionExec} Its translation.
   */
  static #translateConstruction(construction, span, path) {
    const { type } = construction;
    let   parts;

    switch (type) {
      case 'array': {
        parts = construction.parts.map((part) => {
          switch (part.kind) {
            case 'holes': {
              const holesSpan = Translator.#spanOf(part, path);

              return new HolesExec(
                Translator.translateExpression(
                  part.count, holesSpan?.path ?? path),
                holesSpan);
            }

            case 'spread': {
              return Translator.#translateSpread(part, 'array', path);
            }

            default: {
              return Translator.translateExpression(part, path);
            }
          }
        });
        break;
      }

      default: {
        // A `record`, the one other type.
        parts = construction.parts.map((entry) => {
          if (entry.kind === 'spread') {
            return Translator.#translateSpread(entry, 'record', path);
          }

          // A key is a plain string (the key's name) or an expression, and a
          // value an expression or a `VoidEntry`, which is `null` here.
          const [key, value] = entry;

          return [
            (typeof key === 'string')
              ? key
              : Translator.translateExpression(key, path),
            (value.kind === 'voidEntry')
              ? null
              : Translator.translateExpression(value, path)
          ];
        });
        break;
      }
    }

    return new ConstructionExec(type, parts, span);
  }

  /**
   * Translates a spread.
   *
   * @param {Spread} spread The spread.
   * @param {string} place Where it stands: `array`, `record`, or `argument`.
   * @param {?string} path The path its span inherits.
   * @returns {SpreadExec} Its translation.
   */
  static #translateSpread(spread, place, path) {
    const span = Translator.#spanOf(spread, path);

    return new SpreadExec(place,
      Translator.translateExpression(spread.expression, span?.path ?? path),
      span);
  }

  /**
   * Gets a node's span with its path filled in: as it is if it has a path of
   * its own (or there is none to inherit, or it has no span), and otherwise
   * with the inherited one.
   *
   * @param {{ span: ?FlanSpan }} node The node.
   * @param {?string} path The path it inherits, or `null` for none.
   * @returns {?FlanSpan} The span.
   */
  static #spanOf(node, path) {
    const span = node.span;

    return ((span === null) || (path === null) || (span.path !== undefined))
      ? span
      : Object.freeze({ ...span, path });
  }

  /**
   * Makes the error for a node of a kind which is not expected where it is.
   *
   * @param {{ kind: string }} node The node.
   * @returns {FabrivalInternalError} The error.
   */
  static #unexpected(node) {
    return FabrivalInternalError.unexpectedNodeKind(
      /** @type {*} */ (node).kind);
  }

  static {
    Object.freeze(this);
  }
}
