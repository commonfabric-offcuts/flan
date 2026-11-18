import { QuotedOutput } from 'fabrival-tester/conformance/QuotedOutput.js';

describe('expectationLines()', () => {
  test('writes a string with no newline that fits as a single-line string', () => {
    expect(QuotedOutput.expectationLines('abc')).toStrictEqual(['"abc"']);
    expect(QuotedOutput.expectationLines('')).toStrictEqual(['""']);
    expect(QuotedOutput.expectationLines('a"b\\c\t\x1b[0m\u{1}'))
      .toStrictEqual(['"a\\"b\\\\c\\t\\e[0m\\u{1}"']);
    expect(QuotedOutput.expectationLines('x'.repeat(78)))
      .toStrictEqual([`"${'x'.repeat(78)}"`]);
  });

  test('writes a string with a newline as a multi-line string, a line each', () => {
    expect(QuotedOutput.expectationLines('a\nb\n'))
      .toStrictEqual(['"""', 'a', 'b', '"""']);
    expect(QuotedOutput.expectationLines('a\n\n  b'))
      .toStrictEqual(['"""', 'a', '', '  b', '-"""']);
    expect(QuotedOutput.expectationLines('\n'))
      .toStrictEqual(['"""', '', '"""']);
    expect(QuotedOutput.expectationLines('a "b"\\\r\n'))
      .toStrictEqual(['"""', 'a "b"\\\\\\r', '"""']);
  });

  test('opens with one more quote than any line begins with', () => {
    expect(QuotedOutput.expectationLines('"""\n'))
      .toStrictEqual(['""""', '"""', '""""']);
    expect(QuotedOutput.expectationLines('x\n  """"y\n""\n'))
      .toStrictEqual(['"""""', 'x', '  """"y', '""', '"""""']);
  });

  test('counts the quotes a line begins with after a `-` too', () => {
    expect(QuotedOutput.expectationLines('-"""\n'))
      .toStrictEqual(['""""', '-"""', '""""']);
    expect(QuotedOutput.expectationLines('x\n  -""""y'))
      .toStrictEqual(['"""""', 'x', '  -""""y', '-"""""']);
    expect(QuotedOutput.expectationLines('-""\n- """\n'))
      .toStrictEqual(['"""', '-""', '- """', '"""']);
  });

  test('writes a line that reads as a block terminator with an escape', () => {
    expect(QuotedOutput.expectationLines('--\n-- no-newline\n-- < a.txt\n--x\n'))
      .toStrictEqual([
        '"""', '\\u{2d}-', '\\u{2d}- no-newline', '\\u{2d}- < a.txt', '--x',
        '"""'
      ]);
  });

  test('splits a long line into pieces of at most the maximum, each but the last ending with a backslash', () => {
    const line  = `${'word '.repeat(50)}end`;
    const lines = QuotedOutput.expectationLines(`${line}\nnext\n`);
    const first = lines.slice(1, lines.indexOf('next'));

    expect(lines[0]).toBe('"""');
    expect(lines.slice(-2)).toStrictEqual(['next', '"""']);
    expect(first.length).toBeGreaterThan(1);
    for (const piece of first.slice(0, -1)) {
      expect(piece.endsWith(' \\')).toBe(true);
    }
    for (const piece of first) {
      expect(piece.length).toBeLessThanOrEqual(80);
    }
    expect(first.map((piece, i) =>
      (i === (first.length - 1)) ? piece : piece.slice(0, -1)).join(''))
      .toBe(line);
  });

  test('writes a long string with no newline as a multi-line string closed with a `-`, every piece but the last ending with a backslash', () => {
    const lines = QuotedOutput.expectationLines('ab '.repeat(40));
    const inner = lines.slice(1, -1);

    expect(lines[0]).toBe('"""');
    expect(lines[lines.length - 1]).toBe('-"""');
    expect(inner.length).toBeGreaterThan(1);
    for (const piece of inner.slice(0, -1)) {
      expect(piece.endsWith('\\')).toBe(true);
    }
    expect(inner[inner.length - 1].endsWith('\\')).toBe(false);
    expect(inner.map((piece, i) =>
      (i === (inner.length - 1)) ? piece : piece.slice(0, -1)).join(''))
      .toBe('ab '.repeat(40));
  });

  test('never splits inside an escape, and prefers SGR ends and spaces', () => {
    const unit  = '\x1b[1;38;2;0;0;238mkey\x1b[0m:\u{1}"x\\ ';
    const lines = QuotedOutput.expectationLines(`${unit.repeat(12)}done\n`);
    const inner = lines.slice(1, -1);

    for (const piece of inner) {
      expect(piece.length).toBeLessThanOrEqual(80);
      // A `\u{` opened on a line closes on it.
      expect((piece.match(/\\u\{/g) ?? []).length)
        .toBe((piece.match(/\}/g) ?? []).length);
      // An SGR sequence opened on a line ends on it.
      expect((piece.match(/\\e\[/g) ?? []).length)
        .toBe((piece.match(/\\e\[[0-9;]*m/g) ?? []).length);
    }
    // Every split falls right after an SGR end or a space, the preferred
    // split points, which are taken when one fits.
    for (const piece of inner.slice(0, -1)) {
      expect(/(m|\s)\\$/.test(piece)).toBe(true);
    }
  });

  test('honors a smaller maximum', () => {
    const lines = QuotedOutput.expectationLines('ab '.repeat(20), 12);

    for (const piece of lines) {
      expect(piece.length).toBeLessThanOrEqual(12);
    }
    expect(lines[lines.length - 1]).toBe('-"""');
    expect(lines.slice(1, -1).map((piece, i, all) =>
      (i === (all.length - 1)) ? piece : piece.slice(0, -1)).join(''))
      .toBe('ab '.repeat(20));
  });

  test('throws for a maximum too small', () => {
    expect(() => QuotedOutput.expectationLines('x', 3)).toThrow('at least 12');
  });
});
