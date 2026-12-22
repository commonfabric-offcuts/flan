import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ExecutableBuild } from 'flan-tester/diff/ExecutableBuild.js';
import { RunOutcome } from 'flan-tester/diff/RunOutcome.js';

describe('run()', () => {
  let dir = '';

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'flan-ExecutableBuild-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * Makes a build of a shell script.
   *
   * @param {string} text The script.
   * @param {?number} [timeoutMsec] The time limit, or `null`.
   * @returns {ExecutableBuild} The build.
   */
  function buildOf(text, timeoutMsec = null) {
    const path = join(dir, 'tool');
    writeFileSync(path, `#!/bin/bash\n${text}\n`);
    chmodSync(path, 0o755);

    return new ExecutableBuild(path, dir, timeoutMsec);
  }

  test('gives the arguments, stdin, and the files', async () => {
    const encoder = new TextEncoder();
    const outcome = await buildOf('echo "$1"; cat; cat f; echo e 1>&2; exit 3')
      .run(['a b'], encoder.encode('in\n'), new Map([['f', encoder.encode('file\n')]]));

    expect(outcome.status).toBe(3);
    expect(outcome.stdout).toBe('a b\nin\nfile\n');
    expect(outcome.stderr).toBe('e\n');
  });

  test('names the signal which ended a run', async () => {
    const outcome = await buildOf('kill -TERM "$$"').run([], new Uint8Array(0));

    expect(outcome.status).toBe(-1);
    expect(outcome.stderr).toBe('(ended by SIGTERM)\n');
  });

  test('ends a run at its time limit, leaving out what it wrote', async () => {
    const outcome = await buildOf('echo x; exec sleep 60', 500)
      .run([], new Uint8Array(0));

    expect(outcome).toBe(RunOutcome.TIMED_OUT);
  });
});
