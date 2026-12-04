import { FabrivalInternalError } from '@this/error';
import { FabricIntrinsics } from '@this/std-core';

import { ApplyExec } from '#p/ApplyExec';
import { BlockExec } from '#p/BlockExec';
import { BreakerExec } from '#p/BreakerExec';
import { CallExec } from '#p/CallExec';
import { FuncsExec } from '#p/FuncsExec';
import { FunctionExec } from '#p/FunctionExec';
import { IfExec } from '#p/IfExec';
import { IsVoidExec } from '#p/IsVoidExec';
import { LiteralExec } from '#p/LiteralExec';
import { LoopExec } from '#p/LoopExec';
import { StatementSequenceExec } from '#p/StatementSequenceExec';
import { VarDefExec } from '#p/VarDefExec';
import { VarRefExec } from '#p/VarRefExec';
import { VarSetExec } from '#p/VarSetExec';
import { VoidWranglerExec } from '#p/VoidWranglerExec';

/** @typedef {import('@this/flan-ast').Apply} Apply */
/** @typedef {import('@this/flan-ast').Block} Block */
/** @typedef {import('@this/flan-ast').Call} Call */
/** @typedef {import('@this/flan-ast').If} If */
/** @typedef {import('@this/flan-ast').Intrinsics} Intrinsics */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Loop} Loop */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').IsVoid} IsVoid */
/** @typedef {import('@this/flan-ast').StatementSequence} StatementSequence */
/** @typedef {import('@this/flan-ast').FunctionDefs} FunctionDefs */
/** @typedef {import('@this/flan-ast').VarDef} VarDef */
/** @typedef {import('@this/flan-ast').VarRef} VarRef */
/** @typedef {import('@this/flan-ast').VarSet} VarSet */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').StatementExec} StatementExec */
/** @typedef {import('#p/BlockExec').BlockStatementExec} BlockStatementExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */

/**
 * @typedef {Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If
 *   |Loop|FlanFunction|IsVoid}
 *   FlanExpression
 * An expression node.
 */

/**
 * @typedef {FlanExpression|VarDef|FunctionDefs|VarSet} FlanStatement A
 * statement.
 */

