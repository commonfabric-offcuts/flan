import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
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

describe('entryAt(), for what the host can\'t tell', () => {
  test('gives `null` for a link to a path which isn\'t UTF-8', () => {
    fs.symlinkSync(Buffer.of(0x61, 0xff), `${base}/link`);
    expect(RealFiles.entryAt(`${base}/link`)).toBeNull();
  });

  test('gives something by its own name, or not at all', () => {
    // macOS can give the name of some other link.
    fs.mkdirSync(`${base}/dir/x`);
    execFileSync('mkfifo', [`${base}/dir/a`]);
    execFileSync('ln', [`${base}/dir/a`, `${base}/dir/x/b`]);
    fs.writeFileSync(`${base}/dir/x/a`, 'text');

    const entry = RealFiles.entryAt(`${base}/dir/x/b`);

    if (entry !== null) {
      expect(entry).toStrictEqual({
        kind:     'other',
        path:     `${base}/dir/x/b`,
        identity: RealFiles.identityOf(`${base}/dir/x/b`)
      });
    }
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

  test('open and make nothing by a link anywhere else in the path', () => {
    fs.mkdirSync(`${base}/dir/inner`);
    fs.writeFileSync(`${base}/dir/inner/file`, 'text');

    // Something else could put a link in place of a directory.
    for (const directory of ['toDir', 'toDir/inner']) {
      const at = `${base}/${directory}`;

      expect(() => RealFiles.openToRead(`${at}/file`, always)).toThrow();
      expect(() => RealFiles.openToWrite(`${at}/file`, false, always))
        .toThrow();
      expect(() => RealFiles.openToWrite(`${at}/new`, true, always)).toThrow();
      expect(fs.readFileSync(`${at}/file`, 'utf-8')).toBe('text');
      expect(fs.existsSync(`${at}/new`)).toBe(false);
    }
  });

  test('open the root, and what is directly in it', () => {
    fs.closeSync(RealFiles.openToRead('/', always));
    fs.closeSync(RealFiles.openToRead('/dev', always));
    expect(() => RealFiles.openToRead('/no-such-file', always))
      .toThrow(expect.objectContaining({ code: 'ENOENT' }));
  });

  test('take a `/` at the end as the host does', () => {
    fs.closeSync(RealFiles.openToRead(`${base}/dir/`, always));
    expect(() => RealFiles.openToWrite(`${base}/dir/new/`, false, always))
      .toThrow();
    expect(fs.existsSync(`${base}/dir/new`)).toBe(false);
  });

  test('check the real path of what was opened, before truncating it', () => {
    const file    = `${base}/dir/file`;
    const refused = expect.objectContaining({ code: 'EACCES' });

    expect(() => RealFiles.openToRead(file, never)).toThrow(refused);
    expect(() => RealFiles.openToWrite(file, false, never)).toThrow(refused);
    expect(fs.readFileSync(file, 'utf-8')).toBe('text');
  });

  test('find that the directory was swapped just as the file was opened', () => {
    const file = `${base}/dir/file`;
    const swap = () => {
      fs.renameSync(`${base}/dir`, `${base}/was`);
      fs.mkdirSync(`${base}/dir`);
      fs.writeFileSync(file, 'another');
      return true;
    };
    const back = () => {
      fs.rmSync(`${base}/dir`, { recursive: true });
      fs.renameSync(`${base}/was`, `${base}/dir`);
    };
    const refused = expect.objectContaining({ code: 'EACCES' });

    expect(() => RealFiles.openToRead(file, swap)).toThrow(refused);
    back();
    expect(() => RealFiles.openToWrite(file, false, swap)).toThrow(refused);
    expect(fs.readFileSync(file, 'utf-8')).toBe('another');
    expect(fs.readFileSync(`${base}/was/file`, 'utf-8')).toBe('text');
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
