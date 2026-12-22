import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { UnicodeDataDir } from 'flan-tester/unicode/UnicodeDataDir.js';

const README = '# Data\n\nVersion: 3.1.0\n\nMore.\n';
const FILES  = Object.freeze({
  'license.txt':     'A license.\n',
  'ucd/Florp.txt':   '# Florp-3.1.0.txt\n#\n0041 ; Yes\n',
  'emoji/like.txt':  '# like.txt\n# Date: 2001\n# Version: 3.1\n\n0042 ; Yes\n'
});

describe('load()', () => {
  let dir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'flan-UnicodeDataDir-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * Writes files under the directory, with a list of them, and loads it.
   *
   * @param {Record<string, string>} listed The files which the list has.
   * @param {Record<string, string>} [others] More files, written after them.
   * @returns {Promise<UnicodeDataDir>} What is loaded.
   */
  async function load(listed, others = {}) {
    const sums = Object.entries(listed)
      .map(([p, t]) => `${createHash('sha256').update(t).digest('hex')}  ${p}\n`)
      .join('');
    const all  =
      { 'README.md': README, 'SHA256SUMS': sums, ...listed, ...others };

    for (const [path, text] of Object.entries(all)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }

    return UnicodeDataDir.load(dir);
  }

  test('gets the version and the text of each file', async () => {
    const data = await load(FILES);

    expect(data.version).toBe('3.1.0');

    for (const [path, text] of Object.entries(FILES)) {
      expect(data.textOf(path)).toBe(text);
    }

    expect(() => data.textOf('README.md')).toThrow('README.md');
  });

  test('reports a file which is not as listed', async () => {
    await expect(load(FILES, { 'license.txt': 'Another license.\n' }))
      .rejects.toThrow('license.txt: not the file which `SHA256SUMS` lists.');
  });

  test('reports a file which is not listed', async () => {
    await expect(load(FILES, { 'ucd/Like.txt': '# Like-3.1.0.txt\n' }))
      .rejects.toThrow('ucd/Like.txt: not in `SHA256SUMS`.');
  });

  test('reports a listed file which is not there', async () => {
    await load(FILES);
    await rm(join(dir, 'license.txt'));

    await expect(UnicodeDataDir.load(dir)).rejects
      .toThrow('license.txt: in `SHA256SUMS`, but there is no such file.');
  });

  test.each`
    heading                                 | stated
    ${'# Florp-3.2.0.txt\n'}                | ${'3.2.0'}
    ${'# florp.txt\n#\n# Version: 3.0\n'}   | ${'3.0'}
    ${'# florp.txt\n\n# Version: 3.1\n'}    | ${'null'}
    ${''}                                   | ${'null'}
  `('reports a file whose heading is $heading', async ({ heading, stated }) => {
    await expect(load({ ...FILES, 'ucd/Florp.txt': heading })).rejects
      .toThrow(`ucd/Florp.txt: its heading has the version ${stated}, and `
        + '`README.md` 3.1.0.');
  });

  test('reports every problem', async () => {
    await expect(load(
      { ...FILES, 'ucd/Florp.txt': '# Florp-4.0.0.txt\n' },
      { 'license.txt': 'x', 'extra.txt': 'x' }
    )).rejects.toThrow(/^extra.*\nlicense.*\nucd\/Florp.*$/);
  });
});

describe('versionIn()', () => {
  test('gets the version', () => {
    expect(UnicodeDataDir.versionIn(README)).toBe('3.1.0');
  });

  test.each`
    readme
    ${''}
    ${'The version: 3.1.0\n'}
    ${'Version: 3.1\n'}
    ${'Version: 3.1.0\nVersion: 3.1.0\n'}
  `('throws given $readme', ({ readme }) => {
    expect(() => UnicodeDataDir.versionIn(readme)).toThrow('must have one line');
  });
});
