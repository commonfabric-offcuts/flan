/* global TextDecoder */

import * as fs from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';

import { NodeIo } from '@this/cli-node';

/**
 * Makes a path which throws the engine's own error for running out of stack
 * when Node reads it, as Node's code for opening a file can anywhere.
 *
 * @returns {{ path: *, error: Error }} The path, and what it throws.
 */
const overflowingPath = () => {
  const error = new RangeError('Maximum call stack size exceeded');

  return { path: { get href() { throw error; } }, error };
};

describe('openSource()', () => {
  test('reports a failed read by the host error code', () => {
    // A directory opens for reading, and each read of it fails (`EISDIR`): a
    // real host read error, without having to make one happen on a device.
    const dir   = fileURLToPath(new URL('.', import.meta.url));
    const input = new NodeIo(16).openSource(dir);

    try {
      expect(() => input.read(new Uint8Array(8)))
        .toThrow(expect.objectContaining({ code: 'EISDIR' }));
    } finally {
      input.close();
    }
  });

  test('reports a file which cannot be opened with the host error code', () => {
    const dir     = fileURLToPath(new URL('.', import.meta.url));
    const missing = `${dir}no-such-file.txt`;

    expect(() => new NodeIo(16).openSource(missing))
      .toThrow(/^Cannot open file: ENOENT\.$/);
  });

  test('throws a failure of the engine as it is', () => {
    const { path, error } = overflowingPath();

    expect(() => new NodeIo(16).openSource(path)).toThrow(error);
  });

  test('reads a file', () => {
    const path  = fileURLToPath(import.meta.url);
    const input = new NodeIo(16).openSource(path);
    const bytes = new Uint8Array(6);

    try {
      expect(input.read(bytes)).toBe(6);
    } finally {
      input.close();
    }

    expect(new TextDecoder().decode(bytes)).toBe('/* glo');
  });
});

describe('kindOf()', () => {
  test('tells a file and a directory from anything else', () => {
    const io = new NodeIo(16);

    expect(io.kindOf('.')).toBe('directory');
    expect(io.kindOf(fileURLToPath(import.meta.url))).toBe('file');
    expect(io.kindOf('/dev/null')).toBe('other');
  });

  test('is `null` for what is not there', () => {
    const io = new NodeIo(16);

    expect(io.kindOf('./no-such-file')).toBeNull();
    expect(io.kindOf('/dev/null/x')).toBeNull();
    expect(io.kindOf('')).toBeNull();
  });

  test('is `null` for a file with a `/` after its path', () => {
    expect(new NodeIo(16).kindOf(`${fileURLToPath(import.meta.url)}/`))
      .toBeNull();
  });

  test('throws where it can\'t be told, with the host error code', () => {
    const io = new NodeIo(16);

    expect(() => io.kindOf('a\0b')).toThrow('Cannot get file status: EINVAL.');
    expect(() => io.kindOf('x'.repeat(5000)))
      .toThrow('Cannot get file status: ENAMETOOLONG.');
  });

  test('throws a failure of the engine as it is', () => {
    const { path, error } = overflowingPath();

    expect(() => new NodeIo(16).kindOf(path)).toThrow(error);
  });
});

