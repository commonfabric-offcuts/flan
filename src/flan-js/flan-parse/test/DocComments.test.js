import { FlanArgError, FlanSyntaxError } from '@this/error';
import { FlanAst } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

/**
 * Parses text, expecting a syntax error, and gives its message.
 *
 * @param {() => *} parse The parse.
 * @returns {string} The message.
 */
function errorOf(parse) {
  try {
    parse();
  } catch (e) {
    expect(e).toBeInstanceOf(FlanSyntaxError);
    return /** @type {Error} */ (e).message;
  }

  throw new Error('Expected a syntax error.');
}

const program  = (/** @type {string} */ text, docs = false) =>
  FlanParser.parseProgram(text, 'p', { docs });
const topLevel = (/** @type {string} */ text, docs = false) =>
  FlanParser.parseTopLevelProgram(text, 'p', 'it', [], { docs });
const evalProg = (/** @type {string} */ text, docs = false) =>
  FlanParser.parseEvalProgram(text, 'p', [], { docs });

const NOT_EXPECTED = 'Unexpected doc comment; a doc comment documents a '
  + 'file, a `const`, `let`, function, or class statement, or a '
  + 'class\'s member.';

/**
 * Gets every `doc` in an AST, at any depth, but its root's own.
 *
 * @param {*} root The root.
 * @returns {Array<string>} The docs.
 */
function docsIn(root) {
  /** @type {Array<string>} */
  const result = [];

  FlanAst.rewritten(root, (node) => {
    const doc = /** @type {*} */ (node).doc ?? null;

    if ((node !== root) && (typeof doc === 'string')) {
      result.push(doc);
    }

    return null;
  });

  return result;
}

describe('where a doc comment is kept', () => {
  const text = '---\nThe file.\n---\n\n'
    + '---\nOne.\n---\nconst one = 1\n'
    + '---\nA variable.\n---\nunused let ?v\n'
    + '---\nAdds.\n\n* args:\n  * a: First.\n  * b: Second.\n'
    + '  * kk: Key.\n  * rest: Rest.\n---\n'
    + 'fn add(a, unused ?b, unused k: kk, unused ...: rest) => a\n'
    + '=> add(one)';

  test('with `docs: true`, as each node\'s `doc`', () => {
    const prog            = program(text, true);
    const { vars, funcs } = /** @type {*} */ (prog.body);

    expect(prog.doc).toBe('The file.\n');
    expect(vars.map((v) => v.doc)).toEqual(['One.\n', 'A variable.\n']);
    expect(funcs[0].doc).toBe('Adds.\n');
    expect(funcs[0].args.map((a) => a.doc))
      .toEqual(['First.\n', 'Second.\n', 'Key.\n', 'Rest.\n']);
  });

  test('without `docs: true`, in no node, and the AST is as with no doc comments', () => {
    const plain = 'const one = 1\nunused let ?v\n'
      + 'fn add(a, unused ?b, unused k: kk, unused ...: rest) => a\n'
      + '=> add(one)';
    const prog  = FlanAst.withoutSpans(program(text));

    expect(prog.doc).toBeNull();
    expect(prog.equals(FlanAst.withoutSpans(program(plain)))).toBe(true);
  });

  test('in a top-level program, the file\'s and a declaration\'s', () => {
    const prog = topLevel('---\nFile.\n---\n\n---\nX.\n---\nconst x = 1\nx', true);
    const body = /** @type {*} */ (prog.body).expr;

    expect(prog.doc).toBe('File.\n');
    expect(body.vars[0].doc).toBe('X.\n');
  });

  test('in an eval program', () => {
    const prog = evalProg('---\nX.\n---\nconst x = 1\n=> x', true);

    expect(prog.doc).toBeNull();
    expect(/** @type {*} */ (prog.body).vars[0].doc).toBe('X.\n');
  });

  test('`docs` must be a boolean', () => {
    expect(() => program('1', /** @type {*} */ (1)))
      .toThrow(FlanArgError);
  });
});

