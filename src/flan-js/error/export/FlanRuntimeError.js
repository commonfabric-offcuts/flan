import { MessageText } from '@this/text-syntax';

import { FlanError } from '#x/FlanError';
import { FlanSyntaxError } from '#x/FlanSyntaxError';
import { ProblemCatalog } from '#x/ProblemCatalog';

/** @typedef {import('#x/ProblemCatalog').Problem} Problem */

/**
 * @typedef {import('#x/StandardPayloadProblem').StandardPayloadProblem}
 *   StandardPayloadProblem
 */

/**
 * @typedef {{ path?: string, start?: number, length?: number }} ErrorSpan
 * Where in a Flan program's source the problem arose: the source's path, and
 * the text's start and length in code points, as the span of a Flan AST node
 * gives them (see the manual's page on Flan AST types), each of which may be
 * absent.
 */

/**
 * @typedef {{ span: ?ErrorSpan, name: ?string, builtIn: boolean }} ErrorFrame
 * One frame of a stack, as the language runtime captures one: the span of what
 * is being evaluated in it, the name of the function it is of, and whether that
 * is the system's own.
 */

/**
 * Error reported when a program cannot be evaluated (a key or index that
 * does not exist, a method the value does not have, an argument of the wrong
 * type, and so on), or a value cannot be written in a format. Construct
 * instances with the static factories, one per situation. An
 * instance may carry the span of the part of the program being evaluated
 * when the problem arose ({@link #span}); the message then begins with the
 * span's path, start, and length, `<path>@<start>+<length>: `, and
 * {@link #catalogMessage} is the message without it. A host with the
 * program's source can say where the span is by lines and columns instead
 * (see the manual's errors page).
 */
export class FlanRuntimeError extends FlanError {
  /** @type {string} The message, without the span's location. */
  #catalogMessage;

  /** @type {?ErrorSpan} The span, or `null` if there is none. */
  #span;

  /**
   * @type {?Problem} The problem, if the error is one the catalog of
   * problems has (see {@link ProblemCatalog}), else `null`.
   */
  #problem;

  /**
   * @type {*} The Flan `Error` this carries, if it is one thrown in a
   * program (or a problem caught as one), else `null`.
   */
  #value;

  /**
   * @type {?ReadonlyArray<ErrorFrame>} The frames of the built-ins the error
   * arose in, or `null` if that is not settled.
   */
  #builtIns;

  /**
   * @type {?{ name: string, source: string }} The built-in function the error
   * is of, or `null` if none is known.
   */
  #callee;

  /**
   * Constructs an instance. Use the static factories rather than calling
   * this directly.
   *
   * @param {string} message The message, without any location.
   * @param {{ cause?: *, span?: ?ErrorSpan, problem?: ?Problem,
   *   value?: *, builtIns?: ?ReadonlyArray<ErrorFrame>,
   *   callee?: ?{ name: string, source: string } }} [options]
   *   Options: the error's `cause`, if any; its `span`, or `null` (the
   *   default) for none; its `problem`, if it is a catalogued one, or `null`
   *   (the default); the Flan `Error` `value` it carries, or `null` (the
   *   default) for none; and its `builtIns` and `callee` (see the getters),
   *   each `null` by default.
   */
  constructor(message, options = {}) {
    const {
      span = null, problem = null, value = null, builtIns = null,
      callee = null, ...rest
    } = options;
    const location = (span === null)
      ? null
      : FlanRuntimeError.#locationOf(span);

    super((location === null) ? message : `${location}: ${message}`, rest);

    this.#catalogMessage = message;
    this.#span           = (span === null) ? null : Object.freeze({ ...span });
    this.#problem        = problem;
    this.#value          = value;
    this.#builtIns       = builtIns;
    this.#callee         = callee;
  }

  //
  // Instance members
  //

  /**
   * @returns {?ReadonlyArray<ErrorFrame>} The frames of the built-in methods
   * or functions the error arose in, between where it arose and the part of
   * the program which {@link #span} is of, innermost first: empty if it arose
   * in that part itself, and `null` if that is not settled, as it is when the
   * error leaves the call it arose in (see {@link #withSpan}).
   */
  get builtIns() {
    return this.#builtIns;
  }

  /**
   * @returns {?{ name: string, source: string }} The built-in function the
   * error is of, by its name and the import source which declares it, or
   * `null` if none is known (see {@link #forFunction}).
   */
  get callee() {
    return this.#callee;
  }

  /**
   * @returns {?Problem} The problem, if the error is one the catalog of
   * problems has, else `null`.
   */
  get problem() {
    return this.#problem;
  }

  /**
   * @returns {*} The Flan `Error` this carries, if it is one thrown in a
   * program (or a problem caught as one), else `null`.
   */
  get value() {
    return this.#value;
  }

  /**
   * @returns {string} The message, without the span's location: the text
   * the manual's catalog gives.
   */
  get catalogMessage() {
    return this.#catalogMessage;
  }

  /**
   * @returns {?ErrorSpan} The span of the part of the program being
   * evaluated when the problem arose, or `null` if there is none.
   */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @override */
  static NAME = 'FlanRuntimeError';

  /**
   * @type {WeakSet<FlanRuntimeError>} The errors whose location is settled
   * as none (see {@link #unlocated}).
   */
  static #UNLOCATED = new WeakSet();

  /**
   * An import whose source has no binding of the name it imports. Found
   * when the program is prepared, before anything is evaluated.
   *
   * @param {string} name The name, as the import writes it (the source's
   *   binding's, before any renaming).
   * @param {string} source The source, `<scheme>:<path>`.
   * @returns {FlanRuntimeError} The error.
   */
  static importNoName(name, source) {
    return FlanRuntimeError.ofProblem('ImportNoName', { name, source });
  }

  /**
   * A reference to a binding of a namespace import, `<namespace>.<name>`,
   * whose source has no binding of the name. Found when the program is
   * prepared, before anything is evaluated.
   *
   * @param {string} reference The reference, `<namespace>.<name>`, each part
   *   as a name is shown.
   * @param {string} name The name of the source's binding.
   * @param {string} source The source, `<scheme>:<path>`.
   * @returns {FlanRuntimeError} The error.
   */
  static importNoNamespaceName(reference, name, source) {
    return FlanRuntimeError.ofProblem('ImportNoNamespaceName',
      { reference, name, source });
  }

  /**
   * An import from a source which the context the program is prepared in
   * does not offer: one no context has, or one this one leaves out (`sys:`
   * in a user program, say). Found when the program is prepared, before
   * anything is evaluated.
   *
   * @param {string} source The source, `<scheme>:<path>`.
   * @returns {FlanRuntimeError} The error.
   */
  static importNoSource(source) {
    return FlanRuntimeError.ofProblem('ImportNoSource', { source });
  }

  /**
   * An import from one of a program's own modules which cannot be loaded. Found
   * as the code is loaded, before any of it is evaluated.
   *
   * @param {string} source The source, as the import writes it.
   * @param {?string} module The module's whole name, or `null` if that is not
   *   settled.
   * @param {string} why Why it cannot be, the end of the message, with its
   *   period.
   * @returns {FlanRuntimeError} The error.
   */
  static importNoModule(source, module, why) {
    return FlanRuntimeError.ofProblem('ImportNoModule',
      { source, module, why });
  }

  /**
   * An export of a module, `export module`, which cannot be. Found as {@link
   * #importNoModule} is.
   *
   * @param {string} module The module's whole name.
   * @param {string} why Why it cannot be, the end of the message, with its
   *   period.
   * @returns {FlanRuntimeError} The error.
   */
  static exportNoModule(module, why) {
    return FlanRuntimeError.ofProblem('ExportNoModule', { module, why });
  }

  /**
   * A variable reference in one of a program's own modules, whose name is that
   * of something which the program is granted. Found as {@link #importNoModule}
   * is.
   *
   * @param {string} reference The reference, as a program writes it.
   * @returns {FlanRuntimeError} The error.
   */
  static notGrantedToModule(reference) {
    return FlanRuntimeError.ofProblem('NotGrantedToModule', { reference });
  }

  /**
   * Something given to a vat's loader by a name which can't be added, or not
   * now.
   *
   * @param {string} name The whole name of the module or directory.
   * @param {string} why Why not, the end of the message, with its period.
   * @returns {FlanRuntimeError} The error.
   */
  static moduleNotAddable(name, why) {
    return FlanRuntimeError.ofProblem('ModuleNotAddable', { name, why });
  }

  /**
   * A bracket-form key on an indexable value which is not an `int`.
   *
   * @param {string} keyClassName The name of the key's class.
   * @returns {FlanRuntimeError} The error.
   */
  static indexNotInt(keyClassName) {
    return FlanRuntimeError.ofProblem('IndexNotInt',
      { className: keyClassName });
  }

