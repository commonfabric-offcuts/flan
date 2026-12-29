import { LimitedFiles } from '@this/cli-common';
import { FlanRuntimeError } from '@this/error';
import { MemoryTree } from 'flan-tester/unit/MemoryTree.js';

/**
 * Makes a host over a tree, which records what it is asked: each path which it
 * is asked about, and each which it is asked to open.
 *
 * @param {MemoryTree} tree The tree.
 * @param {object} [changes] Functions of the host's to use in place of the
 *   usual ones.
 * @returns {{ host: *, asked: Array<string>, opened: Array<string> }} The host,
 *   and the records.
 */
const hostOver = (tree, changes = {}) => {
  /** @type {Array<string>} */
  const asked  = [];
  /** @type {Array<string>} */
  const opened = [];
  const ask    = (/** @type {string} */ path) => {
    asked.push(path);
    return path;
  };
  const open   = (/** @type {string} */ text) => {
    opened.push(text);
    return {};
  };

  return {
    asked,
    opened,
    host: {
      currentDirectory: () => tree.currentDirectory(),
      entryAt:          (path) => tree.entryAt(ask(path)),
      identityOf:       (path) => tree.identityOf(ask(path)),
      realPathOf:       (path) => tree.realPathOf(ask(path)),
      openRealSource:   (path) => open(`read ${path}`),
      openRealOutput:   (path, append) =>
        open(`${append ? 'append' : 'write'} ${path}`),
      ...changes
    }
  };
};

/**
 * Makes the tree which most of the tests use: the directory `/a/b` to limit
 * things to, and what is around it.
 *
 * @returns {MemoryTree} The tree, whose current directory is `/a`.
 */
const makeTree = () => new MemoryTree('/a')
  .add('/a/b/file', 'file')
  .add('/a/b/in/deep', 'file')
  .add('/a/b/in/up', { link: '../file' })
  .add('/a/b/pipe', 'other')
  .add('/a/b/toFile', { link: 'in/deep' })
  .add('/a/b/toDir', { link: 'in' })
  .add('/a/b/toItself', { link: 'in/..' })
  .add('/a/b/toRootAndBack', { link: '/a/b/file' })
  .add('/a/b/toOut', { link: '../out/file' })
  .add('/a/b/toOutDir', { link: '/a/out' })
  .add('/a/b/toOutNothing', { link: '../out/nothing' })
  .add('/a/b/toNothing', { link: 'nothing' })
  .add('/a/b/toOutAndBack', { link: '../b/file' })
  .add('/a/b/toTool', { link: '../out/bin/tool' })
  .add('/a/b/round', { link: 'round' })
  .add('/a/b/toRoundOut', { link: '../out/round' })
  .add('/a/bc/file', 'file')
  .add('/a/out/file', 'file')
  .add('/a/out/bin/tool', { link: '../lib/tool' })
  .add('/a/out/lib/tool', 'file')
  .add('/a/out/round', { link: 'round' })
  .add('/a/out/toIn', { link: '../b' })
  .add('/a/toB', { link: 'b' });

/**
 * Makes limited files over a host.
 *
 * @param {string} [path] The directory's path.
 * @param {boolean} [followLinks] Whether links are followed out of it.
 * @param {MemoryTree} [tree] The tree.
 * @returns {{ files: LimitedFiles, host: *, asked: Array<string>,
 *   opened: Array<string> }} The files; and the host, with its records, which
 *   begin after the files are made.
 */
const limited = (path = 'b', followLinks = false, tree = makeTree()) => {
  const { host, asked, opened } = hostOver(tree);
  const files = LimitedFiles.subDirectoryOf(host, path, followLinks);

  asked.length = 0;

  return { files, host, asked, opened };
};

/**
 * Gets what `kindOf()` makes of a path, or the code of what it throws.
 *
 * @param {LimitedFiles} files The files.
 * @param {string} path The path.
 * @returns {?string} It.
 */
const kindOrCode = (files, path) => {
  try {
    return files.kindOf(path);
  } catch (e) {
    return e.code;
  }
};

/**
 * Checks that every use of a path fails with `EACCES`.
 *
 * @param {LimitedFiles} files The files.
 * @param {string} path The path.
 */
