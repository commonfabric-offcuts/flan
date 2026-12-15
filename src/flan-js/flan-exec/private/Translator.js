import { FlanInternalError, FlanRuntimeError } from '@this/error';
import {
  BreakPaths, Call, Class, ClassRefs, FreeVariables, TailBreaks,
  UniversalPrelude
} from '@this/flan-ast';

import { ApplyExec } from '#p/ApplyExec';
import { ArgListExec } from '#p/ArgListExec';
import { BlockExec } from '#p/BlockExec';
import { BlockResultExec } from '#p/BlockResultExec';
import { BreakSignal } from '#p/BreakSignal';
import { BreakerExec } from '#p/BreakerExec';
import { CallExec } from '#p/CallExec';
import { ClassExec } from '#p/ClassExec';
import { ClassStateExec } from '#p/ClassStateExec';
import { FuncsExec } from '#p/FuncsExec';
import { FunctionExec } from '#p/FunctionExec';
import { IfExec } from '#p/IfExec';
import { IsVoidExec } from '#p/IsVoidExec';
import { KeywordListExec } from '#p/KeywordListExec';
import { LiteralExec } from '#p/LiteralExec';
import { LocalBreakExec } from '#p/LocalBreakExec';
import { LoopExec } from '#p/LoopExec';
import { MessageExec } from '#p/MessageExec';
import { SendExec } from '#p/SendExec';
import { SuperConstructExec } from '#p/SuperConstructExec';
import { SuperTargetExec } from '#p/SuperTargetExec';
import { ThrowExec } from '#p/ThrowExec';
import { TryExec } from '#p/TryExec';
import { VarDefExec } from '#p/VarDefExec';
import { VarRefExec } from '#p/VarRefExec';
import { VarSetExec } from '#p/VarSetExec';
import { VoidWranglerExec } from '#p/VoidWranglerExec';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */
/** @typedef {import('@this/data-model').FabricSymbol} FabricSymbol */
/** @typedef {import('@this/std-core').FabricIntrinsics} FabricIntrinsics */
/** @typedef {import('@this/flan-ast').Message} Message */
/** @typedef {import('@this/flan-ast').Block} Block */
/** @typedef {import('@this/flan-ast').StaticRef} StaticRef */
/** @typedef {import('@this/flan-ast').Super} Super */
/** @typedef {import('@this/flan-ast').SuperConstruct} SuperConstruct */
/** @typedef {import('@this/flan-ast').If} If */
/** @typedef {import('@this/flan-ast').Import} Import */
/** @typedef {import('@this/flan-ast').Program} Program */
/** @typedef {import('@this/flan-ast').Intrinsics} Intrinsics */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Loop} Loop */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').IsVoid} IsVoid */
/** @typedef {import('@this/flan-ast').Throw} Throw */
/** @typedef {import('@this/flan-ast').Try} Try */
/** @typedef {import('@this/flan-ast').VarDef} VarDef */
/** @typedef {import('@this/flan-ast').VarRef} VarRef */
/** @typedef {import('#p/ClassExec').SimpleConstructor} SimpleConstructor */
/** @typedef {import('@this/flan-ast').VarSet} VarSet */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/BlockExec').BlockStatementExec} BlockStatementExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ArgListExec').ArgPiece} ArgPiece */
/** @typedef {import('#p/KeywordListExec').KeywordPiece} KeywordPiece */
/** @typedef {import('#x/ImportSources').ImportSources} ImportSources */
/**
 * @typedef {Literal|VarRef|Call|Message|VoidWrangler|Intrinsics|Block|If
 *   |Loop|FlanFunction|Class|IsVoid|Try|Throw|Super|SuperConstruct|StaticRef}
 *   FlanExpression
 * An expression node.
 */

/**
 * @typedef {FlanExpression|VarSet} FlanStatement A block's statement: an
 * expression or an assignment.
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
 * Translation depends on the AST and on two parameters of evaluation, which
 * an instance holds: the intrinsics, which every `Intrinsics` node becomes
 * (bound once, here, never looked up); and the import sources, which each of
 * a program's imports is bound from, here too, so that an import of a source
 * or a name there is not is an error before anything is evaluated. The same
 * translation serves any number of evaluations, in any environments. Some
 * forms are translated to do directly what the standard intrinsics' methods
 * would (the arguments and keyword arguments a call makes with `?`), and
 * only when the intrinsics are the standard set. A node's span may leave its
 * `path` to be inherited from the nearest enclosing node's; translation
 * fills each one in, so that what an error reports names its source.
 */
export class Translator {
  /** @type {FabricIntrinsics} The intrinsics. */
  #intrinsics;

  /**
   * @type {boolean} Whether the intrinsics are the standard set, whose
   * behavior a translation may assume.
   */
  #standard;

  /** @type {ImportSources} The import sources. */
  #sources;

  /**
   * @type {WeakMap<VarSet, string>} The assignments of classes' instance and
   * static variables (in their constructors and static constructors), each
   * with what its value is for, noted as each class is translated, whose
   * errors say so.
   */
  #memberSets = new WeakMap();

  /**
   * @type {WeakMap<object, 'static'|'instance'|'nested'>} The `StaticRef`s
   * of the classes translated so far (and being translated), each with
   * where it stands relative to the class it refers to (see
   * `ClassRefs.staticRefsOf()` and `ClassStateExec`), noted as each class's
   * translation begins.
   */
  #staticRefs = new WeakMap();

  /**
   * @type {WeakMap<object, object>} The calls of blocks' breakers which give
   * breaking values (see `BreakPaths`), each with its block's target (see
   * `BreakSignal`), noted as each such block's translation begins.
   */
  #breakTargets = new WeakMap();

  /**
   * @type {WeakSet<object>} The nodes whose value may be a breaking value
   * (see `BreakPaths`), whose translations check for one, noted as each
   * block with a breaker's translation begins (before any of these, which
   * are inside it, are translated).
   */
  #onBreakPath = new WeakSet();

