import { FlanSyntaxError } from '@this/error';
import {
  Block, Function as FunctionNode, Import, Program, VarRef
} from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

/**
 * Gets the imports of a parsed program, as `flan` runs one.
 *
 * @param {string} text The text, a block without braces.
 * @returns {ReadonlyArray<Import>} The imports.
 */
const importsOf = (text) => FlanParser.parseProgram(text).imports;

describe('imports in a program as `flan` runs one', () => {
  test('parses one, its source and names', () => {
    const [imp] = importsOf('import { a, b: c } from core:base\n=> [a, c]');

    expect(imp).toBeInstanceOf(Import);
    expect(imp.source).toBe('core:base');
    expect(imp.bindings).toStrictEqual(
      [{ key: 'a', name: 'a' }, { key: 'b', name: 'c' }]);
    expect(imp.span).toStrictEqual({ start: 0, length: 33 });
  });

  test('parses several, each ended as a statement is', () => {
    const imports =
      importsOf('import { a } from cap:; import { b } from core:\n=> [a, b]');

    expect(imports.map((i) => i.source)).toStrictEqual(['cap:', 'core:']);
  });

  test('allows line breaks inside the braces', () => {
    const [imp] = importsOf('import {\n  a,\n  b: c\n} from cap:\n=> [a, c]');

    expect(imp.bindings.map((b) => b.name)).toStrictEqual(['a', 'c']);
  });

  test('throws for a trailing comma inside the braces, at the comma', () => {
    expect(() => importsOf('import {\n  a,\n  b: c,\n} from cap:\n=> a'))
      .toThrow('3:7: Trailing comma not allowed.');
  });

  test('takes a source with no path at the end of a line as whole', () => {
    const program = FlanParser.parseProgram('import { a } from cap:\nb\n=> a');

    expect(program.imports[0].source).toBe('cap:');
    expect(/** @type {Block} */ (program.body).statements.length).toBe(1);
  });

  test('gives a `Program`, its imports around its body, a block', () => {
    const program = FlanParser.parseProgram(
      'import { a } from cap:\na\nconst c = 1\n=> c');

    expect(program).toBeInstanceOf(Program);
    expect(program.imports.length).toBe(1);
    expect(program.span).toStrictEqual({ start: 0, length: 41 });

    const body = /** @type {Block} */ (program.body);

    expect(body).toBeInstanceOf(Block);
    expect(body.span).toStrictEqual({ start: 23, length: 18 });
    expect(/** @type {Block} */ (body.result).vars.length).toBe(1);
  });

  test('gives a `Program` with no imports for a program with none', () => {
    const program = FlanParser.parseProgram('=> 1');

    expect(program.imports).toStrictEqual([]);
    expect(program.body).toBeInstanceOf(Block);
  });

  test.each`
    text                                         | message
    ${'1; import { a } from cap:'}               | ${'1:4: Cannot use `import` except at the top of a program, before its other statements.'}
    ${'{ import { a } from cap:; => a }'}        | ${'1:3: Cannot use `import` except at the top of a program, before its other statements.'}
    ${'import { a } from cap:\nimport { a } from core:\n=> a'} | ${'2:10: Cannot declare `a` twice.'}
    ${'import { a, a } from cap:\n=> a'}         | ${'1:13: Cannot declare `a` twice.'}
    ${'import { a } from cap:\nconst a = 1\n=> a'} | ${'2:7: Cannot declare `a` twice.'}
    ${'import { a } from cap:\na = 1'}           | ${'2:1: Cannot assign to import `a`.'}
    ${'import { if } from cap:\n=> 1'}           | ${'1:10: Cannot declare `if`: it is a reserved word.'}
    ${'import { a: if } from cap:\n=> 1'}        | ${'1:13: Cannot declare `if`: it is a reserved word.'}
    ${'import { } from cap:\n=> 1'}              | ${'1:10: Unexpected token `}`; expected an identifier.'}
    ${'import { a b } from cap:\n=> 1'}          | ${'1:12: Unexpected token `b`; expected `,` or `}`.'}
    ${'import { a } of cap:\n=> 1'}              | ${'1:14: Unexpected token `of`; expected `from`.'}
    ${'import { a } from "cap:"\n=> 1'}          | ${'1:19: Unexpected token `"cap:"`; expected an import source, `<scheme>:<path>`.'}
    ${'import { a } from cap :x\n=> 1'}          | ${'1:23: Unexpected token `:`; expected `:` right after the scheme.'}
    ${'import { a } from cap: x\n=> 1'}          | ${'1:24: Unexpected token `x`; expected end of statement.'}
    ${'import { a } from cap:x y\n=> 1'}         | ${'1:25: Unexpected token `y`; expected end of statement.'}
  `('throws for $text', ({ text, message }) => {
    expect(() => FlanParser.parseProgram(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseProgram(text)).toThrow(message);
  });

  test('throws for `import` as a name: it is a reserved word', () => {
    expect(() => FlanParser.parseProgram('const import = 1\n=> 1'))
      .toThrow('Cannot declare `import`: it is a reserved word.');
  });

  test('throws for `import` where an operand is expected', () => {
    expect(() => FlanParser.parseProgram('=> 1 + import'))
      .toThrow('Cannot use `import` except at the top of a program');
  });

  test('gives the root\'s path to the program, which its body inherits', () => {
    const program = FlanParser.parseProgram('import { a } from cap:\n=> a',
      'some/file.flan');

    expect(program.span?.path).toBe('some/file.flan');
    expect(program.body.span?.path).toBeUndefined();
  });
});

