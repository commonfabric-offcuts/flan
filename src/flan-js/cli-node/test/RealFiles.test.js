import * as fs from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';

import { RealFiles } from '#p/RealFiles';

/** @type {string} The real path of a directory for each test. */
let base = '';

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(join(os.tmpdir(), 'flan-real-')));
  fs.mkdirSync(`${base}/dir`);
  fs.writeFileSync(`${base}/dir/file`, 'text');
  fs.symlinkSync('dir', `${base}/toDir`);
  fs.symlinkSync('file', `${base}/dir/toFile`);
});

afterEach(() => {
  fs.rmSync(base, { recursive: true });
});

describe('entryAt()', () => {
  test('gives a link as it is, and anything else by its real path', () => {
    expect(RealFiles.entryAt(`${base}/toDir`))
      .toStrictEqual({ kind: 'link', target: 'dir' });
    expect(RealFiles.entryAt(`${base}/dir/..`)).toStrictEqual({
      kind:     'directory',
      path:     base,
      identity: RealFiles.identityOf(base)
    });
    expect(RealFiles.entryAt(`${base}/dir/file`)).toStrictEqual({
      kind:     'file',
      path:     `${base}/dir/file`,
      identity: RealFiles.identityOf(`${base}/toDir/toFile`)
    });
  });
});

describe('openToRead() and openToWrite()', () => {
  // What a path leads to can change between the walk of it and its opening.

  const always = () => true;
  const never  = () => false;

  test('open nothing by a link as the last name', () => {
    const link = `${base}/dir/toFile`;

    expect(() => RealFiles.openToRead(link, always)).toThrow(/ELOOP/);
    expect(() => RealFiles.openToWrite(link, false, always)).toThrow(/ELOOP/);
    expect(fs.readFileSync(link, 'utf-8')).toBe('text');
  });

  test('check the real path of what was opened, before truncating it', () => {
    const file    = `${base}/dir/file`;
    const refused = expect.objectContaining({ code: 'EACCES' });

    expect(() => RealFiles.openToRead(file, never)).toThrow(refused);
    expect(() => RealFiles.openToWrite(file, false, never)).toThrow(refused);
    expect(fs.readFileSync(file, 'utf-8')).toBe('text');
  });

  test('are given the real path to check', () => {
    /** @type {Array<string>} */
    const checked = [];
    const note    = (/** @type {string} */ one) => {
      checked.push(one);
      return true;
    };

    fs.closeSync(RealFiles.openToRead(`${base}/dir/file`, note));
    fs.closeSync(RealFiles.openToWrite(`${base}/dir/new`, true, note));
    expect(checked).toStrictEqual([`${base}/dir/file`, `${base}/dir/new`]);
  });

  test('truncate a file only if not to append to it', () => {
    const file = `${base}/dir/file`;

    fs.closeSync(RealFiles.openToWrite(file, true, always));
    expect(fs.readFileSync(file, 'utf-8')).toBe('text');
    fs.closeSync(RealFiles.openToWrite(file, false, always));
    expect(fs.readFileSync(file, 'utf-8')).toBe('');
    fs.closeSync(RealFiles.openToWrite('/dev/null', false, always));
  });
});
