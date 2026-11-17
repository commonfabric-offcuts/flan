import { BaseFabricValue } from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalRuntimeError,
  FabrivalSyntaxError
} from '@this/error';
import { IdentifierUtil, StringUtil } from '@this/util';

import { Access } from '#p/Access';
import { Construction } from '#p/Construction';
import { LangValueParser } from '#p/LangValueParser';
import { Part } from '#p/Part';
import { Spread } from '#p/Spread';
import { Variable } from '#p/Variable';
import { Environment } from '#x/Environment';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * A parsed expression, per the manual's Flan page: a variable (an identifier
 * naming a binding in the environment), a literal (a value in Flan, which is
 * FVAL1's with the broad tag forms, and with no format prefix), a
 * construction (a compound literal with expressions, `void` entries, or
 * spread entries inside it), or a parenthesized expression; or an expression
 * followed by an accessor (`.<name>`), a method call
 * (`.<name>(<arguments>)`), a bracket form (`[<key>]`), or a call
 * (`(<arguments>)`), where the key and each argument are expressions. An
 * instance holds the first of those, the grammar's `primary`, and the
 * {@link Access}es which follow it, in order, each applying to the value of
 * the expression before it, its receiver.
 * Evaluate it in an {@link Environment} with {@link #evaluate};
 * {@link #freeVariables} gives the names that environment must bind.
 */
export class Expression {
  /**
   * @type {Variable|BaseFabricValue|Construction|Expression} The `primary`:
   * a variable, a literal, a construction, or a parenthesized expression.
   */
  #primary;

  /** @type {ReadonlyArray<Access>} What follows the `primary`, in order. */
  #accesses;

  /**
   * Constructs an instance. Use {@link #parse} rather than calling this
   * directly.
   *
   * @param {Variable|BaseFabricValue|Construction|Expression} primary The
   *   `primary`: a variable, a literal, a construction, or a parenthesized
   *   expression.
   * @param {Array<Access>} accesses What follows it, in order.
   */
  constructor(primary, accesses) {
    if (!(primary instanceof Variable) && !(primary instanceof BaseFabricValue)
        && !(primary instanceof Construction)
        && !(primary instanceof Expression)) {
      throw FabrivalArgumentError.mustBe(
        'primary', 'Variable, BaseFabricValue, Construction, or Expression');
    } else if (!accesses.every((access) => access instanceof Access)) {
      throw FabrivalArgumentError.mustBe('accesses', 'Array<Access>');
    }

    this.#primary  = primary;
    this.#accesses = Object.freeze([...accesses]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {Variable|BaseFabricValue|Construction|Expression} The
   * `primary`: a variable, a literal, a construction, or a parenthesized
   * expression.
   */
  get primary() {
    return this.#primary;
  }

  /**
   * @returns {ReadonlyArray<string>} The names of the variables this expression
   * refers to, directly, inside parentheses, inside a construction, or in
   * arguments (a method call's or a call's arguments, or a bracket form's
   * key), each once, in order of first appearance; frozen. The environment
   * it is evaluated in must bind them all.
   */
  get freeVariables() {
    const primary = this.#primary;
    const names   = new Set();

    if (primary instanceof Variable) {
      names.add(primary.name);
    } else if (!(primary instanceof BaseFabricValue)) {
      for (const name of primary.freeVariables) {
        names.add(name);
      }
    }

    for (const access of this.#accesses) {
      for (const name of access.freeVariables) {
        names.add(name);
      }
    }

    return (names.size === 0)
      ? Expression.#NO_VARIABLES
      : Object.freeze([...names]);
  }

  /**
   * @returns {number} The number of accessors, method calls, bracket forms,
   * and calls which follow the `primary`.
   */
  get accessCount() {
    return this.#accesses.length;
  }

  /**
   * Evaluates this expression in the given environment: the `primary`
   * evaluates to the value bound to its name (a variable), to itself (a
   * literal), to the value it builds (a construction, whose parts are
   * evaluated in the same environment), or to its own result (a
   * parenthesized expression), and what follows it is applied to that in
   * order, each to the result of the one before, its receiver. An accessor
   * reads the like-named `_model_<name>` getter on the receiver; a bracket
   * form is a call of the method `[]` (the member `_model_[]`) with the key
   * as its one argument; a method call calls the like-named
   * `_model_<name>()` method with its arguments; a call is a call of the
   * method `()` (the member `_model_()`) with its arguments. The arguments
   * of a bracket form, a method call, or a call (any that is not a value)
   * are evaluated first, left to right, in the same environment, and then
   * the method is looked up and called. A value's class defines exactly the
   * members for the accessors and methods it supports, so one whose member
   * the receiver lacks is a runtime error here, and the value classes do the
   * rest of the checking and throw the other runtime errors; this method
   * also checks a method's argument count (against the member's declared
   * arity; the method `()` checks its own) and reports which accessor,
   * method call, bracket form, or call failed.
   *
   * @param {Environment} env The environment, which must bind every name in
   *   {@link #freeVariables}.
   * @returns {BaseFabricValue} The result.
   * @throws {FabrivalRuntimeError} Thrown if a variable is unbound or
   *   anything which follows the `primary` cannot be applied.
   */
  evaluate(env) {
    if (!(env instanceof Environment)) {
      throw FabrivalArgumentError.mustBe('env', 'Environment');
    }

    const primary = this.#primary;
    let   current;

    if (primary instanceof Variable) {
      current = env.lookup(primary.name);
    } else if (primary instanceof BaseFabricValue) {
      current = primary;
    } else {
      current = primary.evaluate(env);
    }

    for (const access of this.#accesses) {
      try {
        current = Expression.#applyAccess(current, access, env);
      } catch (e) {
        if (e instanceof FabrivalRuntimeError) {
          throw FabrivalRuntimeError.inAccess(
            access.kindName, access.text, e);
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

    const { primary, accesses } = parser.parseExpression(false);

    return new Expression(primary, accesses);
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
      const { primary, accesses } = parser.parseExpression(true);

      result.push(new Expression(primary, accesses));

      if (!parser.consumeSeparator()) {
        return result;
      }
    }
  }

  /**
   * Applies an accessor, a method call, a bracket form, or a call to a
   * value, its receiver.
   *
   * @param {BaseFabricValue} value The receiver.
   * @param {Access} access What to apply.
   * @param {Environment} env The environment, for the arguments.
   * @returns {BaseFabricValue} The result.
   */
  static #applyAccess(value, access, env) {
    switch (access.kind) {
      case 'accessor': {
        return Expression.#applyAccessor(value, access.name);
      }

      case 'bracket': {
        return Expression.#applyIndex(value, access.keyValue(env));
      }

      case 'call': {
        return Expression.#applyCall(value, access, access.argValues(env));
      }

      case 'method': {
        return Expression.#applyMethod(
          value, access, access.argValues(env));
      }
    }

    throw FabrivalArgumentError.mustBeOneOf('access.kind', Access.KINDS);
  }

  /**
   * Applies a call: a call of the method `()` with the call's arguments. A
   * value class that supports calls defines `_model_()`; one that does not
   * simply lacks it, which this reports in words for a call.
   *
   * @param {BaseFabricValue} value The receiver.
   * @param {Access} access The call.
   * @param {ReadonlyArray<BaseFabricValue>} args The values of its
   *   arguments, as `Access.argValues()` gives them.
   * @returns {BaseFabricValue} The result.
   */
  static #applyCall(value, access, args) {
    return Expression.#callMethod(value, Access.CALL_NAME, args,
      () => FabrivalRuntimeError.notCallable(value.typeName),
      access.hasSpread ? access : null);
  }

  /**
   * Applies an accessor.
   *
   * @param {BaseFabricValue} value The receiver.
   * @param {string} name The accessor name.
   * @returns {BaseFabricValue} The result.
   */
  static #applyAccessor(value, name) {
    const member = `_model_${name}`;

    // An accessor's member is not a function; a `_model_` function is a
    // method, which an accessor does not reach.
    if (!(member in value) || (typeof value[member] === 'function')) {
      throw FabrivalRuntimeError.unsupportedAccessor(
        Expression.#nameText(name), value.typeName);
    }

    return value[member];
  }

  /**
   * Applies a bracket form: a call of the method `[]` with the key or index
   * as its one argument. A value class that supports the bracket form
   * defines `_model_[]`; one that does not simply lacks it, which this reports
   * in words for the bracket form.
   *
   * @param {BaseFabricValue} value The receiver.
   * @param {BaseFabricValue} key The key or index.
   * @returns {BaseFabricValue} The result.
   */
  static #applyIndex(value, key) {
    return Expression.#callMethod(value, '[]', [key],
      () => FabrivalRuntimeError.notIndexable(value.typeName));
  }

  /**
   * Applies a method call: checks that the receiver has the method and that
   * the argument count matches its declared arity, then calls the receiver's
   * `_model_<name>()`, which checks the arguments themselves.
   *
   * @param {BaseFabricValue} value The receiver.
   * @param {Access} access The method call.
   * @param {ReadonlyArray<BaseFabricValue>} args The values of its
   *   arguments, as `Access.argValues()` gives them.
   * @returns {BaseFabricValue} The result.
   */
  static #applyMethod(value, access, args) {
    const name = access.name;

    return Expression.#callMethod(value, name, args,
      () => FabrivalRuntimeError.unsupportedMethod(
        Expression.#nameText(name), value.typeName),
      access.hasSpread ? access : null);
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
   * its declared arity, except for the method `()`, which takes any number of
   * arguments and checks the count itself. With spreads among the arguments,
   * the count is that of the arguments they stand for, which we compare with
   * the arity before placing any spread's elements, so that an array of any
   * length costs no more than a short one when the count is wrong.
   *
   * @param {BaseFabricValue} value The receiver.
   * @param {string} name The method name (any text; `[]` for the bracket
   *   form, `()` for a call).
   * @param {ReadonlyArray<BaseFabricValue>} args The arguments; or, with
   *   `spreadAccess`, the values of its arguments, a spread's being its
   *   array.
   * @param {() => FabrivalRuntimeError} missing Makes the error for a value
   *   whose type lacks the method.
   * @param {?Access} [spreadAccess] The method call or call, if it has
   *   spreads among its arguments; else `null`.
   * @returns {BaseFabricValue} The result.
   */
  static #callMethod(value, name, args, missing, spreadAccess = null) {
    const member = `_model_${name}`;

    // A method is a function member; an accessor's member is not callable.
    if (!(member in value) || (typeof value[member] !== 'function')) {
      throw missing();
    }

    const method = value[member];

    if (name !== Access.CALL_NAME) {
      const arity = method.length;
      const count = (spreadAccess === null)
        ? args.length
        : spreadAccess.spreadCount(args);

      if (count !== arity) {
        throw FabrivalRuntimeError.methodArgumentCount(
          Expression.#nameText(name), arity, count);
      }
    }

    return method.apply(value,
      (spreadAccess === null) ? args : spreadAccess.spreadValues(args));
  }

  /**
   * Parser for expression text. It is Flan's value parser
   * ({@link LangValueParser}), so that a literal can be parsed as a value
   * with the same tokenizer over the same stream, with Flan's broad tag forms
   * and its constructions; and it reads the expressions inside a
   * construction, and those among arguments.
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
     * (the `)` of a parenthesized expression, the `]` of a bracket form's
     * key), or the `,` or the closing delimiter that ends it where a `,` ends
     * one too (among the entries of a compound literal, as an array element,
     * a record value, a hole count, or a spread's operand; and among a
     * method call's or a call's arguments). What ends it (the `;`, the line
     * break, the `,`, or the closing delimiter) is left unconsumed.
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
     *   an argument list, `]` inside a bracket form, and among the entries of
     *   a compound literal, the closing bracket of the literal (`]` or `}`);
     *   or `null` if none does.
     * @param {boolean} [commaEnds] Whether a `,` ends the expression too, as
     *   it does among the entries of a compound literal and among a method
     *   call's or a call's arguments.
     * @param {?(Variable|BaseFabricValue|Construction|Expression)}
     *   [givenPrimary] The `primary`, if it has been read already, in which
     *   case what follows it is read from the next token.
     * @returns {{ primary: Variable|BaseFabricValue|Construction|Expression,
     *   accesses: Array<Access> }} The `primary` and what follows it.
     */
    parseExpression(inList, closer = null, commaEnds = false,
        givenPrimary = null) {
      if (inList) {
        this._prot_endAtLineBreaks();
      }

      const primary  = givenPrimary ?? this.#parsePrimary();
      const accesses = [];

      for (;;) {
        if (inList) {
          this._prot_endAtLineBreaks();
        }

        const next = this._prot_peek();

        if ((inList && next.isPunctuation(';'))
            || ((closer !== null) && next.isPunctuation(closer))
            || (commaEnds && next.isPunctuation(','))) {
          return { primary, accesses };
        }

        const mark  = this._prot_mark();
        const token = this._prot_next();

        if (token.kind === 'end') {
          mark.release();
          if (closer !== null) {
            throw this._prot_mismatch(token,
              Parser.#expressionEnds(inList, closer, commaEnds));
          }
          return { primary, accesses };
        } else if (token.isPunctuation('[')) {
          const key = this.#parseKey();
          accesses.push(Access.bracket(mark.textSince().trim(), key));
        } else if (token.isPunctuation('.')) {
          const name = this.#parseName();
          if (this._prot_consumePunctuation('(') !== null) {
            const args = this.#parseArguments('methodArgument');
            accesses.push(
              Access.method(mark.textSince().trim(), name, args));
          } else {
            accesses.push(Access.accessor(mark.textSince().trim(), name));
          }
        } else if (token.isPunctuation('(')) {
          const args = this.#parseArguments('callArgument');
          accesses.push(Access.call(mark.textSince().trim(), args));
        } else {
          throw this._prot_mismatch(token,
            Parser.#expressionEnds(inList, closer, commaEnds));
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
      const { primary, accesses } = this.parseExpression(false, ')');

      return new Expression(primary, accesses);
    }

    /**
     * Parses an expression among the entries of a compound literal, up to the
     * `,` or the closing bracket that ends it, which is left unconsumed.
     *
     * @override
     * @param {string} closer The closing bracket of the literal: `]` or `}`.
     * @param {?(BaseFabricValue|Construction|Expression)} [givenPrimary] The
     *   `primary`, if it has been read already.
     * @returns {Expression} The expression.
     */
    _impl_parseEntryExpression(closer, givenPrimary = null) {
      const { primary, accesses } =
        this.parseExpression(false, closer, true, givenPrimary);

      return new Expression(primary, accesses);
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
     * Parses the `primary` of an expression: a variable, a literal (or a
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
     * @returns {Variable|BaseFabricValue|Construction|Expression} The
     *   `primary`.
     */
    #parsePrimary() {
      return this.#primaryFrom(this._prot_next());
    }

    /**
     * Parses the `primary` of an expression whose first token has been read,
     * as {@link #parsePrimary} does.
     *
     * @param {Token} token The first token.
     * @returns {Variable|BaseFabricValue|Construction|Expression} The
     *   `primary`.
     */
    #primaryFrom(token) {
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
     * Parses one argument, through what ends it: an expression, then the `,`
     * or the closing delimiter after it, which is consumed. One which is a
     * literal with nothing applied to it is that literal itself, a value or a
     * construction, which is used as is (a value) or evaluated (a
     * construction), as at a value position of a compound literal; any other
     * is a {@link Part} at the given position. Among a method call's or a
     * call's arguments (where a `,` ends one), an argument may also be a
     * {@link Spread}, `...` and an expression; in a bracket form, a `...` is
     * a syntax error of its own.
     *
     * @param {Array<BaseFabricValue|Construction|Part|Spread>} args The
     *   arguments so far, to which this one is added.
     * @param {string} closer The closing delimiter of the argument list or
     *   the bracket form: `)` or `]`.
     * @param {boolean} commaEnds Whether a `,` ends the argument too.
     * @param {string} position The position: `methodArgument`,
     *   `callArgument`, or `bracketKey`.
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
          // A bracket form holds one expression.
          throw FabrivalSyntaxError.spreadInBracketForm(token.location);
        }

        const { primary, accesses } =
          this.parseExpression(false, closer, true);

        args.push(new Spread('argument', mark.textSince().trimEnd(),
          new Expression(primary, accesses)));

        // The expression ended at a `,` or the closing delimiter.
        return this._prot_next().isPunctuation(closer);
      }

      const primary = this.#primaryFrom(token);

      if ((primary instanceof BaseFabricValue)
          || (primary instanceof Construction)) {
        // A literal: if what ends the argument follows it, the literal is the
        // argument.
        const next = this._prot_next();

        if (next.isPunctuation(closer)) {
          mark.release();
          args.push(primary);
          return true;
        } else if (commaEnds && next.isPunctuation(',')) {
          mark.release();
          args.push(primary);
          return false;
        }

        // More of the expression follows, which the expression grammar reads
        // from that token.
        this._prot_stream.resetToken();
      }

      const { accesses } =
        this.parseExpression(false, closer, commaEnds, primary);
      const text         = mark.textSince().trimEnd();

      // A parenthesized expression with nothing after it is the argument's
      // expression as it stands.
      const expression =
        ((accesses.length === 0) && (primary instanceof Expression))
          ? primary
          : new Expression(primary, accesses);

      args.push(new Part(position, text, expression));

      // The expression ended at a `,` or the closing delimiter.
      return this._prot_next().isPunctuation(closer);
    }

    /**
     * Parses a method call's or a call's argument list, after the `(`, through
     * the `)`. Each argument is an expression or a spread (see
     * {@link #parseArgumentInto}), which a `,` or the `)` ends.
     *
     * @param {string} position The position of each argument which is a
     *   part: `methodArgument` or `callArgument`.
     * @returns {Array<BaseFabricValue|Construction|Part|Spread>} The
     *   arguments.
     */
    #parseArguments(position) {
      const args = [];

      if (this._prot_consumePunctuation(')') !== null) {
        return args;
      }

      while (!this.#parseArgumentInto(args, ')', true, position)) {
        // @emptyBlock
      }

      return args;
    }

    /**
     * Parses a bracket form's key, after the `[`, through the `]`: the one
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
     * Describes what may follow an expression, for error messages.
     *
     * @param {boolean} inList Whether a `;` may end the expression.
     * @param {?string} closer What closing delimiter ends the expression, as
     *   {@link #parseExpression} takes it.
     * @param {boolean} commaEnds Whether a `,` ends the expression too.
     * @returns {string} The description.
     */
    static #expressionEnds(inList, closer, commaEnds) {
      if (commaEnds) {
        return `\`[\`, \`.\`, \`(\`, \`,\`, or \`${closer}\``;
      } else if (closer !== null) {
        return `\`[\`, \`.\`, \`(\`, or \`${closer}\``;
      } else if (inList) {
        return '`[`, `.`, `(`, `;`, a line break, or end of expression';
      } else {
        return '`[`, `.`, `(`, or end of expression';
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