  /**
   * An error which is a catalogued problem (see {@link ProblemCatalog}),
   * whose message the catalog renders from its facts. It becomes a Flan
   * `Error` where a program can catch it (see the manual's errors as
   * values).
   *
   * @param {string} name The problem's name.
   * @param {Readonly<Record<string, *>>} facts Its facts.
   * @returns {FlanRuntimeError} The error.
   */
  static ofProblem(name, facts) {
    const message = /** @type {string} */
      (ProblemCatalog.messageOf(name, facts));

    return new FlanRuntimeError(message, {
      problem: Object.freeze({ name, facts: Object.freeze({ ...facts }) })
    });
  }

  /**
   * A `throw` whose `cause` is not an `Error`.
   *
   * @param {string} className The name of the value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static throwCauseNotError(className) {
    return FlanRuntimeError.ofProblem('ThrowCauseNotError', { className });
  }

  /**
   * A `throw` with keyword arguments it does not take (it takes only `cause`
   * and `stack`), which only an AST built by other means than parsing can
   * have.
   *
   * @param {ReadonlyArray<string>} keys The keywords it does not take, every
   *   one it is given, in key order (see
   *   `BaseFabricValue.keysNotTaken()`).
   * @returns {FlanRuntimeError} The error.
   */
  static throwKeyword(keys) {
    return FlanRuntimeError.ofProblem('ThrowKeywordUnknown', { keys });
  }

  /**
   * A `throw` whose `stack` is not an `array`.
   *
   * @param {string} className The name of the value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static throwStackNotArray(className) {
    return FlanRuntimeError.ofProblem('ThrowStackNotArray', { className });
  }

  /**
   * A `throw` whose `stack` is an `array` which is not one of stack frames.
   *
   * @param {string} why What is wrong with it, as a clause (`it has ...`).
   * @returns {FlanRuntimeError} The error.
   */
  static throwStackNotWellFormed(why) {
    return FlanRuntimeError.ofProblem('ThrowStackNotWellFormed', { why });
  }

  /**
   * A `throw` of a value which is neither an `Error` nor a pickle, or a
   * braced `throw` (`throw { <problem>, ... }`) whose problem is not a
   * pickle.
   *
   * @param {string} className The name of the value's class.
   * @param {boolean} braced Whether the `throw` is the braced form.
   * @returns {FlanRuntimeError} The error.
   */
  static throwWrongValue(className, braced) {
    return FlanRuntimeError.ofProblem('ThrowWrongValue',
      { className, braced });
  }

  /**
   * The error which carries a Flan `Error` out of a program's evaluation,
   * with the error's message and the span of the first frame of its stack.
   *
   * @param {string} message The message (from the error's problem).
   * @param {?ErrorSpan} span The span, or `null` for none.
   * @param {*} value The Flan `Error`.
   * @returns {FlanRuntimeError} The error.
   */
  static carrying(message, span, value) {
    return new FlanRuntimeError(message, { span, value });
  }

  /**
   * An array longer than this implementation can hold, as a hole count in a
   * computed value can make one: an implementation limit, not a rule of Flan.
   *
   * @param {number} max The most elements an array can hold.
   * @returns {FlanRuntimeError} The error.
   */
  static arrayTooLong(max) {
    return FlanRuntimeError.ofProblem('ArrayTooLong', { max });
  }

  /**
   * A `blob` longer than one may be: a limit of the language, as an array's is.
   *
   * @param {number} max The most bytes a `blob` can hold.
   * @returns {FlanRuntimeError} The error.
   */
  static blobTooLong(max) {
    return FlanRuntimeError.ofProblem('BlobTooLong', { max });
  }

  /**
   * A `symbol` (a record key included) whose string is longer than a symbol
   * may be: a rule of the data model, not an implementation limit (see
   * `FlanSyntaxError.symbolTooLong()`, whose text this is).
   *
   * @param {number} max The most code points a symbol's string may have.
   * @returns {FlanRuntimeError} The error.
   */
  static symbolTooLong(max) {
    return FlanRuntimeError.ofProblem('SymbolTooLong', { max });
  }

  /**
   * An arithmetic operation on values of two classes.
   *
   * @param {string} verb What the operation does, as a verb: `add`,
   *   `subtract`, `multiply`, `divide`, `take the remainder of`, and so on.
   * @param {string} firstClassName The name of the first value's class.
   * @param {string} secondClassName The name of the second value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotCombineClasses(verb, firstClassName, secondClassName) {
    return FlanRuntimeError.ofProblem('OperandClassesDiffer',
      { verb, firstClassName, secondClassName });
  }

  /**
   * A coercion, `x as C`, of a value to a class which neither the value's
   * side nor the target's side converts it to.
   *
   * @param {string} className The name of the value's class.
   * @param {string} toClassName The name of the class it was to be
   *   converted to.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotConvert(className, toClassName) {
    return FlanRuntimeError.ofProblem('NotConvertible',
      { className, toClassName });
  }

  /**
   * A coercion, `x as C`, which the value's class has but which this value
   * cannot be converted by exactly (as a `float` which is not integral cannot
   * be an `int`).
   *
   * @param {string} className The name of the value's class.
   * @param {string} toClassName The name of the class it was to be
   *   converted to.
   * @param {string} why Why not, as a clause which states what the value is:
   *   `` `1.5` is not integral ``, and so on.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotConvertExactly(className, toClassName, why) {
    return FlanRuntimeError.ofProblem('NotConvertibleExactly',
      { className, toClassName, why });
  }

  /**
   * The right-hand side of a coercion, `x as C`, which is not a class.
   *
   * @param {string} className The name of the class of what was given.
   * @returns {FlanRuntimeError} The error.
   */
  static coercionTargetNotClass(className) {
    return FlanRuntimeError.ofProblem('AsTargetNotClass',
      { className });
  }

  /**
   * Rewords an error about a call of a method as the same error about a call
   * of a function of the same name: for a built-in function which checks its
   * arguments with the method argument errors' factories (which word the call
   * as `.<name>()`), so that its errors word the call as `<name>()`, as a call
   * of the function is written. Any other runtime error of the function's own
   * keeps its words. Either error records that it is the function's
   * ({@link #callee}).
   *
   * @param {*} error The error.
   * @param {string} name The function's name, which is the method's.
   * @param {string} source The import source which declares the function.
   * @returns {*} The error to throw.
   */
  static forFunction(error, name, source) {
    if (!(error instanceof FlanRuntimeError) || (error.problem === null)
        || (error.span !== null) || (error.value !== null)) {
      return error;
    }

    const { name: problemName, facts } = error.problem;
    const ofMethod =
      (facts.callee === 'method') && (facts.name === name);
    const result   = ofMethod
      ? FlanRuntimeError.ofProblem(problemName,
        { ...facts, callee: 'function' })
      : error;

    return new FlanRuntimeError(result.catalogMessage, {
      cause:   error,
      problem: result.problem,
      callee:  Object.freeze({ name, source })
    });
  }

  /**
   * A template's call of the intrinsic `interpolate` with a count of pieces
   * which is not one more than its count of holes: possible only in an AST
   * made otherwise than by parsing.
   *
   * @param {number} pieceCount How many literal pieces there are.
   * @param {number} holeCount How many holes there are.
   * @returns {FlanRuntimeError} The error.
   */
  static templateHoleCount(pieceCount, holeCount) {
    return FlanRuntimeError.ofProblem('TemplateHoleCount',
      { pieces: pieceCount, holes: holeCount });
  }

  /**
   * A template hole with the keyword `array` whose value is an `array` with
   * a hole.
   *
   * @param {number} hole The index of its first hole.
   * @param {number} templateHole Which of the template's holes it is
   *   (1-based).
   * @returns {FlanRuntimeError} The error.
   */
  static templateArrayHasHole(hole, templateHole) {
    return FlanRuntimeError.ofProblem('TemplateArrayHasHole',
      { templateHole, hole });
  }

  /**
   * A template hole with the keyword `array` whose `map` gave `void` for an
   * element.
   *
   * @param {number} element The element's index.
   * @param {number} templateHole Which of the template's holes it is
   *   (1-based).
   * @returns {FlanRuntimeError} The error.
   */
  static templateArrayMapVoid(element, templateHole) {
    return FlanRuntimeError.ofProblem('TemplateArrayMapVoid',
      { templateHole, index: element });
  }

  /**
   * A template hole with the keyword `array` whose value is not an `array`.
   *
   * @param {string} className The name of the value's class.
   * @param {number} templateHole Which of the template's holes it is
   *   (1-based).
   * @returns {FlanRuntimeError} The error.
   */
  static templateArrayNotArray(className, templateHole) {
    return FlanRuntimeError.ofProblem('TemplateArrayNotArray',
      { templateHole, className });
  }

