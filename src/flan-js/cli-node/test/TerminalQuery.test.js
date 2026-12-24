/**
 * Runs `TerminalQuery`, and the `flan` and `fvi` CLIs which ask through it,
 * as programs whose controlling terminal is a pseudo-terminal that answers
 * the background query, with a line typed ahead at it, to check where that
 * line goes: to whatever reads the terminal next (stdin when stdin is the
 * terminal, a file opened as `/dev/tty`, or a `flan` session's prompt),
 * whichever output the answer is for. The pseudo-terminal comes from Python's
 * `pty` module, since Node has no way to make one; where there is no
 * `python3`, the tests are skipped, and one test, named for the reason, stands
 * in for them. It also types the keys which send a signal, such as `Ctrl-C`,
 * during the exchange. This package is Node-only, so these tests never run in a
 * browser.
 */

import * as childProcess from 'node:child_process';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';

/** @type {string} The path of the `flan` CLI, in its package's `bin/`. */
const FLAN = fileURLToPath(
  new URL('../../flan-cmd/bin/flan.js', import.meta.url));

/** @type {string} The path of the `fvi` CLI, in its package's `bin/`. */
const FVI = fileURLToPath(new URL('../../fvi/bin/fvi.js', import.meta.url));

/** @type {string} The path of `@this/cli-node`'s `TerminalQuery` module. */
const TERMINAL_QUERY_MODULE = fileURLToPath(
  new URL('../export/TerminalQuery.js', import.meta.url));

/** @type {string} The terminal's reply with the background color `#123456`. */
const ANSWER_COLOR = '\x1b]11;rgb:1212/3434/5656\x07';

/** @type {string} The terminal's reply to DA1, which ends the exchange. */
const ANSWER_END = '\x1b[?62;22c';

/** @type {string} The terminal's answer to the query. */
const ANSWER = `${ANSWER_COLOR}${ANSWER_END}`;

/**
 * @type {number} How long after a query a late answer comes, in seconds:
 * well after the one second for which the query waits.
 */
const LATE = 2;

/**
 * @type {string} Python program that runs a command (given, with the rest of
 * the spec, as JSON in `argv[1]`) with a new pseudo-terminal as its
 * controlling terminal, and each of its stdin, stdout, and stderr the
 * terminal, a pipe, or `/dev/null`. Before the command starts, it types
 * `typed` at the terminal. It answers each background query with
 * `answerParts`, each part `[delay, text]` written the given number of
 * seconds after the query (by default, all of `answer` at once), and types
 * each of `steps` in turn, once what the step waits for has happened since
 * the step before: a query (`afterQuery`), the whole of every answer
 * written (`afterAnswer`), the terminal in canonical mode (`canonical`), and
 * text written to the terminal (`until`). A step with a `signal` sends that
 * signal, rather than typing, to the process whose ID the terminal shows after
 * `pid:`. A step which waits for ten seconds ends the run. It prints a JSON
 * object `{ status, queries, terminal, stdout }`: the exit status, how many
 * queries the command made, and what the command wrote to the terminal and to
 * a stdout pipe.
 */
