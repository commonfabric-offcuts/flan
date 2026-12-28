/* global TextEncoder, setTimeout */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import process from 'node:process';
import { PassThrough } from 'node:stream';
import { URL, fileURLToPath } from 'node:url';

import { PythonPty } from './PythonPty.js';

import { NodeRepl } from '#x/NodeRepl';

/**
 * @type {string} The start of the message with which a session ends once the
 * program has closed a standard stream.
 */
const STREAMS_REQUIRED = 'Exiting: Flan\'s interactive mode requires all of '
  + '`stdin`, `stdout`, and `stderr` to be open.';

/** @type {string} The path of the `flan` CLI, in its package's `bin/`. */
const FLAN = fileURLToPath(
  new URL('../../flan-cmd/bin/flan.js', import.meta.url));

/** @type {string} The path of `@this/cli-node`'s `NodeRepl` module. */
const NODE_REPL_MODULE = fileURLToPath(
  new URL('../export/NodeRepl.js', import.meta.url));

/**
 * @type {string} What a session writes for a new prompt, with nothing typed at
 * it yet, where it edits the entry itself.
 */
const PROMPT = '> \x1b[K';

/**
 * @type {string} What a session writes for a new prompt where it leaves the
 * editing to the terminal.
 */
const PLAIN_PROMPT = '\n> ';

/**
 * @type {string} A statement which shows, once the terminal has `running`, that
 * the entry it is in has begun to run. The entry's own text does not have that
 * word.
 */
const SAY_RUNNING = 'stdout.printStr(`run${"ning"}`);';

/**
 * @type {string} Python helper that spawns a command attached to a real PTY,
 * feeds keystroke steps (passed as JSON in argv[1]), optionally sends a
 * signal, checks `termios` `ECHO | ICANON` before and after, and returns a
 * JSON object `{ status, output, ttyRestored }`.
 *
 * After it types each step, and before the first, it waits until the command
 * has written what the step is to bring (`until`, or by default, the prompt),
 * or has ended. Waiting for that too long is an error.
 *
 * It leaves out every `^C`, which is the terminal's echo of a `Ctrl-C`: Linux
 * sends the signal first, so the echo can come amid what the command writes
 * for it.
 *
 * It types a `Ctrl-D` only once the terminal is in raw mode, as it is at the
 * session's prompt. While an entry runs, the terminal is in line mode, and
 * Linux then takes a `Ctrl-D` for an end of file, which a later read in raw
 * mode gets as a `NUL`. So the session would never see it.
 */
const PTY_DRIVER = [
  'import fcntl, json, os, select, signal, subprocess, sys, termios, time',
  'spec = json.loads(sys.argv[1])',
  'prompt = spec["prompt"]',
  'sig_name = spec.get("signal")',
  'master, slave = open_pty()',
  'mask = termios.ECHO | termios.ICANON',
  'before_flags = termios.tcgetattr(master)[3] & mask',
  'env = os.environ.copy()',
  'env["TERM"] = spec["term"]',
  'def setup_ctty():',
  '  os.setsid()',
  '  fcntl.ioctl(slave, termios.TIOCSCTTY, 0)',
  'proc = subprocess.Popen(',
  '  spec["cmd"], stdin=slave, stdout=slave, stderr=slave, close_fds=True,',
  '  env=env, preexec_fn=setup_ctty)',
  'output = b""',
  'def read_some(wait):',
  '  global output',
  '  if select.select([master], [], [], wait)[0]:',
  '    try:',
  '      output += os.read(master, 65536)',
  '    except OSError:',
  // The terminal may have been taken away, as the command ends.
  '      time.sleep(wait)',
  'def wait_for(is_done, what):',
  '  deadline = time.time() + LIMIT',
  '  while (proc.poll() is None) and not is_done():',
  '    if time.time() > deadline:',
  '      proc.kill()',
  '      sys.exit("Waited too long for %s; the terminal showed: %r"',
  '        % (what, output))',
  '    read_some(0.02)',
  'def shows(text, start):',
  '  return text.encode("utf-8") in output[start:].replace(b"^C", b"")',
  'def is_raw():',
  '  return not (termios.tcgetattr(master)[3] & termios.ICANON)',
  'wait_for(lambda: shows(prompt, 0), "the first prompt")',
  'for step in spec["steps"]:',
  '  if proc.poll() is not None:',
  '    break',
  '  start = len(output)',
  '  raw = step["send"].encode("utf-8")',
  '  if raw.endswith(b"\\x04"):',
  '    wait_for(is_raw, "raw mode")',
  '  for off in range(0, len(raw), 512):',
  '    os.write(master, raw[off:off + 512])',
  '    if len(raw) > 512:',
  '      read_some(0.03)',
  '  until = step.get("until", prompt)',
  '  wait_for(lambda: shows(until, start), "%r after %r" % (until, step["send"]))',
  '  time.sleep(step.get("sleep", 0))',
  'if sig_name and (proc.poll() is None):',
  '  proc.send_signal(getattr(signal, sig_name))',
  'wait_for(lambda: False, "the end")',
  'output += read_rest(master, slave)',
  'after_flags = termios.tcgetattr(master)[3] & mask',
  'print(json.dumps({',
  '  "status": proc.returncode,',
  '  "output": output.replace(b"^C", b"").decode("utf-8", "replace"),',
  '  "ttyRestored": (before_flags == after_flags)',
  '}))'
].join('\n');

