import { BaseFabricValue, FabricInteger, FabricString } from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalInternalError, FabrivalRuntimeError,
  FabrivalSyntaxError
} from '@this/error';
import { ValueParser } from '@this/parser';
import { IdentifierUtil } from '@this/util';

import { Step } from '#p/Step';

/**
 * A parsed expression, per the manual's expressions page: a base, which is
 * the reference `value`, a literal (any value in FVAL syntax, with no format
 * prefix), or a parenthesized expression, followed by zero or more steps,
 * each `[<key>]` (a string or integer literal), `.<name>`, or
 * `.<name>(<arguments>)`. Evaluate it against a value with {@link #evaluate};
 * a literal base ignores that value and starts from the literal.
 */
export class Expression {
  /**
   * @type {?(BaseFabricValue|Expression)} The base: a literal, a
   * parenthesized expression, or `null` for the reference `value`.
   */
  #base;

  /** @type {ReadonlyArray<Step>} The steps. */
  #steps;

  /**
   * Constructs an instance. Use {@link #parse} rather than calling this
   * directly.
   *
   * @param {?(BaseFabricValue|Expression)} base The base: a literal, a
   *   parenthesized expression, or `null` for the reference `value`.
   * @param {Array<Step>} steps The steps.
   */
  constructor(base, steps) {
    if ((base !== null) && !(base instanceof BaseFabricValue)
        && !(base instanceof Expression)) {
      throw FabrivalArgumentError.mustBe(
        'base', 'BaseFabricValue, Expression, or null');
    } else if (!steps.every((step) => step instanceof Step)) {
      throw FabrivalArgumentError.mustBe('steps', 'Array<Step>');
    }

    this.#base  = base;
    this.#steps = Object.freeze([...steps]);
    Object.freeze(this);
  }

  /**
   * @returns {?(BaseFabricValue|Expression)} The base: a literal, a
   * parenthesized expression, or `null` for the reference `value`.
   */
  get base() {
    return this.#base;
  }

