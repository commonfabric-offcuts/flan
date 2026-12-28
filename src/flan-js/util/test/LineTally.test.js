import { LineTally } from '@this/util';

describe('LineTally', () => {
  test.each`
    text              | line | column | afterCR
    ${''}             | ${1} | ${1}   | ${false}
    ${'abc'}          | ${1} | ${4}   | ${false}
    ${'a\nb'}         | ${2} | ${2}   | ${false}
    ${'a\r\nb'}       | ${2} | ${2}   | ${false}
    ${'a\r'}          | ${2} | ${1}   | ${true}
    ${'a\r\r\n\n'}    | ${4} | ${1}   | ${false}
    ${'a\n\rb'}       | ${3} | ${2}   | ${false}
    ${'a\n\r\nb\r'}   | ${4} | ${1}   | ${true}
    ${'é€😀\nx'}     | ${2} | ${2}   | ${false}
    ${'é€😀'}        | ${1} | ${4}   | ${false}
  `('counts $text', ({ text, line, column, afterCR }) => {
    const tally = new LineTally();

    tally.add(text);
    expect({
      line:    tally.line,
      column:  tally.column,
      afterCR: tally.afterCR
    }).toStrictEqual({ line, column, afterCR });
  });

  test('counts the same however text is split, including split CRLF and surrogate pairs', () => {
    const text  = 'ab\r\ncd\ré\n\n€x\r\r\ny😀\rz';
    const whole = new LineTally();

    whole.add(text);

    for (let cut = 0; cut <= text.length; cut++) {
      const tally = new LineTally();

      tally.add(text.slice(0, cut));
      tally.add(text.slice(cut));
      expect({
        line:    tally.line,
        column:  tally.column,
        afterCR: tally.afterCR
      }).toStrictEqual({
        line:    whole.line,
        column:  whole.column,
        afterCR: whole.afterCR
      });
    }
  });

  test('counts every short text as a walk of its characters does, split anywhere', () => {
    // A walk of the code units, by the rule: `\r` is a break; `\n` is one
    // unless it ends a CRLF pair; the low half of a surrogate pair is not a
    // column of its own; nor is one `U+FFFF` of those between two halves, of
    // which one is a mark (see `FlanText`), as counted once the low half comes.
    const walk = (text) => {
      let line    = 1;
      let column  = 1;
      let afterCR = false;
      let high    = false;

      for (let i = 0; i < text.length; i++) {
        const c = text[i];

        if (c === '\r') {
          line++;
          column = 1;
        } else if (c === '\n') {
          if (!afterCR) {
            line++;
            column = 1;
          }
        } else if (!(high && (c >= '\udc00') && (c <= '\udfff'))) {
          column++;
        }

        afterCR = (c === '\r');
        high    = ((c >= '\ud800') && (c <= '\udbff'))
          || (high && (c === '\uffff'));
      }

      return { line, column, afterCR };
    };

    const units = ['a', '\r', '\n', '\ud83d', '\ude00', '\uffff'];
    let   texts = [''];

    for (let length = 1; length <= 5; length++) {
      texts = texts.flatMap((t) => units.map((u) => t + u));

      for (const text of texts) {
        const want = walk(text);

        for (let cut = 0; cut <= text.length; cut++) {
          const tally = new LineTally();

          tally.add(text.slice(0, cut));
          tally.add(text.slice(cut));
          expect({
            line:    tally.line,
            column:  tally.column,
            afterCR: tally.afterCR
          }).toStrictEqual(want);
        }
      }
    }
  });

  test('`startingAt()` continues from an origin and `copy()` is independent', () => {
    const tally = LineTally.startingAt({ line: 3, column: 1, afterCR: true });

    tally.add('\nab');
    expect({
      line:    tally.line,
      column:  tally.column,
      afterCR: tally.afterCR
    }).toStrictEqual({ line: 3, column: 3, afterCR: false });

    const copy = tally.copy();

    copy.add('\r');
    expect(copy.line).toBe(4);
    expect(copy.afterCR).toBe(true);
    expect(tally.line).toBe(3);
    expect(tally.afterCR).toBe(false);
  });
});
