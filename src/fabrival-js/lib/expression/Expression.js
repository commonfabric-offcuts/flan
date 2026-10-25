import { BaseFabricValue, FabricInteger, FabricString } from '#x/data-model';
import { FabrivalRuntimeError, FabrivalSyntaxError } from '#x/error';
import { BaseParser } from '#x/parser';


/**
 * A parsed accessor expression, per the manual's accessors page: the base
 * `value` followed by zero or more steps, each `[<key>]` (a string or integer
 * literal) or `.<name>`. Evaluate it against a value with {@link #evaluate}.
 */
export class Expression {
  /**
   * @type {Array<{ text: string, key?: BaseFabricValue, name?: string }>} The
   * steps, each with its source text, and either a `key` (bracket form, a
   * string or integer value) or a `name` (getter form).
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
   * Evaluates this expression against the given value. A getter step reads
   * the like-named `_model_<name>` getter on the current value; a bracket step
   * calls its `_model_get()`. Either way, the value classes do the checking and
   * throw the runtime errors; this method just adds which step failed.
   *
   * @param {BaseFabricValue} value The value to evaluate against.
   * @returns {BaseFabricValue} The result.
   * @throws {FabrivalRuntimeError} Thrown if any step cannot be applied.
   */
  evaluate(value) {
    let current = BaseFabricValue.mustBeValue(value);

    for (const step of this.#steps) {
      try {
        current = (step.key === undefined)
          ? Expression.#applyGetter(current, step.name)
          : Expression.#applyIndex(current, step.key);
      } catch (e) {
        if (e instanceof FabrivalRuntimeError) {
          throw FabrivalRuntimeError.inStep(step.text, e);
        }
        throw e;
      }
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
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {Expression} The parsed expression.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not a
   *   valid expression.
   */
  static parse(text, path = null) {
    return new Expression(new Expression.#Parser(text, path).parseExpression());
  }

  /**
   * Applies a getter step.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} name The getter name.
   * @returns {BaseFabricValue} The result.
   */
  static #applyGetter(value, name) {
    if (!BaseFabricValue.ACCESSOR_NAMES.includes(name)) {
      throw FabrivalRuntimeError.unknownGetter(name);
    }

    const member = `_model_${name}`;

    if (!(member in value)) {
      throw FabrivalRuntimeError.unsupportedGetter(name, value.typeName);
    }

    return value[member];
  }

  /**
   * Applies a bracket (key or index) step. A value class that supports the
   * bracket form defines `_model_get()`; one that does not simply lacks it.
   *
   * @param {BaseFabricValue} value The value.
   * @param {BaseFabricValue} key The key or index.
   * @returns {BaseFabricValue} The result.
   */
  static #applyIndex(value, key) {
    if (!('_model_get' in value)) {
      throw FabrivalRuntimeError.notIndexable(value.typeName);
    }

    return value._model_get(key);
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
        throw FabrivalSyntaxError.expected('`value`', this._prot_location(baseStart));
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
          throw FabrivalSyntaxError.expected('`[`, `.`, or end of expression', this._prot_location());
        }
      }
    }

    /**
     * Parses a bracket key: a string literal or an integer literal.
     *
     * @returns {FabricString|FabricInteger} The key.
     */
    #parseKey() {
      if (this._prot_peek() === '"') {
        return new FabricString(this._prot_parseStringLiteral());
      }

      const start = this._prot_position();
      const key   = this._prot_parseNumber();

      if (typeof key !== 'bigint') {
        throw FabrivalSyntaxError.expected('a string or integer key', this._prot_location(start));
      }

      return new FabricInteger(key);
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}
