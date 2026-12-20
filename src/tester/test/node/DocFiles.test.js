import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { DocFiles } from 'flan-tester/lint/DocFiles.js';

describe('load()', () => {
  let dir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'flan-DocFiles-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * Writes files under the directory, and loads the Markdown files there.
   *
   * @param {Array<string>} paths The files' paths, relative to the directory.
   * @returns {Promise<Array<string>>} The paths of the files loaded.
   */
  async function load(paths) {
    for (const path of paths) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), '# x\n');
    }

    return (await DocFiles.load(dir)).map((doc) => doc.path);
  }

  test('gets the Markdown files, sorted, but for build output', async () => {
    const paths = ['b.md', 'a/c.md', 'a/d.txt', 'out/e.md', 'a/node_modules/f.md'];

    expect(await load(paths)).toStrictEqual(['a/c.md', 'b.md']);
  });

  test('leaves out the copies in `archive/labs/`, and nothing else', async () => {
    const kept = [
      'archive/README.md', 'archive/other/a.md', 'docs/archive/labs/a.md',
      'labs/a.md'
    ];

    expect(await load(['archive/labs/a.md', 'archive/labs/b/c.md', ...kept]))
      .toStrictEqual(kept);
  });
});