/**
 * @typedef {{ send: string, until?: string, sleep?: number }} Step What the
 *   driver types; what it then waits for, which is the prompt by default; and
 *   how long after that it reads nothing, in seconds, if at all.
 */

/**
 * Runs a command in a real PTY with keystroke steps.
 *
 * @param {Array<string>} cmd Command and arguments.
 * @param {Array<Step>} steps Keystroke steps.
 * @param {{ signal?: string, term?: string, prompt?: string }} [opts] Optional
 *   signal to deliver after steps; value of `TERM` (`xterm-256color` by
 *   default); and what the command writes for a new prompt ({@link PROMPT} by
 *   default).
 * @returns {{ status: number, output: string, ttyRestored: boolean }} Outcome.
 */
function runCmdPty(cmd, steps, opts = {}) {
  return PythonPty.run(PTY_DRIVER, {
    cmd, steps,
    signal: opts.signal ?? null,
    term:   opts.term ?? 'xterm-256color',
    prompt: opts.prompt ?? PROMPT
  });
}

/**
 * Runs `flan` in a real PTY with keystroke steps.
 *
 * @param {Array<string>} args CLI arguments for `flan`.
 * @param {Array<Step>} steps Keystroke steps.
 * @param {{ signal?: string, term?: string, prompt?: string }} [opts] The
 *   options of {@link runCmdPty}.
 * @returns {{ status: number, output: string, ttyRestored: boolean }} Outcome.
 */
function runFlanPty(args, steps, opts = {}) {
  return runCmdPty([process.execPath, FLAN, ...args], steps, opts);
}

/**
 * Runs `NodeRepl.run()` over synthetic TTY `PassThrough` streams, recording
 * every evaluated entry and all terminal output.
 *
 * @param {Array<string>} inputs Raw terminal chunks to write in sequence.
 * @param {{ onEval?: (entry: string) => { exitStatus: ?number,
 *   wrotePartialLine: boolean }, takeTerminalInput?: () => Uint8Array,
 *   keepInputOpen?: boolean, onOutput?: (output: string,
 *   write: (chunk: string) => void) => void }} [opts] Optional custom
 *   evaluator; the `takeTerminalInput` option of `NodeRepl.run()`; whether to
 *   leave the input open after the chunks, for a session which an entry ends;
 *   and what to call each time there is more output, with all of it so far, and
 *   a function which writes a further chunk.
 * @returns {Promise<{ status: number, entries: Array<string>,
 *   output: string }>} The session outcome.
 */
