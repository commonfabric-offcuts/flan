#include "tree_sitter/parser.h"
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

enum TokenType {
  AUTOMATIC_SEMICOLON,
  DOC_COMMENT_OPEN,
  DOC_COMMENT_TEXT,
  DOC_SECTION_WORD,
  DOC_ARG_NAME,
  DOC_COMMENT_CLOSE,
  MULTILINE_STRING_OPEN,
  MULTILINE_STRING_CONTENT,
  MULTILINE_STRING_CLOSE,
  TEMPLATE_OPEN,
  MULTILINE_TEMPLATE_OPEN,
  TEMPLATE_CONTENT,
  TEMPLATE_ESCAPE,
  TEMPLATE_HOLE_START,
  TEMPLATE_DIRECTIVE_MARKER,
  TEMPLATE_CLOSE,
  MULTILINE_TEMPLATE_CLOSE,
  ERROR_SENTINEL,
};

enum DelimKind {
  DELIM_ML_STRING = 1,
  DELIM_SL_TEMPLATE = 2,
  DELIM_ML_TEMPLATE = 3,
  DELIM_DOC = 4,
};

/*
 * A doc comment's frame keeps, in `marker_count`, which part of a function's
 * section of arguments and result the text is in (the low two bits:
 * `DOC_SECTION_*`), whether the text before the section is in a fenced code
 * block (`DOC_FENCE`, with `DOC_FENCE_TILDES` for one fenced with tildes
 * rather than backticks), and what the next token is, if the last one ended
 * just before a word to mark (the high four bits: `DOC_PENDING_*`); and, in
 * `indent`, the indentation of the section's first line.
 */
enum DocSection {
  DOC_SECTION_NONE = 0,
  DOC_SECTION_ARGS = 1,
  DOC_SECTION_RETURNS = 2,
};

#define DOC_SECTION_MASK 0x03
#define DOC_FENCE 0x04
#define DOC_FENCE_TILDES 0x08

enum DocPending {
  DOC_PENDING_NONE = 0,
  DOC_PENDING_WORD = 1,
  DOC_PENDING_ARG = 2,
};

#define MAX_DEPTH 64

typedef struct {
  uint8_t kind;
  uint8_t delim_count;
  uint8_t marker_count;
  uint8_t indent;
} DelimFrame;

typedef struct {
  uint8_t depth;
  DelimFrame stack[MAX_DEPTH];
} Scanner;

static inline bool is_ident_start(int32_t c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_';
}

static inline bool is_ident_continue(int32_t c) {
  return is_ident_start(c) || (c >= '0' && c <= '9');
}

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

static inline bool starts_valid_backslash_escape(int32_t next, bool allow_line_cont) {
  if (next == '\\' || next == '"' || next == 'n' || next == 't' ||
      next == 'r' || next == 'e' || next == 'u') {
    return true;
  }
  if (allow_line_cont && is_line_break(next)) {
    return true;
  }
  return false;
}

static void push_frame(Scanner *scanner, uint8_t kind, uint8_t delim_count, uint8_t marker_count) {
  if (scanner->depth < MAX_DEPTH) {
    scanner->stack[scanner->depth].kind = kind;
    scanner->stack[scanner->depth].delim_count = delim_count;
    scanner->stack[scanner->depth].marker_count = marker_count;
    scanner->stack[scanner->depth].indent = 0;
    scanner->depth++;
  }
}

static void pop_frame(Scanner *scanner) {
  if (scanner->depth > 0) {
    scanner->depth--;
  }
}

static DelimFrame *top_frame(Scanner *scanner) {
  if (scanner->depth == 0) {
    return NULL;
  }
  return &scanner->stack[scanner->depth - 1];
}

void *tree_sitter_flan_external_scanner_create(void) {
  return calloc(1, sizeof(Scanner));
}

void tree_sitter_flan_external_scanner_destroy(void *payload) {
  free(payload);
}

unsigned tree_sitter_flan_external_scanner_serialize(void *payload, char *buffer) {
  Scanner *scanner = (Scanner *)payload;
  unsigned size = 0;
  buffer[size++] = (char)scanner->depth;
  for (uint8_t i = 0; i < scanner->depth; i++) {
    buffer[size++] = (char)scanner->stack[i].kind;
    buffer[size++] = (char)scanner->stack[i].delim_count;
    buffer[size++] = (char)scanner->stack[i].marker_count;
    buffer[size++] = (char)scanner->stack[i].indent;
  }
  return size;
}