const expectOutside = (files, path) => {
  const failure = expect.objectContaining({ code: 'EACCES' });

  expect(() => files.kindOf(path)).toThrow(failure);
  expect(() => files.openSource(path)).toThrow(failure);
  expect(() => files.openOutput(path, false)).toThrow(failure);
  expect(() => files.openOutput(path, true)).toThrow(failure);
  expect(() => files.subDirectory(path, false)).toThrow(failure);
  expect(() => files.subDirectory(path, true)).toThrow(failure);
};

describe('the part of a path which is the directory\'s own', () => {
  test.each([
    ['b', 'b/file'],
    ['b', './b//./file'],
    ['b', '/a/b/file'],
    ['b', '/a/./b/file'],
    ['b/', 'b/file'],
    ['b/.', 'b/file'],
    ['./b', 'b/file'],
    ['/a/b', 'b/file'],
    ['/a/b', '/a/b/file'],
    ['.', 'b/file'],
    ['toB', 'toB/file'],
    ['toB', '/a/toB/file'],
    ['../a/b', '../a/b/file'],
    ['out/../b', 'out/../b/file'],
    ['b/toDir/..', 'b/toDir/../file'],
    ['b/toItself', 'b/toItself/file'],
    ['/', '/a/b/file']
  ])('given as `%s`, lets `%s` be reached', (directory, path) => {
    for (const followLinks of [false, true]) {
      expect(limited(directory, followLinks).files.kindOf(path)).toBe('file');
    }
  });

  test.each([
    ['b', '/'],
    ['b', '.'],
    ['b', '..'],
    ['b', 'bc'],
    ['b', 'bc/file'],
    ['b', 'out/file'],
    ['b', 'nothing'],
    ['b', '/nothing'],
    ['b', '/b/file'],
    // By other ways to the directory.
    ['b', 'toB/file'],
    ['b', 'out/toIn/file'],
    ['b', 'out/../b/file'],
    ['b', 'nothing/../b/file'],
    ['b', '../a/b/file'],
    ['toB', 'b/file'],
    ['out/../b', 'b/file'],
    ['b/toItself', 'b/file']
  ])('given as `%s`, has `%s` be refused, with nothing asked of the host', (directory, path) => {
    for (const followLinks of [false, true]) {
      const { files, asked, opened } = limited(directory, followLinks);

      expectOutside(files, path);
      expect(asked).toStrictEqual([]);
      expect(opened).toStrictEqual([]);
    }
  });

  test('is made absolute by the current directory at each use', () => {
    const tree      = makeTree();
    const { files } = limited('b', false, tree);

    tree.changeDirectory('/a/b');
    expect(files.kindOf('file')).toBe('file');
    expect(files.kindOf('/a/b/file')).toBe('file');
    expect(files.kindOf('b/file')).toBeNull();
    expect(kindOrCode(files, '../b/file')).toBe('EACCES');

    tree.changeDirectory('/a/b/in');
    expect(files.kindOf('deep')).toBe('file');
    expect(files.kindOf('../file')).toBe('file');
    expect(kindOrCode(files, '../../b/file')).toBe('EACCES');

    tree.changeDirectory('/a/out');
    expect(kindOrCode(files, 'b/file')).toBe('EACCES');
    expect(files.kindOf('/a/b/file')).toBe('file');
  });

  test('has everything be refused once it leads elsewhere', () => {
    for (const followLinks of [false, true]) {
      const tree                     = makeTree();
      const { files, asked, opened } = limited('toB', followLinks, tree);

      expect(files.kindOf('toB/file')).toBe('file');

      asked.length = 0;
      tree.add('toB', { link: 'out' });
      expectOutside(files, 'toB/file');
      expectOutside(files, 'toB');
      expect(new Set(asked)).toStrictEqual(new Set(['/a/toB']));
      expect(opened).toStrictEqual([]);

      tree.add('toB', { link: 'nothing' });
      expectOutside(files, 'toB/file');

      tree.add('toB', { link: 'b/.' });
      expect(files.kindOf('toB/file')).toBe('file');
    }
  });

  test('has everything be refused once another directory is there', () => {
    for (const followLinks of [false, true]) {
      const tree              = makeTree();
      const { files, opened } = limited('b', followLinks, tree);

      tree.remove('/a/b');
      expectOutside(files, 'b');
      expectOutside(files, 'b/file');
      tree.add('/a/b/file', 'file');
      expectOutside(files, 'b');
      expectOutside(files, 'b/file');
      expect(opened).toStrictEqual([]);
    }
  });

  test('has a relative path be refused if there is no current directory', () => {
    const tree     = makeTree();
    let   isGone   = false;
    const { host } = hostOver(tree, {
      currentDirectory: () => {
        if (isGone) {
          throw MemoryTree.failure('ENOENT');
        }
        return tree.currentDirectory();
      }
    });
    const files = LimitedFiles.subDirectoryOf(host, 'b', false);

    isGone = true;
    expect(kindOrCode(files, 'b/file')).toBe('EACCES');
    expect(files.kindOf('/a/b/file')).toBe('file');
  });
});

