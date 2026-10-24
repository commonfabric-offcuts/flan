import { Hole, ValueUtil } from '#x/data-model';
import { FabricAccessError } from '#x/error';
import { BaseParser } from '#x/parser';


/**
 * A parsed accessor expression, per the manual's accessors page: the base
 * `value` followed by zero or more steps, each `[<key>]` (a string or integer
 * literal) or `.<name>`. Evaluate it against a value with {@link #evaluate}.
 */
export class Expression {
  /**
   * @type {Array<{ text: string, key?: (string|bigint), name?: string }>} The
   * steps, each with its source text, and either a `key` (bracket form) or a
   * `name` (getter form).
   */
  #steps;

  /**
   * Constructs an instance. Use {@link #parse} rather than calling this
   * directly.
   *
   * @param {Array<object>} steps The steps.
   */
  constructor(steps) {
    this.#steps = Object.freeze(steps.map((s) => Object.freeze({ ...s })));
    Object.freeze(this);
  }

  /** @returns {number} The number of steps. */
  get stepCount() {
    return this.#steps.length;
  }

  /**
   * Evaluates this expression against the given value.
   *
   * @param {*} value The value to evaluate against.
   * @returns {*} The result.
   * @throws {FabricAccessError} Thrown if any step cannot be applied.
   */
  evaluate(value) {
    let current = value;

    for (const step of this.#steps) {
      current = (step.key === undefined)
        ? Expression.#applyGetter(current, step)
        : Expression.#applyIndex(current, step);
    }

    return current;
  }

  //
  // Static members
  //

  /**
   * Parses expression text.
   *
   * @param {string} text The text.
   * @returns {Expression} The parsed expression.
   * @throws {Error} Thrown (as a `FabricSyntaxError`) if the text is not a
   *   valid expression.
   */
  static parse(text) {
    return new Expression(new Expression.#Parser(text).parseExpression());
  }

  /**
   * Applies a getter step.
   *
   * @param {*} value The value.
   * @param {object} step The step.
   * @returns {*} The result.
   */
  static #applyGetter(value, step) {
    const type = ValueUtil.typeOf(value);
    const fail = () => new FabricAccessError(`Cannot apply \`${step.text}\` to a value of type \`${type}\`.`);

    switch (step.name) {
      case 'type': {
        return type;
      }
      case 'length': {
        switch (type) {
          case 'array':  return BigInt(value.length);
          case 'bytes':  return BigInt(value.length);
          case 'string': return BigInt(Expression.#codePointsOf(value).length);
        }
        throw fail();
      }
      case 'size': {
        switch (type) {
          case 'array':  return BigInt(value.filter((e) => !(e instanceof Hole)).length);
          case 'bytes':  return BigInt(value.length);
          case 'record': return BigInt(Object.keys(value).length);
          case 'string': return BigInt(Expression.#codePointsOf(value).length);
        }
        throw fail();
      }
      case 'tag': {
        if ((type === 'instance') || (type === 'hash')) {
          return value.tag;
        }
        throw fail();
      }
      case 'payload': {
        if (type === 'instance') {
          return value.payload;
        }
        throw fail();
      }
      case 'bytes': {
        if (type === 'hash') {
          return value.bytes;
        }
        throw fail();
      }
      case 'string': {
        if (type === 'symbol') {
          return value.string;
        }
        throw fail();
      }
    }

    throw new FabricAccessError(`Unknown getter \`${step.text}\`.`);
  }

  /**
   * Applies a bracket (key or index) step.
   *
   * @param {*} value The value.
   * @param {object} step The step.
   * @returns {*} The result.
   */
  static #applyIndex(value, step) {
    const type = ValueUtil.typeOf(value);
    const key  = step.key;
    const fail = (why) => new FabricAccessError(`Cannot apply \`${step.text}\` to a value of type \`${type}\`: ${why}`);

    if (type === 'record') {
      if (typeof key !== 'string') {
        throw fail('record keys are strings.');
      } else if (!Object.hasOwn(value, key)) {
        throw fail('no such key.');
      }
      return value[key];
    }

    let elements;

    switch (type) {
      case 'array':  elements = value;                             break;
      case 'bytes':  elements = value;                             break;
      case 'string': elements = Expression.#codePointsOf(value);   break;
      default:       throw fail('not indexable.');
    }

    if (typeof key !== 'bigint') {
      throw fail('indices are integers.');
    } else if ((key < 0n) || (key >= BigInt(elements.length))) {
      throw fail(`index out of range (length ${elements.length}).`);
    }

    const result = elements[Number(key)];

    if (result instanceof Hole) {
      throw fail('index is a hole.');
    }

    return (type === 'bytes') ? BigInt(result) : result;
  }

  /**
   * Splits a string into code points (each a one-code-point string).
   *
   * @param {string} string The string.
   * @returns {Array<string>} Its code points.
   */
  static #codePointsOf(string) {
    return [...string];
  }

  /**
   * Parser for expression text.
   */
  static #Parser = class Parser extends BaseParser {
    // @defaultConstructor

    /**
     * Parses the whole text as an expression.
     *
     * @returns {Array<object>} The steps.
     */
    parseExpression() {
      this._prot_skipSpace();

      const baseStart = this._prot_position();
      const base      = this._prot_scanRun(/[0-9A-Za-z_]/);

      if (base !== 'value') {
        throw this._prot_error('Expected `value`.', baseStart);
      }

      const steps = [];

      for (;;) {
        this._prot_skipSpace();

        const start = this._prot_position();

        if (this.atEnd) {
          return steps;
        } else if (this._prot_consume('[')) {
          this._prot_skipSpace();
          const key = this.#parseKey();
          this._prot_skipSpace();
          this._prot_expect(']');
          steps.push({ text: this._prot_sliceText(start, this._prot_position()), key });
        } else if (this._prot_consume('.')) {
          this._prot_skipSpace();
          const name = this._prot_parseIdentifier();
          steps.push({ text: this._prot_sliceText(start, this._prot_position()), name });
        } else {
          throw this._prot_error('Expected `[`, `.`, or end of expression.');
        }
      }
    }

    /**
     * Parses a bracket key: a string literal or an integer literal.
     *
     * @returns {string|bigint} The key.
     */
    #parseKey() {
      if (this._prot_peek() === '"') {
        return this._prot_parseStringLiteral();
      }

      const start = this._prot_position();
      const key   = this._prot_parseNumber();

      if (typeof key !== 'bigint') {
        throw this._prot_error('Expected a string or integer key.', start);
      }

      return key;
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}
