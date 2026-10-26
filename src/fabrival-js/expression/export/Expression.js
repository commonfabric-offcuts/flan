import { BaseFabricValue, FabricInteger, FabricString } from '@this/data-model';
import { FabrivalRuntimeError, FabrivalSyntaxError } from '@this/error';
import { BaseParser } from '@this/parser';
import { IdentifierUtil } from '@this/util';


/**
 * @typedef {{ text: string, key: BaseFabricValue, name?: undefined }
 *   | { text: string, name: string, key?: undefined }} Step One step of an
 *   expression: its source text, plus either a `key` (bracket form) or a
 *   `name` (getter form).
 */


/**
 * A parsed accessor expression, per the manual's accessors page: the base
 * `value` followed by zero or more steps, each `[<key>]` (a string or integer
 * literal) or `.<name>`. Evaluate it against a value with {@link #evaluate}.
 */
export class Expression {
  /**
   * @type {ReadonlyArray<Step>} The steps, each with its source text, and
   * either a `key` (bracket form, a string or integer value) or a `name`
   * (getter form).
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
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {Expression} The parsed expression.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not a
   *   valid expression.
   */
  static parse(source, path = null) {
    const parser = new Expression.#Parser(source, path);

    return new Expression(parser.parseExpression());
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
      const base = this._prot_next();

      if (!((base.kind === 'word') && (base.text === 'value'))) {
        throw this._prot_mismatch(base, '`value`');
      }

      const steps = [];

      for (;;) {
        const mark  = this._prot_mark();
        const token = this._prot_next();

        if (token.kind === 'end') {
          mark.release();
          return steps;
        } else if (token.isPunctuation('[')) {
          const key = this.#parseKey();
          this._prot_expectPunctuation(']');
          steps.push({ text: mark.textSince().trim(), key });
        } else if (token.isPunctuation('.')) {
          const name = this._prot_next();
          if (name.kind !== 'word') {
            throw this._prot_mismatch(name, 'an identifier');
          } else if (!IdentifierUtil.isIdentifier(name.text)) {
            throw FabrivalSyntaxError.notIdentifier(name.text, name.location);
          }
          steps.push({ text: mark.textSince().trim(), name: name.text });
        } else {
          throw this._prot_mismatch(token, '`[`, `.`, or end of expression');
        }
      }
    }

    /**
     * Parses a bracket key: a string literal or an integer literal.
     *
     * @returns {FabricString|FabricInteger} The key.
     */
    #parseKey() {
      const token = this._prot_next();

      if (token.kind === 'string') {
        return new FabricString(token.value);
      } else if ((token.kind === 'number') && (typeof token.value === 'bigint')) {
        return new FabricInteger(token.value);
      }

      throw this._prot_mismatch(token, 'a string or integer key');
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}
