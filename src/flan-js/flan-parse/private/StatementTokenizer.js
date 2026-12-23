import { FlanSyntaxError } from '@this/error';
import { ValueTokenizer } from '@this/fval-syntax';
import { CharStream, PunctuationSet, Token } from '@this/lexer';

import { DocCommentTokenizer } from '#p/DocCommentTokenizer';
import { LineEndTokenizer } from '#p/LineEndTokenizer';
import { TemplateTokenizer } from '#p/TemplateTokenizer';

/**
 * Tokenizer for a list of statements (a program's or a block's), whose
 * expressions a line break can end: the ordinary tokenizer ({@link
 * ValueTokenizer}), with a **line mode** that the parser turns on ({@link
 * #endAtLineBreaks}) where the expression is outside every delimiter. In line
 * mode the tokenizer skips the whitespace and comments before a token only
 * within the line, and a line break which is not inside a comment (one in the
 * whitespace, or the one that ends a `//` comment) ends the text: the token
 * there is an `end` token, at the line break, which is left unconsumed (made by
 * the fallback tokenizer, {@link LineEndTokenizer}, which the ordinary
 * tokenizer hands the line break as text it does not recognize). A line break
 * inside a block comment is skipped with the comment. Inside a delimiter a line
 * break is whitespace, so an opening `(`, `[`, or `{` turns the mode off (noted
 * as the whitespace before it is skipped, so peeking at the opener does too),
 * and the parser turns it back on where it is again outside every delimiter
 * ({@link #resumeAtLineBreaks} after a closing `)` that `LanguageValueParser`
 * reads, and {@link #endAtLineBreaks} after anything else). Outside line mode
 * it reads exactly as the ordinary tokenizer does, except that its punctuation
 * includes Flan's `...`, `??`, `=`, the comparison, arithmetic, and bitwise
 * operators, and the prefix operators ({@link #PUNCTUATION_SET}), and that a
 * sign (`+` or `-`) is an operator's token, not the start of a number token,
 * where it is not directly before a number, or where it directly follows a
 * token that ends an operand ({@link #_impl_next}); the ordinary tokenizer
 * reads every sign as the start of a number token. A backtick begins a
 * template: the token is a `templateOpen` of its opening delimiter (see
 * {@link TemplateTokenizer}), whose value is what the opener says; the
 * parser then reads the template's text and holes, and calls
 * {@link #markOperandEnd} after its close, as it does after a digits form's
 * `]`, which a tokenizer of its own reads. A run of three or more `-`
 * begins a doc comment, wherever it is: the token is a `docComment`, whose
 * value is the doc comment as read (see {@link DocCommentTokenizer}), so a
 * run of dashes is never a sign or a minus; the parser accepts the token
 * only where a doc comment may be.
 */
export class StatementTokenizer extends ValueTokenizer {
  /**
   * @type {boolean} Whether line mode is on: a line break outside a comment
   * ends the text.
   */
  #lineMode = false;

  /**
   * @type {number} The position of the opening delimiter that last turned
   * line mode off, or `-1` if none did since {@link #endAtLineBreaks}.
   */
  #lineModeOpener = -1;

  /**
   * @type {boolean} Whether the token last read ends an operand (see
   * {@link #endsOperand}), so that a sign after it is an operator.
   */
  #lastEndsOperand = false;

  /**
   * @type {number} The position just past the token last read, so that a
   * token read at an earlier position is known to be read again, after the
   * stream was rewound (a peek, or a parser's lookahead).
   */
  #lastEnd = -1;

  /**
   * @type {number} The position of the sign directly before a number last
   * read, with {@link #lastSignIsOperator} its reading, for the common case
   * of reading it again at once (a peek and then the read).
   */
  #lastSignAt = -1;

  /** @type {boolean} The reading of the sign at {@link #lastSignAt}. */
  #lastSignIsOperator = false;

  /**
   * @type {Set<number>} The positions of the signs directly before a number
   * read so far as operators. A sign read again after a rewind, when the
   * token last read is not the one before it, is an operator if it was the
   * first time, which this records (a number's sign, the more common, being
   * what is not recorded).
   */
  #operatorSigns = new Set();

  /** @type {TemplateTokenizer} Tokenizer for a template's opener. */
  #templateTokenizer;

  /** @type {DocCommentTokenizer} Tokenizer for a doc comment. */
  #docCommentTokenizer;

  /**
   * Constructs an instance.
   *
   * @param {CharStream} stream The stream to tokenize.
   */
  constructor(stream) {
    super(stream, new LineEndTokenizer(stream),
      StatementTokenizer.PUNCTUATION_SET);

    this.#templateTokenizer   = new TemplateTokenizer(stream);
    this.#docCommentTokenizer = new DocCommentTokenizer(stream);
  }

