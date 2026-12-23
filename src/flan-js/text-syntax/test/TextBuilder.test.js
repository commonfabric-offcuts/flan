import { FlanText, TextBuilder } from '@this/text-syntax';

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
    expect(builder.length).toBe(2005);
  });

  test('joins as `FlanText.join()` does, however many pieces came before', () => {
    const texts =
      [
        '', 'a', '\u{1f600}', '\ud83d', '\ude00', 'a\ud83d', '\ude00b', '\uffff',
        'a\uffff', '\uffff\uffff\ude00'
      ];

    for (const before of [0, 1, 1022, 1023, 1024, 1025, 2047, 2048]) {
      const start = 'x'.repeat(before);

      for (const a of texts) {
        for (const b of texts) {
          for (const c of texts) {
            const builder = new TextBuilder();

            for (const piece of [...start, a, b, c]) {
              builder.add(piece);
            }

            const expected =
              FlanText.join(FlanText.join(FlanText.join(start, a), b), c);

            expect(builder.text).toBe(expected);
            expect(builder.length).toBe(expected.length);
          }
        }
      }
    }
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
    expect(builder.length).toBe(expected.join('').length);
  });
});
