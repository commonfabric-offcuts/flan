import { HighlightedCode } from 'flan-tester/site/HighlightedCode.js';
import { TypeNotation } from 'flan-tester/site/TypeNotation.js';

describe('.standIn', () => {
  test.each`
    text                                    | expected
    ${'.keys() :: [...Int]'}                | ${'x.keys() |  [...Int]'}
    ${'f(a :: ?Int | @none, b?) :: void'}   | ${'f(a |   Int | @none, b ) |  void'}
    ${'."op :<=>:"(b) :: ?@"<" | @">"'}     | ${'x."op :<=>:"(b) |   @"<" | @">"'}
    ${'type A = #b@1 { c :: ?[...(D|E)] }'} | ${'let  A = #b@1 { c :   [...(D|E)] }'}
    ${'type A = { b :: [...{ c :: D }] }'}  | ${'let  A = { b :  [...{ c :  D }] }'}
    ${'type A =\n  B\n  | C\n\ntype D = E'} | ${'let  A =   B   | C\n\nlet  D = E'}
  `('is Flan for `$text`', ({ text, expected }) => {
    expect(new TypeNotation(text).standIn).toBe(expected);
  });
});

describe('restore()', () => {
  test('gives the text the kinds of its stand-in', () => {
    const notation = new TypeNotation('.a(b :: ?Int)');
    const standIn  = 'x.a(b |   Int)';

    expect(notation.standIn).toBe(standIn);

    // Everything has a kind here, so that what was replaced must lose it.
    const restored = notation.restore(
      new HighlightedCode(standIn, new Array(standIn.length).fill('type')));

    expect(restored.lines).toStrictEqual([[
      { text: '.a(b ', kind: 'type' },
      { text: '::', kind: null },
      { text: ' ', kind: 'type' },
      { text: '?', kind: null },
      { text: 'Int)', kind: 'type' }
    ]]);
  });

  test('makes the word `type` a keyword', () => {
    const notation = new TypeNotation('type A = B');
    const restored = notation.restore(HighlightedCode.plain(notation.standIn));

    expect(restored.lines).toStrictEqual([
      [{ text: 'type', kind: 'keyword' }, { text: ' A = B', kind: null }]
    ]);
  });
});
