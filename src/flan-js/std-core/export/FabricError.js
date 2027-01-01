import { DebugStringifier } from '@this/codec-debug';
import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricClass, FabricInt,
  FabricObject, FabricPickle, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError, ProblemCatalog } from '@this/error';
import { IdentifierUtil, MessageText } from '@this/text-syntax';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('@this/error').FlanRuntimeError} RuntimeError */

/**
 * @typedef {{ path?: string, start?: number, length?: number }} ErrorSpan
 * A span, as the AST's nodes give them.
 */

/**
 * @typedef {{ span: ?ErrorSpan, name: ?string, builtIn: boolean }} RawFrame
 * One frame of a captured stack, before it is made a value: the span of the
 * part of the program being evaluated in it; the name of the function it is an
 * activation of, or `null` for none; and whether that is the system's own.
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
 * problem's message and the span an error report locates it at
 * ({@link #reportSpan}), so that a host reports an uncaught error as it does
 * any runtime error.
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

  /**
   * @type {?IotaFactory} The maker of the `iota`s of the vat whose code the
   * stack is of, or `null` if that is the vat which the error is in.
   */
  #stackVat;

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
   * @param {?IotaFactory} [stackVat] The maker of the `iota`s of the vat whose
   *   code the stack is of, if that is not the vat which the error is in, but
   *   one which it crossed from; or `null` (the default) if it is.
   */
  constructor(iota, problem, cause, stack, stackVat = null) {
    super(iota);

    if (!(problem instanceof FabricPickle)) {
      throw FlanArgError.mustBe('problem', 'FabricPickle');
    } else if ((cause !== null) && !(cause instanceof FabricError)) {
      throw FlanArgError.mustBe('cause', 'FabricError|null');
    }

    this.#problem  = problem;
    this.#cause    = cause;
    this.#stackVat = stackVat;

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
   * @returns {ReadonlyArray<RawFrame>} The frames which the stack begins with
   * that are the system's own, innermost first: none for a stack which was
   * given as a value.
   */
  get builtInFrames() {
    const frames = this.#frames ?? [];
    const end    = frames.findIndex((f) => !f.builtIn);

    return (end === -1) ? frames : frames.slice(0, end);
  }

  /**
   * @returns {RuntimeError} The `FlanRuntimeError` which carries this error
   * out of a program's evaluation, made the first time it is needed, so that
   * throwing an error again throws the same one.
   */
  get carrier() {
    if (this.#carrier === null) {
      this.#carrier = FlanRuntimeError.carrying(
        FabricError.messageOf(this.#problem), this.reportSpan, this);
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

  /**
   * @returns {?ErrorSpan} The span which a report of this error gives the
   * location of: that of the stack's first frame which is not the system's own;
   * or `null` if it has none, or the message carries its own location (as a
   * syntax error's does), and so is the whole report.
   */
  get reportSpan() {
    const name = ProblemCatalog.nameOfTag(this.#problem.tag.string);

    if ((name !== null) && ProblemCatalog.isSelfLocated(name)) {
      return null;
    } else if (this.#frames !== null) {
      return FabricError.reportSpanOf(this.#frames);
    }

    const frames = /** @type {FabricArray} */ (this.#stack).items();

    while (frames.next()) {
      const frame = frames.element;

      if (!(frame instanceof FabricRecord)
          || (frame.getElseNull('builtIn') === null)) {
        return FabricError.#spanOfValue(frame);
      }
    }

    return null;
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
   * @returns {?IotaFactory} The maker of the `iota`s of the vat whose code the
   * stack is of, or `null` if that is the vat which the error is in. It is for
   * a host, whose texts are those of one vat (see `Vat#hasStackOf()`), since
   * the paths in a stack do not say which vat's they are. No program can
   * observe it. A stack which a program gives an error counts as one of that
   * program's vat, even if it is copied from an error of another.
   */
  get stackVat() {
    return this.#stackVat;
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

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Error';

  /** @type {FabricClass} The class of these objects, `Error`. */
  static CLASS = FabricClass.define('Error');

  /**
   * @type {ReadonlyMap<string, string>} The fields a span may have, each
   * with the name of the class it is of.
   */
  static #SPAN_FIELD_CLASSES = new Map([
    ['length', 'Int'], ['path', 'String'], ['start', 'Int']
  ]);

  /**
   * Gets the span which the report of an error with a stack gives the location
   * of: that of the first frame which is not the system's own.
   *
   * @param {ReadonlyArray<RawFrame>} frames The stack's frames.
   * @returns {?ErrorSpan} The span, or `null` for none.
   */
  static reportSpanOf(frames) {
    return frames.find((f) => !f.builtIn)?.span ?? null;
  }

  /**
   * Gets a span back from its value (see {@link #spanValueOf}), as far as
   * it has one: its `start` and `length`, each a non-negative `int` (of a
   * size JS numbers hold exactly), and its `path`, a `string`. A field
   * which is not of that form is left out.
   *
   * @param {FabricRecord} value The value.
   * @returns {ErrorSpan} The span, empty if it has none of its fields.
   */
  static spanOfValue(value) {
    /** @type {ErrorSpan} */
    const result = {};

    for (const key of ['length', 'start']) {
      const field = value.getElseNull(key);

      if ((field instanceof FabricInt) && (field.value >= 0n)
          && (field.value <= BigInt(Number.MAX_SAFE_INTEGER))) {
        result[/** @type {'length'|'start'} */ (key)] = Number(field.value);
      }
    }

    const path = value.getElseNull('path');

    if (path instanceof FabricString) {
      result.path = path.text;
    }

    return result;
  }

  /**
   * Makes a span as a value: a record as the AST's spans are, `{ length?,
   * path?, start? }`, each field absent where the span has none.
   *
   * @param {ErrorSpan} span The span.
   * @returns {FabricRecord} The value.
   */
  static spanValueOf(span) {
    /** @type {Array<[string, BaseFabricValue]>} */
    const fields = [];

    if (span.length !== undefined) {
      fields.push(['length', new FabricInt(BigInt(span.length))]);
    }

    if (span.path !== undefined) {
      fields.push(['path', FabricString.from(span.path)]);
    }

    if (span.start !== undefined) {
      fields.push(['start', new FabricInt(BigInt(span.start))]);
    }

    return new FabricRecord(fields);
  }

  /**
   * Checks a stack given as a value, as `new Error(...)` and a braced
   * `throw` take one, against what a stack holds: an `array` of frames,
   * each a record of a `span` and, optionally, a `name`, a `symbol`, and
   * `builtIn`, which is `true`; each span a record of a `path`, a `string`,
   * and a `start` and a `length`, each an `int`, each of the three optional. So
   * a stack is data, with nothing identity-bearing in it.
   *
   * @param {FabricArray} stack The stack.
   * @returns {?string} What is wrong with it, as a clause (`it has ...`), or
   *   `null` if nothing is.
   */
  static stackProblemElseNull(stack) {
    const items = stack.items();
    let   index = 0;

    while (items.next()) {
      const frame = items.element;

      if (frame === null) {
        return `it has a hole at index ${index}.`;
      }

      const problem = FabricError.#frameProblemElseNull(frame, index);

      if (problem !== null) {
        return problem;
      }

      index++;
    }

    return null;
  }

  /**
   * Renders a problem's message: the catalog's message for a system
   * problem (see `ProblemCatalog`), and for any other pickle, and a system
   * problem whose payload the catalog cannot make its message from (see
   * {@link #factsOf}, and `ProblemCatalog.messageOf()`), its `debug` form,
   * compact, as it is but for the characters which are not graphic (see
   * `MessageText.visibleOf()`).
   *
   * @param {FabricPickle} problem The problem.
   * @returns {string} The message.
   */
  static messageOf(problem) {
    const name = ProblemCatalog.nameOfTag(problem.tag.string);

    if (name !== null) {
      const facts  = FabricError.#factsOf(problem.payload,
        /** @type {ReadonlyArray<*>} */ (ProblemCatalog.fieldsOf(name)));
      const result = (facts === null)
        ? null
        : ProblemCatalog.messageOf(name, facts);

      if (result !== null) {
        return result;
      }
    }

    return MessageText.visibleOf(
      DebugStringifier.stringify(problem, DebugStringifier.COMPACT));
  }

  /**
   * Gets the facts of a system problem's payload, as the catalog renders
   * them: each field's value as a plain JS value, by the field's kind (see
   * the catalog's `FactKind`): an `int` as a `bigint`, a `string` or
   * `symbol` as its text, an array of symbols as an array of their texts,
   * a `boolean` as one, and a span as one (see {@link #spanOfValue}); and
   * an absent field which may be absent as `null`. A field the catalog does
   * not name is passed over.
   *
   * @param {BaseFabricValue} payload The payload.
   * @param {ReadonlyArray<{ name: string, kind: string, opt: boolean,
   *   filled: boolean }>} fields The fields.
   * @returns {?Record<string, *>} The facts, or `null` if the payload is not
   *   a record with every field it requires, each of the field's kind, and none
   *   empty (a text or a list with nothing in it) where the catalog does not
   *   allow that.
   */
  static #factsOf(payload, fields) {
    if (!(payload instanceof FabricRecord)) {
      return null;
    }

    /** @type {Record<string, *>} */
    const result = {};

    for (const { name, kind, opt, filled } of fields) {
      const value = payload.getElseNull(name);

      if (value === null) {
        if (!opt) {
          return null;
        }

        result[name] = null;
        continue;
      }

      const fact = FabricError.#factOf(kind, value);

      if ((fact === null) || (filled && (fact.length === 0))) {
        return null;
      }

      result[name] = fact;
    }

    return result;
  }

  /**
   * Gets one fact of a system problem's payload, by its kind.
   *
   * @param {string} kind The field's kind.
   * @param {BaseFabricValue} value The field's value.
   * @returns {*} The fact, or `null` if the value is not of the kind.
   */
  static #factOf(kind, value) {
    switch (kind) {
      case 'int': {
        return (value instanceof FabricInt) ? value.value : null;
      }

      case 'string': {
        return (value instanceof FabricString) ? value.text : null;
      }

      case 'symbol': {
        return (value instanceof FabricSymbol) ? value.string : null;
      }

      case 'boolean': {
        return (value instanceof FabricBoolean) ? value.value : null;
      }

      case 'span': {
        return (value instanceof FabricRecord)
          ? FabricError.spanOfValue(value)
          : null;
      }

      case 'symbols':
      case 'strings': {
        if (!(value instanceof FabricArray)) {
          return null;
        }

        const result = [];

        for (let i = 0; i < value.length; i++) {
          const element = value.getElseNull(i);

          if ((kind === 'symbols') && (element instanceof FabricSymbol)) {
            result.push(element.string);
          } else if ((kind === 'strings')
              && (element instanceof FabricString)) {
            result.push(element.text);
          } else {
            return null;
          }
        }

        return result;
      }

      default: {
        return null;
      }
    }
  }

  /**
   * Checks one frame of a stack given as a value (see
   * {@link #stackProblemElseNull}).
   *
   * @param {BaseFabricValue} frame The frame.
   * @param {number} index Its index in the stack.
   * @returns {?string} What is wrong with it, as a clause (`it has ...`), or
   *   `null` if nothing is.
   */
  static #frameProblemElseNull(frame, index) {
    const where = `its element at index ${index}`;

    if (!(frame instanceof FabricRecord)) {
      return `${where} must be a \`Record\`; got a value of class`
        + ` \`${IdentifierUtil.loneNameTextOf(frame.className)}\`.`;
    }

    const unknown = FabricError.#unknownKeysElseNull(frame,
      (k) => ((k === 'builtIn') || (k === 'name') || (k === 'span')));

    if (unknown !== null) {
      return `${where} has ${unknown}.`;
    }

    let hasSpan = false;

    for (const [key, value] of frame.entries()) {
      if (key === 'builtIn') {
        if (value !== FabricBoolean.TRUE) {
          const got = (value instanceof FabricBoolean)
            ? '`false`'
            : `a value of class \`${IdentifierUtil.loneNameTextOf(value.className)}\``;

          return `the \`builtIn\` of ${where} must be \`true\`; got ${got}.`;
        }
      } else if (key === 'name') {
        if (!(value instanceof FabricSymbol)) {
          return `the \`name\` of ${where} must be a \`Symbol\`; got a`
            + ` value of class \`${IdentifierUtil.loneNameTextOf(value.className)}\`.`;
        }
      } else {
        // `span`, the only other.
        if (!(value instanceof FabricRecord)) {
          return `the \`span\` of ${where} must be a \`Record\`; got a`
            + ` value of class \`${IdentifierUtil.loneNameTextOf(value.className)}\`.`;
        }

        const unknownFields = FabricError.#unknownKeysElseNull(value,
          (k) => FabricError.#SPAN_FIELD_CLASSES.has(k));

        if (unknownFields !== null) {
          return `the \`span\` of ${where} has ${unknownFields}.`;
        }

        for (const [field, fieldValue] of value.entries()) {
          const cls = FabricError.#SPAN_FIELD_CLASSES.get(field);

          if (fieldValue.className !== cls) {
            const article = (cls === 'Int') ? 'an' : 'a';

            return `the \`${field}\` of the \`span\` of ${where} must be`
              + ` ${article} \`${cls}\`; got a value of class`
              + ` \`${IdentifierUtil.loneNameTextOf(fieldValue.className)}\`.`;
          }
        }

        hasSpan = true;
      }
    }

    return hasSpan ? null : `${where} has no \`span\`.`;
  }

  /**
   * Makes one frame of a stack as a value: `{ builtIn?, name?, span }`, the
   * span a record as the AST's spans are, `name` a symbol, and absent for none,
   * and `builtIn` `true`, and absent for a frame which is not the system's own.
   *
   * @param {RawFrame} frame The frame.
   * @returns {FabricRecord} The value.
   */
  static #frameValue(frame) {
    /** @type {Array<[string, BaseFabricValue]>} */
    const fields = [];

    if (frame.builtIn) {
      fields.push(['builtIn', FabricBoolean.TRUE]);
    }

    if (frame.name !== null) {
      fields.push(['name', new FabricSymbol(frame.name)]);
    }

    fields.push(['span', FabricError.spanValueOf(frame.span ?? {})]);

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

    const result = FabricError.spanOfValue(span);

    return (Object.keys(result).length === 0) ? null : result;
  }

  /**
   * Words the keys of a record which it may not have, if it has any, as they
   * read in what is wrong with a stack's frame: every one, in key order (see
   * `BaseFabricValue.keysNotTakenElseNull()`), ``an unknown key, `k` `` for
   * one, and ``unknown keys, `j` and `k` `` for more.
   *
   * @param {FabricRecord} record The record.
   * @param {(key: string) => boolean} takes Whether the record may have a key.
   * @returns {?string} The words, or `null` if it has none.
   */
  static #unknownKeysElseNull(record, takes) {
    const keys = BaseFabricValue.keysNotTakenElseNull(record.keys(), takes);

    if (keys === null) {
      return null;
    }

    const list = MessageText.listOf(keys, 'and');

    return (keys.length === 1)
      ? `an unknown key, ${list}`
      : `unknown keys, ${list}`;
  }

  static {
    Object.freeze(this);
  }
}
