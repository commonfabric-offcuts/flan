import { FlanArgError } from '@this/error';
import { Import } from '@this/flan-ast';

import { Cell } from '#p/Cell';
import { ErrorValues } from '#p/ErrorValues';
import { ExecFrame } from '#p/ExecFrame';
import { Frames } from '#p/Frames';
import { GuardedCell } from '#p/GuardedCell';
import { Translator } from '#p/Translator';
import { Vat } from '#x/Vat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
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
 * remain). Redeclaring a top-level `fn` updates every `Cell` previously minted
 * for that function in place so earlier closures see the new definition.
 */
export class ReplSession {
  /** @type {Vat} The vat this session evaluates in. */
  #vat;

  /** @type {Environment} The session's current environment. */
  #env;

  /**
   * @type {Map<string, string>} Session binding kinds by name, as
   * `FlanParser.parseReplEntry()` takes them (`const`, `let`, `let?`,
   * `implicitLet`, `function`, `class`, `import`, `namespace`, `grant`, or
   * `lastValue`).
   */
  #bindingKinds = new Map();

  /**
   * @type {Set<string>} Names currently bound as mutable `let` variables
   * (`let`, `let?`, or `implicitLet`), so guard references to them fail with
   * `MutableGuard`.
   */
  #letNames = new Set();

  /**
   * @type {Map<string, Array<Cell>>} All cells minted for each top-level `fn`
   * name, so redeclaring a function updates earlier closures in place.
   */
  #funcCells = new Map();

  /**
   * @type {Map<string, string>} Persisted namespace imports (written in
   * earlier entries), mapping namespace name to import source.
   */
  #namespaces = new Map();

  /**
   * @type {boolean} Whether `_` is automatically updated to each entry's
   * non-`void` result; turns `false` once the user binds `_` explicitly.
   */
  #autoLastValue = true;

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
      this.#bindingKinds.set(name, 'grant');
    }

    env = env.withVoid(ReplSession.#LAST_VALUE_NAME);
    this.#bindingKinds.set(ReplSession.#LAST_VALUE_NAME, 'lastValue');
    this.#env = env;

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
   * Translates and evaluates a parsed REPL entry in this session, committing
   * its top-level definitions and imports (and updating `_` if automatic and
   * the result is non-`void`) when evaluation completes without throwing.
   *
   * @param {Program} program The parsed entry.
   * @param {{
   *   isExpression?: boolean,
   *   implicitLets?: Readonly<Set<string>>,
   *   run?: (fn: () => ?BaseFabricValue) => ?BaseFabricValue
   * }} [options] Evaluation options: `isExpression` (from
   *   `FlanParser.parseReplEntry()`), `implicitLets` (names implicitly
   *   declared by top-level assignment), and `run` (optional wrapper around
   *   synchronous evaluation, e.g. for `SIGINT` interruption).
   * @returns {?BaseFabricValue} The entry's value, or `null` for `void`.
   */
  evaluate(program, options = {}) {
    const {
      isExpression = false,
      implicitLets = ReplSession.#NO_NAMES,
      run          = (/** @type {() => ?BaseFabricValue} */ fn) => fn()
    } = options;

    const translator = new Translator(this.#vat.importSources);
    const translated = translator.translateReplProgram(
      program, isExpression, this.#letNames);
    const frame      = ExecFrame.fromEnvironment(
      this.#env, translated.externalNames, translated.frameSize);

    const state       = Frames.state;
    const top         = state.top;
    const callSite    = state.callSite;
    const iotaFactory = state.iotaFactory;

    state.top         = null;
    state.callSite    = null;
    state.iotaFactory = this.#env.iotaFactory;

    let result;

    try {
      result = run(() => translated.exec.evaluateElseNull(frame));
    } finally {
      state.top         = top;
      state.callSite    = callSite;
      state.iotaFactory = iotaFactory;
    }

    this.#commitImports(program, translated.importBindings);
    this.#commitDefs(translated.exportedDefs, frame, implicitLets);

    if ((result !== null) && this.#autoLastValue) {
      this.#env = this.#env.with(ReplSession.#LAST_VALUE_NAME, result);
    }

    return result;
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
        this.#letNames.delete(ns);
        this.#funcCells.delete(ns);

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
          this.#letNames.delete(name);
          this.#funcCells.delete(name);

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
   * @param {Readonly<Set<string>>} implicitLets Names implicitly declared by
   *   top-level assignment.
   */
  #commitDefs(defs, frame, implicitLets) {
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
          this.#letNames.delete(name);
          this.#funcCells.delete(name);
          break;
        }

        case 'let':
        case 'let?': {
          this.#env = (raw instanceof GuardedCell)
            ? this.#env.withGuardedCell(name, raw)
            : this.#env.withCell(name, /** @type {Cell} */ (raw));
          this.#bindingKinds.set(name,
            implicitLets.has(name) ? 'implicitLet' : kind);
          this.#letNames.add(name);
          this.#funcCells.delete(name);
          break;
        }

        case 'function': {
          const cell    = /** @type {Cell} */ (raw);
          const fnValue = cell.value;
          const prior   = this.#funcCells.get(name);

          if (prior !== undefined) {
            prior.push(cell);

            for (const c of prior) {
              c.value = fnValue;
            }
          } else {
            this.#funcCells.set(name, [cell]);
            this.#env = this.#env.withCell(name, cell);
          }

          this.#bindingKinds.set(name, 'function');
          this.#letNames.delete(name);
          break;
        }

        case 'class': {
          const cell = /** @type {Cell} */ (raw);

          this.#env = this.#env.with(name,
            /** @type {BaseFabricValue} */ (cell.value));
          this.#bindingKinds.set(name, 'class');
          this.#letNames.delete(name);
          this.#funcCells.delete(name);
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

  /** @type {Readonly<Set<string>>} Shared empty name set. */
  static #NO_NAMES = Object.freeze(new Set());

  /**
   * Indicates whether an error raised during evaluation ends the vat (a
   * catalogued limit error that bypasses `try`, or an engine failure such as
   * stack overflow).
   *
   * @param {*} error The thrown value.
   * @returns {boolean} `true` if the error ends the vat.
   */
  static endsVat(error) {
    return ErrorValues.endsRun(error);
  }

  static {
    Object.freeze(this);
  }
}
