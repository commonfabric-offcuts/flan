import { FlanParser } from '@this/flan-parse';
import { ReservedWords } from '@this/text-syntax';

describe('the parser\'s reserved words', () => {
  test.each(ReservedWords.WORDS)('the parser throws for `%s` as a name', (word) => {
    expect(() => FlanParser.parseExpression(`fn (${word}) => 1`)).toThrow();
  });

  test.each(ReservedWords.WORDS)(
    'the parser reports no declaration where `%s` refers to a name',
    (word) => {
      const texts = [
        `[${word}]`, `(${word})`, `1 + ${word}`, `{ :${word} }`, `f(:${word})`,
        `breaker ${word}`, `block #ident("${word}") { break ${word} }`
      ];

      for (const text of texts) {
        let message = '';

        try {
          FlanParser.parseExpression(text);
        } catch (e) {
          message = /** @type {Error} */ (e).message;
        }

        expect(message).not.toContain('Cannot declare');
      }
    });

  test.each`
    text                                 | message
    ${'[unused]'}                        | ${'1:2: Cannot use `unused` as a name: it is a reserved word.'}
    ${'(unused)'}                        | ${'1:2: Cannot use `unused` as a name: it is a reserved word.'}
    ${'1 + unused'}                      | ${'1:5: Cannot use `unused` as a name: it is a reserved word.'}
    ${'1 + export'}                      | ${'1:5: Cannot use `export` as a name: it is a reserved word.'}
    ${'{ :if }'}                         | ${'1:4: Cannot use `if` as a name: it is a reserved word.'}
    ${'f(:if)'}                          | ${'1:4: Cannot use `if` as a name: it is a reserved word.'}
    ${'breaker if'}                      | ${'1:9: Cannot use `if` as a name: it is a reserved word.'}
    ${'block #ident("if") { break if }'} | ${'1:28: Cannot use `if` as a name: it is a reserved word.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => FlanParser.parseExpression(text)).toThrow(message);
  });
});