describe('subDirectory()', () => {
  /** @type {string} The path of a directory for each test, by a real path. */
  let base = '';

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(join(os.tmpdir(), 'flan-io-')));
    fs.mkdirSync(`${base}/in/Deep`, { recursive: true });
    fs.mkdirSync(`${base}/out`);
    fs.writeFileSync(`${base}/in/File`, 'inside');
    fs.writeFileSync(`${base}/out/file`, 'outside');
    fs.symlinkSync('Deep/../File', `${base}/in/link`);
    fs.symlinkSync('../out/file', `${base}/in/toOut`);
    fs.symlinkSync('in', `${base}/toIn`);
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true });
  });

  /**
   * Reads all of a file.
   *
   * @param {*} files What opens it.
   * @param {string} name Its path from the test's directory.
   * @returns {string} Its text.
   */
  const read = (files, name) => {
    const input  = files.openSource(`${base}/${name}`);
    const buffer = new Uint8Array(100);

    try {
      return new TextDecoder().decode(buffer.subarray(0, input.read(buffer)));
    } finally {
      input.close();
    }
  };

  const failure = (/** @type {string} */ code) =>
    expect.objectContaining({ code });

  test('reads what is in the directory, and nothing else', () => {
    const files = new NodeIo(16).subDirectory(`${base}/in`, false);

    expect(read(files, 'in/File')).toBe('inside');
    expect(read(files, 'in/link')).toBe('inside');
    expect(files.kindOf(`${base}/in/Deep`)).toBe('directory');
    expect(files.kindOf(`${base}/in/nothing`)).toBeNull();

    for (const name of ['in/toOut', 'out/file', 'in/../out/file', 'toIn/File']) {
      expect(() => read(files, name)).toThrow(failure('EACCES'));
    }
  });

  test('follows a link out, if asked to', () => {
    const files = new NodeIo(16).subDirectory(`${base}/in`, true);

    expect(read(files, 'in/toOut')).toBe('outside');
    expect(() => read(files, 'out/file')).toThrow(failure('EACCES'));
  });

  test('writes, truncating only when not appending', () => {
    const files = new NodeIo(16).subDirectory(`${base}/toIn`, false);
    const write = (/** @type {string} */ name, append = false) => {
      const output = files.openOutput(`${base}/${name}`, append);

      output.write('+');
      output.close();
    };

    write('toIn/File', true);
    expect(fs.readFileSync(`${base}/in/File`, 'utf-8')).toBe('inside+');
    write('toIn/link');
    expect(fs.readFileSync(`${base}/in/File`, 'utf-8')).toBe('+');
    write('toIn/new');
    expect(fs.readFileSync(`${base}/in/new`, 'utf-8')).toBe('+');
    expect(() => write('toIn/toOut')).toThrow(failure('EACCES'));
    expect(() => write('toIn/Deep')).toThrow(/EISDIR/);
    expect(fs.readFileSync(`${base}/out/file`, 'utf-8')).toBe('outside');
  });

  test('takes names within the directory as the host does', () => {
    const files     = new NodeIo(16).subDirectory(`${base}/in`, false);
    const isSame    = fs.existsSync(`${base}/in/FILE`);
    const isRefused = () => read(files, 'IN/File');

    // On a host which has a file by its name in another case.
    expect(files.kindOf(`${base}/in/deep/../FILE`)).toBe(isSame ? 'file' : null);
    expect(isRefused).toThrow(failure('EACCES'));
  });

  test('refuses what is swapped for something else before it is opened', () => {
    const io    = new NodeIo(16);
    const files = io.subDirectory(`${base}/in`, false);

    fs.mkdirSync(`${base}/other`);
    fs.renameSync(`${base}/in`, `${base}/was`);
    fs.symlinkSync('out', `${base}/in`);
    expect(() => read(files, 'in/file')).toThrow(failure('EACCES'));
  });

  test('fails for what isn\'t a directory', () => {
    const io = new NodeIo(16);

    expect(() => io.subDirectory(`${base}/no`, false)).toThrow(failure('ENOENT'));
    expect(() => io.subDirectory(`${base}/in/File`, true))
      .toThrow(failure('ENOTDIR'));
  });
});

describe('a path with a NUL in it', () => {
  test('is one which no file has, with the code of a host', () => {
    const io      = new NodeIo(16);
    const message = 'Cannot open file: EINVAL.';

    expect(() => io.openSource('a\0b')).toThrow(message);
    expect(() => io.openOutput('a\0b', false)).toThrow(message);
  });
});

describe('openOutput()', () => {
  test('reports a file which cannot be opened with the host error code', () => {
    const dir = fileURLToPath(new URL('.', import.meta.url));

    // A directory does not open to write (`EISDIR`), and a file in a
    // directory which does not exist does not open at all (`ENOENT`).
    expect(() => new NodeIo(16).openOutput(dir, false))
      .toThrow(/^Cannot open file: EISDIR\.$/);
    expect(() => new NodeIo(16).openOutput(`${dir}no-such-dir/out`, true))
      .toThrow(/^Cannot open file: ENOENT\.$/);
  });

  test('throws a failure of the engine as it is', () => {
    const { path, error } = overflowingPath();

    expect(() => new NodeIo(16).openOutput(path, false)).toThrow(error);
  });
});

describe('write() and writeBytes()', () => {
  test('report a failed write by the host error code', () => {
    // A file opened only to read fails each write (`EBADF`): a real host
    // write error, as a standard stream opened only to read gives.
    const fd = fs.openSync(fileURLToPath(import.meta.url), 'r');
    const io = new NodeIo(16);

    try {
      const failure = expect.objectContaining({ code: 'EBADF' });

      expect(() => io.write(fd, 'x')).toThrow(failure);
      expect(() => io.writeBytes(fd, new Uint8Array([0x78]))).toThrow(failure);
    } finally {
      fs.closeSync(fd);
    }
  });
});
