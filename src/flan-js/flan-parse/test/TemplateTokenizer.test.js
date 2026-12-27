import { FlanSyntaxError } from '@this/error';
import { CharStream } from '@this/lexer';
import { chunkySource } from 'flan-tester/unit/chunkySource.js';

import { TemplateTokenizer } from '#p/TemplateTokenizer';

/**
 * Reads a template which has no holes: its opener, then its one piece, then
 * (for a multi-line one) its finish.
 *
 * @param {string} text The template's text, from its opening backticks.
 * @returns {{ text: string, rest: string }} The template's text, and what
 *   follows it in the stream.
 */
function readWhole(text) {
  const stream    = new CharStream(chunkySource(text));
  const tokenizer = new TemplateTokenizer(stream);
  const opener    = tokenizer.readOpener();
  const pieces    = [];

  if (opener.empty) {
    pieces.push('');
  } else {
    const state = TemplateTokenizer.stateOf(opener);
    const piece = tokenizer.readPiece(state);

    expect(piece.hole).toBeNull();
    pieces.push(piece.text);

    if (opener.multiLine) {
      tokenizer.finishMultiLine(pieces, state,
        /** @type {*} */ (piece.close));
    }
  }

  let rest = '';

  while (stream.peek() !== '') {
    rest += stream.peek();
    stream.advance();
  }

  return { text: pieces[0], rest };
}

/**
 * Reads a template's first piece, and the hole which ends it.
 *
 * @param {string} text The template's text, from its opening backticks.
 * @returns {{ text: string, name: ?string, start: number, after: string }}
 *   The piece's text, the hole's name and start, and the character the
 *   stream is left at.
 */
function readToHole(text) {
  const stream    = new CharStream(text);
  const tokenizer = new TemplateTokenizer(stream);
  const opener    = tokenizer.readOpener();
  const piece     = tokenizer.readPiece(TemplateTokenizer.stateOf(opener));
  const hole      = /** @type {*} */ (piece.hole);

  expect(hole).not.toBeNull();

  return {
    text: piece.text, name: hole.name, start: hole.start,
    after: stream.peek()
  };
}