describe('the rest of a path', () => {
  test.each([
    ['b', 'directory'],
    ['b/', 'directory'],
    ['b/.', 'directory'],
    ['b/in/..', 'directory'],
    ['b/toItself', 'directory'],
    ['b/file', 'file'],
    ['b/in/deep', 'file'],
    ['b/pipe', 'other'],
    ['b/toFile', 'file'],
    ['b/toDir/deep', 'file'],
    ['b/toDir/', 'directory'],
    ['b/toDir/../file', 'file'],
    ['b/in/up', 'file'],
    ['b/in/../in/../file', 'file'],
    ['', null],
    ['b/nothing', null],
    ['b/nothing/more', null],
    ['b/nothing/..', null],
    ['b/nothing/../..', null],
    ['b/file/', null],
    ['b/file/.', null],
    ['b/file/more', null],
    ['b/file/..', null],
    ['b/toFile/', null],
    ['b/toNothing', null],
    ['b/round', 'ELOOP'],
    ['b/round/..', 'ELOOP'],
    ['b/\0', 'EINVAL'],
    ['out/\0', 'EINVAL']
  ])('has what the host has at `%s`, and asks only about what is there', (path, expected) => {
    const { files, asked } = limited();

    expect(kindOrCode(files, path)).toBe(expected);

    for (const one of asked) {
      expect([path, '/a/b'].includes(one) || one.startsWith('/a/b/')).toBe(true);
      expect(one).not.toBe('/a/b/..');
    }
  });

  test.each([
    ['b/..'],
    ['b/../'],
    ['b/../b/file'],
    ['b/../out/file'],
    ['b/../bc/file'],
    ['b/in/../..'],
    ['b/in/../../b/file'],
    ['b/toDir/../../b/file'],
    ['b/../../../../../a/b/file'],
    ['b/toOut'],
    ['b/toOutNothing'],
    ['b/toOutAndBack'],
    ['b/toRoundOut'],
    ['b/toTool'],
    // Links to a path from the root.
    ['b/toRootAndBack'],
    ['b/toOutDir'],
    ['b/toOutDir/file'],
    ['b/toOutDir/nothing'],
    ['b/toOutDir/../b/file']
  ])('is refused as soon as it goes above the directory, for `%s`', (path) => {
    const { files, asked, opened } = limited();

    expectOutside(files, path);
    expect(opened).toStrictEqual([]);

    for (const one of asked) {
      expect((one === '/a/b') || one.startsWith('/a/b/')).toBe(true);
      expect(one).not.toBe('/a/b/..');
    }
  });

  test('can\'t go above the root', () => {
    const { files } = limited('/');

    expect(files.kindOf('/a/toB/file')).toBe('file');
    expect(files.kindOf('/a/b/toOut')).toBe('file');
    expect(kindOrCode(files, '/..')).toBe('EACCES');
    expect(kindOrCode(files, '/a/b/toRootAndBack')).toBe('EACCES');
  });
});

