import { FlanArgError, FlanSyntaxError } from '@this/error';
import { PlainVoids } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

const parse = (text) => FlanParser.parseExpression(text);

describe('a `void` where a value is required', () => {
  test.each`
    text                                | column | use
    ${'1 + void'}                       | ${5}   | ${'an operand'}
    ${'-(void)'}                        | ${3}   | ${'an operand'}
    ${'f(void, void)'}                  | ${3}   | ${'an argument'}
    ${'f(g(void), void)'}               | ${5}   | ${'an argument'}
    ${'f(?1, void)'}                    | ${7}   | ${'an argument'}
    ${'new C(void)'}                    | ${7}   | ${'an argument'}
    ${'f(k: void)'}                     | ${6}   | ${'a keyword argument'}
    ${'f(k: ?1, j: void)'}              | ${13}  | ${'a keyword argument'}
    ${'x[void]'}                        | ${3}   | ${'a bracket key'}
    ${'x[1..void]'}                     | ${6}   | ${'a slice bound'}
    ${'(void).a'}                       | ${2}   | ${'the receiver of a getter call'}
    ${'(void)(?1)'}                     | ${2}   | ${'the receiver of a call'}
    ${'(void)(*x)'}                     | ${2}   | ${'the receiver of an applied message'}
    ${'new (void)()'}                   | ${6}   | ${'the class of a `new`'}
    ${'f(*void)'}                       | ${4}   | ${'a message to apply'}
    ${'x && void'}                      | ${6}   | ${'a test'}
    ${'void ? 1 : 2'}                   | ${1}   | ${'a test'}
    ${'(void) :: Int'}                  | ${2}   | ${'the value which a guard checks'}
    ${'throw void'}                     | ${7}   | ${'the problem of a `throw`'}
    ${'class extends (void) {}'}        | ${16}  | ${'a class\'s superclass'}
    ${'fn () { unused const a = void }'} | ${26} | ${'the value of a variable'}
    ${'fn () => void'}                  | ${10}  | ${'the result of this function; to give none, write `=> ?void`'}
    ${'fn () { => void }'}              | ${12}  | ${'the result of this block; to give none, write `=> ?void`'}
    ${'fn () { return void }'}          | ${16}  | ${'the value of a `return`; to give none, write `return`'}
    ${'class { constructor() => void }'} | ${26} | ${'the result of this constructor; to give none, write `=> ?void`'}
    ${'class { constructor() { => void } }'} | ${28} | ${'the result of this block; to give none, write `=> ?void`'}
    ${'x.break(void)'}                  | ${9}   | ${'an argument'}
    ${'(void)(*#.m(?1))'}               | ${2}   | ${'the receiver of an applied message'}
    ${'`${f(void)}`'}                   | ${6}   | ${'an argument'}
  `('is a syntax error: $text', ({ text, column, use }) => {
    expect(() => parse(text)).toThrow(FlanSyntaxError);
    expect(() => parse(text)).toThrow(
      `1:${column}: Cannot use an expression which produces \`void\` as ${use}.`);
  });
});

describe('a `void` which is allowed', () => {
  test.each([
    'void', '(void)', 'void?', 'void ?? 1', '1 ?? void', 'f(?void)',
    'f(k: ?void)', '[?void]', 'x ? void : 1', 'f(x ? void : 1)',
    'void :: ?Int', 'fn () => ?void', 'fn () :: ?Int => void',
    'fn () { => ?void }', 'fn () { return ?void }', 'fn () { return }',
    'fn () { unused const ?a = void }', 'fn () { void; 1 }', '`${void}`',
    '`${?void}`', '`${1, minWidth: void}`', '`${1, (x): void, k: void}`'
  ])('is no error: %s', (text) => {
    expect(() => parse(text)).not.toThrow();
  });
});

test('needs a node', () => {
  expect(() => PlainVoids.firstOf(/** @type {*} */ (5)))
    .toThrow(FlanArgError);
});
