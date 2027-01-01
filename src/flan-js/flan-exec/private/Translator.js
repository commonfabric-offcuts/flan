import { SystemIotas } from '@this/data-model';
import { FlanInternalError, FlanRuntimeError } from '@this/error';
import {
  Block, BreakPaths, Call, Class, ClassRefs, FlanAst, FreeVariables,
  Function as FunctionNode, Intrinsics, TailBreaks, UniversalPrelude, VarId,
  VarRef
} from '@this/flan-ast';
import { IdentifierUtil } from '@this/text-syntax';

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
import { GuardCheckExec } from '#p/GuardCheckExec';
import { IfExec } from '#p/IfExec';
import { IotaPlan } from '#p/IotaPlan';
import { IsVoidExec } from '#p/IsVoidExec';
import { KeywordListExec } from '#p/KeywordListExec';
import { LexicalScope } from '#p/LexicalScope';
import { LiteralExec } from '#p/LiteralExec';
import { LocalBreakExec } from '#p/LocalBreakExec';
import { LocatedExec } from '#p/LocatedExec';
import { LoggedVarSetExec } from '#p/LoggedVarSetExec';
import { LoopExec } from '#p/LoopExec';
import { MemberGuardExec } from '#p/MemberGuardExec';
import { MessageExec } from '#p/MessageExec';
import { SendExec } from '#p/SendExec';
import { SuperConstructExec } from '#p/SuperConstructExec';
import { SuperTargetExec } from '#p/SuperTargetExec';
import { ThrowExec } from '#p/ThrowExec';
import { TryExec } from '#p/TryExec';
import { Unassigned } from '#p/Unassigned';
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
/** @typedef {import('@this/flan-ast').ClassVar} ClassVar */
/** @typedef {import('@this/flan-ast').StaticRef} StaticRef */
/** @typedef {import('@this/flan-ast').Super} Super */
/** @typedef {import('@this/flan-ast').SuperConstruct} SuperConstruct */
/** @typedef {import('@this/flan-ast').GuardCheck} GuardCheck */
/** @typedef {import('@this/flan-ast').If} If */
/** @typedef {Parameters<typeof FlanAst.nearestSpansOf>[0]} FlanNode */
/** @typedef {import('@this/flan-ast').Import} Import */
/** @typedef {import('@this/flan-ast').Program} Program */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').IsVoid} IsVoid */
/** @typedef {import('@this/flan-ast').Throw} Throw */
/** @typedef {import('@this/flan-ast').Try} Try */
/** @typedef {import('@this/flan-ast').VarDef} VarDef */
/** @typedef {import('@this/flan-ast').VarSet} VarSet */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */
/** @typedef {import('#p/ArgListExec').ArgPiece} ArgPiece */
/** @typedef {import('#p/BlockExec').BlockStatementExec} BlockStatementExec */
/** @typedef {import('#p/ClassExec').SimpleConstructor} SimpleConstructor */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/FunctionExec').KeywordArgSpec} KeywordArgSpec */
/** @typedef {import('#p/KeywordListExec').KeywordPiece} KeywordPiece */
/** @typedef {import('#p/UndoLog').UndoLog} UndoLog */
/** @typedef {import('#x/ImportSources').ImportSources} ImportSources */
/**
 * @typedef {Literal|VarRef|Call|Message|VoidWrangler|Intrinsics|Block|If
 *   |Loop|FlanFunction|Class|IsVoid|GuardCheck|Try|Throw|Super
 *   |SuperConstruct|StaticRef} FlanExpression
 * An expression node.
 */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Loop} Loop */
/** @typedef {FlanExpression|VarSet} FlanStatement */
/**
 * @typedef {{
 *   exec: ExpressionExec,
 *   frameSize: number,
 *   externalIds: ReadonlyArray<import('@this/flan-ast').Id>
 * }} TranslatedRoot
 * A translated root expression or program, with the local slot count and
 * external variable names needed to construct its root `ExecFrame`.
 */
/**
 * @typedef {{
 *   name: string,
 *   kind: 'const'|'let'|'let?'|'function'|'class',
 *   slot: number
 * }} ExportedReplDef
 * A top-level definition of a REPL entry, with its slot in the root frame's
 * `locals` array so `ReplSession` can commit it after evaluation succeeds.
 */
/**
 * @typedef {{
 *   exec: ExpressionExec,
 *   frameSize: number,
 *   externalIds: ReadonlyArray<import('@this/flan-ast').Id>,
 *   exportedDefs: ReadonlyArray<ExportedReplDef>,
 *   importBindings: ReadonlyArray<[string, BaseFabricValue]>
 * }} TranslatedReplRoot
 * A translated REPL entry, with its root frame layout, top-level definitions
 * to export into the session environment, and resolved import bindings.
 */
/**
 * @typedef {{
 *   body: ExpressionExec,
 *   emitSlot: number,
 *   itemSlot: number,
 *   frameSize: number,
 *   externalIds: ReadonlyArray<import('@this/flan-ast').Id>
 * }} TranslatedTopLevel
 * A translated top-level program, with its root frame layout and the local
 * slots for its emit function and optional item argument.
 */