  /**
   * Constructs an instance.
   *
   * @param {ImportSources} sources The import resolution, which gives the
   *   intrinsics, too.
   */
  constructor(sources) {
    this.#intrinsics = sources.intrinsics;
    this.#standard   = this.#intrinsics.isStandard;
    this.#sources    = sources;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Translates an expression node.
   *
   * @param {FlanExpression} node The expression.
   * @param {?string} [path] The path its span inherits, or `null` for
   *   none.
   * @returns {ExpressionExec} Its translation.
   */
  translateExpression(node, path = null) {
    const span  = Translator.#spanOf(node, path);
    const inner = span?.path ?? path;

    switch (node.kind) {
      case 'block': {
        if (node.breaker !== null) {
          return this.#resultChecked(node,
            this.#translateBreaker(node, span, inner), inner);
        }

        const result = (node.result === null)
          ? null
          : this.translateExpression(node.result, inner);
        const vars   = this.#translateVars(node.vars, inner);

        return this.#resultChecked(node, new BlockExec(vars,
          this.#translateFuncs(node.funcs, span, inner),
          this.#blockStatements(node.statements, inner),
          result, span, this.#checksOf(node.statements)), inner);
      }

      case 'call': {
        if (node.staticMessage === null) {
          return this.#translateApplication(node, span, inner);
        }

        const target = this.#breakTargets.get(node);

        if (target !== undefined) {
          // A call of a block's breaker which gives a breaking value (see
          // `BreakPaths`).
          return new LocalBreakExec(
            (/** @type {*} */ (node.args).length === 0)
              ? null
              : this.translateExpression(
                /** @type {*} */ (node.args)[0], inner),
            span, target);
        }

        const message      = /** @type {Message} */ (node.staticMessage);
        const { keywords } = message;

        return new CallExec(
          this.translateExpression(node.target, inner), message.name,
          message.args.map((arg) => this.translateExpression(arg, inner)),
          span,
          (keywords === null)
            ? null
            : keywords.map((k, i) => ((i % 2) === 0)
              ? /** @type {string} */ (k)
              : this.translateExpression(/** @type {*} */ (k), inner)));
      }

      case 'message': {
        const { keywords } = node;

        return new MessageExec(node.name,
          node.args.map((arg) => this.translateExpression(arg, inner)),
          span,
          (keywords === null)
            ? null
            : keywords.map((k, i) => ((i % 2) === 0)
              ? /** @type {string} */ (k)
              : this.translateExpression(/** @type {*} */ (k), inner)));
      }

      case 'class': {
        // A class expression (a class statement is among a block's `funcs`).
        return this.#translateClass(/** @type {Class} */ (node), path);
      }

      case 'function': {
        // A function expression's own name is bound around its expression
        // where the expression refers to it; a block's function statement's
        // is the block's (see `FuncsExec`), and a class's member binds none.
        const selfName = (node.bindsOwnName
            && Translator.#refersToOwnName(node))
          ? node.ownName
          : null;

        return new FunctionExec(node.name, node.params,
          this.translateExpression(node.expr, inner), span, selfName,
          node.resultOpt);
      }

      case 'if': {
        return new IfExec(
          this.translateExpression(node.test, inner),
          this.translateExpression(node.then, inner),
          (node.else === null)
            ? null
            : this.translateExpression(node.else, inner),
          span);
      }

      case 'intrinsics': {
        // The intrinsics object itself, as a value: an `Intrinsics` node
        // never consults the environment.
        return new LiteralExec(this.#intrinsics, null);
      }

      case 'literal': {
        return new LiteralExec(node.value, span);
      }

      case 'isVoid': {
        return new IsVoidExec(
          this.translateExpression(node.expr, inner), span);
      }

      case 'loop': {
        return new LoopExec(
          this.translateExpression(node.expr, inner), span,
          this.#onBreakPath.has(node.expr));
      }

      case 'throw': {
        return new ThrowExec(
          this.translateExpression(node.problem, inner),
          (node.keywords === null)
            ? null
            : this.translateExpression(node.keywords, inner),
          span);
      }

      case 'try': {
        const optExpr = (/** @type {*} */ n) =>
          (n === null) ? null : this.translateExpression(n, inner);

        return new TryExec(
          this.translateExpression(node.body, inner), node.catchName,
          optExpr(node.handler), optExpr(node.finally), span,
          this.#checksFinally(node));
      }

      case 'staticRef': {
        // A class's private static state: the static variable's value, or
        // the static helper function, of the part of a class which is the
        // referenced class's (see `ClassStateExec`). Where it stands was
        // noted as the class it refers to was translated (`ClassChecks`
        // guarantees there is one).
        return new ClassStateExec(
          this.translateExpression(node.target, inner), node.name,
          this.#staticRefs.get(node) ?? 'nested', span);
      }

      case 'super': {
        // Only the target of a call (see `ClassChecks`), whose receiver is
        // `this` seen through the superclass.
        return new SuperTargetExec(span);
      }

      case 'superConstruct': {
        return this.#translateSuperConstruct(node, span, inner);
      }

      case 'varRef': {
        return new VarRefExec(node, span);
      }

      case 'voidWrangler': {
        return new VoidWranglerExec(
          node.operands.map((operand) =>
            this.translateExpression(operand, inner)),
          span);
      }

      default: {
        throw Translator.#unexpected(node);
      }
    }
  }

  /**
   * Translates a program whose body is an expression: the body, in the
   * scope of the program's imports (see {@link #importBindingsOf}), each
   * bound as a `const` of its value would bind it.
   *
   * @param {Program} program The program.
   * @returns {ExpressionExec} Its translation.
   * @throws {FlanRuntimeError} Thrown if a source is not one of the import
   *   sources, or does not bind a key.
   */
  translateProgram(program) {
    const span     = Translator.#spanOf(program, null);
    const path     = span?.path ?? null;
    const bindings = this.importBindingsOf(program);
    const body     = this.translateExpression(program.body, path);

    if (bindings.length === 0) {
      return body;
    }

    return new BlockExec(
      bindings.map(([name, value]) => new VarDefExec(name,
        new LiteralExec(value, span), span, false, false)),
      null, [], body, span);
  }

  /**
   * Finds the bindings of a program's imports: each name each binds, with
   * the value its source binds its key to, found here, once; and, first, if
   * the program's body uses it, the universal prelude's `intrinsics`, which
   * is no import, bound to the intrinsics of this translation (a vat's own,
   * in a vat; see `UniversalPrelude`).
   *
   * @param {Program} program The program.
   * @returns {Array<[string, BaseFabricValue]>} The bindings, in order.
   * @throws {FlanRuntimeError} Thrown if a source is not one of the import
   *   sources, or does not bind a key.
   */
  importBindingsOf(program) {
    const path = program.span?.path ?? null;
    /** @type {Array<[string, BaseFabricValue]>} */
    const result = [];
    const ownName = UniversalPrelude.INTRINSICS_NAME;

    if (FreeVariables.of(program.body).includes(ownName)) {
      result.push([ownName, this.#intrinsics]);
    }

    for (const node of program.imports) {
      const span   = Translator.#spanOf(node, path);
      const source = node.source;
      const record = this.#sources.recordElseNull(source);

      if (record === null) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.importNoSource(source), span);
      }

      for (const { key, name } of node.bindings) {
        const value = record.getElseNull(key);

        if (value === null) {
          throw (node.namespace === null)
            ? FlanRuntimeError.withSpan(
              FlanRuntimeError.importNoName(key, source), span)
            : FlanRuntimeError.withSpan(
              FlanRuntimeError.importNoNamespaceName(node.namespace, key,
                source),
              Translator.#useSpanOf(program, name, path) ?? span);
        }

        result.push([name, value]);
      }
    }

    return result;
  }

  /**
   * Gets the arguments of a call given as one array (a message made as it
   * runs) as a list to evaluate directly (see
   * {@link ArgListExec}), if its arguments' expression is the parser's
   * desugaring of plain and optional arguments only: an array literal with
   * no holes or an `intrinsics.array(...)`, then calls of `append` (plain
   * arguments) and `concat` (pieces of the same shape) on that, with each
   * optional argument a block of the shape {@link #optOperandOf}
   * recognizes. Each of those makes an array, and so has the arrays' own
   * `append` and `concat` to call, which are what the list does, without
   * making the arrays. Any other shape (a spread of a variable, say) is left
   * to the expression.
   *
   * @param {FlanExpression} node The arguments' expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @returns {?ArgListExec} The arguments, or `null` if the expression is not
   *   of that shape, or has no optional argument (which the parser does not
   *   make such a call of in the first place), or the intrinsics are not the
   *   standard set (whose `array` the shape starts from).
   */
  #argListOf(node, path) {
    /** @type {Array<ArgPiece>} */
    const pieces = [];

    if (!this.#standard || !this.#addArgPieces(node, path, pieces)
        || !pieces.some((p) => p.opt)) {
      return null;
    }

    return new ArgListExec(pieces, Translator.#spanOf(node, path));
  }

  /**
   * Adds the arguments an expression of the shape {@link #argListOf} takes
   * makes, in the order evaluating it evaluates them, to a list.
   *
   * @param {FlanExpression} node The expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {Array<ArgPiece>} pieces The list.
   * @returns {boolean} Whether the expression was of that shape. If not, the
   *   list may have had some arguments added.
   */
  #addArgPieces(node, path, pieces) {
    const span  = Translator.#spanOf(node, path);
    const inner = span?.path ?? path;

    switch (node.kind) {
      case 'literal': {
        // An array literal: its elements, if it has no holes (one with any
        // is left to the expression, whose arguments must have none).
        const { value } = node;

        if (value.typeName !== 'array') {
          return false;
        }

        const array = /** @type {FabricArray} */ (value);

        if (array.size !== array.length) {
          return false;
        }

        const items = array.items();

        while (items.next()) {
          pieces.push({
            exec: new LiteralExec(
              /** @type {BaseFabricValue} */ (items.element), span),
            opt:  false,
            method: null,
            span
          });
        }

        return true;
      }

      case 'block': {
        const operand = Translator.#optOperandOf(node);

        if (operand === null) {
          return false;
        }

        pieces.push({
          exec: this.translateExpression(operand, inner),
          opt:  true,
          method: null,
          span
        });

        return true;
      }

      case 'call': {
        const { target, name } = node;
        const args              = node.args;

        if ((args === null) || (node.keywords !== null)) {
          return false;
        } else if ((target.kind === 'intrinsics') && (name === 'array')) {
          // The start of the chain.
        } else if ((name !== 'append') && (name !== 'concat')) {
          return false;
        } else if (!this.#addArgPieces(target, inner, pieces)) {
          return false;
        }

        if (name === 'concat') {
          return args.every((arg) =>
            this.#addArgPieces(arg, inner, pieces));
        }

        for (const arg of args) {
          pieces.push({
            exec:   this.translateExpression(arg, inner),
            opt:    false,
            method: name,
            span
          });
        }

        return true;
      }

      default: {
        return false;
      }
    }
  }

  /**
   * Gets the keyword arguments of a call given as one record (a message made
   * as it runs) as a list to evaluate directly
   * (see {@link KeywordListExec}), if its keywords' expression is the
   * parser's desugaring of plain and optional keyword arguments only: a
   * record literal or an `intrinsics.record(...)` of keyword-value pairs,
   * then calls of `with` (plain pairs) and `overlay` (of record literals,
   * which are plain keywords with literal values), and calls of `with`
   * whose arguments are the shape {@link #argListOf} takes of one literal
   * keyword and one optional value. Each of those makes a record, and so has
   * the records' own `with` and `overlay` to call, which are what the list
   * does, without making the records. Any other shape (a keyword spread, say)
   * is left to the expression.
   *
   * @param {FlanExpression} node The keywords' expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @returns {?KeywordListExec} The keyword arguments, or `null` if the
   *   expression is not of that shape, or the intrinsics are not the
   *   standard set (whose `record` the shape starts from).
   */
  #keywordListOf(node, path) {
    /** @type {Array<KeywordPiece>} */
    const pieces = [];

    return (this.#standard && this.#addKeywordPieces(node, path, pieces))
      ? new KeywordListExec(pieces, Translator.#spanOf(node, path))
      : null;
  }

  /**
   * Adds the keyword arguments an expression of the shape
   * {@link #keywordListOf} takes makes, in the order evaluating it evaluates
   * them, to a list.
   *
   * @param {FlanExpression} node The expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {Array<KeywordPiece>} pieces The list.
   * @returns {boolean} Whether the expression was of that shape. If not, the
   *   list may have had some keyword arguments added.
   */
  #addKeywordPieces(node, path, pieces) {
    const span  = Translator.#spanOf(node, path);
    const inner = span?.path ?? path;

    switch (node.kind) {
      case 'literal': {
        return Translator.#addLiteralKeywordPieces(node.value, span, pieces);
      }

      case 'call': {
        const { target, name } = node;
        const args              = node.args;

        if (args === null) {
          return this.#addOptKeywordPiece(node, inner, pieces);
        } else if (node.keywords !== null) {
          return false;
        } else if ((target.kind === 'intrinsics') && (name === 'record')) {
          // The start of the chain.
        } else if ((name !== 'with') && (name !== 'overlay')) {
          return false;
        } else if (!this.#addKeywordPieces(target, inner, pieces)) {
          return false;
        }

        if (name === 'overlay') {
          return args.every((arg) => (arg.kind === 'literal')
            && Translator.#addLiteralKeywordPieces(
              arg.value, Translator.#spanOf(arg, inner), pieces));
        }

        if ((args.length % 2) !== 0) {
          return false;
        }

        for (let i = 0; i < args.length; i += 2) {
          const key = Translator.#keywordOf(args[i]);

          if (key === null) {
            return false;
          }

          pieces.push({
            key,
            exec:   this.translateExpression(args[i + 1], inner),
            opt:    false,
            method: name,
            span
          });
        }

        return true;
      }

      default: {
        return false;
      }
    }
  }

  /**
   * Adds the keyword argument an optional keyword makes, if the node is of
   * its shape (see {@link #keywordListOf}): the call of `with` on the chain so
   * far, its message made as it runs, whose arguments are of the shape
   * {@link #argListOf} takes of one literal keyword and one optional value,
   * `<record>.with(...[@k].concat(<optional>))`.
   *
   * @param {Call} node The call.
   * @param {?string} path The path its parts' spans inherit, or `null` for
   *   none.
   * @param {Array<KeywordPiece>} pieces The list.
   * @returns {boolean} Whether the node was of that shape. If not, the list
   *   may have had some keyword arguments added.
   */
  #addOptKeywordPiece(node, path, pieces) {
    const parts = this.#messagePartsOf(node.message);

    if ((parts === null) || (parts.name !== 'with')
        || (parts.keywords !== null)
        || !this.#addKeywordPieces(node.target, path, pieces)) {
      return false;
    }

    /** @type {Array<ArgPiece>} */
    const args = [];

    if (!this.#addArgPieces(parts.args, path, args)
        || (args.length !== 2) || args[0].opt || !args[1].opt
        || !(args[0].exec instanceof LiteralExec)
        || (args[0].exec.value.typeName !== 'symbol')) {
      return false;
    }

    const { exec, span: valueSpan } = args[1];

    pieces.push({
      key:  /** @type {FabricSymbol} */ (args[0].exec.value).string,
      exec,
      opt:  true,
      method: null,
      span: valueSpan
    });

    return true;
  }

  /**
   * Gets the parts of a message made as it runs by the call of the intrinsics
   * object's method `message` with a literal name, if that is what the node
   * is, and the intrinsics are the standard set (whose `message` the shape
   * stands for): its name, and its arguments' and keyword arguments'
   * expressions.
   *
   * @param {FlanExpression} node The message's node.
   * @returns {?{ name: string, args: FlanExpression,
   *   keywords: ?FlanExpression }} The parts, or `null` if the node is not
   *   of that shape.
   */
  #messagePartsOf(node) {
    if (!this.#standard || (node.kind !== 'call')
        || (node.target.kind !== 'intrinsics')
        || (node.name !== Call.MESSAGE_METHOD)
        || (node.keywords !== null)) {
      return null;
    }

    const args = /** @type {ReadonlyArray<FlanExpression>} */ (node.args);
    const name = args[0];

    if ((args.length < 2) || (args.length > 3) || (name.kind !== 'literal')
        || (name.value.typeName !== 'symbol')) {
      return null;
    }

    return {
      name:     /** @type {FabricSymbol} */ (name.value).string,
      args:     args[1],
      keywords: args[2] ?? null
    };
  }

  /**
   * Translates a call whose message is not a `Message` node. Where the
   * message is made by the call of the intrinsics object's method `message`
   * with a literal name (as a call with a spread among its arguments is; see
   * {@link #messagePartsOf}), the call calls the method with the parts
   * directly, without making the message (see `ApplyExec`); where it is a
   * literal message, the call is as one of its `Message` node would be;
   * otherwise the message is evaluated as it runs, and applied (see
   * `SendExec`).
   *
   * @param {Call} node The call.
   * @param {?FlanSpan} span Its span, with its path filled in.
   * @param {?string} path The path its parts' spans inherit, or `null` for
   *   none.
   * @returns {ExpressionExec} The translation.
   */
  #translateApplication(node, span, path) {
    const target  = this.translateExpression(node.target, path);
    const message = node.message;
    const parts   = this.#messagePartsOf(message);

    if (parts !== null) {
      const { args, keywords } = parts;

      return new ApplyExec(target, parts.name,
        this.#argListOf(args, path) ?? this.translateExpression(args, path),
        span,
        (keywords === null)
          ? null
          : (this.#keywordListOf(keywords, path)
            ?? this.translateExpression(keywords, path)));
    } else if ((message.kind === 'literal')
        && (message.value.typeName === 'message')) {
      const value       = /** @type {*} */ (message.value);
      const messageSpan = Translator.#spanOf(message, path);
      const literalOf   = (/** @type {BaseFabricValue} */ v) =>
        new LiteralExec(v, messageSpan);
      const args        = [];
      const keywords    = [];

      const items       = value.args.items();

      while (items.next()) {
        args.push(literalOf(items.element));
      }

      for (const [key, arg] of value.keywords.entries()) {
        keywords.push(key, literalOf(arg));
      }

      return new CallExec(target, value.name.string, args, span,
        (keywords.length === 0) ? null : keywords);
    }

    return new SendExec(target,
      this.translateExpression(message, path), span);
  }

  /**
   * Translates a class, a statement or an expression. Its constructor is
   * translated as a
   * function. A constructor simple enough (see {@link
   * #simpleConstructorElseNull}) is translated as its assignments and its
   * call of the superclass's construction, which `ClassExec` runs with no
   * function.
   *
   * @param {Class} node The class.
   * @param {?string} outerPath The path its span inherits, or `null` for
   *   none.
   * @returns {ClassExec} The translation.
   */
  #translateClass(node, outerPath) {
    for (const [ref, standsIn] of ClassRefs.staticRefsOf(node)) {
      this.#staticRefs.set(ref, standsIn);
    }

    return this.#translateClassParts(node, outerPath);
  }

  /**
   * Helps {@link #translateClass}: translates the class's parts.
   *
   * @param {Class} node The class.
   * @param {?string} outerPath The path its span inherits, or `null` for
   *   none.
   * @returns {ClassExec} The translation.
   */
  #translateClassParts(node, outerPath) {
    const span  = Translator.#spanOf(node, outerPath);
    const path  = span?.path ?? outerPath;
    const names = new Set(node.instanceVars.map((v) => v.name));
    const vars  = node.instanceVars.map((v) => ({
      name:        v.name,
      opt:         v.opt ?? false,
      memberClass: v.memberClass ?? false
    }));
    const ctor  = node.instanceConstructor;

    let construct = null;

    this.#noteMemberSets(ctor.expr, names, Translator.#INSTANCE_USE);

    const simple = Translator.#simpleConstructorElseNull(ctor, names);
    const setsOf = (/** @type {ReadonlyArray<*>} */ list) => list.map((st) =>
      /** @type {VarSetExec} */ (this.#blockStatements([st], path)[0]));
    /** @type {?SimpleConstructor} */
    let simpleExec = null;

    if (simple !== null) {
      simpleExec = {
        inits:     setsOf(simple.inits),
        post:      setsOf(simple.post),
        pass:      simple.pass,
        superSpan: Translator.#spanOf(simple.call, path)
      };
    } else {
      construct = /** @type {FunctionExec} */ (
        this.translateExpression(ctor, path));
    }

    const functionsOf = (/** @type {ReadonlyArray<FlanFunction>} */ list) =>
      list.map((f) =>
        /** @type {FunctionExec} */ (this.translateExpression(f, path)));
    const methods = functionsOf(node.instanceMethods);
    const helpers = functionsOf(node.instanceFuncs);

    this.#noteMemberSets(node.staticConstructor.expr,
      new Set(node.staticVars.map((v) => v.name)), Translator.#STATIC_USE);

    const statics = node.hasStatics
      ? {
        vars: node.staticVars.map((v) => ({
          name:        v.name,
          opt:         v.opt ?? false,
          memberClass: v.memberClass ?? false
        })),
        construct: Class.isEmptyFunction(node.staticConstructor)
          ? null
          : /** @type {FunctionExec} */ (this.translateExpression(
            node.staticConstructor, path)),
        methods: functionsOf(node.staticMethods),
        helpers: functionsOf(node.staticFuncs)
      }
      : null;
    // The names each part of its code refers to.
    const parts     = ClassRefs.partsOf(node, null).map(
      ({ part, isStatic }) =>
        ({ part, isStatic, refs: FreeVariables.of(part) }));
    // Whether its objects' code makes class-side references, for which
    // `class` is bound in it.
    const usesClass = parts.some(({ isStatic, refs }) =>
      !isStatic && refs.includes(Class.KEYWORD));
    // Whether its code refers to `super`, for which `super` is bound in it.
    // Of a constructor run with no function (see `ClassExec`), only its
    // assignments count, its call of the superclass's construction being
    // run directly.
    const usesSuper = parts.some(({ part, refs }) =>
      ((simple !== null) && (part === ctor))
        ? [...simple.inits, ...simple.post].some((st) =>
          FreeVariables.of(st.expr).includes(Class.SUPER_NAME))
        : refs.includes(Class.SUPER_NAME));
    // Whether its code refers to its own name, which a class expression
    // then binds around it.
    const bindsSelf = parts.some(({ refs }) => refs.includes(node.ownName));

    // The superclass expression, evaluated as the class statement is, in
    // the code around the class.
    const superclass =
      this.translateExpression(/** @type {*} */ (node.superclass), path);

    return new ClassExec(node.name, vars, simpleExec, construct, methods,
      helpers, node.isFinal, span, superclass, statics, usesClass, usesSuper,
      bindsSelf,
      { instance: node.finalMethods, static: node.staticFinalMethods });
  }

  /**
   * Notes the assignments of a class's instance or static variables in its
   * constructor's or static constructor's body, where `ClassChecks` lets
   * them be: the statements of the body, of a block there, or of a block of
   * an `if` there (and, as more of a block, its result if that is a block).
   *
   * @param {*} node The body, or a part of it.
   * @param {Readonly<Set<string>>} names The variables' names.
   * @param {string} use What their values are for, in the error for an
   *   expression which produces none.
   */
  #noteMemberSets(node, names, use) {
    switch (node.kind) {
      case 'block': {
        const block = /** @type {Block} */ (node);

        for (const st of block.statements) {
          this.#noteMemberSets(st, names, use);
        }

        if (block.result?.kind === 'block') {
          this.#noteMemberSets(block.result, names, use);
        }

        break;
      }

      case 'if': {
        const ifNode = /** @type {*} */ (node);

        this.#noteMemberSets(ifNode.then, names, use);

        if (ifNode.else !== null) {
          this.#noteMemberSets(ifNode.else, names, use);
        }

        break;
      }

      case 'varSet': {
        if (names.has(/** @type {VarSet} */ (node).name)) {
          this.#memberSets.set(/** @type {VarSet} */ (node), use);
        }

        break;
      }
    }
  }

  /**
   * Translates the call of a superclass's construction, `super(<args>)` (a
   * `SuperConstruct`). One whose arguments are a list of plain values (as the
   * parser makes of positional arguments, with the standard intrinsics) runs
   * the construction with them directly; any other passes its arguments and
   * keyword arguments as a call given them as one array and one record does
   * (see `ApplyExec`).
   *
   * @param {SuperConstruct} node The call.
   * @param {?FlanSpan} span Its span, with its path filled in.
   * @param {?string} path The path its parts' spans inherit, or `null` for
   *   none.
   * @returns {ExpressionExec} The translation.
   */
  #translateSuperConstruct(node, span, path) {
    const { args, keywords } = node;

    if ((keywords === null) && this.#standard) {
      /** @type {Array<ArgPiece>} */
      const pieces = [];

      if (this.#addArgPieces(args, path, pieces)
          && !pieces.some((p) => p.opt)) {
        return new SuperConstructExec(pieces.map((p) => p.exec), span);
      }
    }

    return new ApplyExec(new SuperTargetExec(span),
      Class.SUPER_CONSTRUCT_METHOD,
      this.#argListOf(args, path) ?? this.translateExpression(args, path),
      span,
      (keywords === null)
        ? null
        : (this.#keywordListOf(keywords, path)
          ?? this.translateExpression(keywords, path)));
  }

  /**
   * Translates a block's `funcs`.
   *
   * @param {ReadonlyArray<FlanFunction|Class>} funcs The functions and
   *   classes.
   * @param {?FlanSpan} span The block's span, to report errors with.
   * @param {?string} path The path their spans inherit, or `null` for none.
   * @returns {?FuncsExec} Their translation, or `null` if there are none.
   */
  #translateFuncs(funcs, span, path) {
    return (funcs.length === 0)
      ? null
      : new FuncsExec(funcs.map((f) => (f.kind === 'class')
        ? this.#translateClass(f, path)
        : /** @type {FunctionExec} */ (this.translateExpression(f, path))),
      span);
  }

  /**
   * Translates a block's `vars`.
   *
   * @param {ReadonlyArray<VarDef>} vars The variable definitions.
   * @param {?string} path The path their spans inherit, or `null` for none.
   * @returns {Array<VarDefExec>} Their translations.
   */
  #translateVars(vars, path) {
    return vars.map((v) => {
      const defSpan = Translator.#spanOf(v, path);

      return new VarDefExec(v.name,
        this.translateExpression(v.expr, defSpan?.path ?? path),
        defSpan, v.opt, v.mutable);
    });
  }

  /**
   * Translates a block with a breaker. A call of the breaker in tail position
   * (see `TailBreaks`) is evaluated as the block's result, and one on a path
   * the block's breaking values can take (see `BreakPaths`) as a breaking
   * value for the block (`LocalBreakExec` both), and the nodes on those
   * paths are noted, before the block's contents are translated, as ones to
   * check for breaking values. No breaker is made if nothing else refers to
   * it.
   *
   * @param {Block} node The block.
   * @param {?FlanSpan} span Its span.
   * @param {?string} inner The path its contents inherit.
   * @returns {ExpressionExec} Its translation.
   */
  #translateBreaker(node, span, inner) {
    const breaker = /** @type {string} */ (node.breaker);
    const tail    = TailBreaks.of(node);
    const paths   = /** @type {BreakPaths} */ (
      BreakPaths.of(node, tail?.calls ?? new Set()));
    let   target  = null;

    if (paths.calls.size !== 0) {
      target = BreakSignal.newTarget(breaker);

      for (const call of paths.calls) {
        this.#breakTargets.set(call, target);
      }

      for (const n of paths.onPath) {
        this.#onBreakPath.add(n);
      }
    }

    let body;

    if (tail !== null) {
      body = this.#tailBlockBody(node, span, inner, tail, true);
    } else {
      const result = (node.result === null)
        ? null
        : this.translateExpression(node.result, inner);

      // A block with nothing but a result is only its result, in the scope
      // the breaker is bound in (the shape `while` and `return` give).
      body = ((node.vars.length === 0) && (node.funcs.length === 0)
          && (node.statements.length === 0) && (result !== null))
        ? result
        : new BlockExec(this.#translateVars(node.vars, inner),
          this.#translateFuncs(node.funcs, span, inner),
          this.#blockStatements(node.statements, inner),
          result, span, this.#checksOf(node.statements));
    }

    return new BreakerExec(breaker, body, span, paths.needsBreaker, target);
  }

  /**
   * For each of a block's statements, whether its value may be a breaking
   * value (see `BreakPaths`), for its `BlockExec` to check.
   *
   * @param {ReadonlyArray<FlanStatement>} statements The statements.
   * @returns {?Array<boolean>} Whether each may be, or `null` if none may.
   */
  #checksOf(statements) {
    const checks = statements.map((s) => this.#onBreakPath.has(s));

    return checks.includes(true) ? checks : null;
  }

  /**
   * Whether a `try`'s `finally` expression's value may be a breaking value
   * (see `BreakPaths`), for its `TryExec` to check.
   *
   * @param {Try} node The `try`.
   * @returns {boolean} Whether it may be.
   */
  #checksFinally(node) {
    return (node.finally !== null) && this.#onBreakPath.has(node.finally);
  }

