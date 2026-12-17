#include "tree_sitter/parser.h"
#include <stdbool.h>
#include <stdint.h>

/*
 * External scanner for case files:
 *
 * * `_content_line`: one line of a block (a file section's content or an
 *   expectation), line break included, unless the line is a terminator
 *   (`--`, `-- no-newline`, or `-- < name`, exactly), which the grammar lexes
 *   itself.
 * * `_concat`: an empty token between two parts of one shell word, so that a
 *   word is parts with nothing between them (`--tty='{ width: 50 }'`).
 * * The contents of single-quoted, double-quoted, and `$'...'` strings, which
 *   may span lines and begin with whitespace.
 */

enum TokenType {
  CONTENT_LINE,
  CONCAT,
  RAW_STRING_CONTENT,
  STRING_CONTENT,
  ANSI_C_STRING_CONTENT,
  ERROR_SENTINEL,
};

static inline bool is_line_break(int32_t c) {
  return c == '\n' || c == '\r';
}

static inline bool is_horiz_ws(int32_t c) {
  return c == ' ' || c == '\t';
}

/* Whether `c` ends a shell word (whitespace or one of the shell's operators). */
static inline bool ends_word(int32_t c) {
  return is_horiz_ws(c) || is_line_break(c) || c == '|' || c == '&' ||
         c == ';' || c == '<' || c == '>' || c == '(' || c == ')';
}

void *tree_sitter_flan_case_external_scanner_create(void) {
  return NULL;
}

void tree_sitter_flan_case_external_scanner_destroy(void *payload) {
  (void)payload;
}

unsigned tree_sitter_flan_case_external_scanner_serialize(void *payload, char *buffer) {
  (void)payload;
  (void)buffer;
  return 0;
}

void tree_sitter_flan_case_external_scanner_deserialize(void *payload, const char *buffer, unsigned length) {
  (void)payload;
  (void)buffer;
  (void)length;
}

/*
 * Where a line stands against the terminator forms, as it is read: a line is
 * a terminator if it ends (at a line break or the end of input) in one of the
 * states `TERM_DASHES`, `TERM_NO_NEWLINE` (once all of `no-newline` is read),
 * or `TERM_NAME`.
 */
enum TermState {
  TERM_START,
  TERM_DASH,
  TERM_DASHES,
  TERM_SPACE,
  TERM_NO_NEWLINE,
  TERM_LESS,
  TERM_LESS_SPACE,
  TERM_NAME,
  TERM_NOT,
};

static const char NO_NEWLINE[] = "no-newline";

static bool scan_content_line(TSLexer *lexer) {
  if (lexer->eof(lexer)) {
    return false;
  }

  enum TermState state = TERM_START;
  unsigned matched = 0;

  while (!lexer->eof(lexer) && !is_line_break(lexer->lookahead)) {
    int32_t c = lexer->lookahead;

    switch (state) {
      case TERM_START:
        state = (c == '-') ? TERM_DASH : TERM_NOT;
        break;
      case TERM_DASH:
        state = (c == '-') ? TERM_DASHES : TERM_NOT;
        break;
      case TERM_DASHES:
        state = (c == ' ') ? TERM_SPACE : TERM_NOT;
        break;
      case TERM_SPACE:
        if (c == NO_NEWLINE[0]) {
          state = TERM_NO_NEWLINE;
          matched = 1;
        } else {
          state = (c == '<') ? TERM_LESS : TERM_NOT;
        }
        break;
      case TERM_NO_NEWLINE:
        if (matched < sizeof(NO_NEWLINE) - 1 && c == NO_NEWLINE[matched]) {
          matched++;
        } else {
          state = TERM_NOT;
        }
        break;
      case TERM_LESS:
        state = (c == ' ') ? TERM_LESS_SPACE : TERM_NOT;
        break;
      case TERM_LESS_SPACE:
      case TERM_NAME:
        state = is_horiz_ws(c) ? TERM_NOT : TERM_NAME;
        break;
      case TERM_NOT:
        break;
    }

    lexer->advance(lexer, false);
  }

  bool is_terminator =
    (state == TERM_DASHES) ||
    (state == TERM_NAME) ||
    ((state == TERM_NO_NEWLINE) && (matched == sizeof(NO_NEWLINE) - 1));

  if (is_terminator) {
    return false;
  }

  if (lexer->lookahead == '\r') {
    lexer->advance(lexer, false);
  }
  if (lexer->lookahead == '\n') {
    lexer->advance(lexer, false);
  }

  lexer->mark_end(lexer);
  lexer->result_symbol = CONTENT_LINE;
  return true;
}

static bool scan_concat(TSLexer *lexer) {
  if (lexer->eof(lexer) || ends_word(lexer->lookahead)) {
    return false;
  }

  // The token is empty; what follows is only a look past it, for a
  // backslash that continues the line rather than escaping a character.
  lexer->mark_end(lexer);

  if (lexer->lookahead == '\\') {
    lexer->advance(lexer, false);
    if (lexer->eof(lexer) || is_line_break(lexer->lookahead)) {
      return false;
    }
  }

  lexer->result_symbol = CONCAT;
  return true;
}

/*
 * Scans a string's content, up to its closing `quote`. With `escapes`, a
 * backslash escapes the character after it, `quote` included.
 */
static bool scan_string_content(TSLexer *lexer, int32_t quote, bool escapes, enum TokenType symbol) {
  bool has_content = false;

  while (!lexer->eof(lexer) && lexer->lookahead != quote) {
    if (escapes && lexer->lookahead == '\\') {
      lexer->advance(lexer, false);
      if (lexer->eof(lexer)) {
        break;
      }
    }
    lexer->advance(lexer, false);
    has_content = true;
  }

  if (!has_content) {
    return false;
  }

  lexer->mark_end(lexer);
  lexer->result_symbol = symbol;
  return true;
}

bool tree_sitter_flan_case_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid_symbols
) {
  (void)payload;

  // Every symbol is valid during error recovery; scan nothing then.
  if (valid_symbols[ERROR_SENTINEL]) {
    return false;
  }

  if (valid_symbols[CONTENT_LINE]) {
    return scan_content_line(lexer);
  }

  if (valid_symbols[RAW_STRING_CONTENT]) {
    return scan_string_content(lexer, '\'', false, RAW_STRING_CONTENT);
  }

  if (valid_symbols[STRING_CONTENT]) {
    return scan_string_content(lexer, '"', true, STRING_CONTENT);
  }

  if (valid_symbols[ANSI_C_STRING_CONTENT]) {
    return scan_string_content(lexer, '\'', true, ANSI_C_STRING_CONTENT);
  }

  if (valid_symbols[CONCAT]) {
    return scan_concat(lexer);
  }

  return false;
}
