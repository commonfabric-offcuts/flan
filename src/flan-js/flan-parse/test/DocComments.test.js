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
  + 'file, a `const`, `let`, function, or class statement, a '
  + 'class\'s member, or a function\'s parameter.';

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
    + '---\nAdds.\n---\n'
    + 'fn add(\n  ---\n  First.\n  ---\n  a,\n  ---\n  Second.\n  ---\n'
    + '  unused ?b,\n  ---\n  Key.\n  ---\n  unused k: kk,\n'
    + '  ---\n  Rest.\n  ---\n  unused ...: rest) => a\n'
    + '=> add(one)';

  test('with `docs: true`, as each node\'s `doc`', () => {
    const prog            = program(text, true);
    const { vars, funcs } = /** @type {*} */ (prog.body);

    expect(prog.doc).toBe('The file.\n');
    expect(vars.map((v) => v.doc)).toEqual(['One.\n', 'A variable.\n']);
    expect(funcs[0].doc).toBe('Adds.\n');
    expect(funcs[0].params.map((p) => p.doc))
      .toEqual(['First.\n', 'Second.\n', 'Key.\n', 'Rest.\n']);
  });

  test('without it, nowhere, and the AST is as with no doc comments', () => {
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

  test('on a parameter of a function expression', () => {
    const node = /** @type {*} */ (FlanParser.parseExpression(
      'fn (\n---\nThe x.\n---\nx) => x', null, { docs: true }));

    expect(node.params[0].doc).toBe('The x.\n');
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
      + '  => i\n'
      + '}\n'
      + '=> f(2)';
    const func = /** @type {*} */ (program(text, true).body).funcs[0];

    expect(func.doc).toBeNull();
    expect(docsIn(func).sort()).toEqual(['C.\n', 'G.\n', 'J.\n', 'K.\n']);
  });

  test('in a block, without `docs: true`, nowhere', () => {
    const text = 'fn f() {\n  ---\n  K.\n  ---\n  const k = 1\n  => k\n}\n'
      + '=> f()';
    const plain = 'fn f() {\n  const k = 1\n  => k\n}\n=> f()';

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
    ${'before a parameter list\'s `)`'}     | ${'fn f(a,\n---\nD.\n---\n) => a\n=> f(1)'}        | ${'p:2:1: A doc comment must be followed by what it documents.'}
    ${'a blank line before a parameter'}    | ${'fn f(\n---\nD.\n---\n\na) => a\n=> f(1)'}        | ${'p:2:1: Cannot have a blank line between a doc comment and what it documents.'}
    ${'not ending its line'}                | ${'const a = 1 --- 2\n=> a'}                        | ${'p:1:16: Expected a line break after the opening dashes of a doc comment.'}
    ${'three minus signs'}                  | ${'const a = ---1\n=> a'}                           | ${'p:1:14: Expected a line break after the opening dashes of a doc comment.'}
    ${'unterminated'}                       | ${'---\nD.\n'}                                      | ${'p:3:1: Unterminated doc comment.'}
    ${'a longer run of dashes'}             | ${'---\n----\n---\nconst a = 1\n=> a'}              | ${'p:2:1: Cannot begin a line of a doc comment with 4 dashes; the doc comment opens with 3.'}
    ${'a line short of the indentation'}    | ${'  ---\n  A.\n B.\n  ---\nconst a = 1\n=> a'}     | ${'p:3:1: A line of a doc comment must match the indentation of its closing dashes.'}
    ${'a control character'}                | ${'---\na\u0001b\n---\nconst a = 1\n=> a'}         | ${'p:2:2: Cannot have control character `\\u{1}` in a doc comment.'}
  `('$label', ({ text, message }) => {
    expect(errorOf(() => program(text))).toBe(message);
  });

  test('in a lone expression, outside a parameter list', () => {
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