  //
  // Instance members
  //

  /**
   * Turns line mode on (see the class header): from the next token on, a line
   * break outside a comment ends the text, until an opening delimiter turns
   * the mode off.
   */
  endAtLineBreaks() {
    this.#lineMode       = true;
    this.#lineModeOpener = -1;
  }

  /**
   * Turns line mode back on after the closing delimiter that matches the
   * opening one at the given position, if that opener is the one that turned
   * it off; otherwise the delimiter was inside another, and the mode stays
   * off.
   *
   * @param {number} openerPosition The position of the opening delimiter.
   */
  resumeAtLineBreaks(openerPosition) {
    if (openerPosition === this.#lineModeOpener) {
      this.endAtLineBreaks();
    }
  }

  /**
   * Forgets how the signs read ahead were read too, since a line break before
   * one may end a statement now, where it was whitespace to the reading ahead.
   * No operand is right before the position rewound to.
   *
   * @override
   */
  forgetAhead() {
    super.forgetAhead();

    this.#lastEndsOperand = false;
    this.#lastEnd         = this._prot_stream.position;
    this.#lastSignAt      = -1;
  }

  /**
   * Notes that an operand ended just now, at the stream's position, as a
   * token which ends one would (see {@link #next}): for a template, which
   * the parser reads past its `templateOpen` token, and for a digits form
   * (`#0x[...]` or `#base64[...]`), whose closing `]` a tokenizer of its own
   * reads, so that a sign after either is an operator.
   */
  markOperandEnd() {
    this.#lastEndsOperand = true;
    this.#lastEnd         = this._prot_stream.position;
  }

  /**
   * Notes that a delimiter opened just now, at the stream's position: for a
   * template's hole, whose `{` the parser reads at the character level, and for
   * a braced `throw`. A line break inside it is whitespace, so this turns line
   * mode off, which the caller restores after the closing delimiter (see
   * {@link #saveLineMode} and {@link #restoreLineMode}). And no operand comes
   * before what is first inside it, whatever the token last read was (for a
   * hole, it may be the `}` of the one before), so a sign there may begin a
   * number.
   */
  markDelimiterStart() {
    this.#lineMode        = false;
    this.#lineModeOpener  = -1;
    this.#lastEndsOperand = false;
    this.#lastEnd         = this._prot_stream.position;
  }

  /**
   * Gets the line mode's state, for {@link #restoreLineMode}: for a construct
   * between delimiters whose inside turns line mode on and off as a list's
   * statements do (a block), so that what follows the closing delimiter is
   * read as it was before the opening one; or for a template's hole (see
   * {@link #markDelimiterStart}).
   *
   * @returns {{ lineMode: boolean, opener: number }} The state.
   */
  saveLineMode() {
    return { lineMode: this.#lineMode, opener: this.#lineModeOpener };
  }

  /**
   * Restores the line mode's state that {@link #saveLineMode} gave.
   *
   * @param {{ lineMode: boolean, opener: number }} state The state.
   */
  restoreLineMode(state) {
    this.#lineMode       = state.lineMode;
    this.#lineModeOpener = state.opener;
  }

  /**
   * Reads a token as the ordinary tokenizer does, noting whether it ends an
   * operand, for a sign after it (see {@link #_impl_next}).
   *
   * @override
   */
  next() {
    const token = super.next();

    this.#lastEndsOperand = StatementTokenizer.#endsOperand(token);
    this.#lastEnd         = this._prot_stream.position;

    return token;
  }

  /**
   * Reads a sign (`+` or `-`) as an operator's token where it is not
   * directly before a number, or where it directly follows a token which
   * ends an operand (a number, a string, a symbol, a word, or a closing `)`,
   * `]`, or `}`), so that `x -1` and `1-1` are subtractions; and any other
   * token as the ordinary tokenizer does. A sign is directly before a number
   * when a digit follows it, or the word `infinity` or `nan` (with no word
   * character after it), and where no operand comes before it, it is then the
   * start of the number's token, as in FVAL. Only the tokens this tokenizer
   * reads count: the runs of digits of a digits form, which a tokenizer of
   * its own reads, end no operand, so that a sign among the digits begins a
   * number as it does after the `[`.
   *
   * A sign's token skips the ordinary tokenizer's note of a tag's place,
   * as an `end` token does: in Flan, a sign in a tag's place (after `#`, or
   * as a record key) is a syntax error at the sign, so no token after it is
   * read.
   *
   * @override
   */
  _impl_next() {
    const stream = this._prot_stream;
    const c      = stream.peek();

    if (c === '`') {
      const opener = this.#templateTokenizer.readOpener();

      // The token's text is its backticks, not the rest of the opener line.
      return new Token('templateOpen', '`'.repeat(opener.count), opener,
        stream.tokenStart, stream);
    } else if ((c === '-') && stream.startsWith('---')) {
      return this._prot_token('docComment',
        this.#docCommentTokenizer.readDocComment());
    } else if (StatementTokenizer.#isBareSign(stream)
        || this.#isOperatorSign()) {
      return /** @type {Token} */ (
        this._prot_punctuation(StatementTokenizer.PUNCTUATION_SET));
    }

    return super._impl_next();
  }

  /** @override */
  _impl_skipLeading() {
    if (!this.#lineMode) {
      super._impl_skipLeading();
      return;
    }

    const c = StatementTokenizer.#skipWithinLine(this._prot_stream);

    if ((c === '(') || (c === '[') || (c === '{')) {
      // Inside a delimiter, a line break is whitespace.
      this.#lineMode       = false;
      this.#lineModeOpener = this._prot_stream.position;
    }
  }

  /**
   * Indicates whether the stream is at a sign directly before a number which
   * is nonetheless an operator, because the token before it ends an operand.
   *
   * @returns {boolean} `true` iff so.
   */
  #isOperatorSign() {
    const stream = this._prot_stream;
    const c      = stream.peek();

    if ((c !== '+') && (c !== '-')) {
      return false;
    }

    const position = stream.tokenStart;

    if (position === this.#lastSignAt) {
      return this.#lastSignIsOperator;
    }

    const isAgain = (position < this.#lastEnd);
    const result  = isAgain
      ? this.#operatorSigns.has(position)
      : this.#lastEndsOperand;

    if (result) {
      this.#operatorSigns.add(position);
    } else if (!isAgain) {
      // It may have been read ahead as an operator, which is forgotten.
      this.#operatorSigns.delete(position);
    }

    this.#lastSignAt         = position;
    this.#lastSignIsOperator = result;

    return result;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyMap<string, ReadonlyArray<string>>} For a punctuation
   * token of FVAL which begins tokens of Flan, those tokens.
   */
  static #LONGER_TOKENS = new Map([
    [':', [':<=>:', ':==:', ':!=:', ':<=:', ':>=:', ':<:', ':>:', '::']],
    ['.', ['...', '..!', '..']],
    ['*', ['**=', '**', '*=']]
  ]);

