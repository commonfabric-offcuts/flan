#include "tree_sitter/parser.h"
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

enum TokenType {
  MULTILINE_STRING_OPEN,
  MULTILINE_STRING_CONTENT,
  MULTILINE_STRING_CLOSE,
  ERROR_SENTINEL,
};

typedef struct {
  uint8_t quote_count;
} Scanner;

static inline bool is_line_break(int32_t c) {
  return c == '\n' || c == '\r';
}

static inline bool is_horiz_ws(int32_t c) {
  return c == ' ' || c == '\t';
}

static inline void consume_line_break(TSLexer *lexer) {
  if (lexer->lookahead == '\r') {
    lexer->advance(lexer, false);
    if (lexer->lookahead == '\n') {
      lexer->advance(lexer, false);
    }
  } else if (lexer->lookahead == '\n') {
    lexer->advance(lexer, false);
  }
}

static inline bool starts_valid_backslash_escape(int32_t next) {
  return next == '\\' || next == '"' || next == 'n' || next == 't' ||
         next == 'r' || next == 'e' || next == 'u' || is_line_break(next);
}

void *tree_sitter_fval1_external_scanner_create(void) {
  return calloc(1, sizeof(Scanner));
}

void tree_sitter_fval1_external_scanner_destroy(void *payload) {
  free(payload);
}

unsigned tree_sitter_fval1_external_scanner_serialize(void *payload, char *buffer) {
  Scanner *scanner = (Scanner *)payload;
  buffer[0] = (char)scanner->quote_count;
  return 1;
}

void tree_sitter_fval1_external_scanner_deserialize(void *payload, const char *buffer, unsigned length) {
  Scanner *scanner = (Scanner *)payload;
  scanner->quote_count = (length > 0) ? (uint8_t)buffer[0] : 0;
}

static bool scan_multiline_string(Scanner *scanner, TSLexer *lexer, const bool *valid_symbols) {
  if (scanner->quote_count == 0 || lexer->eof(lexer)) {
    return false;
  }

  bool at_line_start = (lexer->get_column(lexer) == 0);
  bool has_content = false;

  if (at_line_start) {
    uint32_t ws_count = 0;
    while (is_horiz_ws(lexer->lookahead)) {
      lexer->advance(lexer, false);
      ws_count++;
    }
    if (ws_count > 0) {
      has_content = true;
      lexer->mark_end(lexer);
    }

    bool had_dash = false;
    if (lexer->lookahead == '-') {
      lexer->advance(lexer, false);
      had_dash = true;
      has_content = true;
    }

    if (lexer->lookahead == '"') {
      unsigned qcount = 0;
      while (lexer->lookahead == '"') {
        lexer->advance(lexer, false);
        qcount++;
      }
      if (qcount == scanner->quote_count && valid_symbols[MULTILINE_STRING_CLOSE]) {
        scanner->quote_count = 0;
        lexer->mark_end(lexer);
        lexer->result_symbol = MULTILINE_STRING_CLOSE;
        return true;
      }
      has_content = true;
      lexer->mark_end(lexer);
    } else if (had_dash) {
      lexer->mark_end(lexer);
    }
  }

  if (!valid_symbols[MULTILINE_STRING_CONTENT]) {
    return false;
  }

  while (!lexer->eof(lexer)) {
    int32_t c = lexer->lookahead;
    if (is_line_break(c)) {
      consume_line_break(lexer);
      has_content = true;
      lexer->mark_end(lexer);
      break;
    }
    if (c == '\\') {
      lexer->mark_end(lexer);
      lexer->advance(lexer, false);
      if (starts_valid_backslash_escape(lexer->lookahead)) {
        if (has_content) {
          lexer->result_symbol = MULTILINE_STRING_CONTENT;
          return true;
        }
        return false;
      }
      has_content = true;
      lexer->mark_end(lexer);
      continue;
    }
    lexer->advance(lexer, false);
    has_content = true;
    lexer->mark_end(lexer);
  }

  if (has_content) {
    lexer->result_symbol = MULTILINE_STRING_CONTENT;
    return true;
  }
  return false;
}

bool tree_sitter_fval1_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid_symbols
) {
  Scanner *scanner = (Scanner *)payload;

  if (valid_symbols[ERROR_SENTINEL]) {
    return false;
  }

  if (valid_symbols[MULTILINE_STRING_CONTENT] || valid_symbols[MULTILINE_STRING_CLOSE]) {
    return scan_multiline_string(scanner, lexer, valid_symbols);
  }

  while (is_horiz_ws(lexer->lookahead) || is_line_break(lexer->lookahead)) {
    lexer->advance(lexer, true);
  }

  if (valid_symbols[MULTILINE_STRING_OPEN] && lexer->lookahead == '"') {
    unsigned qcount = 0;
    while (lexer->lookahead == '"') {
      lexer->advance(lexer, false);
      qcount++;
    }
    if (qcount >= 3 && is_line_break(lexer->lookahead)) {
      consume_line_break(lexer);
      lexer->mark_end(lexer);
      scanner->quote_count = (uint8_t)(qcount > 255 ? 255 : qcount);
      lexer->result_symbol = MULTILINE_STRING_OPEN;
      return true;
    }
    return false;
  }

  return false;
}
