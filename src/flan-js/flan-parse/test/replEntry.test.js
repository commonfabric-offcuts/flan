/**
 * Tests for `FlanParser.parseReplEntry()`: REPL entry parsing rules, implicit
 * top-level `let` declarations on assignment, last-expression promotion,
 * program redeclaration rules against prior session bindings, and top-level
 * unused-binding exemptions.
 */

import { FlanSyntaxError } from '@this/error';
import { Block, Import, VarDef, VarSet } from '@this/flan-ast';

import { FlanParser } from '#x/FlanParser';

describe('FlanParser.parseReplEntry()', () => {
  test('parses a single expression (with or without `;`) as the body', () => {
    const bare = FlanParser.parseReplEntry('1 + 2');

    expect(bare.program.body.kind).toBe('call');
    expect(bare.topBlocks.size).toBe(0);

    const semi = FlanParser.parseReplEntry('1 + 2;');

    expect(semi.program.body.kind).toBe('call');
    expect(semi.topBlocks.size).toBe(0);

    const blk = FlanParser.parseReplEntry('const a = 1\n=> a + 2');

    const body = /** @type {Block} */ (blk.program.body);

    expect(body).toBeInstanceOf(Block);
    expect(body.result).not.toBeNull();
    expect(body.resultOpt).toBe(false);
    expect(blk.topBlocks.has(body)).toBe(true);
  });

  test('promotes the last expression statement of a multi-statement entry with `resultOpt`', () => {
    for (const src of ['const z = 10; z + 5', 'const z = 10; z + 5;']) {
      const { program, topBlocks } = FlanParser.parseReplEntry(src);
      const block = /** @type {Block} */ (program.body);

      expect(block).toBeInstanceOf(Block);
      expect(block.vars).toHaveLength(1);
      expect(block.statements).toHaveLength(0);
      expect(block.result).not.toBeNull();
      expect(block.resultOpt).toBe(true);
      expect(topBlocks.size).toBe(1);
      expect(topBlocks.has(block)).toBe(true);
    }

    // Explicit `=>` still controls `resultOpt`.
    const explicit = /** @type {Block} */ (
      FlanParser.parseReplEntry('const z = 10; => z + 5').program.body);

    expect(explicit.resultOpt).toBe(false);

    const explicitOpt = /** @type {Block} */ (
      FlanParser.parseReplEntry('const z = 10; => ?z').program.body);

    expect(explicitOpt.resultOpt).toBe(true);

    // Non-expression last statements keep `result === null`.
    for (const src of [
      'const a = 1; let b = 2',
      'let b = 1; b = 2',
      'const a = 1; fn f() => a',
      'const a = 1; class C {}'
    ]) {
      const block = /** @type {Block} */ (
        FlanParser.parseReplEntry(src).program.body);

      expect(block.result).toBeNull();
    }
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
    expect(() => FlanParser.parseReplEntry('const z = 10; { const a = 1; => z }'))
      .toThrow(/Unused variable `a`/);
    expect(() => FlanParser.parseReplEntry('unused const a = 1; => a'))
      .toThrow(/Cannot mark `a` unused: it is used\./);
  });

  test('does not include a user-written trailing `{ ... }` block in `topBlocks`', () => {
    const { program, topBlocks } = FlanParser.parseReplEntry(
      'const z = 10; { const s = z + 1; => s }');
    const block = /** @type {Block} */ (program.body);

    expect(topBlocks.has(block)).toBe(true);
    expect(block.result).toBeInstanceOf(Block);
    expect(topBlocks.has(/** @type {Block} */ (block.result))).toBe(false);
  });

  test('implicitly declares an undeclared top-level assignment as `let`', () => {
    const { program } = FlanParser.parseReplEntry('x = 42');
    const block = /** @type {Block} */ (program.body);

    expect(block.vars).toHaveLength(1);
    expect(block.vars[0]).toBeInstanceOf(VarDef);
    expect(block.vars[0].name).toBe('x');
    expect(block.vars[0].mutable).toBe(true);
    expect(block.vars[0].opt).toBe(false);
    expect(block.result).toBeNull();
  });

  test('treats a second assignment in the same entry as `VarSet`', () => {
    const { program } = FlanParser.parseReplEntry('x = 1; x = 2');
    const block = /** @type {Block} */ (program.body);

    expect(block.vars).toHaveLength(1);
    expect(block.statements).toHaveLength(1);
    expect(block.statements[0]).toBeInstanceOf(VarSet);
  });

  test('throws for implicit assignment inside nested blocks and functions', () => {
    expect(() => FlanParser.parseReplEntry('{ x = 1 }'))
      .toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseReplEntry('fn f() { x = 1 }'))
      .toThrow(FlanSyntaxError);
  });

  test('throws for compound assignment and `= ?` on an undeclared name', () => {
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
      ['f', 'function'],
      ['K', 'class'],
      ['m', 'import']
    ]);

    expect(/** @type {Block} */ (
      FlanParser.parseReplEntry('b = 2', null, prior).program.body
    ).statements[0]).toBeInstanceOf(VarSet);
    expect(/** @type {Block} */ (
      FlanParser.parseReplEntry('b += 1', null, prior).program.body
    ).statements[0]).toBeInstanceOf(VarSet);
    expect(/** @type {Block} */ (
      FlanParser.parseReplEntry('c = ?1', null, prior).program.body
    ).statements[0]).toBeInstanceOf(VarSet);

    expect(() => FlanParser.parseReplEntry('a = 2', null, prior))
      .toThrow(/Cannot assign to `const a`\./);
    expect(() => FlanParser.parseReplEntry('f = 2', null, prior))
      .toThrow(/Cannot assign to function `f`\./);
    expect(() => FlanParser.parseReplEntry('K = 2', null, prior))
      .toThrow(/Cannot assign to class `K`\./);
    expect(() => FlanParser.parseReplEntry('m = 2', null, prior))
      .toThrow(/Cannot assign to import `m`\./);
  });

  test('enforces program redeclaration rules against prior session bindings', () => {
    const prior = new Map([
      ['a', 'const'],
      ['b', 'let'],
      ['c', 'let?'],
      ['K', 'class'],
      ['f', 'function'],
      ['m', 'import']
    ]);

    for (const name of ['a', 'b', 'c', 'K', 'f', 'm']) {
      for (const bad of [
        `const ${name} = 2`,
        `let ${name} = 2`,
        `fn ${name}() => 2`,
        `class ${name} {}`,
        `import { fval1: ${name} } from core:dataFormats`,
        `import ${name} from core:dataFormats`
      ]) {
        expect(() => FlanParser.parseReplEntry(bad, null, prior))
          .toThrow(/Cannot declare `[^`]+` twice\./);
      }
    }

    // Inner scopes may still shadow prior session bindings.
    expect(() => FlanParser.parseReplEntry('fn g(a) => a + 1', null, prior))
      .not.toThrow();
    expect(() => FlanParser.parseReplEntry('{ const f = 2; => f }', null, prior))
      .not.toThrow();

    // Prelude imports cannot be declared again at top level, matching programs.
    expect(() => FlanParser.parseReplEntry('const String = 1'))
      .toThrow(/Cannot declare `String` twice\./);
    expect(() => FlanParser.parseReplEntry('String = 1'))
      .toThrow(/Cannot assign to import `String`\./);
  });

  test('still throws for duplicate declarations within one entry', () => {
    expect(() => FlanParser.parseReplEntry('const x = 1; const x = 2'))
      .toThrow(/Cannot declare `x` twice\./);
    expect(() => FlanParser.parseReplEntry('fn f() => 1; fn f() => 2'))
      .toThrow(/Cannot declare `f` twice\./);
    expect(() => FlanParser.parseReplEntry('x = 1; const x = 2'))
      .toThrow(/Cannot declare `x` twice\./);
    expect(() => FlanParser.parseReplEntry('x = 1; let x = 2'))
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
