import { FlanSyntaxError } from '@this/error';
import { Project } from '@this/flan-ast';
import { Utf8 } from '@this/util';

import { ProjectFiles } from '#p/ProjectFiles';

/**
 * Makes an I/O environment with some files.
 *
 * @param {Record<string, Uint8Array|string|Error>} files The files' contents,
 *   by path, or for one which cannot be opened, the host's error code, or what
 *   opening it throws. Each directory of a path is there too.
 * @returns {object} The environment.
 */
const ioOf = (files) => {
  /** @type {Array<string>} */
  const asked = [];

  return {
    asked,
    kindOf: (path) => {
      const content = files[path];

      asked.push(path);

      // One which cannot be opened is there, unless its code says otherwise.
      if (content === 'ELOOP') {
        throw Object.assign(new Error('no'), { code: content });
      } else if (content !== undefined) {
        return 'other';
      }

      const start = path.endsWith('/') ? path : `${path}/`;

      return Object.keys(files).some((name) => name.startsWith(start))
        ? 'directory'
        : null;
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
  };
};

/** @type {Uint8Array} The bytes of the text `text`. */
const TEXT = Utf8.encode('text');

describe('isProjectFile()', () => {
  test.each`
    path                   | expected
    ${'project.flan'}      | ${true}
    ${'./project.flan'}    | ${true}
    ${'/a/project.fval1'}  | ${true}
    ${'project'}           | ${false}
    ${'project.txt'}       | ${false}
    ${'a-project.flan'}    | ${false}
    ${'project.flan/a'}    | ${false}
    ${'Project.flan'}      | ${false}
  `('is `$expected` for `$path`', ({ path, expected }) => {
    expect(ProjectFiles.isProjectFile(path)).toBe(expected);
  });
});

describe('programPathOf()', () => {
  const io = ioOf({
    'a/project.flan':  TEXT,
    'b/project.fval1': TEXT,
    'c/project.flan':  TEXT,
    'c/project.fval1': TEXT,
    'd/x.flan':        TEXT,
    'e/project.flan':  'ELOOP',
    'f':               'ELOOP'
  });

  test.each`
    path          | expected
    ${'a'}        | ${{ path: 'a/project.flan' }}
    ${'a/'}       | ${{ path: 'a/project.flan' }}
    ${'b'}        | ${{ path: 'b/project.fval1' }}
    ${'c'}        | ${{ path: 'c', why: 'Cannot run a directory with both `project.flan` and `project.fval1`.' }}
    ${'d/'}       | ${{ path: 'd/', why: 'Cannot run a directory with no `project.flan` or `project.fval1`.' }}
    ${'e'}        | ${{ path: 'e/project.flan', why: 'Cannot open file: ELOOP.' }}
    ${'d/x.flan'} | ${{ path: 'd/x.flan' }}
    ${'no'}       | ${{ path: 'no' }}
    ${'f'}        | ${{ path: 'f' }}
  `('is $expected for `$path`', ({ path, expected }) => {
    expect(ProjectFiles.programPathOf(io, path)).toStrictEqual(expected);
  });
});

describe('find()', () => {
  const files   = {
    'p/a.flan':              TEXT,
    'p/b/b.flan':            TEXT,
    'p/b/c.flan':            TEXT,
    'p/d/e.flan':            TEXT,
    'p/f.flan':              TEXT,
    'p/f/x':                 TEXT,
    'p/g/g.flan':            TEXT,
    'p/g/g/x':               TEXT,
    'p/h/project.fval1':     TEXT,
    'p/h/h.flan':            TEXT,
    'p/i.flan':              'ELOOP',
    'p/j':                   TEXT,
    'p/bad.flan':            new Uint8Array([0x0a, 0xff]),
    'p/no.flan':             'EACCES',
    'p/deep.flan':           new RangeError('Maximum call stack size exceeded')
  };
  const project = /** @type {*} */ (
    new ProjectFiles(ioOf(files), 'p/project.flan', null));

  test.each`
    name     | isDirectory | path
    ${'a'}   | ${false}    | ${'p/a.flan'}
    ${'b'}   | ${true}     | ${'p/b/b.flan'}
    ${'b.c'} | ${false}    | ${'p/b/c.flan'}
    ${'d.e'} | ${false}    | ${'p/d/e.flan'}
  `('finds the module `$name`', ({ name, isDirectory, path }) => {
    const found = project.find(name);

    expect(found.isDirectory).toBe(isDirectory);
    expect(found.path).toBe(path);
    expect(found.read()).toStrictEqual({ text: 'text', form: 'flanCode' });
  });

  test('finds a directory that is not a module', () => {
    const found = project.find('d');

    expect(found.isDirectory).toBe(true);
    expect(found.path).toBeNull();
    expect(found.read()).toStrictEqual({
      why: 'there is no `p/d/d.flan`, so the directory `p/d/` is not a module.'
    });
  });

  test.each`
    name     | why
    ${'z'}   | ${'there is no `p/z.flan` or directory `p/z/`.'}
    ${'j'}   | ${'there is no `p/j.flan` or directory `p/j/`.'}
    ${'d.z'} | ${'there is no `p/d/z.flan` or directory `p/d/z/`.'}
    ${'f'}   | ${'there are both a file and a directory for one name: `p/f.flan` and `p/f/`.'}
    ${'g'}   | ${'there are both a file and a directory for one name: `p/g/g.flan` and `p/g/g/`.'}
    ${'h'}   | ${'`p/h/` is the directory of another project, as it has a `project.fval1`.'}
  `('says why there is nothing for `$name`', ({ name, why }) => {
    expect(project.find(name)).toStrictEqual({ why });
  });

  test('says why, and that it is not known, where the host cannot tell', () => {
    expect(project.find('i')).toStrictEqual(
      { why: '`p/i.flan`: Cannot open file: ELOOP.', isUnknown: true });
  });

  test('is of the current directory, for a program there', () => {
    const io = ioOf({ 'a.flan': TEXT });

    expect(new ProjectFiles(io, 'project.flan', null).find('a'))
      .toMatchObject({ isDirectory: false });
    expect(io.asked).toStrictEqual(['a.flan', 'a']);
  });

  describe('what reads the text', () => {
    test('says why there is none', () => {
      expect(project.find('no').read()).toStrictEqual(
        { why: '`p/no.flan`: Cannot open file: EACCES.' });
    });

    test('throws a failure of the engine as it is', () => {
      expect(() => project.find('deep').read()).toThrow(files['p/deep.flan']);
    });

    test('throws for one which is not UTF-8, located in its file', () => {
      const read = () => project.find('bad').read();

      expect(read).toThrow(FlanSyntaxError);
      expect(read).toThrow(/^p[/]bad[.]flan:2:1: /);
    });
  });
});

describe('find(), with suffixes', () => {
  const files    = {
    'a.flan':    TEXT,
    'b.fval1':   TEXT,
    'c.flan':    TEXT,
    'c.fval1':   TEXT,
    'd.flan':    TEXT,
    'd.x':       'EACCES',
    'e/e.fval1': TEXT,
    'f/f.fval1': TEXT,
    'f/f.x':     TEXT,
    'h/x':       TEXT,
    'g.flan':    TEXT,
    'g.fval1':   TEXT,
    'g.x':       TEXT
  };
  const declared = new Project(new Map(
    [['.flan', 'flanCode'], ['.fval1', 'flanAst'], ['.x', 'flanCode']]));
  const project  = /** @type {*} */ (
    new ProjectFiles(ioOf(files), 'project.flan', declared));

  test.each`
    name   | form
    ${'a'} | ${'flanCode'}
    ${'b'} | ${'flanAst'}
    ${'e'} | ${'flanAst'}
  `('finds the one file for `$name`, read as its suffix says', ({ name, form }) => {
    expect(project.find(name).read()).toStrictEqual({ text: 'text', form });
  });

  test.each`
    name   | why
    ${'z'} | ${'there is no `z.flan`, `z.fval1`, `z.x`, or directory `z/`.'}
    ${'c'} | ${'there is more than one file for one name: `c.flan` and `c.fval1`.'}
    ${'d'} | ${'there is more than one file for one name: `d.flan` and `d.x`.'}
    ${'f'} | ${'there is more than one file for one name: `f/f.fval1` and `f/f.x`.'}
    ${'g'} | ${'there is more than one file for one name: `g.flan`, `g.fval1`, and `g.x`.'}
  `('says why there is nothing for `$name`', ({ name, why }) => {
    expect(project.find(name)).toStrictEqual({ why });
  });

  test('lists each file which there could be for a directory', () => {
    expect(project.find('h').read()).toStrictEqual({
      why: 'there is no `h/h.flan`, `h/h.fval1`, or `h/h.x`, so the directory `h/` is not a module.'
    });
  });

  test('says so for a path which a file cannot have, asking nothing', () => {
    const io  = ioOf({ 'a.\ufffd': TEXT });
    const odd = new Project(new Map([['.\ud800', 'flanCode']]));

    expect(new ProjectFiles(io, 'project.flan', odd).find('a'))
      .toStrictEqual({
        why: '`a.\\u{d800}`: Cannot open file: EILSEQ.', isUnknown: true
      });
    expect(io.asked).toStrictEqual([]);
  });
});
