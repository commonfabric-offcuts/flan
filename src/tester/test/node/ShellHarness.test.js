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

describe('ShellHarness.unexpectedFailureOf', () => {
  const normalCmd = { status: 0, stderr: Buffer.alloc(0) };

  test('flags timeouts, signals, crashes, panics, and missing-binary errors', () => {
    expect(ShellHarness.unexpectedFailureOf(
      normalCmd,
      { status: null, signal: 'SIGKILL', stderr: Buffer.alloc(0), timedOut: true },
      0.001)).toBe('timed out after 0.001s');
    expect(ShellHarness.unexpectedFailureOf(
      normalCmd,
      { status: null, signal: 'SIGSEGV', stderr: Buffer.alloc(0), timedOut: false },
      60)).toBe('terminated by signal SIGSEGV');
    expect(ShellHarness.unexpectedFailureOf(
      normalCmd,
      { status: 139, signal: null, stderr: Buffer.alloc(0), timedOut: false },
      60)).toBe('terminated by signal (exit status 139)');
    expect(ShellHarness.unexpectedFailureOf(
      normalCmd,
      { status: 127, signal: null, stderr: Buffer.alloc(0), timedOut: false },
      60)).toBe('harness command error (exit status 127)');
    expect(ShellHarness.unexpectedFailureOf(
      normalCmd,
      { status: 101, signal: null, stderr: Buffer.from('thread panicked at foo'), timedOut: false },
      60)).toBe('process panicked (exit status 101)');
  });

  test('allows ordinary non-zero exits and expected signal statuses', () => {
    expect(ShellHarness.unexpectedFailureOf(
      normalCmd,
      { status: 1, signal: null, stderr: Buffer.from('unsupported\n'), timedOut: false },
      60)).toBeNull();
    expect(ShellHarness.unexpectedFailureOf(
      { status: 141, stderr: Buffer.alloc(0) },
      { status: 141, signal: null, stderr: Buffer.alloc(0), timedOut: false },
      60)).toBeNull();
  });
});

describe('ShellHarness.isExpectedUnsupportedFailure', () => {
  test('accepts unsupported-feature diagnostics and non-zero 2>/dev/null exits', () => {
    expect(ShellHarness.isExpectedUnsupportedFailure(
      { text: 'flan --eval "class C {}"' },
      { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('Classes are not supported yet.\n') }))
      .toBe(true);
    expect(ShellHarness.isExpectedUnsupportedFailure(
      { text: 'fvi --version | flan -' },
      { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.from('fvi: Not yet implemented.\n') }))
      .toBe(true);
    expect(ShellHarness.isExpectedUnsupportedFailure(
      { text: 'flan --eval "class C {}" 2>&1' },
      { status: 1, stdout: Buffer.from('Classes are not supported yet.\n'), stderr: Buffer.alloc(0) }))
      .toBe(true);
    expect(ShellHarness.isExpectedUnsupportedFailure(
      { text: 'flan --eval "class C {}" 2>/dev/null' },
      { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }))
      .toBe(true);
  });

  test('rejects wrong answers exiting 0 and unrelated runtime errors', () => {
    expect(ShellHarness.isExpectedUnsupportedFailure(
      { text: 'flan --eval "1 + 1"' },
      { status: 0, stdout: Buffer.from('42\n'), stderr: Buffer.alloc(0) }))
      .toBe(false);
    expect(ShellHarness.isExpectedUnsupportedFailure(
      { text: 'flan --eval "1 + 1" 2>/dev/null' },
      { status: 0, stdout: Buffer.from('42\n'), stderr: Buffer.alloc(0) }))
      .toBe(false);
    expect(ShellHarness.isExpectedUnsupportedFailure(
      { text: 'flan --eval "1 / 0"' },
      { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('(program):1:1: Division by zero.\n') }))
      .toBe(false);
    expect(ShellHarness.isExpectedUnsupportedFailure(
      { text: 'flan --eval "stdout.printStr(\\"not supported yet\\")"' },
      { status: 0, stdout: Buffer.from('not supported yet'), stderr: Buffer.alloc(0) }))
      .toBe(false);
  });

  test('prefers another unsupported diagnostic over stub fvi in a pipeline', () => {
    expect(ShellHarness.unsupportedReasonOf(
      { text: 'flan --eval "vats" | fvi --no-read "it"' },
      {
        stdout: Buffer.alloc(0),
        stderr: Buffer.from(
          'fvi: Not yet implemented.\nGrant `vats` is not supported yet.\n')
      }))
      .toBe('Grant `vats` is not supported yet');
    expect(ShellHarness.unsupportedReasonOf(
      { text: 'flan --eval "1" | fvi --no-read "it"' },
      {
        stdout: Buffer.alloc(0),
        stderr: Buffer.from('fvi: Not yet implemented.\n')
      }))
      .toBe('fvi: Not yet implemented');
  });
});