describe('with links followed', () => {
  test.each([
    ['b/file', 'file'],
    ['b/toOut', 'file'],
    ['b/toOutDir', 'directory'],
    ['b/toOutDir/file', 'file'],
    ['b/toOutDir/./lib/tool', 'file'],
    ['b/toRootAndBack', 'file'],
    ['b/toOutAndBack', 'file'],
    // A link out, to a link with a `..` in it.
    ['b/toTool', 'file'],
    ['b/toOutDir/bin/tool', 'file'],
    ['b/toOutDir/toIn/file', 'file'],
    ['b/toOutDir/toIn/in/../file', 'file'],
    ['b/toOutNothing', null],
    ['b/toOutDir/nothing', null],
    ['b/toRoundOut', 'ELOOP']
  ])('has what the host has at `%s`', (path, expected) => {
    expect(kindOrCode(limited('b', true).files, path)).toBe(expected);
  });

  test.each([
    ['b/..'],
    ['b/../b/file'],
    ['b/../out/file'],
    ['b/in/../../out/file'],
    // Up from where a link led.
    ['b/toOutDir/..'],
    ['b/toOutDir/../out/file'],
    ['b/toOutDir/../b/file'],
    ['b/toOutDir/bin/..'],
    ['b/toOutDir/bin/../file'],
    ['b/toOutDir/toIn/../out/file']
  ])('refuses a `..` in the path itself from outside, or to there, for `%s`', (path) => {
    const { files, opened } = limited('b', true);

    expectOutside(files, path);
    expect(opened).toStrictEqual([]);
  });

  test('opens what the links lead to', () => {
    const { files, opened } = limited('b', true);

    files.openSource('b/toTool');
    files.openOutput('b/toOut', false);
    files.openOutput('b/toOutNothing', false);
    expect(opened).toStrictEqual([
      'read /a/out/lib/tool', 'write /a/out/file', 'write /a/out/nothing'
    ]);
  });
});

describe('opening', () => {
  test('is by the real path which was found', () => {
    const { files, opened } = limited();

    files.openSource('b/toDir/deep');
    files.openOutput('b/toFile', false);
    files.openOutput('b/in/up', true);
    expect(opened).toStrictEqual([
      'read /a/b/in/deep', 'write /a/b/in/deep', 'append /a/b/file'
    ]);
  });

  test('to write makes a new file where the path leads', () => {
    const { files, opened } = limited();

    files.openOutput('b/new', false);
    files.openOutput('b/toDir/new', false);
    files.openOutput('b/toNothing', false);
    files.openOutput('b/new/', false);
    expect(opened).toStrictEqual([
      'write /a/b/new', 'write /a/b/in/new', 'write /a/b/nothing',
      'write /a/b/new/'
    ]);
  });

  test.each([
    ['', 'ENOENT'],
    ['b/no/new', 'ENOENT'],
    ['b/new/..', 'ENOENT'],
    // A `..` or a `.` of a file isn't the file.
    ['b/file/..', 'ENOTDIR'],
    ['b/file/.', 'ENOTDIR'],
    ['b/file/../file', 'ENOTDIR'],
    ['b/round', 'ELOOP'],
    ['b\0', 'EINVAL']
  ])('to write opens nothing at `%s`', (path, code) => {
    const { files, opened } = limited();

    expect(() => files.openOutput(path, false))
      .toThrow(expect.objectContaining({ code }));
    expect(opened).toStrictEqual([]);
  });

  test('to read is a failure where there is nothing', () => {
    const { files } = limited();

    expect(() => files.openSource('b/new'))
      .toThrow(expect.objectContaining({ code: 'ENOENT' }));
    expect(() => files.openSource(''))
      .toThrow(expect.objectContaining({ code: 'ENOENT' }));
  });

  test('to write is `EISDIR` for a directory, by any path', () => {
    const { files, opened } = limited('b', true, makeTree()
      .add('/a/b/toRoot', { link: '/.' }));

    for (const path of ['b', 'b/', 'b/in', 'b/toOutDir', 'b/toRoot']) {
      expect(() => files.openOutput(path, false))
        .toThrow(expect.objectContaining({ code: 'EISDIR' }));
    }

    expect(opened).toStrictEqual([]);
  });

  test('gives the host what to check the real path with', () => {
    /** @type {Array<(path: string) => boolean>} */
    const checks   = [];
    const tree     = makeTree();
    const { host } = hostOver(tree, {
      openRealSource: (path_unused, isAllowed) => { checks.push(isAllowed); },
      openRealOutput: (path_unused, append_unused, isAllowed) => {
        checks.push(isAllowed);
      }
    });
    const files    = LimitedFiles.subDirectoryOf(host, 'b', false);

    files.openSource('b/file');
    files.openOutput('b/file', true);
    expect(checks.length).toBe(2);

    for (const isAllowed of checks) {
      expect(['/a/b', '/a/b/x', '/a/bc', '/a', '/'].map(isAllowed))
        .toStrictEqual([true, true, false, false, false]);
    }

    // Another directory at the limited one's path.
    tree.remove('/a/b');
    tree.add('/a/b', 'directory');

    for (const isAllowed of checks) {
      expect(isAllowed('/a/b/x')).toBe(false);
    }
  });
});