const PTY_DRIVER = [
  'import fcntl, json, os, pty, re, select, signal, subprocess, sys, termios',
  'import time',
  'spec = json.loads(sys.argv[1])',
  'query = b"\\x1b]11;?\\x07\\x1b[c"',
  'parts = [(delay, text.encode("utf-8")) for delay, text in',
  '  spec.get("answerParts", [[0, spec["answer"]]])]',
  'scheduled = []',
  'steps = spec["steps"]',
  'master, slave = pty.openpty()',
  'env = {"PATH": os.environ.get("PATH", ""), "TERM": "xterm-256color"}',
  'def setup_ctty():',
  '  os.setsid()',
  '  fcntl.ioctl(slave, termios.TIOCSCTTY, 0)',
  'def stream(kind):',
  '  return {"terminal": slave, "pipe": subprocess.PIPE,',
  '    "null": subprocess.DEVNULL}[kind]',
  'os.write(master, spec["typed"].encode("utf-8"))',
  'proc = subprocess.Popen(spec["cmd"], stdin=stream(spec["stdin"]),',
  '  stdout=stream(spec["stdout"]), stderr=stream(spec["stderr"]),',
  '  close_fds=True, env=env, preexec_fn=setup_ctty)',
  'os.close(slave)',
  'chunks = {master: []}',
  'names = {master: "terminal"}',
  'for name in ("stdout", "stderr"):',
  '  pipe = getattr(proc, name)',
  '  if pipe is not None:',
  '    chunks[pipe.fileno()] = []',
  '    names[pipe.fileno()] = name',
  'reading = list(chunks)',
  'queries = 0',
  'scanned = 0',
  'step = 0',
  'mark = 0',
  'queries_at = 0',
  'step_deadline = time.time() + 10',
  'deadline = time.time() + 30',
  'def canonical():',
  '  try:',
  '    return bool(termios.tcgetattr(master)[3] & termios.ICANON)',
  '  except termios.error:',
  '    return False',
  'while reading and (time.time() < deadline):',
  '  exited = proc.poll() is not None',
  '  wait = 0.2 if exited else 0.01',
  '  if scheduled:',
  '    wait = max(0, min(wait, scheduled[0][0] - time.time()))',
  '  r, _, _ = select.select(reading, [], [], wait)',
  '  if exited and not r:',
  '    break',
  '  for fd in r:',
  '    try:',
  '      data = os.read(fd, 65536)',
  '    except OSError:',
  '      data = b""',
  '    if data:',
  '      chunks[fd].append(data)',
  '    else:',
  '      reading.remove(fd)',
  '  written = b"".join(chunks[master])',
  '  found = written.find(query, scanned)',
  '  while found != -1:',
  '    scanned = found + len(query)',
  '    queries += 1',
  '    asked = time.time()',
  '    scheduled.extend((asked + delay, text) for delay, text in parts)',
  '    scheduled.sort(key=lambda part: part[0])',
  '    found = written.find(query, scanned)',
  '  while scheduled and (scheduled[0][0] <= time.time()):',
  '    os.write(master, scheduled.pop(0)[1])',
  '  if step < len(steps):',
  '    s = steps[step]',
  '    ready = (not s.get("afterQuery")) or (queries > queries_at)',
  '    if ready and s.get("afterAnswer"):',
  '      ready = (queries > 0) and not scheduled',
  '    if ready and ("until" in s):',
  '      ready = s["until"].encode("utf-8") in written[mark:]',
  '    if ready and s.get("canonical"):',
  '      ready = canonical()',
  '    if ready:',
  '      if "signal" in s:',
  '        pid = int(re.search(rb"pid:(\\d+)", written)[1])',
  '        os.kill(pid, getattr(signal, s["signal"]))',
  '      else:',
  '        os.write(master, s["send"].encode("utf-8"))',
  '      step += 1',
  '      mark = len(written)',
  '      queries_at = queries',
  '      step_deadline = time.time() + 10',
  '    elif time.time() > step_deadline:',
  '      break',
  'if proc.poll() is None:',
  '  proc.kill()',
  'status = proc.wait()',
  'os.close(master)',
  'def text(fd):',
  '  return b"".join(chunks.get(fd, [])).decode("utf-8", "replace")',
  'print(json.dumps({',
  '  "status": status,',
  '  "queries": queries,',
  '  "terminal": text(master),',
  '  "stdout": text(proc.stdout.fileno()) if proc.stdout else ""',
  '}))'
].join('\n');

/**
 * Finds why the tests here cannot run, if they cannot.
 *
 * @returns {?string} The reason, or `null` if they can run.
 */
function skipReason() {
  const probe = childProcess.spawnSync(
    'python3',
    ['-c', 'import os, pty; m, s = pty.openpty(); os.close(m); os.close(s)'],
    { encoding: 'utf-8', timeout: 10_000 });

  if (probe.error) {
    return `\`python3\` could not be run (${probe.error.message})`;
  } else if (probe.status !== 0) {
    return `\`python3\` could not make a pseudo-terminal (status ${probe.status})`;
  }

  return null;
}

/**
 * @typedef {{ send?: string, signal?: string, afterQuery?: boolean,
 *   afterAnswer?: boolean, canonical?: boolean, until?: string }} Step What
 *   the driver types, or the signal it sends, and what it waits for first.
 */

/**
 * Runs a command under the driver.
 *
 * @param {Array<string>} cmd The command and its arguments.
 * @param {{ stdin: string, stdout: string, stderr: string, typed: string,
 *   answerParts?: Array<[number, string]>, later?: string,
 *   steps?: Array<Step> }} spec What each of the standard streams is
 *   (`terminal`, `pipe`, or `null`), the line typed ahead, how the terminal
 *   answers each query (by default, with {@link ANSWER} at once), and either
 *   what is typed once the first exchange is over (`later`, if anything) or
 *   the steps.
 * @returns {{ status: number, queries: number, terminal: string,
 *   stdout: string }} What happened.
 */