describe('a doc comment\'s text', () => {
  const docOf = (/** @type {string} */ comment) =>
    /** @type {*} */ (program(`${comment}\nconst a = 1\n=> a`, true).body)
      .vars[0].doc;

  test.each`
    label                                        | comment                                   | doc
    ${'one line'}                                | ${'---\nOne.\n---'}                       | ${'One.\n'}
    ${'no lines'}                                | ${'---\n---'}                             | ${''}
    ${'indentation taken off'}                   | ${'  ---\n  A.\n    B.\n  ---'}           | ${'A.\n  B.\n'}
    ${'a whitespace line, short of it'}          | ${'  ---\n  A.\n\n  B.\n  ---'}           | ${'A.\n\nB.\n'}
    ${'a shorter run of dashes'}                 | ${'----\n---\n--\n----'}                  | ${'---\n--\n'}
    ${'raw: a backslash stands for itself'}      | ${'---\na\\nb \\\n---'}                   | ${'a\\nb \\\n'}
    ${'a tab'}                                   | ${'---\na\tb\n---'}                       | ${'a\tb\n'}
    ${'`\\r\\n` line breaks'}                    | ${'---\r\nA.\r\n---'}                     | ${'A.\n'}
  `('$label', ({ comment, doc }) => {
    expect(docOf(comment)).toBe(doc);
  });

  test('in any block, a declaration\'s, a function\'s, and a class\'s', () => {
    const text = 'fn f(n) {\n'
      + '  ---\n  K.\n  ---\n  const k = 1\n'
      + '  ---\n  G.\n  ---\n  fn g() => k\n'
      + '  ---\n  C.\n  ---\n  unused class C {}\n'
      + '  let i = 0\n'
      + '  while (i < n) {\n'
      + '    ---\n    J.\n    ---\n    const j = i + g()\n'
      + '    i = j\n'
      + '  }\n'
      + '  return i\n'
      + '}\n'
      + '=> f(2)';
    const func = /** @type {*} */ (program(text, true).body).funcs[0];

    expect(func.doc).toBeNull();
    expect(docsIn(func).sort()).toEqual(['C.\n', 'G.\n', 'J.\n', 'K.\n']);
  });

  test('in a block, without `docs: true`, in no node', () => {
    const text = 'fn f() {\n  ---\n  K.\n  ---\n  const k = 1\n  return k\n}\n'
      + '=> f()';
    const plain = 'fn f() {\n  const k = 1\n  return k\n}\n=> f()';

    expect(FlanAst.withoutSpans(program(text))
      .equals(FlanAst.withoutSpans(program(plain)))).toBe(true);
  });

  test('the closing run\'s line goes on as after any token', () => {
    const vars = /** @type {*} */ (program('---\nA.\n--- const a = 1\n=> a',
      true).body).vars;

    expect(vars[0].doc).toBe('A.\n');
  });
});