  /**
   * A template's literal piece whose backslash escapes do not cook, as a
   * string's would not parse (in an AST made otherwise than by parsing).
   *
   * @param {string} why What is wrong, as a sentence.
   * @param {number} piece The piece's index.
   * @returns {FlanRuntimeError} The error.
   */
  static templateEscape(why, piece) {
    return FlanRuntimeError.ofProblem('TemplateEscapeNotWellFormed',
      { piece, why });
  }

  /**
   * A template hole with keyword arguments its directive (or, with none, the
   * default rendering) does not take.
   *
   * @param {?string} directive The hole's directive name, or `null` for none.
   * @param {ReadonlyArray<string>} keys The keywords it does not take, every
   *   one the hole gives, in key order (see
   *   `BaseFabricValue.keysNotTaken()`).
   * @param {number} templateHole Which of the template's holes it is
   *   (1-based).
   * @returns {FlanRuntimeError} The error.
   */
  static templateKeyword(directive, keys, templateHole) {
    return FlanRuntimeError.ofProblem('TemplateKeywordUnknown',
      { templateHole, directive, keys });
  }

  /**
   * A template hole's `maxWidth` which is less than its `minWidth`.
   *
   * @param {bigint} max The `maxWidth`.
   * @param {bigint} min The `minWidth`.
   * @param {number} templateHole Which of the template's holes it is
   *   (1-based).
   * @returns {FlanRuntimeError} The error.
   */
  static templateMaxBelowMin(max, min, templateHole) {
    return FlanRuntimeError.ofProblem('TemplateMaxBelowMin',
      { templateHole, min, max });
  }

  /**
   * A template hole with the directive `quote` whose value is neither a
   * `string` nor a `char`.
   *
   * @param {string} className The name of the value's class.
   * @param {number} templateHole Which of the template's holes it is
   *   (1-based).
   * @returns {FlanRuntimeError} The error.
   */
  static templateQuoteNotString(className, templateHole) {
    return FlanRuntimeError.ofProblem('TemplateQuoteNotString',
      { templateHole, className });
  }

  /**
   * A template hole whose directive name names no directive.
   *
   * @param {string} name The name.
   * @param {number} templateHole Which of the template's holes it is
   *   (1-based).
   * @returns {FlanRuntimeError} The error.
   */
  static templateUnknownDirective(name, templateHole) {
    return FlanRuntimeError.ofProblem('TemplateUnknownDirective',
      { templateHole, directive: name });
  }

  /**
   * A coercion, `x as C`, whose converting method (a value's `op as`, or a
   * class's `op as from`) produced a value which is not an instance of the
   * target class.
   *
   * @param {string} methodName The method's bare name (`op as` or
   *   `op as from`).
   * @param {string} toClassName The name of the class it was to convert to.
   * @param {string} className The name of the class of what the method
   *   produced.
   * @returns {FlanRuntimeError} The error.
   */
  static coercionWrongResult(methodName, toClassName, className) {
    return FlanRuntimeError.ofProblem('AsWrongResult',
      { methodName, toClassName, className });
  }

  /**
   * A division whose divisor is zero.
   *
   * @returns {FlanRuntimeError} The error.
   */
  static divisionByZero() {
    return FlanRuntimeError.ofProblem('DivisionByZero', {});
  }

  /**
   * A failure of the engine in parsing a program, its arguments, or its input,
   * in evaluating the program, or in writing its value or its AST: an error
   * which is not a `FlanError`, such as a stack overflow's `RangeError`, or an
   * internal error. It ends the vat whose program it arose in, and a host which
   * runs a program reports it as this. A stack overflow is the kind
   * `stackOverflow`, with no text of the engine's; any other failure is the
   * kind `other`, with the engine's own text. Neither the wording nor the
   * details are promised (see `EngineFailure` in the manual's errors page).
   *
   * @param {*} error The engine's error.
   * @returns {FlanRuntimeError} The error.
   */
  static engineFailure(error) {
    return FlanRuntimeError.#isStackOverflow(error)
      ? FlanRuntimeError.ofProblem('EngineFailure', { kind: 'stackOverflow' })
      : FlanRuntimeError.ofProblem('EngineFailure',
        { kind: 'other', message: String(error) });
  }

  /**
   * Indicates whether an error which an operation of the host's threw is the
   * engine's own, for running out of something such as its stack, and not the
   * host's report that the operation failed: a `RangeError`, or
   * SpiderMonkey's `InternalError`, without the `code` an error of a host's
   * has. One which is goes on as it is, rather than becoming an error which a
   * program can catch.
   *
   * @param {*} error What was thrown.
   * @returns {boolean} `true` if it is the engine's own.
   */
  static isEngineError(error) {
    const { code, name } = error ?? {};

    return ((name === 'RangeError') || (name === 'InternalError'))
      && (typeof code !== 'string');
  }

  /**
   * An exponentiation of an `int` whose exponent is negative, whose result
   * an `int` cannot hold.
   *
   * @param {bigint} exponent The exponent.
   * @returns {FlanRuntimeError} The error.
   */
  static negativeExponent(exponent) {
    return FlanRuntimeError.ofProblem('NegativeExponent', { exponent });
  }

  /**
   * The result of a `+` or a `-` of a `char` and an `int`, if it is not a code
   * point.
   *
   * @param {bigint} value The result.
   * @returns {FlanRuntimeError} The error.
   */
  static codePointOutOfRange(value) {
    return FlanRuntimeError.ofProblem('CodePointOutOfRange', { value });
  }

  /**
   * An `int` result whose magnitude has more bits than this implementation's
   * integers can: an implementation limit, as for a literal (see
   * `FlanSyntaxError.intTooLarge()`, whose text this is).
   *
   * @param {number} max The most bits an integer's magnitude can have.
   * @returns {FlanRuntimeError} The error.
   */
  static intTooLarge(max) {
    return FlanRuntimeError.ofProblem('IntTooLarge', { max });
  }

  /**
   * An intra-type comparison of values of two classes.
   *
   * @param {string} firstClassName The name of the first value's class.
   * @param {string} secondClassName The name of the second value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotCompareClasses(firstClassName, secondClassName) {
    return FlanRuntimeError.ofProblem('ComparedClassesDiffer',
      { firstClassName, secondClassName });
  }

  /**
   * An intra-type comparison of two quants of different units.
   *
   * @param {string} first The first quant's unit.
   * @param {string} second The second quant's unit.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotCompareUnits(first, second) {
    return FlanRuntimeError.ofProblem('ComparedUnitsDiffer', { first, second });
  }

  /**
   * Values whose comparison for equality goes deeper than is compared: an
   * implementation limit, not a rule of the data model.
   *
   * @param {number} max The most levels a comparison goes through.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotCompareTooDeep(max) {
    return FlanRuntimeError.ofProblem('ComparedTooDeep', { max });
  }

  /**
   * A value nested deeper than the format being written is read: an
   * implementation limit on the formats, not a rule of the data model.
   *
   * @param {number} max The most levels the format's reader takes.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotWriteTooDeep(max) {
    return FlanRuntimeError.ofProblem('WrittenTooDeep', { max });
  }

  /**
   * A value whose written text would be longer than this implementation can
   * hold as one string: an implementation limit, not a rule of the formats.
   *
   * @param {number} max The most UTF-16 code units a string can hold.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotWriteTooLong(max) {
    return FlanRuntimeError.ofProblem('WrittenTooLong', { max });
  }

  /**
   * Text, read as one string (a whole input, one of its lines, or a
   * program), which is longer than this implementation can hold as one: an
   * implementation limit, not a rule of the formats.
   *
   * @param {number} max The most UTF-16 code units a string can hold.
   * @returns {FlanRuntimeError} The error.
   */
  static textTooLong(max) {
    return FlanRuntimeError.ofProblem('TextTooLong', { max });
  }

  /**
   * The arguments of a call given as one array, where that array
   * has a hole: an argument is a value, and a hole is never made one.
   *
   * @param {number} index The index of the array's first hole.
   * @returns {FlanRuntimeError} The error.
   */
  static argsHaveHole(index) {
    return FlanRuntimeError.ofProblem('ArgsHaveHole', { index });
  }

  /**
   * A part of a computed value whose value is of a class its position does
   * not take, such as a record key which is neither a symbol nor a string.
   *
   * @param {string} partName What the part is, in words, such as `record
   *   key`; its first character is capitalized in the message if it is a
   *   lowercase ASCII letter.
   * @param {string|ReadonlyArray<string>} expectedClassNames The name of the
   *   class the part must be of, or the names of the classes it may be of,
   *   named in the message joined by `or`.
   * @param {string} actualClassName The name of its class.
   * @returns {FlanRuntimeError} The error.
   */
  static partWrongClass(partName, expectedClassNames, actualClassName) {
    const expected = (typeof expectedClassNames === 'string')
      ? [expectedClassNames]
      : expectedClassNames;

    return FlanRuntimeError.ofProblem('PartWrongClass',
      { part: partName, expected, className: actualClassName });
  }