function runOnTerminal(cmd, spec) {
  const { later, steps, ...rest } = spec;
  const json   = JSON.stringify({
    ...rest,
    cmd,
    answer: ANSWER,
    steps:  steps ?? ((later === undefined)
      ? []
      : [{ afterQuery: true, canonical: true, send: later }])
  });
  const result = childProcess.spawnSync('python3', ['-c', PTY_DRIVER, json], {
    encoding: 'utf-8',
    timeout:  60_000
  });

  if (result.status !== 0) {
    throw new Error(`The driver failed (${result.status}): ${result.stderr}`);
  }

  return JSON.parse(result.stdout);
}

/**
 * Runs a script which uses `TerminalQuery` in a program of its own under the
 * driver, with stdout a pipe, and gets what it writes there.
 *
 * @param {Array<string>} lines The script's lines, after the import of
 *   `TerminalQuery`. It writes its result to stdout as JSON.
 * @param {string} stdin What stdin is: `terminal` or `null`.
 * @returns {{ queries: number, result: * }} How many background queries the
 *   script made, and its result.
 */
function runTerminalQuery(lines, stdin) {
  const script = [
    'const { TerminalQuery } =',
    `  await import(${JSON.stringify(TERMINAL_QUERY_MODULE)});`,
    ...lines
  ].join('\n');
  const result = runOnTerminal(
    [process.execPath, '--input-type=module', '-e', script],
    { stdin, stdout: 'pipe', stderr: 'terminal', typed: 'typed\n' });

  expect(result.status).toBe(0);

  return { queries: result.queries, result: JSON.parse(result.stdout) };
}

/**
 * Runs `TerminalQuery.queryBackground()` under the driver.
 *
 * @param {string} stdin What stdin is: `terminal` or `null`.
 * @returns {{ color: ?{ r: number, g: number, b: number },
 *   input: string }} What the query gave: the color, and the user's input,
 *   as text.
 */
function queryBackground(stdin) {
  const { queries, result } = runTerminalQuery([
    'let input = "";',
    'const color = TerminalQuery.queryBackground((bytes) => {',
    '  input += new TextDecoder().decode(bytes);',
    '});',
    'process.stdout.write(JSON.stringify({ color, input }));'
  ], stdin);

  expect(queries).toBe(1);

  return result;
}

/**
 * Runs `TerminalQuery.readsTerminal()` under the driver, on stdin and on
 * descriptors opened on `/dev/tty` and on `/dev/null`.
 *
 * @param {string} stdin What stdin is: `terminal` or `null`.
 * @returns {Array<boolean>} What it gave for each, in that order.
 */
function readsTerminal(stdin) {
  const { queries, result } = runTerminalQuery([
    'const fs = await import("node:fs");',
    'process.stdout.write(JSON.stringify([',
    '  0, fs.openSync("/dev/tty", "r"), fs.openSync("/dev/null", "r")',
    '].map((fd) => TerminalQuery.readsTerminal(fd))));'
  ], stdin);

  expect(queries).toBe(0);

  return result;
}

/**
 * Removes the control sequences (CSI), which set colors and move the
 * cursor, from text written to a terminal.
 *
 * @param {string} text The text.
 * @returns {string} The text without them.
 */