describe('an unused import', () => {
  test.each`
    text                                         | where
    ${'import { a } from cap:'}                  | ${'1:10: Unused import `a`'}
    ${'import {\n  a,\n  b\n} from cap:\na'}      | ${'3:3: Unused import `b`'}
    ${'import { a: b } from cap:'}               | ${'1:13: Unused import `b`'}
    ${'import { "a": b } from cap:'}             | ${'1:15: Unused import `b`'}
    ${'import { a: b, b: a } from cap:\nb'}      | ${'1:19: Unused import `a`'}
    ${'import { import: a } from cap:'}          | ${'1:18: Unused import `a`'}
    ${'import { a, #ident("b, c") } from cap:\na'} | ${'1:13: Unused import `#ident("b, c")`'}
    ${'import { /* 😀 */ a } from cap:'}         | ${'1:18: Unused import `a`'}
    ${'import { a } from cap:; import { b } from cap:\na'} | ${'1:34: Unused import `b`'}
    ${'import ns from cap:'}                     | ${'1:8: Unused import `ns`'}
    ${'import /* a */ ns from cap:'}             | ${'1:16: Unused import `ns`'}
    ${'import #ident("a b") from cap:'}          | ${'1:8: Unused import `#ident("a b")`'}
  `('throws at the name, for `$text`', ({ text, where }) => {
    expect(() => FlanParser.parseProgram(text)).toThrow(where);
  });
});

describe('imports in a top-level program', () => {
  test('parses them onto the program, around its function', () => {
    const program = FlanParser.parseTopLevelProgram(
      'import { a } from cap:; import { b } from core:\n[a, b]', null, 'it');
    const func    = /** @type {FunctionNode} */ (program.body);

    expect(program).toBeInstanceOf(Program);
    expect(program.imports.map((i) => i.source))
      .toStrictEqual(['cap:', 'core:']);
    expect(func).toBeInstanceOf(FunctionNode);
    expect(/** @type {Block} */ (func.expr).statements.length).toBe(1);
  });

  test('gives a `Program` with no imports for a program with none', () => {
    const program = FlanParser.parseTopLevelProgram('1', null, 'it');

    expect(program.imports).toStrictEqual([]);
    expect(program.body).toBeInstanceOf(FunctionNode);
  });

  test('throws for an import of the name of the value it runs against', () => {
    expect(() => FlanParser.parseTopLevelProgram(
      'import { stdout: it } from cap:\nit', null, 'it'))
      .toThrow('1:18: Cannot declare `it` twice.');
  });

  test('allows an import of that name when it runs against none', () => {
    const program = FlanParser.parseTopLevelProgram(
      'import { stdout: it } from cap:\nit', null, null);

    expect(program.importedNames).toStrictEqual(['it']);
  });

  test('throws for one after a statement', () => {
    expect(() => FlanParser.parseTopLevelProgram('1; import { a } from cap:'))
      .toThrow('1:4: Cannot use `import` except at the top of a program, '
        + 'before its other statements.');
  });

  test('throws for one inside a function', () => {
    expect(() => FlanParser.parseTopLevelProgram(
      'fn f() { import { a } from cap: }; 1'))
      .toThrow('1:10: Cannot use `import` except at the top of a program, '
        + 'before its other statements.');
  });

  test('throws for a program of only imports, which are unused', () => {
    expect(() => FlanParser.parseTopLevelProgram('import { a } from cap:'))
      .toThrow('1:10: Unused import `a`');
  });
});

describe('imports elsewhere', () => {
  test('gives `--eval`\'s imports-and-expression program that body', () => {
    const program = FlanParser.parseEvalProgram('import { a } from cap:\na');

    expect(program.imports.length).toBe(1);
    expect(program.body).toBeInstanceOf(VarRef);
  });

  test('does not count an import\'s `;` as separating statements', () => {
    const program = FlanParser.parseEvalProgram('import { a } from cap:; a');

    expect(program.body).toBeInstanceOf(VarRef);
  });

  test('gives `--eval`\'s program of statements a block body', () => {
    const program = FlanParser.parseEvalProgram('import { a } from cap:\na; a');

    expect(program.body).toBeInstanceOf(Block);
  });

  test('throws for one in the text of a block without braces', () => {
    expect(() => FlanParser.parseBlock('import { a } from cap:\n=> a'))
      .toThrow('1:1: Cannot use `import` except at the top of a program, '
        + 'before its other statements.');
  });

  test('throws for one in a lone expression', () => {
    expect(() => FlanParser.parseExpression('{ import { a } from cap:; a }'))
      .toThrow('1:3: Cannot use `import` except at the top of a program, '
        + 'before its other statements.');
  });
});

describe('namespace imports', () => {
  test('parses one, with the bindings its references make', () => {
    const program = FlanParser.parseProgram(
      'import ns from core:dataFormats\n=> [ns.json, ns.fval1, ns.json]');
    const [imp]   = program.imports;

    expect(imp.namespace).toBe('ns');
    expect(imp.source).toBe('core:dataFormats');
    expect(imp.bindings).toStrictEqual([
      { key: 'json', name: 'ns.json' },
      { key: 'fval1', name: 'ns.fval1' }
    ]);
    expect(imp.span).toStrictEqual({ start: 0, length: 31 });
    expect(program.importedNames).toStrictEqual(['ns.json', 'ns.fval1']);
  });

  test('parses a reference to a `VarRef` of `<namespace>.<name>`, spanning it', () => {
    const program = FlanParser.parseEvalProgram(
      'import ns from core:base; ns.Function');
    const body    = /** @type {VarRef} */ (program.body);

    expect(body).toBeInstanceOf(VarRef);
    expect(body.name).toBe('ns.Function');
    expect(body.span).toStrictEqual({ start: 26, length: 11 });
  });

  test('takes a string literal as the name after the `.`', () => {
    const program = FlanParser.parseEvalProgram(
      'import ns from core:base; ns."a b"');

    expect(/** @type {VarRef} */ (program.body).name).toBe('ns.a b');
  });

  test.each`
    text                                                  | names
    ${'a.b; const #ident("a.b") = 1; [#ident("a.b")]'}    | ${['a.b 2']}
    ${'const #ident("a.b") = 1; [a.b, a.c, #ident("a.b")]'} | ${['a.b 2', 'a.c']}
    ${'const #ident("a.b") = 1; const #ident("a.b 2") = 1; [a.b, a.b, #ident("a.b"), #ident("a.b 2")]'} | ${['a.b 3']}
    ${'block #ident("b.c") { break #ident("b.c") }; [a.b]'} | ${['a.b']}
    ${'[a."b c", a.b]'}                                    | ${['a.b c', 'a.b']}
  `('binds fresh names where others have them: `$text`', ({ text, names }) => {
    const program = FlanParser.parseProgram(`import a from core:base\n${text}`);
    const bound   = program.imports.filter((i) => i.namespace === 'a')
      .flatMap(({ bindings }) => bindings.map(({ name }) => name));

    expect(bound).toStrictEqual(names);
  });

  test('binds fresh names where two namespaces would make one', () => {
    const program = FlanParser.parseProgram(
      'import a from core:base\nimport #ident("a.b") from core:tty\n'
        + '[#ident("a.b").c, a."b.c"]');

    expect(program.imports.map(({ bindings }) => bindings)).toStrictEqual([
      [{ key: 'b.c', name: 'a.b.c 2' }], [{ key: 'c', name: 'a.b.c' }]
    ]);
  });

  test('throws for a namespace which no reference names', () => {
    expect(() => importsOf('import ns from core:tty\n=> 1'))
      .toThrow('1:8: Unused import `ns`: use it, or remove it.');
  });

  test('lets a nearer declaration of the name hide the namespace', () => {
    const program = FlanParser.parseEvalProgram(
      'import ns from core:base; fn f(ns) => ns + 1; => [f(1), ns.Function]');

    expect(program.imports[0].bindings)
      .toStrictEqual([{ key: 'Function', name: 'ns.Function' }]);
  });

  test('takes a later declaration to hide it only where that is in scope', () => {
    for (const text of [
      'fn f() { const x = ns.a; const ns = 1; => [x, ns] }; => f()',
      'fn f() { fn g() => ns.a; const x = g(); fn ns() => 1; => [x, ns()] }; => f()',
      'fn f() { fn g() { fn ns() => 1; => ns() }; fn h() => ns.a; => [g(), h()] }; => f()',
      'class C { public m() => ns.a }; fn f() { const x = C; fn ns() => 1; => [x, ns()] }; => f()',
      'fn f() { fn g() => [1, fn (ns) => ns.a]; fn ns() => 1; => [g(), ns()] }; => [f(), ns.b]'
    ]) {
      expect(() => FlanParser.parseProgram(`import ns from core:base\n${text}`))
        .not.toThrow();
    }
  });

  test.each`
    text                                                       | at
    ${'fn f() { fn g() => ns.a; fn ns() => 1; => g() }'}       | ${29}
    ${'fn f() { fn g() => ns.a; class ns {}; => g() }'}        | ${32}
    ${'fn f() { class C { public m() => ns.a }; unused fn ns() => 1; => C }'} | ${52}
    ${'fn f() { fn g() => ns.a; fn h() => 1; fn ns() => 1; => g() }'} | ${42}
    ${'class C { public m() => ns.a; const ns = 1 }'}          | ${37}
    ${'class C { public m() => ns.a; static let ns = 1 }'}     | ${42}
    ${'class C { public m() => ns.a; fn ns() => 1 }'}          | ${34}
    ${'class C { public m() => ns.a; static class ns {} }'}    | ${44}
    ${'class C { const x = ns.a; const ns = 1 }'}              | ${33}
    ${'class C { class D { public m() => ns.a }; const ns = 1 }'} | ${49}
  `('throws for a later declaration which would hide it: $text', ({ text, at }) => {
    expect(() => FlanParser.parseProgram(`import ns from core:base\n${text}`))
      .toThrow(`2:${at}: Cannot declare \`ns\`: it is used above as a namespace.`);
  });

  test.each`
    text                                              | message
    ${'import ns from core:base\n=> ns'}              | ${'2:4: Cannot use namespace `ns` as a value; name one of its bindings, `ns.<name>`.'}
    ${'import ns from core:base\n=> [ns]'}            | ${'2:5: Cannot use namespace `ns` as a value'}
    ${'import ns from core:base\nfn f(k: v) => v\n=> f(:ns)'} | ${'3:7: Cannot use namespace `ns` as a value'}
    ${'import ns from core:base\n=> #ident("ns")'}   | ${'2:4: Cannot use namespace `ns` as a value'}
    ${'import ns from core:base\nns = 1'}             | ${'2:1: Cannot use namespace `ns` as a value'}
    ${'import ns from core:base\nns.a = 1'}           | ${'2:1: Cannot assign to import `ns.a`.'}
    ${'import ns from core:base\nns."x y" = 1'}       | ${'2:1: Cannot assign to import `ns."x y"`.'}
    ${'import #ident("a b") from core:base\n#ident("a b").x = 1'} | ${'2:1: Cannot assign to import `"a b".x`.'}
    ${'import #ident("if") from core:base\n#ident("if").if = 1'} | ${'2:1: Cannot assign to import `"if".if`.'}
    ${'import #ident("\\u{d800}") from core:base\n#ident("\\u{d800}").x = 1'} | ${'2:1: Cannot assign to import `"\\u{d800}".x`.'}
    ${'import ns from core:base\nconst ns = 1\n=> 1'} | ${'2:7: Cannot declare `ns` twice.'}
    ${'import { ns } from cap:\nimport ns from core:base\n=> 1'} | ${'2:8: Cannot declare `ns` twice.'}
    ${'import if from core:base\n=> 1'}               | ${'1:8: Cannot declare `if`: it is a reserved word.'}
    ${'import ns core:base\n=> 1'}                    | ${'1:11: Unexpected token `core`; expected `from`.'}
    ${'import ns from core:base x\n=> 1'}             | ${'1:26: Unexpected token `x`; expected end of statement.'}
    ${'1; import ns from core:base'}                  | ${'1:4: Cannot use `import` except at the top of a program'}
  `('throws for $text', ({ text, message }) => {
    expect(() => FlanParser.parseProgram(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseProgram(text)).toThrow(message);
  });

  test('throws for one named for the value a top-level program runs against', () => {
    expect(() => FlanParser.parseTopLevelProgram('import it from core:base; 1',
      null, 'it')).toThrow('Cannot declare `it` twice.');
  });
});

