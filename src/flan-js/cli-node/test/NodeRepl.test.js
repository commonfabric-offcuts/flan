import * as childProcess from 'node:child_process';
import process from 'node:process';
import { PassThrough } from 'node:stream';
import { URL, fileURLToPath } from 'node:url';

import { NodeRepl } from '#x/NodeRepl';

/** @type {string} The path of the `flan` CLI, in its package's `bin/`. */
const FLAN = fileURLToPath(
  new URL('../../flan-cmd/bin/flan.js', import.meta.url));

/**
 * @type {string} Python helper that spawns a command attached to a real PTY,
 * feeds timed keystroke steps (passed as JSON in argv[1]), and returns a JSON
 * object `{ status, output }`.
 */
const PTY_DRIVER = [
  'import fcntl, json, os, pty, select, subprocess, sys, termios, time',
  'spec = json.loads(sys.argv[1])',
  'cmd = spec["cmd"]',
  'steps = spec["steps"]',
  'master, slave = pty.openpty()',
  'env = os.environ.copy()',
  'env["TERM"] = "xterm-256color"',
  'def setup_ctty():',
  '  os.setsid()',
  '  fcntl.ioctl(slave, termios.TIOCSCTTY, 0)',
  'proc = subprocess.Popen(',
  '  cmd, stdin=slave, stdout=slave, stderr=slave, close_fds=True,',
  '  env=env, preexec_fn=setup_ctty)',
  'os.close(slave)',
  'chunks = []',
  'def read_until(marker, timeout):',
  '  deadline = time.time() + timeout',
  '  while time.time() < deadline:',
  '    if marker and (marker in b"".join(chunks)):',
  '      return',
  '    rem = max(0.0, deadline - time.time())',
  '    r, _, _ = select.select([master], [], [], min(rem, 0.05))',
  '    if not r:',
  '      continue',
  '    try:',
  '      data = os.read(master, 4096)',
  '      if not data:',
  '        return',
  '      chunks.append(data)',
  '    except OSError:',
  '      return',
  'read_until(b"> ", 5.0)',
  'for step in steps:',
  '  os.write(master, step["send"].encode("utf-8"))',
  '  read_until(None, step.get("wait", 0.25))',
  'try:',
  '  status = proc.wait(timeout=5)',
  'except subprocess.TimeoutExpired:',
  '  proc.kill()',
  '  status = proc.wait()',
  'read_until(None, 0.15)',
  'os.close(master)',
  'print(json.dumps({',
  '  "status": status,',
  '  "output": b"".join(chunks).decode("utf-8", "replace")',
  '}))'
].join('\n');

/**
 * Checks whether Python 3's `pty` module can spawn a pseudo-terminal.
 *
 * @returns {?string} Reason PTY tests cannot run, or `null` if available.
 */
function ptySkipReason() {
  const probe = childProcess.spawnSync(
    'python3', ['-c', 'import pty; m, s = pty.openpty(); import os; os.close(m); os.close(s)'],
    { encoding: 'utf-8', timeout: 10_000 });

  if (probe.error) {
    return `python3 could not be run (${probe.error.message})`;
  } else if (probe.status !== 0) {
    return `python3 pty probe failed (status ${probe.status})`;
  }

  return null;
}

/**
 * Runs `flan` in a real PTY with timed keystroke steps.
 *
 * @param {Array<string>} args CLI arguments for `flan`.
 * @param {Array<{ send: string, wait?: number }>} steps Keystroke steps.
 * @returns {{ status: number, output: string }} Process exit status and
 *   combined PTY output.
 */
function runFlanPty(args, steps) {
  const spec = JSON.stringify({
    cmd: [process.execPath, FLAN, ...args],
    steps
  });
  const res  = childProcess.spawnSync('python3', ['-c', PTY_DRIVER, spec], {
    encoding: 'utf-8',
    timeout:  30_000
  });

  if (res.status !== 0) {
    throw new Error(`PTY driver failed (${res.status}): ${res.stderr}`);
  }

  return JSON.parse(res.stdout);
}

/**
 * Runs `NodeRepl.run()` over synthetic TTY `PassThrough` streams, recording
 * every evaluated entry and all terminal output.
 *
 * @param {Array<string>} inputs Raw terminal chunks to write in sequence.
 * @param {{ onEval?: (entry: string) => { exitStatus: ?number,
 *   wrotePartialLine: boolean } }} [opts] Optional custom evaluator.
 * @returns {Promise<{ status: number, entries: Array<string>,
 *   output: string }>} The session outcome.
 */
