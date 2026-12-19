import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { loadFiles } from 'flan-tester/conformance/loadFiles.js';

describe('loadFiles()', () => {
  let dir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'flan-loadFiles-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * Writes a file under the directory, making the directories above it.
   *
   * @param {string} path The path, relative to the directory.
   * @param {string|Uint8Array} content The content.
   */
  async function write(path, content) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }

  test('gets every file, by its relative path, in order', async () => {
    await write('b/b-1/x.fval', '1\n');
    await write('b/b-1.txt', 'two\n');
    await write('README.md', 'r');
    await write('a/b/c.txt', '');
    await mkdir(join(dir, 'empty/inner'), { recursive: true });

    expect(await loadFiles(dir)).toStrictEqual([
      { path: 'README.md',    text: 'r' },
      { path: 'a/b/c.txt',    text: '' },
      { path: 'b/b-1.txt',    text: 'two\n' },
      { path: 'b/b-1/x.fval', text: '1\n' }
    ]);
  });

  test('gets the exact text, a byte-order mark and `\\r` included', async () => {
    await write('x.txt', '\ufeff\u{1f600}\r\n');

    expect(await loadFiles(dir))
      .toStrictEqual([{ path: 'x.txt', text: '\ufeff\u{1f600}\r\n' }]);
  });

  test('gives `null` as the text of a file which is not valid UTF-8', async () => {
    await write('x.txt', new Uint8Array([0x61, 0xff, 0x0a]));

    expect(await loadFiles(dir)).toStrictEqual([{ path: 'x.txt', text: null }]);
  });

  test('gives `null` as the text of a link, whatever it leads to', async () => {
    await write('real/x.txt', 'x\n');
    await symlink('nowhere', join(dir, 'dangling'));
    await symlink('real', join(dir, 'toDirectory'));
    await symlink('real/x.txt', join(dir, 'toFile'));

    expect(await loadFiles(dir)).toStrictEqual([
      { path: 'dangling',    text: null },
      { path: 'real/x.txt',  text: 'x\n' },
      { path: 'toDirectory', text: null },
      { path: 'toFile',      text: null }
    ]);
  });

  test('passes over `.DS_Store` in any directory, and no other hidden file', async () => {
    await write('.DS_Store', 'x');
    await write('a/a-1/.DS_Store', 'x');
    await write('a/.hidden', 'x');

    expect(await loadFiles(dir))
      .toStrictEqual([{ path: 'a/.hidden', text: 'x' }]);
  });

  // On Windows, `\` separates directories, and no name has one.
  const testBackslash = (process.platform === 'win32') ? test.skip : test;

  testBackslash('keeps a backslash in a name', async () => {
    await write('a/x\\y.flan', 'x');

    expect(await loadFiles(dir))
      .toStrictEqual([{ path: 'a/x\\y.flan', text: 'x' }]);
  });
});