describe('a prelude', () => {
  const PRELUDE = Object.freeze([
    Import.of('cap:', [{ key: 'out', name: 'out' }, { key: 'err', name: 'err' }]),
    Import.namespaceOf('core:dataFormats', 'formats'),
    Import.namespaceOf('core:tty', 'tty')
  ]);

  test('makes its imports the first of the program\'s, those it refers to', () => {
    const program = FlanParser.parseEvalProgram(
      'import { x } from core:base; out.printStr(formats.json.name); x',
      null,
      PRELUDE);

    expect(program.imports.map((i) => [i.source, i.bindings, i.span]))
      .toStrictEqual([
        ['cap:', [{ key: 'out', name: 'out' }], null],
        ['core:dataFormats', [{ key: 'json', name: 'formats.json' }], null],
        ['core:base', [{ key: 'x', name: 'x' }], { start: 0, length: 27 }]
      ]);
  });

  test('gives its imports no place in the program\'s span', () => {
    const program = FlanParser.parseEvalProgram('out', null, PRELUDE);

    expect(program.span).toStrictEqual({ start: 0, length: 3 });
  });

  test('declares its names, which the program may not declare again', () => {
    for (const [text, name] of [['const out = 1', 'out'],
      ['import { out } from cap:; 1', 'out'], ['const formats = 1', 'formats'],
      ['import tty from core:tty; 1', 'tty']]) {
      expect(() => FlanParser.parseEvalProgram(text, null, PRELUDE))
        .toThrow(`Cannot declare \`${name}\` twice.`);
    }
  });

  test('lets a scope inside the program\'s hide a name', () => {
    const program = FlanParser.parseEvalProgram(
      'fn f(out) => out; f(1)', null, PRELUDE);

    expect(program.imports).toStrictEqual([]);
  });

  test('is given to a top-level program, around its function', () => {
    const program = FlanParser.parseTopLevelProgram(
      'err.printStr(it)', null, 'it', PRELUDE);

    expect(program.imports.map((i) => i.bindings))
      .toStrictEqual([[{ key: 'err', name: 'err' }]]);
    expect(() => FlanParser.parseTopLevelProgram('const out = it', null, 'it',
      PRELUDE)).toThrow('Cannot declare `out` twice.');
  });
});
