import { BaseFabricValue } from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalRuntimeError,
  FabrivalSyntaxError
} from '@this/error';
import { IdentifierUtil, StringUtil } from '@this/util';

import { Access } from '#p/Access';
import { Construction } from '#p/Construction';
import { Declaration } from '#p/Declaration';
import { LangValueParser } from '#p/LangValueParser';
import { Part } from '#p/Part';
import { Spread } from '#p/Spread';
import { Variable } from '#p/Variable';
import { VoidWrangler } from '#p/VoidWrangler';
import { Environment } from '#x/Environment';

/** @typedef {import('@this/lexer').Mark} Mark */
/** @typedef {import('@this/lexer').Token} Token */

/**
 * A parsed expression, per the manual's Flan page: a variable (an identifier
 * naming a binding in the environment), a literal (a value in Flan, which is
 * FVAL1's with the broad tag forms, and with no format prefix), a
 * construction (a compound literal with expressions, `void` entries, or
 * spread entries inside it), or a parenthesized expression; or an expression
 * followed by a getter call (`.<name>`), a method call
 * (`.<name>(<arguments>)`), a bracket form (`[<key>]`), or a call
 * (`(<arguments>)`), where the key and each argument are expressions; or a
 * prefix operator (`!`, `~`, `+`, or `-`) and the expression it applies to,
 * its operand (which is defined as a method call on the operand: `!a` is
 * `(a)."op !"()`); or a `void` wrangler, two or more of those with a `??`
 * between each and the next. An instance holds the first of those, the
 * grammar's `primary` (or, for a prefix operator, its operand), and
 * the {@link Access}es which follow it, in order, each applying to the value
 * of the expression before it, its receiver (for a prefix operator, the one
 * method call); or it holds a
 * {@link VoidWrangler} in the `primary`'s place, with nothing following it
 * (what follows an expression binds tighter than `??`, so anything applied
 * to a `void` wrangler is applied to it in parentheses, which makes it the
 * `primary` of another instance).
 * Evaluate it in an {@link Environment} with {@link #evaluate};
 * {@link #freeVariables} gives the names that environment must bind.
 */
export class Expression {
  /**
   * @type {Variable|BaseFabricValue|Construction|Expression|VoidWrangler} The
   * `primary`: a variable, a literal, a construction, or a parenthesized
   * expression; or the `void` wrangler which this expression is.
   */
  #primary;

  /** @type {ReadonlyArray<Access>} What follows the `primary`, in order. */
  #accesses;

