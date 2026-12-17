import { FlanRuntimeError } from '@this/error';

import { ExecFrame } from '#p/ExecFrame';
import { PendingCells } from '#p/PendingCells';

/** @typedef {import('#p/ClassExec').ClassExec} ClassExec */
/** @typedef {import('#p/ClassExec').ClassGuards} ClassGuards */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/FunctionExec').FunctionExec} FunctionExec */
/** @typedef {import('#p/FunctionExec').ResolvedGuards} ResolvedGuards */
/**
 * @typedef {FunctionExec|ClassExec} DefinitionExec
 * A definition of a block's `funcs`, translated: a function statement's, or
 * a class statement's.
 */

/**
 * The executable form of a block's `funcs`: what making them does, which is
 * to make each definition in order and bind all their names together into
 * `frame.locals` with `letrec` semantics.
 *
 * * **Function-only runs** (no classes): no user code runs while the
 *   functions are created. Each function gets a direct local slot in
 *   `frame.locals` with no `Cell`. Pass 1 creates every `FabricFunction` with
 *   its flat capture array (and deferred guard holder, if dynamic) and stores
 *   each into `frame.locals`; Pass 2 populates every function's capture array
 *   from the complete frame; Pass 3 resolves any dynamic argument/result
 *   guards in text order once every name in the run is bound (unless
 *   pre-resolved `guardsList` is supplied for a class's helper functions).
 * * **Runs containing a class**: a class evaluates its superclass expression
 *   in the run's scope while later definitions have not yet been evaluated.
 *   Pass 1 allocates `PendingCells`, makes each definition in text order, and
 *   settles each cell as it completes; Pass 2 resolves all run-level argument
 *   and result guards (on functions and on classes' constructors, methods, and
 *   helpers) in run text order; Pass 3 sets up each class's static side and
 *   runs its static constructors in order.
 */
export class FuncsExec {
  /** @type {ReadonlyArray<DefinitionExec>} The definitions, translated. */
  #functions;

  /**
   * @type {ReadonlyArray<number>} Local slot indices in `frame.locals`,
   * parallel to {@link #functions}.
   */
  #slots;