describe('a misplaced or ill-formed doc comment is a syntax error', () => {
  test.each`
    label                                   | text                                                | message
    ${'a blank line after, not first'}      | ${'const a = 1\n---\nD.\n---\n\nconst b = 2\n=> b'} | ${'p:2:1: Cannot have a blank line between a doc comment and what it documents.'}
    ${'a comment after'}                    | ${'---\nD.\n---\n// c\nconst a = 1\n=> a'}          | ${'p:1:1: Cannot have a comment between a doc comment and what it documents.'}
    ${'a block comment after'}              | ${'---\nD.\n---\n/* c */ const a = 1\n=> a'}       | ${'p:1:1: Cannot have a comment between a doc comment and what it documents.'}
    ${'nothing after'}                      | ${'const a = 1\n---\nD.\n---'}                      | ${'p:2:1: A doc comment must be followed by what it documents.'}
    ${'another doc comment after'}          | ${'---\nA.\n---\n---\nB.\n---\nconst a = 1\n=> a'} | ${'p:1:1: A doc comment must be followed by what it documents.'}
    ${'before a block\'s expression'}      | ${'const a = {\n---\nD.\n---\n1 + 1\n=> 2\n}\n=> a'} | ${`p:2:1: ${NOT_EXPECTED}`}
    ${'before a block\'s `=>` statement'}  | ${'const a = {\n---\nD.\n---\n=> 2\n}\n=> a'}  | ${`p:2:1: ${NOT_EXPECTED}`}
    ${'a blank line after, in a block'}     | ${'const a = {\n---\nD.\n---\n\nconst b = 1\n=> b\n}\n=> a'} | ${'p:2:1: Cannot have a blank line between a doc comment and what it documents.'}
    ${'before an expression statement'}     | ${'---\nD.\n---\n1 + 1'}                            | ${`p:1:1: ${NOT_EXPECTED}`}
    ${'before an assignment'}               | ${'let a = 1\n---\nD.\n---\na = 2\n=> a'}          | ${`p:2:1: ${NOT_EXPECTED}`}
    ${'before an import'}                   | ${'---\nD.\n---\nimport { a } from cap:\n=> a'}    | ${`p:1:1: ${NOT_EXPECTED}`}
    ${'before a `=>` statement'}            | ${'const a = 1\n---\nD.\n---\n=> a'}                | ${`p:2:1: ${NOT_EXPECTED}`}
    ${'before a function expression'}       | ${'---\nD.\n---\n(fn f() => 1)'}                    | ${`p:1:1: ${NOT_EXPECTED}`}
    ${'within an expression'}               | ${'const a = [1,\n---\nD.\n---\n2]\n=> a'}          | ${`p:2:1: ${NOT_EXPECTED}`}
    ${'after an operand'}                   | ${'const a = 1 ---\nD.\n---\n=> a'}                 | ${`p:1:13: ${NOT_EXPECTED}`}
    ${'before an argument'}                 | ${'fn f(\n---\nD.\n---\na) => a\n=> f(1)'}          | ${`p:2:1: ${NOT_EXPECTED}`}
    ${'before an argument list\'s `)`'}     | ${'fn f(a,\n---\nD.\n---\n) => a\n=> f(1)'}        | ${`p:2:1: ${NOT_EXPECTED}`}
    ${'before a static block'}              | ${'unused class C {\n---\nD.\n---\nstatic {}\n}'} | ${`p:2:1: ${NOT_EXPECTED}`}
    ${'not ending its line'}                | ${'const a = 1 --- 2\n=> a'}                        | ${'p:1:16: Expected a line break after the opening dashes of a doc comment.'}
    ${'three minus signs'}                  | ${'const a = ---1\n=> a'}                           | ${'p:1:14: Expected a line break after the opening dashes of a doc comment.'}
    ${'unterminated'}                       | ${'---\nD.\n'}                                      | ${'p:3:1: Unterminated doc comment.'}
    ${'a longer run of dashes'}             | ${'---\n----\n---\nconst a = 1\n=> a'}              | ${'p:2:1: Cannot begin a line of a doc comment with 4 dashes; the doc comment opens with 3.'}
    ${'a line short of the indentation'}    | ${'  ---\n  A.\n B.\n  ---\nconst a = 1\n=> a'}     | ${'p:3:1: A line of a doc comment must match the indentation of its closing dashes.'}
    ${'a control character'}                | ${'---\na\u0001b\n---\nconst a = 1\n=> a'}         | ${'p:2:2: Cannot have control character `\\u{1}` in a doc comment.'}
  `('$label', ({ text, message }) => {
    expect(errorOf(() => program(text))).toBe(message);
  });

  test('in a lone expression, outside an argument list', () => {
    expect(errorOf(() => FlanParser.parseExpression('[1,\n---\nD.\n---\n2]')))
      .toBe(`2:1: ${NOT_EXPECTED}`);
  });

  test('in a top-level program, inside a block, before no declaration', () => {
    expect(errorOf(() => topLevel('{\n---\nD.\n---\n1 + 1\n=> 2\n}')))
      .toBe(`p:2:1: ${NOT_EXPECTED}`);
  });

  test('in a top-level program, a blank line after, not first', () => {
    expect(errorOf(() => topLevel('1\n---\nD.\n---\n\nconst a = 1')))
      .toBe('p:2:1: Cannot have a blank line between a doc comment and what '
        + 'it documents.');
  });
});

describe('a file\'s doc comment', () => {
  test('is the first thing in the program, with a blank line after', () => {
    expect(program('---\nF.\n---\n\n1 + 1', true).doc).toBe('F.\n');
  });

  test('may be followed by imports', () => {
    expect(program('---\nF.\n---\n\nimport { a } from cap:\n=> a', true).doc)
      .toBe('F.\n');
  });

  test('without the blank line, documents what follows instead', () => {
    const prog = program('---\nX.\n---\nconst x = 1\n=> x', true);

    expect(prog.doc).toBeNull();
    expect(/** @type {*} */ (prog.body).vars[0].doc).toBe('X.\n');
  });

  test('with nothing after it, documents nothing', () => {
    expect(errorOf(() => program('---\nF.\n---\n\n')))
      .toBe('p:1:1: A doc comment must be followed by what it documents.');
  });
});

