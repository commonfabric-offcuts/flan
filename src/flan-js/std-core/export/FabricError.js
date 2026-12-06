import { DebugStringifier } from '@this/codec-debug';
import {
  BaseFabricValue, FabricArray, FabricClass, FabricInt, FabricObject,
  FabricPickle, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError, ProblemCatalog } from '@this/error';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/error').FlanRuntimeError} RuntimeError */

/**
 * @typedef {{ path?: string, start?: number, length?: number }} ErrorSpan
 * A span, as the AST's nodes give them.
 */

/**
 * @typedef {{ span: ?ErrorSpan, name: ?string }} RawFrame
 * One frame of a captured stack, before it is made a value: the span of the
 * part of the program being evaluated in it, and the name of the function
 * it is an activation of, or `null` for none.
 */

/**
 * An error, per the manual's errors as values: an object of the class
 * `Error` (in `core:base`), carrying its `problem`, a pickle (the error's
 * data: what went wrong); its `stack`, the frames which were being
 * evaluated where it was constructed, innermost first; and its `cause`, the
 * error this one wraps, if any. The stack is captured as raw frames when the
 * error is constructed, and made the value `stack` gives the first time
 * something reads it.
 *
 * Out of a program's evaluation, in JS, an error is carried by a
 * `FlanRuntimeError` ({@link #carrier}), made once per error, with the
 * problem's message and the span of the stack's first frame, so that a host
 * reports an uncaught error as it does any runtime error.
 */
export class FabricError extends FabricObject {
  /** @type {FabricPickle} The problem. */
  #problem;

  /** @type {?FabricError} The cause, or `null` for none. */
  #cause;

  /** @type {?ReadonlyArray<RawFrame>} The raw frames, or `null` if given. */
  #frames;

  /** @type {?FabricArray} The stack as a value, once made (or as given). */
  #stack;

  /** @type {?RuntimeError} The carrier, once made. */
  #carrier = null;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The error's `iota`.
   * @param {FabricPickle} problem The problem.
   * @param {?FabricError} cause The cause, or `null` for none.
   * @param {ReadonlyArray<RawFrame>|FabricArray} stack The stack: the raw
   *   frames captured where it was constructed, or a value given for it (an
   *   `array`, empty for none).
   */
  constructor(iota, problem, cause, stack) {
    super(iota);

    if (!(problem instanceof FabricPickle)) {
      throw FlanArgError.mustBe('problem', 'FabricPickle');
    } else if ((cause !== null) && !(cause instanceof FabricError)) {
      throw FlanArgError.mustBe('cause', 'FabricError|null');
    }

    this.#problem = problem;
    this.#cause   = cause;

    if (stack instanceof FabricArray) {
      this.#frames = null;
      this.#stack  = stack;
    } else if (Array.isArray(stack)) {
      this.#frames = Object.freeze([...stack]);
      this.#stack  = null;
    } else {
      throw FlanArgError.mustBe('stack', 'Array<RawFrame>|FabricArray');
    }
  }

  //
  // Instance members
  //

