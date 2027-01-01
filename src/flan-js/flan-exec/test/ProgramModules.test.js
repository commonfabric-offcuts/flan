import { FabricArray, FabricRecord } from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError, LineLocator
} from '@this/error';
import { ImportSources, ProgramModules, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/**
 * Makes a project whose modules' texts are not in files. A name which others
 * begin with is a directory's.
 *
 * @param {Record<string, string>} texts The texts, by name.
 * @returns {*} The project, and `asked`, the names which it has been asked for.
 */
function projectOf(texts) {
  const asked = [];

  return {
    asked,
    find: (which) => {
      const text        = texts[which] ?? null;
      const isDirectory =
        Object.keys(texts).some((name) => name.startsWith(`${which}.`));

      asked.push(which);

      if (text === 'unknown') {
        return { why: `\`(${which})\`: Cannot look.`, isUnknown: true };
      }

      if ((text === null) && !isDirectory) {
        return { why: `there is no \`(${which})\`.` };
      }

      const form = text?.startsWith('#') ? 'flanAst' : 'flanCode';

      return {
        isDirectory,
        path: (text === null) ? null : `(${which})`,
        read: () => {
          if (text === null) {
            return { why: 'the test has none.' };
          }

          return (text === 'unreadable')
            ? { why: 'Cannot read.' }
            : { text, form };
        }
      };
    }
  };
}

/**
 * Loads a program in a vat of its own.
 *
 * @param {string} text The program's text.
 * @param {?object} project Where the project's modules come from, or `null` for
 *   none.
 * @param {Map<string, LineLocator>} [locators] Where to put the locators of the
 *   modules' texts.
 * @param {?((problem: *) => void)} [onProblem] Function to call with each
 *   problem, or `null` (the default) to throw the first.
 * @returns {ProgramModules} The program, with its modules.
 */
function load(text, project, locators = new Map(), onProblem = null) {
  const loaded = new ProgramModules(new Vat(ImportSources.CORE),
    FlanParser.parseProgram(text, 'p'), (project !== null), locators, onProblem);

  if (project !== null) {
    loaded.loadFrom(/** @type {*} */ (project));
  }

  return loaded;
}

/**
 * Gets the texts which a program gives its host the locators of.
 *
 * @param {Map<string, LineLocator>} locators The locators, by path.
 * @returns {Array<[string, string]>} The texts, each after its path.
 */
function textsOf(locators) {
  return [...locators].map(([path, locator]) => [path, locator.text]);
}

/**
 * Gets what a program gives, as plain JS values.
 *
 * @param {string} text The program's text.
 * @param {object} project The project.
 * @returns {Array<bigint>} The elements of its result, an array of `int`s.
 */
function run(text, project) {
  const items  = /** @type {FabricArray} */ (
    load(text, project).evaluateElseNull()).items();
  const result = [];

  while (items.next()) {
    result.push(/** @type {*} */ (items.element).value);
  }

  return result;
}

describe('a program with modules', () => {
  test('gets what they export, whatever their texts come from', () => {
    const project = projectOf({
      'a':     'import { y } from this:b.c\nexport const x = y + 1',
      'a.b.c': 'import { z } from this:d\nexport const y = z',
      'a.b.d': 'export const z = 1',
      'e':     'import n from module:a\nexport fn f() => n.x + 1'
    });
    const text = 'import { x } from module:a\nimport { f } from this:e\n'
      + '=> [x, f()]';

    expect(run(text, project)).toStrictEqual([2n, 3n]);
    expect(project.asked).toStrictEqual(['a', 'a.b', 'a.b.c', 'a.b.d', 'e']);
  });

  test('is asked for just the names on the way to one, once each', () => {
    const project = projectOf({
      'a.b.x': 'export const x = 1',
      'a.b.y': 'import { x } from module:a.b.x\nexport const y = x',
      'a.c':   'nope'
    });
    const text = 'import { y } from module:a.b.y\nimport { x } from this:a.b.x\n'
      + '=> [x, y]';

    expect(run(text, project)).toStrictEqual([1n, 1n]);
    expect(project.asked).toStrictEqual(['a', 'a.b', 'a.b.y', 'a.b.x']);
  });

  test('evaluates nothing as it is loaded', () => {
    const loaded = load('import { x } from module:a\n=> x',
      projectOf({ a: 'export const x = [][0] ?? (throw #a.b@1 {})' }));

    expect(() => loaded.evaluateElseNull()).toThrow('#a.b@1{}');
  });

  test('gives the host the texts, to locate errors in', () => {
    const locators = new Map();
    const text     = 'import { x } from module:a.b\n=> x';

    expect(() => load(text, projectOf({ 'a.b': '\n nope' }), locators))
      .toThrow(FlanRuntimeError);
    expect(textsOf(locators)).toStrictEqual([['(a.b)', '\n nope']]);
  });

  test('gives the host the texts by name, of what is to run, once it is loaded', () => {
    const locators = new Map();
    const project  = projectOf({
      'a':   'export module b',
      'a.b': 'export const x = 1'
    });

    load('export module a; import { x } from project:a.b; x', project, locators);
    expect(textsOf(locators)).toStrictEqual([['project:a.b', 'export const x = 1']]);
  });

  test('shows the path of a module with escapes, in an error of its AST', () => {
    const project = {
      find: () => ({
        isDirectory: false,
        path:        'a\nb',
        read:        () => ({ text: '1', form: 'flanAst' })
      })
    };

    expect(() => load('import { x } from module:a; x', project))
      .toThrow('a\\u{a}b: At the root: Expected a Flan AST node; ');
  });

  test('has one of its own of each module', () => {
    const text = 'import { C } from module:a\n=> { c: C }';
    const get  = () => /** @type {FabricRecord} */ (
      load(text, projectOf({ a: 'export class C {}' })).evaluateElseNull())
      .getElseNull('c');

    expect(get()).not.toBe(get());
  });

  test('may import what the modules on the way export', () => {
    const project = projectOf({
      'a':     'export module b\nexport const x = [][0] ?? (throw #a.b@1 {})',
      'a.b':   'export module c',
      'a.b.c': 'export const x = 1'
    });
    const text = 'export module a\nimport { x } from project:a.b.c\n=> [x]';

    // Neither `a` nor `a.b` is evaluated.
    expect(run(text, project)).toStrictEqual([1n]);
    expect(project.asked).toStrictEqual(['a', 'a.b', 'a.b.c']);
  });

  test('has its locations by the names of modules, once it runs', () => {
    const boom  = 'import { x } from module:a.b\n=> x[@y]';
    const texts = { 'a.b': 'export const x = [][@y]' };

    // The path of the program's file is `p`, and that of the module's `(a.b)`.
    expect(() => load(boom, projectOf(texts)).evaluateElseNull())
      .toThrow('project:a.b@17+6: Index must be an `Int`; ');
    texts['a.b'] = 'export const x = [1]';
    expect(() => load(boom, projectOf(texts)).evaluateElseNull())
      .toThrow('project:project@32+5: Index must be an `Int`; ');
  });

  test('keeps the path which it is given, if it is not a project file', () => {
    expect(() => load('=> [1][@y]', null).evaluateElseNull())
      .toThrow('p@3+7: Index must be an `Int`; ');
  });

  test('may have a chain of them of any length', () => {
    const count = 3000;
    const texts = Object.fromEntries([...Array(count).keys()].map((i) =>
      [`m${i}`, `import { x: y } from module:m${i + 1}\nexport const x = y`]));

    texts[`m${count}`] = 'export const x = 5';

    expect(run('import { x } from module:m0\n=> [x]', projectOf(texts)))
      .toStrictEqual([5n]);
  });
});

describe('a module which is an AST', () => {
  const TEXT = 'import { x } from module:a\n=> [x]';

  /**
   * Makes the text of an AST which exports `x`.
   *
   * @param {string} expr The expression of `x`, as FVAL1.
   * @param {string} [rest] More of the fields of the `Program`.
   * @returns {string} The text.
   */
  const astOf = (expr, rest = ', exports: [@x]') =>
    '#core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { statements: [], '
      + `vars: [#core.flan.ast.VarDef@1 { name: @x, expr: ${expr} }] }${rest} }`;

  test('gives what it exports', () => {
    expect(run(TEXT, projectOf({ a: astOf('#core.flan.ast.Literal@1 { value: 5 }') })))
      .toStrictEqual([5n]);
  });

  test('has its locations by position, whatever path its spans have', () => {
    const a = astOf('#core.flan.ast.VarRef@1 { name: @nope, span: '
      + '{ path: "z", start: 3, length: 4 } }',
    ', exports: [@x], span: { path: "y", start: 1, length: 9 }');
    const locators = new Map();

    expect(() => load(TEXT, projectOf({ a }), locators))
      .toThrow('(a)@3+4: Unbound variable: `nope`.');
    expect(locators.size).toBe(0);
  });

  test.each`
    rest                              | message
    ${', exports: [@x], project: { suffixes: { ".x": @flanAst } }'} | ${'(a): At `project`: Cannot declare a project in a module: '}
    ${', nope: 1'}                    | ${'(a): At the root: Unexpected field `nope` in a `Program`.'}
    ${', exports: [@y]'}              | ${'(a): At `exports[0]`: Cannot export `y`: it is not defined at the program\'s top level.'}
  `('is an error with $rest', ({ rest, message }) => {
    const a = astOf('#core.flan.ast.Literal@1 { value: 5 }', rest);

    expect(() => load(TEXT, projectOf({ a }))).toThrow(message);
  });

  test('is an error with a result, with no `exports`', () => {
    const a = '#core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { '
      + 'statements: [], result: #core.flan.ast.Literal@1 { value: 1 } } }';

    expect(() => load(TEXT, projectOf({ a }))).toThrow(
      '(a): At the root: A module has no result at its top level.');
  });

  test('is an error if it is not FVAL1', () => {
    expect(() => load(TEXT, projectOf({ a: '#x@1' }))).toThrow(FlanSyntaxError);
    expect(() => load(TEXT, projectOf({ a: '#x@1' }))).toThrow(/^[(]a[)]:1:5: /);
  });
});

describe('the constructor', () => {
  test.each`
    what                           | text                                  | message
    ${'a module not there'}        | ${'import { x } from module:no'}     | ${'p@0+27: Cannot import from `module:no` (`project:no`): there is no `(no)`.'}
    ${'one by `this:` not there'}  | ${'import { x } from this:no'}        | ${'p@0+25: Cannot import from `this:no` (`project:no`): there is no `(no)`.'}
    ${'one in one not there'}      | ${'import { x } from this:no.x'}      | ${'p@0+27: Cannot import from `this:no.x` (`project:no.x`): there is no `(no)`.'}
    ${'a directory\'s other name'} | ${'import { x } from this:j.j'}       | ${'p@0+26: Cannot import from `this:j.j` (`project:j.j`): that would be a second name for the module `project:j`.'}
    ${'one below such a name'}     | ${'import { x } from module:j.j.k'}  | ${'p@0+30: Cannot import from `module:j.j.k` (`project:j.j.k`): `project:j.j` would be a second name for the module `project:j`.'}
    ${'one below a file'}          | ${'import { x } from module:a.k'}    | ${'p@0+28: Cannot import from `module:a.k` (`project:a.k`): `project:a` is the file `(a)`, with no modules in it.'}
    ${'a mere directory'}          | ${'import { x } from module:j.l'}    | ${'p@0+28: Cannot import from `module:j.l` (`project:j.l`): the test has none.'}
    ${'a name not exported'}       | ${'import { y: x } from module:a'}   | ${'Cannot import `y` from `module:a`: it has no `y`.'}
    ${'a namespace\'s, likewise'}  | ${'import n from module:a; const x = n.y'} | ${'Cannot import `n.y`: `module:a` has no `y`.'}
    ${'a cycle'}                   | ${'import { x } from module:c'}      | ${'(d)@0+29: Cannot import from `module:c` (`project:c`): that makes a cycle of imports, in which `project:c` imports `project:d`, which imports `project:c`.'}
    ${'a cycle after others'}      | ${'import { x } from module:h'}      | ${'(d)@0+29: Cannot import from `module:c` (`project:c`): that makes a cycle of imports, in which `project:c` imports `project:d`, which imports `project:c`.'}
    ${'the program itself'}        | ${'import { x } from this:project'}   | ${'p@0+30: Cannot import from `this:project` (`project:project`): that is the project file, and not a module.'}
    ${'one below that'}            | ${'import { x } from this:project.x'} | ${'p@0+32: Cannot import from `this:project.x` (`project:project.x`): `project:project` is the project file, and not a module.'}
    ${'the program, by a module'}  | ${'import { x } from module:i'}      | ${'(i)@0+35: Cannot import from `module:project` (`project:project`): that is the project file, and not a module.'}
    ${'a name which is unbound'}   | ${'import { x } from module:e'}      | ${'(e)@17+4: Unbound variable: `nope`.'}
    ${'a guard which is a `let`'}  | ${'import { x } from module:f'}      | ${'Cannot use `G` as a guard: it is a `let` variable.'}
    ${'an import of its own'}      | ${'import { x } from module:g'}      | ${'Cannot import from `sys:options`: no such source.'}
  `('throws for $what', ({ text, message }) => {
    const project = projectOf({
      'a':     'export const x = 1',
      'c':     'import { x: y } from module:d\nexport const x = y',
      'd':     'import { x: y } from module:c\nexport const x = y',
      'e':     'export const x = nope',
      'f':     'let G = Int; G = Float; export const x :: G = 1',
      'g':     'import { parse: x } from sys:options; export const y = x',
      'h':     'import { x: y } from module:c\nexport const x = y',
      'i':     'import { x: y } from module:project\nexport const x = y',
      'j':     '',
      'j.k':   '',
      'j.l.m': ''
    });

    expect(() => load(`${text}\n=> x`, project)).toThrow(FlanRuntimeError);
    expect(() => load(`${text}\n=> x`, project)).toThrow(message);
  });

  test.each`
    what                             | text                                               | message
    ${'one which is private'}        | ${'import n from project:a; n.x'}                  | ${'p@0+23: Cannot import from `project:a`: the project file does not export the module `a`; from here, use `module:a`.'}
    ${'a private one\'s'}            | ${'export module b; import n from project:b.d; n.x'} | ${'p@17+25: Cannot import from `project:b.d`: `project:b` does not export the module `d`.'}
    ${'the same, by `module:`'}      | ${'import n from module:b.d; n.x'}                 | ${'p@0+24: Cannot import from `module:b.d` (`project:b.d`): `project:b` does not export the module `d`.'}
    ${'one in a mere directory'}     | ${'import n from project:e.f; n.x'}                | ${'p@0+25: Cannot import from `project:e.f`: `project:e` is not a module, so what is in it is private to the project; from here, use `module:e.f`.'}
    ${'a private one, by a module'}  | ${'import n from module:b.g; n.x'}                 | ${'(b.g)@0+25: Cannot import from `project:b.d`: the project file does not export the module `b`; from here, use `module:d`.'}
    ${'an export not there'}         | ${'export module no'}                              | ${'p@0+16: Cannot export the module `project:no`: there is no `(no)`.'}
    ${'an export of a directory'}    | ${'export module e'}                               | ${'p@0+15: Cannot export the module `project:e`: the test has none.'}
    ${'one of the project file'}     | ${'export module project'}                         | ${'p@0+21: Cannot export the module `project:project`: that is the project file, and not a module.'}
    ${'one by a single file'}        | ${'import n from module:h; n.x'}                   | ${'(h)@0+15: Cannot export the module `project:h.a`: `project:h` is the file `(h)`, with no modules in it.'}
    ${'one not there, by module'}    | ${'import n from module:i; n.x'}                   | ${'(i)@0+16: Cannot export the module `project:i.no`: there is no `(i.no)`.'}
    ${'one by itself'}               | ${'import n from module:j; n.x'}                   | ${'(j)@0+15: Cannot export the module `project:j.j`: that would be a second name for the module `project:j`.'}
    ${'one on the way, not bound'}   | ${'import n from module:k.l; n.x'}                 | ${'(k)@16+4: Unbound variable: `nope`.'}
  `('throws for $what', ({ text, message }) => {
    const project = projectOf({
      'a':   'export const x = 1',
      'b':   'export module g',
      'b.d': 'export const x = 1',
      'b.g': 'import n from project:b.d; export const x = n.x',
      'e.f': 'export const x = 1',
      'h':   'export module a',
      'i':   'export module no',
      'i.a': '',
      'j':   'export module j',
      'j.a': '',
      'k':   'export module l\nnope',
      'k.l': 'export const x = 1'
    });

    expect(() => load(text, project)).toThrow(FlanRuntimeError);
    expect(() => load(text, project)).toThrow(message);
  });

  test.each`
    what                | text
    ${'by `project:`'}  | ${'export module a; import m from project:a; import n from project:a.b'}
    ${'by `module:`'}   | ${'import m from module:a; import n from module:a.b'}
  `('throws for a private one which is loaded already, $what', ({ text }) => {
    const project = projectOf({
      'a':   'import { x: y } from module:b; export const x = y',
      'a.b': 'export const x = 1'
    });

    expect(() => load(`${text}; [m.x, n.x]`, project))
      .toThrow('`project:a` does not export the module `b`.');
  });

  test('throws for a private one, if another on the way to it is not well-formed', () => {
    const project = projectOf({
      'a':     'export module b',
      'a.b':   'export const = 1',
      'a.b.c': 'export const x = 1'
    });

    expect(() => load('import n from project:a.b.c; n.x', project))
      .toThrow('p@0+27: Cannot import from `project:a.b.c`: the project file does not export the module `a`.');
  });

  test('suggests no import which could only make a cycle', () => {
    const load1 = (/** @type {string} */ source) => () =>
      load('import n from module:a; n.x', projectOf({
        'a':   'import { x: y } from module:b; export const x = y',
        'a.b': `import { x: y } from ${source}; export const x = y`,
        'a.c': 'export const x = 1'
      }));

    expect(load1('project:a.b')).toThrow(/does not export the module `a`[.]$/);
    expect(load1('project:a.c'))
      .toThrow(/does not export the module `a`; from here, use `module:c`[.]$/);
  });

  test('throws for a module which is not well-formed', () => {
    const text = 'import { x } from module:a\n=> x';

    expect(() => load(text, projectOf({ a: '=> 1' }))).toThrow(FlanSyntaxError);
    expect(() => load(text, projectOf({ a: '=> 1' }))).toThrow(/^[(]a[)]:1:1: /);
  });

  test('throws for a module whose text cannot be had, with the reason', () => {
    const why     = '`(a)`: Cannot read: EIO.';
    const project =
      { find: () => ({ isDirectory: false, path: '(a)', read: () => ({ why }) }) };

    expect(() => load('import { x } from module:a\n=> x', project))
      .toThrow('Cannot import from `module:a` (`project:a`): `(a)`: Cannot read: EIO.');
  });

  test('throws for an import from a module with no project', () => {
    expect(() => load('import { x } from module:a\n=> x', null))
      .toThrow('Cannot import from `module:a`: only the program in a `project.flan` or a `project.fval1` has modules.');
  });

  test('throws for arguments of the wrong classes', () => {
    const vat     = /** @type {*} */ (new Vat(ImportSources.CORE));
    const program = /** @type {*} */ (FlanParser.parseProgram(''));

    expect(() => new ProgramModules(program, program, false))
      .toThrow(FlanArgError);
    expect(() => new ProgramModules(vat, vat, false)).toThrow(FlanArgError);
    // @ts-expect-error: The library rejects it.
    expect(() => new ProgramModules(vat, program, null)).toThrow(FlanArgError);
  });
});

describe('the steps of the loading', () => {
  /**
   * Begins to load a project file.
   *
   * @param {string} text Its text.
   * @param {?((problem: *) => void)} [onProblem] As in {@link load}.
   * @returns {ProgramModules} The program, which is not loaded yet.
   */
  const begin = (text, onProblem = null) => new ProgramModules(
    new Vat(ImportSources.CORE), FlanParser.parseProgram(text, 'p'), true,
    new Map(), onProblem);

  const NEEDS_A = 'import { x } from module:a\n=> x';

  test('stop at each thing which is needed, in the order of the text', () => {
    const loaded = begin('export module c\nimport { x } from project:c.d\n'
      + 'import { y } from module:a\n=> [x, y]');

    expect(loaded.need).toStrictEqual({ name: 'c', what: 'kind' });
    loaded.addName('c', true, 'c/c');
    expect(loaded.need).toStrictEqual({ name: 'c.d', what: 'kind' });
    loaded.addName('c.d', false, 'c/d');
    expect(loaded.need).toStrictEqual({ name: 'c', what: 'module' });
    loaded.addModule('c', 'export module d', 'flanCode');
    expect(loaded.need).toStrictEqual({ name: 'c.d', what: 'module' });
    loaded.addModule('c.d', 'export const x = 1', 'flanCode');
    expect(loaded.need).toStrictEqual({ name: 'a', what: 'kind' });
    loaded.addName('a', false, 'a');
    expect(loaded.need).toStrictEqual({ name: 'a', what: 'module' });
    loaded.addModule('a', 'export const y = 2', 'flanCode');
    expect(loaded.need).toBeNull();
    expect(/** @type {*} */ (loaded.evaluateElseNull()).length).toBe(2);
  });

  test('need nothing for a program with no modules', () => {
    expect(begin('=> 1').need).toBeNull();
  });

  test('take just what is needed', () => {
    const loaded = begin(NEEDS_A);

    expect(() => loaded.addName('b', false, 'b')).toThrow(FlanArgError);
    expect(() => loaded.addModule('a', '', 'flanCode')).toThrow(FlanArgError);
    expect(() => loaded.fail('b', 'no.')).toThrow(FlanArgError);
    loaded.addName('a', false, 'a');
    expect(() => loaded.addName('a', false, 'a')).toThrow(FlanArgError);
    loaded.addModule('a', 'export const x = 1', 'flanCode');
    expect(() => loaded.fail('a', 'no.')).toThrow(FlanArgError);
  });

  test('end with what a failure is an error of', () => {
    const loaded = begin(NEEDS_A);

    expect(() => loaded.fail('a', 'nothing of it.')).toThrow(
      'p@0+26: Cannot import from `module:a` (`project:a`): nothing of it.');
    expect(loaded.need).toBeNull();

    const unread = begin(NEEDS_A);

    unread.addName('a', false, 'a');
    expect(() => unread.fail('a', 'no text.')).toThrow('no text.');

    const error = new FlanSyntaxError('Bad.', { path: 'a', line: 1, column: 2 });
    const bad   = begin(NEEDS_A);

    bad.addName('a', false, 'a');
    expect(() => bad.fail('a', error)).toThrow(error);
  });

  test('ask what else there is of a private name, but read nothing, for how else to import it', () => {
    const loaded = begin('import { x } from project:a.b.c\n=> x');

    loaded.addName('a', true, null, 'no module.');
    expect(loaded.need).toStrictEqual({ name: 'a.b', what: 'kind' });
    loaded.addName('a.b', true, null, 'no module.');
    expect(loaded.need).toStrictEqual({ name: 'a.b.c', what: 'kind' });
    expect(() => loaded.addName('a.b.c', false, 'c')).toThrow(
      /is private to the project; from here, use `module:a[.]b[.]c`[.]$/);

    const below = begin('import { x } from project:a.b\n=> x');

    below.addName('a', true, 'a');
    // What `a` exports would have to be read.
    expect(() => below.addName('a.b', false, 'b')).toThrow(
      /does not export the module `a`[.]$/);
  });

  test('end with a failure of the engine only after what is wrong with the imports', () => {
    const { prototype }      = Vat;
    const { prepareProgram } = prototype;
    const failure            = new RangeError('the stack is used up');
    const texts              = {
      a: 'import { x } from module:b\nexport const y = x',
      b: 'export const x = 1; nope'
    };
    /** @returns {*} The error of loading a program with those. */
    const errorOf            = () => {
      try {
        load('import { y } from module:a; y', projectOf(texts));
      } catch (e) {
        return e;
      }

      return null;
    };

    prototype.prepareProgram = function (program, ...rest) {
      if (program.span?.path === 'project:a') {
        throw failure;
      }

      return prepareProgram.call(this, program, ...rest);
    };

    try {
      expect(errorOf().message).toMatch(/Unbound variable: `nope`/);
      texts.b = 'export const z = 1';
      expect(errorOf().message).toMatch(/`module:b`: it has no `x`/);
      texts.b = 'export const x = 1';
      expect(errorOf()).toBe(failure);
    } finally {
      prototype.prepareProgram = prepareProgram;
    }
  });

  test('go on past a failure, if there is a function to call with it', () => {
    /** @type {Array<string>} */
    const problems = [];
    const loaded   = begin(
      'import { x } from module:a\nimport { y } from module:b\n=> [x, y]',
      (problem) => { problems.push(problem.catalogMessage); });

    loaded.fail('a', 'can not look.', true);
    expect(loaded.need).toStrictEqual({ name: 'b', what: 'kind' });
    loaded.fail('b', 'nothing.');
    expect(loaded.need).toBeNull();
    expect(problems).toStrictEqual([
      'Cannot import from `module:a` (`project:a`): can not look.',
      'Cannot import from `module:b` (`project:b`): nothing.'
    ]);
  });
});

describe('with a function to call with each problem', () => {
  /**
   * Loads a program, going on past each problem.
   *
   * @param {string} text The program's text.
   * @param {Record<string, string>} modules The texts of its modules, by name.
   * @returns {Array<string>} The problems, each as the path of the file which
   *   it is in and its message.
   */
  function problemsOf(text, modules) {
    /** @type {Array<string>} */
    const result = [];

    load(text, projectOf(modules), new Map(), (problem) => {
      result.push((problem instanceof FlanRuntimeError)
        ? `${problem.span?.path}: ${problem.catalogMessage}`
        : problem.message);
    });

    return result;
  }

  test('calls it with nothing where nothing is wrong', () => {
    expect(problemsOf('import { x } from module:a\n=> x',
      { a: 'export const x = [][@a]' })).toStrictEqual([]);
  });

  test('reports a module which cannot be read just once', () => {
    const text = 'import { x } from module:a\nimport { y } from this:a\n'
      + 'import { z } from module:b\n=> [x, y, z]';
    const why  = 'Cannot import from `module:a` (`project:a`): Cannot read.';

    expect(problemsOf(text, {
      a: 'unreadable',
      b: 'import { x } from module:a\nexport const z = x'
    })).toStrictEqual([`p: ${why}`]);
  });

  test('reports one which cannot be read, and is on the way to others, once', () => {
    const text = 'export module a\nimport { x } from project:a.b\n'
      + 'import { y } from project:a.c\nimport { z } from module:a\n'
      + '=> [x, y, z]';
    const rest = { 'a.b': 'export const x = 1', 'a.c': 'export const y = 1' };

    expect(problemsOf(text, { a: 'unreadable', ...rest }))
      .toStrictEqual(['p: Cannot import from `project:a.b`: Cannot read.']);
    expect(problemsOf(text, { a: '= 1', ...rest })).toStrictEqual([
      '(a):1:1: Unexpected token `=`; expected an expression.'
    ]);
  });

  test('reports what a module imports, whether or not the module is broken', () => {
    expect(problemsOf('import { x, no } from module:a\n=> [x, no]', {
      'a':   'import { y, z } from module:b\nexport const x = [y, z, nope]\nbreak',
      'a.b': 'export const y = 1'
    })).toStrictEqual([
      '(a):3:1: Cannot use `break` outside a loop.',
      '(a): Unbound variable: `nope`.',
      '(a): Cannot import `z` from `module:b`: it has no `z`.',
      'p: Cannot import `no` from `module:a`: it has no `no`.'
    ]);
  });

  test('reports a module which is not there where it is exported', () => {
    expect(problemsOf(
      'export module a\nimport { x } from project:a\n'
        + 'import { y } from module:a.b\nimport { z } from module:c\n=> [x, y, z]',
      { b: '' })).toStrictEqual([
      'p: Cannot export the module `project:a`: there is no `(a)`.',
      'p: Cannot import from `module:c` (`project:c`): there is no `(c)`.'
    ]);
  });

  // `a.b` is read only to tell whether `module:a.b.c` could be suggested.
  test('reports nothing of a module which is read only for a hint', () => {
    const modules = {
      'a': 'export module b', 'a.b': 'export module c\nnope\nbreak',
      'a.b.c': 'export const x = 1'
    };
    const cannot = 'p: Cannot import from `project:a.b.c`: the project file '
      + 'does not export the module `a`.';

    expect(problemsOf('import { x } from project:a.b.c\n=> x', modules))
      .toStrictEqual([cannot]);
    expect(problemsOf('import { x } from project:a.b.c\n'
      + 'import { y } from module:a.b\n=> [x, y]', modules))
      .toHaveLength(4);
  });

  test('reports each import which makes a cycle, and the names of it', () => {
    expect(problemsOf('import { x } from module:a\n=> x', {
      a: 'import { y } from module:b\nexport const x = y',
      b: 'import { x, z } from module:a\nimport { w } from module:b\n'
        + 'export const y = [x, z, w]'
    }).map((problem) => problem.replace(/that makes .*/, '...')))
      .toStrictEqual([
        '(b): Cannot import from `module:a` (`project:a`): ...',
        '(b): Cannot import from `module:b` (`project:b`): ...',
        '(b): Cannot import `z` from `module:a`: it has no `z`.',
        '(b): Cannot import `w` from `module:b`: it has no `w`.'
      ]);
  });

  test('reports a name just once for which it cannot be told what is there', () => {
    expect(problemsOf('import { x } from module:a\n'
      + 'import { y } from this:a.b\nimport { z } from project:a\n=> [x, y, z]',
    { a: 'unknown' })).toStrictEqual([
      'p: Cannot import from `module:a` (`project:a`): `(a)`: Cannot look.'
    ]);
  });

  test('reports no import of an export for which that cannot be told', () => {
    expect(problemsOf('import { a } from module:m.n\n'
      + 'import { b } from module:m\nimport { c } from project:m.n\n'
      + '=> [a, b, c]',
    { 'm': 'export module n\nexport const b = 1', 'm.n': 'unknown' }))
      .toStrictEqual([
        'p: Cannot import from `module:m.n` (`project:m.n`): `(m.n)`: Cannot look.'
      ]);
  });

  test('checks a module in a directory which is not one', () => {
    expect(problemsOf(
      'import d from module:d\nimport { y } from module:d.m\n=> [d.x, y]',
      {
        'd.m':   'import { z } from module:zork\nexport const y = z',
        'd.m.o': ''
      })).toStrictEqual([
      'p: Cannot import from `module:d` (`project:d`): the test has none.',
      '(d.m): Cannot import from `module:zork` (`project:d.m.zork`): there is no '
        + '`(d.m.zork)`.'
    ]);
  });

  test('reports a name whose first use is in a function, in its declaration', () => {
    const text = 'fn f() { const q = [q]; => q }\nfn g(a :: q) => a\n'
      + 'export const x = [f, g]';

    expect(problemsOf('import n from module:a\n=> n.x', { a: text }))
      .toStrictEqual([
        '(a):1:21: Cannot use `q` in its own declaration.',
        '(a): Unbound variable: `q`.'
      ]);
  });

  test('reports no import by `module:` in a directory meant as a module', () => {
    const modules = {
      'a.b':   'import { x } from module:no\nimport { y } from this:nor\n'
        + 'export const z = [x, y]',
      'a.c.d': 'import { x } from module:no\nexport const w = x'
    };
    const imports = 'import { z } from module:a.b\n'
      + 'import { w } from this:a.c.d\n';
    const nor     = '(a.b): Cannot import from `this:nor` (`project:a.nor`): '
      + 'there is no `(a.nor)`.';
    const no      = (/** @type {string} */ path) =>
      `(${path}): Cannot import from \`module:no\` (\`project:no\`): there is `
        + 'no `(no)`.';

    expect(problemsOf(
      `import n from module:a\n${imports}=> [n.x, z, w]`, modules))
      .toStrictEqual([
        'p: Cannot import from `module:a` (`project:a`): the test has none.',
        nor
      ]);
    expect(problemsOf(`export module a\n${imports}=> [z, w]`, modules)
      .slice(1)).toStrictEqual([]);

    // If nothing uses it as a module, `module:` begins from the project.
    expect(problemsOf(`${imports}=> [z, w]`, modules))
      .toStrictEqual([no('a.b'), nor, no('a.c.d')]);
  });

  test('reports each name which an import or a namespace lacks', () => {
    expect(problemsOf('import { x, y, z } from module:a\n'
      + 'import n from module:a\n=> [x, y, z, n.y, n.x, n.w]',
    { a: 'export const x = 1' })).toStrictEqual([
      'p: Cannot import `y` from `module:a`: it has no `y`.',
      'p: Cannot import `z` from `module:a`: it has no `z`.',
      'p: Cannot import `n.y`: `module:a` has no `y`.',
      'p: Cannot import `n.w`: `module:a` has no `w`.'
    ]);
  });

  test('reports a name which a source of the system lacks, once', () => {
    const text = 'import { nope } from core:base\n';

    expect(problemsOf(`${text}import n from module:a\n=> [nope, n.x]`,
      { a: `${text}export const x = nope` })).toStrictEqual([
      '(a): Cannot import `nope` from `core:base`: it has no `nope`.',
      'p: Cannot import `nope` from `core:base`: it has no `nope`.'
    ]);
  });

  test('reports each syntax error of a module, before what is wrong after it', () => {
    expect(problemsOf('import a from module:a\nimport { x } from module:b\n'
      + 'import { y } from module:no\n=> [a.x, x, y]', {
      a: 'const a = 1 1\n\nexport const b = nope\n\nexport const x = = 1',
      b: '#core.flan.ast.Program@1 {} 1\n\n1\n\n1 1'
    })).toStrictEqual([
      '(a):1:13: Unexpected token `1`; expected an expression operator or end of statement.',
      '(a):5:18: Unexpected token `=`; expected an expression.',
      '(b):1:29: Unexpected token `1` after the value.',
      'p: Cannot import from `module:no` (`project:no`): there is no `(no)`.'
    ]);
  });

  test('reports a module\'s unbound names before its bad exports', () => {
    expect(problemsOf('import n from module:a\n=> n.x', {
      'a':   'export module c\nexport const x = [nope, nor]',
      'a.b': ''
    })).toStrictEqual([
      '(a): Unbound variable: `nope`.', '(a): Unbound variable: `nor`.',
      '(a): Cannot export the module `project:a.c`: there is no `(a.c)`.'
    ]);
  });

  test('reports no guard which is a `let` in a class which breaks a rule', () => {
    const text = 'let g = 1; g = 2\nexport class C { public m(a :: g) => a; '
      + 'public m() => 1 }\nexport fn f(x :: g) => x';

    expect(problemsOf('import n from module:a\n=> [n.C, n.f]', { a: text }))
      .toStrictEqual([
        '(a):2:41: Cannot define method `m` twice.',
        '(a): Cannot use `g` as a guard: it is a `let` variable.'
      ]);
  });

  test('reports each guard which is a `let`, once', () => {
    expect(problemsOf(
      'let g = 1; g = 2\nclass C { const a :: g; constructor(a, b :: g) { b }; '
        + 'public m() => a }\nfn f(x :: g) :: g => x\n=> [C, f]', {}))
      .toStrictEqual(Array(4).fill(
        'p: Cannot use `g` as a guard: it is a `let` variable.'));
  });
});
