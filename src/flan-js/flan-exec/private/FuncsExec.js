import { FlanRuntimeError } from '@this/error';

import { ExecFrame } from '#p/ExecFrame';
import { PendingCells } from '#p/PendingCells';

/** @typedef {import('#p/ClassExec').ClassExec} ClassExec */
/** @typedef {import('#p/ClassExec').ClassTypes} ClassTypes */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/FunctionExec').FunctionExec} FunctionExec */
/** @typedef {import('#p/FunctionExec').ResolvedTypes} ResolvedTypes */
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
 *   `frame.locals` with no `Cell`. We create every `FabricFunction`
 *   with its flat capture array first, store each into `frame.locals`,
 *   populate every function's capture array from the complete frame, and
 *   then resolve any dynamic argument/result types in text order once every
 *   name in the run is bound (unless pre-resolved `typesList` is supplied
 *   for a class's helper functions).
 * * **Runs containing a class**: a class evaluates its superclass expression
 *   in the run's scope while later definitions have not yet been evaluated.
 *   Each definition in the run uses a `Cell` registered with
 *   `PendingCells` before the loop and settled (in a `finally` block) as
 *   each definition is evaluated. Once all definitions in the run are bound,
 *   all run-level argument and result types (on functions and on classes'
 *   constructors, methods, and helpers) are resolved in run text order before
 *   any class's static side is set up and its static constructors run.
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
   * @param {?ReadonlyArray<?ResolvedTypes>} [typesList] Pre-resolved type
   *   holders for a class's helper functions (parallel to {@link #functions}),
   *   or `null` (the default) for a normal block run.
   */
  bind(frame, typesList = null) {
    try {
      if (!this.#hasClasses) {
        this.#bindFunctionsOnly(frame, typesList);
      } else {
        this.#bindWithClasses(frame);
      }
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Two-pass (plus type-resolution pass) binding for a function-only run
   * (no `Cell`s).
   *
   * @param {ExecFrame} frame The activation frame.
   * @param {?ReadonlyArray<?ResolvedTypes>} typesList Pre-resolved type
   *   holders (for class helpers), or `null` for a block run.
   */
  #bindFunctionsOnly(frame, typesList) {
    const defs          = this.#functions;
    const slots         = this.#slots;
    const locals        = frame.locals;
    const captureArrays = new Array(defs.length);
    /** @type {?Array<ResolvedTypes>} */
    let   deferred      = null;

    for (let i = 0; i < defs.length; i++) {
      const fn    = /** @type {FunctionExec} */ (defs[i]);
      const specs = fn.captureSpecs;
      const caps  = (specs.length === 0)
        ? /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY))
        : new Array(specs.length);

      captureArrays[i] = caps;

      let typesOverride;

      if (typesList !== null) {
        typesOverride = typesList[i];
      } else if (fn.hasDynamicTypes) {
        const holder = fn.makeDeferredTypes(frame);

        if (deferred === null) {
          deferred = [];
        }

        deferred.push(holder);
        typesOverride = holder;
      } else {
        typesOverride = undefined;
      }

      locals[slots[i]] = fn.makeFunction(frame, caps, typesOverride);
    }

    for (let i = 0; i < defs.length; i++) {
      const specs = /** @type {FunctionExec} */ (defs[i]).captureSpecs;

      if (specs.length !== 0) {
        ExecFrame.fillCaptures(captureArrays[i], frame, specs);
      }
    }

    if (deferred !== null) {
      try {
        for (const holder of deferred) {
          if (holder.resolve !== null) {
            holder.resolve();
          }
        }
      } finally {
        for (const holder of deferred) {
          holder.resolve = null;
        }
      }
    }
  }

  /**
   * Cell-based binding for a run containing one or more classes, enforcing
   * `DefinitionNotEvaluated` during superclass evaluation, resolving all
   * run-level function/class types once every name is bound, and then setting
   * up static sides and running static constructors in order.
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
     *   classTypes: ?ClassTypes }>}
     */
    const classSides = [];
    /**
     * @type {Array<
     *   { kind: 'fn', holder: ResolvedTypes } |
     *   { kind: 'cls', cls: ClassExec, captures: Array<*>,
     *     classTypes: ?ClassTypes }
     * >}
     */
    const typePass   = [];
    /** @type {Array<ResolvedTypes>} */
    const deferred   = [];

    try {
      for (let i = 0; i < defs.length; i++) {
        const def = defs[i];
        let   value;

        if ((/** @type {*} */ (def)).hasClassSide === true) {
          const clsExec = /** @type {ClassExec} */ (def);
          const made    = clsExec.makeClass(frame);

          value = made.cls;
          classSides.push({
            cls:        clsExec,
            value,
            captures:   made.captures,
            classTypes: made.classTypes
          });

          if (made.classTypes !== null) {
            typePass.push({
              kind:       'cls',
              cls:        clsExec,
              captures:   made.captures,
              classTypes: made.classTypes
            });
          }
        } else {
          const fn = /** @type {FunctionExec} */ (def);

          if (fn.hasDynamicTypes) {
            const holder = fn.makeDeferredTypes(frame);

            deferred.push(holder);
            typePass.push({ kind: 'fn', holder });
            value = fn.makeFunction(frame, null, holder);
          } else {
            value = fn.makeFunction(frame);
          }
        }

        PendingCells.settle(cells[i]);
        cells[i].value = value;
      }

      // The run is settled: resolve all outer/run-level types in text order
      // before any class's static initialization runs.
      for (const entry of typePass) {
        if (entry.kind === 'fn') {
          if (entry.holder.resolve !== null) {
            entry.holder.resolve();
          }
        } else {
          entry.cls.resolveClassTypes(entry.captures,
            /** @type {ClassTypes} */ (entry.classTypes), frame.iotaFactory);
        }
      }

      if (classSides.length !== 0) {
        /** @type {Array<() => void>} */
        const inits = [];

        for (const { cls, value, captures, classTypes } of classSides) {
          const init = cls.setUpClassSide(value, captures, classTypes,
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

      for (const holder of deferred) {
        holder.resolve = null;
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
