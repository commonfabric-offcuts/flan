import { FlanArgError } from '@this/error';
import { Import } from '@this/flan-ast';
import { ActiveReads, FabricFileSystem, FabricVats } from '@this/std-core';

import { Cell } from '#p/Cell';
import { ErrorValues } from '#p/ErrorValues';
import { ExecFrame } from '#p/ExecFrame';
import { Frames } from '#p/Frames';
import { GuardedCell } from '#p/GuardedCell';
import { PendingCells } from '#p/PendingCells';
import { Translator } from '#p/Translator';
import { UndoLog } from '#p/UndoLog';
import { VatSides } from '#p/VatSides';
import { Vat } from '#x/Vat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan-ast').Block} Block */
/** @typedef {import('@this/flan-ast').Program} Program */
/** @typedef {import('#p/Environment').Environment} Environment */

/**
 * A persistent interactive evaluation session over one {@link Vat}: holds the
 * evolving environment of bindings across entries (`const` values, `let`
 * {@link Cell}s and {@link GuardedCell}s, top-level functions and classes,
 * written imports, namespace imports, the vat's grant, and the automatic `_`
 * binding for the last non-`void` value).
 *
 * Each entry is translated against the session's current state and evaluated
 * in the vat. New top-level declarations and imports are committed only when
 * the entry completes without throwing (side effects that ran before an error
 * remain).
 */
export class ReplSession {
  /** @type {Vat} The vat this session evaluates in. */
  #vat;

  /** @type {Environment} The session's current environment. */
  #env;

  /**
   * @type {Map<string, string>} Session declared binding kinds by name, as
   * `FlanParser.parseReplEntry()` takes them (`const`, `let`, `let?`,
   * `function`, `class`, `import`, or `namespace`). Grants and the automatic
   * `_` binding are only in `#env` until an entry declares them.
   */
  #bindingKinds = new Map();

  /**
   * @type {Map<string, { opt: boolean, guarded: boolean }>} Names currently
   * bound as mutable `let` cells (`let` or `let?`), so external reads/writes
   * resolve directly to `captureCell` / `guardedCaptureCell` and guard
   * references fail with `MutableGuard`.
   */
  #lets = new Map();

  /**
   * @type {Map<string, string>} Persisted namespace imports (written in
   * earlier entries), mapping namespace name to import source.
   */
  #namespaces = new Map();

  /**
   * @type {boolean} Whether `_` is automatically updated to each entry's
   * non-`void` result; turns `false` once the user declares `_`.
   */
  #autoLastValue = true;

  /**
   * @type {UndoLog} Undo log shared across all code translated for this
   * session so vat-ending crashes and `Ctrl-C` interrupts restore mutated
   * cells to their pre-entry values.
   */
  #undoLog = new UndoLog();

  /**
   * Constructs an instance over the given vat, seeded with its grant and an
   * initial `void` binding for `_`.
   *
   * @param {Vat} vat The vat.
   */
  constructor(vat) {
    if (!(vat instanceof Vat)) {
      throw FlanArgError.mustBe('vat', 'Vat');
    }

    this.#vat = vat;

    let env = vat.globalEnvironment;

    for (const [name, value] of vat.grant.entries()) {
      env = env.with(name, value);
    }

    this.#env = env.withVoid(ReplSession.#LAST_VALUE_NAME);

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<string>} Every name currently bound in the
   * session environment (for unbound-variable checking).
   */
  get boundNames() {
    return this.#env.names;
  }

  /**
   * @returns {boolean} Whether `_` is still updated automatically with each
   * non-`void` entry result.
   */
  get hasAutoLastValue() {
    return this.#autoLastValue;
  }

  /**
   * @returns {number} Number of distinct cells logged by the most recent
   * entry evaluation (for testing undo-log bounds).
   */
  get lastUndoLogSize() {
    return this.#undoLog.lastSize;
  }

  /**
   * @returns {Array<Import>} Namespace imports persisted from earlier entries,
   * to pass in the prelude of `FlanParser.parseReplEntry()`.
   */
  get namespaceImports() {
    const result = [];

    for (const [namespace, source] of this.#namespaces) {
      result.push(Import.namespaceOf(source, namespace));
    }

    return result;
  }

  /**
   * @returns {ReadonlyMap<string, string>} Current session binding kinds by
   * name, to pass as `priorBindings` to `FlanParser.parseReplEntry()`.
   */
  get priorBindings() {
    return this.#bindingKinds;
  }

