/**
 * Tests what the option `onProblem` of a parse gives: every problem which the
 * checks of a whole text find.
 */

import { FlanSyntaxError } from '@this/error';

import { FlanParser } from '#x/FlanParser';

/**
 * Parses a program, or a module, going on past each problem.
 *
 * @param {string} text The text.
 * @param {boolean} [isModule] Whether it is a module's.
 * @returns {Array<string>} The messages of the problems.
 */
function problemsOf(text, isModule = false) {
  /** @type {Array<string>} */
  const result    = [];
  const onProblem = (/** @type {FlanSyntaxError} */ problem) => {
    expect(problem).toBeInstanceOf(FlanSyntaxError);
    result.push(problem.message);
  };

  const program = isModule
    ? FlanParser.parseModule(text, null, { onProblem })
    : FlanParser.parseProgram(text, null, { onProblem });

  expect(program.kind).toBe('program');

  return result;
}

describe('gives every problem which each check finds', () => {
  test.each([
    [
      'a loop\'s `break` or `continue` with no loop',
      'break\nif (a) { continue }\nwhile (b) { c(fn () { break 1 }) }',
      [
        '1:1: Cannot use `break` outside a loop.',
        '2:10: Cannot use `continue` outside a loop.',
        '3:23: Cannot use `break` here: no loop encloses it in this function.'
      ]
    ],
    [
      'an unreachable statement, the first of its block',
      'fn f() { return; a; { return; b; c }; d }\nf()\nthrow a; b; c',
      [
        '1:18: Unreachable statement: the statement before it cannot complete normally.',
        '1:31: Unreachable statement: the statement before it cannot complete normally.',
        '3:10: Unreachable statement: the statement before it cannot complete normally.'
      ]
    ],
    [
      'unreachable statements, in the order of the text',
      'try { throw 1; { throw 2; 3 }; 4 } finally { if (a) { throw 5; 6 } }',
      [
        '1:16: Unreachable statement: the statement before it cannot complete normally.',
        '1:27: Unreachable statement: the statement before it cannot complete normally.',
        '1:64: Unreachable statement: the statement before it cannot complete normally.'
      ]
    ],
    [
      'a `break` which may not have a value, once if the value is `void`',
      'while (a) { break void }\nblock k { break k (void) }\nwhile (b) { break c(void) }',
      [
        '1:13: Cannot `break` with a value out of a `while` whose value is not used.',
        '2:11: Cannot `break k` with a value out of `block k`, whose value is not used.',
        '3:13: Cannot `break` with a value out of a `while` whose value is not used.',
        '3:21: Cannot use an expression which produces `void` as an argument.'
      ]
    ],
    [
      'a `break` with no loop, once if the value is `void`',
      'break void\nwhile (a) { (fn () { break (void) })() }\nbreak a(void)',
      [
        '1:1: Cannot use `break` outside a loop.',
        '2:22: Cannot use `break` here: no loop encloses it in this function.',
        '3:1: Cannot use `break` outside a loop.',
        '3:9: Cannot use an expression which produces `void` as an argument.'
      ]
    ],
    [
      'a result which is not used',
      '{ => { => a }.b }\nif (a) { => b } else { => c }\nblock k { break k 1 }; 1',
      [
        '1:6: Cannot use a `=>` statement in a block whose value is not used.',
        '2:13: Cannot use a `=>` statement in an `if` whose value is not used.',
        '2:27: Cannot use a `=>` statement in an `if` whose value is not used.',
        '3:11: Cannot `break k` with a value out of `block k`, whose value is not used.'
      ]
    ],
    [
      '`void` where a value is required',
      'f(void, g(void))\nvoid + 1',
      [
        '1:3: Cannot use an expression which produces `void` as an argument.',
        '1:11: Cannot use an expression which produces `void` as an argument.',
        '2:1: Cannot use an expression which produces `void` as an operand.'
      ]
    ],
    [
      'a name in its own declaration',
      'const a = a + a\nlet b = fn () => b\nf(a, b)',
      [
        '1:11: Cannot use `a` in its own declaration.',
        '1:15: Cannot use `a` in its own declaration.',
        '2:18: Cannot use `b` in its own declaration.'
      ]
    ],
    [
      'a binding which is not used, or is and is marked',
      'import { Class,\n  Iota: I } from core:base\nconst a = 1\nunused const b = 1; b\nfn f(x) => 1',
      [
        '1:10: Unused import `Class`: use it, or remove it.',
        '2:9: Unused import `I`: use it, or remove it.',
        '3:1: Unused variable `a`: use it, or mark it `unused`.',
        '4:8: Cannot mark `b` unused: it is used.',
        '5:1: Unused function `f`: use it, or mark it `unused`.',
        '5:6: Unused argument `x`: use it, or mark it `unused`.'
      ]
    ]
  ])('%s', (label_unused, text, expected) => {
    expect(problemsOf(text)).toStrictEqual(expected);
  });
});