  /**
   * @type {PunctuationSet} The punctuation tokens of Flan: FVAL's; `::`,
   * which introduces a guard; `...`, which
   * begins a spread entry; `..` and `..!`, which separate a slice form's
   * start from its end; `??`, the operator of a `void` wrangler; `?`, which
   * with FVAL's `:` makes the conditional operator; the boolean operators
   * `&&` and `||`; the comparison operators (`:==:`, `:!=:`, `:<:`, `:<=:`,
   * `:>:`, `:>=:`, `:<=>:`, `==`, `!=`, `<`, `<=`, `>`, `>=`, and `<=>`);
   * `=`, which follows the name in a `const` declaration; `=>`, which begins
   * a block's result; the prefix operators, `!`, `~`, `+`, and `-`, which
   * with `/`, `**`, and FVAL's `*` are also the arithmetic operators (a sign
   * directly before a number being part of the number's token instead,
   * unless it follows an operand; see {@link #_impl_next}); the bitwise
   * operators `<<`, `>>`, `&`, `^`, and `|`; and the compound assignment
   * operators, each an arithmetic or bitwise operator followed by `=`
   * (`+=`, `-=`, `*=`, `/=`, `%=`, `**=`, `<<=`, `>>=`, `&=`, `^=`, and
   * `|=`). A longer token is tried before one it begins with (`...` and
   * `..!` before `..` before `.`, `**=` before `**` before `*=` before `*`,
   * a comparison operator before a `:`, `==` and `=>` before `=`, `!=`
   * before `!`, `<=>` and `<<=` before `<<` before `<=` before `<`, `>>=`
   * before `>>` before `>=` before `>`, `&&` and `&=` before `&`, `||` and
   * `|=` before `|`, `^=` before `^`, `+=` before `+`, `-=` before `-`, `/=`
   * before `/`, `%=` before `%`, `??` before `?`), so that it is one token.
   * Otherwise the order of the operators among themselves does not matter.
   * Flan's own tokens which begin with an FVAL token are tried just before
   * that token, and so after the tokens that come before that one, which are
   * the ones most often read (the delimiters and the comma); the rest are
   * tried after all of FVAL's.
   */
  static PUNCTUATION_SET = new PunctuationSet(
    ValueTokenizer.PUNCTUATION.flatMap((text) => {
      const longer = StatementTokenizer.#LONGER_TOKENS.get(text) ?? [];

      return [...longer, text];
    }).concat(
      ['??', '&&', '||', '==', '!=', '=>', '=', '<=>', '<<=', '<<', '<=',
        '>>=', '>>', '>=', '<', '>', '&=', '&', '|=', '|', '^=', '^', '!', '~',
        '+=', '+', '-=', '-', '/=', '/', '%=', '%', '?']));

