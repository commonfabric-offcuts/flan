import { TtyOptions } from '@this/cli-common';
import { Flan } from '@this/flan';
import { Utf8 } from '@this/util';
import { hostError } from 'flan-tester/unit/hostError.js';

import { FlanCmd } from '#x/FlanCmd';
import { FlanRepl } from '#x/FlanRepl';

/**
 * @type {string} The start of the message with which a session ends once the
 * program has closed a standard stream.
 */
const STREAMS_REQUIRED = 'Exiting: Flan\'s interactive mode requires all of '
  + '`stdin`, `stdout`, and `stderr` to be open.';

beforeAll(async () => {
  await Flan.init();
});

/**
 * Creates a `FlanRepl` with in-memory stdout, stderr, stdin, and file-close
 * tracking.
 *
 * @param {object} [opts] Options.
 * @param {string} [opts.stdin] Text available on `stdin`.
 * @param {boolean} [opts.isTTY] Whether stdout is a terminal.
 * @param {TtyOptions} [opts.tty] Parsed `--tty` options.
 * @param {object} [opts.env] The environment variables.
 * @param {() => ?object} [opts.queryBackground] Asks for the terminal's
 *   background color.
 * @returns {{
 *   repl: FlanRepl,
 *   take: () => { stdout: string, stderr: string },
 *   events: Array<string>
 * }} The session and output helpers.
 */
function makeRepl(opts = {}) {
  const {
    stdin = '', isTTY = false, tty = TtyOptions.DEFAULT, env = {},
    queryBackground = () => null
  } = opts;
  let   stdout = '';
  let   stderr = '';
  const events = [];

  let stdinBytes = Utf8.encode(stdin);

  const io = {
    version:         '1.2.3',
    argv:            ['flan'],
    isTTY,
    columns:         isTTY ? 80 : null,
    stderrIsTTY:     false,
    stderrColumns:   null,
    stdinIsTTY:      isTTY,
    env,
    queryBackground,
    write:           (fd, text) => {
      if (fd === 1) {
        stdout += text;
      } else {
        stderr += text;
      }
    },
    openSource: (path) => {
      if (path === '-') {
        return {
          read: (buffer) => {
            const count = Math.min(buffer.length, stdinBytes.length);

            buffer.set(stdinBytes.subarray(0, count));
            stdinBytes = stdinBytes.subarray(count);
            return count;
          },
          close: () => { /* Nothing to close. */ }
        };
      }
      throw new Error('Cannot open file: ENOENT.');
    },
    kindOf:     () => null,
    openOutput: (path) => {
      events.push(`open ${path}`);

      return {
        write:      () => { /* Nothing. */ },
        writeBytes: () => { /* Nothing. */ },
        close:      () => {
          events.push(`close ${path}`);

          if (path.includes('bad')) {
            throw hostError('EIO');
          }
        }
      };
    }
  };

  const repl = new FlanRepl(io, { tty });

  return {
    repl,
    events,
    take: () => {
      const result = { stdout, stderr };

      stdout = '';
      stderr = '';
      return result;
    }
  };
}

