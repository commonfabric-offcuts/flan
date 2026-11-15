import { CorpusItem } from 'fabrival-tester/diff/CorpusItem.js';

const bytes = (text) => new TextEncoder().encode(text);

describe('CorpusItem', () => {
  test('has the parts it was made with', () => {
    const item = new CorpusItem('somewhere', 'fvj1', bytes('1'), 'int');

    expect(item.source).toBe('somewhere');
    expect(item.format).toBe('fvj1');
    expect(item.bytes).toStrictEqual(bytes('1'));
    expect(item.claim).toBe('int');
    expect(item.extension).toBe('fvj1');
  });

  test('has no claim by default', () => {
    expect(new CorpusItem('x', 'fval1', bytes('1')).claim).toBeNull();
  });

  test.each`
    format     | extension
    ${'fval1'} | ${'fval'}
    ${'fvj1'}  | ${'fvj1'}
    ${'json'}  | ${'json'}
    ${'jsonc'} | ${'jsonc'}
  `('reads `.$extension` as `$format`, and back', ({ format, extension }) => {
    expect(CorpusItem.formatOfExtension(extension)).toBe(format);
    expect(new CorpusItem('x', format, bytes('')).extension).toBe(extension);
  });

  test('reads no format from another extension', () => {
    expect(CorpusItem.formatOfExtension('txt')).toBeNull();
    expect(CorpusItem.formatOfExtension('fval1')).toBeNull();
  });

  test('throws for a format it is not read in', () => {
    expect(() => new CorpusItem('x', 'string', bytes(''))).toThrow();
  });

  test('has the same key as another of the same format and bytes', () => {
    const a = new CorpusItem('a', 'fval1', bytes('[1, "é"]'));
    const b = new CorpusItem('b', 'fval1', bytes('[1, "é"]'));
    const c = new CorpusItem('c', 'json', bytes('[1, "é"]'));
    const d = new CorpusItem('d', 'fval1', bytes('[1, "e"]'));

    expect(a.key).toBe(b.key);
    expect(a.key).not.toBe(c.key);
    expect(a.key).not.toBe(d.key);
  });

  test('keeps its source and claim in `withText()`', () => {
    const item = new CorpusItem('src', 'fval1', bytes('1'), 'int')
      .withText('fvj1', bytes('fvj1:1'));

    expect(item.source).toBe('src');
    expect(item.claim).toBe('int');
    expect(item.format).toBe('fvj1');
    expect(item.bytes).toStrictEqual(bytes('fvj1:1'));
  });
});
