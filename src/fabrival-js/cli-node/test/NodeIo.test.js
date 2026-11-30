/* global TextDecoder */

import { URL, fileURLToPath } from 'node:url';

import { NodeIo } from '@this/cli-node';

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
});