  /**
   * A pickle under one of the standard pickle tags whose payload is not
   * one the tag takes, and so has no FVJ1 state.
   *
   * @param {StandardPayloadProblem} problem The problem.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1BadPayload(problem) {
    return FlanRuntimeError.ofProblem('Fvj1PayloadInvalid',
      { tag: problem.tag, detail: problem.detail });
  }

  /**
   * A pickle whose tag is one of the FVJ1 standard types that stand for
   * another of this implementation's types (`Bytes@1`, for a `blob`), and so
   * cannot be written as a pickle.
   *
   * @param {string} tag The tag.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1TagIsStandardType(tag) {
    return FlanRuntimeError.ofProblem('Fvj1TagIsStandardType', { tag });
  }

  /**
   * A pickle whose tag is the FVJ1 tag of one of the standard quant units
   * (`EpochDay@1`, for `epochDay`), which FVJ1 gives to a `quant`, and so
   * cannot be written as a pickle.
   *
   * @param {string} tag The tag.
   * @param {string} unit The unit whose tag it is.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1TagIsQuantForm(tag, unit) {
    return FlanRuntimeError.ofProblem('Fvj1TagIsQuantForm', { tag, unit });
  }

  /**
   * A `quant` whose unit is not one of the standard quant units, and so has no
   * FVJ1 form.
   *
   * @param {string} unit The unit.
   * @param {ReadonlyArray<string>} units The standard quant units.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1QuantUnitNotEncodable(unit, units) {
    return FlanRuntimeError.ofProblem('Fvj1QuantUnitUnsupported',
      { unit, units });
  }

  /**
   * A `quant` under one of the standard quant units whose value is not an
   * `int`, and so has no FVJ1 form.
   *
   * @param {string} unit The unit.
   * @param {string} className The name of the value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1QuantValueNotInt(unit, className) {
    return FlanRuntimeError.ofProblem('Fvj1QuantValueNotInt',
      { unit, className });
  }

  /**
   * A pickle whose tag does not fit the type tag syntax
   * (`(<prefix>.)*<name>@<version>`), and so cannot be written as FVJ1.
   *
   * @param {string} tag The tag.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1TagNotEncodable(tag) {
    return FlanRuntimeError.ofProblem('TagNotWritable',
      { formatName: 'fvj1', kind: 'pickle', tag });
  }

  /**
   * A hash whose algorithm tag does not fit the tag syntax
   * (`(<prefix>.)*<name>(@<version>)?`, the version required when there is
   * a prefix), and so cannot be written as FVJ1.
   *
   * @param {string} tag The tag.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1HashTagNotEncodable(tag) {
    return FlanRuntimeError.ofProblem('TagNotWritable',
      { formatName: 'fvj1', kind: 'hash', tag });
  }

  /**
   * A hash whose algorithm tag does not fit the tag syntax
   * (`(<prefix>.)*<name>(@<version>)?`, the version required when there is
   * a prefix), and so cannot be written as FVAL1.
   *
   * @param {string} tag The tag.
   * @returns {FlanRuntimeError} The error.
   */
  static fval1HashTagNotWritable(tag) {
    return FlanRuntimeError.ofProblem('TagNotWritable',
      { formatName: 'fval1', kind: 'hash', tag });
  }

  /**
   * A `quant` whose unit does not fit the tag syntax
   * (`(<prefix>.)*<name>(@<version>)?`, the version required when there is
   * a prefix), and so cannot be written as FVAL1.
   *
   * @param {string} unit The unit.
   * @returns {FlanRuntimeError} The error.
   */
  static fval1QuantUnitNotWritable(unit) {
    return FlanRuntimeError.ofProblem('QuantUnitNotWritable',
      { formatName: 'fval1', unit });
  }

  /**
   * A pickle whose tag does not fit the type tag syntax
   * (`(<prefix>.)*<name>@<version>`), and so cannot be written as FVAL1.
   *
   * @param {string} tag The tag.
   * @returns {FlanRuntimeError} The error.
   */
  static fval1PickleTagNotWritable(tag) {
    return FlanRuntimeError.ofProblem('TagNotWritable',
      { formatName: 'fval1', kind: 'pickle', tag });
  }

  /**
   * A value of a class FVAL1 has no form for.
   *
   * @param {string} className The name of the value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static fval1CannotWriteClass(className) {
    return FlanRuntimeError.ofProblem('ClassNotWritable',
      { formatName: 'fval1', className });
  }

  /**
   * A value of a class FVJ1 has no form for.
   *
   * @param {string} className The name of the value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static fvj1CannotWriteClass(className) {
    return FlanRuntimeError.ofProblem('ClassNotWritable',
      { formatName: 'fvj1', className });
  }

  /**
   * A value which a hash algorithm does not hash, because the algorithm is
   * not defined for values of its class (as `sha256` is defined only for
   * `blob`).
   *
   * @param {string} className The name of the value's class.
   * @param {string} name The algorithm name.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotHashClass(className, name) {
    return FlanRuntimeError.ofProblem('NotHashable',
      { className, algorithm: name });
  }

  /**
   * A string or a name with a split surrogate pair, which a hash algorithm has
   * no encoding of.
   *
   * @param {string} name The algorithm name.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotHashSplitSurrogatePair(name) {
    return FlanRuntimeError.ofProblem('SplitSurrogatePairNotHashable',
      { algorithm: name });
  }

  /**
   * A string or a name with a split surrogate pair, which the format being
   * written would read back as the pair.
   *
   * @param {string} formatName The format's name, such as `json`.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotWriteSplitSurrogatePair(formatName) {
    return FlanRuntimeError.ofProblem('SplitSurrogatePairNotWritable',
      { formatName });
  }

  /**
   * A value of a class JSON has no form for, for which the JSON writer
   * therefore throws this error rather than converting the value. Death
   * before confusion!
   *
   * @param {string} className The name of the value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static jsonCannotWriteClass(className) {
    return FlanRuntimeError.ofProblem('ClassNotWritable',
      { formatName: 'json', className });
  }

  /**
   * A float JSON has no number for (NaN or an infinity), for which the JSON
   * writer therefore throws this error rather than converting the float.
   *
   * @param {string} text The float's text, as Flan writes it.
   * @returns {FlanRuntimeError} The error.
   */
  static jsonCannotWriteFloat(text) {
    return FlanRuntimeError.ofProblem('JsonFloatNotWritable', { text });
  }

  /**
   * An array with holes, which JSON has no form for.
   *
   * @returns {FlanRuntimeError} The error.
   */
  static jsonCannotWriteHoles() {
    return FlanRuntimeError.ofProblem('JsonHolesNotWritable', {});
  }

  /**
   * A function called with the wrong number of arguments.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {number} expected How many arguments it takes.
   * @param {number} actual How many it was given.
   * @returns {FlanRuntimeError} The error.
   */
  static functionArgCount(name, expected, actual) {
    return FlanRuntimeError.ofProblem('ArgCount', {
      callee: 'function', name, min: expected, max: expected, actual
    });
  }

  /**
   * A function called with keyword arguments that it does not declare.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {ReadonlyArray<string>} keys The keywords it does not declare,
   *   every one the call gives, in key order (see
   *   `BaseFabricValue.keysNotTaken()`).
   * @returns {FlanRuntimeError} The error.
   */
  static functionNoKeyword(name, keys) {
    return FlanRuntimeError.ofProblem('KeywordUnknown',
      { callee: 'function', name, keys });
  }

  /**
   * A function called without a required keyword argument that it declares.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {string} key The keyword.
   * @returns {FlanRuntimeError} The error.
   */
  static functionMissingKeyword(name, key) {
    return FlanRuntimeError.ofProblem('KeywordMissing',
      { callee: 'function', name, key });
  }

  /**
   * A function with a rest argument called with fewer arguments than it
   * takes at least.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {number} least The fewest arguments it takes.
   * @param {number} actual How many it was given.
   * @returns {FlanRuntimeError} The error.
   */
  static functionArgCountAtLeast(name, least, actual) {
    return FlanRuntimeError.ofProblem('ArgCount',
      { callee: 'function', name, min: least, max: null, actual });
  }

  /**
   * A function with optional arguments called with a count of arguments
   * outside the range it takes.
   *
   * @param {?string} name The function's name, or `null` if it has none.
   * @param {number} least The fewest arguments it takes.
   * @param {number} most The most arguments it takes, more than `least`.
   * @param {number} actual How many it was given.
   * @returns {FlanRuntimeError} The error.
   */
  static functionArgCountRange(name, least, most, actual) {
    return FlanRuntimeError.ofProblem('ArgCount',
      { callee: 'function', name, min: least, max: most, actual });
  }

