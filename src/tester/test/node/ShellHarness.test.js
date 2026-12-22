import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CaseFile } from 'flan-tester/conformance/CaseFile.js';
import { CaseUpdater } from 'flan-tester/conformance/CaseUpdater.js';
import { ShellHarness } from 'flan-tester/conformance/ShellHarness.js';

describe('ShellHarness.parseTimeoutMs', () => {
  test('accepts 0 and representable positive millisecond values', () => {
    expect(ShellHarness.parseTimeoutMs('0')).toBe(0);
    expect(ShellHarness.parseTimeoutMs('0.0')).toBe(0);
    expect(ShellHarness.parseTimeoutMs('0e10')).toBe(0);
    expect(ShellHarness.parseTimeoutMs('0.001')).toBe(1);
    expect(ShellHarness.parseTimeoutMs('0.0005')).toBe(1);
    expect(ShellHarness.parseTimeoutMs('60')).toBe(60_000);
    expect(ShellHarness.parseTimeoutMs('2147483.647')).toBe(2_147_483_647);
  });

  test('rejects sub-millisecond positives, underflow to zero, 32-bit overflow, negatives, and non-numbers', () => {
    expect(ShellHarness.parseTimeoutMs('0.0004')).toBeNull();
    expect(ShellHarness.parseTimeoutMs('0.0001')).toBeNull();
    expect(ShellHarness.parseTimeoutMs('1e-400')).toBeNull();
    expect(ShellHarness.parseTimeoutMs('0.1e-400')).toBeNull();
    expect(ShellHarness.parseTimeoutMs('2147483.648')).toBeNull();
    expect(ShellHarness.parseTimeoutMs('3000000')).toBeNull();
    expect(ShellHarness.parseTimeoutMs('-1')).toBeNull();
    expect(ShellHarness.parseTimeoutMs('')).toBeNull();
    expect(ShellHarness.parseTimeoutMs('   ')).toBeNull();
    expect(ShellHarness.parseTimeoutMs('NaN')).toBeNull();
    expect(ShellHarness.parseTimeoutMs('Infinity')).toBeNull();
  });
});

describe('ShellHarness timeout handling', () => {
  test('kills a command whose descendant holds stdout open', async () => {
    const runDir = await mkdtemp(join(tmpdir(), 'flan-harness-test-'));

    try {
      const harness = await ShellHarness.make(runDir, ['true']);
      const start   = Date.now();
      const result  = await harness.run(
        '(sleep 30 &) ; sleep 30', runDir, 250);
      const elapsed = Date.now() - start;

      expect(result.timedOut).toBe(true);
      expect(elapsed).toBeLessThan(5_000);
    } finally {
      await rm(runDir, { recursive: true, force: true });
    }
  });
});

describe('CaseUpdater timeout handling', () => {
  test('keeps a command expectation unchanged when timedOut is true', () => {
    const source = [
      '$ fvi 1',
      '1',
      '--',
      ''
    ].join('\n');
    const [file] = CaseFile.parseAll(
      [{ path: 'area/area-timeout.case.txt', text: source }],
      (t) => new TextEncoder().encode(t.trim()));
    const update = CaseUpdater.update(
      file,
      [{
        status:   null,
        stdout:   new Uint8Array(),
        stderr:   new Uint8Array(),
        timedOut: true
      }],
      { contentOf: () => '' });

    expect(update.changed).toBe(0);
    expect(update.text).toBe(source);
    expect(update.kept).toHaveLength(1);
    expect(update.kept[0].note).toBe('kept: the command timed out');
  });
});
