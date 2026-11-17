import { BaseFabricValue, FabricSymbol } from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalRuntimeError,
  FabrivalSyntaxError
} from '@this/error';
import { IdentifierUtil, StringUtil } from '@this/util';

import { Construction } from '#p/Construction';
import { LangValueParser } from '#p/LangValueParser';
import { Part } from '#p/Part';
import { Spread } from '#p/Spread';
import { Step } from '#p/Step';
import { Variable } from '#p/Variable';
import { Environment } from '#x/Environment';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * A parsed expression, per the manual's Flan page: a base, which is a variable
 * (an identifier naming a binding in the environment), a literal (a value in
 * Flan, which is FVAL1's with the broad tag forms, and with no format prefix),
 * a construction (a compound literal with expressions, `void` entries, or
 * spread entries inside it), or a parenthesized expression,
 * followed by zero or more steps, each `[<key>]`, `.<name>`, or
 * `.<name>(<arguments>)`, where the key and each argument are expressions.
 * Evaluate it in an {@link Environment} with {@link #evaluate};
 * {@link #freeVariables} gives the names that environment must bind.
 */
export class Expression {
  /**
   * @type {Variable|BaseFabricValue|Construction|Expression} The base: a
   * variable, a literal, a construction, or a parenthesized expression.
   */
  #base;

  /** @type {ReadonlyArray<Step>} The steps. */
  #steps;

  /**
   * Constructs an instance. Use {@link #parse} rather than calling this
   * directly.
   *
   * @param {Variable|BaseFabricValue|Construction|Expression} base The base:
   *   a variable, a literal, a construction, or a parenthesized expression.
   * @param {Array<Step>} steps The steps.
   */
  constructor(base, steps) {
    if (!(base instanceof Variable) && !(base instanceof BaseFabricValue)
        && !(base instanceof Construction) && !(base instanceof Expression)) {
      throw FabrivalArgumentError.mustBe(
        'base', 'Variable, BaseFabricValue, Construction, or Expression');
    } else if (!steps.every((step) => step instanceof Step)) {
      throw FabrivalArgumentError.mustBe('steps', 'Array<Step>');
    }

    this.#base  = base;
    this.#steps = Object.freeze([...steps]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {Variable|BaseFabricValue|Construction|Expression} The base: a
   * variable, a literal, a construction, or a parenthesized expression.
   */
  get base() {
    return this.#base;
  }

  /**
   * @returns {ReadonlyArray<string>} The names of the variables this expression
   * refers to, directly, inside parentheses, inside a construction, or in a
   * step's arguments (a method's arguments or a bracket step's key), each
   * once, in order of first appearance; frozen. The environment it is
   * evaluated in must bind them all.
   */
  get freeVariables() {
    const base  = this.#base;
    const names = new Set();

    if (base instanceof Variable) {
      names.add(base.name);
    } else if (!(base instanceof BaseFabricValue)) {
      for (const name of base.freeVariables) {
        names.add(name);
      }
    }

    for (const step of this.#steps) {
      for (const name of step.freeVariables) {
        names.add(name);
      }
    }

    return (names.size === 0)
      ? Expression.#NO_VARIABLES
      : Object.freeze([...names]);
  }

  /** @returns {number} The number of steps. */
  get stepCount() {
    return this.#steps.length;
  }

  /**
   * Evaluates this expression in the given environment: the base evaluates to
   * the value bound to its name (a variable), to itself (a literal), to the
   * value it builds (a construction, whose parts are evaluated in the same
   * environment), or to its own result (a parenthesized expression), and the
   * steps are applied to that in order. A getter step reads
   * the like-named `_model_<name>` getter on the current value; a bracket step
   * is a call of the method `[]` (the member `_model_[]`) with the key as its
   * one argument; a method step calls the like-named `_model_<name>()` method
   * with the step's arguments. The arguments of a bracket or method step (any
   * that is not a value) are evaluated first, left to right, in the same
   * environment, and then the method is looked up and called. A value's class
   * defines exactly the members for the accessors it supports, so a step
   * whose member the value lacks is a runtime error here, and the value
   * classes do the rest of the checking and throw the other runtime errors;
   * this method also checks a method's argument count (against the member's
   * declared arity) and reports which step failed.
   *
   * The one getter that is not a `_model_` getter is `.hash`: it is
   * `.hashUsing()` with the default hash algorithm,
   * {@link BaseFabricValue.DEFAULT_HASH_ALGORITHM} unless the caller names
   * another here (`fvi` takes it from `--default-hash`).
   *
   * @param {Environment} env The environment, which must bind every name in
   *   {@link #freeVariables}.
   * @param {?{ defaultHashAlgorithm?: ?string }} [options] Evaluation
   *   options: `defaultHashAlgorithm` is the algorithm `.hash` uses, which
   *   must be registered (one of {@link BaseFabricValue.HASH_ALGORITHMS});
   *   `null` or absent means Flan's default, whose registration is
   *   `Fabrival.init()`'s business, so a `.hash` step without it fails as a
   *   runtime error naming the default.
   * @returns {BaseFabricValue} The result.
   * @throws {FabrivalRuntimeError} Thrown if a variable is unbound or any step
   *   cannot be applied.
   */
  evaluate(env, options = null) {
    if (!(env instanceof Environment)) {
      throw FabrivalArgumentError.mustBe('env', 'Environment');
    }

    const given = options?.defaultHashAlgorithm ?? null;
    const base  = this.#base;
    let   current;

    if (base instanceof Variable) {
      current = env.lookup(base.name);
    } else if (base instanceof BaseFabricValue) {
      current = base;
    } else {
      current = base.evaluate(env, options);
    }

    if ((given !== null) && !BaseFabricValue.HASH_ALGORITHMS.includes(given)) {
      throw FabrivalArgumentError.unknownHashAlgorithm(given);
    }

    const defaultHashAlgorithm =
      given ?? BaseFabricValue.DEFAULT_HASH_ALGORITHM;

    for (const step of this.#steps) {
      try {
        current = Expression.#applyStep(
          current, step, env, options, defaultHashAlgorithm);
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

  /** @type {ReadonlyArray<string>} Empty, for {@link #freeVariables}. */
  static #NO_VARIABLES = Object.freeze([]);

  /**
   * Parses the text of one expression. A line break in it is whitespace like
   * any other, since only an expression list ends an expression at one (see
   * {@link #parseList}).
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
   * Parses expression-list text, per the manual's Flan page: one or more
   * expressions, each ended by a `;` or by a line break outside every
   * delimiter and comment, with a single `;` allowed at the end. Line breaks
   * between expressions are whitespace. An empty list, or an empty element,
   * is a syntax error.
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

    parser.skipToExpression();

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
   * @param {Environment} env The environment, for the step's arguments.
   * @param {?{ defaultHashAlgorithm?: ?string }} options The evaluation
   *   options, likewise.
   * @param {string} defaultHashAlgorithm The default hash algorithm.
   * @returns {BaseFabricValue} The result.
   */
  static #applyStep(value, step, env, options, defaultHashAlgorithm) {
    switch (step.kind) {
      case 'bracket': {
        return Expression.#applyIndex(value, step.keyValue(env, options));
      }

      case 'getter': {
        return Expression.#applyGetter(value, step.name, defaultHashAlgorithm);
      }

      case 'method': {
        return Expression.#applyMethod(
          value, step, step.argValues(env, options));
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
    if (name === 'hash') {
      // Flan's rule: `.hash` is `.hashUsing()` with the default algorithm,
      // which only the runtime has, so no value class defines a `_model_hash`.
      return value._model_hashUsing(new FabricSymbol(defaultHashAlgorithm));
    }

    const member = `_model_${name}`;

    // A getter is a non-function member; a `_model_` function is a method,
    // which the getter form does not reach.
    if (!(member in value) || (typeof value[member] === 'function')) {
      throw FabrivalRuntimeError.unsupportedGetter(
        Expression.#nameText(name), value.typeName);
    }

    return value[member];
  }

  /**
   * Applies a bracket (key or index) step: a call of the method `[]` with the
   * key as its one argument. A value class that supports the bracket form
   * defines `_model_[]`; one that does not simply lacks it, which this reports
   * in words for the bracket form.
   *
   * @param {BaseFabricValue} value The value.
   * @param {BaseFabricValue} key The key or index.
   * @returns {BaseFabricValue} The result.
   */
  static #applyIndex(value, key) {
    return Expression.#callMethod(value, '[]', [key],
      () => FabrivalRuntimeError.notIndexable(value.typeName));
  }

  /**
   * Applies a method step: checks that the value has the method and that the
   * argument count matches its declared arity, then calls the value's
   * `_model_<name>()`, which checks the arguments themselves.
   *
   * @param {BaseFabricValue} value The value.
   * @param {Step} step The step.
   * @param {ReadonlyArray<BaseFabricValue>} args The values of its
   *   arguments, as `Step.argValues()` gives them.
   * @returns {BaseFabricValue} The result.
   */
  static #applyMethod(value, step, args) {
    const name = step.name;

    return Expression.#callMethod(value, name, args,
      () => FabrivalRuntimeError.unsupportedMethod(
        Expression.#nameText(name), value.typeName),
      step.hasSpread ? step : null);
  }

  /**
   * Gets the text of a member name as an error message writes it: as is for an
   * identifier, otherwise as the string literal that denotes it.
   *
   * @param {string} name The name.
   * @returns {string} The text.
   */
  static #nameText(name) {
    return IdentifierUtil.isIdentifier(name)
      ? name
      : `"${StringUtil.escapeContent(name)}"`;
  }

  /**
   * Calls the model method of the given name on a value: the member
   * `_model_<name>` must be a function, and the argument count must match
   * its declared arity. With spreads among the arguments, the count is that
   * of the arguments they stand for, which we compare with the arity before
   * placing any spread's elements, so that an array of any length costs no
   * more than a short one when the count is wrong.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} name The method name (any text; `[]` for the bracket
   *   form).
   * @param {ReadonlyArray<BaseFabricValue>} args The arguments; or, with
   *   `spreadStep`, the values of that step's arguments, a spread's being
   *   its array.
   * @param {() => FabrivalRuntimeError} missing Makes the error for a value
   *   whose type lacks the method.
   * @param {?Step} [spreadStep] The step, if it has spreads among its
   *   arguments; else `null`.
   * @returns {BaseFabricValue} The result.
   */
  static #callMethod(value, name, args, missing, spreadStep = null) {
    const member = `_model_${name}`;

    // A method is a function member; a `_model_` getter is not callable.
    if (!(member in value) || (typeof value[member] !== 'function')) {
      throw missing();
    }

    const method = value[member];
    const arity  = method.length;
    const count  = (spreadStep === null)
      ? args.length
      : spreadStep.spreadCount(args);

    if (count !== arity) {
      throw FabrivalRuntimeError.methodArgumentCount(
        Expression.#nameText(name), arity, count);
    }

    return method.apply(value,
      (spreadStep === null) ? args : spreadStep.spreadValues(args));
  }

  /**
   * Parser for expression text. It is Flan's value parser
   * ({@link LangValueParser}), so that a literal base can be parsed as a value
   * with the same tokenizer over the same stream, with Flan's broad tag forms
   * and its constructions; and it reads the expressions inside a
   * construction, and those of a step's arguments.
   */
  static #Parser = class Parser extends LangValueParser {
    // @defaultConstructor

    //
    // Instance members
    //

    /**
     * Parses one expression: through the end of the text; or, when in a
     * list, through the `;`, line break, or end of text that ends it; or,
     * when inside a delimiter, through the closing delimiter that ends it
     * (the `)` of a parenthesized expression, the `]` of a bracket step's
     * key), or the `,` or the closing delimiter that ends it where a `,` ends
     * one too (among the entries of a compound literal, as an array element,
     * a record value, a hole count, or a spread's operand; and among a
     * method's arguments). What ends it (the `;`, the line break, the `,`, or
     * the closing delimiter) is left unconsumed.
     *
     * In a list, the tokenizer is in line mode (see `StatementTokenizer`)
     * wherever the expression is outside every delimiter, so that a line break
     * there (one outside a comment) reads as the end of the text: after a
     * complete expression it ends the expression, and anywhere else the
     * expression is incomplete, the error for the end of the text. Inside a
     * delimiter, and in an expression that is not in a list, a line break is
     * whitespace.
     *
     * @param {boolean} inList Whether the expression is one of a list, which
     *   a `;` or a line break may end.
     * @param {?string} [closer] What closing delimiter ends the expression
     *   (and makes the end of the text an error): `)` inside parentheses or
     *   an argument list, `]` inside a bracket step, and among the entries of
     *   a compound literal, the closing bracket of the literal (`]` or `}`);
     *   or `null` if none does.
     * @param {boolean} [commaEnds] Whether a `,` ends the expression too, as
     *   it does among the entries of a compound literal and among a method's
     *   arguments.
     * @param {?(Variable|BaseFabricValue|Construction|Expression)}
     *   [givenBase] The base, if it has been read already, in which case the
     *   steps are read from the next token.
     * @returns {{ base: Variable|BaseFabricValue|Construction|Expression,
     *   steps: Array<Step> }} The base and the steps.
     */
    parseExpression(inList, closer = null, commaEnds = false,
        givenBase = null) {
      if (inList) {
        this._prot_endAtLineBreaks();
      }

      const base  = givenBase ?? this.#parseBase();
      const steps = [];

      for (;;) {
        if (inList) {
          this._prot_endAtLineBreaks();
        }

        const next = this._prot_peek();

        if ((inList && next.isPunctuation(';'))
            || ((closer !== null) && next.isPunctuation(closer))
            || (commaEnds && next.isPunctuation(','))) {
          return { base, steps };
        }

        const mark  = this._prot_mark();
        const token = this._prot_next();

        if (token.kind === 'end') {
          mark.release();
          if (closer !== null) {
            throw this._prot_mismatch(token,
              Parser.#stepEnds(inList, closer, commaEnds));
          }
          return { base, steps };
        } else if (token.isPunctuation('[')) {
          const key = this.#parseKey();
          steps.push(Step.bracket(mark.textSince().trim(), key));
        } else if (token.isPunctuation('.')) {
          const name = this.#parseName();
          if (this._prot_consumePunctuation('(') !== null) {
            const args = this.#parseArguments();
            steps.push(Step.method(mark.textSince().trim(), name, args));
          } else {
            steps.push(Step.getter(mark.textSince().trim(), name));
          }
        } else {
          throw this._prot_mismatch(token,
            Parser.#stepEnds(inList, closer, commaEnds));
        }
      }
    }

    /**
     * Consumes what ends an expression in a list, a `;` or a line break, and
     * the whitespace and comments after it, telling whether another
     * expression follows: `false` at the end of the text (with or without a
     * trailing `;`), `true` when more text follows.
     *
     * @returns {boolean} Whether another expression follows.
     */
    consumeSeparator() {
      this._prot_consumePunctuation(';');
      this.skipToExpression();

      return this._prot_peek().kind !== 'end';
    }

    /**
     * Skips the whitespace and comments before an expression of a list, line
     * breaks included, which there end nothing.
     */
    skipToExpression() {
      this._prot_skipWhitespace();
    }

    /**
     * Parses the expression inside parentheses, after the `(`, up to the
     * `)`, which is left unconsumed.
     *
     * @override
     * @returns {Expression} The expression.
     */
    _impl_parseExpression() {
      const { base, steps } = this.parseExpression(false, ')');

      return new Expression(base, steps);
    }

    /**
     * Parses an expression among the entries of a compound literal, up to the
     * `,` or the closing bracket that ends it, which is left unconsumed.
     *
     * @override
     * @param {string} closer The closing bracket of the literal: `]` or `}`.
     * @param {?(BaseFabricValue|Construction|Expression)} [givenBase] The
     *   base, if it has been read already.
     * @returns {Expression} The expression.
     */
    _impl_parseEntryExpression(closer, givenBase = null) {
      const { base, steps } =
        this.parseExpression(false, closer, true, givenBase);

      return new Expression(base, steps);
    }

    /**
     * Parses the name after a `.`: an identifier, or a string literal
     * (the usual escape hatch for a name that is not an identifier, as with
     * quoted record keys, tags, and symbols), whose text is the name.
     *
     * @returns {string} The name.
     */
    #parseName() {
      const token = this._prot_next();

      switch (token.kind) {
        case 'word': {
          if (!Parser.#isIdentifier(token)) {
            throw FabrivalSyntaxError.notIdentifier(token.text, token.location);
          }
          return token.text;
        }

        case 'string': {
          return token.value;
        }

        default: {
          throw this._prot_mismatch(token, 'an identifier or a string');
        }
      }
    }

    /**
     * Parses the base of an expression: a variable, a literal (or a
     * construction), or a parenthesized expression. The one token of
     * lookahead decides which: a word is a literal if the value syntax
     * reserves it (`true`, `null`, and so on; `void` too, though it is not a
     * value on its own), and otherwise a variable, which must be an
     * identifier; a bare `(` opens a parenthesized expression (an instance,
     * a `blob` value, and a `hash` value open with `#`); and anything else
     * that can begin a value begins a literal, which the value parser then
     * reads in full (so an error inside it is the value parser's error), and
     * which is a construction if it has expressions inside it. A
     * format prefix is not allowed on a literal here.
     *
     * @returns {Variable|BaseFabricValue|Construction|Expression} The base.
     */
    #parseBase() {
      return this.#baseFrom(this._prot_next());
    }

    /**
     * Parses the base of an expression whose first token has been read, as
     * {@link #parseBase} does.
     *
     * @param {Token} token The first token.
     * @returns {Variable|BaseFabricValue|Construction|Expression} The base.
     */
    #baseFrom(token) {
      const what = 'a variable or a literal';

      switch (token.kind) {
        case 'end': {
          throw this._prot_mismatch(token, what);
        }

        case 'word': {
          const prefix = this._prot_consumeFormatPrefix(token);

          if (prefix !== null) {
            throw FabrivalSyntaxError.formatPrefixInExpression(
              prefix, token.location);
          } else if (LangValueParser.RESERVED_WORDS.includes(token.text)) {
            break;
          } else if (!Parser.#isIdentifier(token)) {
            throw FabrivalSyntaxError.notIdentifier(token.text, token.location);
          }

          return new Variable(token.text);
        }

        case 'punctuation': {
          if (token.isPunctuation('(')) {
            const inner = this._impl_parseExpression();

            this._prot_expectPunctuation(')');
            return inner;
          } else if (!Parser.#VALUE_OPENERS.includes(token.text)) {
            throw this._prot_mismatch(token, what);
          }

          break;
        }
      }

      // This grammar's value parser yields values and constructions.
      return /** @type {BaseFabricValue|Construction} */ (
        this._prot_valueFrom(token));
    }

    /**
     * Parses one argument of a step, through what ends it: an expression, a
     * base and its steps, then the `,` or the closing delimiter after it, which
     * is consumed. One which is a literal with no steps is that literal itself,
     * a value or a construction, which applying the step uses as is (a value)
     * or evaluates (a construction), as at a value position of a compound
     * literal; any other is a {@link Part} at the given position. Among a
     * method's arguments (where a `,` ends one), an argument may also be a
     * {@link Spread}, `...` and an expression; in a bracket step, a `...` is a
     * syntax error of its own.
     *
     * @param {Array<BaseFabricValue|Construction|Part|Spread>} args The
     *   arguments so far, to which this one is added.
     * @param {string} closer The closing delimiter of the step: `)` or `]`.
     * @param {boolean} commaEnds Whether a `,` ends the argument too.
     * @param {string} position The position: `methodArgument` or
     *   `bracketKey`.
     * @returns {boolean} Whether the closing delimiter ended it (rather than
     *   a `,`).
     */
    #parseArgumentInto(args, closer, commaEnds, position) {
      // We skip to the argument's first token, so that the text we keep for
      // errors begins there.
      this._prot_skipWhitespace();

      const mark  = this._prot_mark();
      const token = this._prot_next();

      if (token.isPunctuation('...')) {
        if (!commaEnds) {
          // A bracket step holds one expression.
          throw FabrivalSyntaxError.spreadInBracketStep(token.location);
        }

        const { base, steps } = this.parseExpression(false, closer, true);

        args.push(new Spread('argument', mark.textSince().trimEnd(),
          new Expression(base, steps)));

        // The expression ended at a `,` or the closing delimiter.
        return this._prot_next().isPunctuation(closer);
      }

      const base = this.#baseFrom(token);

      if ((base instanceof BaseFabricValue) || (base instanceof Construction)) {
        // A literal: if what ends the argument follows it, the literal is the
        // argument.
        const next = this._prot_next();

        if (next.isPunctuation(closer)) {
          mark.release();
          args.push(base);
          return true;
        } else if (commaEnds && next.isPunctuation(',')) {
          mark.release();
          args.push(base);
          return false;
        }

        // Steps follow, which the expression grammar reads from that token.
        this._prot_stream.resetToken();
      }

      const { steps } = this.parseExpression(false, closer, commaEnds, base);
      const text      = mark.textSince().trimEnd();

      // A parenthesized expression with no steps after it is the argument's
      // expression as it stands.
      const expression = ((steps.length === 0) && (base instanceof Expression))
        ? base
        : new Expression(base, steps);

      args.push(new Part(position, text, expression));

      // The expression ended at a `,` or the closing delimiter.
      return this._prot_next().isPunctuation(closer);
    }

    /**
     * Parses a method's argument list, after the `(`, through the `)`. Each
     * argument is an expression or a spread (see {@link #parseArgumentInto}),
     * which a `,` or the `)` ends.
     *
     * @returns {Array<BaseFabricValue|Construction|Part|Spread>} The
     *   arguments.
     */
    #parseArguments() {
      const args = [];

      if (this._prot_consumePunctuation(')') !== null) {
        return args;
      }

      while (!this.#parseArgumentInto(args, ')', true, 'methodArgument')) {
        // @emptyBlock
      }

      return args;
    }

    /**
     * Parses a bracket step's key, after the `[`, through the `]`: the one
     * argument of the method `[]`, which the bracket form calls, read as a
     * method's argument is (see {@link #parseArgumentInto}).
     *
     * @returns {BaseFabricValue|Construction|Part} The key.
     */
    #parseKey() {
      const args = [];

      this.#parseArgumentInto(args, ']', false, 'bracketKey');

      return args[0];
    }

    //
    // Static members
    //

    /**
     * @type {ReadonlyArray<string>} The punctuation tokens that open a
     * value.
     */
    static #VALUE_OPENERS = Object.freeze(['[', '{', '#']);

    /**
     * Indicates whether a `word` token's text is an identifier. A token the
     * tokenizer flags (`Token`'s `isIdentifier`, which the value tokenizer sets
     * on every word that is one) is taken without testing its text again; for
     * any other, we test its text (`@this/util`'s `IdentifierUtil`), since a
     * `false` flag means only that the tokenizer did not flag it.
     *
     * @param {Token} token The token.
     * @returns {boolean} `true` iff the token's text is an identifier.
     */
    static #isIdentifier(token) {
      return token.isIdentifier || IdentifierUtil.isIdentifier(token.text);
    }

    /**
     * Describes what may follow a step, for error messages.
     *
     * @param {boolean} inList Whether a `;` may end the expression.
     * @param {?string} closer What closing delimiter ends the expression, as
     *   {@link #parseExpression} takes it.
     * @param {boolean} commaEnds Whether a `,` ends the expression too.
     * @returns {string} The description.
     */
    static #stepEnds(inList, closer, commaEnds) {
      if (commaEnds) {
        return `\`[\`, \`.\`, \`,\`, or \`${closer}\``;
      } else if (closer !== null) {
        return `\`[\`, \`.\`, or \`${closer}\``;
      } else if (inList) {
        return '`[`, `.`, `;`, a line break, or end of expression';
      } else {
        return '`[`, `.`, or end of expression';
      }
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}
