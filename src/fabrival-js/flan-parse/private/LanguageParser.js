import { BaseFabricValue } from '@this/data-model';
import { FabrivalSyntaxError } from '@this/error';
import {
  Access, Construction, Declaration, Expression, Literal, Part, Spread,
  Variable, VoidWrangler
} from '@this/flan-ast';
import { IdentifierUtil } from '@this/util';

import { LanguageValueParser } from '#p/LanguageValueParser';
import { NodeBox } from '#p/NodeBox';

/** @typedef {import('@this/lexer').Mark} Mark */
/** @typedef {import('@this/lexer').Token} Token */
/** @typedef {import('#p/SourceText').FlanSpan} FlanSpan */

/**
 * @typedef {{ primary: Variable|Literal|Construction|Expression|VoidWrangler,
 * accesses: Array<Access>, start: ?number, end: number }} ParsedExpression
 * What {@link LanguageParser#parseExpression} parses: what `Expression`'s
 * constructor takes, and the positions (as the stream counts them) where the
 * expression's text starts (`null` if not known) and ends.
 */

/**
 * Parser for Flan text: a statement list, and the expressions and `const`
 * declarations which are its statements, or one expression alone. It is
 * Flan's value parser ({@link LanguageValueParser}), so that a literal can be
 * parsed as a value with the same tokenizer over the same stream, with Flan's
 * broad tag forms and its constructions; and it reads the expressions inside
 * a construction, and those among arguments. An instance parses one text;
 * `FlanParser` is the entry point which makes one.
 */