  /** @returns {Vat} The vat this session evaluates in. */
  get vat() {
    return this.#vat;
  }

  /**
   * Delivers the messages which wait for supervisors, in the session's vat and
   * in those beneath it, as an entry has been evaluated and its value printed.
   *
   * @param {(fn: () => ?BaseFabricValue) => ?BaseFabricValue} [run] Wrapper
   *   around the calls of the supervisors, as {@link #evaluate} takes it.
   * @throws {*} What a method of a supervisor of this vat's threw, if that ends
   *   the run; what the calls changed has then been restored.
   */
  deliverMessages(run = (fn) => fn()) {
    if (Frames.state.messages !== null) {
      this.#runRestoring(run, () => {
        this.#vat.deliverMessages();
        return null;
      });
      this.#undoLog.commit();
    }
  }

  /**
   * Translates and evaluates a parsed REPL entry in this session, committing
   * its top-level definitions and imports (and updating `_` if automatic and
   * the result is non-`void`) when evaluation completes without throwing.
   *
   * @param {Program} program The parsed entry.
   * @param {{
   *   topBlocks?: Readonly<Set<Block>>,
   *   run?: (fn: () => ?BaseFabricValue) => ?BaseFabricValue
   * }} [options] Evaluation options: `topBlocks` (from
   *   `FlanParser.parseReplEntry()`), and `run` (optional wrapper around
   *   synchronous evaluation, e.g. for `SIGINT` interruption).
   * @returns {?BaseFabricValue} The entry's value, or `null` for `void`.
   */
  evaluate(program, options = {}) {
    const {
      topBlocks = ReplSession.#NO_BLOCKS,
      run       = (/** @type {() => ?BaseFabricValue} */ fn) => fn()
    } = options;

    const translator = new Translator(this.#vat.importSources, this.#undoLog);
    const translated = translator.translateReplProgram(
      program, topBlocks, this.#lets);
    const frame      = ExecFrame.fromEnvironment(
      this.#env, translated.externalNames, translated.frameSize);

    const result = this.#runRestoring(run,
      () => translated.exec.evaluateElseNull(frame));

    this.#undoLog.commit();
    this.#commitImports(program, translated.importBindings);
    this.#commitDefs(translated.exportedDefs, frame);

    if ((result !== null) && this.#autoLastValue) {
      this.#env = this.#env.with(ReplSession.#LAST_VALUE_NAME, result);
    }

    return result;
  }

  /**
   * Does work which runs code of the session's vat. If the work ends the run
   * (by a failure of the engine, say) or is interrupted, this restores what
   * there was before it: the variables, and which files are open and vats are
   * made. Otherwise, it leaves what the work changed to be committed.
   *
   * @param {(fn: () => ?BaseFabricValue) => ?BaseFabricValue} run Wrapper
   *   around the work, as {@link #evaluate} takes it.
   * @param {() => ?BaseFabricValue} work The work.
   * @returns {?BaseFabricValue} What the work returned.
   * @throws {*} What it threw.
   */
  #runRestoring(run, work) {
    const fileSystem      = this.#vat.capabilityElseNull('fileSystem');
    const vats            = this.#vat.capabilityElseNull('vats');
    const openFilesBefore = (fileSystem instanceof FabricFileSystem)
      ? fileSystem.openedCount
      : 0;
    const vatsBefore      = (vats instanceof FabricVats)
      ? new Set(vats.madeHandles)
      : null;
    const pendingMark     = PendingCells.mark();
    const readsMark       = ActiveReads.begin();

    const state       = Frames.state;
    const top         = state.top;
    const callSite    = state.callSite;
    const iotaFactory = state.iotaFactory;
    const vatCall     = state.vatCall;

    state.top           = null;
    state.callSite      = null;
    state.iotaFactory   = this.#env.iotaFactory;
    // An interrupt in the middle of a check would leave this set.
    state.isCheckingArg = false;

    this.#undoLog.begin();

    let result;

    try {
      result = run(work);
    } catch (e) {
      VatSides.settle();

      if (this.#shouldRollback(e)) {
        VatSides.endInterrupted(vatCall);
        state.messages?.abandonHandling();
        this.#undoLog.rollback();
        PendingCells.settleSince(pendingMark);

        if (fileSystem instanceof FabricFileSystem) {
          fileSystem.closeSince(openFilesBefore);
        }

        if ((vats instanceof FabricVats) && (vatsBefore !== null)) {
          for (const handle of vats.madeHandles) {
            if (!vatsBefore.has(handle)) {
              handle.end();
              vats.drop(handle);
            }
          }
        }
      } else {
        this.#undoLog.commit();
      }

      throw e;
    } finally {
      ActiveReads.finish(readsMark);
      state.top         = top;
      state.callSite    = callSite;
      state.iotaFactory = iotaFactory;
      state.vatCall     = vatCall;
      state.unsettled   = null;
    }

    return result;
  }

  /**
   * Indicates whether a thrown error should roll back the entry's checkpoint:
   * `true` for `Ctrl-C` interrupts, vat-ending limit errors, and engine
   * failures (such as stack overflow); `false` for `intrinsics.exit` and
   * ordinary catchable Flan errors.
   *
   * @param {*} error The thrown value.
   * @returns {boolean} `true` if the checkpoint should be restored.
   */
  #shouldRollback(error) {
    if (this.#vat.exitStatusOf(error) !== null) {
      return false;
    }

    return ReplSession.endsVat(error);
  }

  /**
   * Commits written `import` statements from a completed entry into the
   * session environment and namespace table.
   *
   * @param {Program} program The entry's program.
   * @param {ReadonlyArray<[string, BaseFabricValue]>} importBindings Resolved
   *   import bindings from translation.
   */
  #commitImports(program, importBindings) {
    /** @type {?Map<string, BaseFabricValue>} */
    let resolved = null;

    for (const imp of program.imports) {
      // Prelude imports have no span; only written imports are committed.
      if (imp.span === null) {
        continue;
      }

      if (imp.namespace !== null) {
        const ns = imp.namespace;

        this.#namespaces.set(ns, imp.source);
        this.#bindingKinds.set(ns, 'namespace');

        if (ns === ReplSession.#LAST_VALUE_NAME) {
          this.#autoLastValue = false;
        }
      } else {
        if (resolved === null) {
          resolved = new Map(importBindings);
        }

        for (const { name } of imp.bindings) {
          const value = /** @type {BaseFabricValue} */ (resolved.get(name));

          this.#env = this.#env.with(name, value);
          this.#bindingKinds.set(name, 'import');

          if (name === ReplSession.#LAST_VALUE_NAME) {
            this.#autoLastValue = false;
          }
        }
      }
    }
  }

  /**
   * Commits top-level definitions from a completed entry's root frame into
   * the session environment.
   *
   * @param {ReadonlyArray<{ name: string,
   *   kind: 'const'|'let'|'let?'|'function'|'class', slot: number }>} defs
   *   The exported definition descriptors.
   * @param {ExecFrame} frame The evaluated root frame.
   */
  #commitDefs(defs, frame) {
    for (const def of defs) {
      const { name, kind, slot } = def;
      const raw = frame.locals[slot];

      if (name === ReplSession.#LAST_VALUE_NAME) {
        this.#autoLastValue = false;
      }

      switch (kind) {
        case 'const': {
          this.#env = (raw === null)
            ? this.#env.withVoid(name)
            : this.#env.with(name, raw);
          this.#bindingKinds.set(name, 'const');
          break;
        }

        case 'let':
        case 'let?': {
          const guarded = raw instanceof GuardedCell;

          this.#env = guarded
            ? this.#env.withGuardedCell(name, raw)
            : this.#env.withCell(name, /** @type {Cell} */ (raw));
          this.#bindingKinds.set(name, kind);
          this.#lets.set(name,
            Object.freeze({ opt: (kind === 'let?'), guarded }));
          break;
        }

        case 'function':
        case 'class': {
          const value = (raw instanceof Cell)
            ? /** @type {BaseFabricValue} */ (raw.value)
            : /** @type {BaseFabricValue} */ (raw);

          this.#env = this.#env.with(name, value);
          this.#bindingKinds.set(name, kind);
          break;
        }
      }
    }
  }

  //
  // Static members
  //

  /** @type {string} The name bound to the last non-`void` entry value. */
  static #LAST_VALUE_NAME = '_';

  /** @type {Readonly<Set<Block>>} Shared empty block set. */
  static #NO_BLOCKS = Object.freeze(new Set());

  /**
   * Indicates whether an error raised during evaluation ends the vat (a
   * catalogued limit error that bypasses `try`, an engine failure such as
   * stack overflow, an internal error, or a `Ctrl-C` interrupt).
   *
   * @param {*} error The thrown value.
   * @returns {boolean} `true` if the error ends the vat.
   */
  static endsVat(error) {
    return ErrorValues.endsVat(error);
  }

  static {
    Object.freeze(this);
  }
}
