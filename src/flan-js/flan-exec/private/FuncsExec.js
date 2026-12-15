import { FlanRuntimeError } from '@this/error';

import { ExecFrame } from '#p/ExecFrame';
import { PendingVariables } from '#p/PendingVariables';

/** @typedef {import('#p/ClassExec').ClassExec} ClassExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/FunctionExec').FunctionExec} FunctionExec */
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
 *   `frame.locals` with no `Variable` cell. We create every `FabricFunction`
 *   with its flat capture array first, store each into `frame.locals`, and
 *   then populate every function's capture array from the complete frame.
 * * **Runs containing a class**: a class evaluates its superclass expression
 *   in the run's scope while later definitions have not yet been evaluated.
 *   Each definition in the run uses a `Variable` cell registered with
 *   `PendingVariables` before the loop and settled (in a `finally` block) as
 *   each definition is evaluated. Once all definitions are bound, every
 *   class's static side is set up and then its static constructors run in
 *   order.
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
   */
  bind(frame) {
    try {
      if (!this.#hasClasses) {
        this.#bindFunctionsOnly(frame);
      } else {
        this.#bindWithClasses(frame);
      }
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Two-pass binding for a function-only run (no `Variable` cells).
   *
   * @param {ExecFrame} frame The activation frame.
   */
  #bindFunctionsOnly(frame) {
    const defs          = this.#functions;
    const slots         = this.#slots;
    const locals        = frame.locals;
    const captureArrays = new Array(defs.length);

    for (let i = 0; i < defs.length; i++) {
      const fn    = /** @type {FunctionExec} */ (defs[i]);
      const specs = fn.captureSpecs;
      const caps  = (specs.length === 0)
        ? /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY))
        : new Array(specs.length);

      captureArrays[i] = caps;
      locals[slots[i]] = fn.makeFunction(frame, caps);
    }

    for (let i = 0; i < defs.length; i++) {
      const specs = /** @type {FunctionExec} */ (defs[i]).captureSpecs;

      if (specs.length !== 0) {
        ExecFrame.fillCaptures(captureArrays[i], frame, specs);
      }
    }
  }

  /**
   * Cell-based binding for a run containing one or more classes, enforcing
   * `DefinitionNotEvaluated` during superclass evaluation and setting up
   * static sides once all definitions in the run are bound.
   *
   * @param {ExecFrame} frame The activation frame.
   */
  #bindWithClasses(frame) {
    const defs   = this.#functions;
    const slots  = this.#slots;
    const locals = frame.locals;
    const cells  = PendingVariables.definitions(this.names);

    for (let i = 0; i < defs.length; i++) {
      locals[slots[i]] = cells[i];
    }

    /**
     * @type {Array<{ cls: ClassExec, value: *, captures: Array<*> }>}
     */
    const classSides = [];

    try {
      for (let i = 0; i < defs.length; i++) {
        const def = defs[i];
        let   value;

        if ((/** @type {*} */ (def)).hasClassSide === true) {
          const clsExec = /** @type {ClassExec} */ (def);
          const made    = clsExec.makeClass(frame);

          value = made.cls;
          classSides.push({ cls: clsExec, value, captures: made.captures });
        } else {
          value = /** @type {FunctionExec} */ (def).makeFunction(frame);
        }

        PendingVariables.settle(cells[i]);
        cells[i].value = value;
      }

      if (classSides.length !== 0) {
        /** @type {Array<() => void>} */
        const inits = [];

        for (const { cls, value, captures } of classSides) {
          const init = cls.setUpClassSide(value, captures, frame.iotaFactory);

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
        PendingVariables.settle(cell);
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
