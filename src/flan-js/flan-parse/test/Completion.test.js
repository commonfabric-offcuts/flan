import { FabricBoolean } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { Block, Completion, Literal, Throw } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

/**
 * Parses statements, as those of a block named `outer` in a function's body,
 * and makes the analysis of the whole.
 *
 * @param {string} text The statements.
 * @returns {{ completion: Completion, statements: Array<*> }} The analysis, and
 *   the statements' nodes.
 */
function parse(text) {
  const root = /** @type {*} */ (FlanParser.parseExpression(
    `fn (a) { if (a) { return }; block outer { ${text} } }`));

  return {
    completion: new Completion(root),
    statements: root.expr.result.statements[1].statements
  };
}

describe('canComplete()', () => {
  test.each`
    text                                                  | expected
    ${'a'}                                                | ${true}
    ${'return'}                                           | ${false}
    ${'return 1'}                                         | ${false}
    ${'return ?a'}                                        | ${false}
    ${'throw a'}                                          | ${false}
    ${'break outer'}                                      | ${false}
    ${'a(throw a)'}                                       | ${true}
    ${'a(return)'}                                        | ${true}
    ${'if (a) { return }'}                                | ${true}
    ${'if (true) { return }'}                             | ${true}
    ${'if (a) { return } else { 1 }'}                     | ${true}
    ${'if (a) { return } else { throw a }'}               | ${false}
    ${'if (a) { return } else if (a) { return }'}         | ${true}
    ${'if (throw a) { 1 }'}                               | ${true}
    ${'{ 1; return }'}                                    | ${false}
    ${'{ 1 }'}                                            | ${true}
    ${'block k { return }'}                               | ${false}
    ${'block k { break k }'}                              | ${true}
    ${'block k { if (a) { break k }; return }'}           | ${true}
    ${'block k { break outer }'}                          | ${false}
    ${'block k { block k2 { break k } }'}                 | ${true}
    ${'block k { block k2 { if (a) { break k } }; return }'} | ${true}
    ${'block k { fn () { break k }; return }'}            | ${true}
    ${'block k { a(breaker k); return }'}                 | ${true}
    ${'block k { a(if (a) { break k }); return }'}        | ${true}
    ${'while (a) { return }'}                             | ${true}
    ${'while (1 == 1) { return }'}                        | ${true}
    ${'while (false) { 1 }'}                              | ${true}
    ${'while (true) { 1 }'}                               | ${false}
    ${'while (true) { return }'}                          | ${false}
    ${'while (true) { continue }'}                        | ${false}
    ${'while (true) { if (a) { break } }'}                | ${true}
    ${'while (true) { while (true) { break } }'}          | ${false}
    ${'while (true) { while (a) { 1 } }'}                 | ${false}
    ${'while (true) { break outer }'}                     | ${false}
    ${'block k { while (true) { break k } }'}             | ${true}
    ${'try { return } catch { 1 }'}                       | ${true}
    ${'try { 1 } catch { return }'}                       | ${true}
    ${'try { return } catch { throw a }'}                 | ${false}
    ${'try { return } finally { 1 }'}                     | ${false}
    ${'try { 1 } finally { return }'}                     | ${false}
    ${'try { 1 } catch { 1 } finally { throw a }'}        | ${false}
    ${'block k { try { break k } finally { 1 } }'}        | ${true}
    ${'block k { try { break k } finally { throw a } }'}  | ${false}
    ${'block k { try { 1 } finally { break k } }'}        | ${true}
    ${'while (true) { try { break } finally { continue } }'} | ${false}
    ${'block k { try { a(breaker k) } finally { throw a } }'} | ${true}
    ${'block k { try { fn () { break k } } finally { throw a } }'} | ${true}
    ${'block k { try { try { break k } finally { 1 } } finally { throw a } }'} | ${false}
    ${'block k { try { 1 } catch { break k } finally { throw a } }'} | ${false}
    ${'fn () { return }'}                                 | ${true}
    ${'block k { fn (#ident("break k")) { break k }; return }'} | ${false}
    ${'{ const #ident("break outer") = a; break outer }'} | ${true}
    ${'{ fn (unused #ident("break outer")) => 1; break outer }'} | ${false}
    ${'{ fn #ident("break outer")() => 1; break outer }'} | ${true}
    ${'{ (fn #ident("break outer")() => 1)(); break outer }'} | ${false}
    ${'{ a(fn (x :: #ident("break outer")) => x); break outer }'} | ${false}
    ${'{ class #ident("break outer") {}; break outer }'} | ${true}
    ${'{ class { unused const #ident("break outer") = 1 }; break outer }'} | ${false}
    ${'block k { if (a) { break k }; unused const #ident("break k") = 1; return }'} | ${true}
    ${'block k { const #ident("break k") = 1; a(breaker k); return }'} | ${false}
    ${'block k { unused const #ident("break k") = 1; block k { break k }; return }'} | ${false}
    ${'while (true) { fn (unused #ident("break break")) => 1; break }'} | ${true}
    ${'block k { a(fn (unused #ident("break k") :: #ident("break k")) => 1); return }'} | ${true}
    ${'block k { a(fn #ident("break k")() { break k }); return }'} | ${false}
    ${'block k { if ({ break k }) { 1 }; return }'} | ${true}
    ${'try { return } catch (#ident("break outer")) { break outer }'} | ${true}
    ${'try { return } catch (unused #ident("break k")) { break outer }'} | ${false}
    ${'block k { fn () { fn (unused #ident("break k")) => 1; break k }; return }'} | ${true}
    ${'block k { try { class extends (break k) {} } finally { throw a } }'} | ${false}
    ${'block k { try { class extends (breaker k) {} } finally { throw a } }'} | ${true}
    ${'block k { try { class { static { break k } } } finally { throw a } }'} | ${true}
    ${'block k { try { final class { static { break k } } } finally { throw a } }'} | ${false}
    ${'block k { try { final class { unused static const b = (break k) } } finally { throw a } }'} | ${false}
    ${'block k { try { final class { static fn b() { break k }; static { b() } } } finally { throw a } }'} | ${true}
    ${'block k { try { final class { static public b() { break k } } } finally { throw a } }'} | ${true}
    ${'block k { try { final class { constructor() { break k } } } finally { throw a } }'} | ${true}
    ${'block k { try { final class { unused static class B extends (break k) {} } } finally { throw a } }'} | ${false}
    ${'block k { try { final class { unused static class B { static { break k } } } } finally { throw a } }'} | ${true}
    ${'block k { class extends (break k) {}; return }'} | ${true}
    ${'block k { final class { static { break k } }; return }'} | ${true}
  `('returns $expected for: $text', ({ text, expected }) => {
    const { completion, statements } = parse(text);

    expect(statements).toHaveLength(1);
    expect(completion.canComplete(statements[0])).toBe(expected);
  });

  test('returns `true` for a call on a name which no block binds', () => {
    const { completion, statements } =
      parse('a; #ident("break other").break()');

    expect(completion.canComplete(statements[1])).toBe(true);
  });
});