async function driveRepl(inputs, opts = {}) {
  const input  = /** @type {*} */ (new PassThrough());
  const output = /** @type {*} */ (new PassThrough());
  let   out    = '';

  input.isTTY       = true;
  input.setRawMode  = () => { /* Synthetic TTY. */ };
  output.isTTY      = true;
  output.columns    = 80;
  output.on('data', (chunk) => { out += chunk.toString('utf-8'); });

  /** @type {Array<string>} */
  const entries = [];
  let   warmed  = false;
  let   closed  = false;

  const session = {
    warmStyles: () => { warmed = true; },
    evaluate:   (entry) => {
      entries.push(entry);

      if (opts.onEval) {
        return opts.onEval(entry);
      }

      return { exitStatus: null, wrotePartialLine: false };
    },
    close: () => { closed = true; }
  };

  const done = NodeRepl.run(session, {
    version: '0.2.0',
    input,
    output
  });

  for (const chunk of inputs) {
    input.write(chunk);
  }

  input.end();

  const status = await done;

  expect(warmed).toBe(true);
  expect(closed).toBe(true);
  return { status, entries, output: out };
}

describe('NodeRepl (in-process)', () => {
  test('submits single-line entries and multi-line entries via Opt-Enter', async () => {
    const result = await driveRepl([
      '1 + 2\r',
      'const x = 1\x1b\rx + 2\r',
      'a\x1b[13;3ub\x1b[27;3;13~c\r',
      '\x04'
    ]);

    expect(result.status).toBe(0);
    expect(result.entries).toEqual([
      '1 + 2',
      'const x = 1\nx + 2',
      'a\nb\nc'
    ]);
  });

  test('keeps a bracketed multi-line paste as one editable entry until Enter', async () => {
    const result = await driveRepl([
      '\x1b[200~const a = 1\nconst b = 2\n=> a + b\x1b[201~\r',
      '\x04'
    ]);

    expect(result.status).toBe(0);
    expect(result.entries).toEqual(['const a = 1\nconst b = 2\n=> a + b']);
  });

  test('propagates `exitStatus` from `session.evaluate()`', async () => {
    const result = await driveRepl(['exit\r'], {
      onEval: () => ({ exitStatus: 42, wrotePartialLine: false })
    });

    expect(result.status).toBe(42);
    expect(result.entries).toEqual(['exit']);
  });
});

describe('NodeRepl (real PTY end-to-end)', () => {
  const reason = ptySkipReason();

  if (reason !== null) {
    test(`is skipped: ${reason}`, () => {
      expect(reason).not.toBeNull();
    });
    return;
  }

  test('evaluates entries, supports Opt-Enter, multi-line history edit, and Ctrl-D', () => {
    const res = runFlanPty(['--tty=none'], [
      { send: 'x = 10\r' },
      { send: 'const y = x + 5\x1b\r=> y * 2\r' },
      // Up recalls the 2-line entry; Up moves to line 1; edit `5` to `50`;
      // Enter re-runs (fails redeclaring `y` -> test session survives!).
      // Instead test editing a pure multi-line expression via history:
      { send: '[\x1b\r  1,\x1b\r  2\x1b\r]\r' },
      // Up recalls the 4-line entry (cursor on line 4); Up moves to line 3
      // (`  2`); Right twice puts cursor after `2`; typing `0` makes `  20`.
      { send: '\x1b[A\x1b[A\x1b[C\x1b[C0\r' },
      { send: '_\r' },
      { send: '\x04' }
    ]);

    expect(res.status).toBe(0);
    expect(res.output).toContain('30\r\n');
    expect(res.output).toContain('[\r\n  1,\r\n  2\r\n]');
    expect(res.output).toContain('[\r\n  1,\r\n  20\r\n]');
  });

  test('keeps a bracketed paste together and handles Ctrl-C at prompt and in an endless loop', () => {
    const res = runFlanPty(['--tty=none'], [
      { send: '\x1b[200~const a = 7\n=> a * 6\x1b[201~\r' },
      { send: 'while (true) {}\r', wait: 0.25 },
      { send: '\x03', wait: 0.35 },
      { send: 'a + 1\r' },
      { send: '\x03' },
      { send: '\x03' }
    ]);

    expect(res.status).toBe(0);
    expect(res.output).toContain('42\r\n');
    expect(res.output).toContain('Interrupted.\r\n');
    expect(res.output).toContain('8\r\n');
  });

  test('reads synchronously from `stdin` and exits with `intrinsics.exit.break()` status', () => {
    const res = runFlanPty(['--tty=none'], [
      { send: 'dataFormats.string.read(stdin)\r', wait: 0.25 },
      { send: 'from terminal\r', wait: 0.25 },
      { send: 'intrinsics.exit.break(5)\r', wait: 0.25 }
    ]);

    expect(res.status).toBe(5);
    expect(res.output).toContain('"from terminal"\r\n');
  });

  test('applies `--tty` colors in interactive output', () => {
    const res = runFlanPty(['--tty={ color: @ansi16, colorMode: @light }'], [
      { send: '123\r' },
      { send: '\x04' }
    ]);

    expect(res.status).toBe(0);
    expect(res.output).toContain('\x1b[34m123\x1b[0m');
  });
});