  /**
   * @type {RegExp} Run regex for the rest of a line comment: everything up to
   * a line break.
   */
  static #LINE_COMMENT_RUN_REGEX = /[^\n\r]*/y;

  /** @type {RegExp} Run regex for whitespace other than line breaks. */
  static #LINE_WHITESPACE_RUN_REGEX = /[ \t]*/y;

  /**
   * @type {RegExp} Run regex for the inside of a block comment up to a `*`,
   * which might start its end.
   */
  static #NOT_STAR_RUN_REGEX = /[^*]*/y;

  /** @type {RegExp} Matcher for a word character. */
  static #WORD_CHAR_REGEX = /^[0-9A-Za-z_]$/;

  /**
   * Indicates whether a token ends an operand: a number, a string, a symbol,
   * a word, or a closing `)`, `]`, or `}`.
   *
   * @param {Token} token The token.
   * @returns {boolean} `true` iff so.
   */
  static #endsOperand(token) {
    switch (token.kind) {
      case 'number':
      case 'string':
      case 'symbol':
      case 'word': {
        return true;
      }

      case 'punctuation': {
        return token.isPunctuation(')') || token.isPunctuation(']')
          || token.isPunctuation('}');
      }

      default: {
        return false;
      }
    }
  }

  /**
   * Indicates whether the stream is at a sign not directly before a number:
   * a `+` or `-` which neither a digit follows nor the word `infinity` or
   * `nan` with no word character after it.
   *
   * @param {CharStream} stream The stream.
   * @returns {boolean} `true` iff so.
   */
  static #isBareSign(stream) {
    const c = stream.peek();

    if ((c !== '+') && (c !== '-')) {
      return false;
    }

    const next = stream.peek(1);

    switch (next) {
      case 'i': return !StatementTokenizer.#isWordAt(stream, 1, 'infinity');
      case 'n': return !StatementTokenizer.#isWordAt(stream, 1, 'nan');
      default:  return !StatementTokenizer.#isDigit(next);
    }
  }

  /**
   * Indicates whether a character is an ASCII digit.
   *
   * @param {string} c The character, or `''`.
   * @returns {boolean} `true` iff so.
   */
  static #isDigit(c) {
    return (c >= '0') && (c <= '9');
  }

  /**
   * Indicates whether a given word is at a given offset past the stream's
   * position, with no word character (an ASCII letter or digit, or `_`)
   * directly after it.
   *
   * @param {CharStream} stream The stream.
   * @param {number} offset The offset.
   * @param {string} word The word, which with the offset and the character
   *   after it is within the stream's lookahead.
   * @returns {boolean} `true` iff so.
   */
  static #isWordAt(stream, offset, word) {
    for (let i = 0; i < word.length; i++) {
      if (stream.peek(offset + i) !== word[i]) {
        return false;
      }
    }

    return !StatementTokenizer.#WORD_CHAR_REGEX.test(
      stream.peek(offset + word.length));
  }

  /**
   * Skips whitespace and comments at the stream's current position, as
   * `ValueTokenizer` does before a token, except that it stops at a line
   * break which is not inside a comment: one in the whitespace, or the one
   * that ends a `//` comment. A line break inside a block comment is skipped
   * with the comment.
   *
   * @param {CharStream} stream The stream.
   * @returns {string} The character it stopped at (a line break's first
   *   character, if it stopped at one), or `''` at the end of the text.
   * @throws {FlanSyntaxError} Thrown if a block comment never ends.
   */
  static #skipWithinLine(stream) {
    for (;;) {
      const c = stream.peek();

      if ((c === ' ') || (c === '\t')) {
        stream.skipRun(StatementTokenizer.#LINE_WHITESPACE_RUN_REGEX);
        continue;
      } else if (c !== '/') {
        return c;
      }

      const next = stream.peek(1);

      if (next === '/') {
        // The run stops at the line break that ends the comment.
        stream.skipRun(StatementTokenizer.#LINE_COMMENT_RUN_REGEX);
      } else if (next === '*') {
        const start = stream.position;

        stream.advance(2);
        for (;;) {
          stream.skipRun(StatementTokenizer.#NOT_STAR_RUN_REGEX);
          if (stream.startsWith('*/')) {
            break;
          } else if (stream.atEnd) {
            throw FlanSyntaxError.unterminatedBlockComment(
              stream.locationAt(start));
          }
          stream.advance(); // A `*` not followed by `/`.
        }
        stream.advance(2);
      } else {
        return c;
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