describe('canEscapeTo()', () => {
  test.each`
    text                                        | expected
    ${'a'}                                      | ${false}
    ${'return'}                                 | ${true}
    ${'a(return)'}                              | ${true}
    ${'break outer'}                            | ${false}
    ${'if (a) { while (a) { return } }'}        | ${true}
    ${'fn () { return }'}                       | ${false}
    ${'class { constructor() { return } }'}     | ${false}
    ${'try { return } finally { 1 }'}           | ${true}
    ${'try { return } finally { throw a }'}     | ${false}
    ${'try { 1 } finally { return }'}           | ${true}
    ${'while (a) { if ({ return }) { 1 } }'}    | ${true}
    ${'fn () { #ident("break return").break() }'} | ${true}
    ${'{ fn (unused #ident("break return")) => 1; return }'} | ${true}
    ${'{ const #ident("break return") = 1; return }'} | ${false}
    ${'fn (#ident("break return")) { #ident("break return").break() }'} | ${false}
    ${'fn (x) { a(x, fn () { #ident("break return").break() }) }'} | ${true}
  `('returns $expected of the breaker of `return` for: $text',
    ({ text, expected }) => {
      const { completion, statements } = parse(text);

      expect(completion.canEscapeTo(statements[0], 'break return'))
        .toBe(expected);
    });
});

