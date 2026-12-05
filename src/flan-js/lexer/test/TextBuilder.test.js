import { TextBuilder } from '@this/lexer';

describe('TextBuilder', () => {
  test('starts empty', () => {
    expect(new TextBuilder().text).toBe('');
  });

  test('appends pieces in order, short and long alike', () => {
    const builder = new TextBuilder();
    const long    = 'x'.repeat(1000);

    builder.add('<');
    builder.add('a');
    builder.add('');
    builder.add(long);
    builder.add('\u{1f600}');
    builder.add(long);

    expect(builder.text).toBe(`<a${long}\u{1f600}${long}`);

    // Reading the text does not end the building.
    builder.add('>');
    expect(builder.text).toBe(`<a${long}\u{1f600}${long}>`);
  });

  test('keeps the order across many batches of short pieces', () => {
    const builder  = new TextBuilder();
    const expected = [];

    for (let i = 0; i < 10000; i++) {
      // Every so often, a long piece between short ones.
      const piece = ((i % 997) === 0) ? String(i).repeat(100) : String(i % 10);

      builder.add(piece);
      expected.push(piece);
    }

    expect(builder.text).toBe(expected.join(''));
  });
});
