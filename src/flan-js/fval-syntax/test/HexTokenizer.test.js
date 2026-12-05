import { CharStream } from '@this/lexer';

import { HexTokenizer } from '#p/HexTokenizer';

describe('HexTokenizer', () => {
  test('reads hex runs and the closing `]`', () => {
    const stream = new CharStream(' 0102 abCD ]');
    const hex    = new HexTokenizer(stream);

    expect(hex.next()).toMatchObject({ kind: 'hexRun', value: '0102' });
    expect(hex.next()).toMatchObject({ kind: 'hexRun', value: 'abCD' });
    expect(hex.next().isPunctuation(']')).toBe(true);
    expect(hex.next().kind).toBe('end');
  });

  test('reads the whole runs the stream has buffered as one token, and leaves the rest', () => {
    const stream = new CharStream(
      [' 0102 abCD\n 03', '04 05 /* c */ 06 0g ]'][Symbol.iterator]());
    const hex    = new HexTokenizer(stream);

    expect(hex.nextRuns())
      .toMatchObject({ kind: 'hexRuns', text: '0102 abCD\n ' });
    // A run the buffer cuts off is left to `next()`.
    expect(hex.nextRuns()).toBeNull();
    expect(hex.next()).toMatchObject({ kind: 'hexRun', value: '0304' });
    // A comment ends the runs; one before them is skipped, as before any
    // token.
    expect(hex.nextRuns()).toMatchObject({ text: '05 ' });
    expect(hex.nextRuns()).toMatchObject({ text: '06 ' });
    // A run with a character that is not a hex digit is left to `next()`.
    expect(hex.nextRuns()).toBeNull();
    expect(hex.next()).toMatchObject({ kind: 'hexRun', value: '0g' });
    expect(hex.nextRuns()).toBeNull();
    expect(hex.next().isPunctuation(']')).toBe(true);
  });
});
