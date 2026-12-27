import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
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
  openSource:       (path) => {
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

describe('name', () => {
  test.each`
    current      | program               | root           | name
    ${'/a'}      | ${'p.flan'}           | ${'.'}         | ${'p'}
    ${'/a'}      | ${'tools/gen.flan'}   | ${'..'}        | ${'tools.gen'}
    ${'/a/tools'} | ${'gen.flan'}        | ${'..'}        | ${'tools.gen'}
    ${'/a/b'}    | ${'../tools/gen.flan'} | ${'../'}     | ${'tools.gen'}
    ${'/z'}      | ${'/a/tools/gen.flan'} | ${'.//..'}   | ${'tools.gen'}
    ${'/a'}      | ${'gen'}              | ${'.'}         | ${'gen'}
    ${'/a'}      | ${'tools/gen.flan'}   | ${'/a'}        | ${'tools.gen'}
    ${'/z'}      | ${'/a/tools/gen.flan'} | ${'/a/b/../'} | ${'tools.gen'}
    ${'/a'}      | ${'gen.flan'}         | ${'/'}         | ${'a.gen'}
    ${'/a'}      | ${'gen.fval1'}        | ${'./x/..'}    | ${'gen'}
    ${'/a'}      | ${'gen.fval1'}        | ${'\ud800/..'} | ${'gen'}
  `('is `$name` for `$program` in `$current` with the root `$root`', ({ current, program, root, name }) => {
    const project = new ProjectFiles(ioOf({}, current), program, root);

    expect(project.name).toBe(name);
    expect(project.whyNoName).toBeNull();
  });

  test.each`
    program             | root       | why
    ${'x/y/p.flan'}     | ${'../other'} | ${'its file is not below the `root`'}
    ${'p.flan'}         | ${'/lib'}  | ${'its file is not below the `root`'}
    ${'p.flan'}         | ${'lib'}   | ${'its file is not below the `root`'}
    ${'lib.flan'}       | ${'lib'}   | ${'its file is not below the `root`'}
    ${'p.flan'}         | ${'p.flan'} | ${'its file is not below the `root`'}
    ${'my-p.flan'}      | ${'.'}     | ${'its path from the `root`, `my-p.flan`, is not one of identifiers'}
    ${'a.b.flan'}       | ${'.'}     | ${'its path from the `root`, `a.b.flan`, is not one of identifiers'}
    ${'.flan'}          | ${'.'}     | ${'its path from the `root`, `.flan`, is not one of identifiers'}
    ${'1/p.flan'}       | ${'..'}    | ${'its path from the `root`, `1/p.flan`, is not one of identifiers'}
  `('is `null` for `$program` with the root `$root`', ({ program, root, why }) => {
    const project = new ProjectFiles(ioOf({}), program, root);

    expect(project.name).toBeNull();
    expect(project.whyNoName).toBe(why);
  });
});

describe('textElseNull()', () => {
  const files   = {
    'tools/../a/b.flan': Utf8.encode('text'),
    'tools/../bad.flan': new Uint8Array([0x0a, 0xff]),
    'tools/../f/a.flan': 'ENOTDIR',
    'tools/../no.flan':  'EACCES',
    'tools/../deep.flan': new RangeError('Maximum call stack size exceeded')
  };
  const project = new ProjectFiles(ioOf(files), 'tools/gen.flan', '..');

  test('reads the one file which the name maps to', () => {
    expect(project.placeOf('a.b')).toBe('tools/../a/b.flan');
    expect(project.textElseNull('a.b', 'project:a.b')).toBe('text');
  });

  test('takes an absolute root as it is', () => {
    const at = (root) => new ProjectFiles(ioOf({}), 'tools/gen.flan', root);

    expect(at('/a').placeOf('b.c')).toBe('/a/b/c.flan');
    expect(at('/a/').placeOf('b')).toBe('/a/b.flan');
    expect(at('/').placeOf('b')).toBe('/b.flan');
  });

  test('gives `null` for a file which is not there', () => {
    expect(project.textElseNull('b', 'project:b')).toBeNull();
    expect(project.textElseNull('f.a', 'project:f.a')).toBeNull();
  });

  test('throws for one which cannot be opened', () => {
    expect(() => project.textElseNull('no', 'project:no')).toThrow(FlanRuntimeError);
    expect(() => project.textElseNull('no', 'project:no'))
      .toThrow('Cannot open file: EACCES.');
  });

  test('throws a failure of the engine as it is, and not for no file', () => {
    expect(() => project.textElseNull('deep', 'project:deep'))
      .toThrow(files['tools/../deep.flan']);
  });

  test('throws for a path which no file can have, opening none', () => {
    const io     = ioOf({ '\ufffd/a.flan': Utf8.encode('text') });
    const broken = new ProjectFiles(io, 'p.flan', '\ud800');

    expect(broken.placeOf('a')).toBe('\\u{d800}/a.flan');
    expect(() => broken.textElseNull('a', 'project:a'))
      .toThrow('Cannot open file: EILSEQ.');
  });

  test('throws for one which is not UTF-8, located in the module', () => {
    expect(() => project.textElseNull('bad', 'project:bad')).toThrow(FlanSyntaxError);
    expect(() => project.textElseNull('bad', 'project:bad')).toThrow(/^project:bad:2:1: /);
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