  /**
   * A method called without a keyword argument it requires.
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {string} key The keyword.
   * @returns {FlanRuntimeError} The error.
   */
  static methodMissingKeyword(name, key) {
    return FlanRuntimeError.ofProblem('KeywordMissing',
      { callee: 'method', name, key });
  }

  /**
   * A method called with keyword arguments which it does not take.
   *
   * @param {string} name The method's bare name (without the dot, and not
   *   quoted; the message quotes it if it is not an identifier).
   * @param {ReadonlyArray<string>} keys The keywords it does not take, every
   *   one the call gives, in key order (see
   *   `BaseFabricValue.keysNotTaken()`).
   * @returns {FlanRuntimeError} The error.
   */
  static methodNoKeyword(name, keys) {
    return FlanRuntimeError.ofProblem('KeywordUnknown',
      { callee: 'method', name, keys });
  }

  /**
   * A method called with the wrong number of arguments.
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {number} expected How many arguments it takes.
   * @param {number} actual How many it was given.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgCount(name, expected, actual) {
    return FlanRuntimeError.ofProblem('ArgCount', {
      callee: 'method', name, min: expected, max: expected, actual
    });
  }

  /**
   * A method which takes any number of arguments after its required ones,
   * called with fewer arguments than it takes at least.
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {number} least The fewest arguments it takes.
   * @param {number} actual How many it was given.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgCountAtLeast(name, least, actual) {
    return FlanRuntimeError.ofProblem('ArgCount',
      { callee: 'method', name, min: least, max: null, actual });
  }

  /**
   * A guard whose name refers to a mutable `let` variable (block, top-level,
   * instance, or static). Found when the program is prepared, before anything
   * is evaluated.
   *
   * @param {string} reference The name as Flan writes it (an identifier or
   *   `#ident("...")`).
   * @returns {FlanRuntimeError} The error.
   */
  static mutableGuard(reference) {
    return FlanRuntimeError.ofProblem('MutableGuard', { reference });
  }

  /**
   * An assignment to a name which is bound to a value, or to `void` (as a
   * `const`, an argument, or the environment binds one), rather than to a
   * variable (the binding a mutable declaration, `let`, makes). A parsed
   * program never makes one (the parser rejects such an assignment); an AST
   * built by other means may.
   *
   * @param {string} name The name, as a program writes a reference to it.
   * @returns {FlanRuntimeError} The error.
   */
  static notAVariable(name) {
    return FlanRuntimeError.ofProblem('NotAVariable', { reference: name });
  }

  /**
   * An expression which produced `void`, where a value is required.
   *
   * @param {string} use What the value was for, in words with their
   *   article, such as `a method argument` or `the receiver of a getter
   *   call`.
   * @returns {FlanRuntimeError} The error.
   */
  static voidFor(use) {
    return FlanRuntimeError.ofProblem('VoidUsed', { use });
  }

  /**
   * A function with a result guard whose body produced `void`.
   *
   * @returns {FlanRuntimeError} The error.
   */
  static voidResult() {
    return FlanRuntimeError.ofProblem('VoidResult', {});
  }

  /**
   * A method which takes a range of argument counts, called with a count
   * outside it.
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {number} least The fewest arguments it takes.
   * @param {number} most The most arguments it takes, more than `least`.
   * @param {number} actual How many it was given.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgCountRange(name, least, most, actual) {
    return FlanRuntimeError.ofProblem('ArgCount',
      { callee: 'method', name, min: least, max: most, actual });
  }

  /**
   * A string with an unpaired surrogate, given to be printed as text.
   *
   * @returns {FlanRuntimeError} The error.
   */
  static cannotPrintUnpairedSurrogate() {
    return FlanRuntimeError.ofProblem('UnpairedSurrogateNotPrintable', {});
  }

  /**
   * A read of an input stream which its source failed, as a host's input
   * does with an I/O error.
   *
   * @param {?string} objectName The stream's name, or `null` if it has none.
   * @param {string} problem What the source gave as the reason: for a
   *   host's input, its error code, such as `EIO`.
   * @returns {FlanRuntimeError} The error.
   */
  static inputReadFailed(objectName, problem) {
    return FlanRuntimeError.ofProblem('StreamReadFailed',
      { objectName, why: problem });
  }

  /**
   * A read of a rewindable input stream that would look past an active mark's
   * `maxBytes` limit.
   *
   * @param {number|bigint} limit The mark's byte limit.
   * @returns {FlanRuntimeError} The error.
   */
  static markLimitExceeded(limit) {
    return FlanRuntimeError.ofProblem('MarkLimitExceeded', { limit });
  }

  /**
   * A `.rewind()` call on a stream mark that has already been released or
   * invalidated by rewinding to an earlier mark.
   *
   * @returns {FlanRuntimeError} The error.
   */
  static markReleased() {
    return FlanRuntimeError.ofProblem('MarkReleased', {});
  }

  /**
   * A use of a stream which the program has closed: a read of an input
   * stream, or a write to an output stream.
   *
   * @param {?string} objectName The stream's name, or `null` if it has none.
   * @param {boolean} input Whether it is an input stream (read from) rather
   *   than an output stream (written to).
   * @returns {FlanRuntimeError} The error.
   */
  static streamClosed(objectName, input) {
    return FlanRuntimeError.ofProblem('StreamClosed',
      { objectName, kind: input ? 'input' : 'output' });
  }

  /**
   * A data format `.reader()` given a plain `InputStream` instead of a
   * `RewindableInputStream`.
   *
   * @returns {FlanRuntimeError} The error.
   */
  static streamNotRewindable() {
    return FlanRuntimeError.ofProblem('StreamNotRewindable', {});
  }

  /**
   * A read of a `FormatReader` or `RewindableInputStream` whose earlier read
   * was stopped partway by a crash or `Ctrl-C` in an interactive session.
   *
   * @param {?string} objectName The underlying stream's name, or `null` if it
   *   has none.
   * @param {boolean} reader Whether the target is a `FormatReader` rather than
   *   a `RewindableInputStream`.
   * @returns {FlanRuntimeError} The error.
   */
  static streamReadStopped(objectName, reader) {
    return FlanRuntimeError.ofProblem('StreamReadStopped',
      { objectName, kind: reader ? 'reader' : 'stream' });
  }

  /**
   * A write to an output stream which failed where the output goes, as a
   * host's output does with an I/O error.
   *
   * @param {?string} objectName The stream's name, or `null` if it has none.
   * @param {string} problem What the output gave as the reason: for a
   *   host's output, its error code, such as `ENOSPC`.
   * @returns {FlanRuntimeError} The error.
   */
  static outputWriteFailed(objectName, problem) {
    return FlanRuntimeError.ofProblem('StreamWriteFailed',
      { objectName, why: problem });
  }

  /**
   * A read of an input of a command-line tool (its input values, a program
   * file, an option file) which the input failed, as a host's input does
   * with an I/O error. The tool names the input before the message.
   *
   * @param {string} problem What the input gave as the reason: for a
   *   host's input, its error code, such as `EIO`.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotRead(problem) {
    return FlanRuntimeError.ofProblem('ReadFailed', { why: problem });
  }

  /**
   * A file which a command-line tool cannot open, to read or to write. The
   * tool names the file before the message.
   *
   * @param {?string} [problem] What the host gave as the reason: its error
   *   code, such as `ENOENT`; or `null` if it gave none.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotOpenFile(problem = null) {
    return FlanRuntimeError.ofProblem('FileOpenFailed', { why: problem });
  }

  /**
   * A path of which the host cannot tell what is there.
   *
   * @param {?string} [problem] What the host gave as the reason: its error
   *   code, such as `EACCES`; or `null` if it gave none.
   * @returns {FlanRuntimeError} The error.
   */
  static cannotGetFileStatus(problem = null) {
    return FlanRuntimeError.ofProblem('FileStatFailed', { why: problem });
  }

  /**
   * An option (print, or a keyword argument) which the chosen format does
   * not take.
   *
   * @param {string} key The option's key.
   * @param {string} formatName The format's name.
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionClass}).
   * @returns {FlanRuntimeError} The error.
   */
  static optionNotForFormat(key, formatName, subject) {
    return FlanRuntimeError.ofProblem('OptionNotForFormat',
      { subject, key, formatName });
  }

  /**
   * An option (print, or a keyword argument) which another option given
   * excludes.
   *
   * @param {string} key The option's key.
   * @param {string} other The other option, as written in the message (a
   *   key, or a key and its value, such as `layout: @compact`).
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionClass}).
   * @returns {FlanRuntimeError} The error.
   */
  static optionWithOption(key, other, subject) {
    return FlanRuntimeError.ofProblem('OptionExcluded',
      { subject, key, other });
  }