  /**
   * Translates the contents of a block in tail position (or the contents of
   * the block whose breaker's calls those are): its result, or its last
   * statement if that is in tail position, translated as in tail position.
   *
   * @param {Block} node The block.
   * @param {?FlanSpan} span Its span.
   * @param {?string} inner The path its contents inherit.
   * @param {TailBreaks} tail The calls in tail position.
   * @param {boolean} hasBreaker Whether the block has a breaker (whose
   *   contents may then be its result alone, as the general translation
   *   makes them).
   * @returns {ExpressionExec} Its translation.
   */
  #tailBlockBody(node, span, inner, tail, hasBreaker) {
    let statements = node.statements;
    let result     = null;

    if (tail.moved.has(node)) {
      // The last statement, in tail position, is an expression (see
      // `TailBreaks`).
      result     = this.#translateTail(
        /** @type {FlanExpression} */ (statements[statements.length - 1]),
        inner, tail);
      statements = statements.slice(0, statements.length - 1);
    } else if (node.result !== null) {
      result = this.#translateTail(node.result, inner, tail);
    }

    if (hasBreaker && (node.vars.length === 0) && (node.funcs.length === 0)
        && (statements.length === 0) && (result !== null)) {
      // As in the general translation: a block with nothing but a result is
      // only its result, in the scope the breaker is bound in.
      return result;
    }

    return new BlockExec(this.#translateVars(node.vars, inner),
      this.#translateFuncs(node.funcs, span, inner),
      this.#blockStatements(statements, inner),
      result, span, this.#checksOf(statements));
  }

  /**
   * Translates an expression in tail position in a block with a breaker
   * (see `TailBreaks`): a call of the breaker in tail position as a
   * `LocalBreakExec` giving the value itself; an `if`, a `try`, and a block
   * with no breaker, with their own tail positions translated so; anything
   * else as it is translated anywhere.
   *
   * @param {FlanExpression} node The expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {TailBreaks} tail The calls in tail position.
   * @returns {ExpressionExec} Its translation.
   */
  #translateTail(node, path, tail) {
    if (tail.calls.has(/** @type {*} */ (node))) {
      // A call of `break` whose message is a `Message` node (see
      // `TailBreaks`).
      const call  = /** @type {Call} */ (node);
      const args  = /** @type {ReadonlyArray<FlanExpression>} */ (call.args);
      const span  = Translator.#spanOf(call, path);
      const inner = span?.path ?? path;

      return new LocalBreakExec(
        (args.length === 0)
          ? null
          : this.translateExpression(args[0], inner),
        span);
    }

    switch (node.kind) {
      case 'if': {
        const span  = Translator.#spanOf(node, path);
        const inner = span?.path ?? path;

        return new IfExec(
          this.translateExpression(node.test, inner),
          this.#translateTail(node.then, inner, tail),
          (node.else === null)
            ? null
            : this.#translateTail(node.else, inner, tail),
          span);
      }

      case 'try': {
        const span  = Translator.#spanOf(node, path);
        const inner = span?.path ?? path;

        return new TryExec(
          this.#translateTail(node.body, inner, tail), node.catchName,
          (node.handler === null)
            ? null
            : this.#translateTail(node.handler, inner, tail),
          (node.finally === null)
            ? null
            : this.translateExpression(node.finally, inner),
          span, this.#checksFinally(node));
      }

      case 'block': {
        if (node.breaker === null) {
          const span  = Translator.#spanOf(node, path);
          const inner = span?.path ?? path;

          return this.#resultChecked(node,
            this.#tailBlockBody(node, span, inner, tail, false), inner);
        }
        break;
      }
    }

    return this.translateExpression(node, path);
  }

  /**
   * Gets a block's translation as it is evaluated: as it is, or, where the
   * block's result must produce a value (a result not marked `=> ?`), checked
   * that the block produces one (see `BlockResultExec`).
   *
   * @param {Block} node The block.
   * @param {ExpressionExec} exec Its translation.
   * @param {?string} path The path its spans inherit, or `null` for none.
   * @returns {ExpressionExec} The translation to evaluate.
   */
  #resultChecked(node, exec, path) {
    return ((node.result === null) || node.resultOpt)
      ? exec
      : new BlockResultExec(exec, Translator.#spanOf(node.result, path));
  }

  /**
   * Translates the statements of a block: expressions and assignments.
   *
   * @param {ReadonlyArray<FlanStatement>} statements The statements.
   * @param {?string} path The path their spans inherit, or `null` for none.
   * @returns {Array<BlockStatementExec>} Their translations.
   */
  #blockStatements(statements, path) {
    return statements.map((statement) => {
      if (statement.kind === 'varSet') {
        const setSpan = Translator.#spanOf(statement, path);

        return new VarSetExec(statement.name,
          this.translateExpression(
            statement.expr, setSpan?.path ?? path),
          setSpan, statement.opt,
          this.#memberSets.get(statement) ?? null);
      }

      return this.translateExpression(statement, path);
    });
  }

  //
  // Static members
  //

  /**
   * @type {string} What the value of an assignment of an instance variable
   * (an initializer's included) is for, in the error for an expression
   * which produces none.
   */
  static #INSTANCE_USE = 'the value of an instance variable';

  /**
   * @type {string} What the value of an assignment of a static variable (an
   * initializer's included) is for, in the error for an expression which
   * produces none.
   */
  static #STATIC_USE = 'the value of a static variable';

  /**
   * Gets the parts of a constructor simple enough to run with no function
   * made or called (see `ClassExec`): one which passes all its arguments to
   * the superclass's construction after its instance variables'
   * initializers, as the constructor the parser makes for a class whose
   * text has no `constructor` does (a rest parameter and a keyword rest
   * parameter, and the call `super(...<rest>, ...: <keyword rest>)` after
   * nothing but assignments of instance variables); or one with no
   * parameters which makes nothing but assignments of instance variables
   * and the call `super()`, with no arguments, in plain blocks (as the
   * parser makes of a `constructor()` whose body only assigns instance
   * variables, with or without `super()` written).
   *
   * @param {FlanFunction} ctor The constructor.
   * @param {Readonly<Set<string>>} names The instance variables' names.
   * @returns {?{ inits: ReadonlyArray<*>, post: ReadonlyArray<*>,
   *   pass: boolean, call: * }} The assignments before the call (`inits`)
   *   and after it (`post`), whether the call passes all the arguments
   *   (`pass`), and the call (`call`); or `null` if the constructor is not of
   *   either sort.
   */
  static #simpleConstructorElseNull(ctor, names) {
    const params       = ctor.params;
    const twoRests     = (params.length === 2)
      && (params[0].paramKind === 'rest')
      && (params[1].paramKind === 'keywordRest');
    // The names the arguments are passed on by (none for a placeholder).
    const argsName     = twoRests ? params[0].name : null;
    const keywordsName = twoRests ? params[1].name : null;
    const pass         = (argsName !== null) && (keywordsName !== null)
      && !names.has(argsName) && !names.has(keywordsName);

    if (!pass && (params.length !== 0)) {
      return null;
    }

    /** @type {Array<*>} */
    const inits = [];
    /** @type {Array<*>} */
    const post  = [];
    let   calls = 0;
    let   call  = null;

    for (let b = /** @type {*} */ (ctor.expr); b !== null; b = b.result) {
      if ((b.kind !== 'block') || (b.breaker !== null)
          || (b.vars.length !== 0) || (b.funcs.length !== 0)) {
        return null;
      }

      for (const st of b.statements) {
        if ((st.kind === 'varSet') && names.has(st.name)) {
          ((calls === 0) ? inits : post).push(st);
        } else if (pass
          ? Translator.#isPassCall(st, /** @type {string} */ (argsName),
            /** @type {string} */ (keywordsName))
          : Translator.#isBareSuperCall(st)) {
          calls++;
          call = st;
        } else {
          return null;
        }
      }
    }

    return ((calls !== 1) || (pass && (post.length !== 0)))
      ? null
      : { inits, post, pass, call };
  }

  /**
   * Indicates whether a node is the call `super()` of the superclass's
   * construction, with no arguments: a `SuperConstruct` whose arguments are
   * an empty array literal.
   *
   * @param {*} node The node.
   * @returns {boolean} Whether it is.
   */
  static #isBareSuperCall(node) {
    return (node.kind === 'superConstruct') && (node.keywords === null)
      && (node.args.kind === 'literal')
      && (node.args.value.typeName === 'array')
      && (/** @type {*} */ (node.args.value).length === 0);
  }

  /**
   * Indicates whether a node is the call `super(...<args>, ...: <keywords>)`
   * of the superclass's construction, with all of a constructor's
   * arguments: a `SuperConstruct` whose arguments and keyword arguments are
   * references to the given names.
   *
   * @param {*} node The node.
   * @param {string} argsName The name of the rest parameter.
   * @param {string} keywordsName The name of the keyword rest parameter.
   * @returns {boolean} Whether it is.
   */
  static #isPassCall(node, argsName, keywordsName) {
    return (node.kind === 'superConstruct')
      && (node.args.kind === 'varRef') && (node.args.name === argsName)
      && (node.keywords !== null) && (node.keywords.kind === 'varRef')
      && (node.keywords.name === keywordsName);
  }

  /**
   * Adds the entries of a record literal, as plain keyword arguments of
   * constant values, to a list (see {@link #addKeywordPieces}).
   *
   * @param {BaseFabricValue} value The literal's value.
   * @param {?FlanSpan} span The literal's span.
   * @param {Array<KeywordPiece>} pieces The list.
   * @returns {boolean} Whether the value was a record.
   */
  static #addLiteralKeywordPieces(value, span, pieces) {
    if (value.typeName !== 'record') {
      return false;
    }

    const record = /** @type {FabricRecord} */ (value);

    for (const [key, entry] of record.entries()) {
      pieces.push({
        key,
        exec: new LiteralExec(entry, span),
        opt:  false,
        method: null,
        span
      });
    }

    return true;
  }

  /**
   * Gets the keyword a node of a keyword pair names: a literal `symbol`.
   *
   * @param {FlanExpression} node The node.
   * @returns {?string} The keyword, or `null` if the node is not a literal
   *   `symbol`.
   */
  static #keywordOf(node) {
    return ((node.kind === 'literal') && (node.value.typeName === 'symbol'))
      ? /** @type {FabricSymbol} */ (node.value).string
      : null;
  }

  /**
   * Gets the operand of an optional argument or element, as the parser
   * desugars one: a block which binds the operand's value, which may be
   * `void`, with an optional definition, and produces, by an `If` on an
   * `IsVoid` of it, an empty array literal or an `intrinsics.array` of it.
   *
   * @param {Block} block The block.
   * @returns {?FlanExpression} The operand, or `null` if the block is not of
   *   that shape.
   */
  static #optOperandOf(block) {
    const { result, vars } = block;

    if ((block.breaker !== null) || (block.funcs.length !== 0)
        || (block.statements.length !== 0) || (vars.length !== 1)
        || (result === null) || (result.kind !== 'if')) {
      return null;
    }

    const def    = vars[0];
    const name   = def.name;
    const isRef  = (/** @type {FlanExpression} */ n) =>
      (n.kind === 'varRef') && (n.name === name);
    const { test, then, else: elseNode } = result;
    const isEmpty = (then.kind === 'literal')
      && (then.value.typeName === 'array')
      && (/** @type {*} */ (then.value).length === 0);

    if (!def.opt || def.mutable
        || (test.kind !== 'isVoid') || !isRef(test.expr) || !isEmpty
        || (elseNode === null) || (elseNode.kind !== 'call')
        || (elseNode.staticMessage === null)
        || (elseNode.target.kind !== 'intrinsics')
        || (elseNode.name !== 'array') || (elseNode.keywords !== null)
        || (/** @type {*} */ (elseNode.args).length !== 1)
        || !isRef(/** @type {*} */ (elseNode.args)[0])) {
      return null;
    }

    return def.expr;
  }

  /**
   * Gets the span of the first reference, in a program's body, to a name
   * one of its imports binds: for a namespace import's binding, where the
   * program writes `<namespace>.<key>`, at which an error about it is best
   * located.
   *
   * @param {Program} program The program.
   * @param {string} name The name.
   * @param {?string} path The path the program's nodes inherit, or `null`
   *   for none.
   * @returns {?FlanSpan} The span, or `null` if there is no such reference
   *   (or it has no span).
   */
  static #useSpanOf(program, name, path) {
    const use = FreeVariables.occurrencesOf(program.body)
      .find((v) => v.name === name);

    return (use === undefined) ? null : Translator.#spanOf(use, path);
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
   * @returns {FlanInternalError} The error.
   */
  static #unexpected(node) {
    return FlanInternalError.unexpectedNodeKind(
      /** @type {*} */ (node).kind);
  }

  /**
   * Tells whether a function's expression refers to the function's own name
   * (`(anonymous)` for an anonymous one), so that evaluating the `fn` must
   * bind it: where a parameter of that name hides it, it does not. This is
   * a fact of the function's text, its expression's free variables, and
   * nothing about what is bound around it.
   *
   * @param {FlanFunction} node The function.
   * @returns {boolean} Whether it refers to its own name.
   */
  static #refersToOwnName(node) {
    const own = node.ownName;

    return !node.params.some((p) => (p.name === own))
      && FreeVariables.of(node.expr).includes(own);
  }

  static {
    Object.freeze(this);
  }
}
