import { FlanSyntaxError } from '@this/error';
import { Project } from '@this/flan-ast';
import { Utf8 } from '@this/util';

import { ProjectFiles } from '#p/ProjectFiles';

/**
 * Makes an I/O environment with some files.
 *
 * @param {Record<string, Uint8Array|string|Error>} files The files' contents,
 *   by path, or for one which cannot be opened, the host's error code, or what
 *   opening it throws.
 * @param {string} [currentDirectory] The path of the current directory.
 * @returns {object} The environment.
 */
const ioOf = (files, currentDirectory = '/home/x') => ({
  currentDirectory: () => currentDirectory,
  checkSource:      (path) => {
    const content = files[path] ?? 'ENOENT';

    // One which cannot be opened is there, unless its code says otherwise.
    if ((typeof content === 'string')
        && ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(content)) {
      throw Object.assign(new Error('no'), { code: content });
    }
  },
  openSource: (path) => {
    const content = files[path] ?? 'ENOENT';

    if (typeof content === 'string') {
      throw Object.assign(new Error('no'), { code: content });
    } else if (content instanceof Error) {
      throw content;
    }

    let isRead = false;

    return {
      close: () => null,
      read:  (buffer) => {
        const count = isRead ? 0 : content.length;

        buffer.set(content.subarray(0, count));
        isRead = true;
        return count;
      }
    };
  }
});

/**
 * Makes the project of a program.
 *
 * @param {object} io The I/O environment.
 * @param {string} program The program's path.
 * @param {string} root The `root`.
 * @param {?object} [suffixes] The form of each suffix, or `null` for none.
 * @returns {ProjectFiles} The project.
 */
const projectOf = (io, program, root, suffixes = null) =>
  new ProjectFiles(io, program, new Project(root,
    (suffixes === null) ? null : new Map(Object.entries(suffixes))));

describe('name', () => {
  test.each`
    current       | program                | root           | name           | directory
    ${'/a'}       | ${'p.flan'}            | ${'.'}         | ${'p'}         | ${''}
    ${'/a'}       | ${'tools/gen.flan'}    | ${'..'}        | ${'tools.gen'} | ${'tools'}
    ${'/a/tools'} | ${'gen.flan'}          | ${'..'}        | ${'tools.gen'} | ${'tools'}
    ${'/a/b'}     | ${'../tools/gen.flan'} | ${'../'}       | ${'tools.gen'} | ${'tools'}
    ${'/z'}       | ${'/a/tools/gen.flan'} | ${'.//..'}     | ${'tools.gen'} | ${'tools'}
    ${'/a'}       | ${'gen'}               | ${'.'}         | ${null}        | ${''}
    ${'/a'}       | ${'gen.fval1'}         | ${'.'}         | ${null}        | ${''}
    ${'/a'}       | ${'tools/gen.flan'}    | ${'/a'}        | ${'tools.gen'} | ${'tools'}
    ${'/z'}       | ${'/a/tools/gen.flan'} | ${'/a/b/../'}  | ${'tools.gen'} | ${'tools'}
    ${'/a/b'}     | ${'gen.flan'}          | ${'/'}         | ${'a.b.gen'}   | ${'a.b'}
    ${'/a'}       | ${'gen.flan'}          | ${'./x/..'}    | ${'gen'}       | ${''}
    ${'/a'}       | ${'gen.flan'}          | ${'\ud800/..'} | ${'gen'}       | ${''}
    ${'/a'}       | ${'b/my-p.flan'}       | ${'..'}        | ${null}        | ${'b'}
    ${'/a'}       | ${'a.b.flan'}          | ${'.'}         | ${null}        | ${''}
    ${'/a'}       | ${'.flan'}             | ${'.'}         | ${null}        | ${''}
  `('is `$name` for `$program` in `$current` with the root `$root`, and its directory\'s is `$directory`', ({ current, program, root, name, directory }) => {
    const project = projectOf(ioOf({}, current), program, root);

    expect(project.name).toBe(name);
    expect(project.directory).toBe(directory);
    expect(project.whyNoDirectory).toBeNull();
  });

  test.each`
    program                | root        | why
    ${'x/y/p.flan'}        | ${'../other'} | ${'its file is not below the `root`'}
    ${'p.flan'}            | ${'/lib'}   | ${'its file is not below the `root`'}
    ${'p.flan'}            | ${'lib'}    | ${'its file is not below the `root`'}
    ${'lib.flan'}          | ${'lib'}    | ${'its file is not below the `root`'}
    ${'p.flan'}            | ${'p.flan'} | ${'its file is not below the `root`'}
    ${'1/p.flan'}          | ${'..'}     | ${'its path from the `root`, `1`, is not one of identifiers'}
    ${'a/my-tools/p.flan'} | ${'../..'}  | ${'its path from the `root`, `a/my-tools`, is not one of identifiers'}
  `('is `null` for `$program` with the root `$root`, as its directory\'s is', ({ program, root, why }) => {
    const project = projectOf(ioOf({}), program, root);

    expect(project.name).toBeNull();
    expect(project.directory).toBeNull();
    expect(project.whyNoDirectory).toBe(why);
  });
});