void tree_sitter_flan_external_scanner_deserialize(void *payload, const char *buffer, unsigned length) {
  Scanner *scanner = (Scanner *)payload;
  scanner->depth = 0;
  if (length == 0) {
    return;
  }
  uint8_t depth = (uint8_t)buffer[0];
  if (depth > MAX_DEPTH) {
    depth = MAX_DEPTH;
  }
  unsigned pos = 1;
  for (uint8_t i = 0; i < depth && pos + 3 < length; i++) {
    scanner->stack[i].kind = (uint8_t)buffer[pos++];
    scanner->stack[i].delim_count = (uint8_t)buffer[pos++];
    scanner->stack[i].marker_count = (uint8_t)buffer[pos++];
    scanner->stack[i].indent = (uint8_t)buffer[pos++];
    scanner->depth++;
  }
}

/*
 * Scans either MULTILINE_STRING_CLOSE (at column 0 when the line starts with
 * `[ \t]*-?` + exact `delim_count` quotes) or MULTILINE_STRING_CONTENT
 * (stopping before a valid backslash escape, or right after a line break so
 * the next call starts at column 0).
 */
static bool scan_multiline_string(Scanner *scanner, TSLexer *lexer, const bool *valid_symbols) {
  DelimFrame *frame = top_frame(scanner);
  if (!frame || frame->kind != DELIM_ML_STRING || lexer->eof(lexer)) {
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
      if (qcount == frame->delim_count && valid_symbols[MULTILINE_STRING_CLOSE]) {
        pop_frame(scanner);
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
      if (starts_valid_backslash_escape(lexer->lookahead, true)) {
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

/*
 * Scans a run of `$` characters inside a multi-line template with a declared
 * hole marker of length `marker_len >= 2`.
 */
static bool scan_template_dollar_declared(TSLexer *lexer, uint8_t marker_len, const bool *valid_symbols) {
  lexer->advance(lexer, false);
  lexer->mark_end(lexer);
  unsigned dcount = 1;
  while (lexer->lookahead == '$') {
    lexer->advance(lexer, false);
    dcount++;
  }

  if (dcount > marker_len) {
    /* Peel off one leading `$` as literal text; subsequent calls handle the rest. */
    if (valid_symbols[TEMPLATE_CONTENT]) {
      lexer->result_symbol = TEMPLATE_CONTENT;
      return true;
    }
    return false;
  }

  if (dcount == marker_len) {
    int32_t after = lexer->lookahead;
    if (after == '`' && valid_symbols[TEMPLATE_ESCAPE]) {
      lexer->advance(lexer, false);
      lexer->mark_end(lexer);
      lexer->result_symbol = TEMPLATE_ESCAPE;
      return true;
    }
    if (after == '{' && valid_symbols[TEMPLATE_HOLE_START]) {
      lexer->advance(lexer, false);
      lexer->mark_end(lexer);
      lexer->result_symbol = TEMPLATE_HOLE_START;
      return true;
    }
    if (is_ident_start(after) && valid_symbols[TEMPLATE_DIRECTIVE_MARKER]) {
      lexer->mark_end(lexer);
      while (is_ident_continue(lexer->lookahead)) {
        lexer->advance(lexer, false);
      }
      if (lexer->lookahead == '{') {
        lexer->result_symbol = TEMPLATE_DIRECTIVE_MARKER;
        return true;
      }
      if (valid_symbols[TEMPLATE_CONTENT]) {
        lexer->result_symbol = TEMPLATE_CONTENT;
        return true;
      }
      return false;
    }
  }

  if (valid_symbols[TEMPLATE_CONTENT]) {
    lexer->mark_end(lexer);
    lexer->result_symbol = TEMPLATE_CONTENT;
    return true;
  }
  return false;
}

/*
 * Scans inside a single-line or multi-line template body.
 */
static bool scan_template(Scanner *scanner, TSLexer *lexer, const bool *valid_symbols) {
  DelimFrame *frame = top_frame(scanner);
  if (!frame || (frame->kind != DELIM_SL_TEMPLATE && frame->kind != DELIM_ML_TEMPLATE)) {
    return false;
  }
  if (lexer->eof(lexer)) {
    return false;
  }

  bool is_ml = (frame->kind == DELIM_ML_TEMPLATE);
  uint8_t marker_len = frame->marker_count;

  if (!is_ml && lexer->lookahead == '`' && valid_symbols[TEMPLATE_CLOSE]) {
    lexer->advance(lexer, false);
    lexer->mark_end(lexer);
    pop_frame(scanner);
    lexer->result_symbol = TEMPLATE_CLOSE;
    return true;
  }

  if (lexer->lookahead == '$') {
    if (marker_len >= 2) {
      return scan_template_dollar_declared(lexer, marker_len, valid_symbols);
    }

    lexer->advance(lexer, false);
    int32_t next = lexer->lookahead;
    if ((next == '$' || next == '`') && valid_symbols[TEMPLATE_ESCAPE]) {
      lexer->advance(lexer, false);
      lexer->mark_end(lexer);
      lexer->result_symbol = TEMPLATE_ESCAPE;
      return true;
    }
    if (next == '{' && valid_symbols[TEMPLATE_HOLE_START]) {
      lexer->advance(lexer, false);
      lexer->mark_end(lexer);
      lexer->result_symbol = TEMPLATE_HOLE_START;
      return true;
    }
    if (is_ident_start(next) && valid_symbols[TEMPLATE_DIRECTIVE_MARKER]) {
      lexer->mark_end(lexer);
      while (is_ident_continue(lexer->lookahead)) {
        lexer->advance(lexer, false);
      }
      if (lexer->lookahead == '{') {
        lexer->result_symbol = TEMPLATE_DIRECTIVE_MARKER;
        return true;
      }
      if (valid_symbols[TEMPLATE_CONTENT]) {
        lexer->result_symbol = TEMPLATE_CONTENT;
        return true;
      }
      return false;
    }
    if (valid_symbols[TEMPLATE_CONTENT]) {
      lexer->mark_end(lexer);
      lexer->result_symbol = TEMPLATE_CONTENT;
      return true;
    }
    return false;
  }

  bool has_content = false;
  if (is_ml && lexer->get_column(lexer) == 0) {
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

    if (lexer->lookahead == '`') {
      unsigned tcount = 0;
      while (lexer->lookahead == '`') {
        lexer->advance(lexer, false);
        tcount++;
      }
      if (tcount == frame->delim_count && valid_symbols[MULTILINE_TEMPLATE_CLOSE]) {
        pop_frame(scanner);
        lexer->mark_end(lexer);
        lexer->result_symbol = MULTILINE_TEMPLATE_CLOSE;
        return true;
      }
      has_content = true;
      lexer->mark_end(lexer);
    } else if (had_dash) {
      lexer->mark_end(lexer);
    }
  }

  if (!valid_symbols[TEMPLATE_CONTENT]) {
    return false;
  }

  while (!lexer->eof(lexer)) {
    int32_t c = lexer->lookahead;
    if (c == '$') {
      break;
    }
    if (!is_ml && (c == '`' || is_line_break(c))) {
      break;
    }
    if (is_ml && is_line_break(c)) {
      consume_line_break(lexer);
      has_content = true;
      lexer->mark_end(lexer);
      break;
    }
    if (c == '\\') {
      lexer->mark_end(lexer);
      lexer->advance(lexer, false);
      if (starts_valid_backslash_escape(lexer->lookahead, is_ml)) {
        if (has_content) {
          lexer->result_symbol = TEMPLATE_CONTENT;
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
    lexer->result_symbol = TEMPLATE_CONTENT;
    return true;
  }
  return false;
}

/*
 * Checks for an automatic semicolon starting at `/` (which may be a line or
 * block comment). `mark_end` has already been called before `/`.
 */
static bool scan_automatic_semicolon_after_slash(TSLexer *lexer) {
  for (;;) {
    while (is_horiz_ws(lexer->lookahead)) {
      lexer->advance(lexer, false);
    }
    if (lexer->eof(lexer) || is_line_break(lexer->lookahead) || lexer->lookahead == '}') {
      lexer->result_symbol = AUTOMATIC_SEMICOLON;
      return true;
    }
    if (lexer->lookahead == ';') {
      return false;
    }
    if (lexer->lookahead == '/') {
      lexer->advance(lexer, false);
      if (lexer->lookahead == '/') {
        lexer->result_symbol = AUTOMATIC_SEMICOLON;
        return true;
      }
      if (lexer->lookahead == '*') {
        lexer->advance(lexer, false);
        bool closed = false;
        while (!lexer->eof(lexer)) {
          if (lexer->lookahead == '*') {
            lexer->advance(lexer, false);
            if (lexer->lookahead == '/') {
              lexer->advance(lexer, false);
              closed = true;
              break;
            }
          } else {
            lexer->advance(lexer, false);
          }
        }
        if (!closed) {
          return false;
        }
        continue;
      }
      return false;
    }
    return false;
  }
}

/*
 * Tells whether a word read as code points is the given ASCII word.
 */
static bool word_is(const int32_t *word, const char *ascii, unsigned length) {
  for (unsigned i = 0; i < length; i++) {
    if (word[i] != (int32_t)(unsigned char)ascii[i]) {
      return false;
    }
  }
  return true;
}

/*
 * Scans a doc comment's opening run (three or more `-`, then a line break),
 * and pushes the doc comment's frame.
 */
static bool scan_doc_comment_open(Scanner *scanner, TSLexer *lexer) {
  unsigned count = 0;
  while (lexer->lookahead == '-') {
    lexer->advance(lexer, false);
    count++;
  }
  if (count < 3 || !is_line_break(lexer->lookahead)) {
    return false;
  }
  consume_line_break(lexer);
  lexer->mark_end(lexer);
  push_frame(scanner, DELIM_DOC, (uint8_t)(count > 255 ? 255 : count), 0);
  lexer->result_symbol = DOC_COMMENT_OPEN;
  return true;
}

/*
 * Scans inside a doc comment: its closing run (DOC_COMMENT_CLOSE, with the
 * spaces and tabs before it, or nothing at the end of the text); the word of
 * a line `* args:` or `* returns:` of a function's section of arguments and
 * result (DOC_SECTION_WORD), outside a fenced code block, and the name of an
 * entry of `* args:`, a line `* <name>:` indented by two spaces more than the
 * section's first line (DOC_ARG_NAME), each the token after the text before
 * it; and otherwise text (DOC_COMMENT_TEXT), through the end of a line, so
 * that the next call starts at the next line's start. It cannot know what
 * the doc comment documents, so it marks such a section in any doc comment,
 * where the parser reads one only in a function's.
 */
static bool scan_doc_comment_inner(Scanner *scanner, TSLexer *lexer) {
  DelimFrame *frame = top_frame(scanner);
  uint8_t state = frame->marker_count & 0x0f;
  uint8_t section = state & DOC_SECTION_MASK;
  uint8_t pending = frame->marker_count >> 4;

  if (lexer->eof(lexer)) {
    pop_frame(scanner);
    lexer->mark_end(lexer);
    lexer->result_symbol = DOC_COMMENT_CLOSE;
    return true;
  }

  if (pending == DOC_PENDING_WORD) {
    while (is_ident_continue(lexer->lookahead)) {
      lexer->advance(lexer, false);
    }
    lexer->mark_end(lexer);
    frame->marker_count = state;
    lexer->result_symbol = DOC_SECTION_WORD;
    return true;
  }

  if (pending == DOC_PENDING_ARG) {
    while (!lexer->eof(lexer) && lexer->lookahead != ':' &&
           !is_horiz_ws(lexer->lookahead) && !is_line_break(lexer->lookahead)) {
      lexer->advance(lexer, false);
    }
    lexer->mark_end(lexer);
    frame->marker_count = state;
    lexer->result_symbol = DOC_ARG_NAME;
    return true;
  }

  if (lexer->get_column(lexer) == 0) {
    /* The indentation's length, and whether its last two are spaces. */
    unsigned indent = 0;
    int32_t prev1 = 0;
    int32_t prev2 = 0;
    while (is_horiz_ws(lexer->lookahead)) {
      prev2 = prev1;
      prev1 = lexer->lookahead;
      lexer->advance(lexer, false);
      indent++;
    }
    bool two_spaces = (prev1 == ' ' && prev2 == ' ');

    if (lexer->lookahead == '-') {
      unsigned dcount = 0;
      while (lexer->lookahead == '-') {
        lexer->advance(lexer, false);
        dcount++;
      }
      if ((dcount > 255 ? 255 : dcount) == frame->delim_count) {
        pop_frame(scanner);
        lexer->mark_end(lexer);
        lexer->result_symbol = DOC_COMMENT_CLOSE;
        return true;
      }
    } else if (section == DOC_SECTION_NONE &&
               (lexer->lookahead == '`' || lexer->lookahead == '~')) {
      /* A fence of three or more, which opens or closes a code block, in
       * which no section begins. */
      int32_t fence_char = lexer->lookahead;
      unsigned fcount = 0;
      while (lexer->lookahead == fence_char) {
        lexer->advance(lexer, false);
        fcount++;
      }
      if (fcount >= 3) {
        uint8_t kind = (fence_char == '~') ? DOC_FENCE_TILDES : 0;
        if (!(state & DOC_FENCE)) {
          state = DOC_FENCE | kind;
        } else if ((state & DOC_FENCE_TILDES) == kind) {
          state = DOC_SECTION_NONE;
        }
        frame->marker_count = state;
      }
    } else if (lexer->lookahead == '*' && !(state & DOC_FENCE)) {
      lexer->advance(lexer, false);
      if (lexer->lookahead == ' ') {
        lexer->advance(lexer, false);
        lexer->mark_end(lexer);

        /* What follows `* ` up to a `:`, keeping enough to tell the words. */
        int32_t word[8];
        unsigned wlen = 0;
        while (!lexer->eof(lexer) && lexer->lookahead != ':' &&
               !is_horiz_ws(lexer->lookahead) && !is_line_break(lexer->lookahead)) {
          if (wlen < 8) {
            word[wlen] = lexer->lookahead;
          }
          wlen++;
          lexer->advance(lexer, false);
        }

        if (wlen > 0 && lexer->lookahead == ':') {
          bool is_args = (wlen == 4 && word_is(word, "args", 4));
          bool is_returns = (wlen == 7 && word_is(word, "returns", 7));

          /* An entry: indented by the section's first line's indentation
           * and two spaces. */
          if (section == DOC_SECTION_ARGS && two_spaces &&
              indent == (unsigned)frame->indent + 2) {
            frame->marker_count = state | (DOC_PENDING_ARG << 4);
            lexer->result_symbol = DOC_COMMENT_TEXT;
            return true;
          }
          /* A part, at the section's indentation once it has begun. */
          if ((is_args || is_returns) &&
              (section == DOC_SECTION_NONE || indent == frame->indent)) {
            if (section == DOC_SECTION_NONE) {
              frame->indent = (uint8_t)(indent > 255 ? 255 : indent);
            }
            state = is_args ? DOC_SECTION_ARGS : DOC_SECTION_RETURNS;
            frame->marker_count = state | (DOC_PENDING_WORD << 4);
            lexer->result_symbol = DOC_COMMENT_TEXT;
            return true;
          }
        }
      }
    }
  }

  while (!lexer->eof(lexer) && !is_line_break(lexer->lookahead)) {
    lexer->advance(lexer, false);
  }
  consume_line_break(lexer);
  lexer->mark_end(lexer);
  lexer->result_symbol = DOC_COMMENT_TEXT;
  return true;
}

bool tree_sitter_flan_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid_symbols
) {
  Scanner *scanner = (Scanner *)payload;

  if (valid_symbols[ERROR_SENTINEL]) {
    return false;
  }

  /* 0. Inside a doc comment: never skip whitespace or extras. */
  {
    DelimFrame *frame = top_frame(scanner);
    if (frame && frame->kind == DELIM_DOC &&
        (valid_symbols[DOC_COMMENT_TEXT] || valid_symbols[DOC_COMMENT_CLOSE])) {
      return scan_doc_comment_inner(scanner, lexer);
    }
  }

  /* 1. Inside a multi-line string body: never skip whitespace or extras. */
  if (valid_symbols[MULTILINE_STRING_CONTENT] || valid_symbols[MULTILINE_STRING_CLOSE]) {
    return scan_multiline_string(scanner, lexer, valid_symbols);
  }

  /* 2. Inside a single-line or multi-line template body: never skip whitespace or extras. */
  if (valid_symbols[TEMPLATE_CONTENT] ||
      valid_symbols[TEMPLATE_ESCAPE] ||
      valid_symbols[TEMPLATE_HOLE_START] ||
      valid_symbols[TEMPLATE_DIRECTIVE_MARKER] ||
      valid_symbols[TEMPLATE_CLOSE] ||
      valid_symbols[MULTILINE_TEMPLATE_CLOSE]) {
    DelimFrame *frame = top_frame(scanner);
    if (frame && (frame->kind == DELIM_SL_TEMPLATE || frame->kind == DELIM_ML_TEMPLATE)) {
      return scan_template(scanner, lexer, valid_symbols);
    }
  }

  /* 3. Skip horizontal whitespace first (always safe to skip outside raw text). */
  while (is_horiz_ws(lexer->lookahead)) {
    lexer->advance(lexer, true);
  }

  /* 4. Automatic semicolon before skipping line breaks. */
  if (valid_symbols[AUTOMATIC_SEMICOLON]) {
    if (lexer->eof(lexer) || is_line_break(lexer->lookahead) || lexer->lookahead == '}') {
      lexer->mark_end(lexer);
      lexer->result_symbol = AUTOMATIC_SEMICOLON;
      return true;
    }
    if (lexer->lookahead == '/') {
      lexer->mark_end(lexer);
      return scan_automatic_semicolon_after_slash(lexer);
    }
    /* Otherwise, lookahead is a non-ws, non-newline, non-`/` token on the SAME
     * line, so fall through to check DOC_COMMENT_OPEN / MULTILINE_STRING_OPEN /
     * TEMPLATE_OPEN without consuming anything! */
  } else {
    /* Outside automatic-semicolon positions, skip line breaks too. */
    while (is_horiz_ws(lexer->lookahead) || is_line_break(lexer->lookahead)) {
      lexer->advance(lexer, true);
    }
  }

  if (lexer->eof(lexer)) {
    return false;
  }

  /* 5. Doc comment (`---` + line break). */
  if (valid_symbols[DOC_COMMENT_OPEN] && lexer->lookahead == '-') {
    return scan_doc_comment_open(scanner, lexer);
  }

  /* 6. Multi-line string opener (`"""` + line break). */
  if (valid_symbols[MULTILINE_STRING_OPEN] && lexer->lookahead == '"') {
    unsigned qcount = 0;
    while (lexer->lookahead == '"') {
      lexer->advance(lexer, false);
      qcount++;
    }
    if (qcount >= 3 && is_line_break(lexer->lookahead)) {
      consume_line_break(lexer);
      lexer->mark_end(lexer);
      push_frame(scanner, DELIM_ML_STRING, (uint8_t)(qcount > 255 ? 255 : qcount), 0);
      lexer->result_symbol = MULTILINE_STRING_OPEN;
      return true;
    }
    return false;
  }

  /* 7. Template opener (`` ` `` or ```` ```($$+)?\n ````). */
  if ((valid_symbols[TEMPLATE_OPEN] || valid_symbols[MULTILINE_TEMPLATE_OPEN]) &&
      lexer->lookahead == '`') {
    lexer->advance(lexer, false);
    lexer->mark_end(lexer);
    unsigned tcount = 1;
    while (lexer->lookahead == '`') {
      lexer->advance(lexer, false);
      tcount++;
    }
    if (tcount >= 3 && valid_symbols[MULTILINE_TEMPLATE_OPEN]) {
      unsigned dcount = 0;
      while (lexer->lookahead == '$') {
        lexer->advance(lexer, false);
        dcount++;
      }
      if ((dcount == 0 || dcount >= 2) && is_line_break(lexer->lookahead)) {
        consume_line_break(lexer);
        lexer->mark_end(lexer);
        uint8_t marker = (dcount >= 2) ? (uint8_t)(dcount > 255 ? 255 : dcount) : 1;
        push_frame(scanner, DELIM_ML_TEMPLATE, (uint8_t)(tcount > 255 ? 255 : tcount), marker);
        lexer->result_symbol = MULTILINE_TEMPLATE_OPEN;
        return true;
      }
    }
    if (valid_symbols[TEMPLATE_OPEN]) {
      push_frame(scanner, DELIM_SL_TEMPLATE, 1, 1);
      lexer->result_symbol = TEMPLATE_OPEN;
      return true;
    }
    return false;
  }

  return false;
}