  /**
   * An option (print, `--tty`, or a keyword argument) whose value is of the
   * wrong class.
   *
   * @param {string} key The option's key.
   * @param {Array<string>} expectedClassNames The names of the classes the
   *   value may be of, one or two.
   * @param {string} actualClassName The name of its class.
   * @param {string} subject What the options are of, which every caller
   *   states: `print` for print options (`fvi`'s and `flan`'s own, and those
   *   checked as a value is printed), `keyword` for a method's keyword
   *   arguments, or another name for another options record read by the
   *   same rules (`tty`, for `--tty`), written as it is, after "The", where
   *   it starts a sentence.
   * @returns {FlanRuntimeError} The error.
   */
  static optionClass(key, expectedClassNames, actualClassName, subject) {
    return FlanRuntimeError.ofProblem('OptionWrongClass',
      {
        subject, key, expected: expectedClassNames, className: actualClassName
      });
  }

  /**
   * An option whose value is of the right type and is not one the option
   * takes, such as a width out of range: the counterpart of
   * {@link FlanRuntimeError.methodArgValue} for an option.
   *
   * @param {string} key The option's key.
   * @param {string} expected What the value must be, as it reads after
   *   "must be".
   * @param {string} actual What it is, as it reads after "got".
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionClass}).
   * @returns {FlanRuntimeError} The error.
   */
  static optionWrongValue(key, expected, actual, subject) {
    return FlanRuntimeError.ofProblem('OptionWrongValue',
      { subject, key, expected, actual });
  }

  /**
   * An option whose value is of the right type and is not well-formed as
   * what the option takes, where what is wrong with it is a sentence of its
   * own, such as a palette record which is not one: the counterpart of
   * {@link FlanRuntimeError.methodArgProblem} for an option.
   *
   * @param {string} key The option's key.
   * @param {string} expected What the value must be, as it reads after
   *   "must be".
   * @param {string} why What is wrong with it, as a sentence of its own.
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionClass}).
   * @returns {FlanRuntimeError} The error.
   */
  static optionNotWellFormed(key, expected, why, subject) {
    return FlanRuntimeError.ofProblem('OptionNotWellFormed',
      { subject, key, expected, why });
  }

  /**
   * A keyword argument whose value is of the right type and is not well-formed
   * as what it takes, such as the `array` of a template hole with no `sep`.
   *
   * @param {string} key The keyword.
   * @param {string} why What is wrong with it, as a clause which refers to it
   *   as "it": "it has no `sep`.", say.
   * @returns {FlanRuntimeError} The error.
   */
  static keywordNotWellFormed(key, why) {
    return FlanRuntimeError.ofProblem('OptionNotWellFormed',
      { subject: 'keyword', key, expected: null, why });
  }

  /**
   * An option (or a keyword argument) whose value is an integer that may
   * not be negative and is: the keyword argument `from` of the search
   * methods. The counterpart of {@link FlanRuntimeError.methodArgNegative}
   * for an option.
   *
   * @param {string} key The option's key.
   * @param {bigint} value The value given.
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionClass}).
   * @returns {FlanRuntimeError} The error.
   */
  static optionNegative(key, value, subject) {
    return FlanRuntimeError.ofProblem('OptionNegative',
      { subject, key, value });
  }

  /**
   * A palette which names `border`, to print by at no width limit: a border
   * is drawn at the output width.
   *
   * @returns {FlanRuntimeError} The error.
   */
  static printBorderNeedsWidth() {
    return FlanRuntimeError.ofProblem('BorderWithoutWidth', {});
  }

  /**
   * A `color` option's name (a color depth, or one of the names beside the
   * depths) which is not one there is.
   *
   * @param {string} name The name given.
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionClass}).
   * @returns {FlanRuntimeError} The error.
   */
  static unknownPrintColor(name, subject) {
    return FlanRuntimeError.ofProblem('ColorUnknown', { subject, name });
  }

  /**
   * A print width given as a symbol which is not the one there is.
   *
   * @param {string} name The name given.
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionClass}).
   * @returns {FlanRuntimeError} The error.
   */
  static unknownPrintWidth(name, subject) {
    return FlanRuntimeError.ofProblem('WidthUnknown', { subject, name });
  }

  /**
   * A print format which is not one there is.
   *
   * @param {string} name The name given.
   * @returns {FlanRuntimeError} The error.
   */
  static unknownPrintFormat(name) {
    return FlanRuntimeError.ofProblem('PrintFormatUnknown', { name });
  }

  /**
   * A print layout which is not one there is.
   *
   * @param {string} name The name given.
   * @returns {FlanRuntimeError} The error.
   */
  static unknownPrintLayout(name) {
    return FlanRuntimeError.ofProblem('PrintLayoutUnknown', { name });
  }

  /**
   * Options (print, `--tty`, or keyword arguments) which are not ones there
   * are.
   *
   * @param {ReadonlyArray<string>} keys The keys given which are not options,
   *   every one, in key order (see `BaseFabricValue.keysNotTaken()`).
   * @param {string} subject What the options are of (see
   *   {@link FlanRuntimeError.optionClass}).
   * @returns {FlanRuntimeError} The error.
   */
  static unknownOption(keys, subject) {
    return FlanRuntimeError.ofProblem('OptionUnknown', { subject, keys });
  }

  /**
   * A way for `string` input to split into strings, for the data format
   * `string`'s `read`, which is not one there is.
   *
   * @param {string} name The name given.
   * @returns {FlanRuntimeError} The error.
   */
  static unknownReadSplit(name) {
    return FlanRuntimeError.ofProblem('ReadSplitUnknown', { name });
  }

  /**
   * A call of a breaker's `break` after the evaluation which made it has
   * finished, so there is no evaluation left for it to end. The wording depends
   * only on the name the breaker is bound to: a `return` names its function
   * call, a `break` or `continue` its loop (whichever form made it), `exit` (a
   * vat's exit breaker) the program, and any other breaker its `block` (which a
   * named `break` ends).
   *
   * @param {?string} [breakerName] The name the breaker is bound to (e.g.
   *   `break return`), or `null` (the default) if unknown.
   * @returns {FlanRuntimeError} The error.
   */
  static breakerFinished(breakerName = null) {
    return FlanRuntimeError.ofProblem('BreakerFinished', { breakerName });
  }

  /**
   * A method argument of a class the method does not take.
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {number} index Which argument (1-based).
   * @param {string|Array<string>} expectedClassNames The name of the class
   *   the argument must be of, or the names of the classes it may be of,
   *   given joined by `or`.
   * @param {string} actualClassName The name of its class.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgClass(name, index, expectedClassNames, actualClassName) {
    const expected = (typeof expectedClassNames === 'string')
      ? [expectedClassNames]
      : expectedClassNames;

    return FlanRuntimeError.ofProblem('ArgWrongClass',
      { callee: 'method', name, index, expected, className: actualClassName });
  }

  /**
   * A result of the function given to a method (as to `map`) which is not
   * what the method needs of it.
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {string} expected What the result must be, in words with their
   *   article, such as ``an `int` from 0 to 255``.
   * @param {string} got What it was instead, in words, such as `` `void` ``
   *   or ``a value of class `String` ``.
   * @returns {FlanRuntimeError} The error.
   */
  static methodFunctionResult(name, expected, got) {
    return FlanRuntimeError.ofProblem('GivenFunctionResult',
      { callee: 'method', name, expected, actual: got });
  }

  /**
   * A result of the function given to a built-in function (as to `from()` in
   * `core:guards`) which is not what the function needs of it.
   *
   * @param {string} name The function's name.
   * @param {string} expected What the result must be, in words with their
   *   article, such as ``a `Boolean` ``.
   * @param {string} got What it was instead, in words, such as `` `void` ``
   *   or ``a value of class `Int` ``.
   * @returns {FlanRuntimeError} The error.
   */
  static functionFunctionResult(name, expected, got) {
    return FlanRuntimeError.ofProblem('GivenFunctionResult',
      { callee: 'function', name, expected, actual: got });
  }

  /**
   * A result of a protocol method (such as a custom guard's `.accepts()`)
   * which is not what the protocol requires.
   *
   * @param {string} methodName The method's bare name, without the dot.
   * @param {string} expected What the result must be, in words with their
   *   article, such as ``a `Boolean` ``.
   * @param {string} got What it was instead, in words, such as `` `void` ``
   *   or ``a value of class `Int` ``.
   * @returns {FlanRuntimeError} The error.
   */
  static methodResult(methodName, expected, got) {
    return FlanRuntimeError.ofProblem('MethodResult',
      { methodName, expected, actual: got });
  }