export class LanguageParser extends LanguageValueParser {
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
      return this.#parseDeclaration(first);
    }

    return this.expressionOf(
      this.parseExpression(true, null, false,
        this.#primaryFrom(first, null, true, false), first.position));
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
   * @param {?(Variable|Literal|Construction|Expression)}
   *   [givenPrimary] The `primary` of the expression (of its first
   *   operand), if it has been read already, in which case what follows it
   *   is read from the next token.
   * @param {?number} [givenStart] The position of the given `primary`'s
   *   first token, if there is one.
   * @returns {ParsedExpression} What `Expression`'s constructor takes (the
   *   `primary` and what follows it, or a `void` wrangler and nothing), and
   *   where the expression's text starts and ends; see
   *   {@link #expressionOf}.
   */
  parseExpression(inList, closer = null, commaEnds = false,
      givenPrimary = null, givenStart = null) {
    const operand = this.#parseOperand(
      inList, closer, commaEnds, givenPrimary, givenStart);
    return (operand.operator === null)
      ? operand
      : this.#parseOperatorChain(operand, inList, closer, commaEnds);
  }

  /**
   * Makes the expression for what {@link #parseExpression} returned, with
   * its span.
   *
   * @param {ParsedExpression} parsed What was parsed.
   * @returns {Expression} The expression.
   */
  expressionOf(parsed) {
    const { primary, accesses, start, end } = parsed;

    return Expression.of(primary, accesses, this.#spanOf(start, end));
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
    return this.expressionOf(this.parseExpression(false, ')'));
  }

  /**
   * Parses an expression among the entries of a compound literal, up to the
   * `,` or the closing bracket that ends it, which is left unconsumed.
   *
   * @override
   * @param {string} closer The closing bracket of the literal: `]` or `}`.
   * @param {?(Literal|Construction|Expression)} [givenPrimary] The
   *   `primary`, if it has been read already.
   * @param {?number} [givenStart] The position of its first token, if so.
   * @returns {Expression} The expression.
   */
  _impl_parseEntryExpression(closer, givenPrimary = null, givenStart = null) {
    return this.expressionOf(
      this.parseExpression(false, closer, true, givenPrimary, givenStart));
  }

  /**
   * Parses the rest of a `const` declaration, after the word `const`: the
   * name, an `=`, and the expression whose value the name is bound to,
   * through what ends the statement, which is left unconsumed. The name is
   * an identifier which is not a reserved word, or any name at all written
   * as `#ident("<name>")`, and one which the list has not declared already.
   * We keep the expression's source text for errors.
   *
   * @param {Token} keyword The `const`.
   * @returns {Declaration} The declaration.
   */
  #parseDeclaration(keyword) {
    this._prot_endAtLineBreaks();

    const nameToken = this._prot_next();
    let   name      = nameToken.text;

    if (nameToken.isPunctuation('#')
        && this._prot_wordFormAhead(Variable.FORM_WORD)) {
      // The name as `#ident("<name>")`, which may be any name.
      name = this.#parseVariableFormRest(nameToken).name;
    } else if (nameToken.kind !== 'word') {
      throw this._prot_mismatch(nameToken, 'an identifier');
    } else if (LanguageParser.#isReservedWord(name)) {
      throw FabrivalSyntaxError.reservedName(name, nameToken.location);
    } else if (!LanguageParser.#isIdentifier(nameToken)) {
      throw FabrivalSyntaxError.notIdentifier(name, nameToken.location);
    }

    if (this.#declared.has(name)) {
      throw FabrivalSyntaxError.redeclaration(
        Variable.referenceTextOf(name), nameToken.location);
    }

    this._prot_endAtLineBreaks();
    this._prot_expectPunctuation('=');

    // We skip to the expression's first token, so that the text we keep
    // for errors begins there, stopping at a line break as the tokenizer
    // does before a token (see `#parseOperatorChain()`).
    this._prot_endAtLineBreaks();
    this._prot_tokenizer.atEnd();

    const mark = this._prot_mark();

    const parsed = this.parseExpression(true);
    const text   = mark.textSince().trimEnd();

    // The name is in scope from the statement after this one, so we note
    // it only now.
    this.#declared.add(name);

    return Declaration.of(name, text, this.expressionOf(parsed),
      this.#spanOf(keyword.position));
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
   * @param {?(Variable|Literal|Construction|Expression)}
   *   givenPrimary The `primary`, if it has been read already.
   * @param {?number} givenStart The position of the given `primary`'s first
   *   token, if there is one.
   * @returns {ParsedExpression & { operator: ?string }} The `primary`, what
   *   follows it, where its text starts and ends, and the binary operator
   *   the operand ended at, or `null` if it ended with the expression.
   */
  #parseOperand(inList, closer, commaEnds, givenPrimary, givenStart) {
    if (inList) {
      this._prot_endAtLineBreaks();
    }

    let primary = givenPrimary;
    let start   = givenStart;

    if (primary === null) {
      const token = this._prot_next();

      start   = token.position;
      primary = this.#primaryFrom(token, closer, inList, commaEnds);
    }

    const accesses = [];
    for (;;) {
      if (inList) {
        this._prot_endAtLineBreaks();
      }

      const next = this._prot_peek();

      if ((inList && next.isPunctuation(';'))
          || ((closer !== null) && next.isPunctuation(closer))
          || (commaEnds && next.isPunctuation(','))) {
        return {
          primary, accesses, operator: null, start,
          end: this._prot_stream.position
        };
      }

      const mark  = this._prot_mark();
      const token = this._prot_next();

      if (token.kind === 'end') {
        mark.release();
        if (closer !== null) {
          throw this._prot_mismatch(token,
            LanguageParser.#expressionEnds(closer, commaEnds));
        }
        return {
          primary, accesses, operator: null, start,
          end: this._prot_stream.position
        };
      } else if (token.isPunctuation('[')) {
        const key = this.#parseKey();
        accesses.push(Access.bracket(mark.textSince().trim(), key,
          this.#spanOf(mark.position)));
      } else if (token.isPunctuation('.')) {
        const name = this.#parseName();
        if (this._prot_consumePunctuation('(') !== null) {
          const args = this.#parseArguments('methodArgument');
          accesses.push(Access.method(mark.textSince().trim(), name, args,
            this.#spanOf(mark.position)));
        } else {
          accesses.push(Access.getter(mark.textSince().trim(), name,
            this.#spanOf(mark.position)));
        }
      } else if (token.isPunctuation('(')) {
        const args = this.#parseArguments('callArgument');
        accesses.push(Access.call(mark.textSince().trim(), args,
          this.#spanOf(mark.position)));
      } else if (LanguageParser.#isBinaryOperator(token)) {
        mark.release();
        this._prot_stream.resetToken();

        return {
          primary, accesses, operator: token.text, start,
          end: this._prot_stream.position
        };
      } else {
        throw LanguageParser.#afterOperandError(
          token, inList, closer, commaEnds);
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
   * @param {ParsedExpression & { operator: ?string }} first The first
   *   operand, as {@link #parseOperand} returned it, with its operator.
   * @param {boolean} inList Whether the expression is one of a list.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {ParsedExpression} What the operators make: a `void` wrangler
   *   and nothing following it, or the comparison's function and the call
   *   of it; and where the text of all of it starts and ends.
   */
  #parseOperatorChain(first, inList, closer, commaEnds) {
    const operator = /** @type {string} */ (first.operator);

    if (LanguageParser.#functionOf(operator) !== null) {
      return this.#parseComparison(first, inList, closer, commaEnds);
    }

    const operands = [this.expressionOf(first)];
    const texts    = [];
    let   end      = first.end;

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

      operand = this.#parseOperand(inList, closer, commaEnds, null, null);

      operands.push(this.expressionOf(operand));
      texts.push(mark.textSince().trimEnd());
      end = operand.end;
    }

    const { start } = first;

    return {
      primary:  VoidWrangler.of(operands, texts, this.#spanOf(start, end)),
      accesses: [],
      start,
      end
    };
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
   * @param {ParsedExpression & { operator: ?string }} first The first
   *   operand, as {@link #parseOperand} returned it, with its operator.
   * @param {boolean} inList Whether the expression is one of a list.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {ParsedExpression} The reference to the function, the call,
   *   and where the text of both operands and the operator starts and ends.
   */
  #parseComparison(first, inList, closer, commaEnds) {
    const operator = /** @type {string} */ (first.operator);

    // The operator.
    const opToken = this._prot_next();

    const mark   = this.#markOperand(inList);
    const second = this.#parseOperand(inList, closer, commaEnds, null, null);
    const text   = mark.textSince().trimEnd();

    if (second.operator !== null) {
      const { location } = this._prot_next();

      throw LanguageParser.#sameCluster(operator, second.operator)
        ? FabrivalSyntaxError.chainedComparisons(location)
        : FabrivalSyntaxError.mixedOperators(
          operator, second.operator, location);
    }

    const functionName =
      /** @type {string} */ (LanguageParser.#functionOf(operator));
    const args         = [
      this.#operandArgument(first, null),
      this.#operandArgument(second, text)
    ];
    const opStart      = opToken.position;

    return {
      primary:  Variable.of(functionName,
        this.#spanOf(opStart, opStart + opToken.text.length)),
      accesses: [Access.call(`${operator} ${text}`, args,
        this.#spanOf(opStart, second.end))],
      start:    first.start,
      end:      second.end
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
        if (!LanguageParser.#isIdentifier(token)) {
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
    const operand = this.#parseOperand(inList, closer, commaEnds, null, null);
    const text    = `${operator.text}${mark.textSince()}`.trimEnd();
    const methodName =
      /** @type {string} */
      (LanguageParser.#PREFIX_OPERATORS.get(operator.text));

    const { primary, accesses } = operand;
    const receiver = (accesses.length === 0)
      ? primary
      : this.expressionOf(operand);
    const span     = this.#spanOf(operator.position, operand.end);
    const form     = Expression.of(receiver,
      [Access.method(text, methodName, [], span)], span);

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
   * @param {Token} hash The `#`.
   * @returns {Variable} The reference.
   */
  #parseVariableFormRest(hash) {
    this._prot_stream.advance(Variable.FORM_WORD.length);
    this._prot_expectPunctuation('(');

    const nameToken = this._prot_next();

    if (nameToken.kind !== 'string') {
      throw this._prot_mismatch(nameToken, 'a string');
    }

    this._prot_expectPunctuation(')');

    return Variable.of(nameToken.value, this.#spanOf(hash.position));
  }

  /**
   * Parses the `primary` of an expression whose first token has been read.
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
   * @returns {Variable|Literal|Construction|Expression} The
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
        } else if (LanguageValueParser.RESERVED_WORDS.includes(token.text)) {
          break;
        } else if (!LanguageParser.#isIdentifier(token)) {
          throw FabrivalSyntaxError.notIdentifier(token.text, token.location);
        }

        return Variable.of(token.text, this.#spanOf(token.position));
      }

      case 'punctuation': {
        if (token.isPunctuation('(')) {
          const inner = this._impl_parseExpression();

          this._prot_expectPunctuation(')');
          return inner;
        } else if (token.isPunctuation('#')
            && this._prot_wordFormAhead(Variable.FORM_WORD)) {
          return this.#parseVariableFormRest(token);
        } else if (LanguageParser.#PREFIX_OPERATORS.has(token.text)) {
          return this.#parsePrefixRest(token, inList, closer, commaEnds);
        } else if (!LanguageParser.#VALUE_OPENERS.includes(token.text)) {
          throw ((closer === null) && token.isCloser())
            ? FabrivalSyntaxError.unmatchedCloser(
              token.text, token.location)
            : this._prot_mismatch(token, what);
        }

        break;
      }
    }

    // This grammar's value parser yields values and (boxed) constructions; a
    // value is a literal.
    const value = /** @type {BaseFabricValue|NodeBox} */ (
      this._prot_valueFrom(token));
    const span  = this.#spanOf(token.position);

    if (value instanceof NodeBox) {
      const { type, parts } = /** @type {Construction} */ (value.node);

      return Construction.of(type, parts, span);
    }

    return Literal.of(value, span);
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
   * @param {Array<Literal|Construction|Part|Spread>} args The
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

      const parsed = this.parseExpression(false, closer, true);

      args.push(Spread.of('argument', mark.textSince().trimEnd(),
        this.expressionOf(parsed), this.#spanOf(mark.position)));

      // The expression ended at a `,` or the closing delimiter.
      return this._prot_next().isPunctuation(closer);
    }

    const primary = this.#primaryFrom(token, closer, false, commaEnds);

    if ((primary.kind === 'literal') || (primary.kind === 'construction')) {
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

    const parsed = this.parseExpression(
      false, closer, commaEnds, primary, token.position);
    const text   = mark.textSince().trimEnd();

    // A parenthesized expression with nothing after it is the argument's
    // expression as it stands.
    const expression =
      ((parsed.accesses.length === 0)
        && (parsed.primary.kind === 'expression'))
        ? parsed.primary
        : this.expressionOf(parsed);

    args.push(
      Part.of(position, text, expression, this.#spanOf(mark.position)));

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
   * @returns {Array<Literal|Construction|Part|Spread>} The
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
   * @returns {Literal|Construction|Part} The key.
   */
  #parseKey() {
    const args = [];

    this.#parseArgumentInto(args, ']', false, 'bracketKey');

    return args[0];
  }

  /**
   * Makes the argument which an operand of a comparison operator is, in the
   * call the operator makes: as an argument written between parentheses is
   * (see {@link #parseArgumentInto}), a literal by itself is the argument,
   * and anything else is a part at the position `callArgument`.
   *
   * @param {ParsedExpression} operand The operand, as {@link #parseOperand}
   *   returned it.
   * @param {?string} text The operand's source text, or `null` if it was not
   *   kept.
   * @returns {Literal|Construction|Part} The argument.
   */
  #operandArgument(operand, text) {
    const { primary, accesses, start, end } = operand;
    const span = this.#spanOf(start, end);

    if (accesses.length !== 0) {
      return Part.of('callArgument', text,
        Expression.of(primary, accesses, span), span);
    } else if ((primary.kind === 'literal')
        || (primary.kind === 'construction')) {
      return primary;
    }

    // A parenthesized expression with nothing after it is the argument's
    // expression as it stands.
    const expression = (primary.kind === 'expression')
      ? primary
      : Expression.of(primary, [], span);

    return Part.of('callArgument', text, expression, span);
  }

  /**
   * Gets the span of the source text from a position to another, less any
   * whitespace around it, or `null` if there is no start.
   *
   * @param {?number} start The start, as the stream counts position, or
   *   `null` if it is not known.
   * @param {number} [end] The end (exclusive), likewise; the stream's
   *   current position by default.
   * @returns {?FlanSpan} The span, or `null` for none.
   */
  #spanOf(start, end = this._prot_stream.position) {
    return (start === null) ? null : this._prot_spanOf(start, end);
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
      && LanguageParser.#BINARY_OPERATORS.has(token.text);
  }

  /**
   * Gets the name of the function a binary operator calls.
   *
   * @param {string} operator The operator.
   * @returns {?string} The name, or `null` if the operator is not defined
   *   as a call.
   */
  static #functionOf(operator) {
    return LanguageParser.#BINARY_OPERATORS.get(operator)?.functionName ?? null;
  }

  /**
   * Indicates whether two binary operators are of one cluster.
   *
   * @param {string} one An operator.
   * @param {string} other Another.
   * @returns {boolean} `true` iff they are.
   */
  static #sameCluster(one, other) {
    const operators = LanguageParser.#BINARY_OPERATORS;

    return operators.get(one)?.cluster === operators.get(other)?.cluster;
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
      || LanguageValueParser.RESERVED_WORDS.includes(word);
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
        text, LanguageParser.#expressionEnds(closer, commaEnds), location);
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
}
