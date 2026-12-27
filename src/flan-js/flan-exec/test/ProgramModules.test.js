import { FabricArray, FabricRecord } from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import { ImportSources, ProgramModules, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/**
 * Makes a project whose modules' texts are in no file.
 *
 * @param {Record<string, string>} texts The texts, by name.
 * @param {?string} [name] The program's name, or `null` for none.
 * @returns {*} The project, and `asked`, the names which it has been asked for.
 */
function projectOf(texts, name = 'main') {
  const asked = [];

  return {
    asked,
    name,
    whyNoName: (name === null) ? 'the test says so' : null,
    texts:     {
      textElseNull: (which) => {
        asked.push(which);
        return texts[which] ?? null;
      },
      placeOf: (which) => `(${which})`
    }
  };
}

/**
 * Loads a program in a vat of its own.
 *
 * @param {string} text The program's text.
 * @param {?object} project The project, or `null` for none.
 * @returns {ProgramModules} The program, with its modules.
 */
const load = (text, project) => new ProgramModules(
  new Vat(ImportSources.CORE), FlanParser.parseProgram(text, 'p'),
  /** @type {*} */ (project));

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
      'a':        'import { y } from this:b\nexport const x = y + 1',
      'a.b':      'export const y = 1',
      'main.sub': 'import n from project:a\nexport fn f() => n.x + 1'
    });
    const text = 'import { x } from project:a\nimport { f } from this:sub\n'
      + '=> [x, f()]';

    expect(run(text, project)).toStrictEqual([2n, 3n]);
    expect(project.asked).toStrictEqual(['a', 'a.b', 'main.sub']);
  });

  test('evaluates nothing as it is loaded', () => {
    const loaded = load('import { x } from project:a\n=> x',
      projectOf({ a: 'export const x = [][0] ?? (throw #a.b@1 {})' }));

    expect(() => loaded.evaluateElseNull()).toThrow('#a.b@1{}');
  });

  test('gives the host the texts, to locate errors in', () => {
    const texts = new Map();
    const text  = 'import { x } from project:a.b\n=> x';

    expect(() => new ProgramModules(new Vat(ImportSources.CORE),
      FlanParser.parseProgram(text), projectOf({ 'a.b': '\n nope' }), texts))
      .toThrow(FlanRuntimeError);
    expect([...texts]).toStrictEqual([['project:a.b', '\n nope']]);
  });

  test('has one of its own of each module', () => {
    const text = 'import { C } from project:a\n=> { c: C }';
    const get  = () => /** @type {FabricRecord} */ (
      load(text, projectOf({ a: 'export class C {}' })).evaluateElseNull())
      .getElseNull('c');

    expect(get()).not.toBe(get());
  });

  test('may have a chain of them of any length', () => {
    const count = 3000;
    const texts = Object.fromEntries([...Array(count).keys()].map((i) =>
      [`m${i}`, `import { x: y } from project:m${i + 1}\nexport const x = y`]));

    texts[`m${count}`] = 'export const x = 5';

    expect(run('import { x } from project:m0\n=> [x]', projectOf(texts)))
      .toStrictEqual([5n]);
  });
});

describe('an export which is `void`', () => {
  const TEXT = 'import { x } from project:a\n=> [x]';

  test('is an error, for the first there is', () => {
    const a = 'export const ?x = 1\nexport const ?#ident("a b") = void\n'
      + 'export const ?z = void';

    expect(() => run(TEXT, projectOf({ a }))).toThrow(
      'project:a@27+27: Cannot export `#ident("a b")`: it is `void`, and an export must have a value.');
  });

  test('is none if it has a value, whatever that is', () => {
    const a = 'export const ?x = 1\nexport const ?exports = null\n'
      + 'export const voids = true';

    expect(run(TEXT, projectOf({ a }))).toStrictEqual([1n]);
  });
});