  /** @type {boolean} Whether any definition in this run is a class. */
  #hasClasses;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyArray<DefinitionExec>} functions The functions (and
   *   classes), translated, each with a name, no two with the same one.
   * @param {ReadonlyArray<number>} slots Their local slot indices in
   *   `frame.locals`, parallel to `functions`.
   * @param {boolean} hasClasses Whether any definition is a class.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(functions, slots, hasClasses, span) {
    this.#functions  = Object.freeze([...functions]);
    this.#slots      = Object.freeze([...slots]);
    this.#hasClasses = hasClasses;
    this.#span       = span;
    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<DefinitionExec>} The definitions. */
  get functions() {
    return this.#functions;
  }

  /** @returns {Array<string>} The functions' (and classes') names. */
  get names() {
    return this.#functions.map((f) => /** @type {string} */ (f.name));
  }

  /** @returns {ReadonlyArray<number>} The local slot indices. */
  get slots() {
    return this.#slots;
  }

  /**
   * Makes the definitions and stores them into `frame.locals`.
   *
   * @param {ExecFrame} frame The activation frame, which must be of a vat.
   * @param {?ReadonlyArray<?ResolvedGuards>} [guardsList] Pre-resolved guard
   *   holders for a class's helper functions (parallel to {@link #functions}),
   *   or `null` (the default) for a normal block run.
   */
  bind(frame, guardsList = null) {
    try {
      if (!this.#hasClasses) {
        this.#bindFunctionsOnly(frame, guardsList);
      } else {
        this.#bindWithClasses(frame);
      }
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Three-pass binding for a function-only run (no `Cell`s): Pass 1 creates
   * functions and capture arrays, Pass 2 fills capture arrays, and Pass 3
   * resolves dynamic argument/result guards in text order.
   *
   * @param {ExecFrame} frame The activation frame.
   * @param {?ReadonlyArray<?ResolvedGuards>} guardsList Pre-resolved guard
   *   holders (for class helpers), or `null` for a block run.
   */
  #bindFunctionsOnly(frame, guardsList) {
    const defs          = this.#functions;
    const slots         = this.#slots;
    const locals        = frame.locals;
    const captureArrays = new Array(defs.length);
    /** @type {?Array<ResolvedGuards>} */
    let   deferred      = null;

    for (let i = 0; i < defs.length; i++) {
      const fn    = /** @type {FunctionExec} */ (defs[i]);
      const specs = fn.captureSpecs;
      const caps  = (specs.length === 0)
        ? /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY))
        : new Array(specs.length);

      captureArrays[i] = caps;

      let guardsOverride;

      if (guardsList !== null) {
        guardsOverride = guardsList[i];
      } else if (fn.hasDynamicGuards) {
        const holder = fn.makeDeferredGuards(frame);

        if (deferred === null) {
          deferred = [];
        }

        deferred.push(holder);
        guardsOverride = holder;
      } else {
        guardsOverride = undefined;
      }

      locals[slots[i]] = fn.makeFunction(frame, caps, guardsOverride);
    }

    for (let i = 0; i < defs.length; i++) {
      const specs = /** @type {FunctionExec} */ (defs[i]).captureSpecs;

      if (specs.length !== 0) {
        ExecFrame.fillCaptures(captureArrays[i], frame, specs);
      }
    }

    if (deferred !== null) {
      for (const holder of deferred) {
        if (holder.resolve !== null) {
          holder.resolve();
        }
      }
    }
  }

  /**
   * Three-pass cell-based binding for a run containing one or more classes:
   * Pass 1 makes classes and functions with `PendingCells` enforcing
   * `DefinitionNotEvaluated` during superclass evaluation; Pass 2 resolves
   * all run-level function and class guards in text order; Pass 3 sets up
   * static sides and runs static constructors in order.
   *
   * @param {ExecFrame} frame The activation frame.
   */
  #bindWithClasses(frame) {
    const defs   = this.#functions;
    const slots  = this.#slots;
    const locals = frame.locals;
    const cells  = PendingCells.definitions(this.names);

    for (let i = 0; i < defs.length; i++) {
      locals[slots[i]] = cells[i];
    }

    /**
     * @type {Array<{ cls: ClassExec, value: *, captures: Array<*>,
     *   classGuards: ?ClassGuards }>}
     */
    const classSides = [];
    /**
     * @type {Array<
     *   { kind: 'fn', holder: ResolvedGuards } |
     *   { kind: 'cls', cls: ClassExec, captures: Array<*>,
     *     classGuards: ?ClassGuards }
     * >}
     */
    const guardPass  = [];

    try {
      // Pass 1: make every definition and settle its cell.
      for (let i = 0; i < defs.length; i++) {
        const def = defs[i];
        let   value;

        if ((/** @type {*} */ (def)).hasClassSide === true) {
          const clsExec = /** @type {ClassExec} */ (def);
          const made    = clsExec.makeClass(frame);

          value = made.cls;
          classSides.push({
            cls:         clsExec,
            value,
            captures:    made.captures,
            classGuards: made.classGuards
          });

          if (made.classGuards !== null) {
            guardPass.push({
              kind:        'cls',
              cls:         clsExec,
              captures:    made.captures,
              classGuards: made.classGuards
            });
          }
        } else {
          const fn = /** @type {FunctionExec} */ (def);

          if (fn.hasDynamicGuards) {
            const holder = fn.makeDeferredGuards(frame);

            guardPass.push({ kind: 'fn', holder });
            value = fn.makeFunction(frame, null, holder);
          } else {
            value = fn.makeFunction(frame);
          }
        }

        PendingCells.settle(cells[i]);
        cells[i].value = value;
      }

      // Pass 2: the run is settled -- resolve all outer/run-level guards in
      // text order before any class's static initialization runs.
      for (const entry of guardPass) {
        if (entry.kind === 'fn') {
          if (entry.holder.resolve !== null) {
            entry.holder.resolve();
          }
        } else {
          entry.cls.resolveClassGuards(entry.captures,
            /** @type {ClassGuards} */ (entry.classGuards), frame.iotaFactory);
        }
      }

      // Pass 3: set up static sides and run static constructors in order.
      if (classSides.length !== 0) {
        /** @type {Array<() => void>} */
        const inits = [];

        for (const { cls, value, captures, classGuards } of classSides) {
          const init = cls.setUpClassSide(value, captures, classGuards,
            frame.iotaFactory);

          if (init !== null) {
            inits.push(init);
          }
        }

        for (const init of inits) {
          init();
        }
      }
    } finally {
      for (const cell of cells) {
        PendingCells.settle(cell);
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