/**
 * The translation of a parsed program or expression (an AST, whose nodes are
 * data and do nothing) into the internal objects which evaluate it: one for
 * each node, of a class for that node's kind (`CallExec` for a `Call`, and so
 * on), with every variable reference and assignment statically resolved to an
 * integer slot in a flat `ExecFrame` (`locals` or `captures`) and every
 * closure given a flat capture descriptor table.
 *
 * Translation depends on the AST and on three options of evaluation, which
 * an instance holds: the intrinsics, which every `Intrinsics` node becomes
 * (bound once, here, never looked up); the import sources, which each of
 * a program's imports is bound from as a compile-time constant in the root
 * `LexicalScope`; and the plan of the `iota`s of what the code makes. The same
 * translation serves any number of evaluations, in any environments.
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
   * @type {?UndoLog} Optional per-session undo log for REPL entries; when
   * non-null, block assignments wrap `VarSetExec` in `LoggedVarSetExec`.
   * Always `null` for ordinary programs.
   */
  #undoLog;

  /** @type {IotaPlan} Which `iota`s the objects the code makes get. */
  #iotaPlan;

  /**
   * @type {WeakMap<VarSet, string>} The assignments of classes' instance and
   * static variables (in their constructors and static constructors), each
   * with what its value is for, noted as each class is translated, whose
   * errors say so.
   */
  #memberSets = new WeakMap();

  /**
   * @type {?FlanSpan} The span of the constructor being translated, or `null`
   * for none: the span of a call of `super()` which the parser wrote in it,
   * which has none of its own.
   */
  #constructorSpan = null;

  /**
   * @type {?FlanNode} The root of the tree being translated, or `null` before
   * there is one.
   */
  #root = null;

  /**
   * @type {?ReadonlyMap<object, ?FlanSpan>} The span which locates each node of
   * the tree (see `FlanAst.nearestSpansOf()`), or `null` until a node with none
   * of its own needs one, as none does in what a parse gives.
   */
  #nearestSpans = null;

  /**
   * @type {WeakMap<VarSet, { guard: VarRef, varSpan: ?FlanSpan }>}
   * Initializer assignments of guarded `const` instance variables in a
   * `SimpleConstructor`, each with the member's guard reference and span.
   */
  #simpleMemberGuards = new WeakMap();

  /**
   * @type {WeakMap<VarSet, { slot: number, guardSpan: ?FlanSpan }>}
   * Assignments in a constructor body or static block targeting a guarded
   * `const` member whose guard was pre-evaluated into a hidden local slot of
   * the constructor's frame.
   */
  #memberGuardSlots = new WeakMap();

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
   * @type {?((problem: FlanRuntimeError) => void)} Function which is called
   * with each problem found, or `null` to throw the first.
   */
  #onProblem;

  /**
   * @type {WeakSet<VarRef>} The guards which are noted as problems, as some
   * code is translated more than once.
   */
  #badGuards = new WeakSet();

  /**
   * Constructs an instance.
   *
   * @param {ImportSources} sources The import resolution, which gives the
   *   intrinsics, too.
   * @param {?UndoLog} [undoLog] Optional REPL checkpoint undo log, or `null`
   *   (the default) for ordinary programs.
   * @param {IotaPlan} [iotaPlan] Which `iota`s the objects the code makes get
   *   (`IotaPlan.PROGRAM` by default).
   * @param {?((problem: FlanRuntimeError) => void)} [onProblem] Function to
   *   call with each problem found (an import of what is not there, or a guard
   *   which is a `let` variable), or `null` (the default) to throw the first.
   *   It is for finding all of them: if there is any, the translation is of no
   *   use.
   */
  constructor(sources, undoLog = null, iotaPlan = IotaPlan.PROGRAM,
      onProblem = null) {
    this.#intrinsics = sources.intrinsics;
    this.#standard   = this.#intrinsics.isStandard;
    this.#sources    = sources;
    this.#undoLog    = undoLog;
    this.#iotaPlan   = iotaPlan;
    this.#onProblem  = onProblem;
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
    this.#setRoot(node);

    if (node.kind === 'literal') {
      return {
        exec:          new LiteralExec(
          /** @type {Literal} */ (node).value, Translator.#spanOf(node, path)),
        frameSize:     0,
        externalIds: ExecFrame.EMPTY
      };
    }

    const scope = new LexicalScope();
    const exec  = this.#translateExpression(node, path, scope);

    return {
      exec,
      frameSize:     scope.frameSize,
      externalIds: scope.externalIds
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
    this.#setRoot(program);

    const span     = Translator.#spanOf(program, null);
    const path     = span?.path ?? null;
    const bindings = this.importBindingsOf(program);
    const scope    = new LexicalScope();

    for (const [name, value] of bindings) {
      scope.declareConstant(name, value);
    }

    const exec = Translator.#located(
      this.#translateExpression(program.body, path, scope), span);

    return {
      exec,
      frameSize:     scope.frameSize,
      externalIds: scope.externalIds
    };
  }

  /**
   * Translates a parsed REPL entry: resolves its imports as compile-time
   * constants, marks external `let` names in the root `LexicalScope` so guard
   * references to them fail with `MutableGuard`, boxes every top-level `let`
   * in a `Cell` (or `GuardedCell`), keeps top-level slots distinct across the
   * entry's synthesized top-level blocks, and returns the list of top-level
   * definitions to commit to the session environment after evaluation.
   *
   * @param {Program} program The parsed entry.
   * @param {Readonly<Set<Block>>} topBlocks The entry's synthesized top-level
   *   `Block` nodes (from `FlanParser.parseReplEntry()`), empty when the body
   *   is a single expression.
   * @param {ReadonlyMap<string, { opt: boolean, guarded: boolean }>}
   *   externalLets External names bound as mutable `let` cells in the session
   *   environment.
   * @returns {TranslatedReplRoot} The translated entry and metadata.
   * @throws {FlanRuntimeError} Thrown if an import source or name is missing,
   *   or if a guard references a `let` variable.
   */
  translateReplProgram(program, topBlocks, externalLets) {
    this.#setRoot(program);

    const span     = Translator.#spanOf(program, null);
    const path     = span?.path ?? null;
    const bindings = this.importBindingsOf(program);
    const scope    = new LexicalScope(null, null, false, externalLets);

    for (const [name, value] of bindings) {
      scope.declareConstant(name, value);
    }

    /** @type {Array<ExportedReplDef>} */
    const exportedDefs = [];
    const body         = ((program.body.kind === 'block')
        && topBlocks.has(/** @type {Block} */ (program.body)))
      ? this.#translateReplBlock(
        /** @type {Block} */ (program.body), path, scope, topBlocks,
        exportedDefs)
      : this.#translateExpression(program.body, path, scope);

    return {
      exec:           Translator.#located(body, span),
      frameSize:      scope.frameSize,
      externalIds:  scope.externalIds,
      exportedDefs:   Object.freeze(exportedDefs),
      importBindings: Object.freeze(bindings)
    };
  }

  /**
   * Translates a top-level program (whose body is a `Function` of the emit
   * function and an optional item): binds its imports as root constants and
   * allocates local slots for `emit` and the optional item argument.
   *
   * @param {Program} program The program.
   * @param {FlanFunction} func Its body function (already validated).
   * @returns {TranslatedTopLevel} The translated body and root frame layout.
   * @throws {FlanRuntimeError} Thrown if a source is not one of the import
   *   sources, or does not bind a key.
   */
  translateTopLevelProgram(program, func) {
    this.#setRoot(program);

    const path     = func.span?.path ?? program.span?.path ?? null;
    const bindings = this.importBindingsOf(program);
    const scope    = new LexicalScope();

    for (const [name, value] of bindings) {
      scope.declareConstant(name, value);
    }

    const argDecls = func.args;
    const saved    = scope.enterBlock();
    const emitSlot = scope.declareLocal(FunctionNode.EMIT_NAME);
    const itemName = (argDecls.length === 2) ? argDecls[1].id : null;
    const itemSlot = (itemName !== null) ? scope.declareLocal(itemName) : -1;
    const body     = Translator.#located(
      this.#translateExpression(func.expr, path, scope),
      Translator.#spanOf(func, path) ?? Translator.#spanOf(program, null));

    scope.leaveBlock(saved);

    return {
      body,
      emitSlot,
      itemSlot,
      frameSize:     scope.frameSize,
      externalIds: scope.externalIds
    };
  }

  /**
   * Finds the bindings of a program's imports: each name each binds, with
   * the value its source binds its key to, found here, once; and, first, if
   * the program's body uses it, the universal prelude's `intrinsics`, which is
   * not an import, bound to the intrinsics of this translation (a vat's own, in
   * a vat; see `UniversalPrelude`).
   *
   * @param {Program} program The program.
   * @returns {Array<[string, BaseFabricValue]>} The bindings, in order, of
   *   those which are there.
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

    /** @type {?((name: string) => ?FlanSpan)} */
    let useSpanOf = null;

    for (const node of program.imports) {
      const span   = Translator.#spanOf(node, path) ?? program.span;
      const { namespace, source } = node;
      const record = this.#sources.recordElseNull(source);

      if (record === null) {
        this.#note(FlanRuntimeError.withSpan(
          FlanRuntimeError.importNoSource(source), span));
        continue;
      }

      for (const { key, id: name } of node.bindings) {
        const value = record.getElseNull(key);

        if (value !== null) {
          result.push([name, value]);
        } else if (namespace === null) {
          this.#note(Translator.noNameError(node, key, span));
        } else {
          useSpanOf ??= Translator.useSpanGetterOf(program);

          this.#note(
            Translator.noNameError(node, key, useSpanOf(name) ?? span));
        }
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
        if (node.breakerId !== null) {
          return this.#translateBreaker(node, span, inner, scope);
        }

        const saved  = scope.enterBlock();
        const vars   = this.#translateVars(node.vars, inner, scope);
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
        // A literal message is translated as what it is, and not as a `Message`
        // node, as which the checks take it (see `Call.staticMessage`).
        if (node.message.kind !== 'message') {
          return this.#translateApplication(node, span, inner, scope);
        }

        const target = this.#breakTargets.get(node);

        const message      = /** @type {Message} */ (node.message);
        const { keywords } = message;
        const messagePath  = message.span?.path ?? inner;

        if (target !== undefined) {
          // A call of a block's breaker which gives a breaking value (see
          // `BreakPaths`).
          return new LocalBreakExec(
            (message.args.length === 0)
              ? null
              : this.#translateFused(message.args[0], messagePath, scope),
            span, target);
        }

        // A parse gives a call's message no span, so an error can't be located
        // at it.
        const partOf = (/** @type {FlanExpression} */ part) =>
          ((message.span === null)
            ? this.#translateExpression(part, inner, scope)
            : this.#translateFused(part, messagePath, scope));

        return new CallExec(
          this.#translateExpression(node.target, inner, scope), message.name,
          message.args.map(partOf),
          span,
          (keywords === null)
            ? null
            : keywords.map((k, i) => ((i % 2) === 0)
              ? /** @type {string} */ (k)
              : partOf(/** @type {*} */ (k))),
          this.#iotaPlan.isOutermostCall(node));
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

      case 'guardCheck': {
        return this.#translateGuardCheck(node, span, inner, scope);
      }

      case 'if': {
        return new IfExec(
          this.#translateExpression(node.test, inner, scope),
          this.#translateExpression(node.then, inner, scope),
          (node.else === null)
            ? null
            : this.#translateExpression(node.else, inner, scope),
          span, Translator.#spanOf(node.test, inner));
      }

      case 'intrinsics': {
        // The intrinsics object itself, as a value: an `Intrinsics` node
        // never reads a frame slot.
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

        return new TryExec(bodyExec, catchSlot, handler, finallyExec,
          span ?? this.#nearestSpanOf(node),
          this.#checksFinally(node));
      }

      case 'staticRef': {
        // A class's private static state: the static variable's value, or
        // the static helper function, of the part of a class which is the
        // referenced class's (see `ClassStateExec`).
        const standsIn = this.#staticRefs.get(node) ?? 'nested';
        const thisRef  = (standsIn === 'nested')
          ? null
          : scope.resolve(LexicalScope.SELF);

        return new ClassStateExec(
          this.#translateExpression(node.target, inner, scope), node.name,
          standsIn, thisRef, span);
      }

      case 'super': {
        // Only the target of a call (see `ClassChecks`), whose receiver is
        // `this` seen through the superclass.
        return new SuperTargetExec(scope.resolve(LexicalScope.SELF),
          scope.resolve(LexicalScope.SUPERCLASS), span);
      }

      case 'superConstruct': {
        return this.#translateSuperConstruct(node, span, inner, scope);
      }

      case 'varRef': {
        const slotRef = scope.resolve(node.id);

        if (slotRef.kind === 'constant') {
          return new LiteralExec(
            /** @type {BaseFabricValue} */ (slotRef.value), span);
        }

        const exec = new VarRefExec(node, slotRef, span);

        if (slotRef.promotables !== null) {
          slotRef.promotables.push(exec);
        }

        return exec;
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
   *   that lazily binds its own name (`node.ownId`), if it has one and it is
   *   referenced.
   * @param {?{ vars: ReadonlyArray<ClassVar>,
   *   ctorArgSpans: ?ReadonlyMap<string, ?FlanSpan>,
   *   path: ?string,
   *   staticGuardsSlot?: number,
   *   staticMemberGuardRefs?: ReadonlyArray<{ ref: VarRef,
   *     path: ?string }> }} [memberInit] For an instance or static constructor
   *   with guarded members (or static-member-scoped method/helper guards), the
   *   metadata for text-order guard evaluation and checking.
   * @param {?{ classScope: LexicalScope,
   *   staticScope: ?LexicalScope,
   *   staticMemberNames: ?Readonly<Set<string>> }} [guardEnv] When translating
   *   a class constructor, method, or helper function, the scopes in which
   *   argument and result guards resolve (outer/run guards in `classScope`,
   *   static-member guards in `staticScope`). When `null`, guards resolve in
   *   `outerScope`.
   * @param {boolean} [isMember] Whether it is a class's constructor, method,
   *   static method, or static constructor, which no program can reach as a
   *   function (`false` by default).
   * @param {boolean} [isConstructor] Whether it is a class's constructor or
   *   static constructor (`false` by default). As these give no value, their
   *   `resultOpt` makes no difference.
   * @returns {FunctionExec} The translation.
   */
  #translateFunction(node, path, outerScope, bindSelf, memberInit = null,
      guardEnv = null, isMember = false, isConstructor = false) {
    const span    = Translator.#spanOf(node, path);
    const inner   = span?.path ?? path;
    const fnScope = new LexicalScope(
      outerScope,
      bindSelf ? node.ownId : null);

    const resolveFnGuard = (/** @type {VarRef} */ varRef,
        /** @type {{ span: ?FlanSpan }} */ holder) => {
      const around    = Translator.#spanOf(holder, inner);
      const guardPath = around?.path ?? inner;

      if ((guardEnv !== null) && (guardEnv.staticMemberNames !== null)
          && guardEnv.staticMemberNames.has(
            /** @type {string} */ (varRef.id))) {
        return {
          guard:       this.#translateGuardRef(varRef, guardPath,
            /** @type {LexicalScope} */ (guardEnv.staticScope), false, around),
          deferStatic: true
        };
      }

      const targetScope = (guardEnv === null)
        ? outerScope
        : guardEnv.classScope;

      return {
        guard:       this.#translateGuardRef(varRef, guardPath, targetScope,
          false, around),
        deferStatic: false
      };
    };

    let requiredCount        = 0;
    /** @type {Array<number>} */
    const requiredSlotsList  = [];
    let optCount             = 0;
    /** @type {Array<number>} */
    const optSlotsList       = [];
    let contiguousPositional = true;
    let hasRest              = false;
    let restSlot             = -1;
    /** @type {Array<KeywordArgSpec>} */
    const keywords           = [];
    let hasKeywordRest       = false;
    let keywordRestSlot      = -1;
    /** @type {Array<import('#p/FunctionExec').ArgGuardCheck>} */
    const argChecks          = [];

    for (const a of node.args) {
      let slot = -1;

      if (a.id !== null) {
        slot = fnScope.declareLocal(a.id);
      } else if (a.guard !== null) {
        slot = fnScope.allocateAnonymousSlot();
      }

      if (a.guard !== null) {
        const resolved = resolveFnGuard(a.guard, a);

        argChecks.push(resolved.deferStatic
          ? { slot, guard: resolved.guard, deferStatic: true }
          : { slot, guard: resolved.guard });
      }

      switch (a.argKind) {
        case 'required': {
          if (slot !== requiredCount) {
            contiguousPositional = false;
          }

          requiredCount++;
          requiredSlotsList.push(slot);
          break;
        }

        case 'opt': {
          if (slot !== (requiredCount + optCount)) {
            contiguousPositional = false;
          }

          optCount++;
          optSlotsList.push(slot);
          break;
        }

        case 'rest': {
          hasRest  = true;
          restSlot = slot;
          break;
        }

        case 'keyword':
        case 'optKeyword': {
          keywords.push({
            key: /** @type {string} */ (a.key),
            slot,
            opt: (a.argKind === 'optKeyword')
          });
          break;
        }

        case 'keywordRest': {
          hasKeywordRest  = true;
          keywordRestSlot = slot;
          break;
        }
      }
    }

    let resultGuard       = null;
    let resultDeferStatic = false;

    if (node.resultGuardRef !== null) {
      // Its span is its own or its `OptionalGuard`'s, and no other's: a check
      // of a result by a guard with neither is located at the function's body.
      const resolved = resolveFnGuard(node.resultGuardRef,
        /** @type {{ span: ?FlanSpan }} */ (node.resultGuard));

      resultGuard       = resolved.guard;
      resultDeferStatic = resolved.deferStatic;
    }

    // Where the result must be a value, that applies to what the body gives,
    // and not to a `return`, which leaves the block around the body.
    const resultOpt = node.resultOpt || isConstructor;
    const isLeft    = !resultOpt && (resultGuard === null)
      && Translator.#isReturnBlock(node.expr);
    let   expr;

    if (memberInit !== null) {
      expr = this.#translateMemberConstructorBody(
        node.expr, inner, fnScope, memberInit);
    } else if (isLeft) {
      const exprSpan = Translator.#spanOf(node.expr, inner);

      expr = this.#translateBreaker(/** @type {Block} */ (node.expr), exprSpan,
        exprSpan?.path ?? inner, fnScope, true);
    } else {
      expr = this.#translateExpression(node.expr, inner, fnScope);
    }

    return new FunctionExec(
      node.shownName,
      {
        requiredCount,
        requiredSlots: contiguousPositional ? null : requiredSlotsList,
        optCount,
        optSlots:      contiguousPositional ? null : optSlotsList,
        hasRest,
        restSlot,
        keywords,
        hasKeywordRest,
        keywordRestSlot
      },
      fnScope.frameSize,
      fnScope.captureSpecs,
      expr,
      span ?? this.#nearestSpanOf(node),
      fnScope.selfCaptureSlot,
      resultOpt || isLeft,
      (argChecks.length === 0) ? null : argChecks,
      resultGuard,
      resultDeferStatic,
      node.resultGuard?.kind === 'optionalGuard',
      isMember
        ? SystemIotas.INTERNAL
        : this.#iotaPlan.functionMakerElseNull(node));
  }

  /**
   * Gets the arguments of a call given as one array (a message made at run
   * time) as a list to evaluate directly (see {@link ArgListExec}).
   *
   * @param {FlanExpression} node The arguments' expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {?ArgListExec} The arguments, or `null`.
   */
  #argListOf(node, path, scope) {
    /** @type {Array<ArgPiece>} */
    const pieces = [];

    if (!this.#standard || !this.#addArgPieces(node, path, scope, pieces)) {
      return null;
    }

    return new ArgListExec(pieces, this.#fusedSpanOf(node, path));
  }

  /**
   * Adds the pieces of the arguments an expression of the shape
   * {@link #argListOf} takes makes, in evaluation order, to a list.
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
          // With a hole, as the spread of a literal array is.
          pieces.push({
            exec:   new LiteralExec(array, span),
            kind:   'spread',
            method: null,
            span
          });

          return true;
        }

        const items = array.items();

        while (items.next()) {
          pieces.push({
            exec:   new LiteralExec(
              /** @type {BaseFabricValue} */ (items.element), span),
            kind:   'one',
            method: null,
            span
          });
        }

        return true;
      }

      case 'block': {
        const def = Translator.#optVarDefOf(node);

        if (def === null) {
          return false;
        }

        pieces.push({
          exec:   this.#translateFused(
            def.expr, def.span?.path ?? inner, scope),
          kind:   'opt',
          method: null,
          span
        });

        return true;
      }

      case 'call': {
        if (Translator.#isArrayConversion(node)) {
          pieces.push({
            exec:   this.#translateFused(node, path, scope),
            kind:   'spread',
            method: null,
            span
          });

          return true;
        }

        const { target, name } = node;
        const args              = Translator.#writtenArgsOf(node);

        if ((args === null) || (node.keywords !== null)) {
          return false;
        } else if ((target.kind === 'intrinsics') && (name === 'array')) {
          for (const arg of args) {
            pieces.push({
              exec:   this.#translateFused(
                arg, node.message.span?.path ?? inner, scope),
              kind:   'one',
              method: name,
              span
            });
          }

          return true;
        }

        // Each argument of `concat` is an array of its own: a literal, a call
        // of `array`, an optional argument's block, or a spread's conversion.
        return (name === 'concat') && (target.kind === 'literal')
          && this.#addArgPieces(target, inner, scope, pieces)
          && args.every((arg) =>
            ((arg.kind !== 'call') || (arg.target.kind === 'intrinsics'))
              && this.#addArgPieces(arg, inner, scope, pieces));
      }

      default: {
        return false;
      }
    }
  }

  /**
   * Gets the keyword arguments of a call given as one record (a message made at
   * run time) as a list to evaluate directly (see {@link KeywordListExec}).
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
      ? new KeywordListExec(pieces, this.#fusedSpanOf(node, path))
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
        const args              = Translator.#writtenArgsOf(node);

        if (args === null) {
          return this.#addOptKeywordPiece(node, inner, scope, pieces);
        } else if (node.keywords !== null) {
          return false;
        } else if ((name === 'overlay') && (target.kind === 'literal')) {
          return this.#addKeywordPieces(target, inner, scope, pieces)
            && args.every((arg) =>
              this.#addKeywordPieces(arg, inner, scope, pieces));
        } else if ((target.kind !== 'intrinsics') || (name !== 'record')
            || ((args.length % 2) !== 0)) {
          return false;
        }

        for (let i = 0; i < args.length; i += 2) {
          const key = Translator.#keywordOf(args[i]);

          if (key === null) {
            return false;
          }

          pieces.push({
            key,
            exec:   this.#translateFused(
              args[i + 1], node.message.span?.path ?? inner, scope),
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
        || (args.length !== 2) || (args[0].kind !== 'one')
        || (args[1].kind !== 'opt')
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
   * Gets the parts of a message made at run time by the call of the intrinsics
   * object's method `message` with a literal name, if that is what the node is,
   * and the intrinsics are the standard set.
   *
   * @param {FlanExpression} node The message's node.
   * @returns {?{ name: string, args: FlanExpression,
   *   keywords: ?FlanExpression }} The parts, or `null`.
   */
  #messagePartsOf(node) {
    if (!this.#standard || (node.kind !== 'call')
        || (node.target.kind !== 'intrinsics')
        || (node.message.kind !== 'message')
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
      const messagePath        = message.span?.path ?? path;

      return new ApplyExec(target, parts.name,
        this.#argListOf(args, messagePath, scope)
          ?? this.#translateFused(args, messagePath, scope),
        span,
        (keywords === null)
          ? null
          : (this.#keywordListOf(keywords, messagePath, scope)
            ?? this.#translateFused(keywords, messagePath, scope)),
        this.#iotaPlan.isOutermostCall(node));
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
      this.#translateExpression(message, path, scope), span,
      this.#iotaPlan.isOutermostCall(node));
  }

  /**
   * Translates a class, a statement or an expression.
   *
   * @param {Class} node The class.
   * @param {?string} outerPath The path its span inherits, or `null`.
   * @param {LexicalScope} outerScope The enclosing lexical scope.
   * @param {boolean} isExpression Whether this is a class expression (which
   *   lazily binds its own name in its array of captures) rather than a
   *   statement in a `FuncsExec` run.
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
    const names = new Set(node.instanceVars.map((v) => v.id));
    const ctor  = node.instanceConstructor;

    const ctorSpan        = Translator.#spanOf(ctor, path);
    const instanceGuarded = new Map();

    for (const v of node.instanceVars) {
      if (v.guard !== null) {
        instanceGuarded.set(v.id,
          { guard: v.guard, varSpan: Translator.#spanOf(v, path) });
      }
    }

    const simple = Translator.#simpleConstructorElseNull(ctor, names,
      instanceGuarded);
    const ctorArgSpans = new Map();

    for (const a of ctor.args) {
      if (a.id !== null) {
        ctorArgSpans.set(a.id, Translator.#spanOf(a, path));
      }
    }

    this.#noteMemberSets(ctor.expr, names, Translator.#INSTANCE_USE);
    this.#noteMemberSets(node.staticConstructor.expr,
      new Set(node.staticVars.map((v) => v.id)), Translator.#STATIC_USE);
    // The names each part of its code refers to.
    const parts = ClassRefs.partsOf(node, null).map(
      ({ part, isStatic }) =>
        ({ part, isStatic, ...FreeVariables.usesOf(part) }));
    // Whether its objects' code makes class-side references (`class.<name>`).
    const usesClass = parts.some(({ isStatic, names: refs }) =>
      !isStatic && refs.includes(Class.CLASS_NAME));
    // Whether its code refers to `super`.
    const usesSuper = parts.some(({ part, usesSuper: partUses }) =>
      ((simple !== null) && (part === ctor))
        ? [...simple.inits, ...simple.post].some((st) =>
          FreeVariables.usesOf(st.expr).usesSuper)
        : partUses);

    // The superclass expression, evaluated in the enclosing scope (for a
    // class statement, the `FuncsExec` run's block scope).
    const superclass = this.#translateExpression(
      /** @type {*} */ (node.superclass), path, outerScope);

    // Outer capture boundary for the class; a class expression lazily binds
    // its own name here if referenced.
    const classScope = new LexicalScope(outerScope,
      isExpression ? node.id : null);

    // Instance level scope shares the array of captures of `classScope`.
    const instanceScope     = new LexicalScope(classScope, null, true);
    const instanceThisSlot  = instanceScope.declareSelf(Class.THIS_NAME);
    const instanceClassSlot = usesClass
      ? instanceScope.declareLocal(Class.CLASS_NAME)
      : -1;
    const instanceSuperSlot = usesSuper
      ? instanceScope.declareLocal(LexicalScope.SUPERCLASS)
      : -1;
    const vars = node.instanceVars.map((v) => {
      const guardedLet = Boolean(v.mutable && (v.guard !== null));

      return {
        name:        v.id,
        slot:        instanceScope.declareLocal(v.id, {
          cell:    true,
          mutable: true,
          isLet:   Boolean(v.mutable),
          opt:     guardedLet ? Boolean(v.opt) : true,
          guarded: guardedLet
        }),
        opt:         v.opt ?? false,
        memberClass: v.memberClass ?? false,
        guarded:     guardedLet,
        unassigned:  Unassigned.of(false, v.memberClass ?? false)
      };
    });

    // Run `#translateGuardRef` up front solely for its preparation-time
    // `MutableGuard` check (e.g., if the class is never instantiated or its
    // constructor throws unconditionally); the return value is discarded.
    for (const v of node.instanceVars) {
      if (v.guard !== null) {
        this.#translateGuardRef(v.guard, path, instanceScope, false);
      }
    }
    const instanceGuardEnv = {
      classScope, staticScope: null, staticMemberNames: null
    };
    const helpers = this.#translateFuncs(node.instanceFuncs, span, path,
      instanceScope, instanceGuardEnv);

    let construct = null;
    /** @type {?SimpleConstructor} */
    let simpleExec = null;

    if (simple !== null) {
      if (instanceGuarded.size !== 0) {
        for (const st of simple.inits) {
          const guarded = instanceGuarded.get(st.id);

          if (guarded !== undefined) {
            this.#simpleMemberGuards.set(st, guarded);
          }
        }
      }

      const pathOf = (/** @type {object} */ st) =>
        simple.paths.get(st) ?? path;
      // The blocks they are in are not there to locate an error of one.
      const setsOf = (/** @type {ReadonlyArray<VarSet>} */ list) =>
        list.map((st) => this.#translateVarSet(
          st, pathOf(st), instanceScope, true));

      const superSpan =
        Translator.#spanOf(simple.call, pathOf(simple.call)) ?? ctorSpan;

      simpleExec = {
        inits:     setsOf(simple.inits),
        post:      setsOf(simple.post),
        quiet:     [...simple.inits, ...simple.post].every((st) =>
          (st.expr.kind === 'literal') && !instanceGuarded.has(st.id)),
        pass:      simple.pass,
        span:      ctorSpan ?? this.#nearestSpanOf(ctor),
        superSpan,
        callSpan:  superSpan ?? this.#nearestSpanOf(simple.call)
      };
    } else {
      const memberInit = (instanceGuarded.size === 0)
        ? null
        : { vars: node.instanceVars, ctorArgSpans, path };

      const outerSpan = this.#constructorSpan;

      this.#constructorSpan = ctorSpan;
      construct = this.#translateFunction(ctor, path, instanceScope, false,
        memberInit, instanceGuardEnv, true, true);
      this.#constructorSpan = outerSpan;
    }

    const methods = node.instanceMethods.map((m) =>
      this.#translateFunction(m, path, instanceScope, false, null,
        instanceGuardEnv, true));

    let statics = null;

    if (node.hasStatics) {
      const staticScope     = new LexicalScope(classScope, null, true);
      const staticThisSlot  = staticScope.declareSelf(Class.THIS_NAME);
      const staticSuperSlot = usesSuper
        ? staticScope.declareLocal(LexicalScope.SUPERCLASS)
        : -1;
      const staticVars = node.staticVars.map((v) => {
        const guardedLet = Boolean(v.mutable && (v.guard !== null));

        return {
          name:        v.id,
          slot:        staticScope.declareLocal(v.id, {
            cell:    true,
            mutable: true,
            isLet:   Boolean(v.mutable),
            opt:     guardedLet ? Boolean(v.opt) : true,
            guarded: guardedLet
          }),
          opt:         v.opt ?? false,
          memberClass: v.memberClass ?? false,
          guarded:     guardedLet,
          unassigned:  Unassigned.of(true, v.memberClass ?? false)
        };
      });

      // Run `#translateGuardRef` up front solely for its preparation-time
      // `MutableGuard` check; the return value is discarded.
      for (const v of node.staticVars) {
        if (v.guard !== null) {
          this.#translateGuardRef(v.guard, path, staticScope, false);
        }
      }

      const staticMemberNames = new Set(
        node.staticVars.map((v) => v.id));
      const staticGuardEnv = {
        classScope, staticScope, staticMemberNames
      };
      const staticHelpers = this.#translateFuncs(node.staticFuncs, span, path,
        staticScope, staticGuardEnv);
      const staticMethods = node.staticMethods.map((m) =>
        this.#translateFunction(m, path, staticScope, false, null,
          staticGuardEnv, true));

      /** @type {Array<{ ref: VarRef, path: ?string }>} */
      const staticMemberGuardRefs = [];

      for (const list of [node.staticMethods, node.staticFuncs]) {
        for (const fn of list) {
          const fnPath = Translator.#spanOf(fn, path)?.path ?? path;

          for (const a of fn.args) {
            if ((a.guard !== null)
                && staticMemberNames.has(/** @type {string} */ (a.guard.id))) {
              staticMemberGuardRefs.push({ ref: a.guard, path: fnPath });
            }
          }

          if ((fn.resultGuardRef !== null)
              && staticMemberNames.has(
                /** @type {string} */ (fn.resultGuardRef.id))) {
            staticMemberGuardRefs.push({
              ref:  fn.resultGuardRef,
              path: Translator.#resultGuardPathOf(fn, fnPath)
            });
          }
        }
      }

      const emptyStaticCtor  = Class.isEmptyFunction(node.staticConstructor);
      const staticGuardsSlot = (!emptyStaticCtor
          && (staticMemberGuardRefs.length !== 0))
        ? staticScope.allocateAnonymousSlot()
        : -1;
      const staticHasGuarded = node.staticVars.some((v) => (v.guard !== null));
      const staticInit       = (staticHasGuarded
          || (staticGuardsSlot >= 0))
        ? {
          vars:                  node.staticVars,
          ctorArgSpans:          null,
          path,
          staticGuardsSlot,
          staticMemberGuardRefs
        }
        : null;
      const staticConstruct = emptyStaticCtor
        ? null
        : this.#translateFunction(node.staticConstructor, path, staticScope,
          false, staticInit, null, true, true);

      statics = {
        frameSize:  staticScope.frameSize,
        thisSlot:   staticThisSlot,
        superSlot:  staticSuperSlot,
        guardsSlot: staticGuardsSlot,
        vars:       staticVars,
        construct:  staticConstruct,
        methods:    staticMethods,
        helpers:    staticHelpers
      };
    }

    return new ClassExec(
      node.id,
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
      { instance: node.finalMethodNames, static: node.staticFinalMethodNames },
      this.#iotaPlan.classMakersElseNull(node));
  }

  /**
   * Translates the body of an instance or static constructor that has guarded
   * members, evaluating each member's guard in text order during the
   * initializer phase:
   *
   * * Initializer: evaluate the guard before the initializer expression and
   *   check right away (at the guard's span).
   * * Constructor argument bound to an instance variable: assign it at the
   *   member's declaration position, as an initializer would (checking at the
   *   argument's span).
   * * Constructor-body or static-block assignment: evaluate the guard at the
   *   member's declaration position into a hidden local slot of the
   *   constructor's frame, and check against that slot when the assignment
   *   runs (at the assignment's span).
   *
   * @param {FlanExpression} expr The constructor's body expression.
   * @param {?string} path The path spans inherit, or `null`.
   * @param {LexicalScope} fnScope The constructor's function scope.
   * @param {{ vars: ReadonlyArray<ClassVar>,
   *   ctorArgSpans: ?ReadonlyMap<string, ?FlanSpan>,
   *   path: ?string,
   *   staticGuardsSlot?: number,
   *   staticMemberGuardRefs?: ReadonlyArray<{ ref: VarRef,
   *     path: ?string }> }} memberInit The side's members and metadata.
   * @returns {ExpressionExec} The translated body.
   */
  #translateMemberConstructorBody(expr, path, fnScope, memberInit) {
    const {
      vars, ctorArgSpans, path: classPath,
      staticGuardsSlot = -1, staticMemberGuardRefs = []
    } = memberInit;
    const isStatic     = (ctorArgSpans === null);
    const memberNames  = new Set(vars.map((v) => v.id));
    const exprSpan     = Translator.#spanOf(expr, path);
    const innerPath    = exprSpan?.path ?? path;
    const hasInitPhase = ClassRefs.hasInitPhase(expr, memberNames, isStatic);

    const emitStaticMemberGuards = (
        /** @type {Array<BlockStatementExec>} */ out,
        /** @type {?Array<boolean>} */ breakChecks) => {
      if ((staticGuardsSlot < 0) || (staticMemberGuardRefs.length === 0)) {
        return;
      }

      const capSlot = fnScope.captureParentLocal(staticGuardsSlot);

      for (let i = 0; i < staticMemberGuardRefs.length; i++) {
        const { ref, path: refPath } = staticMemberGuardRefs[i];
        const guardExec = this.#translateGuardRef(ref, refPath, fnScope, true);

        out.push(MemberGuardExec.storeStaticGuard(guardExec, capSlot, i));

        if (breakChecks !== null) {
          breakChecks.push(false);
        }
      }
    };

    const guardExecOf = (/** @type {ClassVar} */ v) => {
      const varSpan = Translator.#spanOf(v, classPath);

      return this.#translateGuardRef(/** @type {VarRef} */ (v.guard),
        varSpan?.path ?? classPath, fnScope, true);
    };

    const translateInitSet = (/** @type {VarSet} */ st,
        /** @type {?ExpressionExec} */ guardExec,
        /** @type {?FlanSpan} */ checkSpan = null) => {
      const setSpan  = Translator.#spanOf(st, innerPath);
      const rhs      = this.#translateExpression(st.expr,
        setSpan?.path ?? innerPath, fnScope);
      const slotRef  = fnScope.resolve(st.id);
      const checkSpn = checkSpan
        ?? ((guardExec === null) ? null : guardExec.span);

      return new VarSetExec(st.id, slotRef, rhs, setSpan, st.opt,
        this.#memberSets.get(st) ?? null, guardExec, checkSpn);
    };

    /** @type {Map<string, { slot: number, guardSpan: ?FlanSpan }>} */
    const bodyGuardSlots = new Map();

    if (!hasInitPhase) {
      const saved = fnScope.enterBlock();
      /** @type {Array<BlockStatementExec>} */
      const preamble = [];

      for (const v of vars) {
        if (v.guard !== null) {
          const guardExec = guardExecOf(v);

          if (v.mutable) {
            const cellRef = fnScope.resolveOuter(v.id);

            preamble.push(
              MemberGuardExec.initCell(guardExec, cellRef.slot));
          } else {
            const slot = fnScope.allocateAnonymousSlot();

            preamble.push(MemberGuardExec.store(guardExec, slot));
            bodyGuardSlots.set(v.id, { slot, guardSpan: guardExec.span });
          }
        }
      }

      emitStaticMemberGuards(preamble, null);

      if (bodyGuardSlots.size !== 0) {
        this.#noteMemberGuardSlots(expr, bodyGuardSlots);
      }

      const bodyExec = this.#translateExpression(expr, path, fnScope);

      fnScope.leaveBlock(saved);

      return new BlockExec([], null, preamble, bodyExec, exprSpan, null);
    }

    const block = /** @type {Block} */ (expr);
    const stmts = block.statements;
    const saved = fnScope.enterBlock();
    /** @type {Array<BlockStatementExec>} */
    const translated = [];
    /** @type {Array<boolean>} */
    const checks = [];
    // The assignments of each guarded member by constructor arguments: one, or
    // in an AST read as data, maybe more.
    /** @type {Map<string, Array<VarSet>>} */
    const argSets = new Map(
      vars.filter((v) => v.guard !== null).map((v) => [v.id, []]));
    let   idx     = 0;

    if (ctorArgSpans !== null) {
      while ((idx < stmts.length) && (stmts[idx].kind === 'varSet')) {
        const st = /** @type {VarSet} */ (stmts[idx]);

        if ((st.expr.kind !== 'varRef')
            || !ctorArgSpans.has(/** @type {string} */ (st.expr.id))) {
          break;
        }

        const ofGuarded = argSets.get(st.id);

        if (ofGuarded === undefined) {
          translated.push(translateInitSet(st, null));
          checks.push(this.#onBreakPath.has(st));
        } else {
          ofGuarded.push(st);
        }

        idx++;
      }
    }

    for (const v of vars) {
      // Whether the guard is evaluated, and its cell, if any, has it.
      let hasGuard = (v.guard === null);

      for (const st of argSets.get(v.id) ?? []) {
        if (hasGuard) {
          translated.push(translateInitSet(st, null));
        } else {
          const guardExec = guardExecOf(v);
          const argName   = /** @type {string} */ (
            /** @type {VarRef} */ (st.expr).id);

          translated.push(translateInitSet(st, guardExec,
            ctorArgSpans?.get(argName)));
          hasGuard = true;
        }

        checks.push(this.#onBreakPath.has(st));
      }

      if ((idx < stmts.length) && (stmts[idx].kind === 'varSet')
          && (/** @type {VarSet} */ (stmts[idx]).id === v.id)) {
        const st        = /** @type {VarSet} */ (stmts[idx++]);
        const guardExec = hasGuard ? null : guardExecOf(v);

        translated.push(translateInitSet(st, guardExec));
        checks.push(this.#onBreakPath.has(st));
      } else if (!hasGuard) {
        const guardExec = guardExecOf(v);

        if (v.mutable) {
          const cellRef = fnScope.resolveOuter(v.id);

          translated.push(MemberGuardExec.initCell(guardExec, cellRef.slot));
        } else {
          const slot = fnScope.allocateAnonymousSlot();

          translated.push(MemberGuardExec.store(guardExec, slot));
          bodyGuardSlots.set(v.id, { slot, guardSpan: guardExec.span });
        }

        checks.push(false);
      }
    }

    while (idx < stmts.length) {
      const st = /** @type {VarSet} */ (stmts[idx++]);

      if (bodyGuardSlots.has(st.id)) {
        this.#memberGuardSlots.set(st,
          /** @type {{ slot: number, guardSpan: ?FlanSpan }} */ (
            bodyGuardSlots.get(st.id)));
      }

      translated.push(this.#blockStatements([st], innerPath, fnScope)[0]);
      checks.push(this.#onBreakPath.has(st));
    }

    emitStaticMemberGuards(translated, checks);

    let result = null;

    if (block.result !== null) {
      if (bodyGuardSlots.size !== 0) {
        this.#noteMemberGuardSlots(block.result, bodyGuardSlots);
      }

      result = this.#translateExpression(block.result, innerPath, fnScope);
    }

    fnScope.leaveBlock(saved);

    const exec = new BlockExec([], null, translated, result, exprSpan,
      checks.includes(true) ? checks : null);

    return this.#resultChecked(block, exec, innerPath);
  }

  /**
   * Notes a problem.
   *
   * @param {*} problem The problem, a `FlanRuntimeError`.
   * @throws {FlanRuntimeError} Thrown if nothing is to be called with it.
   */
  #note(problem) {
    if (this.#onProblem === null) {
      throw problem;
    }

    this.#onProblem(problem);
  }

  /**
   * Notes assignments in a constructor body or static block targeting guarded
   * `const` members whose guards were pre-evaluated into hidden local slots.
   * The shadowing check is a defensive check that `ClassChecks` makes
   * unreachable for valid classes (which forbid declaring a member's name in
   * a constructor or static block).
   *
   * @param {*} node The body or sub-node.
   * @param {ReadonlyMap<string, { slot: number, guardSpan: ?FlanSpan }>}
   *   guardSlots Hidden local slots by member name.
   */
  #noteMemberGuardSlots(node, guardSlots) {
    switch (node.kind) {
      case 'block': {
        const block = /** @type {Block} */ (node);
        let   inner = guardSlots;

        if ((block.vars.length !== 0) || (block.funcs.length !== 0)) {
          const shadowed = [
            ...block.vars.map((v) => v.id),
            ...block.funcs.map((f) => /** @type {string} */ (f.id))
          ];

          if (shadowed.some((n) => guardSlots.has(n))) {
            const next = new Map(guardSlots);

            for (const n of shadowed) {
              next.delete(n);
            }

            inner = next;
          }
        }

        for (const st of block.statements) {
          this.#noteMemberGuardSlots(st, inner);
        }

        if (block.result?.kind === 'block') {
          this.#noteMemberGuardSlots(block.result, inner);
        }

        break;
      }

      case 'if': {
        const ifNode = /** @type {*} */ (node);

        this.#noteMemberGuardSlots(ifNode.then, guardSlots);

        if (ifNode.else !== null) {
          this.#noteMemberGuardSlots(ifNode.else, guardSlots);
        }

        break;
      }

      case 'varSet': {
        const st   = /** @type {VarSet} */ (node);
        const info = guardSlots.get(st.id);

        if (info !== undefined) {
          this.#memberGuardSlots.set(st, info);
        }

        break;
      }
    }
  }

  /**
   * Notes the assignments of a class's instance or static variables in its
   * constructor's or static constructor's body. The shadowing check is a
   * defensive guard that `ClassChecks` makes unreachable for valid classes
   * (which forbid declaring a member's name in a constructor or static block).
   *
   * @param {*} node The body, or a part of it.
   * @param {Readonly<Set<string>>} names The variables' names still in scope.
   * @param {string} use What their values are for, in the error for an
   *   expression which produces none.
   */
  #noteMemberSets(node, names, use) {
    switch (node.kind) {
      case 'block': {
        const block = /** @type {Block} */ (node);
        let   inner = names;

        if ((block.vars.length !== 0) || (block.funcs.length !== 0)) {
          const shadowed = [
            ...block.vars.map((v) => v.id),
            ...block.funcs.map((f) => /** @type {string} */ (f.id))
          ];

          if (shadowed.some((n) => names.has(n))) {
            const next = new Set(names);

            for (const n of shadowed) {
              next.delete(n);
            }

            inner = next;
          }
        }

        for (const st of block.statements) {
          this.#noteMemberSets(st, inner, use);
        }

        if (block.result?.kind === 'block') {
          this.#noteMemberSets(block.result, inner, use);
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
        const st = /** @type {VarSet} */ (node);

        if (names.has(st.id)) {
          this.#memberSets.set(st, use);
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
    const callSpan           = span ?? this.#constructorSpan;
    const thisRef            = scope.resolve(LexicalScope.SELF);
    const superRef           = scope.resolve(LexicalScope.SUPERCLASS);
    /** @type {Array<ArgPiece>} */
    const pieces             = [];
    const listed             =
      this.#standard && this.#addArgPieces(args, path, scope, pieces);

    if (listed && (keywords === null)
        && pieces.every((p) => p.kind === 'one')) {
      return new SuperConstructExec(pieces.map((p) => p.exec), thisRef,
        superRef, callSpan);
    }

    return new ApplyExec(new SuperTargetExec(thisRef, superRef, callSpan),
      Class.SUPER_CONSTRUCT_METHOD,
      listed
        ? new ArgListExec(pieces, this.#fusedSpanOf(args, path))
        : this.#translateExpression(args, path, scope),
      callSpan,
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
   * @param {?{ classScope: LexicalScope,
   *   staticScope: ?LexicalScope,
   *   staticMemberNames: ?Readonly<Set<string>> }} [guardEnv] Guard resolution
   *   scopes for a class's helper functions, or `null` for a block run.
   * @returns {?FuncsExec} Their translation, or `null` if there are none.
   */
  #translateFuncs(funcs, span, path, scope, guardEnv = null) {
    if (funcs.length === 0) {
      return null;
    }

    const hasClasses = funcs.some((f) => (f.kind === 'class'));
    const slots      = funcs.map((f) => scope.declareLocal(
      /** @type {string} */ (f.id),
      hasClasses
        ? { cell: true, mutable: false, opt: true, mayBePending: true }
        : { cell: false, mutable: false }));
    const defs = funcs.map((f) => (f.kind === 'class')
      ? this.#translateClass(f, path, scope, false)
      : this.#translateFunction(f, path, scope, false, null, guardEnv));

    return new FuncsExec(defs, slots, hasClasses, span);
  }

  /**
   * Translates a block's `vars`, evaluating each initializer before binding
   * its name in `scope`. Mutable declarations (`let`) start as unboxed local
   * slots (unless `forceBoxedLet` is `true`, for top-level REPL entries) and
   * are registered in their `SlotRef#promotables` list so `LexicalScope`
   * promotes them to `Cell`s if a nested function or class captures them
   * during the same translation pass.
   *
   * @param {ReadonlyArray<VarDef>} vars The variable definitions.
   * @param {?string} path The path their spans inherit, or `null` for none.
   * @param {LexicalScope} scope The current lexical scope.
   * @param {boolean} [forceBoxedLet] Whether to allocate every `let` as a
   *   boxed `Cell` from the start (`false` by default).
   * @param {?Array<ExportedReplDef>} [exportedDefs] When non-null, appends
   *   each variable's export record in order.
   * @returns {Array<VarDefExec>} Their translations.
   */
  #translateVars(vars, path, scope, forceBoxedLet = false,
      exportedDefs = null) {
    return vars.map((v) => {
      const defSpan    = Translator.#spanOf(v, path);
      const inner      = defSpan?.path ?? path;
      const guard      = (v.guard === null)
        ? null
        : this.#translateGuardRef(v.guard, inner, scope, false);
      const expr       = this.#translateExpression(v.expr, inner, scope);
      const guardedLet = v.mutable && (guard !== null);
      const boxed      = guardedLet || (forceBoxedLet && v.mutable);
      const slotRef    = scope.declareLocalRef(v.id, {
        cell:    boxed,
        mutable: v.mutable,
        isLet:   v.mutable,
        opt:     v.opt,
        guarded: guardedLet
      });
      const exec       = new VarDefExec(
        slotRef.slot, expr, defSpan, v.opt, v.mutable, boxed, guard);

      if (slotRef.promotables !== null) {
        slotRef.promotables.push(exec);
      }

      if (exportedDefs !== null) {
        /** @type {'const'|'let'|'let?'} */
        let kind = 'const';

        if (v.mutable) {
          kind = v.opt ? 'let?' : 'let';
        }

        exportedDefs.push(Object.freeze({
          name: v.id,
          kind,
          slot: slotRef.slot
        }));
      }

      return exec;
    });
  }

  /**
   * Translates a block belonging to a REPL entry's synthesized top-level
   * blocks: keeps all top-level slots distinct without calling `leaveBlock()`,
   * boxes all top-level `let`s in cells, and records each definition in
   * `exportedDefs`.
   *
   * @param {Block} node The block.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {LexicalScope} scope The root lexical scope.
   * @param {Readonly<Set<Block>>} topBlocks All synthesized top-level blocks
   *   of the entry.
   * @param {Array<ExportedReplDef>} exportedDefs Output list of top-level
   *   definitions to export.
   * @returns {ExpressionExec} Its translation.
   */
  #translateReplBlock(node, path, scope, topBlocks, exportedDefs) {
    const span  = Translator.#spanOf(node, path);
    const inner = span?.path ?? path;

    scope.enterBlock();

    const vars  = this.#translateVars(node.vars, inner, scope, true,
      exportedDefs);
    const funcs = this.#translateFuncs(node.funcs, span, inner, scope);

    if (funcs !== null) {
      for (let i = 0; i < node.funcs.length; i++) {
        const f = node.funcs[i];

        exportedDefs.push(Object.freeze({
          name: /** @type {string} */ (f.id),
          kind: (f.kind === 'class') ? 'class' : 'function',
          slot: funcs.slots[i]
        }));
      }
    }

    const rawStmts = node.statements;
    const lastStmt = rawStmts.at(-1) ?? null;
    let   stmts;

    if ((lastStmt !== null) && (lastStmt.kind === 'block')
        && topBlocks.has(/** @type {Block} */ (lastStmt))) {
      stmts = this.#blockStatements(rawStmts.slice(0, -1), inner, scope);
      stmts.push(this.#translateReplBlock(
        /** @type {Block} */ (lastStmt), inner, scope, topBlocks,
        exportedDefs));
    } else {
      stmts = this.#blockStatements(rawStmts, inner, scope);
    }

    let result = null;

    if (node.result !== null) {
      result = ((node.result.kind === 'block')
          && topBlocks.has(/** @type {Block} */ (node.result)))
        ? this.#translateReplBlock(
          /** @type {Block} */ (node.result), inner, scope, topBlocks,
          exportedDefs)
        : this.#translateExpression(node.result, inner, scope);
    }

    return this.#resultChecked(node, new BlockExec(vars, funcs, stmts,
      result, span, this.#checksOf(rawStmts)), inner);
  }

  /**
   * Translates a `GuardCheck`.
   *
   * @param {GuardCheck} node The check.
   * @param {?FlanSpan} span Its span.
   * @param {?string} inner The path its contents inherit.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {GuardCheckExec} Its translation.
   */
  #translateGuardCheck(node, span, inner, scope) {
    const { guard } = node;
    const isOpt     = (guard.kind === 'optionalGuard');
    const optSpan   = isOpt ? Translator.#spanOf(guard, inner) : null;

    return new GuardCheckExec(
      this.#translateExpression(node.expr, inner, scope),
      this.#translateGuardRef(node.guardRef, optSpan?.path ?? inner, scope,
        false, optSpan ?? span),
      isOpt, span);
  }

  /**
   * Translates a guard's `VarRef`, rejecting any reference to a mutable `let`
   * variable (block, top-level, instance, or static) at translation time.
   *
   * @param {VarRef} varRef The guard name reference.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {LexicalScope} scope The lexical scope.
   * @param {boolean} outer Whether to resolve in the enclosing scope
   *   (`resolveOuter`, for function argument and result guards) or in `scope`
   *   directly (for the guards of declarations and of expressions).
   * @param {?FlanSpan} [around] The span of what the guard is written in (an
   *   argument, an `OptionalGuard`, or a `GuardCheck`), which locates it if it
   *   has none of its own; or `null` (the default) for none.
   * @returns {ExpressionExec} The translated guard expression.
   * @throws {FlanRuntimeError} Thrown if `varRef` resolves to a `let`
   *   variable (`MutableGuard`).
   */
  #translateGuardRef(varRef, path, scope, outer, around = null) {
    const guardSpan = Translator.#spanOf(varRef, path) ?? around;
    const slotRef   = outer
      ? scope.resolveOuter(varRef.id)
      : scope.resolve(varRef.id);

    if (slotRef.isLet && !this.#badGuards.has(varRef)) {
      this.#note(FlanRuntimeError.withSpan(
        FlanRuntimeError.mutableGuard(VarRef.variableTextOf(varRef.id)),
        guardSpan ?? this.#nearestSpanOf(varRef)));
      this.#badGuards.add(varRef);
    }

    return (slotRef.kind === 'constant')
      ? new LiteralExec(
        /** @type {BaseFabricValue} */ (slotRef.value), guardSpan)
      : new VarRefExec(varRef, slotRef, guardSpan);
  }

  /**
   * Translates a block with a breaker. Where the block's result must produce a
   * value, that is checked inside of the breaker: a `break` out of the block
   * with no value does not count as a result.
   *
   * @param {Block} node The block.
   * @param {?FlanSpan} span Its span.
   * @param {?string} inner The path its contents inherit.
   * @param {LexicalScope} scope The current lexical scope.
   * @param {boolean} [isFunctionResult] Whether the block's result is that of
   *   the function whose body the block is around, and must produce a value.
   * @returns {ExpressionExec} Its translation.
   */
  #translateBreaker(node, span, inner, scope, isFunctionResult = false) {
    const breakerId   = /** @type {VarId} */ (node.breakerId);
    const mayBeVoid   = !isFunctionResult
      && ((node.result === null) || node.resultOpt);
    const tail        = TailBreaks.of(node, mayBeVoid);
    const paths       = /** @type {BreakPaths} */ (
      BreakPaths.of(node, tail?.calls ?? new Set()));
    let   target      = null;

    if (paths.calls.size !== 0) {
      target = BreakSignal.newTarget(breakerId);

      for (const call of paths.calls) {
        this.#breakTargets.set(call, target);
      }

      for (const n of paths.onPath) {
        this.#onBreakPath.add(n);
      }
    }

    const saved       = scope.enterBlock();
    const breakerSlot =
      paths.needsBreaker ? scope.declareLocal(breakerId) : -1;
    let   body;

    if (tail !== null) {
      body = this.#tailBlockBody(node, span, inner, tail, true, scope);
    } else if ((node.vars.length === 0) && (node.funcs.length === 0)
        && (node.statements.length === 0) && (node.result !== null)) {
      // A block with nothing but a result is only its result, in the scope
      // the breaker is bound in (the shape `while` and `return` give).
      body = this.#translateExpression(node.result, inner, scope);
    } else {
      const vars   = this.#translateVars(node.vars, inner, scope);
      const funcs  = this.#translateFuncs(node.funcs, span, inner, scope);
      const stmts  = this.#blockStatements(node.statements, inner, scope);
      const result = (node.result === null)
        ? null
        : this.#translateExpression(node.result, inner, scope);

      body = new BlockExec(vars, funcs, stmts, result, span,
        this.#checksOf(node.statements));
    }

    scope.leaveBlock(saved);

    if (!mayBeVoid) {
      body = this.#checkedResult(node, body, inner, isFunctionResult
        ? BlockResultExec.FUNCTION_USE
        : BlockResultExec.BLOCK_USE);
    }

    return new BreakerExec(breakerId, body, span, breakerSlot, target,
      !paths.isReachable);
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
    const vars  = this.#translateVars(node.vars, inner, scope);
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
      const inner = call.message.span?.path ?? span?.path ?? path;

      return new LocalBreakExec(
        (args.length === 0)
          ? null
          : this.#translateFused(args[0], inner, scope),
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
          span, Translator.#spanOf(node.test, inner));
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

        return new TryExec(bodyExec, catchSlot, handler, finallyExec,
          span ?? this.#nearestSpanOf(node),
          this.#checksFinally(node));
      }

      case 'block': {
        if (node.breakerId === null) {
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
   * that the block produces one (see `BlockResultExec`). (For a block with a
   * breaker, see {@link #translateBreaker}.)
   *
   * @param {Block} node The block.
   * @param {ExpressionExec} exec Its translation.
   * @param {?string} path The path its spans inherit, or `null` for none.
   * @returns {ExpressionExec} The translation to evaluate.
   */
  #resultChecked(node, exec, path) {
    return ((node.result === null) || node.resultOpt)
      ? exec
      : this.#checkedResult(node, exec, path, BlockResultExec.BLOCK_USE);
  }

  /**
   * Makes the check that a block produces a value. An error of that is located
   * at the block's result, or at the block if the result has no span.
   *
   * @param {Block} node The block.
   * @param {ExpressionExec} exec What is evaluated.
   * @param {?string} path The path its spans inherit, or `null` for none.
   * @param {string} use What the result is for, in the error.
   * @returns {BlockResultExec} The translation, checked.
   */
  #checkedResult(node, exec, path, use) {
    return new BlockResultExec(exec,
      Translator.#spanOf(Translator.#statedResultOf(node), path)
        ?? Translator.#spanOf(node, path),
      use);
  }

  /**
   * Gets the span of the nearest part around a node which has none of its own,
   * for what an error leaves with its location settled: a function (or a
   * simple constructor) or a `try`, which makes an `Error` of it, or the
   * translation itself. Anywhere else, an error with no span is given one by
   * the parts which it leaves.
   *
   * @param {FlanNode} node The node.
   * @returns {?FlanSpan} The span, or `null` for none: no part around it has
   *   one, or it is not a part of the program's text (see
   *   `IotaPlan.isUnlocated()`).
   */
  #nearestSpanOf(node) {
    if (this.#iotaPlan.isUnlocated(node)) {
      return null;
    }

    this.#nearestSpans ??= FlanAst.nearestSpansOf(
      /** @type {FlanNode} */ (this.#root));

    return this.#nearestSpans.get(node) ?? null;
  }

  /**
   * Gets the span of a part which is fused with the one around it: its own, or
   * that of the nearest part around it which has one.
   *
   * @param {FlanNode} node The part's node.
   * @param {?string} path The path it inherits, or `null` for none.
   * @returns {?FlanSpan} The span, or `null` for none.
   */
  #fusedSpanOf(node, path) {
    return Translator.#spanOf(node, path) ?? this.#nearestSpanOf(node);
  }

  /**
   * Translates an expression right inside a part which is fused with the one
   * around that, and so is not there to locate an error of it: as
   * {@link #translateExpression} does, but with the nearest span around it if
   * it has none of its own.
   *
   * @param {FlanExpression} node The expression.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {LexicalScope} scope The current lexical scope.
   * @returns {ExpressionExec} Its translation.
   */
  #translateFused(node, path, scope) {
    const exec = this.#translateExpression(node, path, scope);

    // A literal has no errors, and what is made for one looks for it.
    return ((node.span !== null) || (exec instanceof LiteralExec))
      ? exec
      : Translator.#located(exec, this.#nearestSpanOf(node));
  }

  /**
   * Notes the root of the tree which is about to be translated.
   *
   * @param {FlanNode} root The root.
   */
  #setRoot(root) {
    this.#root         = root;
    this.#nearestSpans = null;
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
    return statements.map((statement) => (statement.kind === 'varSet')
      ? this.#translateVarSet(
        /** @type {VarSet} */ (statement), path, scope)
      : this.#translateExpression(
        /** @type {FlanExpression} */ (statement), path, scope));
  }

  /**
   * Translates an assignment, as one which is logged where there is an undo
   * log and the target is, or may become, a cell.
   *
   * @param {VarSet} statement The assignment.
   * @param {?string} path The path its span inherits, or `null` for none.
   * @param {LexicalScope} scope The current lexical scope.
   * @param {boolean} [isFused] Whether the block it is in is fused with what is
   *   around that (`false` by default), and so is not there to locate an error
   *   of it.
   * @returns {VarSetExec|LoggedVarSetExec} Its translation.
   */
  #translateVarSet(statement, path, scope, isFused = false) {
    const setSpan     = isFused
      ? this.#fusedSpanOf(statement, path)
      : Translator.#spanOf(statement, path);
    const simpleGuard = this.#simpleMemberGuards.get(statement) ?? null;
    const slotGuard   = this.#memberGuardSlots.get(statement) ?? null;
    let   guardExec   = null;
    let   checkSpan   = null;
    let   guardSlot   = -1;

    if (simpleGuard !== null) {
      guardExec = this.#translateGuardRef(simpleGuard.guard,
        simpleGuard.varSpan?.path ?? path, scope, false);
      checkSpan = guardExec.span;
    } else if (slotGuard !== null) {
      guardSlot = slotGuard.slot;
      checkSpan = setSpan ?? slotGuard.guardSpan;
    }

    // Translate the RHS before resolving the target so that if the RHS
    // contains a closure capturing this `let`, the target is already promoted
    // to a cell when `VarSetExec` is constructed.
    const expr    = this.#translateExpression(
      statement.expr, setSpan?.path ?? path, scope);
    const slotRef = scope.resolve(statement.id);
    const exec    = new VarSetExec(statement.id, slotRef, expr, setSpan,
      statement.opt, this.#memberSets.get(statement) ?? null, guardExec,
      checkSpan, guardSlot);
    const result  = ((this.#undoLog !== null)
        && ((slotRef.kind !== 'localValue')
          || (slotRef.promotables !== null)))
      ? new LoggedVarSetExec(exec, slotRef, this.#undoLog)
      : exec;

    if (slotRef.promotables !== null) {
      slotRef.promotables.push(result);
    }

    return result;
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
   * Makes the error of an import of a name which its source does not bind.
   *
   * @param {{ namespace: ?string, source: string }} node The import.
   * @param {string} key The name.
   * @param {?FlanSpan} span The span which locates it: that of the import, or
   *   for a namespace import, of the first use of the name.
   * @returns {FlanRuntimeError} The error.
   */
  static noNameError({ namespace, source }, key, span) {
    return /** @type {FlanRuntimeError} */ (FlanRuntimeError.withSpan(
      (namespace === null)
        ? FlanRuntimeError.importNoName(key, source)
        : FlanRuntimeError.importNoNamespaceName(
          `${VarRef.variableTextOf(namespace)}.`
            + IdentifierUtil.nameTextOf(key),
          key, source),
      span));
  }

  /**
   * Makes a function which gets the span of the first reference, in a program's
   * body, to a name one of its imports binds. It walks the program just once,
   * however many names it is called with.
   *
   * @param {Program} program The program.
   * @returns {(name: string) => ?FlanSpan} The function, which gives the span,
   *   or `null`.
   */
  static useSpanGetterOf(program) {
    const uses   = new Map(FreeVariables.occurrencesOf(program.body)
      .map((use) => [use.id, use]));
    const spanOf = FlanAst.nearestSpanGetterOf(program);

    return (name) => {
      const use = uses.get(name);

      return (use === undefined) ? null : spanOf(use);
    };
  }

  /**
   * Gets the parts of a constructor simple enough to run with no function
   * made or called (see `ClassExec`).
   *
   * @param {FlanFunction} ctor The constructor.
   * @param {Readonly<Set<string>>} names The instance variables' names.
   * @param {ReadonlyMap<string, *>} guarded The guarded `const` instance
   *   variables, by name.
   * @returns {?{ inits: ReadonlyArray<*>, post: ReadonlyArray<*>,
   *   pass: boolean, call: *, paths: ReadonlyMap<object, string> }} The parts,
   *   or `null`: `call` is the call of the superclass's construction, and
   *   `paths` has the path which each statement inherits from the constructor
   *   or a block in it, for each which inherits one.
   */
  static #simpleConstructorElseNull(ctor, names, guarded) {
    const argDecls     = ctor.args;
    const twoRests     = (argDecls.length === 2)
      && (argDecls[0].argKind === 'rest') && (argDecls[0].guard === null)
      && (argDecls[1].argKind === 'keywordRest')
      && (argDecls[1].guard === null);
    // The names the arguments are passed on by (none for a placeholder).
    const argsName     = twoRests ? argDecls[0].id : null;
    const keywordsName = twoRests ? argDecls[1].id : null;
    const pass         = (argsName !== null) && (keywordsName !== null)
      && !names.has(argsName) && !names.has(keywordsName);

    if (!pass && (argDecls.length !== 0)) {
      return null;
    }

    /** @type {Array<*>} */
    const inits = [];
    /** @type {Array<*>} */
    const post  = [];
    /** @type {Map<object, string>} */
    const paths = new Map();
    let   calls = 0;
    let   call  = null;
    let   path  = ctor.span?.path ?? null;

    for (let b = /** @type {*} */ (ctor.expr); b !== null; b = b.result) {
      if ((b.kind !== 'block') || (b.breakerId !== null)
          || (b.vars.length !== 0) || (b.funcs.length !== 0)) {
        return null;
      }

      path = b.span?.path ?? path;

      for (const st of b.statements) {
        if (path !== null) {
          paths.set(st, path);
        }

        if ((st.kind === 'varSet') && names.has(st.id)) {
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

    if ((calls !== 1) || (pass && (post.length !== 0))) {
      return null;
    }

    if (guarded.size !== 0) {
      // A guarded `const` member without an initializer in the outer
      // initializer-phase `Block` (or out of `instanceVars` text order, or
      // with an outer `Block` lacking `resultOpt`) needs the full constructor
      // path for text-order evaluation, hidden local slots, and assignment
      // spans.
      if (!ClassRefs.hasInitPhase(ctor.expr, names, false)
          || !(/** @type {Block} */ (ctor.expr).resultOpt)) {
        return null;
      }

      const outerStmts = /** @type {ReadonlyArray<VarSet>} */ (
        /** @type {Block} */ (ctor.expr).statements);
      let   idx        = 0;

      for (const name of names) {
        if ((idx < outerStmts.length) && (outerStmts[idx].id === name)) {
          idx++;
        } else if (guarded.has(name)) {
          return null;
        }
      }
    }

    return { inits, post, pass, call, paths };
  }

  /**
   * Indicates whether a node is the conversion of a value to an array, as
   * the parser desugars a spread's operand: a call of the intrinsics
   * object's `infix as` with the operand and the intrinsics object's class
   * `Array`, which gives an array, whatever the operand, or fails.
   *
   * @param {FlanExpression} node The node.
   * @returns {boolean} Whether it is one.
   */
  static #isArrayConversion(node) {
    if ((node.kind !== 'call') || (node.target.kind !== 'intrinsics')
        || (node.name !== Intrinsics.AS_METHOD) || (node.keywords !== null)) {
      return false;
    }

    const args = Translator.#writtenArgsOf(node);

    if (args?.length !== 2) {
      return false;
    }

    const type = args[1];

    return (type.kind === 'call') && (type.target.kind === 'intrinsics')
      && (type.name === `${Call.GETTER_PREFIX}Array`)
      && (type.keywords === null)
      && (Translator.#writtenArgsOf(type)?.length === 0);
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
   * @param {string} argsName The name of the rest argument.
   * @param {string} keywordsName The name of the keyword rest argument.
   * @returns {boolean} Whether it is.
   */
  static #isPassCall(node, argsName, keywordsName) {
    return (node.kind === 'superConstruct')
      && (node.args.kind === 'varRef') && (node.args.id === argsName)
      && (node.keywords !== null) && (node.keywords.kind === 'varRef')
      && (node.keywords.id === keywordsName);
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
   * Gets the definition whose value is the operand of an optional argument or
   * element, as the parser desugars one.
   *
   * @param {Block} block The block.
   * @returns {?VarDef} The definition, or `null`.
   */
  static #optVarDefOf(block) {
    const { result, vars } = block;

    if ((block.breakerId !== null) || (block.funcs.length !== 0)
        || (block.statements.length !== 0) || (vars.length !== 1)
        || (result === null) || (result.kind !== 'if')) {
      return null;
    }

    const def     = vars[0];
    const name    = def.id;
    const isRef   = (/** @type {FlanExpression} */ n) =>
      (n.kind === 'varRef') && (n.id === name);
    const { test, then, else: elseNode } = result;
    const isEmpty = (then.kind === 'literal')
      && (then.value.typeName === 'array')
      && (/** @type {*} */ (then.value).length === 0);

    if (!def.opt || def.mutable
        || (test.kind !== 'isVoid') || !isRef(test.expr) || !isEmpty
        || (elseNode === null) || (elseNode.kind !== 'call')
        || (elseNode.message.kind !== 'message')
        || (elseNode.target.kind !== 'intrinsics')
        || (elseNode.name !== 'array') || (elseNode.keywords !== null)
        || (/** @type {*} */ (elseNode.args).length !== 1)
        || !isRef(/** @type {*} */ (elseNode.args)[0])) {
      return null;
    }

    return def;
  }

  /**
   * Gets an expression with the span of a part around it, if that has one (see
   * `LocatedExec`).
   *
   * @param {ExpressionExec} exec The expression, translated.
   * @param {?FlanSpan} span The part's span, or `null` for none.
   * @returns {ExpressionExec} What evaluates it.
   */
  static #located(exec, span) {
    return (span === null) ? exec : new LocatedExec(exec, span);
  }

  /**
   * Gets the path which the reference in a function's result guard inherits
   * (see `Function.resultGuardRef`): the function's, unless the guard is an
   * `OptionalGuard` whose span has a path of its own.
   *
   * @param {FlanFunction} node The function, which has a guard reference.
   * @param {?string} path The path of the function's nodes, or `null`.
   * @returns {?string} The path, or `null` for none.
   */
  static #resultGuardPathOf(node, path) {
    const { resultGuard, resultGuardRef } = node;

    return ((resultGuard === null) || (resultGuard === resultGuardRef))
      ? path
      : (resultGuard.span?.path ?? path);
  }

  /**
   * Gets the arguments of a call whose message is a `Message` node, which is
   * how a parse gives every call of a shape which has a translation of its own.
   *
   * @param {Call} node The call.
   * @returns {?ReadonlyArray<FlanExpression>} The arguments, or `null` if the
   *   message is any other expression, a literal one included.
   */
  static #writtenArgsOf(node) {
    return (node.message.kind === 'message') ? node.args : null;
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
   * Indicates whether an expression is the block which a function's body is in
   * where it uses `return`: one which a `return` ends, with nothing but
   * the body, as its result.
   *
   * @param {FlanExpression} node The expression.
   * @returns {boolean} Whether it is.
   */
  static #isReturnBlock(node) {
    return (node.kind === 'block')
      && (node.breakerId === VarId.RETURN)
      && (node.vars.length === 0) && (node.funcs.length === 0)
      && (node.statements.length === 0)
      && (node.result !== null) && node.resultOpt;
  }

  /**
   * Gets the expression of a block's `=>` statement: the block's result, but
   * where that is a block which a definition after a statement begins, for
   * the rest of the text's block, the result of that one, and so on. Such a
   * block's span starts at its first definition, where the span of a block
   * which the text has starts at its `{`.
   *
   * @param {Block} node The block, which has a result.
   * @returns {FlanExpression} The expression.
   */
  static #statedResultOf(node) {
    let result = /** @type {*} */ (node.result);

    while ((result.kind === 'block') && (result.result !== null)) {
      const start = (result.vars[0] ?? result.funcs[0])?.span?.start;

      if ((start === undefined) || (start !== result.span?.start)) {
        break;
      }

      result = result.result;
    }

    return result;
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