function withoutControls(text) {
  // eslint-disable-next-line no-control-regex
  return text.replaceAll(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
}

describe('with a terminal which answers', () => {
  const reason = skipReason();

  if (reason !== null) {
    test(`is skipped: ${reason}`, () => {
      expect(reason).not.toBeNull();
    });
    return;
  }

  test('`queryBackground()` gives back the input it reads, whatever stdin is', () => {
    for (const stdin of ['terminal', 'null']) {
      expect(queryBackground(stdin)).toStrictEqual({
        color: { r: 0x12, g: 0x34, b: 0x56 },
        input: 'typed\n'
      });
    }
  });

  test('`readsTerminal()` is true of `/dev/tty`, and of stdin when it is a terminal', () => {
    expect(readsTerminal('terminal')).toStrictEqual([true, true, false]);
    expect(readsTerminal('null')).toStrictEqual([false, true, false]);
  });

  test('`flan` and `fvi` leave the terminal\'s settings as they found them, whether or not the terminal answers', () => {
    // A shell, as the session's leader, runs the command and reports the
    // terminal's settings before and after it: once the session's leader has
    // ended, the terminal can no longer be asked, and its last close resets
    // some of them.
    const report = 'printf "settings:%s\\n" "$(stty -g)"';
    const script = `${report}; "$@"; status=$?; ${report}; exit $status`;
    /** @type {Array<Array<[number, string]>>} The answers: at once, none. */
    const answers = [[[0, ANSWER]], []];

    for (const cmd of [[FLAN, '--eval', '5'], [FVI, '--read-value=1', 'it']]) {
      for (const answerParts of answers) {
        const result = runOnTerminal(
          ['/bin/sh', '-c', script, 'sh', process.execPath, ...cmd], {
            stdin: 'terminal', stdout: 'terminal', stderr: 'terminal',
            typed: '', answerParts
          });
        const settings = [...result.terminal.matchAll(/settings:([^\r\n]*)/g)]
          .map((match) => match[1]);

        expect(result.status).toBe(0);
        expect(result.queries).toBe(1);
        expect(settings).toHaveLength(2);
        expect(settings[1]).toBe(settings[0]);
      }
    }
  });

  test('`flan` gives a program\'s stdin what was typed ahead, when it asks for the program\'s stderr with stdout piped', () => {
    const result = runOnTerminal([process.execPath, FLAN, '--eval',
      'dataFormats.debug.write(stderr, 1); => stdin.readSome(100)'], {
      stdin: 'terminal', stdout: 'pipe', stderr: 'terminal', typed: 'typed\n',
      later: 'later\n'
    });

    expect(result.status).toBe(0);
    expect(result.queries).toBe(1);
    // The bytes of `typed\n`.
    expect(result.stdout).toBe('#0x[74797065 640a]\n');
  });

  test('`fvi --read-from=/dev/tty` reads what was typed ahead, whatever stdin is', () => {
    for (const stdin of ['terminal', 'null']) {
      const result = runOnTerminal([process.execPath, FVI,
        '--read-format=string', '--write-format=compact', '--read-from=/dev/tty'
      ], {
        stdin, stdout: 'terminal', stderr: 'terminal', typed: 'typed\n',
        later: 'later\n\x04'
      });
      const shown = withoutControls(result.terminal);

      expect(result.status).toBe(0);
      expect(result.queries).toBe(1);
      expect(shown).toContain('"typed"\r\n');
      expect(shown).toContain('"later"\r\n');
    }
  });

  test('`fvi --write-to=/dev/tty` reads what was typed ahead as its input', () => {
    const result = runOnTerminal([process.execPath, FVI,
      '--read-format=string', '--write-format=compact', '--write-to=/dev/tty'
    ], {
      stdin: 'terminal', stdout: 'pipe', stderr: 'terminal', typed: 'typed\n',
      later: 'later\n\x04'
    });
    const shown = withoutControls(result.terminal);

    expect(result.status).toBe(0);
    expect(result.queries).toBe(1);
    expect(shown).toContain('"typed"\r\n');
    expect(shown).toContain('"later"\r\n');
  });

  test('a `flan` session shows at its first prompt what was typed ahead of the question it asks as it starts', () => {
    const result = runOnTerminal([process.execPath, FLAN], {
      stdin: 'terminal', stdout: 'terminal', stderr: 'terminal',
      typed: '40 + 2\n', steps: [{ until: '42', send: '/exit\r' }]
    });
    const shown = withoutControls(result.terminal);

    expect(result.status).toBe(0);
    expect(result.queries).toBe(1);
    expect(shown).toMatch(/> 40 \+ 2\r+\n42\r+\n/);
  });

  test('a `flan` session shows once, at its first prompt, what was typed after the terminal answered its question', () => {
    const result = runOnTerminal([process.execPath, FLAN], {
      stdin: 'terminal', stdout: 'terminal', stderr: 'terminal', typed: '',
      steps: [
        // Once the banner is written: after the answer, before the prompt.
        { afterQuery: true, until: '(Opt-Enter', send: '40 + 2\r' },
        { until: '42', send: '/exit\r' }
      ]
    });
    const shown = withoutControls(result.terminal);

    expect(result.status).toBe(0);
    expect(result.queries).toBe(1);
    expect(shown.split('40 + 2').length).toBe(2);
    expect(shown).toMatch(/> 40 \+ 2\r+\n42\r+\n/);
  });

  test('a `flan` session shows at its first prompt, in order, what was typed before and amid the pieces of the answer to its question', () => {
    const result = runOnTerminal([process.execPath, FLAN], {
      stdin: 'terminal', stdout: 'terminal', stderr: 'terminal', typed: '4',
      answerParts: [
        [0, '0 '],
        ...[...ANSWER_COLOR].map((c, at) =>
          /** @type {[number, string]} */ ([0.05 + (at * 0.01), c])),
        [0.4, '+ '],
        [0.5, ANSWER_END.slice(0, 4)],
        [0.6, `${ANSWER_END.slice(4)}2\r`]
      ],
      steps: [{ afterAnswer: true, until: '42', send: '/exit\r' }]
    });
    const shown = withoutControls(result.terminal);

    expect(result.status).toBe(0);
    expect(result.queries).toBe(1);
    expect(shown).toMatch(/> 40 \+ 2\r+\n42\r+\n/);
    expect(shown).not.toContain('rgb');
  });

  describe('a signal as a `flan` session asks its question', () => {
    // A shell, as the session's leader, runs the command and reports the
    // terminal's settings before and after it, as below. The command is not in
    // its foreground, so that it can tell us the command's process ID.
    const report = 'printf "settings:%s\\n" "$(stty -g)"';
    const script = `${report}; exec 3<&0; "$@" <&3 & echo "pid:$!"; `
      + `wait $!; status=$?; ${report}; exit $status`;

    test.each([
      ['SIGINT', 130, 'xterm-256color'],
      ['SIGTERM', 143, 'xterm-256color'],
      ['SIGHUP', 129, 'xterm-256color'],
      ['SIGTERM', 143, 'dumb']
    ])('ends it, with the terminal as it was: `%s`, with status %i, where `TERM` is `%s`', (signal, status, term) => {
      // Right after the question, and well into the answer.
      for (const when of [{ afterQuery: true }, { afterAnswer: true }]) {
        const result = runOnTerminal([
          '/bin/sh', '-c', `TERM=${term}; ${script}`, 'sh',
          process.execPath, FLAN, '--tty={ color: @ansi16 }'
        ], {
          stdin: 'terminal', stdout: 'terminal', stderr: 'terminal',
          typed: 'abc', answerParts: [[0.2, `1 + 1\r${ANSWER_COLOR}`]],
          steps: [{ ...when, signal }]
        });
        const settings = [...result.terminal.matchAll(/settings:([^\r\n]*)/g)]
          .map((match) => match[1]);

        expect(result.status).toBe(status);
        expect(result.queries).toBe(1);
        expect(settings).toHaveLength(2);
        expect(settings[1]).toBe(settings[0]);
        expect(result.terminal).not.toContain('> ');
      }
    });
  });

  test('a `flan` session takes a `Ctrl-D` typed ahead as an entry runs as the terminal gives it', () => {
    const result = runOnTerminal([process.execPath, FLAN], {
      stdin: 'terminal', stdout: 'terminal', stderr: 'terminal', typed: '',
      steps: [
        {
          until: '> ',
          send:  'let i = 0; while (i < 1000000) { i += 1 }; "ran"\r'
        },
        { canonical: true, send: '\x0440 + 2\n' },
        { until: '42', send: '/exit\r' }
      ]
    });

    expect(result.status).toBe(0);
    expect(result.terminal).toContain('"ran"');

    if (process.platform === 'linux') {
      // The terminal gives a `NUL` in its place.
      expect(result.terminal).toContain('42');
    } else {
      expect(result.terminal).not.toContain('42');
    }
  });

  test('a `flan` session shows at the next prompt what was typed ahead of a question an entry asks', () => {
    const result = runOnTerminal([process.execPath, FLAN], {
      stdin: 'terminal', stdout: 'terminal', stderr: 'terminal', typed: '',
      steps: [
        {
          until: '> ',
          send:  'stdin.readSome(100); terminal.queryBackground(); "asked"\r'
        },
        // While the entry runs: a line for it to read, and one typed ahead.
        { canonical: true, send: 'go\n40 + 2\n' },
        { until: '42', send: '/exit\r' }
      ]
    });
    const shown = withoutControls(result.terminal);

    expect(result.status).toBe(0);
    expect(result.queries).toBe(2);
    expect(shown).toMatch(/"asked"\r+\n\r> 40 \+ 2\r+\n42\r+\n/);
  });
});

describe('a key which sends a signal, typed as a terminal which does not answer is asked', () => {
  const reason = skipReason();

  if (reason !== null) {
    test(`is skipped: ${reason}`, () => {
      expect(reason).not.toBeNull();
    });
    return;
  }

  /** @type {string} A shell command which reports the terminal's settings. */
  const REPORT = 'printf "settings:%s\\n" "$(stty -g)"';

  /** @type {string} A program which asks, and then never ends. */
  const ASKS = 'terminal.queryBackground(); while (true) { }';

  /**
   * @type {string} Python program that runs a command as a shell with job
   * control runs one, and has it go on once it has stopped. It reports the
   * terminal's settings before the command starts and as it stops, and ends
   * with the command's status.
   */
  const JOB_RUNNER = [
    'import os, signal, subprocess, sys',
    'def report():',
    '  settings = subprocess.check_output(["stty", "-g"]).decode().strip()',
    '  print("settings:" + settings, file=sys.stderr, flush=True)',
    'report()',
    'signal.signal(signal.SIGTTOU, signal.SIG_IGN)',
    'pid = os.fork()',
    'if pid == 0:',
    '  os.setpgid(0, 0)',
    '  os.tcsetpgrp(0, os.getpid())',
    '  signal.signal(signal.SIGTTOU, signal.SIG_DFL)',
    '  os.execv(sys.argv[1], sys.argv[1:])',
    'status = os.waitpid(pid, os.WUNTRACED)[1]',
    'if os.WIFSTOPPED(status):',
    '  report()',
    '  print("stopped", file=sys.stderr, flush=True)',
    '  os.killpg(pid, signal.SIGCONT)',
    '  status = os.waitpid(pid, 0)[1]',
    'sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 99)'
  ].join('\n');

  /**
   * Gets the reports of the terminal's settings which a run showed.
   *
   * @param {string} terminal What the terminal showed.
   * @returns {Array<string>} The settings, in order.
   */
  function settingsIn(terminal) {
    return [...terminal.matchAll(/settings:([^\r\n]*)/g)]
      .map((match) => match[1]);
  }

  /**
   * Runs a command from a shell, which reports the terminal's settings, with
   * all of the standard streams the terminal.
   *
   * @param {string} script The shell's script, which runs the command as
   *   `"$@"`.
   * @param {Array<string>} cmd The command: a CLI, and its arguments.
   * @param {Array<Step>} steps The steps.
   * @param {Array<[number, string]>} [answerParts] How the terminal answers.
   * @returns {{ status: number, queries: number, shown: string,
   *   settings: Array<string> }} What happened: `shown` is what the terminal
   *   showed, without control sequences, and `settings` is each report.
   */
  function runFromShell(script, cmd, steps, answerParts = []) {
    const { status, queries, terminal } = runOnTerminal(
      ['/bin/sh', '-c', script, 'sh', process.execPath, ...cmd], {
        stdin: 'terminal', stdout: 'terminal', stderr: 'terminal',
        typed: '', answerParts, steps
      });

    return {
      status,
      queries,
      shown:    withoutControls(terminal),
      settings: settingsIn(terminal)
    };
  }

  describe.each([
    ['Ctrl-C',  '\x03', 130],
    ['Ctrl-\\', '\x1c', 131]
  ])('`%s`', (name_unused, key, status) => {
    test.each([
      ['a program', [FLAN, '--tty=none', '--eval', ASKS]],
      ['`flan`, for its output', [FLAN, '--eval', '5']],
      ['`fvi`, for its output', [FVI, '--no-read', '5']]
    ])('ends the run where what asks is %s, with the terminal as it was', (what_unused, cmd) => {
      // The shell is sent the signal too, and goes on.
      const script = `trap : INT QUIT; ${REPORT}; "$@"; status=$?; `
        + `${REPORT}; exit $status`;

      // With nothing else typed, and after a reply which was cut off.
      for (const before of ['', `ab${ANSWER_COLOR.slice(0, 9)}`]) {
        const result = runFromShell(
          script, cmd, [{ afterQuery: true, send: `${before}${key}` }]);

        expect(result.status).toBe(status);
        expect(result.queries).toBe(1);
        expect(result.settings).toHaveLength(2);
        expect(result.settings[1]).toBe(result.settings[0]);
      }
    });
  });

  test('`Ctrl-Z` stops the run, with the terminal as it was, and it asks again when it goes on', () => {
    const result = runOnTerminal(
      ['python3', '-c', JOB_RUNNER, process.execPath, FLAN, '--tty=none',
        '--eval',
        'const c = terminal.queryBackground(); => [c, stdin.readSome(9)]'], {
        stdin: 'terminal', stdout: 'pipe', stderr: 'terminal', typed: '',
        answerParts: [],
        steps:       [
          { afterQuery: true, send: 'ab\n' },
          { send: '\x1a' },
          { afterQuery: true, until: 'stopped', send: ANSWER }
        ]
      });
    const [before, after] = settingsIn(result.terminal);

    expect(result.status).toBe(0);
    expect(result.queries).toBe(2);
    expect(before).not.toBe('');
    expect(after).toBe(before);
    // The bytes of `ab\n`, typed before it stopped.
    expect(result.stdout).toMatch(/"#123456",\s+#0x\[61620a\]/);
  });

  describe('a `flan` session stopped by `Ctrl-Z`, and then sent a signal which ends it', () => {
    /**
     * @type {string} Python program that runs a command as a shell with job
     * control does, until it has stopped; takes the terminal back; has the
     * command go on in the background until it stops again, if told to; and
     * then kills it as a shell's `kill` does. The command comes after `stopped`
     * or `background`, and the signal's name. It ends with the number of the
     * signal which ended the command, or else with 99.
     */
    const JOB_KILLER = [
      'import os, signal, sys',
      'signal.signal(signal.SIGTTOU, signal.SIG_IGN)',
      'pid = os.fork()',
      'if pid == 0:',
      '  os.setpgid(0, 0)',
      '  os.tcsetpgrp(0, os.getpid())',
      '  signal.signal(signal.SIGTTOU, signal.SIG_DFL)',
      '  os.execv(sys.argv[3], sys.argv[3:])',
      'def wait():',
      '  return os.waitpid(pid, os.WUNTRACED)[1]',
      'status = wait()',
      'os.tcsetpgrp(0, os.getpgrp())',
      'if sys.argv[1] == "background" and os.WIFSTOPPED(status):',
      '  os.killpg(pid, signal.SIGCONT)',
      '  status = wait()',
      'if not os.WIFSTOPPED(status):',
      '  sys.exit(99)',
      'os.killpg(pid, getattr(signal, sys.argv[2]))',
      'os.killpg(pid, signal.SIGCONT)',
      'status = wait()',
      'if os.WIFSTOPPED(status):',
      '  os.killpg(pid, signal.SIGKILL)',
      '  wait()',
      '  sys.exit(99)',
      'sys.exit(os.WTERMSIG(status) if os.WIFSIGNALED(status) else 99)'
    ].join('\n');

    test.each([
      ['stopped',    'SIGTERM', 15],
      ['stopped',    'SIGHUP',  1],
      ['background', 'SIGTERM', 15],
      ['background', 'SIGHUP',  1]
    ])('is ended by it, when %s, by `%s`', (where, signal, number) => {
      const cmd = ['python3', '-c', JOB_KILLER, where, signal,
        process.execPath, FLAN];
      const streams = {
        stdin: 'terminal', stdout: 'terminal', stderr: 'terminal', typed: ''
      };

      // At the prompt, and as an entry asks the terminal.
      const atPrompt = runOnTerminal(
        cmd, { ...streams, steps: [{ until: '> ', send: '\x1a' }] });
      const asking   = runOnTerminal(cmd, {
        ...streams,
        answerParts: [],
        steps:       [
          { until: '> ', send: `${ASKS}\r` },
          { afterQuery: true, send: '\x1a' }
        ]
      });

      expect(atPrompt.status).toBe(number);
      expect(asking.status).toBe(number);
    });
  });

  test('a signal which arrives before an entry of a `flan` session asks ends the session after it', () => {
    const result = runOnTerminal(
      ['/bin/sh', '-c', 'echo "pid:$$"; exec "$@"', 'sh', process.execPath,
        FLAN], {
        stdin: 'terminal', stdout: 'terminal', stderr: 'terminal', typed: '',
        steps: [
          {
            until: '> ',
            send:  'stdout.printStr(`rea${"dy"}`); stdin.readSome(9); '
              + 'terminal.queryBackground()\r'
          },
          { until: 'ready', signal: 'SIGTERM' },
          { send: '\n' }
        ]
      });

    expect(result.status).toBe(-15);
    expect(result.queries).toBe(2);
  });

  test('`Ctrl-C` interrupts an entry of a `flan` session, and keeps what else was typed for the prompt', () => {
    const result = runOnTerminal([process.execPath, FLAN], {
      stdin: 'terminal', stdout: 'terminal', stderr: 'terminal', typed: '',
      answerParts: [],
      steps: [
        { until: '> ', send: 'let n = 40\r' },
        { until: '> ', send: `n = 0; ${ASKS}\r` },
        { afterQuery: true, send: '\x03n + 2\r' },
        { until: '42', send: '/exit\r' }
      ]
    });
    const shown = withoutControls(result.terminal);

    expect(result.status).toBe(0);
    expect(result.queries).toBe(2);
    expect(shown).toMatch(/Interrupted\.\r+\nNote: Checkpoint restored/);
    expect(shown).toMatch(/> n \+ 2\r+\n42\r+\n/);
  });

  test.each([
    ['xterm-256color', '\r'],
    ['dumb',           '\n']
  ])('`Ctrl-C` as a `flan` session starts is one at its first prompt, where `TERM` is `%s`', (term, enter) => {
    const hint   = '(To exit, press Ctrl+C again';
    const script = `TERM=${term}; "$@"`;
    const cmd    = [FLAN, '--tty={ color: @ansi16 }'];
    const once   = runFromShell(script, cmd, [
      { afterQuery: true, send: '\x03' },
      { until: hint, send: `40 + 2${enter}` },
      { until: '42', send: `/exit${enter}` }
    ]);
    const twice  = runFromShell(
      script, cmd, [{ afterQuery: true, send: '\x03\x03' }]);
    const after  = runFromShell(script, cmd, [
      { afterQuery: true, send: '40 + 1\rabc\x0340 + 2\r' },
      { until: '42', send: `/exit${enter}` }
    ]);

    expect(once.status).toBe(0);
    expect(once.queries).toBe(1);
    expect(once.shown).toContain(hint);
    expect(twice.status).toBe(0);
    expect(twice.shown).toContain(hint);
    expect(after.status).toBe(0);
    expect(after.shown).toMatch(/41\r+\n[^]*42\r+\n/);
    expect(after.shown).not.toContain(hint);
  });
});

describe('with a terminal which answers late', () => {
  const reason = skipReason();

  if (reason !== null) {
    test(`is skipped: ${reason}`, () => {
      expect(reason).not.toBeNull();
    });
    return;
  }

  test('a `flan` session drops a late answer at its prompt, and keeps what was typed right before and after it', () => {
    const result = runOnTerminal([process.execPath, FLAN], {
      stdin: 'terminal', stdout: 'terminal', stderr: 'terminal', typed: '',
      answerParts: [[LATE, `${ANSWER}1 + 1\r`]],
      steps: [
        // At the prompt, which comes once the query has stopped waiting.
        { until: '> ', send: '10 * ' },
        { afterAnswer: true, until: '11', send: '/exit\r' }
      ]
    });
    const shown = withoutControls(result.terminal);

    expect(result.status).toBe(0);
    expect(result.queries).toBe(1);
    expect(shown).toMatch(/> 10 \* 1 \+ 1\r+\n11\r+\n/);
    expect(shown).not.toContain('rgb');
  });

  test('a `flan` session exits on `/exit` typed after a late answer, with lines typed during the query run before it', () => {
    const result = runOnTerminal([process.execPath, FLAN], {
      stdin: 'terminal', stdout: 'terminal', stderr: 'terminal', typed: '',
      answerParts: [[LATE, ANSWER]],
      steps: [
        { afterQuery: true, send: '1\r2\r3\r' },
        { afterAnswer: true, send: '/exit\r' }
      ]
    });
    const shown = withoutControls(result.terminal);

    expect(result.status).toBe(0);
    expect(result.queries).toBe(1);
    expect(shown).toMatch(/> 3\r+\n3\r+\n\r> \/exit/);
    expect(shown).not.toContain('rgb');
  });

  test('a `flan` session drops a late answer which comes in pieces', () => {
    const result = runOnTerminal([process.execPath, FLAN], {
      stdin: 'terminal', stdout: 'terminal', stderr: 'terminal', typed: '',
      answerParts: [
        [LATE, ANSWER.slice(0, 10)],
        [LATE + 0.002, ANSWER.slice(10, 20)],
        [LATE + 0.004, ANSWER.slice(20)]
      ],
      steps: [
        { afterAnswer: true, send: '40 + 2\r' },
        { until: '42', send: '/exit\r' }
      ]
    });
    const shown = withoutControls(result.terminal);

    expect(result.status).toBe(0);
    expect(result.queries).toBe(1);
    expect(shown).toMatch(/> 40 \+ 2\r+\n42\r+\n/);
    expect(shown).not.toContain('rgb');
  });

  test.each([
    ['late', 1.3],
    ['partly late', 0.8]
  ])('a `flan` session drops an answer to its question which is %s, in pieces far apart', (what_unused, at) => {
    const result = runOnTerminal([process.execPath, FLAN], {
      stdin: 'terminal', stdout: 'terminal', stderr: 'terminal', typed: '4',
      answerParts: [
        [0.1, '0 '],
        [at, ANSWER_COLOR.slice(0, 9)],
        [at + 0.4, `${ANSWER_COLOR.slice(9)}+ ${ANSWER_END.slice(0, 4)}`],
        [at + 0.8, `${ANSWER_END.slice(4)}2\r`]
      ],
      steps: [{ afterAnswer: true, until: '42', send: '/exit\r' }]
    });
    const shown = withoutControls(result.terminal);

    expect(result.status).toBe(0);
    expect(result.queries).toBe(1);
    expect(shown).toMatch(/> 40 \+ 2\r+\n42\r+\n/);
    expect(shown).not.toMatch(/rgb|62;22/);
  });

  test('a `flan` session starts where no answer comes, with what was typed in the meantime', () => {
    const result = runOnTerminal([process.execPath, FLAN], {
      stdin: 'terminal', stdout: 'terminal', stderr: 'terminal', typed: '4',
      answerParts: [[0.1, '0 '], [0.9, '+ 2\r']],
      steps: [{ afterAnswer: true, until: '42', send: '/exit\r' }]
    });

    expect(result.status).toBe(0);
    expect(withoutControls(result.terminal)).toMatch(/> 40 \+ 2\r+\n42\r+\n/);
  });
});
