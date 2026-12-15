import { FlanInternalError, FlanRuntimeError } from '@this/error';
import {
  BreakPaths, Call, Class, ClassRefs, FreeVariables, Function as FunctionNode,
  TailBreaks, UniversalPrelude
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
import { ExecFrame } from '#p/ExecFrame';
import { FuncsExec } from '#p/FuncsExec';
import { FunctionExec } from '#p/FunctionExec';
import { IfExec } from '#p/IfExec';
import { IsVoidExec } from '#p/IsVoidExec';
import { KeywordListExec } from '#p/KeywordListExec';
import { LexicalScope } from '#p/LexicalScope';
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
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').IsVoid} IsVoid */
/** @typedef {import('@this/flan-ast').Throw} Throw */
/** @typedef {import('@this/flan-ast').Try} Try */
/** @typedef {import('@this/flan-ast').VarDef} VarDef */
/** @typedef {import('@this/flan-ast').VarRef} VarRef */
/** @typedef {import('@this/flan-ast').VarSet} VarSet */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */
/** @typedef {import('#p/ArgListExec').ArgPiece} ArgPiece */
/** @typedef {import('#p/BlockExec').BlockStatementExec} BlockStatementExec */
/** @typedef {import('#p/ClassExec').SimpleConstructor} SimpleConstructor */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/FunctionExec').KeywordParamSpec} KeywordParamSpec */
/** @typedef {import('#p/KeywordListExec').KeywordPiece} KeywordPiece */
/** @typedef {import('#x/ImportSources').ImportSources} ImportSources */
/**
 * @typedef {Literal|VarRef|Call|Message|VoidWrangler|Intrinsics|Block|If
 *   |Loop|FlanFunction|Class|IsVoid|Try|Throw|Super|SuperConstruct|StaticRef}
 *   FlanExpression
 * An expression node.
 */
/** @typedef {import('@this/flan-ast').Intrinsics} Intrinsics */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Loop} Loop */
/** @typedef {FlanExpression|VarSet} FlanStatement */
/**
 * @typedef {{
 *   exec: ExpressionExec,
 *   frameSize: number,
 *   externalNames: ReadonlyArray<string>
 * }} TranslatedRoot
 * A translated root expression or program, with the local slot count and
 * external variable names needed to construct its root `ExecFrame`.
 */
/**
 * @typedef {{
 *   body: ExpressionExec,
 *   emitSlot: number,
 *   itemSlot: number,
 *   frameSize: number,
 *   externalNames: ReadonlyArray<string>
 * }} TranslatedTopLevel
 * A translated top-level program, with its root frame layout and the local
 * slots for its emit function and optional item parameter.
 */

