import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { Utf8 } from '@this/util';

import { ProjectFiles } from '#p/ProjectFiles';

/**
 * Makes an I/O environment with some files.
 *
 * @param {Record<string, Uint8Array|string>} files The files' contents, by
 * path,
 *   or for one which cannot be opened, the host's error code.
 * @param {string} [currentDirectory] The path of the current directory.
 * @returns {object} The environment.
 */
const ioOf = (files, currentDirectory = '/home/x') => ({
  currentDirectory: () => currentDirectory,
  openSource:       (path) => {
    const content = files[path] ?? 'ENOENT';

    if (typeof content === 'string') {
      throw Object.assign(new Error('no'), { code: content });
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
    ${'/a'}      | ${'gen.fval1'}        | ${'./x/..'}    | ${'gen'}
  `('is `$name` for `$program` in `$current` with the root `$root`', ({ current, program, root, name }) => {
    const project = new ProjectFiles(ioOf({}, current), program, root);

    expect(project.name).toBe(name);
    expect(project.whyNoName).toBeNull();
  });

  test.each`
    program             | root       | why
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
    'tools/../no.flan':  'EACCES'
  };
  const project = new ProjectFiles(ioOf(files), 'tools/gen.flan', '..');

  test('reads the one file which the name maps to', () => {
    expect(project.placeOf('a.b')).toBe('tools/../a/b.flan');
    expect(project.textElseNull('a.b')).toBe('text');
  });

  test('gives `null` for a file which is not there', () => {
    expect(project.textElseNull('b')).toBeNull();
    expect(project.textElseNull('f.a')).toBeNull();
  });

  test('throws for one which cannot be opened', () => {
    expect(() => project.textElseNull('no')).toThrow(FlanRuntimeError);
    expect(() => project.textElseNull('no'))
      .toThrow('Cannot open file: EACCES.');
  });

  test('throws for one which is not UTF-8, located in the module', () => {
    expect(() => project.textElseNull('bad')).toThrow(FlanSyntaxError);
    expect(() => project.textElseNull('bad')).toThrow(/^project:bad:2:1: /);
  });
});

describe('rootProblemOf()', () => {
  test.each(['.', '..', 'a/b', './', ' '])('finds none with `%s`', (root) => {
    expect(ProjectFiles.rootProblemOf(root)).toBeNull();
  });

  test.each(['', '/', '/a'])('finds one with `%s`', (root) => {
    expect(ProjectFiles.rootProblemOf(root)).toBe(
      `A project's \`root\` must be a relative path, such as \`.\`; got \`"${root}"\`.`);
  });
});
