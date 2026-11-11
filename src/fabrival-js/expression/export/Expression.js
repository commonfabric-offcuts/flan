import {
  BaseFabricValue, FabricInteger, FabricString, FabricSymbol
} from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalRuntimeError,
  FabrivalSyntaxError
} from '@this/error';
import { IdentifierUtil, StackOverflow, StringUtil } from '@this/util';

import { Construction } from '#p/Construction';
import { LangValueParser } from '#p/LangValueParser';
import { Part } from '#p/Part';
import { Step } from '#p/Step';
import { Variable } from '#p/Variable';
import { Environment } from '#x/Environment';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * A parsed expression, per the manual's Flan page: a base, which is a
 * variable (an identifier naming a binding in the environment), a literal
 * (a value in Flan, which is FVAL1's with the broad tag forms, and with no
 * format prefix), a construction (a compound literal with
 * parenthesized expressions inside it), or a parenthesized expression,
 * followed by zero or more steps, each `[<key>]` (a string or integer
 * literal), `.<name>`, or `.<name>(<arguments>)`. Evaluate it in an
 * {@link Environment} with {@link #evaluate}; {@link #freeVariables} says
 * which names that environment must bind.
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
   * @type {?ReadonlyArray<string>} The free variables, frozen, once they
   * have been asked for (see {@link #freeVariables}); `null` before.
   */
  #freeVariables = null;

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

  /**
   * @returns {Variable|BaseFabricValue|Construction|Expression} The base: a
   * variable, a literal, a construction, or a parenthesized expression.
   */
  get base() {
    return this.#base;
  }

  /**
   * @returns {ReadonlyArray<string>} The names of the variables this expression
   * refers to, directly, inside parentheses, or inside a construction (as
   * the base or a method argument), each once, in order of first
   * appearance; frozen. The environment it is evaluated in must bind them
   * all. (Worked out when first asked for, by a walk over the parts with
   * a list of what is yet to be visited, rather than by recursion, so that
   * it spends none of the stack per level of nesting; and kept.)
   */
  get freeVariables() {
    return this.#freeVariables ??= Expression.#freeVariablesOf(this);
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
   * with the step's arguments (any construction among them evaluated first,
   * left to right). A value's class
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
   *   cannot be applied; or if the evaluation runs out of the engine's call
   *   stack, which (for an expression within the limit on nesting) can
   *   only be for a caller which left it too little: the outermost
   *   evaluation (not one of a part, or of a parenthesized expression, while
   *   another is under way) turns the engine's stack overflow into this
   *   error.
   */
  evaluate(env, options = null) {
    if (!Expression.#evaluating) {
      return Expression.#evaluateOutermost(this, env, options);
    }

    if (!(env instanceof Environment)) {
      throw FabrivalArgumentError.mustBe('env', 'Environment');
    }

    const base = this.#base;
    let   current;

    if (base instanceof Variable) {
      current = env.lookup(base.name);
    } else if (base instanceof BaseFabricValue) {
      current = base;
    } else {
      current = base.evaluate(env, options);
    }

    // The steps are applied by a method of their own, so that this one,
    // which is on the path of every level of nesting, spends as little of
    // the stack as can be; with no steps and no option to check, there is
    // nothing for it to do.
    return ((this.#steps.length === 0)
        && ((options?.defaultHashAlgorithm ?? null) === null))
      ? current
      : this.#applySteps(current, env, options);
  }

  /**
   * Applies this expression's steps, for {@link #evaluate}, to the value of
   * its base.
   *
   * @param {BaseFabricValue} value The value of the base.
   * @param {Environment} env The environment.
   * @param {?{ defaultHashAlgorithm?: ?string }} options Evaluation options.
   * @returns {BaseFabricValue} The result.
   */
  #applySteps(value, env, options) {
    const given = options?.defaultHashAlgorithm ?? null;

    if ((given !== null) && !BaseFabricValue.HASH_ALGORITHMS.includes(given)) {
      throw FabrivalArgumentError.unknownHashAlgorithm(given);
    }

    const defaultHashAlgorithm =
      given ?? BaseFabricValue.DEFAULT_HASH_ALGORITHM;
    let current = value;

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
   * @type {boolean} Whether an evaluation is under way, so that a nested
   * one (of a part, or a parenthesized expression) leaves the backstop to
   * the outermost; see {@link #evaluate}.
   */
  static #evaluating = false;

  /**
   * Works out the free variables of an expression (see
   * {@link #freeVariables}), visiting its parts in the order they are
   * written: the base, then the constructions among the steps' arguments.
   * An expression whose free variables are known already is not visited
   * again.
   *
   * @param {Expression} expression The expression.
   * @returns {ReadonlyArray<string>} The names, frozen.
   */
  static #freeVariablesOf(expression) {
    const names = new Set();

    // What is yet to be visited, the next last: expressions, variables,
    // constructions, parts, and anything else a construction holds, which
    // has no variables.
    /** @type {Array<*>} */
    const pending = [expression];

    while (pending.length !== 0) {
      const item = pending.pop();

      if (item instanceof Expression) {
        const known = item.#freeVariables;

        if (known !== null) {
          for (const name of known) {
            names.add(name);
          }
          continue;
        }

        const steps = item.#steps;

        for (let i = steps.length - 1; i >= 0; i--) {
          const step = steps[i];

          if (!step.argsAreValues) {
            for (let j = step.args.length - 1; j >= 0; j--) {
              pending.push(step.args[j]);
            }
          }
        }

        pending.push(item.#base);
      } else if (item instanceof Variable) {
        names.add(item.name);
      } else if (item instanceof Part) {
        pending.push(item.expression);
      } else if (item instanceof Construction) {
        const parts = item.parts;

        for (let i = parts.length - 1; i >= 0; i--) {
          if (item.type === 'record') {
            // A record's parts are its entries, each a key and a value.
            pending.push(parts[i][1], parts[i][0]);
          } else {
            pending.push(parts[i]);
          }
        }
      }
    }

    return (names.size === 0)
      ? Expression.#NO_VARIABLES
      : Object.freeze([...names]);
  }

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

    return Expression.#parseOne(parser, false);
  }

  /**
   * Parses expression-list text: one or more expressions separated by `;`,
   * with a single `;` allowed at the end, per the manual's Flan page.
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
      result.push(Expression.#parseOne(parser, true));

      if (!parser.consumeSeparator()) {
        return result;
      }
    }
  }

  /**
   * Evaluates an expression as the outermost evaluation, the one with the
   * backstop against the engine's stack overflow (see {@link #evaluate}),
   * marking an evaluation as under way while it runs.
   *
   * @param {Expression} expression The expression.
   * @param {Environment} env The environment.
   * @param {?{ defaultHashAlgorithm?: ?string }} options Evaluation options.
   * @returns {BaseFabricValue} The result.
   */
  static #evaluateOutermost(expression, env, options) {
    Expression.#evaluating = true;

    try {
      return expression.evaluate(env, options);
    } catch (e) {
      throw StackOverflow.translate(
        e, () => FabrivalRuntimeError.nestingOutOfStack());
    } finally {
      Expression.#evaluating = false;
    }
  }

  /**
   * Parses one expression, for {@link #parse} or {@link #parseList}, which
   * is where every expression is read from, so it is where the engine's
   * stack overflow, if a caller leaves too little of the stack for the
   * expression, becomes a syntax error.
   *
   * @param {object} parser The parser, an instance of {@link #Parser}.
   * @param {boolean} inList Whether a `;` may end the expression.
   * @returns {Expression} The expression.
   */
  static #parseOne(parser, inList) {
    try {
      return parser.parseExpression(inList);
    } catch (e) {
      throw StackOverflow.translate(
        e, () => FabrivalSyntaxError.nestingOutOfStack(parser.location));
    }
  }

  /**
   * Applies one step to a value.
   *
   * @param {BaseFabricValue} value The value.
   * @param {Step} step The step.
   * @param {Environment} env The environment, for any construction among a
   *   method's arguments.
   * @param {?{ defaultHashAlgorithm?: ?string }} options The evaluation
   *   options, likewise.
   * @param {string} defaultHashAlgorithm The default hash algorithm.
   * @returns {BaseFabricValue} The result.
   */
  static #applyStep(value, step, env, options, defaultHashAlgorithm) {
    switch (step.kind) {
      case 'bracket': {
        return Expression.#applyIndex(value, step.key);
      }

      case 'getter': {
        return Expression.#applyGetter(value, step.name, defaultHashAlgorithm);
      }

      case 'method': {
        return Expression.#applyMethod(
          value, step.name, Expression.#argsOf(step, env, options));
      }
    }

    throw FabrivalArgumentError.mustBeOneOf('step.kind', Step.KINDS);
  }

  /**
   * Gets the argument values of a method step: its arguments, with any
   * construction among them evaluated, left to right.
   *
   * @param {Step} step The step.
   * @param {Environment} env The environment.
   * @param {?{ defaultHashAlgorithm?: ?string }} options The evaluation
   *   options.
   * @returns {ReadonlyArray<BaseFabricValue>} The argument values.
   */
  static #argsOf(step, env, options) {
    const args = step.args;

    if (step.argsAreValues) {
      return /** @type {ReadonlyArray<BaseFabricValue>} */ (args);
    }

    return args.map((arg) =>
      (arg instanceof Construction) ? arg.evaluate(env, options) : arg);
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
      // Flan's rule: `.hash` is `.hashUsing()` with the default
      // algorithm, which only the evaluator knows, so no value class defines
      // a `_model_hash`.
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
   * defines `_model_[]`; one that does not simply lacks it, which is reported
   * in the bracket form's own words.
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
   * @param {string} name The method name.
   * @param {ReadonlyArray<BaseFabricValue>} args The arguments.
   * @returns {BaseFabricValue} The result.
   */
  static #applyMethod(value, name, args) {
    return Expression.#callMethod(value, name, args,
      () => FabrivalRuntimeError.unsupportedMethod(
        Expression.#nameText(name), value.typeName));
  }

  /**
   * Gets the text of a member name as an error message spells it: as is for
   * an identifier, otherwise as the string literal that spells it.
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
   * its declared arity.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} name The method name (any text; `[]` for the bracket
   *   form).
   * @param {ReadonlyArray<BaseFabricValue>} args The arguments.
   * @param {() => FabrivalRuntimeError} missing Makes the error for a value
   *   whose type lacks the method.
   * @returns {BaseFabricValue} The result.
   */
  static #callMethod(value, name, args, missing) {
    const member = `_model_${name}`;

    // A method is a function member; a `_model_` getter is not callable.
    if (!(member in value) || (typeof value[member] !== 'function')) {
      throw missing();
    }

    const method = value[member];
    const arity  = method.length;

    if (args.length !== arity) {
      throw FabrivalRuntimeError.methodArgumentCount(
        Expression.#nameText(name), arity, args.length);
    }

    return method.apply(value, args);
  }

  /**
   * Parser for expression text. It is Flan's value parser
   * ({@link LangValueParser}), so that a literal base and a method's
   * arguments can be parsed as values with the same tokenizer over the same
   * stream, with Flan's broad tag forms and its constructions; and
   * it reads the expressions inside a construction's parentheses.
   */
  static #Parser = class Parser extends LangValueParser {
    // @defaultConstructor

    /**
     * @returns {{ path: ?string, line: ?number, column: ?number,
     *   valueIndex: ?number }} The location of the stream's current
     *   position, for an error.
     */
    get location() {
      return this._prot_location();
    }

    /**
     * Parses one expression at the top level: through the end of the text;
     * or, when in a list, through the `;` or end of text that follows it,
     * which is left unconsumed.
     *
     * @param {boolean} inList Whether a `;` may end the expression.
     * @returns {Expression} The expression.
     */
    parseExpression(inList) {
      return this._impl_parseExpression(inList, false);
    }

    /**
     * Parses one expression: by default, the expression inside parentheses,
     * after the `(`, through the `)` that closes them, as the value parser
     * asks for it; or, as {@link #parseExpression} asks for it, at the top
     * level. The `;` or `)` is left unconsumed. (A parenthesized expression
     * is read by this method itself, with no other method of this class
     * between, to spend as little of the stack per level as can be.)
     *
     * @override
     * @param {boolean} [inList] Whether a `;` may end the expression.
     * @param {boolean} [inParens] Whether a `)` ends the expression (and
     *   the end of the text is an error).
     * @returns {Expression} The expression.
     */
    _impl_parseExpression(inList = false, inParens = true) {
      // The base. The kinds of base that nest are read here, and the rest
      // by `#baseFrom()`.
      const first = this._prot_next();
      let   base;

      if (first.isPunctuation('(')) {
        this._prot_enterLevel(first);
        base = this._impl_parseExpression();
        this._prot_expectPunctuation(')');
        this._prot_leaveLevel();
      } else if ((first.kind === 'punctuation')
          && Parser.#VALUE_OPENERS.includes(first.text)) {
        // This grammar's value parser yields values and constructions.
        base = /** @type {BaseFabricValue|Construction} */ (
          this._prot_valueFrom(first));
      } else {
        base = this.#baseFrom(first);
      }

      const steps = [];
      const ends  = Parser.#stepEnds(inList, inParens);

      for (;;) {
        const next = this._prot_peek();

        if ((inList && next.isPunctuation(';'))
            || (inParens && next.isPunctuation(')'))) {
          return new Expression(base, steps);
        }

        const mark  = this._prot_mark();
        const token = this._prot_next();

        if (token.kind === 'end') {
          mark.release();
          if (inParens) {
            throw this._prot_mismatch(token, ends);
          }
          return new Expression(base, steps);
        } else if (token.isPunctuation('[')) {
          const key = this.#parseKey();
          this._prot_expectPunctuation(']');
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
          throw this._prot_mismatch(token, ends);
        }
      }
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
     * Parses the base of an expression, given its first token, which is
     * neither a `(` nor a token that opens a compound literal (those
     * {@link #_impl_parseExpression} reads itself): a variable, or a
     * literal with no nesting. The one token of lookahead decides which: a
     * word is a literal if the value syntax reserves it (`true`, `null`, and
     * so on; `void` too, though it is not a value on its own), and otherwise
     * a variable, which must be an identifier; and any other token that can
     * begin a value begins a literal, which the value parser reads (so that
     * an error in it is the value parser's error). (A parenthesized
     * expression opens with a bare `(`; an instance with `#`, a primitive
     * form with `##`, and the `bytes` and `hash` forms with the token `[:`,
     * so a lone `[` is an array; each of these is read in full by the value
     * parser too, and is a construction if it has parenthesized parts inside
     * it.) A format prefix is not allowed on a literal here.
     *
     * @param {Token} token The first token.
     * @returns {Variable|BaseFabricValue} The base.
     */
    #baseFrom(token) {
      const what = 'a variable or a literal';

      switch (token.kind) {
        case 'end':
        case 'punctuation': {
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
      }

      // This grammar's value parser yields a value for a token that opens
      // no compound literal.
      return /** @type {BaseFabricValue} */ (this._prot_valueFrom(token));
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
     * Parses a method's argument list, after the `(`, through the `)`. Each
     * argument is a literal, which may be a construction.
     *
     * @returns {Array<BaseFabricValue|Construction>} The arguments.
     */
    #parseArguments() {
      const args = [];

      if (this._prot_consumePunctuation(')') !== null) {
        return args;
      }

      for (;;) {
        // This grammar's value parser yields values and constructions.
        args.push(/** @type {BaseFabricValue|Construction} */ (
          this.parseValue()));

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
     * Indicates whether a `word` token's text is an identifier. A token the
     * tokenizer vouches for (`Token`'s `isIdentifier`, which the value
     * tokenizer sets on every word that is one) is taken without testing its
     * text again; any other has its text tested (`@this/util`'s
     * `IdentifierUtil`), since the flag being `false` says only that the
     * tokenizer did not vouch for it.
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
    static #VALUE_OPENERS = Object.freeze(
      ['[', '{', '#', '##', LangValueParser.HASH_FORM_OPENER]);

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}
