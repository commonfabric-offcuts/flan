import { FlanParser } from '@this/flan-parse';

/**
 * Parses an expression.
 *
 * @param {string} text Its text.
 */
const parse = (text) => {
  FlanParser.parseBlock(`f(${text})`);
};

// The rows of these tables are in the Rust's tests too.
describe('the order of the members of a class', () => {
  test.each`
    text
    ${'class { const x = 1; public m() => x }'}
    ${'class { const x; constructor(x) {}; public m() => x }'}
    ${'class { static const k; static { k = 1 }; public m() => class.k }'}
    ${'class { public m() => h(); constructor() { h() }; public n() => 1; fn h() => 2 }'}
    ${'class { public m() => [D, class.h(), class.E]; class D {}; static fn h() => 2; static class E {} }'}
    ${'class { fn h() => 1; const x = 1; public m() => [h(), x] }'}
    ${'class { public m() => this.n(); const x = 1; public n() => x }'}
    ${'class { public m() => class.n(); static const k = 1; static public n() => k }'}
    ${'class { public m() => class.k; static const k = 1; static public "get k"() => k }'}
    ${'class { public m(x) => x; public n() { const x = 1; => x }; const x = 1; public o() => x }'}
    ${'class { public m() => class { const x = 1; public n() => x }; const x = 1; public o() => x }'}
    ${'class C { public m() => fn (C) => C.k; static const k = 1; static public n() => k }'}
    ${'class { static const k = 1; const x = class.k; public m() => x }'}
  `('allows $text', ({ text }) => {
    expect(() => { parse(text); }).not.toThrow();
  });

  test.each`
    text                                                                    | column | message
    ${'class { public m() => x; const x = 1 }'}                             | ${23}  | ${'Cannot use instance variable `x` before its declaration.'}
    ${'class { public m() { x = 1 }; let x = 0 }'}                          | ${22}  | ${'Cannot assign instance variable `x` before its declaration.'}
    ${'class { public m() { x += 1 }; let x = 0 }'}                         | ${22}  | ${'Cannot assign instance variable `x` before its declaration.'}
    ${'class { constructor(x) {}; const x }'}                               | ${21}  | ${'Cannot assign instance variable `x` before its declaration.'}
    ${'class { constructor() { x = 1 }; const x }'}                         | ${25}  | ${'Cannot assign instance variable `x` before its declaration.'}
    ${'class { const y = x; const x = 1 }'}                                 | ${19}  | ${'Cannot use instance variable `x` before its declaration.'}
    ${'class { const y :: x = 1; const x = Int }'}                          | ${20}  | ${'Cannot use instance variable `x` before its declaration.'}
    ${'class { static { k = 1 }; static const k }'}                         | ${18}  | ${'Cannot assign static variable `k` before its declaration.'}
    ${'class { static public m(x :: k) => x; static const k = Int }'}       | ${30}  | ${'Cannot use static variable `k` before its declaration.'}
    ${'class { public m() => class.k; static const k = 1 }'}                | ${23}  | ${'Cannot use static variable `k` before its declaration.'}
    ${'class C { public m() => C.k; static const k = 1 }'}                  | ${25}  | ${'Cannot use static variable `k` before its declaration.'}
    ${'class C { class D { public m() => C.k }; static const k = 1 }'}      | ${35}  | ${'Cannot use static variable `k` before its declaration.'}
    ${'class { class D { public m() => fn () => x }; const x = 1 }'}        | ${42}  | ${'Cannot use instance variable `x` before its declaration.'}
    ${'class { public m() => h(); const x = 1; fn h() => x }'}              | ${23}  | ${'Cannot use helper function `h` before its declaration: instance variable `x` is declared in between.'}
    ${'class { public m() => D; static const k = 1; class D {} }'}          | ${23}  | ${'Cannot use member class `D` before its declaration: static variable `k` is declared in between.'}
    ${'class { public m() => class.h(1); const x = 1; static fn h(-) => 1 }'} | ${23} | ${'Cannot use static helper function `h` before its declaration: instance variable `x` is declared in between.'}
    ${'class { public m() => class { public n() => x }; public n() => x; const x = 1 }'} | ${45} | ${'Cannot use instance variable `x` before its declaration.'}
    ${'class { public m() => k; static const k = 1 }'}                      | ${23}  | ${'Cannot use static variable `k` outside the class\'s static code.'}
  `('throws for $text', ({ text, column, message }) => {
    expect(() => { parse(text); }).toThrow(`1:${column + 2}: ${message}`);
  });

  test('takes time in proportion to how many members there are', () => {
    const names = Array.from({ length: 20000 }, (v_unused, i) => `x${i}`);
    const text  = `class {
      ${names.map((name) => `const ${name} = 1`).join('\n')}
      public m() => [${names.join(', ')}]
      ${names.map((name) => `fn f${name}() => ${name}`).join('\n')}
      public n() => [${names.map((name) => `f${name}()`).join(', ')}]
      unused const last = 1
    }`;

    expect(() => { parse(text); }).not.toThrow();
  });
});