  /**
   * @returns {RuntimeError} The `FlanRuntimeError` which carries this error
   * out of a program's evaluation, made the first time it is needed, so that
   * throwing an error again throws the same one.
   */
  get carrier() {
    if (this.#carrier === null) {
      this.#carrier = FlanRuntimeError.carrying(
        FabricError.messageOf(this.#problem), this.#firstSpan(), this);
    }

    return this.#carrier;
  }

  /** @returns {?FabricError} The cause, or `null` for none. */
  get cause() {
    return this.#cause;
  }

  /** @returns {FabricPickle} The problem. */
  get problem() {
    return this.#problem;
  }

  /** @returns {FabricArray} The stack, as a value. */
  get stack() {
    if (this.#stack === null) {
      const frames = /** @type {ReadonlyArray<RawFrame>} */ (this.#frames);

      this.#stack = new FabricArray(
        frames.map((f) => FabricError.#frameValue(f)));
    }

    return this.#stack;
  }

  /**
   * @returns {?FabricError} The model method `get cause`: the cause, or
   * `null` (`void`) for none.
   */
  ['_model_get cause']() {
    return this.#cause;
  }

  /** @returns {FabricPickle} The model method `get problem`. */
  ['_model_get problem']() {
    return this.#problem;
  }

  /** @returns {FabricArray} The model method `get stack`. */
  ['_model_get stack']() {
    return this.stack;
  }

  /**
   * Gets the span of the stack's first frame, for the carrier.
   *
   * @returns {?ErrorSpan} The span, or `null` for none.
   */
  #firstSpan() {
    if (this.#frames !== null) {
      return this.#frames[0]?.span ?? null;
    }

    const stack = /** @type {FabricArray} */ (this.#stack);

    return (stack.length === 0)
      ? null
      : FabricError.#spanOfValue(stack.getElseNull(0));
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Error';

  /** @type {FabricClass} The class of these objects, `Error`. */
  static CLASS = FabricClass.define('Error', -22n);

  /**
   * Renders a problem's message: the catalog's message for a system
   * problem (see `ProblemCatalog`), and for any other pickle, its `debug`
   * form, compact.
   *
   * @param {FabricPickle} problem The problem.
   * @returns {string} The message.
   */
  static messageOf(problem) {
    const name = ProblemCatalog.nameOfTag(problem.tag.string);

    if (name !== null) {
      const facts  = FabricError.#factsOf(problem.payload,
        /** @type {ReadonlyArray<string>} */ (ProblemCatalog.fieldsOf(name)));
      const result = (facts === null)
        ? null
        : ProblemCatalog.messageOf(name, facts);

      if (result !== null) {
        return result;
      }
    }

    return DebugStringifier.stringify(problem, DebugStringifier.COMPACT);
  }

  /**
   * Gets the facts of a system problem's payload, as the catalog renders
   * them: each field's value as plain text-able JS (an `int` as a `bigint`,
   * a string or symbol as its text, anything else as its `debug` form).
   *
   * @param {BaseFabricValue} payload The payload.
   * @param {ReadonlyArray<string>} fields The fields it must have.
   * @returns {?Record<string, *>} The facts, or `null` if the payload is not
   *   a record with every field.
   */
  static #factsOf(payload, fields) {
    if (!(payload instanceof FabricRecord)) {
      return null;
    }

    /** @type {Record<string, *>} */
    const result = {};

    for (const field of fields) {
      const value = payload.getElseNull(field);

      if (value === null) {
        return null;
      } else if (value instanceof FabricInt) {
        result[field] = value.value;
      } else if (value instanceof FabricString) {
        result[field] = value.value;
      } else if (value instanceof FabricSymbol) {
        result[field] = value.string;
      } else {
        result[field] =
          DebugStringifier.stringify(value, DebugStringifier.COMPACT);
      }
    }

    return result;
  }

  /**
   * Makes one frame of a stack as a value: `{ span, name? }`, the span a
   * record as the AST's spans are, `name` a symbol, and absent for none.
   *
   * @param {RawFrame} frame The frame.
   * @returns {FabricRecord} The value.
   */
  static #frameValue(frame) {
    /** @type {Array<[string, BaseFabricValue]>} */
    const fields = [];

    if (frame.name !== null) {
      fields.push(['name', new FabricSymbol(frame.name)]);
    }

    /** @type {Array<[string, BaseFabricValue]>} */
    const spanFields = [];
    const span       = frame.span ?? {};

    if (span.length !== undefined) {
      spanFields.push(['length', new FabricInt(BigInt(span.length))]);
    }

    if (span.path !== undefined) {
      spanFields.push(['path', FabricString.from(span.path)]);
    }

    if (span.start !== undefined) {
      spanFields.push(['start', new FabricInt(BigInt(span.start))]);
    }

    fields.push(['span', new FabricRecord(spanFields)]);

    return new FabricRecord(fields);
  }

  /**
   * Gets a span back from a frame given as a value (a record with a `span`
   * record of `int`s and a string `path`), as far as it has one.
   *
   * @param {?BaseFabricValue} frame The frame.
   * @returns {?ErrorSpan} The span, or `null` if it has none.
   */
  static #spanOfValue(frame) {
    if (!(frame instanceof FabricRecord)) {
      return null;
    }

    const span = frame.getElseNull('span');

    if (!(span instanceof FabricRecord)) {
      return null;
    }

    /** @type {ErrorSpan} */
    const result = {};

    for (const key of ['length', 'start']) {
      const value = span.getElseNull(key);

      if ((value instanceof FabricInt) && (value.value >= 0n)
          && (value.value <= BigInt(Number.MAX_SAFE_INTEGER))) {
        result[/** @type {'length'|'start'} */ (key)] = Number(value.value);
      }
    }

    const path = span.getElseNull('path');

    if (path instanceof FabricString) {
      result.path = path.value;
    }

    return (Object.keys(result).length === 0) ? null : result;
  }

  static {
    Object.freeze(this);
  }
}