describe('limits together', () => {
  /**
   * Makes files with two limits.
   *
   * @param {[string, boolean]} first The first one's directory, and whether
   *   links are followed out of it.
   * @param {[string, boolean]} second The same of the second.
   * @param {MemoryTree} [tree] The tree.
   * @returns {LimitedFiles} The files.
   */
  const both = (first, second, tree = makeTree()) =>
    LimitedFiles.subDirectoryOf(hostOver(tree).host, ...first)
      .subDirectory(...second);

  test.each([
    [false, false], [false, true], [true, false], [true, true]
  ])('are both kept to, with `followLinks` as %s and then %s', (one, two) => {
    const files = both(['b', one], ['b/in', two]);

    expect(files.kindOf('b/in/deep')).toBe('file');
    expect(files.kindOf('b/in')).toBe('directory');
    expect(files.kindOf('b/in/nothing')).toBeNull();
    expectOutside(files, 'b/file');
    expectOutside(files, 'b/in/../file');
    expectOutside(files, 'b/toDir/deep');
    expectOutside(files, 'out/file');
  });

  test('keep a link to the narrower one, unless that one follows links', () => {
    expect(kindOrCode(both(['b', false], ['b/in', false]), 'b/in/up'))
      .toBe('EACCES');
    expect(kindOrCode(both(['b', true], ['b/in', false]), 'b/in/up'))
      .toBe('EACCES');
    expect(both(['b', false], ['b/in', true]).kindOf('b/in/up')).toBe('file');
  });

  test('keep a link to the wider one', () => {
    const tree = makeTree().add('/a/b/in/toOut', { link: '../../out/file' });

    expect(kindOrCode(both(['b', false], ['b/in', true], tree), 'b/in/toOut'))
      .toBe('EACCES');
    expect(both(['b', true], ['b/in', true], tree).kindOf('b/in/toOut'))
      .toBe('file');
  });

  test('can be to where a link of the first leads', () => {
    const files = both(['b', true], ['b/toOutDir', false]);

    expect(files.kindOf('b/toOutDir/file')).toBe('file');
    expect(kindOrCode(files, 'out/file')).toBe('EACCES');
    expect(kindOrCode(files, 'b/toOutDir/toIn/file')).toBe('EACCES');
    // Without the first limit, this one would be fine.
    expect(kindOrCode(files, 'b/toOutDir/bin/../file')).toBe('EACCES');
  });

  test('can be to one directory twice', () => {
    const files = both(['b', false], ['b/.', false]);

    expect(files.kindOf('b')).toBe('directory');
    expect(files.kindOf('b/file')).toBe('file');
    expectOutside(files, 'b/..');
  });

  test('have everything be refused once a later one\'s own path leads elsewhere', () => {
    const tree  = makeTree();
    const files = both(['b', false], ['b/toDir', false], tree);

    expect(files.kindOf('b/toDir/deep')).toBe('file');
    tree.add('/a/b/toDir', { link: 'other' }).add('/a/b/other/deep', 'file');
    expectOutside(files, 'b/toDir/deep');
    expectOutside(files, 'b/toDir');
    tree.add('/a/b/toDir', { link: 'nothing' });
    expectOutside(files, 'b/toDir/deep');
  });

  test('have everything be refused once another directory is at a later one\'s path', () => {
    const tree  = makeTree();
    const files = both(['b', false], ['b/in', false], tree);

    expect(files.kindOf('b/in/deep')).toBe('file');
    tree.remove('/a/b/in');
    tree.add('/a/b/in/deep', 'file');
    expectOutside(files, 'b/in/deep');
    expectOutside(files, 'b/in');
  });

  test('can\'t widen', () => {
    for (const one of [true, false]) {
      for (const two of [true, false]) {
        for (const path of ['.', '/', 'b', 'out', '..', 'b/in/..', 'b/in/up/..']) {
          expect(() => both(['b/in', one], [path, two]))
            .toThrow(expect.objectContaining({ code: 'EACCES' }));
        }
      }
    }
  });
});

