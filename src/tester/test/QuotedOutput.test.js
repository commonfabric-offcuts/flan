import { QuotedOutput } from 'fabrival-tester/conformance/QuotedOutput.js';

/**
 * Joins wrapped lines back into the one-line literal, undoing the
 * continuations.
 *
 * @param {Array<string>} lines The lines.
 * @returns {string} The literal.
 */
function unwrap(lines) {
  return lines.map((line, i) =>
    (i === lines.length - 1) ? line : line.replace(/\\$/, '')).join('');
}

describe('wrap()', () => {
  test('returns a literal that fits as its one line', () => {
    expect(QuotedOutput.wrap('"abc"')).toStrictEqual(['"abc"']);
    expect(QuotedOutput.wrap('""')).toStrictEqual(['""']);
    expect(QuotedOutput.wrap(`"${'x'.repeat(78)}"`).length).toBe(1);
  });

  test('splits a long literal into lines of at most the maximum', () => {
    const literal = `"${'word '.repeat(50)}end"`;
    const lines   = QuotedOutput.wrap(literal);

    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0].startsWith('"')).toBe(true);
    expect(lines[lines.length - 1].endsWith('"')).toBe(true);
    for (const line of lines.slice(0, -1)) {
      expect(line.endsWith('\\')).toBe(true);
    }
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(80);
    }
    expect(unwrap(lines)).toBe(literal);
  });

  test('never splits inside an escape, and prefers SGR ends and spaces', () => {
    const sgr     = '\\e[1;38;2;0;0;238m';
    const literal =
      `"${(`${sgr}key\\e[0m:\\u{1f600}\\"x\\\\ `).repeat(12)}done"`;
    const lines   = QuotedOutput.wrap(literal);

    expect(unwrap(lines)).toBe(literal);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(80);
      // A `\u{` opened on a line closes on it.
      expect((line.match(/\\u\{/g) ?? []).length)
        .toBe((line.match(/\}/g) ?? []).length);
      // An SGR sequence opened on a line ends on it.
      expect((line.match(/\\e\[/g) ?? []).length)
        .toBe((line.match(/\\e\[[0-9;]*m/g) ?? []).length);
    }
    // Every continuation falls right after an SGR end or a space, the
    // preferred split points, which the wrapper takes when one fits.
    for (const line of lines.slice(0, -1)) {
      expect(/(m|\s)\\$/.test(line)).toBe(true);
    }
  });

  test('honors a smaller maximum', () => {
    const lines = QuotedOutput.wrap(`"${'ab '.repeat(20)}"`, 10);

    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(10);
    }
    expect(unwrap(lines)).toBe(`"${'ab '.repeat(20)}"`);
  });

  test('throws for what is not a one-line literal', () => {
    expect(() => QuotedOutput.wrap('abc')).toThrow('Not a string literal.');
    expect(() => QuotedOutput.wrap('"')).toThrow('Not a string literal.');
    expect(() => QuotedOutput.wrap('"x"', 3)).toThrow('at least 4');
  });
});
