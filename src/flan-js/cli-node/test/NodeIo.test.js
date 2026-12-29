/* global TextDecoder */

import * as fs from 'node:fs';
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
  test('reports a failed read by the host error code alone', () => {
    // A directory opens for reading, and each read of it fails (`EISDIR`): a
    // real host read error, without having to make one happen on a device.
    const dir   = fileURLToPath(new URL('.', import.meta.url));
    const input = new NodeIo(16).openSource(dir);

    try {
      expect(() => input.read(new Uint8Array(8))).toThrow(/^EISDIR$/);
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
  test('report a failed write by the host error code alone', () => {
    // A file opened only to read fails each write (`EBADF`): a real host
    // write error, as a standard stream opened only to read gives.
    const fd = fs.openSync(fileURLToPath(import.meta.url), 'r');
    const io = new NodeIo(16);

    try {
      expect(() => io.write(fd, 'x')).toThrow(/^EBADF$/);
      expect(() => io.writeBytes(fd, new Uint8Array([0x78])))
        .toThrow(/^EBADF$/);
    } finally {
      fs.closeSync(fd);
    }
  });
});