describe('the `* args:` and `* returns:` section of a function\'s doc comment', () => {
  const funcOf = (/** @type {string} */ text) =>
    /** @type {*} */ (program(`${text}\n=> 1`, true).body).funcs[0];

  test('gives each argument its entry\'s text, and the function the rest', () => {
    const func = funcOf('---\nAdds.\n\n* args:\n  * a: The first,\n'
      + '    on two lines.\n\n    And a second paragraph.\n  * b: The second.\n'
      + '* returns: The sum,\n  on two lines.\n---\n'
      + 'unused fn add(a, -, ?b, ...-) => a + (b ?? 0)');

    expect(func.doc).toBe('Adds.\n');
    expect(func.resultDoc).toBe('The sum,\non two lines.\n');
    expect(func.args.map((/** @type {*} */ a) => a.doc)).toEqual([
      'The first,\non two lines.\n\nAnd a second paragraph.\n', null,
      'The second.\n', null
    ]);
  });

  test('takes the spaces and tabs off the ends of each line of an entry', () => {
    const func = funcOf('---\n* args:\n  * a:  The first, \t\n'
      + '    on two lines.\t\n* returns: \tR. \n---\nunused fn f(a) => a');

    expect(func.args[0].doc).toBe('The first,\non two lines.\n');
    expect(func.resultDoc).toBe('R.\n');
  });

  test('keeps the unpaired surrogates of the text, each of them as it is', () => {
    const func = funcOf('---\n\ud83d\n\n* args:\n  * a: \ude00\ud83d \n'
      + '    \ude00\n* returns: \ud83d\uffff\ude00\n---\n'
      + 'unused fn f(a) => a');

    expect(func.doc).toBe('\ud83d\n');
    expect(func.args[0].doc).toBe('\ude00\ud83d\n\ude00\n');
    // This is how a JS string has the two halves with nothing between them.
    expect(func.resultDoc).toBe('\ud83d\uffff\ude00\n');
  });

  test('an entry\'s text may have a list of its own', () => {
    const func = funcOf('---\n* args:\n  * opts: A record of:\n'
      + '    * width: The width.\n    * height: The height.\n---\n'
      + 'unused fn f(opts) => opts');

    expect(func.args[0].doc)
      .toBe('A record of:\n* width: The width.\n* height: The height.\n');
  });

  test('no section begins in a fenced code block', () => {
    const func = funcOf('---\nF.\n\n```\n* args:\n```\n\n~~~~\n'
      + '* returns: Shown.\n~~~\n~~~~\n\n* returns: R.\n---\n'
      + 'unused fn f() :: Int => 1');

    expect(func.doc).toBe(
      'F.\n\n```\n* args:\n```\n\n~~~~\n* returns: Shown.\n~~~\n~~~~\n');
    expect(func.resultDoc).toBe('R.\n');
  });

  test('a section begins only after a newline, not a `\\u2028`', () => {
    const func = funcOf('---\nF.\u2028* returns: R\u2029.\n---\n'
      + 'unused fn f() :: Int => 1');

    expect(func.doc).toBe('F.\u2028* returns: R\u2029.\n');
    expect(func.resultDoc).toBeNull();
    expect(funcOf('---\n* returns: R\u2028x.\n---\nunused fn f() :: Int => 1')
      .resultDoc).toBe('R\u2028x.\n');
  });

  test('names each argument by the name it binds', () => {
    const func = funcOf('---\nF.\n\n* args:\n  * a: A.\n  * b: B.\n'
      + '  * c: C.\n  * d: D.\n  * e: E.\n---\n'
      + 'unused fn f(a :: Int, unused ?b, unused ...c, unused k: d, '
      + 'unused ...: e) => a');

    expect(func.args.map((/** @type {*} */ a) => a.doc))
      .toEqual(['A.\n', 'B.\n', 'C.\n', 'D.\n', 'E.\n']);
  });

  test('names an argument as a reference to it is written', () => {
    const func = funcOf('---\nF.\n\n* args:\n  * #ident("a: b"): Odd.\n---\n'
      + 'unused fn f(unused #ident("a: b")) :: Int => 1');

    expect(func.args[0].doc).toBe('Odd.\n');
  });

  test('a doc comment of nothing but the section gives the function no `doc`', () => {
    const func = funcOf('---\n* args:\n  * a: A.\n---\nunused fn f(a) => a');

    expect(func.doc).toBeNull();
    expect(func.args[0].doc).toBe('A.\n');
  });

  test('`* returns:` alone, with no `* args:`, leaves the arguments as they are', () => {
    const func = funcOf('---\nF.\n* returns: One.\n---\nunused fn f(a) => a');

    expect(func.doc).toBe('F.\n');
    expect(func.resultDoc).toBe('One.\n');
    expect(func.args[0].doc).toBeNull();
  });

  test('in each kind of class member which is a function', () => {
    const member = (/** @type {string} */ name, /** @type {string} */ decl) =>
      `  ---\n  ${name}.\n\n  * args:\n    * ${name.toLowerCase()}: Arg.\n`
      + `  * returns: Result.\n  ---\n  ${decl}\n`;
    const cls = /** @type {*} */ (program('unused class C {\n'
      + member('M', 'public m(m) => m')
      + member('G', 'public "get g"() => 1').replace(/\n\n  \* args:\n.*\n/, '\n')
      + member('O', 'public "op +"(o) => o')
      + member('F', 'final public f(f) => f')
      + member('H', 'unused fn h(h) => h')
      + member('S', 'static public s(s) => s')
      + member('T', 'unused static fn t(t) => t')
      + '  unused const z\n'
      + '  ---\n  Makes one.\n\n  * args:\n    * z: Z.\n  ---\n'
      + '  constructor(z) {}\n'
      + '}', true).body).funcs[0];
    const docs = (/** @type {*} */ f) =>
      [f.doc, f.resultDoc, ...f.args.map((/** @type {*} */ a) => a.doc)];

    expect(cls.instanceMethods.map(docs)).toEqual([
      ['M.\n', 'Result.\n', 'Arg.\n'], ['G.\n', 'Result.\n'],
      ['O.\n', 'Result.\n', 'Arg.\n'], ['F.\n', 'Result.\n', 'Arg.\n']
    ]);
    expect(cls.instanceFuncs.map(docs)).toEqual([['H.\n', 'Result.\n', 'Arg.\n']]);
    expect(cls.staticMethods.map(docs)).toEqual([['S.\n', 'Result.\n', 'Arg.\n']]);
    expect(cls.staticFuncs.map(docs)).toEqual([['T.\n', 'Result.\n', 'Arg.\n']]);
    expect(docs(cls.instanceConstructor)).toEqual(['Makes one.\n', null, 'Z.\n']);
  });

  test('in the constructor of a class expression', () => {
    const vars = /** @type {*} */ (program('const C = class {\n'
      + '  unused const x\n'
      + '  ---\n  * args:\n    * x: X.\n  ---\n  constructor(x) {}\n}\n=> C',
    true).body).vars;

    expect(vars[0].expr.instanceConstructor.args[0].doc).toBe('X.\n');
  });

  test('`* returns:` where the parse cannot tell the result is `void`', () => {
    expect(funcOf('---\n* returns: One.\n---\n'
      + 'unused fn f() { return 1 }').doc).toBeNull();
    expect(funcOf('---\n* returns: One.\n---\n'
      + 'unused fn f() :: Int => 1').doc).toBeNull();
    expect(funcOf('---\n* returns: Maybe.\n---\n'
      + 'unused fn f() => ?(block b { break b 1 })').doc).toBeNull();
    expect(funcOf('---\n* returns: Never: it throws.\n---\n'
      + 'unused fn f() => throw #core.problem.Oops@1 {}').doc).toBeNull();
  });

  describe.each`
    label                       | guard
    ${'with no result guard'}   | ${''}
    ${'with a result guard'}    | ${' :: Int'}
  `('`* returns:` of a function whose body is a block, $label', ({ guard }) => {
    const THROW  = 'throw #core.problem.Oops@1 {}';
    const textOf = (/** @type {string} */ body) =>
      `---\n* returns: R.\n---\nunused fn f()${guard} ${body}`;

    test.each`
      label                                      | body
      ${'a `throw`'}                             | ${`{ ${THROW} }`}
      ${'a `throw` after another statement'}     | ${`{ [1].forEach(fn (-, -) {}); ${THROW} }`}
      ${'a `throw` in a declaration'}            | ${`{ unused const x = ${THROW} }`}
      ${'an `if` and `else` which throw'}        | ${`{ if (true) { ${THROW} } else { ${THROW} } }`}
      ${'a `try` and `catch` which throw'}       | ${`{ try { ${THROW} } catch { ${THROW} } }`}
      ${'a `try` which throws, and a `finally`'} | ${`{ try { ${THROW} } finally { unused const x = 1 } }`}
      ${'a `finally` which throws'}              | ${`{ try { unused const x = 1 } finally { ${THROW} } }`}
    `('is kept for one which plainly throws: $label', ({ body }) => {
      expect(funcOf(textOf(body)).resultDoc).toBe('R.\n');
    });

    test.each`
      label                                      | body
      ${'nothing'}                               | ${'{}'}
      ${'an `if` which throws, with no `else`'}  | ${`{ if (true) { ${THROW} } }`}
      ${'an `if` whose `else` does not throw'}   | ${`{ if (true) { ${THROW} } else { unused const x = 1 } }`}
      ${'a `catch` which does not throw'}        | ${`{ try { ${THROW} } catch { unused const x = 1 } }`}
      ${'a `while` loop which throws'}           | ${`{ while (true) { ${THROW} } }`}
      ${'a named block which throws'}            | ${`{ block b { if (true) { break b }; ${THROW} } }`}
      ${'a call of a function which throws'}     | ${`{ const g = fn () { ${THROW} }; g() }`}
    `('is an error for one which does not plainly throw: $label', ({ body }) => {
      // With a result guard, the guard's own error comes first.
      expect(errorOf(() => program(`${textOf(body)}\n=> 1`))).toBe(
        (guard === '')
          ? 'p:2:3: Cannot use `* returns:` in the doc comment of a function '
            + 'whose body has no result, which always produces `void`.'
          : 'p:4:22: Cannot give a result guard to a function whose body has '
            + 'no result.');
    });
  });

  test.each`
    label                           | body
    ${'a block with no result'}     | ${'{}'}
    ${'a block with `return` only'} | ${'{ return }'}
    ${'the expression `void`'}      | ${'=> void'}
    ${'an expression'}              | ${'=> 1'}
  `('`* returns:` is kept with a `:: ?<guard>` result, whatever the body is: $label', ({ body }) => {
    expect(funcOf('---\n* returns: R.\n---\n'
      + `unused fn f() :: ?Int ${body}`).resultDoc).toBe('R.\n');
  });

  test('`* returns:` in each kind of class member whose body plainly throws', () => {
    const stub = (/** @type {string} */ decl) =>
      `  ---\n  * returns: R.\n  ---\n  ${decl} { throw #core.problem.Oops@1 {} }\n`;
    const cls = /** @type {*} */ (program('unused class C {\n'
      + stub('public m()')
      + stub('unused fn h() :: Int')
      + stub('static public s() :: Int')
      + stub('unused static fn t()')
      + '}', true).body).funcs[0];

    expect([
      ...cls.instanceMethods, ...cls.instanceFuncs, ...cls.staticMethods,
      ...cls.staticFuncs
    ].map((f) => f.resultDoc)).toEqual(['R.\n', 'R.\n', 'R.\n', 'R.\n']);
  });

  test('`* returns:` is kept only with `docs: true`', () => {
    const func = /** @type {*} */ (program('---\n* returns: R.\n---\n'
      + 'unused fn f() :: Int => 1\n=> 1').body).funcs[0];

    expect(func.resultDoc).toBeNull();
    expect(func.doc).toBeNull();
  });

  test('errors in a CRLF source, in a doc comment indented with tabs, and after '
      + 'astral characters and templates are located in the source', () => {
    expect(errorOf(() => program('---\r\nA.\r\n\r\n* args:\r\n'
      + '  * b: B.\r\n---\r\nunused fn f(a) => a\r\n=> 1')))
      .toBe('p:5:5: Expected the argument `a` in `* args:`; got `b`.');
    expect(errorOf(() => program('unused class C {\n\t---\n\t* args:\n'
      + '\t  * b: B.\n\t---\n\tpublic m(a) => a\n}\n=> 1')))
      .toBe('p:4:6: Expected the argument `a` in `* args:`; got `b`.');
    expect(errorOf(() => program('const s = `\u{1F600}${1}\u{1F600}`\n'
      + '---\n* args:\n  * #ident("\u{1F600}"):\n---\n'
      + 'unused fn f(unused #ident("\u{1F600}")) => s\n=> 1')))
      .toBe('p:4:17: Expected text after `#ident("\u{1F600}"):` in `* args:`.');
  });

  test('errors come in the text\'s order', () => {
    // An entry's error, before one in the body.
    expect(errorOf(() => program('---\n* args:\n  * b: B.\n---\n'
      + 'unused fn f(a) { 1 +* }\n=> 1')))
      .toBe('p:3:5: Expected the argument `a` in `* args:`; got `b`.');
    // An entry's error, before one in `* returns:`.
    expect(errorOf(() => program('---\n* args:\n  * b: B.\n'
      + '* returns: R.\n---\nunused fn f(a) {}\n=> 1')))
      .toBe('p:3:5: Expected the argument `a` in `* args:`; got `b`.');
    // `* returns:` of a constructor or a `:: void` function, before an error
    // in the body.
    expect(errorOf(() => program('unused class C {\n  ---\n  * returns: R.\n'
      + '  ---\n  constructor() { 1 +* }\n}\n=> 1')))
      .toBe('p:3:5: Cannot use `* returns:` in the doc comment of a '
        + 'constructor, which always produces `void`.');
    expect(errorOf(() => program('---\n* returns: R.\n---\n'
      + 'unused fn f() :: void { 1 +* }\n=> 1')))
      .toBe('p:2:3: Cannot use `* returns:` in the doc comment of a function '
        + 'whose result guard is `:: void`, which always produces `void`.');
    // The form of the section, before an error in the argument list.
    expect(errorOf(() => program('---\n* args: a\n---\n'
      + 'unused fn f(a,, b) => a\n=> 1')))
      .toBe('p:2:9: Expected a line break after `* args:`; each argument\'s '
        + 'entry goes on a line of its own after it.');
  });

  test('a section is checked without `docs: true` too', () => {
    expect(errorOf(() => program('---\n* args:\n  * b: B.\n---\n'
      + 'unused fn f(a) => a\n=> 1')))
      .toBe('p:3:5: Expected the argument `a` in `* args:`; got `b`.');
  });

  test('a `* args:` line in the doc comment of a declaration is text', () => {
    const vars = /** @type {*} */ (program('---\n* args:\n---\n'
      + 'const f = fn (a) => a\n=> f(1)', true).body).vars;

    expect(vars[0].doc).toBe('* args:\n');
  });

  const fn  = (/** @type {string} */ section, decl = 'unused fn f(a, b) => a') =>
    `---\nF.\n\n${section}---\n${decl}\n=> 1`;
  const ctor = (/** @type {string} */ section, body = '{}') =>
    `unused class C {\n  ---\n${section}  ---\n  constructor() ${body}\n}\n=> 1`;

  test.each`
    label                                  | text                                                                 | message
    ${'an entry naming another argument'}  | ${fn('* args:\n  * a: A.\n  * c: C.\n')}                             | ${'p:6:5: Expected the argument `b` in `* args:`; got `c`.'}
    ${'an entry with its `?`'}             | ${fn('* args:\n  * a: A.\n  * ?b: B.\n', 'unused fn f(a, ?b) => a')} | ${'p:6:5: Expected the argument `b` in `* args:`, by its name alone; got `?b`.'}
    ${'an entry with its `...`'}           | ${fn('* args:\n  * ...a: A.\n', 'unused fn f(...a) => a')}            | ${'p:5:5: Expected the argument `a` in `* args:`, by its name alone; got `...a`.'}
    ${'an entry by its keyword'}           | ${fn('* args:\n  * k: A.\n', 'unused fn f(k: a) => a')}               | ${'p:5:5: Expected the argument `a` in `* args:`, by the name it binds, not its keyword; got `k`.'}
    ${'entries out of order'}              | ${fn('* args:\n  * b: B.\n  * a: A.\n')}                             | ${'p:5:5: Expected the argument `a` in `* args:`; got `b`, which comes after it.'}
    ${'an entry twice'}                    | ${fn('* args:\n  * a: A.\n  * a: A.\n')}                             | ${'p:6:5: Expected the argument `b` in `* args:`; got `a`, which has an entry already.'}
    ${'an entry for a placeholder'}        | ${fn('* args:\n  * a: A.\n  * -: B.\n', 'unused fn f(a, -) => a')}   | ${'p:6:5: Unexpected entry `-` in `* args:`; the function\'s last argument is `a`.'}
    ${'an argument with no entry'}         | ${fn('* args:\n  * a: A.\n')}                                         | ${'p:4:3: A doc comment\'s `* args:` must list every argument; it has no entry for `b`.'}
    ${'no argument to list'}               | ${fn('* args:\n', 'unused fn f(-) => 1')}                            | ${'p:4:3: Cannot use `* args:` in the doc comment of a function with no argument which binds a name.'}
    ${'an entry with no text'}             | ${fn('* args:\n  * a:\n  * b: B.\n')}                                | ${'p:5:7: Expected text after `a:` in `* args:`.'}
    ${'text after `* args:`'}              | ${fn('* args: a, b\n')}                                              | ${'p:4:9: Expected a line break after `* args:`; each argument\'s entry goes on a line of its own after it.'}
    ${'`* args:` with no entry first'}     | ${fn('* args:\n    a: A.\n')}                                         | ${'p:5:5: Expected an entry of `* args:`, `* <name>: <text>` indented by two spaces.'}
    ${'an entry\'s line short of four'}    | ${fn('* args:\n  * a: A,\n   more.\n  * b: B.\n')}                  | ${'p:6:4: Expected an entry of `* args:`, `* <name>: <text>` indented by two spaces, or a line of an entry\'s text, indented by four.'}
    ${'`* args:` twice'}                   | ${fn('* args:\n  * a: A.\n  * b: B.\n* args:\n')}                   | ${'p:7:3: Unexpected `* args:`; a doc comment has at most one, before any `* returns:`.'}
    ${'`* args:` after `* returns:`'}      | ${fn('* returns: R.\n* args:\n')}                                    | ${'p:5:3: Unexpected `* args:`; a doc comment has at most one, before any `* returns:`.'}
    ${'`* returns:` twice'}                | ${fn('* returns: R.\n* returns: S.\n')}                              | ${'p:5:3: Unexpected `* returns:`; a doc comment has at most one.'}
    ${'`* returns:` with no text'}         | ${fn('* returns:\n')}                                                | ${'p:4:11: Expected text after `* returns:`.'}
    ${'a line of `* returns:` short of two'} | ${fn('* returns: R,\n more.\n')}                                   | ${'p:5:1: A line of the text of `* returns:` must be indented by at least two spaces.'}
    ${'text after the section'}            | ${fn('* returns: R.\n\nMore.\n')}                                    | ${'p:6:1: Unexpected text after a doc comment\'s `* args:` or `* returns:` section, which ends the doc comment.'}
    ${'`* returns:`, no result'}           | ${fn('* returns: R.\n', 'unused fn f() {}')}                         | ${'p:4:3: Cannot use `* returns:` in the doc comment of a function whose body has no result, which always produces `void`.'}
    ${'`* returns:`, `:: void`'}           | ${fn('* returns: R.\n', 'unused fn f() :: void { return }')}         | ${'p:4:3: Cannot use `* returns:` in the doc comment of a function whose result guard is `:: void`, which always produces `void`.'}
    ${'`* returns:`, a `:: void` stub'}    | ${fn('* returns: R.\n', 'unused fn f() :: void { throw #core.problem.Oops@1 {} }')} | ${'p:4:3: Cannot use `* returns:` in the doc comment of a function whose result guard is `:: void`, which always produces `void`.'}
    ${'`* returns:`, a constructor stub'}  | ${ctor('  * returns: R.\n', '{ throw #core.problem.Oops@1 {} }')}    | ${'p:3:5: Cannot use `* returns:` in the doc comment of a constructor, which always produces `void`.'}
    ${'`* returns:`, a constructor'}       | ${ctor('  * returns: R.\n')}                                         | ${'p:3:5: Cannot use `* returns:` in the doc comment of a constructor, which always produces `void`.'}
    ${'an entry with no `:`'}              | ${fn('* args:\n  * a The a.\n')}                                     | ${'p:5:3: The entry of `a` in `* args:` must be written `* a: <text>`, with the name right after the `* ` and the `:` right after the name.'}
    ${'an entry with a space before `:`'}  | ${fn('* args:\n  * a : The a.\n')}                                   | ${'p:5:3: The entry of `a` in `* args:` must be written `* a: <text>`, with the name right after the `* ` and the `:` right after the name.'}
    ${'an entry with two spaces after `*`'} | ${fn('* args:\n  *  a: The a.\n')}                                  | ${'p:5:3: The entry of `a` in `* args:` must be written `* a: <text>`, with the name right after the `* ` and the `:` right after the name.'}
    ${'an entry of a name alone'}          | ${fn('* args:\n  * a\n')}                                             | ${'p:5:3: The entry of `a` in `* args:` must be written `* a: <text>`, with the name right after the `* ` and the `:` right after the name.'}
    ${'an entry with `...:`'}              | ${fn('* args:\n  * ...: g: G.\n', 'unused fn f(...: g) => g')}       | ${'p:5:5: Expected the argument `g` in `* args:`, by its name alone; got `...: g`.'}
    ${'an entry with `:?`'}                | ${fn('* args:\n  * :?k: K.\n', 'unused fn f(:?k) => k')}            | ${'p:5:5: Expected the argument `k` in `* args:`, by its name alone; got `:?k`.'}
    ${'an entry of an `#ident` name'}      | ${fn('* args:\n  * #ident("x:y"): X.\n', 'unused fn f(a) => a')}   | ${'p:5:5: Expected the argument `a` in `* args:`; got `#ident("x:y")`.'}
    ${'an entry of an `#ident` with `U+2028`'} | ${fn('* args:\n  * #ident("\\\u2028 b"): X.\n', 'unused fn f(a) => a')} | ${'p:5:5: Expected the argument `a` in `* args:`; got `#ident("\\\\u{2028} b")`.'}
    ${'an entry indented with a tab'}      | ${fn('* args:\n\t* a: A.\n')}                                        | ${'p:5:1: Cannot indent a line of a doc comment\'s `* args:` or `* returns:` section with a tab; indent it with spaces.'}
    ${'an entry\'s line with a tab'}       | ${fn('* args:\n  * a: A,\n  \tmore.\n')}                            | ${'p:6:3: Cannot indent a line of a doc comment\'s `* args:` or `* returns:` section with a tab; indent it with spaces.'}
    ${'`* returns:`, a `void` body'}       | ${fn('* returns: R.\n', 'unused fn f() => void')}                    | ${'p:4:3: Cannot use `* returns:` in the doc comment of a function whose body is `void`, which always produces `void`.'}
    ${'located past an indentation'}       | ${'unused class C {\n  ---\n  C.\n\n  * args:\n    * b: B.\n  ---\n  public m(a) => a\n}\n=> 1'} | ${'p:6:7: Expected the argument `a` in `* args:`; got `b`.'}
  `('$label', ({ text, message }) => {
    expect(errorOf(() => program(text))).toBe(message);
  });
});