describe('FlanRepl', () => {
  test('reports a file which can\'t be closed after the entry which it was of, and goes on', () => {
    const { repl, take } = makeRepl();

    expect(repl.evaluate(
      'fileSystem.openWrite("bad"); (fn f(n) => f(n + 1))(0)').exitStatus)
      .toBeNull();
    expect(take().stderr).toBe('The engine failed: the stack overflowed.\n'
      + 'Note: Checkpoint restored from before this entry.\n'
      + 'Cannot close `bad`: EIO.\n');
    expect(repl.evaluate('1 + 2').exitStatus).toBeNull();
    expect(take()).toStrictEqual({ stdout: '3\n', stderr: '' });
    expect(repl.end(0)).toBe(0);
    expect(take()).toStrictEqual({ stdout: '', stderr: '' });
  });

  test.each([['1'], ['stdout.printStr("part")'], ['intrinsics.exit.break(3)']])('reports one which was left open as the session ends, with status 1, after `%s`', (entry) => {
    const { repl, take } = makeRepl();

    repl.evaluate('const f = fileSystem.openWrite("bad")');
    repl.evaluate(entry);
    take();
    expect(repl.end(3)).toBe(1);
    expect(take().stderr.trimStart()).toBe('Cannot close `bad`: EIO.\n');
  });

  test('evaluates expressions, prints values in debug form with state, and prints nothing for `void`', () => {
    const { repl, take } = makeRepl();

    expect(repl.evaluate('1 + 2').exitStatus).toBeNull();
    expect(take()).toEqual({ stdout: '3\n', stderr: '' });

    repl.evaluate('const x = _ * 10');
    expect(take()).toEqual({ stdout: '', stderr: '' });

    repl.evaluate('x');
    expect(take()).toEqual({ stdout: '30\n', stderr: '' });

    repl.evaluate('const z = 10; z + 5');
    expect(take()).toEqual({ stdout: '15\n', stderr: '' });

    repl.evaluate('const w = 2; w + 3;');
    expect(take()).toEqual({ stdout: '5\n', stderr: '' });

    repl.evaluate('const s = "hi\\n"; stdout.printStr(s)');
    expect(take()).toEqual({ stdout: 'hi\n', stderr: '' });

    repl.evaluate(
      'class Point {\n  const x\n  constructor(x) {}\n  public getX() => x\n}');
    repl.evaluate('new Point(7)');
    expect(take().stdout).toMatch(/^#Point\(\d+\) \{\n  x: 7\n\}\n$/);

    repl.close();
  });

  describe('with a standard stream closed', () => {
    test.each([
      ['stdin.close()', '', `${STREAMS_REQUIRED} \`stdin\` is now closed.\n`],
      [
        'stdout.close(); 7', '',
        'Cannot write to `stdout`: it is closed.\n'
          + `${STREAMS_REQUIRED} \`stdout\` is now closed.\n`
      ],
      [
        'stdout.printStr("a"); stdout.close(); stdin.close()', 'a',
        `\n${STREAMS_REQUIRED} \`stdin\` and \`stdout\` are now closed.\n`
      ],
      ['stderr.close(); 7', '7\n', ''],
      ['stderr.close(); stdout.close(); [1][@x]', '', '']
    ])('ends the session, with status 1: `%s`', (entry, stdout, stderr) => {
      const { repl, take } = makeRepl();

      expect(repl.evaluate(entry).exitStatus).toBe(1);
      expect(repl.closed).toBe(true);
      expect(take()).toEqual({ stdout, stderr });
    });

    test('ends it whatever the checkpoint restored', () => {
      const { repl, take } = makeRepl();

      expect(repl.evaluate('stdin.close(); (fn f(n) => f(n + 1))(0)').exitStatus)
        .toBe(1);
      expect(take().stderr).toBe(
        'The engine failed: the stack overflowed.\n'
          + 'Note: Checkpoint restored from before this entry.\n'
          + `${STREAMS_REQUIRED} \`stdin\` is now closed.\n`);
    });

    test('ends it if a later entry hides the name', () => {
      const { repl } = makeRepl();

      repl.evaluate('const io = [stdout]; stdout = 5');
      expect(repl.evaluate('io[0].close()').exitStatus).toBe(1);
    });

    test('leaves the status to `intrinsics.exit`, with no message', () => {
      const { repl, take } = makeRepl();

      expect(repl.evaluate('stdout.close(); intrinsics.exit.break(3)').exitStatus)
        .toBe(3);
      expect(take()).toEqual({ stdout: '', stderr: '' });
    });

    test('closes the files which are open', () => {
      const { repl, events } = makeRepl();

      repl.evaluate('const f = fileSystem.openWrite("x")');
      repl.evaluate('stdout.close()');
      expect(events).toEqual(['open x', 'close x']);
    });

    test('does not take the end of the input for a closing', () => {
      const { repl } = makeRepl();

      expect(repl.evaluate('stdin.readAll(); stdin.readByte()').exitStatus)
        .toBeNull();
      repl.close();
    });
  });

  test('provides the command-line prelude and applies `--tty` colors', () => {
    const parsed         = FlanCmd.parseReplOptions(['--tty={ color: @ansi16 }'], {
      version: '1.0.0', argv: ['flan'], env: {},
      write: () => { /* Nothing. */ }
    });
    const { repl, take } = makeRepl({ tty: parsed.tty ?? TtyOptions.DEFAULT });

    repl.evaluate('dataFormats.fval1.parse("42")');
    expect(take()).toEqual({ stdout: '\u001b[34m42\u001b[0m\n', stderr: '' });
    repl.close();
  });

  test('styles by the background color it is given, or else asks for it, if it needs it', () => {
    const outputFor = (/** @type {Array<*>} */ ...args) => {
      let   asked          = 0;
      const { repl, take } = makeRepl({
        isTTY:           true,
        env:             { TERM: 'xterm-256color' },
        queryBackground: () => {
          asked++;
          return { r: 0, g: 0, b: 0 };
        }
      });

      expect(repl.needsBackground).toBe(true);
      expect(asked).toBe(0);
      repl.warmStyles(...args);
      repl.evaluate('123');
      repl.close();

      return { asked, stdout: take().stdout };
    };

    const asked = outputFor();
    const dark  = outputFor({ r: 0, g: 0, b: 0 });
    const light = outputFor({ r: 255, g: 255, b: 255 });

    expect(asked).toEqual({ asked: 1, stdout: dark.stdout });
    expect(dark.asked).toBe(0);
    expect(light.asked).toBe(0);
    expect(light.stdout).not.toBe(dark.stdout);
    expect(outputFor(null)).toEqual(light);

    const { repl } = makeRepl();

    expect(repl.needsBackground).toBe(false);
    repl.close();
  });

  test('reports syntax, unbound, and runtime errors (including earlier entries) without ending the session', () => {
    const { repl, take } = makeRepl();

    repl.evaluate('[1,');
    expect(take()).toEqual({ stdout: '', stderr: '(entry #1):1:4: Expected a value.\n' });

    repl.evaluate('nope + 1');
    expect(take()).toEqual({
      stdout: '', stderr: '(entry #2):1:1-4: Unbound variable: `nope`.\n'
    });

    repl.evaluate('fn boom() => [1][@x]');
    expect(take()).toEqual({ stdout: '', stderr: '' });

    repl.evaluate('boom()');
    expect(take().stderr).toBe(
      '(entry #3):1:14-20: Index must be an `Int`; got a value of class `Symbol`.\n');

    // Session is still alive.
    repl.evaluate('1 + 1');
    expect(take()).toEqual({ stdout: '2\n', stderr: '' });
    repl.close();
  });

  test('makes objects of classes that initialize their instance variables, in the same entry or a later one', () => {
    const { repl, take } = makeRepl();

    repl.evaluate('class A { const x = 3; public getX() => x }');
    repl.evaluate('new A().getX()');
    expect(take()).toEqual({ stdout: '3\n', stderr: '' });

    repl.evaluate(
      'class B { let n :: Int = 1; public bump() { n += 1; => n } }; '
      + 'const b = new B(); b.bump()');
    expect(take()).toEqual({ stdout: '2\n', stderr: '' });

    repl.evaluate('b.bump()');
    expect(take()).toEqual({ stdout: '3\n', stderr: '' });

    repl.evaluate('b.bump(); new A(); (fn spin(k) => spin(k + 1))(0)');
    expect(take()).toEqual({
      stdout: '',
      stderr: 'The engine failed: the stack overflowed.\n'
        + 'Note: Checkpoint restored from before this entry.\n'
    });

    repl.evaluate('b.bump()');
    expect(take()).toEqual({ stdout: '4\n', stderr: '' });
    repl.close();
  });

  test('reports an entry too deep for the engine to parse, and goes on', () => {
    const { repl, take } = makeRepl();

    repl.evaluate('let n = 10');

    for (const entry of [
      `n = ${'('.repeat(20000)}1${')'.repeat(20000)}`,
      `n = 1${' + 1'.repeat(20000)}`
    ]) {
      expect(repl.evaluate(entry))
        .toEqual({ exitStatus: null, wrotePartialLine: false });
      expect(take()).toEqual({
        stdout: '',
        stderr: 'The engine failed: the stack overflowed.\n'
      });
    }

    repl.evaluate('n');
    expect(take()).toEqual({ stdout: '10\n', stderr: '' });
    repl.close();
  });

  test('restores checkpoint on stack overflow which a `finally` would swallow, and goes on', () => {
    const { repl, take } = makeRepl();

    repl.evaluate('let n = 10');
    repl.evaluate('fn spin(k) => spin(k + 1)');
    repl.evaluate('fn f() { try { spin(0) } finally { n = 30; return 1 } }');
    expect(take()).toEqual({ stdout: '', stderr: '' });

    expect(repl.evaluate('n = 20; f()').exitStatus).toBeNull();
    expect(take()).toEqual({
      stdout: '',
      stderr: 'The engine failed: the stack overflowed.\n'
        + 'Note: Checkpoint restored from before this entry.\n'
    });

    repl.evaluate('n');
    expect(take()).toEqual({ stdout: '10\n', stderr: '' });
    repl.close();
  });

  test('restores checkpoint on stack overflow: reverts variables, keeps earlier files/vats, closes new ones', () => {
    const { repl, take, events } = makeRepl();

    repl.evaluate('const kept = 123');
    repl.evaluate('let n = 10');
    repl.evaluate('const earlier = fileSystem.openWrite("earlier.txt")');
    repl.evaluate(
      'const v1 = vats.make(dataFormats.flanCode.parse("fn main() => fn () => 7")); '
      + 'const f1 = v1.init()');
    expect(take()).toEqual({ stdout: '', stderr: '' });

    repl.evaluate(
      'n = 999\n'
      + 'const newer = fileSystem.openWrite("newer.txt")\n'
      + 'const v2 = vats.make(dataFormats.flanCode.parse("fn main() => fn () => 8"))\n'
      + 'const f2 = v2.init()\n'
      + 'f2()\n'
      + '(fn spin(k) => spin(k + 1))(0)');
    expect(take()).toEqual({
      stdout: '',
      stderr: 'The engine failed: the stack overflowed.\n'
        + 'Note: Checkpoint restored from before this entry.\n'
    });
    // Only the crashing entry's file was closed; earlier stays open.
    expect(events).toEqual([
      'open earlier.txt', 'open newer.txt', 'close newer.txt'
    ]);

    // Earlier bindings, variables, files, and vats remain intact.
    repl.evaluate('[kept, n, f1(), v1.ended]');
    expect(take().stdout).toBe('[\n  123,\n  10,\n  7,\n  false\n]\n');

    repl.close();
    expect(events).toEqual([
      'open earlier.txt', 'open newer.txt', 'close newer.txt',
      'close earlier.txt'
    ]);
  });

  test('ends the session with status on `intrinsics.exit.break()` and closes files', () => {
    const { repl, take, events } = makeRepl();

    repl.evaluate('const f = fileSystem.openWrite("out.txt")');
    const outcome = repl.evaluate('stdout.printStr("bye\\n"); intrinsics.exit.break(7)');

    expect(outcome.exitStatus).toBe(7);
    expect(repl.closed).toBe(true);
    expect(take()).toEqual({ stdout: 'bye\n', stderr: '' });
    expect(events).toEqual(['open out.txt', 'close out.txt']);
  });

  test('begins an error on a line of its own after an entry\'s output to either stream ends mid-line', () => {
    const { repl, take } = makeRepl();
    const error          = (n) =>
      `(entry #${n}):1:24-30: Index must be an \`Int\`; got a value of class \`Symbol\`.\n`;

    repl.evaluate('stdout.printStr("ab"); [1][@x]');
    expect(take()).toEqual({ stdout: 'ab', stderr: `\n${error(1)}` });

    repl.evaluate('stderr.printStr("ab"); [1][@x]');
    expect(take()).toEqual({ stdout: '', stderr: `ab\n${error(2)}` });

    repl.evaluate('stdout.printStr("\\n"); [1][@x]');
    expect(take()).toEqual({ stdout: '\n', stderr: error(3) });

    // A write of no text leaves the line as it was.
    repl.evaluate('stdout.printStr("a"); stdout.printStr(""); [1][@x]');
    expect(take().stderr).toMatch(/^\n\(entry #4\):/);

    // A value is printed where the output left off.
    const valued = repl.evaluate('stderr.printStr("ab"); 1');

    expect(take()).toEqual({ stdout: '1\n', stderr: 'ab' });
    expect(valued.wrotePartialLine).toBe(false);
    repl.close();
  });

  test('tracks partial output lines and handles `SIGINT` interruption', () => {
    const { repl, take } = makeRepl();

    const partial = repl.evaluate('stdout.printStr("hi")');

    expect(partial.wrotePartialLine).toBe(true);
    expect(take()).toEqual({ stdout: 'hi', stderr: '' });

    const complete = repl.evaluate('stdout.printStr("ok\\n")');

    expect(complete.wrotePartialLine).toBe(false);
    expect(take()).toEqual({ stdout: 'ok\n', stderr: '' });

    // Ordinary runtime errors unwind normally without restoring a checkpoint.
    repl.evaluate('let ordinary = 1');
    expect(take()).toEqual({ stdout: '', stderr: '' });
    repl.evaluate('ordinary = 2; [1][@x]');
    const ordinaryErr = take();

    expect(ordinaryErr.stdout).toBe('');
    expect(ordinaryErr.stderr).toContain('Index must be an `Int`');
    expect(ordinaryErr.stderr).not.toContain('Checkpoint restored');
    repl.evaluate('ordinary');
    expect(take()).toEqual({ stdout: '2\n', stderr: '' });

    // `Ctrl-C` during evaluation prints `Interrupted.` and the restore note.
    repl.evaluate('let counter = 5');
    expect(take()).toEqual({ stdout: '', stderr: '' });

    const interrupted = repl.evaluate('counter = 99; 1 + 1', {
      run: () => {
        const err = new Error('Script execution was interrupted by `SIGINT`');

        /** @type {*} */ (err).code = 'ERR_SCRIPT_EXECUTION_INTERRUPTED';
        throw err;
      }
    });

    expect(interrupted.exitStatus).toBeNull();
    expect(take()).toEqual({
      stdout: '',
      stderr: 'Interrupted.\nNote: Checkpoint restored from before this entry.\n'
    });
    repl.evaluate('counter');
    expect(take()).toEqual({ stdout: '5\n', stderr: '' });

    // Interrupting while printing keeps bindings and `_`, with no restore note.
    let calls = 0;
    const printInterrupted = repl.evaluate('const saved = 99; saved + 1', {
      run: (fn) => {
        calls += 1;
        if (calls === 2) {
          const err = new Error('Script execution was interrupted by `SIGINT`');

          /** @type {*} */ (err).code = 'ERR_SCRIPT_EXECUTION_INTERRUPTED';
          throw err;
        }
        return fn();
      }
    });

    expect(printInterrupted.exitStatus).toBeNull();
    expect(take()).toEqual({
      stdout: '', stderr: 'Interrupted while printing.\n'
    });
    repl.evaluate('[saved, _]');
    expect(take()).toEqual({ stdout: '[\n  99,\n  100\n]\n', stderr: '' });
    repl.close();
  });

  test('reads synchronously from `stdin` when granted', () => {
    const { repl, take } = makeRepl({ stdin: 'hello\n' });

    repl.evaluate(
      'dataFormats.string.reader(new base.RewindableInputStream(stdin)).read()');
    expect(take()).toEqual({ stdout: '"hello"\n', stderr: '' });
    repl.close();
  });

  test('locates a runtime error in code parsed from a string by its span, as `flan --eval` does', () => {
    const { repl, take } = makeRepl();
    const program = '"fn main() => fn (x) => [1][x]"';
    const problem =
      'Index must be an `Int`; got a value of class `Symbol`.\n';

    repl.evaluate(
      `const f = vats.make(dataFormats.flanCode.parse(${program})).init()`);
    repl.evaluate(
      `const g = vats.make(dataFormats.flanCode.parse(${program}, path: "kid")).init()`);
    expect(take()).toEqual({ stdout: '', stderr: '' });

    repl.evaluate('f(@x)');
    expect(take()).toEqual({ stdout: '', stderr: `(text)@23+6: ${problem}` });

    repl.evaluate('g(@x)');
    expect(take()).toEqual({ stdout: '', stderr: `kid@23+6: ${problem}` });

    // The error keeps its own location when an entry throws it again.
    repl.evaluate('try { f(@x) } catch (e) { throw e }');
    expect(take()).toEqual({ stdout: '', stderr: `(text)@23+6: ${problem}` });
    repl.close();
  });

  test('does not take a span with no path to be in the entry', () => {
    const { repl, take } = makeRepl();
    const body = 'dataFormats.flanCode.parse("\\n\\n[1][@x]").payload[@body]';

    repl.evaluate(
      `vats.make(#core.flan.ast.Program@1 { body: ${body} }).init()`);
    expect(take()).toEqual({
      stdout: '',
      stderr: '@2+7: Index must be an `Int`; got a value of class `Symbol`.\n'
    });
    repl.close();
  });

  test('handles `/help`, `/exit`, unknown commands, and passes non-commands to Flan', () => {
    const { repl, take, events } = makeRepl();

    // Seed `_` and entry1 to verify commands leave `_` and entry count alone.
    repl.evaluate('42');
    expect(take()).toEqual({ stdout: '42\n', stderr: '' });

    // `/help` (with or without spaces) leaves `_` and entry count alone.
    for (const cmd of ['/help', '  /help  ', '\t/help\n']) {
      expect(repl.evaluate(cmd)).toEqual({
        exitStatus: null, wrotePartialLine: false
      });
      const out = take();

      expect(out.stdout).toContain('/exit');
      expect(out.stdout).toContain('/help');
      expect(out.stdout).toContain('Opt-Enter');
      expect(out.stdout).not.toContain('.exit');
      expect(out.stderr).toBe('');
    }

    // Unknown command reports its own error pointing to `/help`.
    expect(repl.evaluate('/foo')).toEqual({
      exitStatus: null, wrotePartialLine: false
    });
    expect(take()).toEqual({
      stdout: '', stderr: 'Unknown command: `/foo`. Try `/help`.\n'
    });

    expect(repl.evaluate('  /load-file2  ')).toEqual({
      exitStatus: null, wrotePartialLine: false
    });
    expect(take()).toEqual({
      stdout: '', stderr: 'Unknown command: `/load-file2`. Try `/help`.\n'
    });

    // `_` is still 42, and entry numbering skipped commands: `(entry #2)` is
    // next.
    repl.evaluate('_');
    expect(take()).toEqual({ stdout: '42\n', stderr: '' });

    // Non-command slash forms, multi-line entries, and dot forms go to Flan.
    const flanCases = [
      '/exit/',
      '/exit/g',
      '/ exit',
      '1 + 2\n/exit',
      '/exit\n1 + 2',
      '.exit',
      '.5'
    ];

    for (let i = 0; i < flanCases.length; i++) {
      const res = repl.evaluate(flanCases[i]);

      expect(res.exitStatus).toBeNull();
      const out = take();

      expect(out.stdout).toBe('');
      expect(out.stderr).toMatch(new RegExp(`^\\(entry #${3 + i}\\):`));
      expect(out.stderr).not.toContain('Unknown command');
    }

    // `/exit` with surrounding spaces closes open files and exits status 0.
    repl.evaluate('const f = fileSystem.openWrite("bye.txt")');
    expect(take()).toEqual({ stdout: '', stderr: '' });

    const exitRes = repl.evaluate('  /exit  ');

    expect(exitRes).toEqual({ exitStatus: 0, wrotePartialLine: false });
    expect(repl.closed).toBe(true);
    expect(events).toEqual(['open bye.txt', 'close bye.txt']);
  });

  test('trims an entry of ECMAScript\'s white space and line terminators, and of nothing else', () => {
    const { repl, take } = makeRepl();
    const trimmed        = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003'
      + '\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f'
      + '\u3000\ufeff';

    // An entry of nothing else runs nothing, and uses up no entry number.
    expect(repl.evaluate(trimmed)).toEqual({
      exitStatus: null, wrotePartialLine: false
    });
    expect(take()).toEqual({ stdout: '', stderr: '' });

    // A command is found in the trimmed text.
    repl.evaluate(`${trimmed}/help${trimmed}`);
    expect(take().stdout).toContain('/exit');

    // Any other character stays, so the entry goes to Flan.
    const kept = ['\u0085', '\u180e', '\u200b'];

    for (let i = 0; i < kept.length; i++) {
      expect(repl.evaluate(`${kept[i]}/exit`).exitStatus).toBeNull();
      expect(take().stderr).toMatch(new RegExp(`^\\(entry #${i + 1}\\):`));
    }
  });
});

describe('FlanCmd.parseReplOptions()', () => {
  /**
   * Calls `parseReplOptions` with captured output.
   *
   * @param {Array<string>} args Arguments.
   * @returns {{ result: object, stdout: string, stderr: string }} Outcome.
   */
  const check = (args) => {
    let stdout = '';
    let stderr = '';
    const result = FlanCmd.parseReplOptions(args, {
      version: '1.2.3',
      argv:    ['flan', ...args],
      env:     {},
      write:   (fd, text) => {
        if (fd === 1) {
          stdout += text;
        } else {
          stderr += text;
        }
      }
    });

    return { result, stdout, stderr };
  };

  test('selects interactive mode when no program is given', () => {
    const { result, stdout, stderr } = check([]);

    expect(result.interactive).toBe(true);
    expect(result.exitStatus).toBeNull();
    expect(stdout).toBe('');
    expect(stderr).toBe('');
  });

  test('defers to `FlanCmd.run()` when a program argument is present', () => {
    expect(check(['prog.flan']).result)
      .toEqual({ interactive: false, tty: null, exitStatus: null });
    expect(check(['-']).result)
      .toEqual({ interactive: false, tty: null, exitStatus: null });
    expect(check(['--eval', '1']).result)
      .toEqual({ interactive: false, tty: null, exitStatus: null });
  });

  test('handles `--help`, `--version`, and usage errors', () => {
    expect(check(['--version'])).toEqual({
      result: { interactive: false, tty: null, exitStatus: 0 },
      stdout: 'flan 1.2.3\n',
      stderr: ''
    });
    expect(check(['--debug-ast']).result.exitStatus).toBe(2);
    expect(check(['--eval']).result.exitStatus).toBe(2);
    expect(check(['--bogus']).result.exitStatus).toBe(2);
  });

  test('names the option which needs a program, as `FlanCmd.run()` does', () => {
    /** @type {Array<[Array<string>, string]>} */
    const cases = [
      [['--debug-ast'], '`--debug-ast` needs a program.'],
      [['--debug-ast=docs', '--'], '`--debug-ast` needs a program.'],
      [['--eval'], '`--eval` needs a program.'],
      [['--debug-ast', '--eval'], '`--eval` needs a program.']
    ];

    for (const [args, message] of cases) {
      expect(check(args)).toEqual({
        result: { interactive: false, tty: null, exitStatus: 2 },
        stdout: '',
        stderr: `flan: ${message}\nTry \`flan --help\`.\n`
      });
    }
  });
});