describe('name, with suffixes', () => {
  const SUFFIXES = { '.ast.flan': 'flanAst', '.flan': 'flanCode', '.x': 'flanCode' };

  test.each`
    program          | name
    ${'a.flan'}      | ${'a'}
    ${'a.ast.flan'}  | ${'a'}
    ${'a.x'}         | ${'a'}
    ${'b/a.x'}       | ${'b.a'}
  `('is `$name` for `$program`', ({ program, name }) => {
    expect(projectOf(ioOf({}), program, '/home/x', SUFFIXES).name).toBe(name);
  });

  test('is `null` for any other', () => {
    expect(projectOf(ioOf({}), 'a', '.', SUFFIXES).name).toBeNull();
    expect(projectOf(ioOf({}), 'a.fval1', '.', SUFFIXES).name).toBeNull();
    expect(projectOf(ioOf({}), '.x', '.', SUFFIXES).name).toBeNull();
    expect(projectOf(ioOf({}), 'a.x.y', '.', SUFFIXES).name).toBeNull();
    expect(projectOf(ioOf({}), 'a.flan', '.', { '.x': 'flanCode' }).name).toBeNull();
  });
});

describe('find()', () => {
  const files   = {
    'tools/../a/b.flan': Utf8.encode('text'),
    'tools/../bad.flan': new Uint8Array([0x0a, 0xff]),
    'tools/../f/a.flan': 'ENOTDIR',
    'tools/../no.flan':  'EACCES',
    'tools/../deep.flan': new RangeError('Maximum call stack size exceeded')
  };
  const project = projectOf(ioOf(files), 'tools/gen.flan', '..');

  test('reads the one file which the name maps to', () => {
    expect(project.find('a.b', 'project:a.b'))
      .toStrictEqual({ text: 'text', form: 'flanCode' });
  });

  test('takes an absolute root as it is', () => {
    const at = (root) => projectOf(ioOf({}), 'tools/gen.flan', root);

    expect(at('/a').find('b.c', '').why).toBe('there is no `/a/b/c.flan`.');
    expect(at('/a/').find('b', '').why).toBe('there is no `/a/b.flan`.');
    expect(at('/').find('b', '').why).toBe('there is no `/b.flan`.');
  });

  test.each`
    name     | why
    ${'b'}   | ${'there is no `tools/../b.flan`.'}
    ${'f.a'} | ${'there is no `tools/../f/a.flan`.'}
    ${'no'}  | ${'`tools/../no.flan`: Cannot open file: EACCES.'}
  `('says why there is none for `$name`', ({ name, why }) => {
    expect(project.find(name, `project:${name}`)).toStrictEqual({ why });
  });

  test('throws a failure of the engine as it is, and not for no file', () => {
    expect(() => project.find('deep', 'project:deep'))
      .toThrow(files['tools/../deep.flan']);
  });

  test('says so for a path which no file can have, opening none', () => {
    const io = ioOf({ '\ufffd/a.flan': Utf8.encode('text') });

    expect(projectOf(io, 'p.flan', '\ud800').find('a', 'project:a').why)
      .toBe('`\\u{d800}/a.flan`: Cannot open file: EILSEQ.');
  });

  test('throws for one which is not UTF-8, located in the module', () => {
    expect(() => project.find('bad', 'project:bad')).toThrow(FlanSyntaxError);
    expect(() => project.find('bad', 'project:bad')).toThrow(/^project:bad:2:1: /);
  });
});

describe('find(), with suffixes', () => {
  const text    = Utf8.encode('text');
  const files   = {
    './a.flan':  text,
    './b.fval1': text,
    './c.flan':  text,
    './c.fval1': text,
    './d.flan':  text,
    './d.x':     'EACCES',
    './e.x':     'EACCES',
    './f.fval1': 'ELOOP',
    './f.x':     text,
    './g.flan':  text,
    './g.fval1': text,
    './g.x':     text
  };
  const project = projectOf(ioOf(files), 'p.flan', '.',
    { '.flan': 'flanCode', '.fval1': 'flanAst', '.x': 'flanCode' });

  test('reads the one which is there, as its suffix says', () => {
    expect(project.find('a', '')).toStrictEqual({ text: 'text', form: 'flanCode' });
    expect(project.find('b', '')).toStrictEqual({ text: 'text', form: 'flanAst' });
  });

  test.each`
    name   | why
    ${'z'} | ${'there is no `./z.flan`, `./z.fval1`, or `./z.x`.'}
    ${'c'} | ${'there is more than one file for it: `./c.flan` and `./c.fval1`.'}
    ${'d'} | ${'there is more than one file for it: `./d.flan` and `./d.x`.'}
    ${'e'} | ${'`./e.x`: Cannot open file: EACCES.'}
    ${'f'} | ${'`./f.fval1`: Cannot open file: ELOOP.'}
    ${'g'} | ${'there is more than one file for it: `./g.flan`, `./g.fval1`, and `./g.x`.'}
  `('says why there is none for `$name`', ({ name, why }) => {
    expect(project.find(name, '')).toStrictEqual({ why });
  });
});

describe('rootProblemOf()', () => {
  test.each(['.', '..', 'a/b', './', ' ', '/', '/a'])('finds none with `%s`', (root) => {
    expect(ProjectFiles.rootProblemOf(root)).toBeNull();
  });

  test('finds one with an empty one', () => {
    expect(ProjectFiles.rootProblemOf('')).toBe(
      'A project\'s `root` must not be empty; write `.` for the directory of the program\'s file.');
  });
});