describe('making a limit', () => {
  test.each([
    ['nothing', 'ENOENT'],
    ['nothing/more', 'ENOENT'],
    ['', 'ENOENT'],
    ['b/file', 'ENOTDIR'],
    ['b/file/', 'ENOTDIR'],
    ['b/file/more', 'ENOTDIR'],
    ['b/toFile', 'ENOTDIR'],
    ['b/toNothing', 'ENOENT'],
    ['b/round', 'ELOOP'],
    ['b\0', 'EINVAL']
  ])('at `%s` fails with `%s`, as does another within one', (path, code) => {
    const { host } = hostOver(makeTree());
    const failure  = expect.objectContaining({ code });

    for (const followLinks of [false, true]) {
      expect(() => LimitedFiles.subDirectoryOf(host, path, followLinks))
        .toThrow(failure);
      expect(() => LimitedFiles.subDirectoryOf(host, '.', false)
        .subDirectory(path, followLinks)).toThrow(failure);
    }
  });
});

describe('what the host makes of a path', () => {
  test('decides how many links are too many', () => {
    const tree = makeTree();
    const most = MemoryTree.MAX_LINKS;

    tree.add('/a/b/n0', 'file');
    for (let n = 1; n <= most + 1; n++) {
      tree.add(`/a/b/n${n}`, { link: `n${n - 1}` });
    }

    const { files } = limited('b', false, tree);

    expect(files.kindOf(`b/n${most}`)).toBe('file');
    expect(kindOrCode(files, `b/n${most + 1}`)).toBe('ELOOP');
  });

  test('has it be refused, if that is something else than what the walk found', () => {
    const tree            = makeTree().add('/a/b/other', 'file');
    const { files, host } = limited('b', false, tree);
    const { identityOf }  = host;
    const setTo           = (/** @type {Function} */ now) => {
      host.identityOf = (/** @type {string} */ path) =>
        (path.startsWith('b/') ? now() : identityOf(path));
    };
    const setToFail       = (/** @type {string} */ code) => {
      setTo(() => { throw MemoryTree.failure(code); });
    };

    setTo(() => tree.identityOf('/a/b/other'));
    expectOutside(files, 'b/file');
    expectOutside(files, 'b/nothing');
    expect(files.kindOf('b/other')).toBe('file');

    for (const code of ['ENOENT', 'ENOTDIR', 'EIO', 'EACCES']) {
      setToFail(code);
      expectOutside(files, 'b/file');
    }

    for (const code of ['ENOTDIR', 'EIO', 'EACCES']) {
      setToFail(code);
      expectOutside(files, 'b/nothing');
    }

    for (const code of ['ELOOP', 'ENAMETOOLONG']) {
      setToFail(code);
      expect(kindOrCode(files, 'b/file')).toBe(code);
      expect(kindOrCode(files, 'b/nothing')).toBe(code);
      expect(() => files.openOutput('b/nothing', false))
        .toThrow(expect.objectContaining({ code }));
    }
  });

  test('gives its own `EACCES` for what can\'t be searched', () => {
    const tree            = makeTree();
    const { files, host } = limited('b', false, tree);
    const locked          = (/** @type {Function} */ real) =>
      (/** @type {string} */ path) => {
        if (path.includes('b/in/')) {
          throw MemoryTree.failure('EACCES');
        }
        return real(path);
      };

    host.entryAt    = locked(host.entryAt);
    host.identityOf = locked(host.identityOf);
    expectOutside(files, 'b/in/deep');
    expect(files.kindOf('b/in')).toBe('directory');
  });

  test('isn\'t asked for where the walk stops and the host might not', () => {
    // Each of these is of a path which goes on to something outside, if the
    // host gets past where the walk stopped. It mustn't show whether that is
    // there.
    const stops = [
      // A failure which the host needn't have.
      (/** @type {string} */ path) => {
        if (path === '/a/b/in/deep') {
          throw MemoryTree.failure('EIO');
        }
      },
      // Something which the host can't tell of.
      (/** @type {string} */ path) =>
        ((path === '/a/b/in/deep') ? null : undefined),
      // A real path which is too long.
      (/** @type {string} */ path) => {
        if (path.length >= '/a/b/in/deep'.length) {
          throw MemoryTree.failure('ENAMETOOLONG');
        }
      }
    ];

    for (const stop of stops) {
      const { asked, files, host } = limited();
      const { entryAt }            = host;

      host.entryAt = (/** @type {string} */ path) => {
        const result = stop(path);

        return (result === undefined) ? entryAt(path) : result;
      };

      for (const rest of ['', '/..', '/../../../out/file', '/../../../nothing']) {
        const path = `b/in/deep${rest}`;

        expectOutside(files, path);
        expect(asked).not.toContain(path);
      }
    }
  });

  test('is given for a name which is too long by itself', () => {
    const { asked, files, host } = limited();
    const checked                = (/** @type {Function} */ real) =>
      (/** @type {string} */ path) => {
        if ((path.length > 60)
            || path.split('/').some((name) => name.length > 20)) {
          throw MemoryTree.failure('ENAMETOOLONG');
        }
        return real(path);
      };

    host.entryAt    = checked(host.entryAt);
    host.identityOf = checked(host.identityOf);
    expect(kindOrCode(files, `b/${'x'.repeat(21)}`)).toBe('ENAMETOOLONG');
    expect(kindOrCode(files, `b/${'é'.repeat(21)}/more`)).toBe('ENAMETOOLONG');
    expect(kindOrCode(files, `b/${'x'.repeat(100)}`)).toBe('ENAMETOOLONG');
    expect(files.kindOf(`b/${'x'.repeat(20)}`)).toBeNull();
    asked.length = 0;
    expect(kindOrCode(files, `out/${'x'.repeat(21)}`)).toBe('EACCES');
    expect(asked).toStrictEqual([]);
  });

  test('doesn\'t matter for what was moved out during the walk', () => {
    for (const followLinks of [false, true]) {
      const { files, host, opened } = limited('b', followLinks);
      const { entryAt }             = host;

      // `b/in` was swapped for a link to `out` once the walk had come to it.
      host.entryAt = (/** @type {string} */ path) =>
        entryAt(path.replace('/a/b/in/', '/a/out/'));

      for (const path of ['b/in/file', 'b/in/bin', 'b/in/lib/..']) {
        expect(kindOrCode(files, path)).toBe('EACCES');
        expect(() => files.openOutput(path, false))
          .toThrow(expect.objectContaining({ code: 'EACCES' }));
      }

      // Something new, made where the link leads.
      if (!followLinks) {
        host.identityOf = (/** @type {string} */ path) =>
          entryAt(path.replace('b/in/', '/a/out/')).identity;
        expect(kindOrCode(files, 'b/in/file')).toBe('EACCES');
      }

      expect(opened).toStrictEqual([]);
    }
  });

  test('is thrown as it is, if it is a failure of the engine', () => {
    const error = new RangeError('Maximum call stack size exceeded');

    expect(FlanRuntimeError.isEngineError(error)).toBe(true);

    for (const name of ['currentDirectory', 'entryAt', 'identityOf',
      'realPathOf']) {
      const { host } = hostOver(makeTree());
      const files    = LimitedFiles.subDirectoryOf(host, 'b', false);

      host[name] = () => { throw error; };
      expect(() => files.kindOf('b/file')).toThrow(error);
      expect(() => LimitedFiles.subDirectoryOf(host, 'b', false))
        .toThrow(error);
    }
  });
});