describe('gives the problems of classes', () => {
  /**
   * Makes the text of a class, used.
   *
   * @param {string} members Its members.
   * @returns {string} The text.
   */
  const classOf = (members) => `class C {\n${members}\n}\nnew C()`;

  test('of its methods\' names, each one', () => {
    expect(problemsOf(classOf(
      'public m() => 1\npublic m() => 2\npublic hash() => 1\n'
        + 'public "op nope"() => 1\nstatic public name() => 1\n'
        + 'static public name() => 2')))
      .toStrictEqual([
        '3:1: Cannot define method `m` twice.',
        '4:1: Cannot define method `hash`: every object has a method of that name.',
        '5:1: Cannot define method `"op nope"`: no operator a class may define for its objects calls it.',
        '6:8: Cannot define static method `name`: every class has a method of that name.',
        '7:8: Cannot define static method `name` twice.'
      ]);
  });

  test('of what its code uses, each one', () => {
    expect(problemsOf(classOf(
      'const a = 1\npublic m() { a = 2; a = 3 }\npublic n() { a = 4 }\n'
        + 'static public s() => [a, a]')))
      .toStrictEqual([
        '5:23: Cannot use instance variable `a` in the class\'s static code.',
        '5:26: Cannot use instance variable `a` in the class\'s static code.',
        '3:14: Cannot assign to instance variable `a` outside the constructor.',
        '3:21: Cannot assign to instance variable `a` outside the constructor.',
        '4:14: Cannot assign to instance variable `a` outside the constructor.'
      ]);
  });

  test('of what its constructors assign, the first of each', () => {
    expect(problemsOf(classOf(
      'const a\nconst b\nstatic const c\nstatic const d\n'
        + 'constructor() { f(a, b) }\npublic m() => [a, b]\n'
        + 'static public n() => [c, d]')))
      .toStrictEqual([
        '6:19: Cannot use instance variable `a` before it is assigned.',
        '4:1: Static variable `c` has no initializer, and no static block assigns it.'
      ]);
  });

  // The two variables aren't used, either, but there is one report for a place.
  test('of every class', () => {
    expect(problemsOf(
      'f(class { const a }, class { public m() => class { const b } })'))
      .toStrictEqual([
        '1:11: Instance variable `a` has no initializer, and no constructor assigns it.',
        '1:52: Instance variable `b` has no initializer, and no constructor assigns it.'
      ]);
  });

  test('of its text, and then no others of the class', () => {
    expect(problemsOf(`${classOf(
      'const a = x\nconst b = y\nconst c\nconstructor(x, y) { f(x, y) }\n'
        + 'public m() => [a, b, c]')}\nf(class { const a })`))
      .toStrictEqual([
        '2:11: Cannot use `x` in an instance variable\'s initializer: the constructor declares an argument of that name.',
        '3:11: Cannot use `y` in an instance variable\'s initializer: the constructor declares an argument of that name.',
        '9:11: Instance variable `a` has no initializer, and no constructor assigns it.'
      ]);
  });

  test('of its text, and those of the classes around it and in it', () => {
    expect(problemsOf(
      'class A {\n  class B {\n    const b\n    const a = b\n'
        + '    constructor(b) {}\n    public m() => class { const c }\n'
        + '    public n() => [a, b]\n    public n() => 1\n  }\n'
        + '  public m() => B\n  public m() => 1\n}\nnew A()'))
      .toStrictEqual([
        '4:15: Cannot use instance variable `b` in an initializer: only the constructor assigns it.',
        '11:3: Cannot define method `m` twice.',
        '6:27: Instance variable `c` has no initializer, and no constructor assigns it.'
      ]);
  });

  test('of its text, after a character which is not in the BMP', () => {
    expect(problemsOf('"\u{1f600}"; class A { const b; const a = b; constructor(b) {}; '
      + 'public m() => [a, b]; public m() => 1 }; A')).toStrictEqual([
      '1:35: Cannot use instance variable `b` in an initializer: only the constructor assigns it.'
    ]);
  });

  test('of the order of its members, and then the others of the class', () => {
    expect(problemsOf(classOf(
      'public m() => [a, b, h()]\nconst a = b\nconst b = 1\nfn h() => a\n'
        + 'public m() => 1')))
      .toStrictEqual([
        '2:16: Cannot use instance variable `a` before its declaration.',
        '2:19: Cannot use instance variable `b` before its declaration.',
        '2:22: Cannot use helper function `h` before its declaration: instance variable `b` is declared in between.',
        '3:11: Cannot use instance variable `b` before its declaration.',
        '6:1: Cannot define method `m` twice.'
      ]);
  });

  test('of a helper function which its own guard names, which is a use', () => {
    expect(problemsOf(classOf('fn b(x :: b) => x\nstatic fn c() :: c => 1')))
      .toStrictEqual([
        '2:11: Cannot use helper function `b` in a helper function\'s guard.',
        '3:18: Cannot use static helper function `c` in a static helper function\'s guard.'
      ]);
    expect(problemsOf(classOf('unused fn b(x :: b) => x'))).toStrictEqual([
      '2:18: Cannot use helper function `b` in a helper function\'s guard.',
      '2:8: Cannot mark `b` unused: it is used.'
    ]);
    // In its own code, it is not one.
    expect(problemsOf(classOf('fn b(x) => b(x)')))
      .toStrictEqual(['2:1: Unused helper function `b`: use it, or mark it `unused`.']);
  });

  test('of arguments marked `unused` which assign variables', () => {
    expect(problemsOf(classOf(
      'const a\nconst b\nconstructor(unused a, unused b) {}\n'
        + 'public m() => [a, b]')))
      .toStrictEqual([
        '4:20: Cannot mark `a` unused: it is used.',
        '4:30: Cannot mark `b` unused: it is used.'
      ]);
  });
});

test('gives the first which a parse throws, first', () => {
  const text = 'const a = 1\nf(void)\nbreak';

  expect(() => FlanParser.parseProgram(text))
    .toThrow(problemsOf(text)[0]);
  expect(problemsOf(text)).toHaveLength(3);
});

test('gives the problems of a module', () => {
  expect(problemsOf('export const a = 1\nconst b = 1\nbreak', true))
    .toStrictEqual([
      '3:1: Cannot use `break` outside a loop.',
      '2:1: Unused variable `b`: use it, or mark it `unused`.'
    ]);
});

test('gives none where the text cannot be parsed, which is thrown', () => {
  let count = 0;

  expect(() => FlanParser.parseProgram('break; )', null,
    { onProblem: () => { count++; } })).toThrow(FlanSyntaxError);
  expect(count).toBe(0);
});