  /**
   * A method argument which is an integer less than 0, where the method
   * takes a count or an index.
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {number} index The argument's position, 1-based.
   * @param {bigint} value The argument's value.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgNegative(name, index, value) {
    return FlanRuntimeError.ofProblem('ArgNegative',
      { callee: 'method', name, index, value });
  }

  /**
   * A method argument which is an integer outside the range the method
   * takes (as an exit status must be from 0 to 255).
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {number} index The argument's position, 1-based.
   * @param {bigint} least The least value it may have.
   * @param {bigint} most The greatest value it may have.
   * @param {bigint} value The argument's value.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgRange(name, index, least, most, value) {
    return FlanRuntimeError.ofProblem('ArgOutOfRange',
      { callee: 'method', name, index, min: least, max: most, value });
  }

  /**
   * A method argument, an array, which has a hole where the method takes
   * only elements (as a sequence to search for).
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {number} index The argument's position, 1-based.
   * @param {number} holeIndex The index of the argument's first hole.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgHole(name, index, holeIndex) {
    return FlanRuntimeError.ofProblem('ArgHasHole',
      { callee: 'method', name, index, hole: holeIndex });
  }

  /**
   * A method argument of the right type which is not a value the method
   * takes in that place, such as a `symbol` which names no mode where a mode is
   * expected.
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {number} index The argument's position, 1-based.
   * @param {string} expected What the argument must be, as it reads after
   *   "must be" (e.g. `a guard`).
   * @param {string} got What it is, as it reads after "got".
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgValue(name, index, expected, got) {
    return FlanRuntimeError.ofProblem('ArgWrongValue',
      { callee: 'method', name, index, expected, actual: got });
  }

  /**
   * A method argument of the right type which is not well-formed as what
   * the method takes in that place, where what is wrong with it is a
   * problem of its own, such as a palette record with a color which is not
   * a color: the counterpart of {@link FlanRuntimeError.optionNotWellFormed}
   * with a `:` for an argument.
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {number} index The argument's position, 1-based.
   * @param {string} expected What the argument must be, as it reads after
   *   "must be" (e.g. `a palette record`).
   * @param {string} problem What is wrong with it, as a sentence of its
   *   own (e.g. an argument error's message).
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgProblem(name, index, expected, problem) {
    return FlanRuntimeError.ofProblem('ArgNotWellFormed',
      { callee: 'method', name, index, expected, why: problem });
  }

  /**
   * A method which takes its arguments in pairs, called with an odd number of
   * them (other than one, for a method which also takes one alone).
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {number} actual How many arguments it was given.
   * @param {boolean} [single] Whether the method also takes one argument
   *   alone. Default `false`.
   * @returns {FlanRuntimeError} The error.
   */
  static methodArgsUnpaired(name, actual, single = false) {
    return FlanRuntimeError.ofProblem('ArgsUnpaired',
      { callee: 'method', name, actual, single });
  }

  /**
   * A value which is not a class where an operator needs one: a `new`
   * (`new <class>(<args>)`, a call of the method `op new`) of it, or the right
   * of an `instanceof`.
   *
   * @param {string} className The name of the value's class.
   * @param {string} operator The operator: `new` or `instanceof`.
   * @returns {FlanRuntimeError} The error.
   */
  static notAClass(className, operator) {
    return FlanRuntimeError.ofProblem('NotAClass',
      { className, operator });
  }

  /**
   * An item which a guard (such as a class) does not accept, where it must: a
   * call of the guard's method `assertAccepts`.
   *
   * @param {string} guardName The guard's name.
   * @param {string} className The name of the item's class.
   * @returns {FlanRuntimeError} The error.
   */
  static notAccepted(guardName, className) {
    return FlanRuntimeError.ofProblem('NotAccepted',
      { guardName, className });
  }

  /**
   * An item which a span-identified built-in guard does not accept, where it
   * must: a call of the guard's method `assertAccepts`.
   *
   * @param {ErrorSpan} span The span where the guard was made.
   * @param {string} className The name of the item's class.
   * @returns {FlanRuntimeError} The error.
   */
  static notAcceptedAt(span, className) {
    return FlanRuntimeError.ofProblem('NotAccepted',
      { span, className });
  }

  /**
   * A `new` (`new <class>(<args>)`, a call of the class's method `op new`)
   * of a class which makes no instances that way: an abstract class
   * (`Any`, `Value`, `Object`), the class of a data type, or a class of
   * objects which only the system makes.
   *
   * @param {string} className The class's name.
   * @returns {FlanRuntimeError} The error.
   */
  static notConstructable(className) {
    return FlanRuntimeError.ofProblem('NotConstructable',
      { className });
  }

  /**
   * A class which defines a method (or a static method) that a class over it
   * declares `final`, which no class under that one may define; found as
   * the class is made.
   *
   * @param {string} className The class's name.
   * @param {string} name The method's name.
   * @param {string} superclassName The name of the class which declares the
   *   method `final`.
   * @param {boolean} [isStatic] Whether it is a static method; `false` by
   *   default.
   * @returns {FlanRuntimeError} The error.
   */
  static methodNotOverridable(className, name, superclassName,
      isStatic = false) {
    /** @type {Record<string, *>} */
    const facts = { className, name, superclassName };

    if (isStatic) {
      facts.static = true;
    }

    return FlanRuntimeError.ofProblem('MethodNotOverridable', facts);
  }

  /**
   * A class statement whose superclass (what its `extends` expression gives)
   * is a class which no class may extend: one declared `final`, a built-in
   * class (all but `Object` are final), or a metaclass; or `Value`, `Any`,
   * `DataFormat`, or `InputStream`, which are sealed (only built-in classes are
   * under them).
   *
   * @param {string} className The superclass's name.
   * @param {boolean} [sealed] Whether the class is sealed, not final;
   *   `false` by default.
   * @returns {FlanRuntimeError} The error.
   */
  static notExtendable(className, sealed = false) {
    return FlanRuntimeError.ofProblem('NotExtendable',
      sealed ? { className, sealed: true } : { className });
  }

  /**
   * A use of a name of a run of function and class statements, by a class
   * statement's superclass expression, before the name's definition is
   * evaluated: the run's definitions are evaluated in order, and a class's
   * superclass expression as its class is.
   *
   * @param {string} reference The reference to the name, as a program writes
   *   it.
   * @returns {FlanRuntimeError} The error.
   */
  static definitionNotEvaluated(reference) {
    return FlanRuntimeError.ofProblem('DefinitionNotEvaluated',
      { reference });
  }

  /**
   * A call of a superclass's method, `super.<name>` (or a call of it), which
   * the superclass has none of.
   *
   * @param {string} className The superclass's name.
   * @param {string} name The method's name (`get <name>` for a getter).
   * @returns {FlanRuntimeError} The error.
   */
  static superLacksMethod(className, name) {
    return FlanRuntimeError.ofProblem('SuperLacksMethod',
      { className, name });
  }

  /**
   * A call of a value whose class does not have the method `op ()`.
   *
   * @param {string} className The name of the value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static notCallable(className) {
    return FlanRuntimeError.ofProblem('NotCallable', { className });
  }

  /**
   * A getter call, a method call, a bracket form, or a call whose receiver
   * is an object which does not have the method the form calls. Which methods
   * an object has depends on the object and not on its type, so the message
   * names the object, if it has a name, and the method.
   *
   * @param {string} kind What was applied: `getter`, `method`, `bracket`,
   *   `slice`, or `call`.
   * @param {?string} objectName The object's name, or `null` if it has
   *   none.
   * @param {?string} name For a getter call and a method call, the bare
   *   name in it (the message quotes it if it is not an identifier); for a
   *   slice form, the method's name (`op [..]` or `op [..!]`); otherwise
   *   `null`.
   * @returns {FlanRuntimeError} The error.
   */
  static objectLacksMethod(kind, objectName, name) {
    return FlanRuntimeError.ofProblem('ObjectLacksMethod',
      { form: kind, objectName, name });
  }

  /**
   * A slice form on a value whose class has no slice form.
   *
   * @param {string} className The name of the value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static notSliceable(className) {
    return FlanRuntimeError.ofProblem('NotSliceable', { className });
  }

  /**
   * A slice's end which is less than its start.
   *
   * @param {bigint} start The start.
   * @param {bigint} end The end.
   * @returns {FlanRuntimeError} The error.
   */
  static sliceEndBeforeStart(start, end) {
    return FlanRuntimeError.ofProblem('SliceEndBeforeStart', { start, end });
  }

  /**
   * A slice's start or end which is not an `int`.
   *
   * @param {number} index Which bound: 1 for the start, 2 for the end.
   * @param {string} className The name of the bound's class.
   * @returns {FlanRuntimeError} The error.
   */
  static sliceNotInt(index, className) {
    const bound = (index === 1) ? 'start' : 'end';

    return FlanRuntimeError.ofProblem('SliceBoundNotInt', { bound, className });
  }

  /**
   * A slice's start which is negative.
   *
   * @param {bigint} start The start.
   * @returns {FlanRuntimeError} The error.
   */
  static sliceStartNegative(start) {
    return FlanRuntimeError.ofProblem('SliceStartNegative', { start });
  }