/**
 * The translation of a parsed program or expression (an AST, whose nodes are
 * data and do nothing) into the internal objects which evaluate it: one for
 * each node, of a class for that node's kind (`CallExec` for a `Call`, and so
 * on), each of which evaluates its own part of the whole and holds what it
 * needs for that, made ready once. This is the one place which tells nodes
 * apart by their `kind`; what each kind does when it is evaluated is the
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
      case 'apply': {
        return new ApplyExec(
          Translator.translateExpression(node.target, inner),
          node.name,
          Translator.translateExpression(node.args, inner),
          span,
          (node.keywords === null)
            ? null
            : Translator.translateExpression(node.keywords, inner));
      }

      case 'block': {
        const result = (node.result === null)
          ? null
          : Translator.translateExpression(node.result, inner);
        const onlyResult = (node.vars.length === 0)
          && (node.funcs.length === 0) && (node.statements.length === 0)
          && (result !== null);

        if (node.breaker === null) {
          return new BlockExec(Translator.#translateVars(node.vars, inner),
            Translator.#translateFuncs(node.funcs, span, inner),
            Translator.#blockStatements(node.statements, inner),
            result, span);
        }

        // A block with nothing but a result is only its result, in the
        // scope the breaker is bound in (the shape `while` and `return`
        // give).
        const body = onlyResult
          ? /** @type {ExpressionExec} */ (result)
          : new BlockExec(Translator.#translateVars(node.vars, inner),
            Translator.#translateFuncs(node.funcs, span, inner),
            Translator.#blockStatements(node.statements, inner),
            result, span);

        return new BreakerExec(node.breaker, body, span);
      }

      case 'call': {
        const { keywords } = node;

        return new CallExec(
          Translator.translateExpression(node.target, inner),
          node.name,
          node.args.map((arg) => Translator.translateExpression(arg, inner)),
          span,
          (keywords === null)
            ? null
            : keywords.map((k, i) => ((i % 2) === 0)
              ? /** @type {string} */ (k)
              : Translator.translateExpression(/** @type {*} */ (k), inner)));
      }

      case 'function': {
        return new FunctionExec(node.name, node.params,
          Translator.translateExpression(node.expr, inner), span);
      }

      case 'if': {
        return new IfExec(
          Translator.translateExpression(node.test, inner),
          Translator.translateExpression(node.then, inner),
          (node.else === null)
            ? null
            : Translator.translateExpression(node.else, inner),
          span);
      }

      case 'intrinsics': {
        // The intrinsics object itself, as a value: an `Intrinsics` node
        // never consults the environment.
        return new LiteralExec(FabricIntrinsics.INSTANCE, null);
      }

      case 'literal': {
        return new LiteralExec(node.value, span);
      }

      case 'isVoid': {
        return new IsVoidExec(
          Translator.translateExpression(node.expr, inner), span);
      }

      case 'loop': {
        return new LoopExec(
          Translator.translateExpression(node.expr, inner), span);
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
   * @param {StatementSequence} program The program.
   * @returns {StatementSequenceExec} Its translation.
   */
  static translateStatementSequence(program) {
    const span  = Translator.#spanOf(program, null);
    const inner = span?.path ?? null;

    return new StatementSequenceExec(
      Translator.#translateStatements(program.statements, inner), span);
  }

  /**
   * Translates a block's statements: expressions and assignments.
   *
   * @param {ReadonlyArray<FlanStatement>} statements The statements.
   * @param {?string} path The path their spans inherit, or `null` for none.
   * @returns {Array<BlockStatementExec>} Their translations.
   */
  static #blockStatements(statements, path) {
    return /** @type {Array<BlockStatementExec>} */ (
      Translator.#translateStatements(statements, path));
  }

  /**
   * Translates a block's `funcs`.
   *
   * @param {ReadonlyArray<FlanFunction>} funcs The functions.
   * @param {?FlanSpan} span The block's span, to report errors with.
   * @param {?string} path The path their spans inherit, or `null` for none.
   * @returns {?FuncsExec} Their translation, or `null` if there are none.
   */
  static #translateFuncs(funcs, span, path) {
    return (funcs.length === 0)
      ? null
      : new FuncsExec(funcs.map((f) =>
        /** @type {FunctionExec} */ (Translator.translateExpression(f, path))),
      span);
  }

  /**
   * Translates a block's `vars`.
   *
   * @param {ReadonlyArray<VarDef>} vars The variable definitions.
   * @param {?string} path The path their spans inherit, or `null` for none.
   * @returns {Array<VarDefExec>} Their translations.
   */
  static #translateVars(vars, path) {
    return vars.map((v) => {
      const defSpan = Translator.#spanOf(v, path);

      return new VarDefExec(v.name,
        Translator.translateExpression(v.expr, defSpan?.path ?? path),
        defSpan, v.opt, v.mutable);
    });
  }

  /**
   * Translates the statements of a scope (a statement sequence's or a
   * block's).
   *
   * @param {ReadonlyArray<FlanStatement>} statements The statements.
   * @param {?string} path The path their spans inherit, or `null` for none.
   * @returns {Array<StatementExec>} Their translations.
   */
  static #translateStatements(statements, path) {
    return statements.map((statement) => {
      if (statement.kind === 'varDef') {
        const defSpan = Translator.#spanOf(statement, path);

        return new VarDefExec(statement.name,
          Translator.translateExpression(
            statement.expr, defSpan?.path ?? path),
          defSpan, statement.opt, statement.mutable);
      } else if (statement.kind === 'varSet') {
        const setSpan = Translator.#spanOf(statement, path);

        return new VarSetExec(statement.name,
          Translator.translateExpression(
            statement.expr, setSpan?.path ?? path),
          setSpan, statement.opt);
      } else if (statement.kind === 'functionDefs') {
        const defSpan = Translator.#spanOf(statement, path);
        const inner   = defSpan?.path ?? path;

        return new FuncsExec(
          statement.functions.map((f) =>
            /** @type {FunctionExec} */ (
              Translator.translateExpression(f, inner))),
          defSpan);
      }

      return Translator.translateExpression(statement, path);
    });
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
