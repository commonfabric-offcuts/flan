import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { GeneratedArea } from 'flan-tester/conformance/GeneratedArea.js';
import { loadFiles } from 'flan-tester/conformance/loadFiles.js';

describe('GeneratedArea', () => {
  let dir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'flan-GeneratedArea-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const filesNow = async () => await loadFiles(dir);

  test('writes each case as the case file of its own directory', async () => {
    const area = new GeneratedArea(join(dir, 'thing'));

    area.write(12, 'twelve\n');
    area.write('rejects', 'r\n');

    expect(await filesNow()).toStrictEqual([
      { path: 'thing/thing-12/main.txt',      text: 'twelve\n' },
      { path: 'thing/thing-rejects/main.txt', text: 'r\n' }
    ]);
  });

  test('throws for a name that `clear()` would not clear', () => {
    const area = new GeneratedArea(join(dir, 'thing'));

    expect(() => area.write(0, 'x')).toThrow('Not the name of a generated case: 0');
  });

  test('clears what it wrote, and its directories', async () => {
    const area = new GeneratedArea(join(dir, 'thing'));

    area.write(1, 'x\n');
    area.write('rejects', 'x\n');

    expect(area.clear()).toBe(2);
    expect(await filesNow()).toStrictEqual([]);

    // The directories are gone too, so that making one is not an error.
    await mkdir(join(dir, 'thing/thing-1'));
    await mkdir(join(dir, 'thing/thing-rejects'));
  });

  test('clears nothing else', async () => {
    const area  = new GeneratedArea(join(dir, 'thing'));
    const write = async (caseDir, name) => {
      await mkdir(join(dir, 'thing', caseDir), { recursive: true });
      await writeFile(join(dir, 'thing', caseDir, name), 'x\n');
    };

    area.write(1, 'x\n');
    await write('thing-1', 'extra.fval');
    await write('thing-notes', 'main.txt');
    await write('thing-01', 'main.txt');
    await write('other-1', 'main.txt');
    await write('.', 'thing-2.txt');

    expect(area.clear()).toBe(1);
    expect((await filesNow()).map(({ path }) => path)).toStrictEqual([
      'thing/other-1/main.txt',
      'thing/thing-01/main.txt',
      'thing/thing-1/extra.fval',
      'thing/thing-2.txt',
      'thing/thing-notes/main.txt'
    ]);
  });

  test('clears nothing where there is no area', () => {
    expect(new GeneratedArea(join(dir, 'none')).clear()).toBe(0);
  });
});
