import { FlanParser } from '@this/flan-parse';

/**
 * Gets the text of the span of each call in a program's AST which is a piece of
 * an array or record literal: one which makes an array or a record, or one
 * which joins those so far.
 *
 * @param {string} source The program, an expression.
 * @returns {Array<string>} The texts, each after the method's name.
 */
const pieceTexts = (source) => {
  const names  = new Set(['array', 'record', 'emptyArray', 'concat', 'overlay']);
  const chars  = [...source];
  const result = [];

  const visit = (/** @type {*} */ value) => {
    switch (value.typeName) {
      case 'array': {
        for (let i = 0; i < value.length; i++) {
          const element = value.getElseNull(i);

          if (element !== null) {
            visit(element);
          }
        }

        break;
      }

      case 'pickle': {
        const name = value.payload.getElseNull?.('message')
          ?.payload.getElseNull('name')?.string;

        if (names.has(name)) {
          const span  = value.payload.getElseNull('span');
          const start = Number(span.getElseNull('start').value);
          const end   = start + Number(span.getElseNull('length').value);

          // A span counts code points.
          result.push(`${name}: ${chars.slice(start, end).join('')}`);
        }

        visit(value.payload);
        break;
      }

      case 'record': {
        for (const member of value.values()) {
          visit(member);
        }

        break;
      }

      // no default
    }
  };

  visit(FlanParser.parseExpression(source));

  return result;
};

describe('the spans of a literal\'s pieces', () => {
  test.each`
    label                                | value
    ${'a name'}                          | ${'n'}
    ${'a name which goes on'}            | ${'n.x + 1'}
    ${'an operator after a literal'}     | ${'1 + 2'}
    ${'a sign'}                          | ${'-1 + 2'}
    ${'a character of two code units'}   | ${'"😀" + n'}
    ${'a `void` test of a literal'}      | ${'1?'}
    ${'a getter of a literal'}           | ${'"x".length'}
    ${'a conversion of a literal'}       | ${'1 as String'}
    ${'a condition'}                     | ${'true ? 1 : n'}
    ${'an operator after an array'}      | ${'[1] + n'}
    ${'a method of a record'}            | ${'{ a: 1 }.map(n)'}
    ${'a getter of a pickle'}            | ${'#a@1 {}.tag'}
    ${'a getter of a digits form'}       | ${'#0x[00].length'}
    ${'an expression in parentheses'}    | ${'(n + 1)'}
    ${'an operator after parentheses'}   | ${'(n) + 1'}
    ${'a value over lines'}              | ${'1\n  + 2'}
    ${'a value with a comment in it'}    | ${'[1] /* c */ .length'}
  `('ends an item where its value does: $label', ({ value }) => {
    for (const after of ['', ' ', ' /* c */ ', ' // c\n']) {
      expect(pieceTexts(`[n, hole, ${value}${after}, hole]`))
        .toContain(`array: ${value}`);
      expect(pieceTexts(`[...n, m, ${value}${after}]`))
        .toContain(`array: m, ${value}`);
      expect(pieceTexts(`{ ...n, a: ${value}${after}, ...n }`))
        .toContain(`record: a: ${value}`);
      expect(pieceTexts(`{ ...n, (m): ${value}${after}}`))
        .toContain(`record: (m): ${value}`);
    }
  });

  test('ends each call of a chain where its last piece does', () => {
    expect(pieceTexts('[n, hole * n + 1, 2 + 3 /* c */ , 4: n]'))
      .toStrictEqual([
        'concat: n, hole * n + 1, 2 + 3', 'array: n',
        'emptyArray: hole * n + 1', 'array: 2 + 3'
      ]);
    expect(pieceTexts('{ ...{ n: 1 }, a: 1 + 2 /* c */ , b: delete }'))
      .toStrictEqual([
        'overlay: ...{ n: 1 }, a: 1 + 2', 'record: a: 1 + 2'
      ]);
  });

  test.each`
    payload                      | text
    ${'(1)'}                     | ${'1'}
    ${'( [1, 2] )'}              | ${'[1, 2]'}
    ${'(( /* c */ 1 /* d */ ))'} | ${'1'}
    ${'(x)'}                     | ${'x'}
    ${'( 1 + 2 )'}               | ${'1 + 2'}
    ${' [1, 2]'}                 | ${'[1, 2]'}
    ${' { a: (x) }'}             | ${'{ a: (x) }'}
  `('gives the payload `$payload` of a computed tag its own text', ({ payload, text }) => {
    const source = `#(@T@1)${payload}`;
    const node   = /** @type {*} */ (FlanParser.parseExpression(source));
    const span   = node.message.payload.getElseNull('args')
      .getElseNull(1).payload.getElseNull('span');
    const start  = Number(span.getElseNull('start').value);
    const length = Number(span.getElseNull('length').value);

    expect(source.slice(start, start + length)).toBe(text);
  });

  test('ends one after an indexed entry\'s value', () => {
    const source = '[n, 0: 1 + 2 /* c */ , (n): ?1.x /* c */ , 2: hole]';
    const node   = /** @type {*} */ (FlanParser.parseExpression(source));
    const texts  = [];

    for (let call = node; call?.span; call = call.target) {
      texts.push(source.slice(
        call.span.start, call.span.start + call.span.length));
    }

    expect(texts).toStrictEqual([
      source, '[n, 0: 1 + 2 /* c */ , (n): ?1.x'.slice(1), 'n, 0: 1 + 2', 'n'
    ]);
  });
});