describe('the constructor', () => {
  test.each`
    what                           | text                                  | message
    ${'a module not there'}        | ${'import { x } from project:no'}     | ${'p@0+28: Cannot import from `project:no`: there is no `(no)`.'}
    ${'a submodule not there'}     | ${'import { x } from this:no'}        | ${'p@0+25: Cannot import from `this:no` (`project:main.no`): there is no `(main.no)`.'}
    ${'a name not exported'}       | ${'import { y: x } from project:a'}   | ${'Cannot import `y` from `project:a`: it has no `y`.'}
    ${'a namespace\'s, likewise'}  | ${'import n from project:a; const x = n.y'} | ${'Cannot import `n.y`: `project:a` has no `y`.'}
    ${'a cycle'}                   | ${'import { x } from project:c'}      | ${'project:d@0+30: Cannot import from `project:c`: that makes a cycle of imports, in which `project:c` imports `project:d`, which imports `project:c`.'}
    ${'a cycle after others'}      | ${'import { x } from project:h'}      | ${'project:d@0+30: Cannot import from `project:c`: that makes a cycle of imports, in which `project:c` imports `project:d`, which imports `project:c`.'}
    ${'the program itself'}        | ${'import { x } from project:main'}   | ${'p@0+30: Cannot import from `project:main`: that is the program itself, and not a module.'}
    ${'the program, by a module'}  | ${'import { x } from project:i'}      | ${'project:i@0+33: Cannot import from `project:main`: that is the program itself, and not a module.'}
    ${'a name which is unbound'}   | ${'import { x } from project:e'}      | ${'project:e@17+4: Unbound variable: `nope`.'}
    ${'a guard which is a `let`'}  | ${'import { x } from project:f'}      | ${'Cannot use `G` as a guard: it is a `let` variable.'}
    ${'an import of its own'}      | ${'import { x } from project:g'}      | ${'Cannot import from `sys:options`: no such source.'}
  `('throws for $what', ({ text, message }) => {
    const project = projectOf({
      a: 'export const x = 1',
      c: 'import { x: y } from project:d\nexport const x = y',
      d: 'import { x: y } from project:c\nexport const x = y',
      e: 'export const x = nope',
      f: 'let G = Int; G = Float; export const x :: G = 1',
      g: 'import { parse: x } from sys:options; export const y = x',
      h: 'import { x: y } from project:c\nexport const x = y',
      i: 'import { x: y } from project:main\nexport const x = y'
    });

    expect(() => load(`${text}\n=> x`, project)).toThrow(FlanRuntimeError);
    expect(() => load(`${text}\n=> x`, project)).toThrow(message);
  });

  test('throws for a module which is not well-formed', () => {
    const text = 'import { x } from project:a\n=> x';

    expect(() => load(text, projectOf({ a: '=> 1' }))).toThrow(FlanSyntaxError);
    expect(() => load(text, projectOf({ a: '=> 1' }))).toThrow(/^project:a:1:1: /);
  });

  test('throws for a module whose text cannot be read, with the reason', () => {
    const project = projectOf({});

    project.texts.textElseNull = () => {
      throw FlanRuntimeError.cannotRead('EIO');
    };

    expect(() => load('import { x } from project:a\n=> x', project))
      .toThrow('Cannot import from `project:a`: `(a)`: Cannot read: EIO.');
  });

  test('throws for an import by `this:` in a program with no name', () => {
    expect(() => load('import { x } from this:a\n=> x', projectOf({}, null)))
      .toThrow('Cannot import from `this:a`: the program has no name in its project, as the test says so.');
  });

  test('throws for an import from a module with no project', () => {
    expect(() => load('import { x } from project:a\n=> x', null))
      .toThrow('Cannot import from `project:a`: the program declares no project; ');
  });

  test('throws for arguments of the wrong classes', () => {
    const vat     = /** @type {*} */ (new Vat(ImportSources.CORE));
    const program = /** @type {*} */ (FlanParser.parseProgram(''));

    expect(() => new ProgramModules(program, program, null))
      .toThrow(FlanArgError);
    expect(() => new ProgramModules(vat, vat, null)).toThrow(FlanArgError);
  });
});
