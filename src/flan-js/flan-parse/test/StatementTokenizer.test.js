import { CharStream } from '@this/lexer';
import { chunkySource } from 'flan-tester/unit/chunkySource.js';

import { StatementTokenizer } from '#p/StatementTokenizer';

/**
 * Reads every token, through the end, with line mode on at the start or not.
 *
 * @param {string} text The text.
 * @param {boolean} [lineMode] Whether to turn line mode on first.
 * @returns {Array<string>} The tokens, summarized.
 */
function tokensOf(text, lineMode = true) {
  const tokenizer = new StatementTokenizer(new CharStream(chunkySource(text)));
  const result    = [];

  if (lineMode) {
    tokenizer.endAtLineBreaks();
  }

  for (;;) {
    const token = tokenizer.next();
    result.push(`${token.kind}:${token.text}@${token.position}`);
    if (token.kind === 'end') {
      return result;
    }
  }
}

describe('StatementTokenizer', () => {
  test('in line mode, ends the text at a line break outside a comment', () => {
    expect(tokensOf('a b\nc')).toStrictEqual(['word:a@0', 'word:b@2', 'end:@3']);
    expect(tokensOf('a  \r\nb')).toStrictEqual(['word:a@0', 'end:@3']);
    expect(tokensOf('a \rb')).toStrictEqual(['word:a@0', 'end:@2']);
    expect(tokensOf('a // c\r\nb')).toStrictEqual(['word:a@0', 'end:@6']);
    expect(tokensOf('a /* c\n */ b\n')).toStrictEqual(['word:a@0', 'word:b@11', 'end:@12']);
    expect(tokensOf('a /* c */ // d')).toStrictEqual(['word:a@0', 'end:@14']);
  });

  test('in line mode, leaves the line break unconsumed, peeking or reading', () => {
    const stream    = new CharStream('a \n b');
    const tokenizer = new StatementTokenizer(stream);

    tokenizer.endAtLineBreaks();
    tokenizer.next();
    expect(tokenizer.peek().kind).toBe('end');
    expect(tokenizer.next().kind).toBe('end');
    expect(stream.peek()).toBe('\n');
  });

  test('outside line mode, reads as the ordinary tokenizer does', () => {
    expect(tokensOf('a\n(b) /* c\n */ // d\n e', false)).toStrictEqual([
      'word:a@0', 'punctuation:(@2', 'word:b@3', 'punctuation:)@4', 'word:e@21',
      'end:@22'
    ]);
  });

  test('reads other text as the ordinary tokenizer does, in either mode', () => {
    for (const lineMode of [true, false]) {
      expect(tokensOf('#T@1 "x" 1.5 @s #U@1', lineMode)).toStrictEqual([
        'punctuation:#@0', 'word:T@1@1', 'string:"x"@5', 'number:1.5@9',
        'symbol:@s@13', 'punctuation:#@16', 'word:U@1@17', 'end:@20'
      ]);
      expect(() => tokensOf('a \'', lineMode)).toThrow('1:3: Unexpected character: `\'`.');
      expect(() => tokensOf('a /* c\n', lineMode)).toThrow('1:3: Unterminated block comment.');
    }
  });

  test('reads three dots as one `...` token, in either mode', () => {
    for (const lineMode of [true, false]) {
      expect(tokensOf('[...x, ... y.z]', lineMode)).toStrictEqual([
        'punctuation:[@0', 'punctuation:...@1', 'word:x@4', 'punctuation:,@5',
        'punctuation:...@7', 'word:y@11', 'punctuation:.@12', 'word:z@13',
        'punctuation:]@14', 'end:@15'
      ]);
    }
  });

  test('reads two `?` together as one `??` token, in either mode', () => {
    for (const lineMode of [true, false]) {
      expect(tokensOf('a ?? b??c', lineMode)).toStrictEqual([
        'word:a@0', 'punctuation:??@2', 'word:b@5', 'punctuation:??@6',
        'word:c@8', 'end:@9'
      ]);
      expect(tokensOf('????', lineMode)).toStrictEqual(
        ['punctuation:??@0', 'punctuation:??@2', 'end:@4']);
    }
  });

  test('reads two `:` together as one `::` token, keeping `:` and `:==:` distinct', () => {
    for (const lineMode of [true, false]) {
      expect(tokensOf('x :: Int', lineMode)).toStrictEqual([
        'word:x@0', 'punctuation:::@2', 'word:Int@5', 'end:@8'
      ]);
      expect(tokensOf('x::Int', lineMode)).toStrictEqual([
        'word:x@0', 'punctuation:::@1', 'word:Int@3', 'end:@6'
      ]);
      expect(tokensOf(':from::Int', lineMode)).toStrictEqual([
        'punctuation::@0', 'word:from@1', 'punctuation:::@5', 'word:Int@7',
        'end:@10'
      ]);
      expect(tokensOf('a :==: b', lineMode)).toStrictEqual([
        'word:a@0', 'punctuation::==:@2', 'word:b@7', 'end:@8'
      ]);
      expect(tokensOf(':::', lineMode)).toStrictEqual([
        'punctuation:::@0', 'punctuation::@2', 'end:@3'
      ]);
    }
  });

  test('reads one `?` alone, and a third after `??`, as `?`', () => {
    for (const lineMode of [true, false]) {
      expect(tokensOf('a ? b', lineMode)).toStrictEqual(
        ['word:a@0', 'punctuation:?@2', 'word:b@4', 'end:@5']);
      expect(tokensOf('a ??? b', lineMode)).toStrictEqual([
        'word:a@0', 'punctuation:??@2', 'punctuation:?@4', 'word:b@6',
        'end:@7'
      ]);
    }
  });

  test('reads two `*` together as one `**` token, in either mode', () => {
    for (const lineMode of [true, false]) {
      expect(tokensOf('a ** b*c**d', lineMode)).toStrictEqual([
        'word:a@0', 'punctuation:**@2', 'word:b@5', 'punctuation:*@6',
        'word:c@7', 'punctuation:**@8', 'word:d@10', 'end:@11'
      ]);
    }
  });

  test('reads the bitwise operators, each longest first, in either mode', () => {
    for (const lineMode of [true, false]) {
      expect(tokensOf('a&&b&c||d|e^f', lineMode)).toStrictEqual([
        'word:a@0', 'punctuation:&&@1', 'word:b@3', 'punctuation:&@4',
        'word:c@5', 'punctuation:||@6', 'word:d@8', 'punctuation:|@9',
        'word:e@10', 'punctuation:^@11', 'word:f@12', 'end:@13'
      ]);
      expect(tokensOf('a<<b<c<=d<=>e>>f>g>=h', lineMode)).toStrictEqual([
        'word:a@0', 'punctuation:<<@1', 'word:b@3', 'punctuation:<@4',
        'word:c@5', 'punctuation:<=@6', 'word:d@8', 'punctuation:<=>@9',
        'word:e@12', 'punctuation:>>@13', 'word:f@15', 'punctuation:>@16',
        'word:g@17', 'punctuation:>=@18', 'word:h@20', 'end:@21'
      ]);
    }
  });

  test('reads `!` and `~` as tokens, and `!=` before `!`, in either mode', () => {
    for (const lineMode of [true, false]) {
      expect(tokensOf('!a ~1 ~-1 !!~', lineMode)).toStrictEqual([
        'punctuation:!@0', 'word:a@1', 'punctuation:~@3', 'number:1@4',
        'punctuation:~@6', 'number:-1@7', 'punctuation:!@10',
        'punctuation:!@11', 'punctuation:~@12', 'end:@13'
      ]);
      expect(tokensOf('a!=b ! = !== ~=', lineMode)).toStrictEqual([
        'word:a@0', 'punctuation:!=@1', 'word:b@3', 'punctuation:!@5',
        'punctuation:=@7', 'punctuation:!=@9', 'punctuation:=@11',
        'punctuation:~@13', 'punctuation:=@14', 'end:@15'
      ]);
    }
  });

  test('reads a sign directly before a number as part of the number, in either mode', () => {
    for (const lineMode of [true, false]) {
      expect(tokensOf('-1,+1,-1.5,+0.5,-0x1f,+1e+3,-infinity,+nan', lineMode))
        .toStrictEqual([
          'number:-1@0', 'punctuation:,@2', 'number:+1@3', 'punctuation:,@5',
          'number:-1.5@6', 'punctuation:,@10', 'number:+0.5@11',
          'punctuation:,@15', 'number:-0x1f@16', 'punctuation:,@21',
          'number:+1e+3@22', 'punctuation:,@27', 'number:-infinity@28',
          'punctuation:,@37', 'number:+nan@38', 'end:@42'
        ]);
      expect(tokensOf('-infinity.x', lineMode)).toStrictEqual([
        'number:-infinity@0', 'punctuation:.@9', 'word:x@10', 'end:@11'
      ]);
    }
  });

  test('reads a sign directly before a number as an operator after an operand, in either mode', () => {
    for (const lineMode of [true, false]) {
      expect(tokensOf('x-1 1+1 "a"-1 @s+1 (1)-1 [1]-1 {}-1 1e+3-1', lineMode))
        .toStrictEqual([
          'word:x@0', 'punctuation:-@1', 'number:1@2',
          'number:1@4', 'punctuation:+@5', 'number:1@6',
          'string:"a"@8', 'punctuation:-@11', 'number:1@12',
          'symbol:@s@14', 'punctuation:+@16', 'number:1@17',
          'punctuation:(@19', 'number:1@20', 'punctuation:)@21',
          'punctuation:-@22', 'number:1@23',
          'punctuation:[@25', 'number:1@26', 'punctuation:]@27',
          'punctuation:-@28', 'number:1@29',
          'punctuation:{@31', 'punctuation:}@32', 'punctuation:-@33',
          'number:1@34',
          'number:1e+3@36', 'punctuation:-@40', 'number:1@41', 'end:@42'
        ]);
      expect(tokensOf('= -1 ( -1 , -1 == -1 * -1 / -1', lineMode))
        .toStrictEqual([
          'punctuation:=@0', 'number:-1@2', 'punctuation:(@5', 'number:-1@7',
          'punctuation:,@10', 'number:-1@12', 'punctuation:==@15',
          'number:-1@18', 'punctuation:*@21', 'number:-1@23',
          'punctuation:/@26', 'number:-1@28', 'end:@30'
        ]);
    }
  });

  test('reads any other sign as a token of its own, in either mode', () => {
    for (const lineMode of [true, false]) {
      expect(tokensOf('-x +x - 1 + 1 -(1) --1 +-1 -.x -.5', lineMode))
        .toStrictEqual([
          'punctuation:-@0', 'word:x@1', 'punctuation:+@3', 'word:x@4',
          'punctuation:-@6', 'number:1@8', 'punctuation:+@10', 'number:1@12',
          'punctuation:-@14', 'punctuation:(@15', 'number:1@16',
          'punctuation:)@17', 'punctuation:-@19', 'number:-1@20',
          'punctuation:+@23', 'number:-1@24', 'punctuation:-@27',
          'punctuation:.@28', 'word:x@29', 'punctuation:-@31',
          'punctuation:.@32', 'number:5@33', 'end:@34'
        ]);
      expect(tokensOf('-infinityx -nan_ -i -n -_1 -"a" -@s -', lineMode))
        .toStrictEqual([
          'punctuation:-@0', 'word:infinityx@1', 'punctuation:-@11',
          'word:nan_@12', 'punctuation:-@17', 'word:i@18', 'punctuation:-@20',
          'word:n@21', 'punctuation:-@23', 'word:_1@24', 'punctuation:-@27',
          'string:"a"@28', 'punctuation:-@32', 'symbol:@s@33',
          'punctuation:-@36', 'end:@37'
        ]);
    }
  });

  test('reads a sign before `infinity` or `nan` at the end of the text, or before less of the word', () => {
    expect(tokensOf('-infinity')).toStrictEqual(
      ['number:-infinity@0', 'end:@9']);
    expect(tokensOf('+nan')).toStrictEqual(['number:+nan@0', 'end:@4']);
    expect(tokensOf('-infinit')).toStrictEqual(
      ['punctuation:-@0', 'word:infinit@1', 'end:@8']);
    expect(tokensOf('-na')).toStrictEqual(
      ['punctuation:-@0', 'word:na@1', 'end:@3']);
    expect(tokensOf('-\n1')).toStrictEqual(['punctuation:-@0', 'end:@1']);
  });

  test('reads a `...` before any `.`, and a number or a symbol before a `...`', () => {
    expect(tokensOf('..x')).toStrictEqual(
      ['punctuation:..@0', 'word:x@2', 'end:@3']);
    expect(tokensOf('....x')).toStrictEqual(
      ['punctuation:...@0', 'punctuation:.@3', 'word:x@4', 'end:@5']);
    expect(tokensOf('......')).toStrictEqual(
      ['punctuation:...@0', 'punctuation:...@3', 'end:@6']);
    expect(tokensOf('....5 ...5 .5')).toStrictEqual([
      'punctuation:...@0', 'punctuation:.@3', 'number:5@4', 'punctuation:...@6',
      'number:5@9', 'punctuation:.@11', 'number:5@12', 'end:@13'
    ]);
    expect(tokensOf('1... @a...b')).toStrictEqual([
      'number:1@0', 'punctuation:...@1', 'symbol:@a@5', 'punctuation:...@7',
      'word:b@10', 'end:@11'
    ]);
    expect(tokensOf('#a...b')).toStrictEqual([
      'punctuation:#@0', 'word:a@1', 'punctuation:...@2', 'word:b@5', 'end:@6'
    ]);
  });

  test('reads `..` and `..!` as one token each, which a number does not take', () => {
    expect(tokensOf('0..3')).toStrictEqual(
      ['number:0@0', 'punctuation:..@1', 'number:3@3', 'end:@4']);
    expect(tokensOf('0..n')).toStrictEqual(
      ['number:0@0', 'punctuation:..@1', 'word:n@3', 'end:@4']);
    expect(tokensOf('2..]')).toStrictEqual(
      ['number:2@0', 'punctuation:..@1', 'punctuation:]@3', 'end:@4']);
    expect(tokensOf('0..!3')).toStrictEqual(
      ['number:0@0', 'punctuation:..!@1', 'number:3@4', 'end:@5']);
    expect(tokensOf('..!x')).toStrictEqual(
      ['punctuation:..!@0', 'word:x@3', 'end:@4']);
    expect(tokensOf('1.5..2.5')).toStrictEqual(
      ['number:1.5@0', 'punctuation:..@3', 'number:2.5@5', 'end:@8']);
    expect(tokensOf('1...2')).toStrictEqual(
      ['number:1@0', 'punctuation:...@1', 'number:2@4', 'end:@5']);
    expect(tokensOf('1. .5')).toStrictEqual([
      'number:1@0', 'punctuation:.@1', 'punctuation:.@3', 'number:5@4',
      'end:@5'
    ]);
  });

  test('turns line mode off at an opening delimiter, peeking too', () => {
    expect(tokensOf('a\n')).toStrictEqual(['word:a@0', 'end:@1']);
    expect(tokensOf('( a\nb )\nc')).toStrictEqual(
      ['punctuation:(@0', 'word:a@2', 'word:b@4', 'punctuation:)@6', 'word:c@8', 'end:@9']);
    expect(tokensOf('{\n}')).toStrictEqual(['punctuation:{@0', 'punctuation:}@2', 'end:@3']);
    expect(tokensOf('[\n]')).toStrictEqual(['punctuation:[@0', 'punctuation:]@2', 'end:@3']);

    const tokenizer = new StatementTokenizer(new CharStream('(\na'));

    tokenizer.endAtLineBreaks();
    tokenizer.peek();
    tokenizer.next();
    expect(tokenizer.next().text).toBe('a');
  });

  test('turns line mode back on after the closer of the opener that turned it off, and only that one', () => {
    const tokenizer = new StatementTokenizer(new CharStream('(a)\nb'));

    tokenizer.endAtLineBreaks();
    tokenizer.next();
    tokenizer.resumeAtLineBreaks(1);
    expect(tokenizer.next().text).toBe('a');
    expect(tokenizer.next().text).toBe(')');
    tokenizer.resumeAtLineBreaks(0);
    expect(tokenizer.next().kind).toBe('end');
  });

  test('reads a template\'s opener as one token, with its parts as the value', () => {
    const stream    = new CharStream('x = ```$$\nrest');
    const tokenizer = new StatementTokenizer(stream);

    tokenizer.endAtLineBreaks();
    tokenizer.next();
    tokenizer.next();

    const token = tokenizer.next();

    expect(token.kind).toBe('templateOpen');
    expect(token.text).toBe('```');
    expect(token.position).toBe(4);
    expect(token.value).toStrictEqual(
      { count: 3, marker: 2, multiLine: true, empty: false });
    expect(stream.peek()).toBe('r');
  });

  test('after a template, takes a sign as an operator', () => {
    const stream    = new CharStream('`a`-1');
    const tokenizer = new StatementTokenizer(stream);

    expect(tokenizer.next().kind).toBe('templateOpen');
    stream.advance(2);
    tokenizer.markOperandEnd();
    expect(tokenizer.next().text).toBe('-');
  });

  test('turns line mode off for a template\'s hole, and back on', () => {
    const tokenizer = new StatementTokenizer(new CharStream('a\nb\nc'));

    tokenizer.endAtLineBreaks();

    const state = tokenizer.saveLineMode();

    tokenizer.markDelimiterStart();
    expect(tokenizer.next().text).toBe('a');
    expect(tokenizer.next().text).toBe('b');
    tokenizer.restoreLineMode(state);
    expect(tokenizer.next().kind).toBe('end');
  });

  test('reads a sign again by what is before it now, once its state is restored', () => {
    // As for `{ a`, a line break, and `-1 }`, which is read ahead of first as a
    // record is, to tell that it is a block.
    const stream    = new CharStream('a\n-1 ? b');
    const tokenizer = new StatementTokenizer(stream);
    const state     = tokenizer.saveState();
    const mark      = stream.mark();

    expect(tokenizer.next().text).toBe('a');
    expect(tokenizer.next().text).toBe('-');
    mark.reset();
    tokenizer.restoreState(state);

    tokenizer.endAtLineBreaks();
    expect(tokenizer.next().text).toBe('a');
    expect(tokenizer.next().kind).toBe('end');
    stream.advance(1);
    expect(tokenizer.peek().text).toBe('-1');
    expect(tokenizer.next().text).toBe('-1');
    expect(tokenizer.next().text).toBe('?');
  });

  test('reads a sign after an operand as an operator again, once its state is restored', () => {
    const stream    = new CharStream('a -1 -2');
    const tokenizer = new StatementTokenizer(stream);

    expect(tokenizer.next().text).toBe('a');

    const state = tokenizer.saveState();
    const mark  = stream.mark();

    for (const text of ['-', '1', '-', '2']) {
      expect(tokenizer.next().text).toBe(text);
    }

    mark.reset();
    tokenizer.restoreState(state);
    expect(tokenizer.next().text).toBe('-');
    expect(tokenizer.next().text).toBe('1');
  });

  test('restores its line mode with the rest of its state', () => {
    const stream    = new CharStream('a (b\nc)');
    const tokenizer = new StatementTokenizer(stream);

    tokenizer.endAtLineBreaks();
    expect(tokenizer.next().text).toBe('a');

    const state = tokenizer.saveState();
    const mark  = stream.mark();

    // The `(` turns line mode off.
    for (const text of ['(', 'b', 'c']) {
      expect(tokenizer.next().text).toBe(text);
    }

    mark.reset();
    tokenizer.restoreState(state);
    expect(tokenizer.saveLineMode().lineMode).toBe(true);
  });

  test('reads a sign first inside a delimiter as a number\'s', () => {
    // As for a template's second hole, whose `${` the parser reads.
    const stream    = new CharStream('}${-1');
    const tokenizer = new StatementTokenizer(stream);

    expect(tokenizer.next().text).toBe('}');
    stream.advance(2);
    tokenizer.markDelimiterStart();

    // The same when it is peeked at first.
    expect(tokenizer.peek().text).toBe('-1');
    expect(tokenizer.next().kind).toBe('number');
  });

  test('reads a run of three or more dashes as a doc comment', () => {
    /**
     * Reads the first token of a text.
     *
     * @param {string} text The text.
     * @returns {import('@this/lexer').Token} The token.
     */
    function firstOf(text) {
      return new StatementTokenizer(new CharStream(chunkySource(text))).next();
    }

    const token = firstOf('---\nA.\n---\nx');

    expect(token.kind).toBe('docComment');
    expect(token.text).toBe('---\nA.\n---');
    expect(token.value).toStrictEqual({
      text: 'A.\n', blankLineAfter: false, commentAfter: false,
      endAfter: false
    });

    expect(firstOf('---\n---\n\n x').value).toStrictEqual({
      text: '', blankLineAfter: true, commentAfter: false, endAfter: false
    });
    expect(firstOf('---\n---\n// c').value).toStrictEqual({
      text: '', blankLineAfter: false, commentAfter: true, endAfter: false
    });
    expect(firstOf('---\n---  \n').value).toStrictEqual({
      text: '', blankLineAfter: false, commentAfter: false, endAfter: true
    });
  });

  test('reads a doc comment after an operand, and leaves `--` as signs', () => {
    expect(tokensOf('a\n', false)).toStrictEqual(['word:a@0', 'end:@2']);
    expect(tokensOf('- --1', false)).toStrictEqual(
      ['punctuation:-@0', 'punctuation:-@2', 'number:-1@3', 'end:@5']);
    expect(tokensOf('a ---\n---', false)).toStrictEqual(
      ['word:a@0', 'docComment:---\n---@2', 'end:@9']);
  });
});
