/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('@this/flan-ast').Id} Id */
/** @typedef {import('#p/Environment').Environment} Environment */
/**
 * @typedef {{ fromLocal: boolean, index: number }} CaptureSpec
 * Where one captured slot of a closure comes from when the closure is made:
 * from the enclosing activation's `locals` (`fromLocal: true`) or its
 * `captures` (`fromLocal: false`), at `index`. A negative `index` reserves a
 * slot that the closure fills with itself once constructed.
 */

/**
 * The runtime frame of one activation (a function call, a class level's
 * construction, or a top-level evaluation): its local slots, its closure's
 * flat captured bindings, and the vat's `iota` factory. Every variable access
 * indexes directly into {@link #locals} or {@link #captures} by integer slot
 * with no map lookup and no chain of enclosing frames kept alive.
 */
export class ExecFrame {
  /** @type {Array<*>} The local slots of this activation. */
  #locals;

  /**
   * @type {ReadonlyArray<*>} The flat captured bindings of this closure (or
   * external bindings from the host environment, for a root frame).
   */
  #captures;

  /**
   * @type {?IotaFactory} The maker of the `iota`s of the vat this activation
   * runs in, or `null` if it does not run in one.
   */
  #iotaFactory;

  /**
   * Constructs an instance.
   *
   * @param {Array<*>} locals The local slots array (or {@link ExecFrame.EMPTY}
   *   when there are no locals).
   * @param {ReadonlyArray<*>} captures The flat captured bindings array (or
   *   {@link ExecFrame.EMPTY} when there are none).
   * @param {?IotaFactory} iotaFactory The vat's `iota` factory, or `null`.
   */
  constructor(locals, captures, iotaFactory) {
    this.#locals      = locals;
    this.#captures    = captures;
    this.#iotaFactory = iotaFactory;

    // Deliberately not frozen, where `Object.freeze(this)` would otherwise sit:
    // an `ExecFrame` is a transient made on every function call with locals,
    // and freezing each one adds overhead on call-heavy loops. All fields are
    // private and exposed only through getters.
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<*>} The flat captured bindings. */
  get captures() {
    return this.#captures;
  }

  /**
   * @returns {?IotaFactory} The maker of the `iota`s of the vat this
   * activation runs in, or `null` if it does not run in one.
   */
  get iotaFactory() {
    return this.#iotaFactory;
  }

  /** @returns {Array<*>} The local slots. */
  get locals() {
    return this.#locals;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<never>} Shared empty array for empty slots/captures.
   */
  static EMPTY = Object.freeze([]);

  /**
   * @type {WeakMap<Environment, ExecFrame>} Cached empty root frames keyed by
   * host `Environment` (each immutable), avoiding per-evaluation allocation
   * when an expression needs no locals and no external bindings.
   */
  static #emptyFrames = new WeakMap();

  /**
   * Allocates and populates a closure's flat capture array from the enclosing
   * activation's frame according to `specs`.
   *
   * @param {ExecFrame} frame The enclosing activation's frame.
   * @param {ReadonlyArray<CaptureSpec>} specs The capture descriptors.
   * @returns {Array<*>} The capture array (mutable only so a self-referencing
   *   closure or `FuncsExec` run can fill its own slots right after creation),
   *   or {@link ExecFrame.EMPTY} when `specs` is empty.
   */
  static capture(frame, specs) {
    if (specs.length === 0) {
      return /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY));
    }

    const result = new Array(specs.length);

    ExecFrame.fillCaptures(result, frame, specs);
    return result;
  }

  /**
   * Populates an already-allocated capture array from the enclosing
   * activation's frame according to `specs`. Entries with `index < 0` are left
   * untouched for the caller to fill (self-referencing closures).
   *
   * @param {Array<*>} target The capture array to fill.
   * @param {ExecFrame} frame The enclosing activation's frame.
   * @param {ReadonlyArray<CaptureSpec>} specs The capture descriptors.
   */
  static fillCaptures(target, frame, specs) {
    const locals   = frame.#locals;
    const captures = frame.#captures;

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];

      if (spec.index >= 0) {
        target[i] = spec.fromLocal
          ? locals[spec.index]
          : captures[spec.index];
      }
    }
  }

  /**
   * Makes the root activation frame for evaluating a prepared expression or
   * top-level program in a host {@link Environment}: extracts each external
   * free variable's raw binding into the root frame's captures array and
   * allocates `localCount` local slots.
   *
   * @param {Environment} env The host environment.
   * @param {ReadonlyArray<Id>} externalIds The external free variables' ids, in
   *   slot order.
   * @param {number} localCount How many local slots the root activation needs.
   * @returns {ExecFrame} The root frame.
   */
  static fromEnvironment(env, externalIds, localCount) {
    if ((externalIds.length === 0) && (localCount === 0)) {
      let empty = ExecFrame.#emptyFrames.get(env);

      if (empty === undefined) {
        empty = new ExecFrame(
          /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY)),
          ExecFrame.EMPTY, env.iotaFactory);
        ExecFrame.#emptyFrames.set(env, empty);
      }

      return empty;
    }

    const captures = ExecFrame.extractExternal(env, externalIds);
    const locals   = (localCount === 0)
      ? /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY))
      : new Array(localCount);

    return new ExecFrame(locals, captures, env.iotaFactory);
  }

  /**
   * Extracts each external free variable's raw binding from `env` in slot
   * order.
   *
   * @param {Environment} env The host environment.
   * @param {ReadonlyArray<Id>} externalIds The external variables' ids.
   * @returns {ReadonlyArray<*>} The extracted bindings, or
   *   {@link ExecFrame.EMPTY} when `externalIds` is empty.
   */
  static extractExternal(env, externalIds) {
    if (externalIds.length === 0) {
      return ExecFrame.EMPTY;
    }

    const captures = new Array(externalIds.length);

    for (let i = 0; i < externalIds.length; i++) {
      captures[i] = env.rawBindingOf(externalIds[i]);
    }

    return captures;
  }

  static {
    Object.freeze(this);
  }
}