  /**
   * Constructs an instance. Use {@link #parse} rather than calling this
   * directly.
   *
   * @param {Variable|BaseFabricValue|Construction|Expression|VoidWrangler}
   *   primary The `primary`: a variable, a literal, a construction, or a
   *   parenthesized expression; or the `void` wrangler which the expression
   *   is.
   * @param {Array<Access>} accesses What follows it, in order: nothing, for
   *   a `void` wrangler.
   */
  constructor(primary, accesses) {
    if (!(primary instanceof Variable) && !(primary instanceof BaseFabricValue)
        && !(primary instanceof Construction)
        && !(primary instanceof Expression)
        && !(primary instanceof VoidWrangler)) {
      throw FabrivalArgumentError.mustBe('primary',
        'Variable, BaseFabricValue, Construction, Expression, or VoidWrangler');
    } else if (!accesses.every((access) => access instanceof Access)) {
      throw FabrivalArgumentError.mustBe('accesses', 'Array<Access>');
    } else if ((primary instanceof VoidWrangler) && (accesses.length !== 0)) {
      throw FabrivalArgumentError.mustBe(
        'accesses', 'empty for a VoidWrangler');
    }

    this.#primary  = primary;
    this.#accesses = Object.freeze([...accesses]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {Variable|BaseFabricValue|Construction|Expression|VoidWrangler}
   * The `primary`: a variable, a literal, a construction, or a parenthesized
   * expression; or the `void` wrangler which this expression is.
   */
  get primary() {
    return this.#primary;
  }

  /**
   * @returns {ReadonlyArray<string>} The names of the variables this expression
   * refers to, directly, inside parentheses, inside a construction, in
   * arguments (a method call's or a call's arguments, or a bracket form's
   * key), or in a `void` wrangler, each once, in order of first appearance;
   * frozen. The environment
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
   * @returns {number} The number of getter calls, method calls, bracket forms,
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
   * order, each to the result of the one before, its receiver. (A `void`
   * wrangler in the `primary`'s place evaluates as {@link VoidWrangler}
   * says, and nothing follows it.) Each of
   * those is a call of a method of the receiver: a method call, of the
   * method it names, with its arguments; a getter call `.<name>`, of the
   * method `get <name>` with no arguments; a bracket form, of the method
   * `op []` with the key as its one argument; and a call, of the method
   * `op ()` with its arguments. The arguments (any that is not a value) are
   * evaluated first, left to right, in the same environment, and then the
   * method is looked up, as the receiver's member named `_model_` and then
   * the method's name, and called. A value's class defines exactly the
   * members for the methods its type has, so a method whose member the
   * receiver lacks is a runtime error here, which each form reports in its
   * own words; and the value classes do the rest of the checking and throw
   * the other runtime errors. This method also checks a method's argument
   * count (against the member's declared arity; the method `op ()` checks
   * its own) and reports which getter call, method call, bracket form, or call
   * failed.
   *
   * An expression may produce no value, as a call of a method or a function
   * which produces none does. This method is for a caller which accepts
   * that, as the top level of a program does; {@link #evaluate} is for one
   * which requires a value.
   *
   * @param {Environment} env The environment, which must bind every name in
   *   {@link #freeVariables}.
   * @returns {?BaseFabricValue} The result, or `null` if the expression
   *   produces no value.
   * @throws {FabrivalRuntimeError} Thrown if a variable is unbound or
   *   anything which follows the `primary` cannot be applied.
   */
  evaluateElseNull(env) {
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
      // A construction always builds a value; a parenthesized expression
      // produces what the expression in it does, which may be none, and so
      // does a `void` wrangler.
      current = (primary instanceof Construction)
        ? primary.evaluate(env)
        : primary.evaluateElseNull(env);
    }

    for (const access of this.#accesses) {
      try {
        if (current === null) {
          // What came before produced no value, so there is no receiver.
          throw FabrivalRuntimeError.noValueFor(
            `the receiver of a ${access.kindName}`);
        }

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

  /**
   * Evaluates this expression in the given environment, as
   * {@link #evaluateElseNull} does, for its value: an expression which
   * produces no value is a runtime error here.
   *
   * @param {Environment} env The environment, which must bind every name in
   *   {@link #freeVariables}.
   * @returns {BaseFabricValue} The result.
   * @throws {FabrivalRuntimeError} Thrown as {@link #evaluateElseNull} does,
   *   and if the expression produces no value.
   */
  evaluate(env) {
    const result = this.evaluateElseNull(env);

    if (result === null) {
      throw FabrivalRuntimeError.noValueFor('a result');
    }

    return result;
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} Empty, for {@link #freeVariables}. */
  static #NO_VARIABLES = Object.freeze([]);

  /**
   * Parses the text of one expression. A line break in it is whitespace like
   * any other, since only a statement list ends an expression at one (see
   * {@link #parseStatements}). A `const` declaration is a statement and not
   * an expression, so its text is a syntax error here.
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
   * Parses statement-list text, per the manual's Flan page, into its
   * statements: one or more, each an expression or a `const` declaration,
   * each ended by a `;` or by a line break outside every delimiter and
   * comment, with a single `;` allowed at the end. Line breaks between
   * statements are whitespace. An empty list, an empty element, and a second
   * declaration of a name are syntax errors. This is what `Program.parse()`
   * is made of, and a `Program` is what evaluates the statements; the parser
   * is this class's, since a statement's expression is read by it.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {Array<Expression|Declaration>} The parsed statements, in order.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not a
   *   valid statement list.
   */
  static parseStatements(source, path = null) {
    const parser = new Expression.#Parser(source, path);
    const result = [];

    parser.skipToStatement();

    for (;;) {
      result.push(parser.parseStatement());

      if (!parser.consumeSeparator()) {
        return result;
      }
    }
  }

  /**
   * Applies a getter call, a method call, a bracket form, or a call to a
   * value, its receiver: calls the method which the form calls, with the
   * values of the form's arguments. The receiver's member for the method
   * must exist, and the argument count must match the member's declared
   * arity (or be within it and the optional arguments its class declares
   * for it), except for the method `op ()`, which takes any number of
   * arguments and checks the count itself. With spreads among the
   * arguments, the count is that of the arguments they stand for, which we
   * compare with the arity before placing any spread's elements, so that an
   * array of any length costs no more than a short one when the count is
   * wrong.
   *
   * @param {BaseFabricValue} value The receiver.
   * @param {Access} access What to apply.
   * @param {Environment} env The environment, for the arguments.
   * @returns {?BaseFabricValue} The result, or `null` for no value.
   */
  static #applyAccess(value, access, env) {
    const args   = access.argValues(env);
    const method = value[access.member];

    // Every member of the model protocol is a method.
    if (typeof method !== 'function') {
      throw Expression.#missingMethod(value, access);
    }

    const hasSpread = access.hasSpread;

    if (!access.isVariadic) {
      const arity    = method.length;
      const optional = BaseFabricValue.optionalArgumentsOf(method);
      const count    = hasSpread ? access.spreadCount(args) : args.length;

      if ((count < arity) || (count > (arity + optional))) {
        const name = Expression.#nameText(access.methodName);

        throw (optional === 0)
          ? FabrivalRuntimeError.methodArgumentCount(name, arity, count)
          : FabrivalRuntimeError.methodArgumentCountRange(
            name, arity, arity + optional, count);
      }
    }

    return method.apply(value, hasSpread ? access.spreadValues(args) : args);
  }

  /**
   * Makes the error for applying a form to a receiver whose type lacks the
   * method the form calls, in the words of the form.
   *
   * @param {BaseFabricValue} value The receiver.
   * @param {Access} access What was applied.
   * @returns {FabrivalRuntimeError} The error.
   */
  static #missingMethod(value, access) {
    const typeName = value.typeName;

    if (typeName === 'object') {
      // Which methods an object has is a matter of the object, not of its
      // type, so we name the object and the method it lacks.
      return FabrivalRuntimeError.objectLacksMethod(
        access.kind, /** @type {*} */ (value).name,
        ((access.kind === 'getter') || (access.kind === 'method'))
          ? Expression.#nameText(access.name)
          : null);
    }

    switch (access.kind) {
      case 'getter': {
        return FabrivalRuntimeError.unsupportedGetter(
          Expression.#nameText(access.name), typeName);
      }

      case 'bracket': {
        return FabrivalRuntimeError.notIndexable(typeName);
      }

      case 'call': {
        return FabrivalRuntimeError.notCallable(typeName);
      }

      default: {
        return FabrivalRuntimeError.unsupportedMethod(
          Expression.#nameText(access.name), typeName);
      }
    }
  }

  /**
   * Gets the text of a method name, or of the name in a getter call, as an
   * error message writes it: as is for an identifier, otherwise as the string
   * literal that denotes it.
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
   * Parser for expression text. It is Flan's value parser
   * ({@link LangValueParser}), so that a literal can be parsed as a value
   * with the same tokenizer over the same stream, with Flan's broad tag forms
   * and its constructions; and it reads the expressions inside a
   * construction, and those among arguments.
   */
  static #Parser = class Parser extends LangValueParser {
    /**
     * @type {Set<string>} The names declared so far by the statements of the
     * list being parsed.
     */
    #declared = new Set();

    /**
     * @type {WeakMap<Expression, string>} The prefix operators' forms this
     * parser has made (see {@link #parsePrefixRest}), each with its operator
     * as written, so that {@link #parseOperatorChain} can tell one which
     * stands, with no parentheses of its own, as an operand.
     */
    #prefixForms = new WeakMap();

    // @defaultConstructor

    //
    // Instance members
    //

    /**
     * Parses one statement of a list: a `const` declaration, if the statement
     * begins with that word, and otherwise an expression, through the `;`,
     * line break, or end of text that ends it, which is left unconsumed.
     *
     * @returns {Expression|Declaration} The statement.
     */
    parseStatement() {
      this._prot_endAtLineBreaks();

      // We read the statement's first token once, and hand an expression's
      // `primary` on, so that telling a declaration from an expression
      // costs an expression nothing.
      const first = this._prot_next();

      if ((first.kind === 'word') && (first.text === Declaration.KEYWORD)) {
        return this.#parseDeclaration();
      }

      const { primary, accesses } =
        this.parseExpression(true, null, false,
          this.#primaryFrom(first, null, true, false));

      return new Expression(primary, accesses);
    }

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
     * An expression is one operand ({@link #parseOperand}), or two or more
     * with a binary operator between each and the next
     * ({@link #parseOperatorChain}).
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
     *   [givenPrimary] The `primary` of the expression (of its first
     *   operand), if it has been read already, in which case what follows it
     *   is read from the next token.
     * @returns {{ primary:
     *   Variable|BaseFabricValue|Construction|Expression|VoidWrangler,
     *   accesses: Array<Access> }} What `Expression`'s constructor takes: the
     *   `primary` and what follows it, or a `void` wrangler and nothing.
     */
    parseExpression(inList, closer = null, commaEnds = false,
        givenPrimary = null) {
      const operand =
        this.#parseOperand(inList, closer, commaEnds, givenPrimary);

      return (operand.operator === null)
        ? operand
        : this.#parseOperatorChain(operand, inList, closer, commaEnds);
    }

    /**
     * Consumes what ends a statement in a list, a `;` or a line break, and
     * the whitespace and comments after it, telling whether another
     * statement follows: `false` at the end of the text (with or without a
     * trailing `;`), `true` when more text follows.
     *
     * @returns {boolean} Whether another statement follows.
     */
    consumeSeparator() {
      this._prot_consumePunctuation(';');
      this.skipToStatement();

      return this._prot_peek().kind !== 'end';
    }

    /**
     * Skips the whitespace and comments before a statement of a list, line
     * breaks included, which there end nothing.
     */
    skipToStatement() {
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
     * Parses the rest of a `const` declaration, after the word `const`: the
     * name, an `=`, and the expression whose value the name is bound to,
     * through what ends the statement, which is left unconsumed. The name is
     * an identifier which is not a reserved word, or any name at all written
     * as `#ident("<name>")`, and one which the list has not declared already.
     * We keep the expression's source text for errors.
     *
     * @returns {Declaration} The declaration.
     */
    #parseDeclaration() {
      this._prot_endAtLineBreaks();

      const nameToken = this._prot_next();
      let   name      = nameToken.text;

      if (nameToken.isPunctuation('#')
          && this._prot_wordFormAhead(Variable.FORM_WORD)) {
        // The name as `#ident("<name>")`, which may be any name.
        name = this.#parseVariableFormRest().name;
      } else if (nameToken.kind !== 'word') {
        throw this._prot_mismatch(nameToken, 'an identifier');
      } else if (Parser.#isReservedWord(name)) {
        throw FabrivalSyntaxError.reservedName(name, nameToken.location);
      } else if (!Parser.#isIdentifier(nameToken)) {
        throw FabrivalSyntaxError.notIdentifier(name, nameToken.location);
      }

      if (this.#declared.has(name)) {
        throw FabrivalSyntaxError.redeclaration(
          Environment.referenceTextOf(name), nameToken.location);
      }

      this._prot_endAtLineBreaks();
      this._prot_expectPunctuation('=');

      // We skip to the expression's first token, so that the text we keep
      // for errors begins there, stopping at a line break as the tokenizer
      // does before a token (see `#parseOperatorChain()`).
      this._prot_endAtLineBreaks();
      this._prot_tokenizer.atEnd();

      const mark = this._prot_mark();

      const { primary, accesses } = this.parseExpression(true);
      const text = mark.textSince().trimEnd();

      // The name is in scope from the statement after this one, so we note
      // it only now.
      this.#declared.add(name);

      return new Declaration(name, text, new Expression(primary, accesses));
    }

    /**
     * Parses one operand, which is to say an expression with no binary
     * operator of its own (one inside its parentheses, or inside an
     * argument, is not its own): a `primary` and the getter calls, method
     * calls, bracket forms, and calls which follow it; or a prefix operator
     * and its operand, which {@link #primaryFrom} reads whole, as the
     * `primary` of an operand which nothing follows. It ends where the
     * expression does (see {@link #parseExpression}), or at a binary
     * operator, which is left unconsumed like what ends the expression.
     *
     * @param {boolean} inList Whether the expression is one of a list.
     * @param {?string} closer What closing delimiter ends the expression.
     * @param {boolean} commaEnds Whether a `,` ends the expression too.
     * @param {?(Variable|BaseFabricValue|Construction|Expression)}
     *   givenPrimary The `primary`, if it has been read already.
     * @returns {{ primary: Variable|BaseFabricValue|Construction|Expression,
     *   accesses: Array<Access>, operator: ?string }} The `primary`, what
     *   follows it, and the binary operator the operand ended at, or `null`
     *   if it ended with the expression.
     */
    #parseOperand(inList, closer, commaEnds, givenPrimary) {
      if (inList) {
        this._prot_endAtLineBreaks();
      }

      const primary  =
        givenPrimary ?? this.#parsePrimary(inList, closer, commaEnds);
      const accesses = [];

      for (;;) {
        if (inList) {
          this._prot_endAtLineBreaks();
        }

        const next = this._prot_peek();

        if ((inList && next.isPunctuation(';'))
            || ((closer !== null) && next.isPunctuation(closer))
            || (commaEnds && next.isPunctuation(','))) {
          return { primary, accesses, operator: null };
        }

        const mark  = this._prot_mark();
        const token = this._prot_next();

        if (token.kind === 'end') {
          mark.release();
          if (closer !== null) {
            throw this._prot_mismatch(token,
              Parser.#expressionEnds(closer, commaEnds));
          }
          return { primary, accesses, operator: null };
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
            accesses.push(Access.getter(mark.textSince().trim(), name));
          }
        } else if (token.isPunctuation('(')) {
          const args = this.#parseArguments('callArgument');
          accesses.push(Access.call(mark.textSince().trim(), args));
        } else if (Parser.#isBinaryOperator(token)) {
          mark.release();
          this._prot_stream.resetToken();
          return { primary, accesses, operator: token.text };
        } else {
          throw Parser.#afterOperandError(token, inList, closer, commaEnds);
        }
      }
    }

    /**
     * Parses the rest of an expression whose first operand ended at a binary
     * operator: the operator, another operand, and so on to the end of the
     * expression. Binary operators come in clusters (see
     * {@link #BINARY_OPERATORS}), and every operator of an expression must be
     * of the first one's cluster: an expression which mixes clusters is a
     * syntax error, and the operands of one cluster's operators are joined to
     * those of another's only by parentheses. (An operand is read with no
     * operator in it, never by reading an expression, so that no operator
     * can come to bind tighter than another by how this is written.)
     *
     * A chain of `??` is a `void` wrangler ({@link VoidWrangler}); a
     * comparison operator makes a call ({@link #parseComparison}).
     *
     * A prefix operator's form is in no cluster, and may be an operand of a
     * comparison as it stands. Before a `??`, though, it must be in
     * parentheses: `!a ?? b` would be `(!a) ?? b`, whose alternative is never
     * used (the form produces a value or fails), where `!(a ?? b)` is what
     * was most likely meant. So we take it as mixing the two operators.
     *
     * @param {{ primary: Variable|BaseFabricValue|Construction|Expression,
     *   accesses: Array<Access>, operator: ?string }} first The first
     *   operand, as {@link #parseOperand} returned it, with its operator.
     * @param {boolean} inList Whether the expression is one of a list.
     * @param {?string} closer What closing delimiter ends the expression.
     * @param {boolean} commaEnds Whether a `,` ends the expression too.
     * @returns {{ primary: VoidWrangler|Variable, accesses: Array<Access> }}
     *   What the operators make: a `void` wrangler and nothing following it,
     *   or the comparison's function and the call of it.
     */
    #parseOperatorChain(first, inList, closer, commaEnds) {
      const operator = /** @type {string} */ (first.operator);

      if (Parser.#functionOf(operator) !== null) {
        return this.#parseComparison(first, inList, closer, commaEnds);
      }

      const operands = [new Expression(first.primary, first.accesses)];
      const texts    = [];

      for (let operand = first; operand.operator !== null; /*empty*/) {
        const token    = this._prot_next();
        const prefixOp = (operand.accesses.length === 0)
          ? this.#prefixForms.get(/** @type {*} */ (operand.primary))
          : undefined;

        if (operand.operator !== operator) {
          throw FabrivalSyntaxError.mixedOperators(
            operator, operand.operator, token.location);
        } else if (prefixOp !== undefined) {
          throw FabrivalSyntaxError.mixedOperators(
            prefixOp, operator, token.location);
        }

        const mark = this.#markOperand(inList);

        operand = this.#parseOperand(inList, closer, commaEnds, null);
        operands.push(new Expression(operand.primary, operand.accesses));
        texts.push(mark.textSince().trimEnd());
      }

      return { primary: new VoidWrangler(operands, texts), accesses: [] };
    }

    /**
     * Parses the rest of an expression whose first operand ended at a
     * comparison operator: the operator and the one other operand. The two
     * make a call of the function the operator names, which is how the
     * manual defines the form: `a :==: b` is `#ident("op :==:")(a, b)`, a
     * reference to the variable of that name and a call with the operands as
     * its arguments, and it is exactly that which we return. Comparison
     * operators do not chain, so another operator after the second operand is
     * a syntax error, whichever cluster it is of.
     *
     * The call's source text, for errors, is the operator and the second
     * operand, which is what follows the first operand as an argument list
     * follows a function. We have the text of the second operand and not of
     * the first (which was read before there was an operator to say it was
     * one), so an error from the first is reported as within the call and no
     * more closely.
     *
     * @param {{ primary: Variable|BaseFabricValue|Construction|Expression,
     *   accesses: Array<Access>, operator: ?string }} first The first
     *   operand, as {@link #parseOperand} returned it, with its operator.
     * @param {boolean} inList Whether the expression is one of a list.
     * @param {?string} closer What closing delimiter ends the expression.
     * @param {boolean} commaEnds Whether a `,` ends the expression too.
     * @returns {{ primary: Variable, accesses: Array<Access> }} The reference
     *   to the function, and the call.
     */
    #parseComparison(first, inList, closer, commaEnds) {
      const operator = /** @type {string} */ (first.operator);

      // The operator.
      this._prot_next();

      const mark   = this.#markOperand(inList);
      const second = this.#parseOperand(inList, closer, commaEnds, null);
      const text   = mark.textSince().trimEnd();

      if (second.operator !== null) {
        const { location } = this._prot_next();

        throw Parser.#sameCluster(operator, second.operator)
          ? FabrivalSyntaxError.chainedComparisons(location)
          : FabrivalSyntaxError.mixedOperators(
            operator, second.operator, location);
      }

      const functionName = /** @type {string} */ (Parser.#functionOf(operator));
      const args         = [
        Parser.#operandArgument(first, null),
        Parser.#operandArgument(second, text)
      ];

      return {
        primary:  new Variable(functionName),
        accesses: [Access.call(`${operator} ${text}`, args)]
      };
    }

    /**
     * Skips to the first token of an operand which follows a binary operator
     * and takes a mark there, so that the text read back from the mark begins
     * with the operand. We skip as the tokenizer does before a token (its
     * `atEnd()` does just that), which in a list stops at a line break, where
     * the text ends and the expression is incomplete.
     *
     * @param {boolean} inList Whether the expression is one of a list.
     * @returns {Mark} The mark.
     */
    #markOperand(inList) {
      if (inList) {
        this._prot_endAtLineBreaks();
      }
      this._prot_tokenizer.atEnd();

      return this._prot_mark();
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
     * construction), or a parenthesized expression; or, beginning with a
     * prefix operator, the operator's form (see {@link #parsePrefixRest}).
     * The one token of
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
     * @param {boolean} inList Whether the expression is one of a list.
     * @param {?string} closer What closing delimiter ends the expression, as
     *   {@link #parseExpression} takes it.
     * @param {boolean} commaEnds Whether a `,` ends the expression too.
     * @returns {Variable|BaseFabricValue|Construction|Expression} The
     *   `primary`.
     */
    #parsePrimary(inList, closer, commaEnds) {
      return this.#primaryFrom(this._prot_next(), closer, inList, commaEnds);
    }

    /**
     * Parses the rest of a prefix operator's form, after the operator: its
     * operand, read as {@link #parseOperand} reads one (so a `primary` and
     * everything which follows it, or another prefix operator's form), up to
     * what ends the expression or a binary operator, which is left
     * unconsumed. The form is defined as a call, with no arguments, of the
     * method the operator names, on the operand: `!a` is `(a)."op !"()`,
     * and it is exactly that which we return, a parenthesized expression,
     * which nothing more follows in the operand the form begins. So a prefix
     * operator applies to the operand after it with all that follows it
     * there, and binds tighter than any binary operator.
     *
     * The method call's source text, for errors, is the operator and its
     * operand, as written.
     *
     * @param {Token} operator The operator's token, just read.
     * @param {boolean} inList Whether the expression is one of a list.
     * @param {?string} closer What closing delimiter ends the expression.
     * @param {boolean} commaEnds Whether a `,` ends the expression too.
     * @returns {Expression} The method call on the operand.
     */
    #parsePrefixRest(operator, inList, closer, commaEnds) {
      const mark    = this._prot_mark();
      const operand = this.#parseOperand(inList, closer, commaEnds, null);
      const text    = `${operator.text}${mark.textSince()}`.trimEnd();
      const methodName =
        /** @type {string} */ (Parser.#PREFIX_OPERATORS.get(operator.text));

      const { primary, accesses } = operand;
      const receiver = (accesses.length === 0)
        ? primary
        : new Expression(primary, accesses);

      const form =
        new Expression(receiver, [Access.method(text, methodName, [])]);

      this.#prefixForms.set(form, operator.text);

      return form;
    }

    /**
     * Parses the rest of a variable reference of the form
     * `#ident("<name>")`, after its `#`, with the form's word next in the
     * stream: the word, then a string literal in parentheses, whose content
     * is the name. The string is a literal and nothing else: what is between
     * the parentheses is not an expression.
     *
     * @returns {Variable} The reference.
     */
    #parseVariableFormRest() {
      this._prot_stream.advance(Variable.FORM_WORD.length);
      this._prot_expectPunctuation('(');

      const nameToken = this._prot_next();

      if (nameToken.kind !== 'string') {
        throw this._prot_mismatch(nameToken, 'a string');
      }

      this._prot_expectPunctuation(')');

      return new Variable(nameToken.value);
    }

    /**
     * Parses the `primary` of an expression whose first token has been read,
     * as {@link #parsePrimary} does.
     *
     * @param {Token} token The first token.
     * @param {?string} closer What closing delimiter ends the expression, as
     *   {@link #parseExpression} takes it. A closing delimiter where the
     *   expression would begin is unmatched if the expression is inside no
     *   delimiter.
     * @param {boolean} inList Whether the expression is one of a list, for a
     *   prefix operator's operand.
     * @param {boolean} commaEnds Whether a `,` ends the expression too, for a
     *   prefix operator's operand.
     * @returns {Variable|BaseFabricValue|Construction|Expression} The
     *   `primary`.
     */
    #primaryFrom(token, closer, inList, commaEnds) {
      const what = 'an expression';

      switch (token.kind) {
        case 'end': {
          throw this._prot_mismatch(token, what);
        }

        case 'word': {
          const prefix = this._prot_consumeFormatPrefix(token);

          if (prefix !== null) {
            throw FabrivalSyntaxError.formatPrefixInExpression(
              prefix, token.location);
          } else if (token.text === Declaration.KEYWORD) {
            throw FabrivalSyntaxError.constNotStatement(token.location);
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
          } else if (token.isPunctuation('#')
              && this._prot_wordFormAhead(Variable.FORM_WORD)) {
            return this.#parseVariableFormRest();
          } else if (Parser.#PREFIX_OPERATORS.has(token.text)) {
            return this.#parsePrefixRest(token, inList, closer, commaEnds);
          } else if (!Parser.#VALUE_OPENERS.includes(token.text)) {
            throw ((closer === null) && token.isCloser())
              ? FabrivalSyntaxError.unmatchedCloser(
                token.text, token.location)
              : this._prot_mismatch(token, what);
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

      const primary = this.#primaryFrom(token, closer, false, commaEnds);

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

      const parsed =
        this.parseExpression(false, closer, commaEnds, primary);
      const text   = mark.textSince().trimEnd();

      // A parenthesized expression with nothing after it is the argument's
      // expression as it stands.
      const expression =
        ((parsed.accesses.length === 0)
          && (parsed.primary instanceof Expression))
          ? parsed.primary
          : new Expression(parsed.primary, parsed.accesses);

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
     * argument of the method `op []`, which the bracket form calls, read as a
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
     * @type {ReadonlyMap<string, { cluster: string, functionName: ?string }>}
     * The binary operators: for each, the cluster it belongs to, and the name
     * of the function it calls, or `null` if it is not defined as a call. An
     * expression has operators of one cluster only (see
     * {@link #parseOperatorChain}). The clusters are the `void` wrangler,
     * which is `??` alone, and the comparison operators, each of which is
     * defined as a call of the function named `op ` and then the operator.
     */
    static #BINARY_OPERATORS = new Map([
      [VoidWrangler.OPERATOR, { cluster: 'voidWrangler', functionName: null }],
      [':==:',                { cluster: 'comparison', functionName: 'op :==:' }],
      [':!=:',                { cluster: 'comparison', functionName: 'op :!=:' }],
      [':<:',                 { cluster: 'comparison', functionName: 'op :<:' }],
      [':<=:',                { cluster: 'comparison', functionName: 'op :<=:' }],
      [':>:',                 { cluster: 'comparison', functionName: 'op :>:' }],
      [':>=:',                { cluster: 'comparison', functionName: 'op :>=:' }],
      [':<=>:',               { cluster: 'comparison', functionName: 'op :<=>:' }],
      ['==',                  { cluster: 'comparison', functionName: 'op ==' }],
      ['!=',                  { cluster: 'comparison', functionName: 'op !=' }],
      ['<',                   { cluster: 'comparison', functionName: 'op <' }],
      ['<=',                  { cluster: 'comparison', functionName: 'op <=' }],
      ['>',                   { cluster: 'comparison', functionName: 'op >' }],
      ['>=',                  { cluster: 'comparison', functionName: 'op >=' }],
      ['<=>',                 { cluster: 'comparison', functionName: 'op <=>' }]
    ]);

    /**
     * @type {ReadonlyMap<string, string>} The prefix operators: for each, the
     * name of the method it calls on its operand, which is `op ` and then the
     * operator (see {@link #parsePrefixRest}).
     */
    static #PREFIX_OPERATORS = new Map([
      ['!', 'op !'],
      ['~', 'op ~'],
      ['+', 'op +'],
      ['-', 'op -']
    ]);

    /**
     * @type {ReadonlyArray<string>} The punctuation tokens that open a
     * value.
     */
    static #VALUE_OPENERS = Object.freeze(['[', '{', '#']);

    /**
     * Indicates whether a token is a binary operator.
     *
     * @param {Token} token The token.
     * @returns {boolean} `true` iff it is one.
     */
    static #isBinaryOperator(token) {
      return (token.kind === 'punctuation')
        && Parser.#BINARY_OPERATORS.has(token.text);
    }

    /**
     * Gets the name of the function a binary operator calls.
     *
     * @param {string} operator The operator.
     * @returns {?string} The name, or `null` if the operator is not defined
     *   as a call.
     */
    static #functionOf(operator) {
      return Parser.#BINARY_OPERATORS.get(operator)?.functionName ?? null;
    }

    /**
     * Indicates whether two binary operators are of one cluster.
     *
     * @param {string} one An operator.
     * @param {string} other Another.
     * @returns {boolean} `true` iff they are.
     */
    static #sameCluster(one, other) {
      const operators = Parser.#BINARY_OPERATORS;

      return operators.get(one)?.cluster === operators.get(other)?.cluster;
    }

    /**
     * Makes the argument which an operand of a comparison operator is, in the
     * call the operator makes: as an argument written between parentheses is
     * (see {@link #parseArgumentInto}), a literal by itself is the argument,
     * and anything else is a part at the position `callArgument`.
     *
     * @param {{ primary: Variable|BaseFabricValue|Construction|Expression,
     *   accesses: Array<Access> }} operand The operand, as
     *   {@link #parseOperand} returned it.
     * @param {?string} text The operand's source text, or `null` if it was not
     *   kept.
     * @returns {BaseFabricValue|Construction|Part} The argument.
     */
    static #operandArgument(operand, text) {
      const { primary, accesses } = operand;

      if (accesses.length !== 0) {
        return new Part('callArgument', text,
          new Expression(primary, accesses));
      } else if ((primary instanceof BaseFabricValue)
          || (primary instanceof Construction)) {
        return primary;
      }

      // A parenthesized expression with nothing after it is the argument's
      // expression as it stands.
      const expression = (primary instanceof Expression)
        ? primary
        : new Expression(primary, []);

      return new Part('callArgument', text, expression);
    }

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
     * Indicates whether a word is reserved, and so cannot be a variable's
     * name: one the value syntax reserves, or the word which begins a
     * declaration.
     *
     * @param {string} word The word.
     * @returns {boolean} `true` iff it is reserved.
     */
    static #isReservedWord(word) {
      return (word === Declaration.KEYWORD)
        || LangValueParser.RESERVED_WORDS.includes(word);
    }

    /**
     * Makes the error for a token which follows a complete operand and which
     * neither goes on with the expression nor ends it. The message says what
     * the mistake is by where the expression is, and never lists the forms
     * which could have gone on with it: a closing delimiter with nothing
     * open; a token inside a delimiter, where the delimiter's own ways to go
     * on are a short closed choice; a token after a statement of a list,
     * where an expression operator or the end of the statement is all that
     * could follow; and a token after the one expression which was wanted.
     *
     * @param {Token} token The token.
     * @param {boolean} inList Whether the expression is one of a list.
     * @param {?string} closer What closing delimiter ends the expression, as
     *   {@link #parseExpression} takes it.
     * @param {boolean} commaEnds Whether a `,` ends the expression too.
     * @returns {FabrivalSyntaxError} The error, ready to throw.
     */
    static #afterOperandError(token, inList, closer, commaEnds) {
      const { text, location } = token;

      if (closer !== null) {
        return FabrivalSyntaxError.unexpectedToken(
          text, Parser.#expressionEnds(closer, commaEnds), location);
      } else if (token.isCloser()) {
        return FabrivalSyntaxError.unmatchedCloser(text, location);
      } else if (inList) {
        return FabrivalSyntaxError.unexpectedToken(
          text, 'an expression operator or end of statement', location);
      } else {
        return FabrivalSyntaxError.unexpectedTokenAfter(
          text, 'the expression', location);
      }
    }

    /**
     * Describes what ends an expression inside a delimiter, for error
     * messages: the delimiter's closer, and a `,` where one separates.
     *
     * @param {string} closer What closing delimiter ends the expression, as
     *   {@link #parseExpression} takes it.
     * @param {boolean} commaEnds Whether a `,` ends the expression too.
     * @returns {string} The description.
     */
    static #expressionEnds(closer, commaEnds) {
      return commaEnds ? `\`,\` or \`${closer}\`` : `\`${closer}\``;
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}