/**
 * The translation of a parsed program or expression (an AST, whose nodes are
 * data and do nothing) into the internal objects which evaluate it: one for
 * each node, of a class for that node's kind (`CallExec` for a `Call`, and so
 * on), with every variable reference and assignment statically resolved to an
 * integer slot in a flat `ExecFrame` (`locals` or `captures`) and every
 * closure given a flat capture descriptor table.
 *
 * Translation depends on the AST and on two parameters of evaluation, which
 * an instance holds: the intrinsics, which every `Intrinsics` node becomes
 * (bound once, here, never looked up); and the import sources, which each of
 * a program's imports is bound from as a compile-time constant in the root
 * `LexicalScope`. The same translation serves any number of evaluations, in
 * any environments.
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
   * block with a breaker's translation begins.
   */
  #onBreakPath = new WeakSet();

  /**
   * @type {WeakSet<VarDef>} Mutable `VarDef` nodes (`let`) that are
   * referenced inside a nested `Function` or `Class`, and therefore require a
   * boxed `Variable` cell rather than an unboxed local slot.
   */
  #capturedLets = new WeakSet();

  /**
   * @type {WeakSet<Block>} `Block` nodes whose subtrees have already been
   * scanned for captured `let` declarations, ensuring each subtree is scanned
   * at most once.
   */
  #scannedBlocks = new WeakSet();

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
   * Translates a root expression node with a fresh root {@link LexicalScope}.
   *
   * @param {FlanExpression} node The expression.
   * @param {?string} [path] The path its span inherits, or `null` for none.
   * @returns {TranslatedRoot} The translated expression and root frame layout.
   */
  translateExpression(node, path = null) {
    if (node.kind === 'literal') {
      return {
        exec:          new LiteralExec(
          /** @type {Literal} */ (node).value, Translator.#spanOf(node, path)),
        frameSize:     0,
        externalNames: ExecFrame.EMPTY
      };
    }

    const scope = new LexicalScope();
    const exec  = this.#translateExpression(node, path, scope);

    return {
      exec,
      frameSize:     scope.frameSize,
      externalNames: scope.externalNames
    };
  }

  /**
   * Translates a program whose body is an expression: resolves its imports as
   * compile-time constants in the root {@link LexicalScope} and translates
   * the body.
   *
   * @param {Program} program The program.
   * @returns {TranslatedRoot} The translated program and root frame layout.
   * @throws {FlanRuntimeError} Thrown if a source is not one of the import
   *   sources, or does not bind a key.
   */
  translateProgram(program) {
    const span     = Translator.#spanOf(program, null);
    const path     = span?.path ?? null;
    const bindings = this.importBindingsOf(program);
    const scope    = new LexicalScope();

    for (const [name, value] of bindings) {
      scope.declareConstant(name, value);
    }

    const exec = this.#translateExpression(program.body, path, scope);

    return {
      exec,
      frameSize:     scope.frameSize,
      externalNames: scope.externalNames
    };
  }

  /**
   * Translates a top-level program (whose body is a `Function` of the emit
   * function and an optional item): binds its imports as root constants and
   * allocates local slots for `emit` and the optional item parameter.
   *
   * @param {Program} program The program.
   * @param {FlanFunction} func Its body function (already validated).
   * @returns {TranslatedTopLevel} The translated body and root frame layout.
   * @throws {FlanRuntimeError} Thrown if a source is not one of the import
   *   sources, or does not bind a key.
   */
  translateTopLevelProgram(program, func) {
    const path     = func.span?.path ?? program.span?.path ?? null;
    const bindings = this.importBindingsOf(program);
    const scope    = new LexicalScope();

    for (const [name, value] of bindings) {
      scope.declareConstant(name, value);
    }

    const params   = func.params;
    const saved    = scope.enterBlock();
    const emitSlot = scope.declareLocal(FunctionNode.EMIT_NAME);
    const itemSlot = (params.length === 2)
      ? scope.declareLocal(params[1].name)
      : -1;
    const body     = this.#translateExpression(func.expr, path, scope);

    scope.leaveBlock(saved);

    return {
      body,
      emitSlot,
      itemSlot,
      frameSize:     scope.frameSize,
      externalNames: scope.externalNames
    };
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
    const result  = [];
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
   * Translates an expression node in the given lexical scope.
   *
   * @param {FlanExpression} node The expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {ExpressionExec} Its translation.
   */
  #translateExpression(node, path, scope) {
    const span  = Translator.#spanOf(node, path);
    const inner = span?.path ?? path;

    switch (node.kind) {
      case 'block': {
        if (node.breaker !== null) {
          return this.#resultChecked(node,
            this.#translateBreaker(node, span, inner, scope), inner);
        }

        const saved  = scope.enterBlock();
        const vars   = this.#translateVars(node, node.vars, inner, scope);
        const funcs  = this.#translateFuncs(node.funcs, span, inner, scope);
        const stmts  = this.#blockStatements(node.statements, inner, scope);
        const result = (node.result === null)
          ? null
          : this.#translateExpression(node.result, inner, scope);

        scope.leaveBlock(saved);

        return this.#resultChecked(node, new BlockExec(vars, funcs, stmts,
          result, span, this.#checksOf(node.statements)), inner);
      }

      case 'call': {
        if (node.staticMessage === null) {
          return this.#translateApplication(node, span, inner, scope);
        }

        const target = this.#breakTargets.get(node);

        if (target !== undefined) {
          // A call of a block's breaker which gives a breaking value (see
          // `BreakPaths`).
          return new LocalBreakExec(
            (/** @type {*} */ (node.args).length === 0)
              ? null
              : this.#translateExpression(
                /** @type {*} */ (node.args)[0], inner, scope),
            span, target);
        }

        const message      = /** @type {Message} */ (node.staticMessage);
        const { keywords } = message;

        return new CallExec(
          this.#translateExpression(node.target, inner, scope), message.name,
          message.args.map((arg) =>
            this.#translateExpression(arg, inner, scope)),
          span,
          (keywords === null)
            ? null
            : keywords.map((k, i) => ((i % 2) === 0)
              ? /** @type {string} */ (k)
              : this.#translateExpression(/** @type {*} */ (k), inner, scope)));
      }

      case 'message': {
        const { keywords } = node;

        return new MessageExec(node.name,
          node.args.map((arg) => this.#translateExpression(arg, inner, scope)),
          span,
          (keywords === null)
            ? null
            : keywords.map((k, i) => ((i % 2) === 0)
              ? /** @type {string} */ (k)
              : this.#translateExpression(/** @type {*} */ (k), inner, scope)));
      }

      case 'class': {
        // A class expression (a class statement is among a block's `funcs`).
        return this.#translateClass(/** @type {Class} */ (node), path, scope,
          true);
      }

      case 'function': {
        return this.#translateFunction(node, path, scope, true);
      }

      case 'if': {
        return new IfExec(
          this.#translateExpression(node.test, inner, scope),
          this.#translateExpression(node.then, inner, scope),
          (node.else === null)
            ? null
            : this.#translateExpression(node.else, inner, scope),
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
          this.#translateExpression(node.expr, inner, scope), span);
      }

      case 'loop': {
        return new LoopExec(
          this.#translateExpression(node.expr, inner, scope), span,
          this.#onBreakPath.has(node.expr));
      }

      case 'throw': {
        return new ThrowExec(
          this.#translateExpression(node.problem, inner, scope),
          (node.keywords === null)
            ? null
            : this.#translateExpression(node.keywords, inner, scope),
          span);
      }

      case 'try': {
        const bodyExec = this.#translateExpression(node.body, inner, scope);
        let   catchSlot = -1;
        let   handler   = null;

        if (node.handler !== null) {
          const saved = scope.enterBlock();

          if (node.catchName !== null) {
            catchSlot = scope.declareLocal(node.catchName);
          }

          handler = this.#translateExpression(node.handler, inner, scope);
          scope.leaveBlock(saved);
        }

        const finallyExec = (node.finally === null)
          ? null
          : this.#translateExpression(node.finally, inner, scope);

        return new TryExec(bodyExec, catchSlot, handler, finallyExec, span,
          this.#checksFinally(node));
      }

      case 'staticRef': {
        // A class's private static state: the static variable's value, or
        // the static helper function, of the part of a class which is the
        // referenced class's (see `ClassStateExec`).
        const standsIn = this.#staticRefs.get(node) ?? 'nested';
        const thisRef  = (standsIn === 'nested')
          ? null
          : scope.resolve(Class.THIS_NAME);

        return new ClassStateExec(
          this.#translateExpression(node.target, inner, scope), node.name,
          standsIn, thisRef, span);
      }

      case 'super': {
        // Only the target of a call (see `ClassChecks`), whose receiver is
        // `this` seen through the superclass.
        return new SuperTargetExec(scope.resolve(Class.THIS_NAME),
          scope.resolve(Class.SUPER_NAME), span);
      }

      case 'superConstruct': {
        return this.#translateSuperConstruct(node, span, inner, scope);
      }

      case 'varRef': {
        const slotRef = scope.resolve(node.name);

        if (slotRef.kind === 'constant') {
          return new LiteralExec(
            /** @type {BaseFabricValue} */ (slotRef.value), span);
        }

        return new VarRefExec(node, slotRef, span);
      }

      case 'voidWrangler': {
        return new VoidWranglerExec(
          node.operands.map((operand) =>
            this.#translateExpression(operand, inner, scope)),
          span);
      }

      default: {
        throw Translator.#unexpected(node);
      }
    }
  }

  /**
   * Translates a `Function` node in its own child {@link LexicalScope}.
   *
   * @param {FlanFunction} node The function.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {LexicalScope} outerScope The enclosing lexical scope.
   * @param {boolean} bindSelf Whether this is a standalone function expression
   *   that lazily binds its own name (`node.ownName`) if referenced.
   * @returns {FunctionExec} The translation.
   */
  #translateFunction(node, path, outerScope, bindSelf) {
    const span    = Translator.#spanOf(node, path);
    const inner   = span?.path ?? path;
    const fnScope = new LexicalScope(
      outerScope,
      (bindSelf && node.bindsOwnName) ? node.ownName : null);

    let requiredCount   = 0;
    let optCount        = 0;
    let restSlot        = -1;
    /** @type {Array<KeywordParamSpec>} */
    const keywords      = [];
    let keywordRestSlot = -1;

    for (const p of node.params) {
      const slot = fnScope.declareLocal(p.name);

      switch (p.paramKind) {
        case 'required': {
          requiredCount++;
          break;
        }

        case 'opt': {
          optCount++;
          break;
        }

        case 'rest': {
          restSlot = slot;
          break;
        }

        case 'keyword':
        case 'optKeyword': {
          keywords.push({
            key: /** @type {string} */ (p.key),
            slot,
            opt: (p.paramKind === 'optKeyword')
          });
          break;
        }

        case 'keywordRest': {
          keywordRestSlot = slot;
          break;
        }
      }
    }

    const expr = this.#translateExpression(node.expr, inner, fnScope);

    return new FunctionExec(
      node.name,
      { requiredCount, optCount, restSlot, keywords, keywordRestSlot },
      fnScope.frameSize,
      fnScope.captureSpecs,
      expr,
      span,
      fnScope.selfCaptureSlot,
      node.resultOpt);
  }

  /**
   * Gets the arguments of a call given as one array (a message made as it
   * runs) as a list to evaluate directly (see {@link ArgListExec}).
   *
   * @param {FlanExpression} node The arguments' expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {?ArgListExec} The arguments, or `null`.
   */
  #argListOf(node, path, scope) {
    /** @type {Array<ArgPiece>} */
    const pieces = [];

    if (!this.#standard || !this.#addArgPieces(node, path, scope, pieces)
        || !pieces.some((p) => p.opt)) {
      return null;
    }

    return new ArgListExec(pieces, Translator.#spanOf(node, path));
  }

  /**
   * Adds the arguments an expression of the shape {@link #argListOf} takes
   * makes, in evaluation order, to a list.
   *
   * @param {FlanExpression} node The expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {LexicalScope} scope The current lexical scope.
   * @param {Array<ArgPiece>} pieces The list.
   * @returns {boolean} Whether the expression was of that shape.
   */
  #addArgPieces(node, path, scope, pieces) {
    const span  = Translator.#spanOf(node, path);
    const inner = span?.path ?? path;

    switch (node.kind) {
      case 'literal': {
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
            exec:   new LiteralExec(
              /** @type {BaseFabricValue} */ (items.element), span),
            opt:    false,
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
          exec:   this.#translateExpression(operand, inner, scope),
          opt:    true,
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
        } else if (!this.#addArgPieces(target, inner, scope, pieces)) {
          return false;
        }

        if (name === 'concat') {
          return args.every((arg) =>
            this.#addArgPieces(arg, inner, scope, pieces));
        }

        for (const arg of args) {
          pieces.push({
            exec:   this.#translateExpression(arg, inner, scope),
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
   * as it runs) as a list to evaluate directly (see {@link KeywordListExec}).
   *
   * @param {FlanExpression} node The keywords' expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {?KeywordListExec} The keyword arguments, or `null`.
   */
  #keywordListOf(node, path, scope) {
    /** @type {Array<KeywordPiece>} */
    const pieces = [];

    return (this.#standard && this.#addKeywordPieces(node, path, scope, pieces))
      ? new KeywordListExec(pieces, Translator.#spanOf(node, path))
      : null;
  }

  /**
   * Adds the keyword arguments an expression of the shape
   * {@link #keywordListOf} takes makes, in evaluation order, to a list.
   *
   * @param {FlanExpression} node The expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {LexicalScope} scope The current lexical scope.
   * @param {Array<KeywordPiece>} pieces The list.
   * @returns {boolean} Whether the expression was of that shape.
   */
  #addKeywordPieces(node, path, scope, pieces) {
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
          return this.#addOptKeywordPiece(node, inner, scope, pieces);
        } else if (node.keywords !== null) {
          return false;
        } else if ((target.kind === 'intrinsics') && (name === 'record')) {
          // The start of the chain.
        } else if ((name !== 'with') && (name !== 'overlay')) {
          return false;
        } else if (!this.#addKeywordPieces(target, inner, scope, pieces)) {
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
            exec:   this.#translateExpression(args[i + 1], inner, scope),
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
   * its shape (see {@link #keywordListOf}).
   *
   * @param {Call} node The call.
   * @param {?string} path The path its parts' spans inherit, or `null`.
   * @param {LexicalScope} scope The current lexical scope.
   * @param {Array<KeywordPiece>} pieces The list.
   * @returns {boolean} Whether the node was of that shape.
   */
  #addOptKeywordPiece(node, path, scope, pieces) {
    const parts = this.#messagePartsOf(node.message);

    if ((parts === null) || (parts.name !== 'with')
        || (parts.keywords !== null)
        || !this.#addKeywordPieces(node.target, path, scope, pieces)) {
      return false;
    }

    /** @type {Array<ArgPiece>} */
    const args = [];

    if (!this.#addArgPieces(parts.args, path, scope, args)
        || (args.length !== 2) || args[0].opt || !args[1].opt
        || !(args[0].exec instanceof LiteralExec)
        || (args[0].exec.value.typeName !== 'symbol')) {
      return false;
    }

    const { exec, span: valueSpan } = args[1];

    pieces.push({
      key:    /** @type {FabricSymbol} */ (args[0].exec.value).string,
      exec,
      opt:    true,
      method: null,
      span:   valueSpan
    });

    return true;
  }

  /**
   * Gets the parts of a message made as it runs by the call of the intrinsics
   * object's method `message` with a literal name, if that is what the node
   * is, and the intrinsics are the standard set.
   *
   * @param {FlanExpression} node The message's node.
   * @returns {?{ name: string, args: FlanExpression,
   *   keywords: ?FlanExpression }} The parts, or `null`.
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
   * Translates a call whose message is not a `Message` node.
   *
   * @param {Call} node The call.
   * @param {?FlanSpan} span Its span, with its path filled in.
   * @param {?string} path The path its parts' spans inherit, or `null`.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {ExpressionExec} The translation.
   */
  #translateApplication(node, span, path, scope) {
    const target  = this.#translateExpression(node.target, path, scope);
    const message = node.message;
    const parts   = this.#messagePartsOf(message);

    if (parts !== null) {
      const { args, keywords } = parts;

      return new ApplyExec(target, parts.name,
        this.#argListOf(args, path, scope)
          ?? this.#translateExpression(args, path, scope),
        span,
        (keywords === null)
          ? null
          : (this.#keywordListOf(keywords, path, scope)
            ?? this.#translateExpression(keywords, path, scope)));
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
      this.#translateExpression(message, path, scope), span);
  }

  /**
   * Translates a class, a statement or an expression.
   *
   * @param {Class} node The class.
   * @param {?string} outerPath The path its span inherits, or `null`.
   * @param {LexicalScope} outerScope The enclosing lexical scope.
   * @param {boolean} isExpression Whether this is a class expression (which
   *   lazily binds its own name in `classCaptures`) rather than a statement
   *   in a `FuncsExec` run.
   * @returns {ClassExec} The translation.
   */
  #translateClass(node, outerPath, outerScope, isExpression) {
    for (const [ref, standsIn] of ClassRefs.staticRefsOf(node)) {
      this.#staticRefs.set(ref, standsIn);
    }

    return this.#translateClassParts(node, outerPath, outerScope, isExpression);
  }

  /**
   * Helps {@link #translateClass}: translates the class's parts in a class
   * capture boundary with shared instance-level and static-level scopes.
   *
   * @param {Class} node The class.
   * @param {?string} outerPath The path its span inherits, or `null`.
   * @param {LexicalScope} outerScope The enclosing lexical scope.
   * @param {boolean} isExpression Whether this is a class expression.
   * @returns {ClassExec} The translation.
   */
  #translateClassParts(node, outerPath, outerScope, isExpression) {
    const span  = Translator.#spanOf(node, outerPath);
    const path  = span?.path ?? outerPath;
    const names = new Set(node.instanceVars.map((v) => v.name));
    const ctor  = node.instanceConstructor;

    this.#noteMemberSets(ctor.expr, names, Translator.#INSTANCE_USE);
    this.#noteMemberSets(node.staticConstructor.expr,
      new Set(node.staticVars.map((v) => v.name)), Translator.#STATIC_USE);

    const simple = Translator.#simpleConstructorElseNull(ctor, names);
    // The names each part of its code refers to.
    const parts = ClassRefs.partsOf(node, null).map(
      ({ part, isStatic }) =>
        ({ part, isStatic, refs: FreeVariables.of(part) }));
    // Whether its objects' code makes class-side references (`class.<name>`).
    const usesClass = parts.some(({ isStatic, refs }) =>
      !isStatic && refs.includes(Class.KEYWORD));
    // Whether its code refers to `super`.
    const usesSuper = parts.some(({ part, refs }) =>
      ((simple !== null) && (part === ctor))
        ? [...simple.inits, ...simple.post].some((st) =>
          FreeVariables.of(st.expr).includes(Class.SUPER_NAME))
        : refs.includes(Class.SUPER_NAME));

    // The superclass expression, evaluated in the enclosing scope (for a
    // class statement, the `FuncsExec` run's block scope).
    const superclass = this.#translateExpression(
      /** @type {*} */ (node.superclass), path, outerScope);

    // Outer capture boundary for the class; a class expression lazily binds
    // its own name here if referenced.
    const classScope = new LexicalScope(outerScope,
      isExpression ? node.ownName : null);

    // Instance level scope shares `classCaptures` with `classScope`.
    const instanceScope     = new LexicalScope(classScope, null, true);
    const instanceThisSlot  = instanceScope.declareLocal(Class.THIS_NAME);
    const instanceClassSlot = usesClass
      ? instanceScope.declareLocal(Class.KEYWORD)
      : -1;
    const instanceSuperSlot = usesSuper
      ? instanceScope.declareLocal(Class.SUPER_NAME)
      : -1;
    const vars = node.instanceVars.map((v) => ({
      name:        v.name,
      slot:        instanceScope.declareLocal(v.name,
        { cell: true, mutable: true, opt: true }),
      opt:         v.opt ?? false,
      memberClass: v.memberClass ?? false
    }));
    const helpers = this.#translateFuncs(node.instanceFuncs, span, path,
      instanceScope);

    let construct = null;
    /** @type {?SimpleConstructor} */
    let simpleExec = null;

    if (simple !== null) {
      const setsOf = (/** @type {ReadonlyArray<*>} */ list) => list.map((st) =>
        /** @type {VarSetExec} */ (
          this.#blockStatements([st], path, instanceScope)[0]));

      simpleExec = {
        inits:     setsOf(simple.inits),
        post:      setsOf(simple.post),
        pass:      simple.pass,
        superSpan: Translator.#spanOf(simple.call, path)
      };
    } else {
      construct = this.#translateFunction(ctor, path, instanceScope, false);
    }

    const methods = node.instanceMethods.map((m) =>
      this.#translateFunction(m, path, instanceScope, false));

    let statics = null;

    if (node.hasStatics) {
      const staticScope     = new LexicalScope(classScope, null, true);
      const staticThisSlot  = staticScope.declareLocal(Class.THIS_NAME);
      const staticSuperSlot = usesSuper
        ? staticScope.declareLocal(Class.SUPER_NAME)
        : -1;
      const staticVars = node.staticVars.map((v) => ({
        name:        v.name,
        slot:        staticScope.declareLocal(v.name,
          { cell: true, mutable: true, opt: true }),
        opt:         v.opt ?? false,
        memberClass: v.memberClass ?? false
      }));
      const staticHelpers = this.#translateFuncs(node.staticFuncs, span, path,
        staticScope);
      const staticConstruct = Class.isEmptyFunction(node.staticConstructor)
        ? null
        : this.#translateFunction(node.staticConstructor, path, staticScope,
          false);
      const staticMethods = node.staticMethods.map((m) =>
        this.#translateFunction(m, path, staticScope, false));

      statics = {
        frameSize: staticScope.frameSize,
        thisSlot:  staticThisSlot,
        superSlot: staticSuperSlot,
        vars:      staticVars,
        construct: staticConstruct,
        methods:   staticMethods,
        helpers:   staticHelpers
      };
    }

    return new ClassExec(
      node.name,
      classScope.captureSpecs,
      classScope.selfCaptureSlot,
      {
        frameSize: instanceScope.frameSize,
        thisSlot:  instanceThisSlot,
        classSlot: instanceClassSlot,
        superSlot: instanceSuperSlot,
        vars,
        simple:    simpleExec,
        construct,
        methods,
        helpers
      },
      node.isFinal,
      span,
      superclass,
      statics,
      { instance: node.finalMethods, static: node.staticFinalMethods });
  }

  /**
   * Notes the assignments of a class's instance or static variables in its
   * constructor's or static constructor's body.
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
   * Translates the call of a superclass's construction, `super(<args>)`.
   *
   * @param {SuperConstruct} node The call.
   * @param {?FlanSpan} span Its span, with its path filled in.
   * @param {?string} path The path its parts' spans inherit, or `null`.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {ExpressionExec} The translation.
   */
  #translateSuperConstruct(node, span, path, scope) {
    const { args, keywords } = node;
    const thisRef            = scope.resolve(Class.THIS_NAME);
    const superRef           = scope.resolve(Class.SUPER_NAME);

    if ((keywords === null) && this.#standard) {
      /** @type {Array<ArgPiece>} */
      const pieces = [];

      if (this.#addArgPieces(args, path, scope, pieces)
          && !pieces.some((p) => p.opt)) {
        return new SuperConstructExec(pieces.map((p) => p.exec), thisRef,
          superRef, span);
      }
    }

    return new ApplyExec(new SuperTargetExec(thisRef, superRef, span),
      Class.SUPER_CONSTRUCT_METHOD,
      this.#argListOf(args, path, scope)
        ?? this.#translateExpression(args, path, scope),
      span,
      (keywords === null)
        ? null
        : (this.#keywordListOf(keywords, path, scope)
          ?? this.#translateExpression(keywords, path, scope)));
  }

  /**
   * Translates a block's `funcs` run (or a class's helper functions run),
   * declaring all names in `scope` first so every definition sees the whole
   * run.
   *
   * @param {ReadonlyArray<FlanFunction|Class>} funcs The functions and
   *   classes.
   * @param {?FlanSpan} span The block's span, to report errors with.
   * @param {?string} path The path their spans inherit, or `null` for none.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {?FuncsExec} Their translation, or `null` if there are none.
   */
  #translateFuncs(funcs, span, path, scope) {
    if (funcs.length === 0) {
      return null;
    }

    const hasClasses = funcs.some((f) => (f.kind === 'class'));
    const slots      = funcs.map((f) => scope.declareLocal(
      /** @type {string} */ (f.name),
      hasClasses
        ? { cell: true, mutable: false, opt: true, mayBePending: true }
        : { cell: false, mutable: false }));
    const defs = funcs.map((f) => (f.kind === 'class')
      ? this.#translateClass(f, path, scope, false)
      : this.#translateFunction(f, path, scope, false));

    return new FuncsExec(defs, slots, hasClasses, span);
  }

  /**
   * Translates a block's `vars`, evaluating each initializer before binding
   * its name in `scope`. Mutable declarations (`let`) that are captured by a
   * nested function or class are boxed in `Variable` cells; uncaptured `let`
   * declarations and `const` declarations use direct local slots.
   *
   * @param {Block} block The enclosing block (for captured-`let` scanning).
   * @param {ReadonlyArray<VarDef>} vars The variable definitions.
   * @param {?string} path The path their spans inherit, or `null` for none.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {Array<VarDefExec>} Their translations.
   */
  #translateVars(block, vars, path, scope) {
    if ((vars.length !== 0) && !this.#scannedBlocks.has(block)
        && vars.some((v) => v.mutable)) {
      this.#scanCapturedLets(block);
    }

    return vars.map((v) => {
      const defSpan = Translator.#spanOf(v, path);
      const expr    = this.#translateExpression(
        v.expr, defSpan?.path ?? path, scope);
      const boxed   = v.mutable && this.#capturedLets.has(v);
      const slot    = scope.declareLocal(v.name, {
        cell:    boxed,
        mutable: v.mutable,
        opt:     v.opt
      });

      return new VarDefExec(slot, expr, defSpan, v.opt, v.mutable, boxed);
    });
  }

  /**
   * Translates a block with a breaker.
   *
   * @param {Block} node The block.
   * @param {?FlanSpan} span Its span.
   * @param {?string} inner The path its contents inherit.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {ExpressionExec} Its translation.
   */
  #translateBreaker(node, span, inner, scope) {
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

    const saved       = scope.enterBlock();
    const breakerSlot = paths.needsBreaker ? scope.declareLocal(breaker) : -1;
    let   body;

    if (tail !== null) {
      body = this.#tailBlockBody(node, span, inner, tail, true, scope);
    } else if ((node.vars.length === 0) && (node.funcs.length === 0)
        && (node.statements.length === 0) && (node.result !== null)) {
      // A block with nothing but a result is only its result, in the scope
      // the breaker is bound in (the shape `while` and `return` give).
      body = this.#translateExpression(node.result, inner, scope);
    } else {
      const vars   = this.#translateVars(node, node.vars, inner, scope);
      const funcs  = this.#translateFuncs(node.funcs, span, inner, scope);
      const stmts  = this.#blockStatements(node.statements, inner, scope);
      const result = (node.result === null)
        ? null
        : this.#translateExpression(node.result, inner, scope);

      body = new BlockExec(vars, funcs, stmts, result, span,
        this.#checksOf(node.statements));
    }

    scope.leaveBlock(saved);

    return new BreakerExec(breaker, body, span, breakerSlot, target);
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
   * the block whose breaker's calls those are). Assumes the caller has
   * already entered the block's lexical scope.
   *
   * @param {Block} node The block.
   * @param {?FlanSpan} span Its span.
   * @param {?string} inner The path its contents inherit.
   * @param {TailBreaks} tail The calls in tail position.
   * @param {boolean} hasBreaker Whether the block has a breaker.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {ExpressionExec} Its translation.
   */
  #tailBlockBody(node, span, inner, tail, hasBreaker, scope) {
    const vars  = this.#translateVars(node, node.vars, inner, scope);
    const funcs = this.#translateFuncs(node.funcs, span, inner, scope);
    let statements = node.statements;
    let result     = null;

    if (tail.moved.has(node)) {
      const last = /** @type {FlanExpression} */ (
        statements[statements.length - 1]);

      statements = statements.slice(0, statements.length - 1);

      const stmts = this.#blockStatements(statements, inner, scope);

      result = this.#translateTail(last, inner, tail, scope);

      if (hasBreaker && (vars.length === 0) && (funcs === null)
          && (stmts.length === 0)) {
        return result;
      }

      return new BlockExec(vars, funcs, stmts, result, span,
        this.#checksOf(statements));
    }

    const stmts = this.#blockStatements(statements, inner, scope);

    if (node.result !== null) {
      result = this.#translateTail(node.result, inner, tail, scope);
    }

    if (hasBreaker && (vars.length === 0) && (funcs === null)
        && (stmts.length === 0) && (result !== null)) {
      return result;
    }

    return new BlockExec(vars, funcs, stmts, result, span,
      this.#checksOf(statements));
  }

  /**
   * Translates an expression in tail position in a block with a breaker.
   *
   * @param {FlanExpression} node The expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {TailBreaks} tail The calls in tail position.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {ExpressionExec} Its translation.
   */
  #translateTail(node, path, tail, scope) {
    if (tail.calls.has(/** @type {*} */ (node))) {
      const call  = /** @type {Call} */ (node);
      const args  = /** @type {ReadonlyArray<FlanExpression>} */ (call.args);
      const span  = Translator.#spanOf(call, path);
      const inner = span?.path ?? path;

      return new LocalBreakExec(
        (args.length === 0)
          ? null
          : this.#translateExpression(args[0], inner, scope),
        span);
    }

    switch (node.kind) {
      case 'if': {
        const span  = Translator.#spanOf(node, path);
        const inner = span?.path ?? path;

        return new IfExec(
          this.#translateExpression(node.test, inner, scope),
          this.#translateTail(node.then, inner, tail, scope),
          (node.else === null)
            ? null
            : this.#translateTail(node.else, inner, tail, scope),
          span);
      }

      case 'try': {
        const span     = Translator.#spanOf(node, path);
        const inner    = span?.path ?? path;
        const bodyExec = this.#translateTail(node.body, inner, tail, scope);
        let   catchSlot = -1;
        let   handler   = null;

        if (node.handler !== null) {
          const saved = scope.enterBlock();

          if (node.catchName !== null) {
            catchSlot = scope.declareLocal(node.catchName);
          }

          handler = this.#translateTail(node.handler, inner, tail, scope);
          scope.leaveBlock(saved);
        }

        const finallyExec = (node.finally === null)
          ? null
          : this.#translateExpression(node.finally, inner, scope);

        return new TryExec(bodyExec, catchSlot, handler, finallyExec, span,
          this.#checksFinally(node));
      }

      case 'block': {
        if (node.breaker === null) {
          const span  = Translator.#spanOf(node, path);
          const inner = span?.path ?? path;
          const saved = scope.enterBlock();
          const body  = this.#tailBlockBody(node, span, inner, tail, false,
            scope);

          scope.leaveBlock(saved);

          return this.#resultChecked(node, body, inner);
        }
        break;
      }
    }

    return this.#translateExpression(node, path, scope);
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
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {Array<BlockStatementExec>} Their translations.
   */
  #blockStatements(statements, path, scope) {
    return statements.map((statement) => {
      if (statement.kind === 'varSet') {
        const setSpan = Translator.#spanOf(statement, path);
        const slotRef = scope.resolve(statement.name);

        return new VarSetExec(statement.name, slotRef,
          this.#translateExpression(
            statement.expr, setSpan?.path ?? path, scope),
          setSpan, statement.opt,
          this.#memberSets.get(statement) ?? null);
      }

      return this.#translateExpression(statement, path, scope);
    });
  }

  /**
   * Scans `rootBlock` and its entire subtree once to identify every mutable
   * `VarDef` (`let`) that is referenced from inside a nested `Function` or
   * `Class` boundary, recording each in {@link #capturedLets} and marking
   * every visited `Block` in {@link #scannedBlocks}.
   *
   * @param {Block} rootBlock The outermost unscanned block containing a `let`.
   */
  #scanCapturedLets(rootBlock) {
    /** @type {Array<Map<string, ?{ def: VarDef, depth: number }>>} */
    const env = [];

    const checkRef = (/** @type {string} */ name,
        /** @type {number} */ depth) => {
      for (let i = env.length - 1; i >= 0; i--) {
        const entry = env[i].get(name);

        if (entry !== undefined) {
          if ((entry !== null) && (entry.depth < depth)) {
            this.#capturedLets.add(entry.def);
          }
          return;
        }
      }
    };

    /**
     * Walks a node at closure nesting depth `depth`.
     *
     * @param {*} node The AST node.
     * @param {number} depth The current closure depth.
     */
    const walk = (node, depth) => {
      switch (node.kind) {
        case 'block': {
          this.#scannedBlocks.add(node);

          const frame = new Map();

          env.push(frame);

          if (node.breaker !== null) {
            frame.set(node.breaker, null);
          }

          for (const v of node.vars) {
            walk(v.expr, depth);
            frame.set(v.name, v.mutable ? { def: v, depth } : null);
          }

          for (const f of node.funcs) {
            frame.set(f.name, null);
          }

          for (const f of node.funcs) {
            walk(f, depth);
          }

          for (const st of node.statements) {
            walk(st, depth);
          }

          if (node.result !== null) {
            walk(node.result, depth);
          }

          env.pop();
          break;
        }

        case 'function': {
          const frame = new Map();

          env.push(frame);

          if (node.bindsOwnName) {
            frame.set(node.ownName, null);
          }

          for (const p of node.params) {
            frame.set(p.name, null);
          }

          walk(node.expr, depth + 1);
          env.pop();
          break;
        }

        case 'class': {
          walk(node.superclass, depth);

          const instFrame = new Map([
            [Class.THIS_NAME, null], [Class.KEYWORD, null],
            [Class.SUPER_NAME, null], [node.ownName, null]
          ]);

          for (const v of node.instanceVars) {
            instFrame.set(v.name, null);
          }

          for (const f of node.instanceFuncs) {
            instFrame.set(f.name, null);
          }

          env.push(instFrame);
          walk(node.instanceConstructor, depth + 1);

          for (const m of node.instanceMethods) {
            walk(m, depth + 1);
          }

          for (const f of node.instanceFuncs) {
            walk(f, depth + 1);
          }

          env.pop();

          const statFrame = new Map([
            [Class.THIS_NAME, null], [Class.SUPER_NAME, null],
            [node.ownName, null]
          ]);

          for (const v of node.staticVars) {
            statFrame.set(v.name, null);
          }

          for (const f of node.staticFuncs) {
            statFrame.set(f.name, null);
          }

          env.push(statFrame);
          walk(node.staticConstructor, depth + 1);

          for (const m of node.staticMethods) {
            walk(m, depth + 1);
          }

          for (const f of node.staticFuncs) {
            walk(f, depth + 1);
          }

          env.pop();
          break;
        }

        case 'varRef': {
          checkRef(node.name, depth);
          break;
        }

        case 'varSet': {
          walk(node.expr, depth);
          checkRef(node.name, depth);
          break;
        }

        case 'call': {
          walk(node.target, depth);
          walk(node.message, depth);
          break;
        }

        case 'message': {
          if (!node.argsAreLiterals) {
            for (const arg of node.args) {
              walk(arg, depth);
            }
          }

          if (node.keywords !== null) {
            for (let i = 1; i < node.keywords.length; i += 2) {
              walk(node.keywords[i], depth);
            }
          }

          break;
        }

        case 'if': {
          walk(node.test, depth);
          walk(node.then, depth);

          if (node.else !== null) {
            walk(node.else, depth);
          }

          break;
        }

        case 'isVoid':
        case 'loop': {
          walk(node.expr, depth);
          break;
        }

        case 'throw': {
          walk(node.problem, depth);

          if (node.keywords !== null) {
            walk(node.keywords, depth);
          }

          break;
        }

        case 'try': {
          walk(node.body, depth);

          if (node.handler !== null) {
            const frame = new Map();

            if (node.catchName !== null) {
              frame.set(node.catchName, null);
            }

            env.push(frame);
            walk(node.handler, depth);
            env.pop();
          }

          if (node.finally !== null) {
            walk(node.finally, depth);
          }

          break;
        }

        case 'staticRef': {
          walk(node.target, depth);
          break;
        }

        case 'superConstruct': {
          walk(node.args, depth);

          if (node.keywords !== null) {
            walk(node.keywords, depth);
          }

          break;
        }

        case 'voidWrangler': {
          for (const operand of node.operands) {
            walk(operand, depth);
          }

          break;
        }

        case 'literal':
        case 'intrinsics':
        case 'super': {
          break;
        }

        default: {
          throw Translator.#unexpected(node);
        }
      }
    };

    walk(rootBlock, 0);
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
   * made or called (see `ClassExec`).
   *
   * @param {FlanFunction} ctor The constructor.
   * @param {Readonly<Set<string>>} names The instance variables' names.
   * @returns {?{ inits: ReadonlyArray<*>, post: ReadonlyArray<*>,
   *   pass: boolean, call: * }} The parts, or `null`.
   */
  static #simpleConstructorElseNull(ctor, names) {
    const params = ctor.params;
    const pass   = (params.length === 2) && (params[0].paramKind === 'rest')
      && (params[1].paramKind === 'keywordRest')
      && !names.has(params[0].name) && !names.has(params[1].name);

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
          ? Translator.#isPassCall(st, params[0].name, params[1].name)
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
   * Indicates whether a node is the call `super()` with no arguments.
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
   * Indicates whether a node is the call `super(...<args>, ...: <keywords>)`.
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
   * constant values, to a list.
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
        exec:   new LiteralExec(entry, span),
        opt:    false,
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
   * @returns {?string} The keyword, or `null`.
   */
  static #keywordOf(node) {
    return ((node.kind === 'literal') && (node.value.typeName === 'symbol'))
      ? /** @type {FabricSymbol} */ (node.value).string
      : null;
  }

  /**
   * Gets the operand of an optional argument or element, as the parser
   * desugars one.
   *
   * @param {Block} block The block.
   * @returns {?FlanExpression} The operand, or `null`.
   */
  static #optOperandOf(block) {
    const { result, vars } = block;

    if ((block.breaker !== null) || (block.funcs.length !== 0)
        || (block.statements.length !== 0) || (vars.length !== 1)
        || (result === null) || (result.kind !== 'if')) {
      return null;
    }

    const def     = vars[0];
    const name    = def.name;
    const isRef   = (/** @type {FlanExpression} */ n) =>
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
   * one of its imports binds.
   *
   * @param {Program} program The program.
   * @param {string} name The name.
   * @param {?string} path The path the program's nodes inherit, or `null`.
   * @returns {?FlanSpan} The span, or `null`.
   */
  static #useSpanOf(program, name, path) {
    const use = FreeVariables.occurrencesOf(program.body)
      .find((v) => v.name === name);

    return (use === undefined) ? null : Translator.#spanOf(use, path);
  }

  /**
   * Gets a node's span with its path filled in.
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

  static {
    Object.freeze(this);
  }
}