  /**
   * @returns {boolean} Whether this expression refers to `value`, directly or
   * inside parentheses.
   */
  get referencesValue() {
    return (this.#base === null)
      || ((this.#base instanceof Expression) && this.#base.referencesValue);
  }

  /** @returns {number} The number of steps. */
  get stepCount() {
    return this.#steps.length;
  }

  /**
   * Evaluates this expression against the given value: the steps are applied
   * to it in order; or, when the base is a literal, to the literal, in which
   * case the value may be `null` (there need not be one); or, when the base
   * is a parenthesized expression, to that expression's result. A getter step
   * reads
   * the like-named `_model_<name>` getter on the current value; a bracket step
   * calls its `_model_get()`; a method step calls the like-named
   * `_model_<name>()` method with the step's arguments. Either way, the value
   * classes do the checking and throw the runtime errors; this method adds
   * the checks that apply before a value is involved (that the name exists
   * and the argument count is right) and which step failed.
   *
   * The one getter that is not a `_model_` getter is `.hash`: it is
   * `.hashUsing()` with the default hash algorithm,
   * {@link BaseFabricValue.DEFAULT_HASH_ALGORITHM} unless the caller names
   * another here (`fvi` takes it from `--default-hash`).
   *
   * @param {?BaseFabricValue} value The value to evaluate against, or `null`
   *   if there is none, which is allowed only when the expression does not
   *   refer to it (see {@link #referencesValue}).
   * @param {?{ defaultHashAlgorithm?: ?string }} [options] Evaluation
   *   options: `defaultHashAlgorithm` is the algorithm `.hash` uses, which
   *   must be registered (one of {@link BaseFabricValue.HASH_ALGORITHMS});
   *   `null` or absent means the language's default, whose registration is
   *   `Fabrival.init()`'s business, so a `.hash` step without it fails as a
   *   runtime error naming the default.
   * @returns {BaseFabricValue} The result.
   * @throws {FabrivalRuntimeError} Thrown if any step cannot be applied.
   */
  evaluate(value, options = null) {
    const given = options?.defaultHashAlgorithm ?? null;
    let   current;

    if (this.#base === null) {
      current = BaseFabricValue.mustBeValue(value);
    } else {
      if (value !== null) {
        BaseFabricValue.mustBeValue(value);
      }
      current = (this.#base instanceof Expression)
        ? this.#base.evaluate(value, options)
        : this.#base;
    }

    if ((given !== null) && !BaseFabricValue.HASH_ALGORITHMS.includes(given)) {
      throw FabrivalArgumentError.unknownHashAlgorithm(given);
    }

    const defaultHashAlgorithm =
      given ?? BaseFabricValue.DEFAULT_HASH_ALGORITHM;

    for (const step of this.#steps) {
      try {
        current = Expression.#applyStep(current, step, defaultHashAlgorithm);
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

    const { base, steps } = parser.parseExpression(false);

    return new Expression(base, steps);
  }

  /**
   * Parses expression-list text: one or more expressions separated by `;`,
   * with a single `;` allowed at the end, per the manual's expressions page.
   * An empty list, or an empty element, is a syntax error.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {Array<Expression>} The parsed expressions, in order.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not a
   *   valid expression list.
   */
  static parseList(source, path = null) {
    const parser = new Expression.#Parser(source, path);
    const result = [];

    for (;;) {
      const { base, steps } = parser.parseExpression(true);

      result.push(new Expression(base, steps));

      if (!parser.consumeSeparator()) {
        return result;
      }
    }
  }

  /**
   * Applies one step to a value.
   *
   * @param {BaseFabricValue} value The value.
   * @param {Step} step The step.
   * @param {string} defaultHashAlgorithm The default hash algorithm.
   * @returns {BaseFabricValue} The result.
   */
  static #applyStep(value, step, defaultHashAlgorithm) {
    switch (step.kind) {
      case 'bracket': {
        return Expression.#applyIndex(value, step.key);
      }

      case 'getter': {
        return Expression.#applyGetter(value, step.name, defaultHashAlgorithm);
      }

      case 'method': {
        return Expression.#applyMethod(value, step.name, step.args);
      }
    }

    throw FabrivalArgumentError.mustBeOneOf('step.kind', Step.KINDS);
  }

  /**
   * Applies a getter step.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} name The getter name.
   * @param {string} defaultHashAlgorithm The default hash algorithm.
   * @returns {BaseFabricValue} The result.
   */
  static #applyGetter(value, name, defaultHashAlgorithm) {
    if (!BaseFabricValue.ACCESSOR_NAMES.includes(name)) {
      throw FabrivalRuntimeError.unknownGetter(name);
    } else if (name === 'hash') {
      return value._model_hashUsing(new FabricString(defaultHashAlgorithm));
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
   * Applies a method step: checks that the name is a method and that the
   * argument count matches, then calls the value's `_model_<name>()`, which
   * checks the arguments themselves.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} name The method name.
   * @param {ReadonlyArray<BaseFabricValue>} args The arguments.
   * @returns {BaseFabricValue} The result.
   */
  static #applyMethod(value, name, args) {
    if (!BaseFabricValue.METHOD_NAMES.includes(name)) {
      throw FabrivalRuntimeError.unknownMethod(name);
    }

    const arity = BaseFabricValue.METHOD_ARITIES.get(name);

    if (arity === undefined) {
      throw FabrivalInternalError.methodWithoutArity(name);
    } else if (args.length !== arity) {
      throw FabrivalRuntimeError.methodArgumentCount(name, arity, args.length);
    }

    return value[`_model_${name}`](...args);
  }

  /**
   * Parser for expression text. It is a value parser, so that a literal base
   * and a method's arguments can be parsed as ordinary values with the same
   * tokenizer over the same stream. `Base` below is what a base parses to.
   */
  static #Parser = class Parser extends ValueParser {
    // @defaultConstructor

    /**
     * Parses one expression: through the end of the text; or, when in a
     * list, through the `;` or end of text that follows it; or, when inside
     * parentheses, through the `)` that closes them. The `;` or `)` is left
     * unconsumed.
     *
     * @param {boolean} inList Whether a `;` may end the expression.
     * @param {boolean} [inParens] Whether a `)` ends the expression (and
     *   the end of the text is an error).
     * @returns {{ base: ?(BaseFabricValue|Expression), steps: Array<Step> }}
     *   The base (`null` for the reference `value`) and the steps.
     */
    parseExpression(inList, inParens = false) {
      const base  = this.#parseBase();
      const steps = [];
      const ends  = Parser.#stepEnds(inList, inParens);

      for (;;) {
        const next = this._prot_peek();

        if ((inList && next.isPunctuation(';'))
            || (inParens && next.isPunctuation(')'))) {
          return { base, steps };
        }

        const mark  = this._prot_mark();
        const token = this._prot_next();

        if (token.kind === 'end') {
          mark.release();
          if (inParens) {
            throw this._prot_mismatch(token, ends);
          }
          return { base, steps };
        } else if (token.isPunctuation('[')) {
          const key = this.#parseKey();
          this._prot_expectPunctuation(']');
          steps.push(Step.bracket(mark.textSince().trim(), key));
        } else if (token.isPunctuation('.')) {
          const name = this._prot_next();
          if (name.kind !== 'word') {
            throw this._prot_mismatch(name, 'an identifier');
          } else if (!IdentifierUtil.isIdentifier(name.text)) {
            throw FabrivalSyntaxError.notIdentifier(name.text, name.location);
          }
          if (this._prot_consumePunctuation('(') !== null) {
            const args = this.#parseArguments();
            steps.push(Step.method(mark.textSince().trim(), name.text, args));
          } else {
            steps.push(Step.getter(mark.textSince().trim(), name.text));
          }
        } else {
          throw this._prot_mismatch(token, ends);
        }
      }
    }

    /**
     * Parses the base of an expression: the word `value`, a literal, or a
     * parenthesized expression. The one token of lookahead decides which:
     * `value` is the reference; a bare `(` opens a parenthesized expression
     * (the bracketed literal forms open with the tokens `[:`, `[#`, and
     * `[=`, so a lone `[` is an array); and
     * anything else that can begin a value begins a literal, which the value
     * parser then reads in full (so an error inside it is the value parser's
     * error). A format prefix is not allowed on a literal here.
     *
     * @returns {?(BaseFabricValue|Expression)} The literal or parenthesized
     *   expression, or `null` for the reference.
     */
    #parseBase() {
      const token = this._prot_next();
      const what  = '`value` or a literal';

      switch (token.kind) {
        case 'end': {
          throw this._prot_mismatch(token, what);
        }

        case 'word': {
          if (token.text === 'value') {
            return null;
          }

          const prefix = this._prot_consumeFormatPrefix(token);

          if (prefix !== null) {
            throw FabrivalSyntaxError.formatPrefixInExpression(
              prefix, token.location);
          }

          break;
        }

        case 'punctuation': {
          if (token.isPunctuation('(')) {
            const inner = this.parseExpression(false, true);

            this._prot_expectPunctuation(')');
            return new Expression(inner.base, inner.steps);
          } else if (!Parser.#VALUE_OPENERS.includes(token.text)) {
            throw this._prot_mismatch(token, what);
          }

          break;
        }
      }

      return this._prot_valueFrom(token);
    }

    /**
     * Consumes a `;` separator after an expression in a list, telling whether
     * another expression follows it: `false` at the end of the text (with or
     * without a trailing `;`), `true` when more text follows a `;`.
     *
     * @returns {boolean} Whether another expression follows.
     */
    consumeSeparator() {
      if (this._prot_consumePunctuation(';') === null) {
        // `parseExpression()` stopped at the end of the text.
        return false;
      }

      return this._prot_peek().kind !== 'end';
    }

    /**
     * Parses a method's argument list, after the `(`, through the `)`.
     *
     * @returns {Array<BaseFabricValue>} The argument values.
     */
    #parseArguments() {
      const args = [];

      if (this._prot_consumePunctuation(')') !== null) {
        return args;
      }

      for (;;) {
        args.push(this.parseValue());

        const token = this._prot_next();

        if (token.isPunctuation(')')) {
          return args;
        } else if (!token.isPunctuation(',')) {
          throw this._prot_mismatch(token, '`,` or `)`');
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

    /**
     * Describes what may follow a step, for error messages.
     *
     * @param {boolean} inList Whether a `;` may end the expression.
     * @param {boolean} inParens Whether a `)` ends the expression.
     * @returns {string} The description.
     */
    static #stepEnds(inList, inParens) {
      if (inParens) {
        return '`[`, `.`, or `)`';
      } else if (inList) {
        return '`[`, `.`, `;`, or end of expression';
      } else {
        return '`[`, `.`, or end of expression';
      }
    }

    /**
     * @type {ReadonlyArray<string>} The punctuation tokens that open a
     * value.
     */
    static #VALUE_OPENERS = Object.freeze(['[', '{', '[:', '[#', '[=']);

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}
