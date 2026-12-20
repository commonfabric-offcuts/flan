import { SignatureText } from 'flan-tester/reference/SignatureText.js';
import { ReferenceFixture } from 'flan-tester/test/ReferenceFixture.js';

const { argOf, functionOf } = ReferenceFixture;

/**
 * Writes the signature of a function.
 *
 * @param {Array<object>} args Its arguments.
 * @param {object} [fields] Its other fields which differ.
 * @returns {string} The signature.
 */
function signatureOf(args, fields = {}) {
  return SignatureText.signatureOf(functionOf('f', { args, ...fields }))
    .join('\n');
}

describe('signatureOf()', () => {
  test('has each kind of argument', () => {
    expect(signatureOf([
      argOf('a'), argOf(null, 'required', 'Int'), argOf('b', 'opt'),
      argOf('c', 'rest', 'Array')
    ])).toBe('f(a, - :: Int, b?, ...c :: Array) :: Int');
  });

  test('has each kind of keyword argument', () => {
    expect(signatureOf([
      argOf('a', 'keyword', 'Int', 'k'),
      argOf('b', 'optKeyword', 'Int | @none', 'b'),
      argOf('c', 'optKeyword', null, 'c'),
      argOf('d', 'keywordRest')
    ])).toBe('f(k: a :: Int, b: b :: ?Int | @none, c: c?, ...: d) :: Int');
  });

  test('has the result as it is guarded', () => {
    expect(signatureOf([], { resultType: null })).toBe('f()');
    expect(signatureOf([], { resultType: 'void' })).toBe('f() :: void');
    expect(signatureOf([], { resultIsOptional: true })).toBe('f() :: ?Int');
  });

  test('has an argument on each line where it does not fit on one', () => {
    // On one line, it is `f(<name>) :: Int`, of 10 characters more.
    expect(signatureOf([argOf('a'.repeat(70))]))
      .toBe(`f(${'a'.repeat(70)}) :: Int`);
    expect(signatureOf([argOf('a'.repeat(70)), argOf('b')]))
      .toBe(`f(\n  ${'a'.repeat(70)},\n  b\n) :: Int`);
  });

  test('has the name given for it', () => {
    expect(SignatureText.signatureOf(functionOf('f'), '.f'))
      .toStrictEqual(['.f() :: Int']);
  });
});

test('briefArgsOf() has the arguments with no types', () => {
  expect(SignatureText.briefArgsOf(functionOf('f', {
    args: [
      argOf('a', 'required', 'Int'),
      argOf('b', 'rest', 'Array'),
      argOf('c', 'keyword', 'Int', 'c'),
      argOf('d', 'optKeyword', 'Int', 'd'),
      argOf('e', 'optKeyword', 'Int', 'k')
    ]
  }))).toBe('(a, ...b, :c, :d?, k: e?)');
});
