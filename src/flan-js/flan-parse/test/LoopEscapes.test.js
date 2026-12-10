import { FlanSyntaxError } from '@this/error';
import { FlanParser } from '@this/flan-parse';

describe('an unnamed `break` or `continue`', () => {
  test.each`
    text                                                    | message
    ${'while (c) { (fn () { break })() }'}                  | ${'Cannot use `break` here: no loop encloses it in this function.'}
    ${'while (c) { (fn () { continue })() }'}               | ${'Cannot use `continue` here: no loop encloses it in this function.'}
    ${'while (c) { xs.forEach(fn (i, v) { break v }) }'}    | ${'Cannot use `break` here: no loop encloses it in this function.'}
    ${'while (c) { (fn () => fn () { break })() }'}         | ${'Cannot use `break` here: no loop encloses it in this function.'}
    ${'(fn () { break })()'}                                | ${'Cannot use `break` outside a loop.'}
    ${'(fn () { continue })()'}                             | ${'Cannot use `continue` outside a loop.'}
  `('is refused out of its function: $text', ({ text, message }) => {
    expect(() => FlanParser.parseExpression(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseExpression(text)).toThrow(message);
  });

  test.each([
    'while (c) { (fn () { while (d) { break } })() }',
    '(fn () { while (d) { continue } })()',
    'while (c) { (fn () { while (d) {}; 1 })(); break }',
    'block out { while (c) { (fn () { break out => ?void })() } }'
  ])('is accepted for a loop in its own function: %s', (text) => {
    expect(() => FlanParser.parseExpression(text)).not.toThrow();
  });
});
