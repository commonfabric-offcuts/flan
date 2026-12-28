/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/Frames').RawFrame} RawFrame */

/**
 * Where a call is made from: the span of the call, the name of the method it
 * calls, and the built-in methods which stand between that text and the call,
 * if it is one which a built-in makes. A call's internal object (`CallExec`,
 * say) has one, made with it, which it records just before it calls, for the
 * callee to find (see `Frames`).
 *
 * A built-in method which is about to call a program's code, as `map` calls the
 * function it is given, is what makes that call. So it records another site in
 * place of the one it was called from: that one with the built-in's own frame
 * ({@link #calledBack}).
 */
export class CallSite {
  /** @type {?FlanSpan} The span of the call as written, or `null` for none. */
  #span;

  /**
   * @type {?string} The name of the method which is called, or `null` if what
   * is called is not a method (a class's static constructor).
   */
  #name;

  /** @type {CallSite} The site of the call as written, which may be this. */
  #written;

  /**
   * @type {ReadonlyArray<RawFrame>} The frames of the built-in methods which
   * the call is made by, innermost first; empty for a call as written.
   */
  #builtIns;

  /** @type {boolean} Whether the call is a program's outermost one. */
  #isOutermost;

  /**
   * Constructs an instance.
   *
   * @param {?FlanSpan} span The span of the call, or `null` for none.
   * @param {?string} [name] The name of the method which is called, or `null`
   *   (the default) if what is called is not a method.
   * @param {ReadonlyArray<RawFrame>} [builtIns] The frames of the built-in
   *   methods which the call is made by; none by default.
   * @param {?CallSite} [written] The site of the call as written, or `null`
   *   (the default) for this one.
   * @param {boolean} [isOutermost] Whether the call is a program's outermost
   *   one, which its desugaring makes (`false` by default).
   */
  constructor(span, name = null, builtIns = CallSite.NONE, written = null,
      isOutermost = false) {
    this.#span        = span;
    this.#name        = name;
    this.#builtIns    = builtIns;
    this.#written     = written ?? this;
    this.#isOutermost = isOutermost;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<RawFrame>} The frames of the built-in methods which
   * the call is made by, innermost first; empty for a call as written.
   */
  get builtIns() {
    return this.#builtIns;
  }

  /**
   * @returns {boolean} Whether the call is a program's outermost one, which its
   * desugaring makes (see `VatMains`): what makes it is not a part of the
   * program's text, and has no frame in a stack.
   */
  get isOutermost() {
    return this.#isOutermost;
  }

  /** @returns {?string} The name of the method which is called, or `null`. */
  get name() {
    return this.#name;
  }

  /** @returns {?FlanSpan} The span of the call, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * Gets the site of the calls which the built-in method called from here
   * makes: this one with that method's frame, or this one itself if it is such
   * a site already.
   *
   * @returns {CallSite} The site.
   */
  calledBack() {
    return ((this.#written !== this) || (this.#name === null))
      ? this
      : new CallSite(this.#span, this.#name,
        [CallSite.builtInFrame(this.#name), ...this.#builtIns], this,
        this.#isOutermost);
  }

  /**
   * Gets the site of the calls which a built-in guard makes as it checks an
   * argument of the call made from here: this one with the frame of the guard's
   * method, which the check calls.
   *
   * @returns {CallSite} The site.
   */
  calledBackInCheck() {
    return new CallSite(this.#span, this.#name,
      [CallSite.builtInFrame(CallSite.#CHECK_METHOD), ...this.#builtIns],
      this, this.#isOutermost);
  }

  /**
   * Indicates whether this is the site of a call as written, or of the calls
   * which the built-in method called there makes.
   *
   * @param {CallSite} site The site of the call as written.
   * @returns {boolean} Whether it is.
   */
  isOf(site) {
    return this.#written === site;
  }

  //
  // Static members
  //

  /** @type {string} The import source which declares the built-in classes. */
  static #BASE_SOURCE = 'core:base';

  /** @type {string} The method of a guard which checks a value. */
  static #CHECK_METHOD = 'assertAccepts';

  /** @type {ReadonlyArray<RawFrame>} The frames of no built-ins. */
  static NONE = Object.freeze([]);

  /**
   * Makes the frame of a call of a built-in method or function.
   *
   * @param {string} name Its name.
   * @param {string} [source] The import source which declares it; by default,
   *   that of the built-in classes.
   * @returns {RawFrame} The frame.
   */
  static builtInFrame(name, source = CallSite.#BASE_SOURCE) {
    return Object.freeze(
      { span: Object.freeze({ path: source }), name, builtIn: true });
  }

  static {
    Object.freeze(this);
  }
}