async function driveRepl(inputs, opts = {}) {
  const input  = /** @type {*} */ (new PassThrough());
  const output = /** @type {*} */ (new PassThrough());
  let   out    = '';

  input.isTTY      = true;
  input.setRawMode = () => { /* Synthetic TTY. */ };
  output.isTTY     = true;
  output.columns   = 80;
  output.on('data', (chunk) => {
    out += chunk.toString('utf-8');
    opts.onOutput?.(out, (typed) => { input.write(typed); });
  });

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
    version:           '0.2.0',
    takeTerminalInput: opts.takeTerminalInput,
    input,
    output
  });

  for (const chunk of inputs) {
    input.write(chunk);
  }

  if (!opts.keepInputOpen) {
    input.end();
  }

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

  test('passes `.name`, `.5`, and multi-line `/exit` entries straight to Flan, and prints `/exit` on Ctrl-C', async () => {
    const result = await driveRepl([
      '.foo\r',
      '.exit\r',
      '.5\r',
      '([1, 2, 3]\x1b\r.length)\r',
      '(intrinsics\x1b\r.exit\x1b\r)\r',
      '1 + 2\x1b\r/exit\r',
      '\x1b[200~1 + 2\n/exit\x1b[201~\r',
      '\x03',
      '\x03'
    ]);

    expect(result.status).toBe(0);
    expect(result.entries).toEqual([
      '.foo',
      '.exit',
      '.5',
      '([1, 2, 3]\n.length)',
      '(intrinsics\n.exit\n)',
      '1 + 2\n/exit',
      '1 + 2\n/exit'
    ]);
    expect(result.output).not.toContain('Invalid REPL keyword');
    expect(result.output).toContain(
      '(To exit, press Ctrl+C again or Ctrl+D or type /exit)');
    expect(result.output).not.toContain('type .exit');
  });

  test('reads what `takeTerminalInput` gives before its input, as it starts and after each entry', async () => {
    const taken  = ['1 + 2\r', '', 'exit\r'];
    const result = await driveRepl(['3 + 4\r'], {
      takeTerminalInput: () => new TextEncoder().encode(taken.shift() ?? ''),
      onEval:            (entry) => ({
        exitStatus: (entry === 'exit') ? 0 : null, wrotePartialLine: false
      }),
      keepInputOpen: true
    });

    expect(result.status).toBe(0);
    expect(result.entries).toEqual(['1 + 2', '3 + 4', 'exit']);
    expect(taken).toEqual([]);
  });

  test('ends the session at Ctrl-D only on an empty entry, and otherwise deletes the character after the cursor', async () => {
    const result = await driveRepl([
      // At the end of an entry, and on an empty last line of one: nothing.
      '1 + 2\x04\r',
      '[1,\x1b\r\x04 2]\r',
      '   \x04\r',
      // At the start of one (`Ctrl-A`), deleting the `1`.
      '12 + 3\x01\x04\r',
      // On an empty entry: the end of the session, with the input still
      // open.
      '\x04'
    ], { keepInputOpen: true });

    expect(result.status).toBe(0);
    expect(result.entries).toEqual(['1 + 2', '[1,\n 2]', '   ', '2 + 3']);
  });

  test.each([
    ['an entry which exits',     'exit\r',          7, ['exit']],
    ['`Ctrl-D`',                 '\x04',            0, []],
    ['a second `Ctrl-C`',        '\x03\x03',        0, []],
    ['an entry then `Ctrl-D`',   '1\r\x04',         0, ['1']]
  ])('evaluates nothing after %s in the same read', async (label_unused, ending, status, entries) => {
    const onEval = (/** @type {string} */ entry) => ({
      exitStatus: (entry === 'exit') ? 7 : null, wrotePartialLine: false
    });

    for (const rest of ['2\r', '2\x1b\r3\r', '\x1b[200~2\n3\x1b[201~\r', '\x04', '\x03\x03']) {
      const result = await driveRepl([`${ending}${rest}`], {
        onEval, keepInputOpen: true
      });

      expect(result.status).toBe(status);
      expect(result.entries).toEqual(entries);
    }
  });

  test('reads a key as itself after an Escape which ended a reply that stopped', async () => {
    let isTyped = false;

    const result = await driveRepl(['\x1b]11;x\x1b'], {
      keepInputOpen: true,
      onOutput:      (output, write) => {
        // The start of the reply is read as typed once the session gives up on
        // the rest. It then waits 25 msec for the rest of what the Escape may
        // start. Timers run in the order in which they are due, however late
        // they are, so this one is after that. An `Opt-B` would go back a word.
        if (!isTyped && output.includes(']11;x')) {
          isTyped = true;
          setTimeout(() => write('b\r\x04'), 100);
        }
      }
    });

    expect(result.status).toBe(0);
    expect(result.entries).toEqual([']11;xb']);
  });

  test('propagates `exitStatus` from `session.evaluate()`', async () => {
    const result = await driveRepl(['exit\r'], {
      onEval: () => ({ exitStatus: 42, wrotePartialLine: false })
    });

    expect(result.status).toBe(42);
    expect(result.entries).toEqual(['exit']);
  });

  test('keeps nothing of an entry which `Ctrl-C` cleared', async () => {
    const result = await driveRepl([
      '1\r', '2\x1b\r3', '\x03', '\r', '\x10\r', '\x04'
    ]);

    expect(result.entries).toEqual(['1', '', '1']);
  });

  test('keeps the latest 1,000 entries', async () => {
    const entries = Array.from({ length: 1001 }, (_unused, i) => `${i}`);
    const result  = await driveRepl([
      ...entries.map((e) => `${e}\r`),
      `${'\x10'.repeat(1000)}\r`,
      '\x04'
    ]);

    expect(result.entries).toEqual([...entries, '1']);
  });
});