describe('TemplateTokenizer', () => {
  describe('readOpener()', () => {
    test('reads a single-line opener, and the empty template', () => {
      const opener = new TemplateTokenizer(new CharStream('`x')).readOpener();

      expect(opener).toStrictEqual(
        { count: 1, marker: 0, multiLine: false, empty: false });
      expect(new TemplateTokenizer(new CharStream('``')).readOpener())
        .toStrictEqual({ count: 2, marker: 0, multiLine: false, empty: true });
    });

    test('reads a multi-line opener through its line break', () => {
      const stream = new CharStream('````\r\nx');
      const opener = new TemplateTokenizer(stream).readOpener();

      expect(opener).toStrictEqual(
        { count: 4, marker: 0, multiLine: true, empty: false });
      expect(stream.peek()).toBe('x');
    });

    test('reads a declared hole marker', () => {
      expect(new TemplateTokenizer(new CharStream('```$$$\n')).readOpener())
        .toStrictEqual({ count: 3, marker: 3, multiLine: true, empty: false });
    });

    test('throws for anything else on a multi-line opener\'s line', () => {
      for (const text of ['``` x\n', '```$\n', '```$$ \n', '```']) {
        expect(() => new TemplateTokenizer(new CharStream(text)).readOpener())
          .toThrow(FlanSyntaxError);
      }
    });
  });

  describe('readPiece()', () => {
    test('reads a single-line template\'s raw text', () => {
      expect(readWhole('`a\\nb "c" \'d\' $5 $ x$$`rest'))
        .toStrictEqual({ text: 'a\\nb "c" \'d\' $5 $ x$', rest: 'rest' });
      expect(readWhole('`$$`')).toStrictEqual({ text: '$', rest: '' });
      expect(readWhole('``x')).toStrictEqual({ text: '', rest: 'x' });
    });

    test('takes `` $` `` as a backtick', () => {
      expect(readWhole('`$`a$``x'))
        .toStrictEqual({ text: '`a`', rest: 'x' });
      expect(() => readWhole('`a$`')).toThrow('Unterminated template.');
    });

    test('keeps each backslash escape as it is, once it is checked', () => {
      expect(readWhole('`\\\\ \\" \\n\\t\\r\\e \\u{41} \\u{41, 42}`').text)
        .toBe('\\\\ \\" \\n\\t\\r\\e \\u{41} \\u{41, 42}');
    });

    test.each`
      text              | message
      ${'`a\\q`'}       | ${'1:3: Invalid escape: `\\q`.'}
      ${'`a\\${x}`'}    | ${'1:3: Invalid escape: `\\$`.'}
      ${'`a\\😀`'}      | ${'1:3: Invalid escape: `\\😀`.'}
      ${'`a\\`'}        | ${'1:3: Invalid escape: `\\``.'}
      ${'`\\u41`'}      | ${'1:2: Expected `{` after `\\u`.'}
      ${'`\\u{}`'}      | ${'1:2: Invalid `\\u{...}` escape.'}
      ${'`\\u{4 1}`'}   | ${'1:2: Invalid `\\u{...}` escape.'}
      ${'`\\u{110000}`'} | ${'1:2: Code point out of range: `\\u{110000}`.'}
      ${'`a\\'}         | ${'Unterminated template.'}
      ${'`a\\\nb`'}     | ${'Unterminated template.'}
    `('throws for $text, at its backslash', ({ text, message }) => {
      expect(() => readWhole(text)).toThrow(message);
    });

    test('stops at a hole, just past its `{`', () => {
      expect(readToHole('`ab${x}`'))
        .toStrictEqual({ text: 'ab', name: null, start: 3, after: 'x' });
      expect(readToHole('`$$${x}`'))
        .toStrictEqual({ text: '$', name: null, start: 3, after: 'x' });
      expect(readToHole('`$quote{x}`'))
        .toStrictEqual({ text: '', name: 'quote', start: 1, after: 'x' });
      expect(readToHole('`$a $b_1{x}`'))
        .toStrictEqual({ text: '$a ', name: 'b_1', start: 4, after: 'x' });
    });

    test('with a declared marker, takes the last of a run of `$`', () => {
      expect(readToHole('```$$\n$5 $$$${x}'))
        .toStrictEqual({ text: '$5 $$', name: null, start: 11, after: 'x' });
      expect(readToHole('```$$\n$${x}'))
        .toStrictEqual({ text: '', name: null, start: 6, after: 'x' });
      expect(readToHole('```$$\n${x} $$q{x}'))
        .toStrictEqual({ text: '${x} ', name: 'q', start: 11, after: 'x' });
    });

    test('with a declared marker, takes its last `$` and a backtick as one', () => {
      expect(readWhole('```$$\n  $` $$` $$$`\n  -```').text)
        .toBe('$` ` $`');
    });

    test('throws for a single-line template which ends before its close', () => {
      for (const text of ['`abc', '`a\nb`', '`a\rb`']) {
        expect(() => readWhole(text)).toThrow('Unterminated template.');
      }
    });

    test('throws for a control character', () => {
      expect(() => readWhole('`a\u0001`')).toThrow(/Control character/);
      expect(() => readWhole('```\n\u007f\n```')).toThrow(/Control character/);
      expect(readWhole('`\t`').text).toBe('\t');
    });
  });

  describe('a multi-line template', () => {
    test('takes the closing line\'s indentation off each line', () => {
      expect(readWhole('```\n    a\n      b\n    ```x'))
        .toStrictEqual({ text: 'a\n  b\n', rest: 'x' });
      expect(readWhole('```\r\n  a\r\n  ```').text).toBe('a\n');
    });

    test('takes a line of only whitespace as empty', () => {
      expect(readWhole('```\n  a\n \n\t\n  b\n  ```').text).toBe('a\n\n\nb\n');
    });

    test('takes the final newline off, after a `-`', () => {
      expect(readWhole('```\n  a\n  -```').text).toBe('a');
      expect(readWhole('```\n\n  -```').text).toBe('');
    });

    test('is empty, with no lines', () => {
      expect(readWhole('```\n  ```').text).toBe('');
    });

    test('takes fewer backticks than the opener\'s as content', () => {
      expect(readWhole('````\n  ```\n  -``x\n  ````').text)
        .toBe('```\n-``x\n');
    });

    test('throws for a line indented less than the closing line', () => {
      expect(() => readWhole('```\n  a\n b\n  ```'))
        .toThrow(/3:1: Cannot begin a line of a multi-line template without/);
    });

    test('throws for more backticks than the opener\'s', () => {
      expect(() => readWhole('```\n  ````\n```'))
        .toThrow(/with 4 backticks; the template opens with 3/);
    });

    test('throws for a `-` with no lines', () => {
      expect(() => readWhole('```\n  -```'))
        .toThrow(/Cannot use `-` to end a multi-line template with no lines/);
    });

    test('takes a backslash at a line\'s end as it is', () => {
      expect(readWhole('```\n  a \\\n  b\n  ```').text).toBe('a \\\nb\n');
      expect(readWhole('```\n  a\\\\\n  -```').text).toBe('a\\\\');
    });

    test('takes `` $` `` as a backtick which begins no run', () => {
      expect(readWhole('```\n  $```x\n  ```').text).toBe('```x\n');
    });

    test('throws for a `-` after a last line which ends with a backslash', () => {
      expect(() => readWhole('```\n  a\\\n  -```')).toThrow(
        /3:3: Cannot use `-` to end a multi-line template whose last line ends/);
    });

    test('throws for text which ends before the closing line', () => {
      expect(() => readWhole('```\n  a\n')).toThrow('Unterminated template.');
    });
  });

  test('is frozen as a class', () => {
    expect(Object.isFrozen(TemplateTokenizer)).toBe(true);
  });
});
