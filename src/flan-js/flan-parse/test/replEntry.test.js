/**
 * Tests for `FlanParser.parseReplEntry()`: REPL entry parsing rules, implicit
 * top-level `let` declarations on assignment, redeclaration rules against
 * prior session bindings, and top-level unused-binding exemptions.
 */

import { FlanSyntaxError } from '@this/error';
import { Block, Import, VarDef, VarSet } from '@this/flan-ast';

import { FlanParser } from '#x/FlanParser';

describe('FlanParser.parseReplEntry()', () => {
  test('parses a single expression as the body, and a `=>` block as a block', () => {
    const expr = FlanParser.parseReplEntry('1 + 2');

    expect(expr.program.body.kind).toBe('call');
    expect(expr.implicitLets.size).toBe(0);

    const blk = FlanParser.parseReplEntry('const a = 1\n=> a + 2');

    expect(blk.program.body).toBeInstanceOf(Block);
    expect(/** @type {Block} */ (blk.program.body).result).not.toBeNull();
  });

  test('exempts top-level definitions and imports from unused checks', () => {
    expect(() => FlanParser.parseReplEntry('const a = 1')).not.toThrow();
    expect(() => FlanParser.parseReplEntry('let b = 2')).not.toThrow();
    expect(() => FlanParser.parseReplEntry('fn f(x) => x + 1')).not.toThrow();
    expect(() => FlanParser.parseReplEntry('class C {}')).not.toThrow();
    expect(() => FlanParser.parseReplEntry(
      'import { json } from core:dataFormats')).not.toThrow();
    expect(() => FlanParser.parseReplEntry(
      'import df from core:dataFormats')).not.toThrow();
  });

  test('still enforces unused checks inside functions, classes, and nested blocks', () => {
    expect(() => FlanParser.parseReplEntry('fn f(x) => 1'))
      .toThrow(/Unused argument `x`/);
    expect(() => FlanParser.parseReplEntry('{ const a = 1; => 2 }'))
      .toThrow(/Unused variable `a`/);
    expect(() => FlanParser.parseReplEntry('unused const a = 1; => a'))
      .toThrow(/Cannot mark `a` unused: it is used\./);
  });

  test('implicitly declares an undeclared top-level assignment as `let`', () => {
    const { program, implicitLets } = FlanParser.parseReplEntry('x = 42');
    const block = /** @type {Block} */ (program.body);

    expect(block.vars).toHaveLength(1);
    expect(block.vars[0]).toBeInstanceOf(VarDef);
    expect(block.vars[0].name).toBe('x');
    expect(block.vars[0].mutable).toBe(true);
    expect(block.vars[0].opt).toBe(false);
    expect(block.result).toBeNull();
    expect([...implicitLets]).toEqual(['x']);
  });

  test('treats a second assignment in the same entry as `VarSet`', () => {
    const { program, implicitLets } = FlanParser.parseReplEntry('x = 1; x = 2');
    const block = /** @type {Block} */ (program.body);

    expect(block.vars).toHaveLength(1);
    expect(block.statements).toHaveLength(1);
    expect(block.statements[0]).toBeInstanceOf(VarSet);
    expect([...implicitLets]).toEqual(['x']);
  });

  test('rejects implicit assignment inside nested blocks and functions', () => {
    expect(() => FlanParser.parseReplEntry('{ x = 1 }'))
      .toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseReplEntry('fn f() { x = 1 }'))
      .toThrow(FlanSyntaxError);
  });

  test('rejects compound assignment and `= ?` on an undeclared name', () => {
    expect(() => FlanParser.parseReplEntry('x += 1'))
      .toThrow(/Cannot assign to undeclared variable `x`\./);
    expect(() => FlanParser.parseReplEntry('x = ?1'))
      .toThrow(FlanSyntaxError);
  });

  test('uses prior session bindings for assignment mutability', () => {
    const prior = new Map([
      ['a', 'const'],
      ['b', 'let'],
      ['c', 'let?'],
      ['d', 'implicitLet'],
      ['f', 'function'],
      ['K', 'class'],
      ['stdout', 'grant']
    ]);

    expect(FlanParser.parseReplEntry('b = 2', null, prior).implicitLets.size)
      .toBe(0);
    expect(FlanParser.parseReplEntry('b += 1', null, prior).implicitLets.size)
      .toBe(0);
    expect(FlanParser.parseReplEntry('c = ?1', null, prior).implicitLets.size)
      .toBe(0);
    expect(FlanParser.parseReplEntry('d = 9', null, prior).implicitLets.size)
      .toBe(0);

    expect(() => FlanParser.parseReplEntry('a = 2', null, prior))
      .toThrow(/Cannot bind `const a`\./);
    expect(() => FlanParser.parseReplEntry('f = 2', null, prior))
      .toThrow(/Cannot bind function `f`\./);
    expect(() => FlanParser.parseReplEntry('K = 2', null, prior))
      .toThrow(/Cannot bind class `K`\./);
    expect(() => FlanParser.parseReplEntry('stdout = 2', null, prior))
      .toThrow(/Cannot bind grant `stdout`\./);
  });

  test('follows node redeclaration rules against prior session bindings', () => {
    const prior = new Map([
      ['a', 'const'],
      ['b', 'let'],
      ['K', 'class'],
      ['f', 'function'],
      ['x', 'implicitLet'],
      ['stdout', 'grant']
    ]);

    for (const bad of [
      'const a = 2', 'let a = 2', 'fn a() => 2', 'class a {}',
      'const b = 2', 'let b = 2', 'fn b() => 2', 'class b {}',
      'const K = 2', 'let K = 2', 'fn K() => 2', 'class K {}',
      'const f = 2', 'let f = 2', 'class f {}'
    ]) {
      expect(() => FlanParser.parseReplEntry(bad, null, prior))
        .toThrow(/Cannot declare `[^`]+` twice\./);
    }

    for (const ok of [
      'fn f() => 2',
      'const x = 2',
      'let x = 2',
      'fn x() => 2',
      'class x {}',
      'const stdout = 1'
    ]) {
      expect(() => FlanParser.parseReplEntry(ok, null, prior)).not.toThrow();
    }
  });

  test('still rejects duplicate declarations within one entry', () => {
    expect(() => FlanParser.parseReplEntry('const x = 1; const x = 2'))
      .toThrow(/Cannot declare `x` twice\./);
    expect(() => FlanParser.parseReplEntry('fn f() => 1; fn f() => 2'))
      .toThrow(/Cannot declare `f` twice\./);
    expect(() => FlanParser.parseReplEntry('x = 1; const x = 2'))
      .toThrow(/Cannot declare `x` twice\./);
  });

  test('resolves prior namespace imports passed via prelude', () => {
    const prelude = [Import.namespaceOf('core:dataFormats', 'df')];
    const { program } = FlanParser.parseReplEntry('df.json', null, new Map(),
      prelude);

    expect(program.imports).toHaveLength(1);
    expect(program.imports[0].namespace).toBe('df');
    expect(program.imports[0].bindings).toEqual([{ key: 'json', name: 'df.json' }]);
  });

  test('leaves normal `parseProgram` and `parseEvalProgram` untouched', () => {
    expect(() => FlanParser.parseProgram('x = 1')).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseEvalProgram('x = 1')).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseEvalProgram('const x = 1'))
      .toThrow(/Unused variable `x`/);
  });
});