describe('NodeRepl (real PTY end-to-end)', () => {
  const reason = PythonPty.skipReason();

  if (reason !== null) {
    test(`is skipped: ${reason}`, () => {
      expect(reason).not.toBeNull();
    });
    return;
  }

  test('evaluates entries, supports Opt-Enter, multi-line history edit, and Ctrl-D', () => {
    const res = runFlanPty(['--tty=none'], [
      { send: 'x = 10\r' },
      { send: 'const y = x + 5\x1b\ry * 2\r' },
      { send: '[\x1b\r  1,\x1b\r  2\x1b\r]\r' },
      // Up recalls the 4-line entry (cursor on line 4); Up moves to line 3
      // (`  2`); Right twice puts cursor after `2`; typing `0` makes `  20`.
      { send: '\x1b[A\x1b[A\x1b[C\x1b[C0\r' },
      { send: '_\r' },
      { send: '\x04' }
    ]);

    expect(res.status).toBe(0);
    expect(res.ttyRestored).toBe(true);
    expect(res.output).toContain('30\r\n');
    expect(res.output).toContain('[\r\n  1,\r\n  2\r\n]');
    expect(res.output).toContain('[\r\n  1,\r\n  20\r\n]');
  });

  test('ends cleanly, with the status asked for, whatever is typed after what ends the session', () => {
    for (const [ending, status] of [
      ['/exit\r', 0],
      ['intrinsics.exit.break(3)\r', 3],
      ['\x04', 0],
      ['\x03\x03', 0]
    ]) {
      const res = runFlanPty(['--tty=none'], [
        { send: `${ending}1000 + 234\r` }
      ]);

      expect(res.status).toBe(status);
      expect(res.ttyRestored).toBe(true);
      expect(res.output).not.toContain('1234');
      expect(res.output).not.toContain('Error');
    }
  });

  test('edits with keys which come together, and goes on with the entry after `Ctrl-Z`', () => {
    const res = runFlanPty(['--tty=none'], [
      { send: '13\x1b[D2\r' },
      // No shell stops the process here, so the session goes on by itself. What
      // is typed in the meantime waits.
      { send: '45\x1a6\r', until: 'm456\r\n\x1b[?2004h' },
      { send: '\x04' }
    ]);

    expect(res.status).toBe(0);
    expect(res.ttyRestored).toBe(true);
    expect(res.output).toContain('> 123');
    expect(res.output).toContain('m123\r\n');
    expect(res.output).toContain('> 45');
    expect(res.output).toContain('m456\r\n');
  });

  test('handles slash commands, dot lines, multi-line `/exit`, history, and Ctrl-C hint', () => {
    const res = runFlanPty(['--tty=none'], [
      { send: '([1, 2, 3]\x1b\r.length)\r' },
      { send: '([1, 2, 3]\x1b\r  .length)\r' },
      { send: '(intrinsics\x1b\r.exit\x1b\r).class.name\r' },
      { send: '.exit\r' },
      { send: '.foo\r' },
      { send: '.5\r' },
      { send: '  /help  \r' },
      // Up recalls `  /help  ` from history and runs it again.
      { send: '\x1b[A\r' },
      { send: '/foo\r' },
      { send: '/exit/\r' },
      { send: '/exit/g\r' },
      { send: '/ exit\r' },
      { send: '1\x1b\r/exit\r' },
      { send: '\x1b[200~1\n/exit\x1b[201~\r' },
      // Single Ctrl-C on empty prompt shows `/exit` hint without exiting.
      { send: '\x03' },
      { send: '  /exit  \r' }
    ]);

    expect(res.status).toBe(0);
    expect(res.ttyRestored).toBe(true);
    expect(res.output).toContain('3\r\n');
    expect(res.output).toContain('@Breaker\r\n');
    expect(res.output).toContain('/exit   Exit the session');
    expect(res.output).toContain('Unknown command: `/foo`. Try `/help`.');
    expect(res.output).toContain(
      '(To exit, press Ctrl+C again or Ctrl+D or type /exit)');
    expect(res.output).not.toContain('Invalid REPL keyword');
    expect(res.output).not.toContain('type .exit');
  });

  test('handles non-BMP characters typed, edited, and pasted, and very long lines', () => {
    const longStr = 'a'.repeat(2500);
    const res     = runFlanPty(['--tty=none'], [
      { send: '"🍮a"\x7f\x7fb"\r' },
      { send: '"a🍮"\x7f\x7fb"\r' },
      { send: '\x1b[200~"🍮🍮"\x1b[201~\r' },
      { send: `("${longStr}").length\r` },
      { send: '\x04' }
    ]);

    expect(res.status).toBe(0);
    expect(res.ttyRestored).toBe(true);
    expect(res.output).toContain('"🍮b"');
    expect(res.output).toContain('"ab"');
    expect(res.output).toContain('"🍮🍮"');
    expect(res.output).toContain('2500\r\n');
  });

  test('handles an entry that writes over 200 KiB to stdout', () => {
    const line100 = 'x'.repeat(100);
    const res     = runFlanPty(['--tty=none'], [
      {
        send: `const s = "${line100}\\n"; let i = 0; `
          + 'while (i < 2000) { stdout.printStr(s); i += 1 }; "DONE"\r'
      },
      { send: '40 + 2\r' },
      { send: '\x04' }
    ]);

    expect(res.status).toBe(0);
    expect(res.ttyRestored).toBe(true);
    // Subtract 1 for the echoed input line itself.
    expect(res.output.split(line100).length - 2).toBe(2000);
    expect(res.output).toContain('"DONE"\r\n');
    expect(res.output).toContain('42\r\n');
  });

  test('handles Ctrl-C at prompt, and restores checkpoint with open files', () => {
    const tmpDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'flan-repl-'));
    const outPath = path.join(tmpDir, 'out.txt');
    const newPath = path.join(tmpDir, 'new.txt');

    try {
      const res = runFlanPty(['--tty=none'], [
        { send: '\x1b[200~let a = 7\na * 6\x1b[201~\r' },
        { send: `const f = fileSystem.openWrite("${outPath}"); f.printStr("before\\n")\r` },
        { send: `a = 999; const f2 = fileSystem.openWrite("${newPath}"); f2.printStr("part\\n"); ${SAY_RUNNING} while (true) {}\r`, until: 'running' },
        { send: '\x03' },
        { send: 'f.printStr("after\\n"); a + 1\r' },
        { send: '\x03' },
        { send: '\x03' }
      ]);

      expect(res.status).toBe(0);
      expect(res.ttyRestored).toBe(true);
      expect(res.output).toContain('42\r\n');
      expect(res.output).toContain(
        'Interrupted.\r\nNote: Checkpoint restored from before this entry.\r\n');
      // `a` was rolled back to 7 on Ctrl-C, so `a + 1` is 8.
      expect(res.output).toContain('8\r\n');
      expect(fs.readFileSync(outPath, 'utf-8')).toBe('before\nafter\n');
      expect(fs.readFileSync(newPath, 'utf-8')).toBe('part\n');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  describe('Ctrl-C with a child vat in the middle of a call', () => {
    /**
     * Runs a session which makes vats, interrupts an entry, and then says
     * which of the vats have ended, and why. The vats are `one` and `two`,
     * whose faces `f1` and `f2` call the face they are given, or never return
     * if they are given none; `sub`, which `one` made, and whose face is `f3`;
     * and `fresh`, which is yet to be initialized, and never finishes that.
     *
     * @param {string} entry The entry to interrupt.
     * @returns {string} The session's output from the interrupted entry on.
     */
    const outputAfter = (entry) => {
      const spin  = 'stdout.printStr(`running`); while (true) {}';
      const face  = 'fn (?g) { try { if (!g?) { ' + spin + ' }; '
        + 'return (g instanceof Int) ? g * 70 : g() } finally { 1 } }';
      const child = `fn main() => ${face}`;
      const maker = 'const made = vats.make(child, grant: { :stdout }); const f = made.init(); '
        + `fn main() => [${face}, f]`;
      const ended = '[one, two, one.children[0], fresh]'
        + '.map(fn (unused i, v) => v.ended ? v.endReason.tag : @live)';
      const res   = runFlanPty(['--tty=none'], [
        {
          send: `const child = dataFormats.flanCode.parse("${child}")\r`
        },
        {
          send: `const one = vats.make(dataFormats.flanCode.parse("${maker}"), `
            + 'grant: { :child, :stdout, :vats })\r'
        },
        { send: 'const faces = one.init(); f1 = faces[0]; f3 = faces[1]\r' },
        { send: 'const two = vats.make(child, grant: { :stdout }); f2 = two.init()\r' },
        { send: `const fresh = vats.make(dataFormats.flanCode.parse("fn main() { ${spin} }"), grant: { :stdout })\r` },
        { send: `${entry}\r`, until: 'running' },
        { send: '\x03' },
        { send: `${ended}\r` },
        { send: 'f2(60)\r' },
        { send: 'f1(60)\r' },
        { send: '\x04' }
      ]);

      expect(res.status).toBe(0);
      return res.output.slice(res.output.indexOf('Interrupted.'));
    };

    const INTERRUPTED = '@core.problem.EndedByInterrupt@1';
    const WITH_MAKER  = '@core.problem.EndedByController@1';

    /**
     * Makes the pattern of the array of what became of the vats.
     *
     * @param {...string} fates What became of each.
     * @returns {RegExp} The pattern.
     */
    const fatesOf = (...fates) => new RegExp(
      `\\[\\s+${fates.join(',\\s+').replaceAll('.', '\\.')}\\s+\\]`);

    test('ends the child, and the vats beneath it, and no other', () => {
      const output = outputAfter('f1()');

      expect(output).toMatch(fatesOf(INTERRUPTED, '@live', WITH_MAKER, '@live'));
      expect(output).toContain('4200\r\n');
      expect(output).toContain(
        'The vat has ended: The vat was ended by an interrupt.');
    });

    test('ends the child\'s child, at the second level, and not the child', () => {
      expect(outputAfter('f3()'))
        .toMatch(fatesOf('@live', '@live', INTERRUPTED, '@live'));
    });

    test('ends each of two children, one in the other\'s call', () => {
      expect(outputAfter('f1(f2)'))
        .toMatch(fatesOf(INTERRUPTED, INTERRUPTED, WITH_MAKER, '@live'));
    });

    test('tells a child and its child each in a call apart from one which ends with its maker', () => {
      for (const entry of ['f1(f3)', 'f3(f1)']) {
        expect(outputAfter(entry))
          .toMatch(fatesOf(INTERRUPTED, '@live', INTERRUPTED, '@live'));
      }
    });

    test('ends one which it stops in its `init`', () => {
      expect(outputAfter('fresh.init()'))
        .toMatch(fatesOf('@live', '@live', '@live', INTERRUPTED));
    });
  });

  test('reads synchronously from `stdin` across entries, survives Ctrl-C on `stdin`, and exits with `intrinsics.exit.break()` status', () => {
    const readLine = 'dataFormats.string.reader('
      + 'new base.RewindableInputStream(stdin)).read()\r';
    const res = runFlanPty(['--tty=none'], [
      { send: 'sIn = new base.RewindableInputStream(stdin); rIn = dataFormats.string.reader(sIn)\r' },
      { send: `${SAY_RUNNING} rIn.read()\r`, until: 'running' },
      { send: 'from terminal\r' },
      // Interrupt while waiting for typed input: old wrapper/reader close,
      // but `stdin` itself stays open for a new wrapper. Nothing shows when the
      // read has begun, so this gives it time to.
      { send: `${SAY_RUNNING} rIn.read()\r`, until: 'running', sleep: 0.25 },
      { send: '\x03' },
      { send: 'rIn.read()\r' },
      { send: `${SAY_RUNNING} ${readLine}`, until: 'running' },
      { send: 'second line\r' },
      { send: 'intrinsics.exit.break(5)\r' }
    ]);

    expect(res.status).toBe(5);
    expect(res.ttyRestored).toBe(true);
    expect(res.output).toContain('"from terminal"\r\n');
    expect(res.output).toContain(
      'Interrupted.\r\nNote: Checkpoint restored from before this entry.\r\n');
    expect(res.output).toContain(
      'Cannot read from this reader of `stdin`: a read of it was stopped.'
      + ' Make a new one.');
    expect(res.output).toContain('"second line"\r\n');
  });

  describe('once the program has closed a standard stream', () => {
    /**
     * Runs a session which is to end by itself, with status 1 and the terminal
     * restored, and gives what it wrote once the last entry began to run.
     *
     * @param {...string} entries The entries, the last of which ends the
     *   session.
     * @returns {string} The output, with `\n` for each line break.
     */
    const outputOfLast = (...entries) => {
      const res = runFlanPty(['--tty=none'], entries.map(
        (entry) => ({ send: `${entry}\r` })));

      expect(res.status).toBe(1);
      expect(res.ttyRestored).toBe(true);

      // Leaving the prompt, to run an entry, turns the terminal's modes off.
      return res.output.split('\x1b[?2004l\x1b[>4;0m').at(-1)
        .replaceAll('\r\n', '\n');
    };

    test.each([
      ['stdin.close()', '`stdin` is'],
      ['stdout.close()', '`stdout` is'],
      ['stdout.close(); stdin.close()', '`stdin` and `stdout` are']
    ])('ends, saying what is closed: `%s`', (entry, what) => {
      expect(outputOfLast(entry))
        .toBe(`${STREAMS_REQUIRED} ${what} now closed.\n`);
    });

    test.each([
      'stderr.close()',
      'stderr.close(); [1][@x]',
      'stdin.close(); stdout.close(); stderr.close()'
    ])('ends silently if `stderr` is closed: `%s`', (entry) => {
      expect(outputOfLast(entry)).toBe('');
    });

    test('ends after the entry\'s failure', () => {
      expect(outputOfLast('stdout.printStr("a"); stdout.close(); [1][@x]'))
        .toBe('a\n(entry #1):1:39-45: Index must be an `Int`; got a value of class '
          + `\`Symbol\`.\n${STREAMS_REQUIRED} \`stdout\` is now closed.\n`);
    });

    test('ends after `Ctrl-C`', () => {
      const res = runFlanPty(['--tty=none'], [
        { send: `stdin.close(); ${SAY_RUNNING} while (true) {}\r`, until: 'running' },
        { send: '\x03' }
      ]);

      expect(res.status).toBe(1);
      expect(res.ttyRestored).toBe(true);
      expect(res.output).toContain('Interrupted.\r\n'
        + 'Note: Checkpoint restored from before this entry.\r\n'
        + `${STREAMS_REQUIRED} \`stdin\` is now closed.\r\n`);
    });

    test('ends if a child vat closed it', () => {
      expect(outputOfLast(
        'const v = vats.make(dataFormats.flanCode.parse('
          + '"fn main() => fn () { stdout.close() }"), grant: { :stdout })',
        'const f = v.init()',
        'f()'
      )).toBe(`${STREAMS_REQUIRED} \`stdout\` is now closed.\n`);
    });
  });

  test('applies `--tty` colors in interactive output', () => {
    const res = runFlanPty(['--tty={ color: @ansi16, colorMode: @light }'], [
      { send: '123\r' },
      { send: '\x04' }
    ]);

    expect(res.status).toBe(0);
    expect(res.ttyRestored).toBe(true);
    expect(res.output).toContain('\x1b[34m123\x1b[0m');
  });

  test('writes no escape sequences, and leaves editing to the terminal, where `TERM` is `dumb`', () => {
    const res = runFlanPty([], [
      // The terminal's line mode does the backspacing.
      { send: '1 + 9\x7f2\r' },
      { send: '20\x1b\r' },
      { send: 'typed\x03', until: '/exit)\r\n> ' },
      { send: `${SAY_RUNNING} while (true) {}\r`, until: 'running' },
      { send: '\x03', until: 'this entry.\r\n> ' },
      { send: '30 + 4\r' },
      { send: '\x03' },
      { send: '\x03' }
    ], { term: 'dumb', prompt: PLAIN_PROMPT });

    expect(res.status).toBe(0);
    expect(res.ttyRestored).toBe(true);
    expect(res.output).not.toContain('\x1b');
    expect(res.output).toContain('\r\n3\r\n> ');
    expect(res.output).toContain('\r\n20\r\n> ');
    expect(res.output).toContain('Interrupted.\r\n');
    expect(res.output).toContain('\r\n34\r\n> ');
    expect(res.output).not.toContain('Unbound');
  });

  test.each([
    ['at the prompt', { send: '1 + 1\r', until: '2\r\n> ' }],
    ['as an entry runs', { send: `${SAY_RUNNING} while (true) {}\r`, until: 'running' }]
  ])('is ended by Ctrl-C %s, as by `SIGINT`, where stdout is not a terminal', (when_unused, step) => {
    // The session's stdout is a pipe. The shell which says how it ended goes
    // on after the `SIGINT`, which the terminal sends to all of these.
    const script = '{ trap : INT; "$0" "$1"; echo "status $?" >&2; } | cat';
    const res    = runCmdPty(['sh', '-c', script, process.execPath, FLAN], [
      step,
      { send: '\x03', until: 'status 130' }
    ], { prompt: PLAIN_PROMPT });

    expect(res.output).toContain('status 130');
    expect(res.output).not.toContain('Interrupted');
  });

  test('interrupts huge result printing without killing the session and survives a second Ctrl-C', () => {
    const printRes = runFlanPty(['--tty=none'], [
      {
        // Within the limits past which a result is cut short, but still about
        // 900 kB: some 900 lines, nearly all of them a string of the most
        // characters which is written. So it is far from written when the
        // `Ctrl-C` comes, since nothing is read from the terminal meanwhile.
        send: 'let s = "x"; let k = 0; while (k < 10) { s = `${s}${s}`; k += 1 }; '
          + 'let r = []; while (r.length < 100) { r = [...r, s] }; '
          + 'let a = []; while (a.length < 9) { a = [...a, r] }\r'
      },
      { send: 'const kept = a.length; a\r', until: '[\r\n  [', sleep: 0.25 },
      { send: '\x03' },
      { send: '[kept, _.length]\r' },
      { send: '\x04' }
    ]);

    expect(printRes.status).toBe(0);
    expect(printRes.ttyRestored).toBe(true);
    expect(printRes.output).toContain('Interrupted while printing.');
    expect(printRes.output).not.toContain('Checkpoint restored');
    expect(printRes.output).not.toContain('... cut at');
    expect(printRes.output).toContain('[\r\n  9,\r\n  9\r\n]');

    const followUpRes = runFlanPty(['--tty=none'], [
      { send: 'const alive = 42\r' },
      { send: `${SAY_RUNNING} while (true) {}\r`, until: 'running' },
      // The second comes as the session deals with the first, or just after.
      { send: '\x03', until: '', sleep: 0.05 },
      { send: '\x03', until: 'this entry.' },
      { send: 'alive\r', until: '42\r\n' },
      { send: '\x04' }
    ]);

    expect(followUpRes.status).toBe(0);
    expect(followUpRes.ttyRestored).toBe(true);
    expect(followUpRes.output).toContain('42\r\n');
  });

  test('restores terminal modes and raw mode on `SIGTERM` and uncaught crashes', () => {
    const termRes = runFlanPty(['--tty=none'], [], { signal: 'SIGTERM' });

    expect(termRes.status).toBe(-15);
    expect(termRes.ttyRestored).toBe(true);
    expect(termRes.output).toContain('\x1b[?2004l\x1b[>4;0m');

    const crashScript = [
      `const { NodeRepl } = await import(${JSON.stringify(NODE_REPL_MODULE)});`,
      'setTimeout(() => { throw new Error("boom"); }, 150);',
      'await NodeRepl.run({',
      '  warmStyles: () => {},',
      '  evaluate: () => ({ exitStatus: null, wrotePartialLine: false }),',
      '  close: () => {}',
      '});'
    ].join('\n');
    const crashRes = runCmdPty(
      [process.execPath, '--input-type=module', '-e', crashScript], []);

    expect(crashRes.status).toBe(1);
    expect(crashRes.ttyRestored).toBe(true);
    expect(crashRes.output).toContain('Error: boom');
    expect(crashRes.output).toContain('\x1b[?2004l\x1b[>4;0m');
  });
});