  /**
   * A bracket-form access on a value whose class has no bracket form.
   *
   * @param {string} className The name of the value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static notIndexable(className) {
    return FlanRuntimeError.ofProblem('NotIndexable', { className });
  }

  /**
   * A bracket-form key on a record which is neither a symbol nor a string.
   *
   * @param {string} keyClassName The name of the key's class.
   * @returns {FlanRuntimeError} The error.
   */
  static recordKeyWrongClass(keyClassName) {
    return FlanRuntimeError.ofProblem('RecordKeyWrongClass',
      { className: keyClassName });
  }

  /**
   * A hash algorithm name which Flan does not define.
   *
   * @param {string} name The algorithm name.
   * @returns {FlanRuntimeError} The error.
   */
  static unknownHashAlgorithm(name) {
    return FlanRuntimeError.ofProblem('HashAlgorithmUnknown',
      { algorithm: name });
  }

  /**
   * A use of an object of a user-defined class (a call of one of its
   * methods, a getter included, or of `super.<name>` on it) before its
   * construction is complete: before `new` returns it; or a use of a
   * user-defined class itself (a call of one of its static methods, or a
   * read of its private static state from outside its own static code)
   * before its static initialization is complete. It ends the run (see
   * `ProblemCatalog.endsRun()`).
   *
   * @param {string} className The class's name: the object's class's, or the
   *   class's own.
   * @param {boolean} [isClass] Whether it is the class itself which is not
   *   ready; `false` (the default) for an object of it.
   * @returns {FlanRuntimeError} The error.
   */
  static objectNotReady(className, isClass = false) {
    return FlanRuntimeError.ofProblem('ObjectNotReady',
      isClass ? { className, static: true } : { className });
  }

  /**
   * A read of a variable of a user-defined class before the class's
   * construction (or static initialization) has assigned it, or an assignment
   * of it by other code before then. It ends the run (see
   * `ProblemCatalog.endsRun()`).
   *
   * @param {string} reference The reference to the variable, as a program
   *   writes it.
   * @param {boolean} isStatic Whether it is a static variable.
   * @param {boolean} isMemberClass Whether it is a member class's name, which
   *   is assigned as the member class is made.
   * @param {boolean} isSet Whether it is an assignment, and not a read.
   * @returns {FlanRuntimeError} The error.
   */
  static variableNotAssigned(reference, isStatic, isMemberClass, isSet) {
    return FlanRuntimeError.ofProblem('VariableNotAssigned', {
      reference,
      ...(isSet ? { assignment: true } : {}),
      ...(isMemberClass ? { memberClass: true } : {}),
      ...(isStatic ? { static: true } : {})
    });
  }

  /**
   * A variable reference whose name is not bound in the environment the
   * expression is evaluated in.
   *
   * @param {string} reference The reference, as a program writes it: the
   *   name, or the `#ident("<name>")` form for a name which is not written
   *   as a variable by itself.
   * @param {?ErrorSpan} [span] The span of the reference, as a fact of the
   *   problem, for a reference in a program other than the one the error is
   *   located in (one a vat is made of); `null` (the default) for none.
   * @returns {FlanRuntimeError} The error.
   */
  static unboundVariable(reference, span = null) {
    return FlanRuntimeError.ofProblem('UnboundVariable', { reference, span });
  }

  /**
   * Gets the hint an unbound variable's error gives for one of the few
   * names which a program might be written to use as if it had them: what to
   * use instead, to add to the message just before its final period.
   *
   * @param {string} name The name.
   * @returns {string} The hint, beginning with `; `, or `''` for a name
   *   which is not one of those.
   */
  static unboundHintOf(name) {
    return ProblemCatalog.unboundHintOf(name);
  }

  /**
   * A getter call whose getter the value's class does not have.
   *
   * @param {string} name The bare name in the getter call, without the dot
   *   (the message quotes it if it is not an identifier).
   * @param {string} className The name of the value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static unsupportedGetter(name, className) {
    return FlanRuntimeError.ofProblem('ClassLacksGetter',
      { name, className });
  }

  /**
   * A method which the value's class does not have.
   *
   * @param {string} name The method's bare name, without the dot (the
   *   message quotes it if it is not an identifier).
   * @param {string} className The name of the value's class.
   * @returns {FlanRuntimeError} The error.
   */
  static unsupportedMethod(name, className) {
    return FlanRuntimeError.ofProblem('ClassLacksMethod',
      { name, className });
  }

  /**
   * Gets an error which is another but for where it is located, whatever
   * location that one has: for one which arose in the system's own Flan code,
   * to be located where the program called that.
   *
   * @param {FlanRuntimeError} error The error, which carries no Flan `Error`.
   * @param {?ErrorSpan} span The span, or `null` for no location at all.
   * @returns {FlanRuntimeError} The error to throw.
   */
  static relocated(error, span) {
    const result = new FlanRuntimeError(error.catalogMessage,
      { cause: error, span, problem: error.problem, builtIns: error.builtIns });

    FlanRuntimeError.unlocated(result);

    return result;
  }

  /**
   * Marks an error, if it is a runtime error with no span, as one whose
   * location is settled as none (one which no outer part locates, see
   * {@link #withSpan}): an error which ends the run, leaving a function
   * with no span and none of whose nodes had one to give it (code which a
   * desugaring made, such as a top-level program's writing of its
   * results), is located as the function's frame is, by nothing.
   *
   * @param {*} error The error.
   */
  static unlocated(error) {
    if ((error instanceof FlanRuntimeError) && (error.span === null)) {
      FlanRuntimeError.#UNLOCATED.add(error);
    }
  }

  /**
   * Gets an error with the given span: the error itself if it has a span
   * already (the span of where it arose, which no outer part replaces), if
   * its location is settled as none (see {@link #unlocated}), or if there is
   * no span to give it, or if it is not a runtime error; and otherwise a new
   * one with the same message, the span, and the error as its `cause`. A
   * syntax error, whose location is in the text it is about, notes the span
   * as its call's (see `FlanSyntaxError.withCallSpan()`).
   *
   * As the span is, the frames of the built-ins the error arose in
   * ({@link #builtIns}) are given by the innermost part which has them to give,
   * and not replaced after.
   *
   * @param {*} error The error.
   * @param {?ErrorSpan} span The span, or `null` for none.
   * @param {?ReadonlyArray<ErrorFrame>} [builtIns] The frames of the built-ins
   *   the error arose in, or `null` (the default) not to settle that.
   * @returns {*} The error to throw.
   */
  static withSpan(error, span, builtIns = null) {
    if (error instanceof FlanSyntaxError) {
      return FlanSyntaxError.withCallSpan(error, span, builtIns);
    } else if (!(error instanceof FlanRuntimeError)
        || (error.span !== null) || (error.value !== null)
        || FlanRuntimeError.#UNLOCATED.has(error)) {
      // An error which carries a Flan `Error` has its location from the
      // error's stack, or none if the stack is empty.
      return error;
    }

    const settled = error.builtIns ?? builtIns;

    if ((span === null) && (settled === error.builtIns)) {
      return error;
    }

    return new FlanRuntimeError(error.catalogMessage,
      { cause: error, span, problem: error.problem, builtIns: settled });
  }

  /**
   * Indicates whether an engine's error is a stack overflow, by the engine's
   * own words for one, there being no standard error for it: V8's and
   * JavaScriptCore's `RangeError` "Maximum call stack size exceeded", and
   * SpiderMonkey's `InternalError` "too much recursion".
   *
   * @param {*} error The engine's error.
   * @returns {boolean} `true` if it is a stack overflow.
   */
  static #isStackOverflow(error) {
    if (!(error instanceof Error)) {
      return false;
    }

    const { name, message } = error;

    return ((name === 'RangeError')
        && message.startsWith('Maximum call stack size exceeded'))
      || ((name === 'InternalError') && (message === 'too much recursion'));
  }

  /**
   * Gets the location a message begins with, for a span:
   * `<path>@<start>+<length>`, or as much of that as the span has (no
   * `+<length>` for a length which is absent or `0`), or `null` if it has
   * no start, and no path or an empty one. The path is as it is but for the
   * characters which are not graphic (see `MessageText.visibleOf()`).
   *
   * @param {ErrorSpan} span The span.
   * @returns {?string} The location, or `null` for none.
   */
  static #locationOf(span) {
    const given  = span.path ?? null;
    const path   = (given === null) ? null : MessageText.visibleOf(given);
    const start  = span.start ?? null;
    const length = span.length ?? 0;

    if (start === null) {
      return (path === '') ? null : path;
    }

    const where = `${path ?? ''}@${start}`;

    return (length > 0) ? `${where}+${length}` : where;
  }


  static {
    Object.freeze(this);
  }
}
