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
        'a\uffff', '\uffff\uffff', '\uffff\uffff\ude00', '\ud83d\uffff\uffff'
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

  test('does not look at a long piece beside a short one', () => {
    // To look at a text which is itself just joined costs a copy of it in some
    // engines, so a program which adds to a text at each step of a loop would
    // take time by the square of its length. So here is a stand-in for a long
    // text, which notes whatever is done with it but asking for its length.
    const text = 'x'.repeat(1000);

    for (const [before, after] of [
      ['a', 'b'], ['', '\u6f22'], ['\u6f22', ''], ['\u{1f600}', '\u{1f600}'],
      ['\ude00', '\ud83d'], ['\uffff', '\uffffa'], ['a\uffff', '\uff21']
    ]) {
      const uses = [];
      const long = /** @type {*} */ ({
        length:     text.length,
        charCodeAt: () => uses.push('charCodeAt'),
        toString:   () => {
          uses.push('toString');
          return text;
        }
      });

      const builder = new TextBuilder();

      builder.add(before);
      builder.add(long);
      builder.add(after);

      expect(builder.text).toBe(`${before}${text}${after}`);

      // The one use is to append it.
      expect(uses).toStrictEqual(['toString']);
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