describe('allUnreachable()', () => {
  test('returns nothing where there is none', () => {
    expect(parse('if (a) { return }; 1').completion.allUnreachable())
      .toStrictEqual([]);
  });

  // The parser has a syntax error for one, so a tree which has one comes only
  // from its parts.
  test('returns the first of each block, in the order of the text', () => {
    const at    = (start) => ({ start, length: 1 });
    const lit   = (start) => Literal.of(FabricBoolean.TRUE, at(start));
    const stop  = (start) => Throw.of(lit(start), null, at(start));
    const first = lit(3);
    const inner = Block.of([stop(2), first, lit(4)], null, at(1));

    const outer = Block.of([inner, lit(5)], lit(6), at(0));

    expect(new Completion(outer).allUnreachable()).toStrictEqual([
      { statement: first, before: inner.statements[0], isExpression: true },
      { statement: outer.statements[1], before: inner, isExpression: true }
    ]);

    const before = stop(1);

    expect(new Completion(Block.of([before], first, at(0))).allUnreachable())
      .toStrictEqual([{ statement: first, before, isExpression: false }]);
    expect(new Completion(Block.of([stop(1)], null, at(0))).allUnreachable())
      .toStrictEqual([]);
  });

  test.each`
    text                                   | column
    ${'return; a'}                         | ${9}
    ${'return; unused const b = 1'}        | ${16}
    ${'return; fn b() => 1; b()'}          | ${9}
    ${'let b = 1; return; b = 2'}          | ${20}
    ${'return; => ?a'}                     | ${13}
    ${'a; { a; return a; a.b }'}           | ${19}
    ${'while (true) { a }; a'}             | ${21}
    ${'a(fn () { return; a }); return; a'} | ${19}
  `('the parser reports it: $text', ({ text, column }) => {
    expect(() => FlanParser.parseExpression(`fn () {\n${text} }`))
      .toThrow(`2:${column}: Unreachable statement: the statement before it `
        + 'cannot complete normally.');
  });

  test.each`
    text                                   | form
    ${'return\n2'}                         | ${'return'}
    ${'return // x\n2'}                    | ${'return'}
    ${'return /* x\n*/\n2'}                | ${'return'}
    ${'while (a) { break\n2 }'}            | ${'break'}
    ${'block k { break k\n2 }'}            | ${'break k'}
    ${'block #ident("a b") { break #ident("a b")\n2 }'} | ${'break #ident("a b")'}
  `('the parser\'s message gives where the value goes: $text', ({ text, form }) => {
    expect(() => FlanParser.parseExpression(`fn (a) { ${text} }`))
      .toThrow(`Unreachable statement: a value for the \`${form}\` before it `
        + `must begin on the same line as that \`${form}\`.`);
  });

  test.each([
    'return;\n2', 'return /* x\n*/; 2', 'return 1\n2', '(return)\n2',
    'throw a\n2', 'return\na = 1', 'return\nconst b = 2; b',
    'return\nfn b() => 2', 'return\n=> 2', 'while (a) { continue\n2 }',
    'block k { #ident("break k").break()\n2 }'
  ])('the parser\'s message does not mention a value: %s', (text) => {
    expect(() => FlanParser.parseExpression(`fn (z) { let a = z; ${text} }`))
      .toThrow('Unreachable statement: the statement before it cannot complete '
        + 'normally.');
  });

  test('the parser reports it at the top level of a module', () => {
    expect(() => FlanParser.parseModule('throw #a@1(1)\nexport const x = 1'))
      .toThrow('2:8: Unreachable statement: ');
  });
});

test('needs a node', () => {
  expect(() => new Completion(/** @type {*} */ (5))).toThrow(FlanArgError);
});
