import { Exit, TerminalReply } from '@this/cli-common';
import { FlanArgError } from '@this/error';
import { Flan } from '@this/flan';
import { Utf8 } from '@this/util';
import { PlainPath } from 'flan-tester/conformance/PlainPath.js';
import { hostError } from 'flan-tester/unit/hostError.js';

import { FlanCmd } from '#x/FlanCmd';

beforeAll(async () => {
  await Flan.init();
});

/**
 * Runs the tool with the given arguments, files, and stdin.
 *
 * @param {Array<string>} args The arguments.
 * @param {object} [opts] Options.
 * @param {{ [path: string]: string }} [opts.files] The files, by path.
 * @param {string} [opts.stdin] The text on stdin.
 * @param {boolean} [opts.isTTY] Whether stdout is a terminal.
 * @param {?number} [opts.columns] Its width, if it is one.
 * @param {boolean} [opts.stderrIsTTY] Whether stderr is a terminal.
 * @param {?number} [opts.stderrColumns] Its width, if it is one.
 * @param {boolean} [opts.stdinIsTTY] Whether stdin is a terminal.
 * @param {object} [opts.terminal] The controlling terminal's facility, if
 *   any.
 * @param {?Error} [opts.stdinError] What a read of stdin throws, once stdin
 *   has given its text; `null` (the default) to end there instead.
 * @returns {{ status: number, stdout: string, stderr: string }} What it did.
 */
function run(args, opts = {}) {
  const {
    files = {}, stdin = '', isTTY = false, stdinError = null, columns = null,
    stderrIsTTY = false, stderrColumns = null, stdinIsTTY = false,
    terminal = undefined
  } = opts;
  let stdout = '';
  let stderr = '';

  /**
   * Makes an input over some text.
   *
   * @param {string} text The text.
   * @param {?Error} [error] What a read throws once the text is given.
   * @returns {{ read: Function, close: Function }} The input.
   */
  const inputOver = (text, error = null) => {
    let bytes = Utf8.encode(text);

    return {
      read: (buffer) => {
        const count = Math.min(buffer.length, bytes.length);

        if ((count === 0) && (error !== null)) {
          throw error;
        }

        buffer.set(bytes.subarray(0, count));
        bytes = bytes.subarray(count);
        return count;
      },
      close: () => { /* Nothing to close. */ }
    };
  };

  const status = FlanCmd.run(args, {
    version:         '1.2.3',
    argv:            ['flan', ...args],
    isTTY,
    columns,
    stderrIsTTY,
    stderrColumns,
    stdinIsTTY,
    env:             { HOME: '/h' },
    queryBackground: () => null,
    ...((terminal === undefined) ? {} : { terminal }),
    write:           (fd, text) => {
      if (fd === 1) {
        stdout += text;
      } else {
        stderr += text;
      }
    },
    kindOf:     (path) => PlainPath.kindOf(path, Object.keys(files)),
    openSource: (path) => {
      if (path === '-') {
        return inputOver(stdin, stdinError);
      } else if (Object.hasOwn(files, path)) {
        return inputOver(files[path]);
      }
      throw new Error('Cannot open file: ENOENT.');
    }
  });

  return { status, stdout, stderr };
}

describe('run()', () => {
  test('runs a program from a file, with its arguments as strings', () => {
    const files = {
      'p.flan': 'import { debug } from core:dataFormats; debug.write(stdout, args, layout: @compact)'
    };

    expect(run(['p.flan', 'a', '--b'], { files }))
      .toEqual({ status: 0, stdout: '["a","--b"]\n', stderr: '' });
  });

  test('runs the project in a directory, with modules of its own', () => {
    const files = {
      'a/project.flan': 'export module b\nimport { x } from project:b\n'
        + 'import { y } from this:c.d\nstdout.printStr(`${x} ${y} ${args[0]}\\n`)',
      'a/b/b.flan':     'export const x = 1',
      'a/c/d.flan':     'export const y = 2'
    };

    for (const path of ['a', 'a/', 'a/project.flan']) {
      expect(run([path, 'z'], { files }))
        .toEqual({ status: 0, stdout: '1 2 z\n', stderr: '' });
    }
    expect(run(['a/b'], { files })).toEqual({
      status: 1,
      stdout: '',
      stderr: 'flan: a/b: Cannot run a directory with no `project.flan` or `project.fval1`.\n'
    });
  });

  test('runs a program from stdin, for `-`', () => {
    expect(run(['-'], { stdin: 'stdout.printStr("hi\\n")' }))
      .toEqual({ status: 0, stdout: 'hi\n', stderr: '' });
  });

  test('binds `stdin` to stdin, reading it as the program asks', () => {
    expect(run(['--eval', '[stdin.readByte(), stdin.readAll().length]'],
      { stdin: 'hey' }).stdout).toBe('[\n  104,\n  2\n]\n');
    expect(run(['--eval', 'stdin.readByte() ?? @end']).stdout)
      .toBe('@end\n');
  });

  test('reads values from `stdin`, locating its syntax errors in stdin', () => {
    expect(run(['--eval',
      'import { RewindableInputStream } from core:base; '
      + 'import { fval1 } from core:dataFormats; '
      + 'const s = new RewindableInputStream(stdin); '
      + '=> [fval1.reader(s).read(), s.readByte()]'],
    { stdin: '[1]\n' }).stdout).toBe('[\n  [\n    1\n  ],\n  10\n]\n');
    expect(run(['--eval',
      'import { RewindableInputStream } from core:base; '
      + 'import { fval1 } from core:dataFormats; '
      + 'const r = fval1.reader(new RewindableInputStream(stdin)); '
      + '=> [r.read(), r.read()]'],
    { stdin: '1\n ]' }))
      .toEqual({ status: 1, stdout: '', stderr: '(stdin):2:2: Unmatched `]`.\n' });
  });

  test('reports a failed read of `stdin` as a runtime error, located at the read', () => {
    const stdinError = hostError('EIO');

    expect(run(['--eval', '1; stdin.readAll()'], { stdin: 'x', stdinError }))
      .toEqual({
        status: 1,
        stdout: '',
        stderr: '(program):1:4-18: Cannot read from `stdin`: EIO.\n'
      });
  });

  test('reports a failed read of the program at the program, by its code', () => {
    expect(run(['-'], { stdin: '1', stdinError: hostError('EIO') }))
      .toEqual({ status: 1, stdout: '', stderr: '(stdin): Cannot read: EIO.\n' });
  });

  test('has `stdin` closed for a program read from stdin', () => {
    expect(run(['-'], {
      stdin: 'import { debug } from core:dataFormats; debug.write(stdout, stdin.readAll().length)'
    })).toEqual({
      status: 1,
      stdout: '',
      stderr: '(stdin):1:61-75: Cannot read from `stdin`: it is closed.\n'
    });
  });

  test('takes the text with `--eval`, `-` being text', () => {
    expect(run(['--eval', 'import { debug } from core:dataFormats; debug.write(stdout, [1, 2].length)']))
      .toEqual({ status: 0, stdout: '2\n', stderr: '' });
    expect(run(['--eval', '-']).stderr)
      .toBe('(program):1:2: Expected an expression.\n');
  });

  test('discards the values of a program file\'s expression statements', () => {
    const files = { 'p.flan': '1; [2]; "three"' };

    expect(run(['p.flan'], { files }))
      .toEqual({ status: 0, stdout: '', stderr: '' });
  });

  test('prints the value of `--eval`\'s one expression', () => {
    expect(run(['--eval', '"three"']))
      .toEqual({ status: 0, stdout: '"three"\n', stderr: '' });
  });

  test('prints the `=>` value of `--eval`\'s block, if it has one', () => {
    expect(run(['--eval', '1; [2]; => "three"']))
      .toEqual({ status: 0, stdout: '"three"\n', stderr: '' });
    expect(run(['--eval', 'const n = 2; => [n]']).stdout)
      .toBe('[\n  2\n]\n');
    expect(run(['--eval', '{ const n = 2; => n }']).stdout).toBe('2\n');
  });

  test('prints nothing with `--eval` for a block with no `=>`', () => {
    expect(run(['--eval', '1; [2]; "three"']))
      .toEqual({ status: 0, stdout: '', stderr: '' });
    expect(run(['--eval', '"three";']))
      .toEqual({ status: 0, stdout: '', stderr: '' });
  });

  test('prints nothing for a program file\'s `=>` value', () => {
    const files = { 'p.flan': 'const n = 1\n=> n' };

    expect(run(['p.flan'], { files }))
      .toEqual({ status: 0, stdout: '', stderr: '' });
  });

  test('prints nothing with `--eval` for a last `const` or `void`', () => {
    expect(run(['--eval', '1; unused const n = 2']))
      .toEqual({ status: 0, stdout: '', stderr: '' });
    expect(run(['--eval', 'stdout.printStr("x")']))
      .toEqual({ status: 0, stdout: 'x', stderr: '' });
  });

  test('prints `--eval`\'s value with `stdout`\'s settings', () => {
    expect(run(['--tty={ color: @ansi16 }', '--eval', '1']).stdout)
      .toBe('\u001b[34m1\u001b[0m\n');
  });

  test('takes everything after the program as arguments', () => {
    expect(run(['--eval', 'import { debug } from core:dataFormats; debug.write(stdout, args.length)',
      '--eval', '--tty=x']).stdout).toBe('2\n');
  });

  test('passes `argv` and `env` in `globals`', () => {
    expect(run(['--eval', 'import { debug } from core:dataFormats; debug.write(stdout, env, layout: @compact)'])
      .stdout).toBe('{HOME:"/h"}\n');
    expect(run(['--eval', 'import { debug } from core:dataFormats; debug.write(stdout, argv.length)', 'x'])
      .stdout).toBe('4\n');
  });

  test('writes stdout before what goes to stderr after it', () => {
    const result =
      run(['--eval', 'stdout.printStr("a"); stderr.printStr("b")']);

    expect(result).toEqual({ status: 0, stdout: 'a', stderr: 'b' });
  });

  test('locates a runtime error and exits with status 1', () => {
    expect(run(['--eval', 'stdout.printStr("x\\n"); [1][@x]'])).toEqual({
      status: 1,
      stdout: 'x\n',
      stderr: '(program):1:25-31: Index must be an `Int`; got a value of class `Symbol`.\n'
    });
  });

  test('reports a failure of the engine as its message, with status 1', () => {
    const result = run(['--eval', 'stdout.printStr("x\\n"); (fn f(n) => f(n + 1))(0)']);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('x\n');
    expect(result.stderr).toBe('The engine failed: the stack overflowed.\n');
  });

  describe('a value nested far too deep for the engine to write', () => {
    const DEEP = 'stdout.printStr("x\\n"); let a = []; let i = 0; '
      + 'while (i < 200000) { a = [a]; i += 1 }; ';

    test('is cut short when `--eval` prints it', () => {
      const result = run(['--eval', `${DEEP}=> a`]);

      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(/^x\n\[\n {2}\[\n/);
      expect(result.stdout).toContain('[... size 1]');
      expect(result.stderr).toBe('');
    });

    test('is a failure of the engine, with status 1, where it is written with no limit', () => {
      const result = run(
        ['--eval', `${DEEP}debugger.inspectTo(a, stdout, maxDepth: @none, `
          + 'maxText: @none)']);

      expect(result).toEqual({
        status: 1,
        stdout: 'x\n',
        stderr: 'The engine failed: the stack overflowed.\n'
      });
    });
  });

  describe('a program too deep for the engine to parse', () => {
    test.each([
      ['nested parentheses', `${'('.repeat(20000)}1${')'.repeat(20000)}`],
      ['a flat sum, whose AST is deep', `1${' + 1'.repeat(20000)}`]
    ])('reports a failure of the engine as its message, with status 1: %s', (label_unused, program) => {
      const files = { 'p.flan': program };

      for (const args of [
        ['--eval', program], ['p.flan'],
        ['--debug-ast', '--eval', program], ['--debug-ast', 'p.flan']
      ]) {
        expect(run(args, { files })).toEqual({
          status: 1,
          stdout: '',
          stderr: 'The engine failed: the stack overflowed.\n'
        });
      }
    });
  });

  test('reports an AST too deep to write with `--debug-ast`, writing none of it, with status 1', () => {
    const program = `${'(1 + '.repeat(200)}1${')'.repeat(200)}`;
    const files   = { 'p.flan': program };

    expect(run(['--eval', program]))
      .toEqual({ status: 0, stdout: '201\n', stderr: '' });

    for (const args of [['--eval', program], ['p.flan']]) {
      for (const isTTY of [false, true]) {
        expect(run(['--debug-ast', ...args], { files, isTTY })).toEqual({
          status: 1,
          stdout: '',
          stderr: 'Cannot write the value: nesting too deep: more than 512 levels.\n'
        });
      }
    }
  });

  test.each([
    [['--eval', 'stdout.printStr("a\\n"); intrinsics.exit.break(3); stdout.printStr("b")'], 3, 'a\n'],
    [['--eval', 'intrinsics.exit.break()'], 0, ''],
    [['--eval', '{ intrinsics.exit.break(255); => 1 }'], 255, ''],
    [['--eval', 'fn f() { while (true) { intrinsics.exit.break(2) } }; f()'], 2, '']
  ])('`intrinsics.exit.break()` ends the program with its status: %j', (args, status, stdout) => {
    expect(run(args)).toEqual({ status, stdout, stderr: '' });
  });

  test('a bad exit status is a runtime error, with status 1', () => {
    expect(run(['--eval', 'intrinsics.exit.break(300)'])).toEqual({
      status: 1,
      stdout: '',
      stderr: '(program):1:1-26: Argument 1 of `.break()` must be from 0 to 255; got `300`.\n'
    });
  });

  test('locates a syntax error, naming the file', () => {
    expect(run(['p.flan'], { files: { 'p.flan': '\n[1,' } })).toEqual({
      status: 1, stdout: '', stderr: 'p.flan:2:4: Expected a value.\n'
    });
  });

  test('locates an unbound variable before running anything', () => {
    expect(run(['--eval', 'stdout.printStr("x"); zz'])).toEqual({
      status: 1, stdout: '', stderr: '(program):1:23-24: Unbound variable: `zz`.\n'
    });
  });

  test('reports a file that cannot be opened, with status 1', () => {
    expect(run(['nope.flan'])).toEqual({
      status: 1, stdout: '', stderr: 'flan: nope.flan: Cannot open file: ENOENT.\n'
    });
  });

  test('reports usage errors with status 2', () => {
    /** @type {Array<[Array<string>, string]>} */
    const cases = [
      [[], 'Missing program path (use `flan -` to read a program from stdin).'],
      [['--'], 'Missing program path (use `flan -` to read a program from stdin).'],
      [['--eval'], '`--eval` needs a program.'],
      [['--debug-ast'], '`--debug-ast` needs a program.'],
      [['--debug-ast=docs', '--'], '`--debug-ast` needs a program.'],
      [['--debug-ast', '--eval'], '`--eval` needs a program.'],
      [['--eval', '--debug-ast'], '`--eval` needs a program.'],
      [['--check'], '`--check` needs a program.'],
      [['--check', '--tty=none', '--'], '`--check` needs a program.'],
      [['--check=1', 'p'], '`--check` takes no value.'],
      [['--eval=1', '1'], '`--eval` takes no value.'],
      [['--help=foo'], '`--help` takes no value.'],
      [['--help='], '`--help` takes no value.'],
      [['--version=foo'], '`--version` takes no value.'],
      [['--check', '-'], 'Cannot read a program from stdin with `--check`.'],
      [['--check', '--', '-'], 'Cannot read a program from stdin with `--check`.'],
      [['--check', '--eval', '1'], 'Cannot combine `--check` with `--eval`.'],
      [['--eval', '--check'], 'Cannot combine `--check` with `--eval`.'],
      [['--debug-ast', '--check', 'p'], 'Cannot combine `--check` with `--debug-ast`.'],
      [['--frob', 'p'], 'Unknown option: --frob'],
      [['--debug-ast=1', 'p'], '`--debug-ast` takes no value, or `docs`.'],
      [['--tty', 'p'], '`--tty` needs a record.'],
      [['--tty=none', '--tty=none', 'p'], 'Cannot repeat `--tty`.'],
      [['--tty=@', 'p'], '`--tty` needs a path after `@`.']
    ];

    for (const [args, message] of cases) {
      expect(run(args)).toEqual({
        status: 2,
        stdout: '',
        stderr: `flan: ${message}\nTry \`flan --help\`.\n`
      });
    }
  });

  test('reports the same thing once with `--check`', () => {
    const files = {
      'p.flan': 'import { a: x, a: y } from core:base\n[x, y]'
    };

    expect(run(['--check', 'p.flan'], { files })).toEqual({
      status: 1,
      stdout: '',
      stderr: 'p.flan:1:1-36: Cannot import `a` from `core:base`: it has no `a`.\n'
    });
  });

  test('has usage errors with `--check` where stdin is a terminal, too', () => {
    expect(run(['--check'], { stdinIsTTY: true })).toEqual({
      status: 2,
      stdout: '',
      stderr: 'flan: `--check` needs a program.\nTry `flan --help`.\n'
    });
  });

  test('writes the usage and the version', () => {
    const help = run(['--help']);

    expect(help.status).toBe(0);
    expect(help.stdout).toMatch(/^flan: Run a Flan program\n\nUsage: flan /);
    expect(run(['--version']))
      .toEqual({ status: 0, stdout: 'flan 1.2.3\n', stderr: '' });
  });

  test('writes the AST with `--debug-ast`, running nothing', () => {
    const result = run(['--debug-ast', '--eval', 'stdout.printStr("x")']);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(
      /^#core\.flan\.ast\.Program@1 \{\n  body: #core\.flan\.ast\.Call@1 \{\n/);
    expect(result.stdout).toContain('path: "(program)"');
    expect(result.stdout).not.toMatch(/^x/);
  });

  test('writes a program file\'s AST as a `Program` of a `Block`', () => {
    const files  = { 'p.flan': 'const n = 1\n=> n' };
    const result = run(['--debug-ast', 'p.flan'], { files });

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(
      /^#core\.flan\.ast\.Program@1 \{\n  body: #core\.flan\.ast\.Block@1 \{\n/);
    expect(result.stdout).toContain('result: #core.flan.ast.VarRef@1');
  });

  describe('a program given as its AST (`fval1:` text)', () => {
    /**
     * Gets a program's AST, as `fval1:` text, by writing what parsing it gives.
     *
     * @param {string} text The program's text.
     * @param {string} path Its path.
     * @returns {string} The AST's text.
     */
    const astOf = (text, path) => {
      const files = { [path]: text };
      const ast   = run(['--debug-ast', path], { files }).stdout;

      return `fval1: ${ast}`;
    };

    test('runs as the program it was parsed from', () => {
      const text  = ''
        + 'import { debug } from core:dataFormats\n'
        + 'fn sq(x) :: Int => x * x\n'
        + 'debug.write(stdout, [args, sq(5)], layout: @compact)';
      const files = { 'p.fval1': astOf(text, 'p.flan') };

      expect(run(['p.fval1', 'a'], { files }))
        .toEqual({ status: 0, stdout: '[["a"],25]\n', stderr: '' });
      expect(run(['-', 'a'], { stdin: files['p.fval1'] }))
        .toEqual({ status: 0, stdout: '[["a"],25]\n', stderr: '' });
    });

    test('writes the same AST back with `--debug-ast`', () => {
      const ast   = astOf('const a = [1, ?b]; => a', 'p.flan');
      const files = { 'p.fval1': ast };

      expect(`fval1: ${run(['--debug-ast', 'p.fval1'], { files }).stdout}`)
        .toBe(ast);
    });

    test('prints its value with `--eval`, whitespace before the prefix allowed', () => {
      expect(run(['--eval', '\n fval1: #core.flan.ast.Program@1 { body: '
        + '#core.flan.ast.Literal@1 { value: 7 } }']))
        .toEqual({ status: 0, stdout: '7\n', stderr: '' });
    });

    test('locates a runtime error and an unbound variable by their spans', () => {
      const bad     = { 'b.fval1': astOf('const x = [1]\n=> x[@x]', 'b.flan') };
      const unbound = { 'u.fval1': astOf('zz + 1', 'u.flan') };

      expect(run(['b.fval1'], { files: bad })).toEqual({
        status: 1, stdout: '',
        stderr: 'b.flan@17+5: Index must be an `Int`; got a value of class `Symbol`.\n'
      });
      expect(run(['u.fval1'], { files: unbound })).toEqual({
        status: 1, stdout: '', stderr: 'u.flan@0+2: Unbound variable: `zz`.\n'
      });
    });

    test('reports text which is not FVAL1 as a syntax error in it', () => {
      expect(run(['--eval', 'fval1: [1,'])).toEqual({
        status: 1, stdout: '', stderr: '(program):1:11: Expected a value.\n'
      });
    });

    test('reports a value which is not a program\'s AST as an AST error', () => {
      expect(run(['p.fval1'], { files: { 'p.fval1': 'fval1: [1]' } })).toEqual({
        status: 1, stdout: '',
        stderr: 'p.fval1: At the root: Expected a Flan AST node; got a value of class `Array`.\n'
      });
      expect(run(['--eval', 'fval1: #core.flan.ast.VarSet@1 { name: @x, expr: '
        + '#core.flan.ast.Literal@1 { value: 1 } }'])).toEqual({
        status: 1, stdout: '',
        stderr: '(program): At the root: Expected a `Program`; got a `VarSet`.\n'
      });
      expect(run(['--eval', 'fval1: #core.flan.ast.Block@1 { statements: [], '
        + 'result: #core.flan.ast.Literal@1 { value: 1 } }'])).toEqual({
        status: 1, stdout: '',
        stderr: '(program): At the root: Expected a `Program`; got a `Block`.\n'
      });
    });
  });

  test('applies `--tty` to `--debug-ast` output', () => {
    const plain   = run(['--debug-ast', '--eval', 'x']);
    const colored = run(['--tty={ color: @ansi16 }', '--debug-ast', '--eval',
      'x'], { isTTY: true });

    expect(plain.stdout).not.toContain('\u001b[');
    expect(colored.stdout).toContain('\u001b[');
  });

  test('rejects malformed arguments', () => {
    // @ts-expect-error: a string for the arguments, on purpose
    expect(() => FlanCmd.run('x', {})).toThrow(FlanArgError);
    expect(() => FlanCmd.run([], null)).toThrow(FlanArgError);
    expect(() => FlanCmd.run([], { argv: 'x' })).toThrow(FlanArgError);
  });
});

describe('FlanCmd: the streams\' terminal facts', () => {
  const PROGRAM = 'stdout.printStr(`${stdout.isTerminal} ${stdout.columns ?? @none} '
    + '${stderr.isTerminal} ${stderr.columns ?? @none} ${stdin.isTerminal}`)';

  test.each`
    label                       | opts                                                              | expected
    ${'none'}                   | ${{}}                                                             | ${'false @none false @none false'}
    ${'all terminals'}          | ${{ isTTY: true, columns: 80, stderrIsTTY: true, stderrColumns: 100, stdinIsTTY: true }} | ${'true 80 true 100 true'}
    ${'stdout only, no width'}  | ${{ isTTY: true }}                                                | ${'true @none false @none false'}
    ${'a width but no terminal'} | ${{ stderrColumns: 100 }}                                        | ${'false @none false @none false'}
  `('gives the I/O environment\'s facts: $label', ({ opts, expected }) => {
    const { status, stdout, stderr } = run(['--eval', PROGRAM], opts);

    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(stdout).toBe(expected);
  });

  test('a stream the file system opens is never a terminal', () => {
    let out = '';
    const io = {
      version: '1.2.3', argv: ['flan'], isTTY: true, columns: 80,
      stdinIsTTY: true, env: {}, queryBackground: () => null,
      write: (_unused, text) => { out += text; },
      openSource: () => ({ read: () => 0, close: () => { /* Nothing. */ },
        isTerminal: true }),
      openOutput: () => ({
        write: () => { /* Nothing. */ }, close: () => { /* Nothing. */ },
        isTTY: true, columns: 80
      }),
      kindOf: () => 'file'
    };

    const status = FlanCmd.run(['--eval',
      ''
        + 'const r = fileSystem.openRead("x"); const w = fileSystem.openWrite("y"); '
        + 'stdout.printStr(`${r.isTerminal} ${w.isTerminal} ${w.columns ?? @none}`)'],
    io);

    expect(status).toBe(0);
    expect(out).toBe('false false @none');
  });
});

describe('FlanCmd: the terminal object', () => {
  const PROGRAM =
    'stdout.printStr(`${terminal.isPresent} ${terminal.queryBackground() ?? @none}`)';

  /**
   * Makes a terminal facility whose query answers as a terminal sending the
   * given bytes would, through the same reply parsing the real query uses.
   *
   * @param {boolean} present Whether there is a terminal.
   * @param {string} reply What the terminal sends back.
   * @returns {object} The facility.
   */
  const facilityOf = (present, reply) => Object.freeze({
    isPresent:       () => present,
    queryBackground: () =>
      TerminalReply.scan(Utf8.encode(reply)).color
  });

  const DA1 = '\x1b[?62;22c';

  test.each`
    label                             | terminal                                                   | expected
    ${'no facility'}                  | ${undefined}                                               | ${'false @none'}
    ${'no terminal'}                  | ${facilityOf(false, `\x1b]11;rgb:ffff/ffff/ffff\x07${DA1}`)} | ${'false @none'}
    ${'four-digit components'}        | ${facilityOf(true, `\x1b]11;rgb:1e1e/2f2f/3030\x07${DA1}`)}  | ${'true #1e2f30'}
    ${'one-digit components'}         | ${facilityOf(true, `\x1b]11;rgb:f/0/8\x1b\\${DA1}`)}       | ${'true #ff0088'}
    ${'two-digit components'}         | ${facilityOf(true, `\x1b]11;rgb:ab/cd/ef\x07${DA1}`)}        | ${'true #abcdef'}
    ${'no reply but DA1'}             | ${facilityOf(true, DA1)}                                   | ${'true @none'}
    ${'no reply at all'}              | ${facilityOf(true, '')}                                    | ${'true @none'}
  `('gives $expected for $label', ({ terminal, expected }) => {
    const { status, stdout, stderr } =
      run(['--eval', PROGRAM], { terminal });

    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(stdout).toBe(expected);
  });
});

describe('FlanCmd: the command-line prelude', () => {
  test('imports the `core:` namespaces with `--eval`, beside the grant\'s names', () => {
    const result = run(['--eval',
      'dataFormats.fval1.write(stdout, [args, stdin.class.name, base.Class.name, '
        + 'intrinsics.class.name], layout: @compact)',
      'a']);

    expect(result.stderr).toBe('');
    expect(result.stdout).toBe('[["a"],@InputStream,@Class,@Intrinsics]\n');
  });

  test('makes its names imports, which a program may not declare again', () => {
    for (const program of ['const dataFormats = 2',
      'import { json: dataFormats } from core:dataFormats; => 1']) {
      const result = run(['--eval', program]);

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/Cannot declare `dataFormats` twice\.\n$/);
    }
  });

  test('is not given to a program from a file, which has the grant', () => {
    expect(run(['p.flan'], { files: { 'p.flan': 'dataFormats' } }))
      .toStrictEqual({
        status: 1, stdout: '',
        stderr: 'p.flan:1:1-11: Unbound variable: `dataFormats`.\n'
      });
    expect(run(['p.flan'], { files: { 'p.flan': 'stdout.printStr("hi")' } }))
      .toStrictEqual({ status: 0, stdout: 'hi', stderr: '' });
  });

  test('is not given to a program given as an AST, which has the grant', () => {
    const ast = 'fval1:#core.flan.ast.Program@1 { body: '
      + '#core.flan.ast.VarRef@1 { name: @dataFormats } }';
    const result = run(['--eval', ast]);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Unbound variable: `dataFormats`\./);
  });
});

describe('FlanCmd: writing output', () => {
  /**
   * Runs, with stdin and the file `in.txt` each giving the bytes of their
   * text in one read and then none, logging each read and each write in
   * the order made, and each file opened to write and each close of one.
   *
   * @param {Array<string>} args The arguments.
   * @returns {{ status: number, events: Array<string> }} The status, and the
   *   log: `read <path> <byte count>` for each read, `<fd>: <text>` for each
   *   write, and `open <path>` and `close <path>` for each file opened to
   *   write and each close of one.
   */
  function runLogged(args) {
    const events = [];
    const io     = {
      version:         'test',
      argv:            ['flan', ...args],
      isTTY:           false,
      columns:         null,
      env:             {},
      queryBackground: () => null,
      write:           (fd, text) => events.push(`${fd}: ${text}`),
      kindOf:          () => 'other',
      subDirectory:    () => io,
      openSource:      (path) => {
        let bytes = Utf8.encode(`${path} text\n`);

        return {
          read: (buffer) => {
            const count = bytes.length;

            buffer.set(bytes);
            bytes = bytes.subarray(count);
            events.push(`read ${path} ${count}`);
            return count;
          },
          close: () => null
        };
      },
      openOutput: (path) => {
        events.push(`open ${path}`);

        return {
          write:      () => null,
          writeBytes: () => null,
          close:      () => events.push(`close ${path}`)
        };
      }
    };
    const status = FlanCmd.run(args, io);

    return { status, events };
  }

  test('writes what it holds before each read of `stdin`, so that a prompt comes first', () => {
    expect(runLogged(['--eval', ''
      + 'stdout.printStr("Name? "); '
      + 'const s = new base.RewindableInputStream(stdin); '
      + 'const name = dataFormats.string.reader(s).read(); '
      + 'stdout.printStr(`Hi, ${name}.\\n`); '
      + 'stdout.printStr("Next? "); '
      + 's.readAll(); '
      + 'stdout.printStr("Done.\\n")']))
      .toStrictEqual({
        status: 0,
        events: [
          '1: Name? ', 'read - 7',
          '1: Hi, - text.\nNext? ', 'read - 0',
          '1: Done.\n'
        ]
      });
  });

  test.each([
    ['fileSystem'],
    ['fileSystem.readOnly()'],
    ['fileSystem.subDirectory("x")'],
    ['fileSystem.subDirectory("x").subDirectory("x")']
  ])('writes what it holds before each read of a file the program opens by `%s`', (files) => {
    expect(runLogged(['--eval', ''
      + 'stdout.printStr("Reading. "); '
      + `${files}.openRead("in.txt").readAll(); `
      + 'stdout.printStr("Read.\\n")']))
      .toStrictEqual({
        status: 0,
        events: [
          '1: Reading. ', 'read in.txt 12',
          'read in.txt 0',
          '1: Read.\n'
        ]
      });
  });

  test('ends the vats the program made, closing their files, when it ends', () => {
    const make = 'const v = vats.make(dataFormats.flanCode.parse('
      + '"fileSystem.openWrite(\\"out.txt\\"); => 1"), grant: { :fileSystem }); '
      + 'v.init(); ';

    for (const end of ['', 'intrinsics.exit.break(3)', '[1][@x]']) {
      const { events } = runLogged(['--eval', `${make}${end}`]);

      expect(events.filter((e) => /^(open|close) /.test(e)))
        .toStrictEqual(['open out.txt', 'close out.txt']);
    }
  });

  test('ends a chain of vats of any length at the end of the program', () => {
    const { status, stdout, stderr } = run(['--eval',
      `const link = dataFormats.flanCode.parse(
        "=> fn () => vats.make(link, grant: { :link, :vats }).init()")
      let makeChild = vats.make(link, grant: { :link, :vats }).init()
      let i = 0
      while (i < 5000) { makeChild = makeChild(); i += 1 }
      => i`]);

    expect([status, stdout, stderr]).toStrictEqual([0, '5000\n', '']);
  });
});

describe('FlanCmd: writes which fail', () => {
  /**
   * Runs, with each write to a stream given in `failing` failing with the
   * error code given there, logging each other write and the exit, if the
   * run exits. A process's exit does not return, so the exit is the end of
   * the log: it throws `Exit`, and nothing done after it is logged.
   *
   * @param {Array<string>} args The arguments.
   * @param {{ [fd: number]: string }} failing The error code each write to
   *   a stream fails with, by the stream.
   * @param {boolean} [exits] Whether the host has an `exit()`.
   * @returns {{ status: number, events: Array<string> }} The status, which
   *   is the exit's if the run exited; and the log: `<fd>: <text>` for each
   *   write, and `exit <status>` for the exit.
   */
  function runFailing(args, failing, exits = true) {
    const events = [];
    let   exited = null;

    const write = (/** @type {number} */ fd, /** @type {*} */ data) => {
      if (exited !== null) {
        return;
      } else if (failing[fd] !== undefined) {
        throw hostError(failing[fd]);
      }

      events.push(`${fd}: ${(typeof data === 'string')
        ? data
        : Utf8.decode(data)}`);
    };

    const status = FlanCmd.run(args, {
      version:         'test',
      argv:            ['flan', ...args],
      isTTY:           false,
      columns:         null,
      env:             {},
      queryBackground: () => null,
      write,
      writeBytes:      write,
      ...(exits
        ? {
          exit: (/** @type {number} */ s) => {
            events.push(`exit ${s}`);
            exited = s;
            throw new Exit(s);
          }
        }
        : {}),
      openSource: () => {
        throw new Error('Cannot open file: ENOENT.');
      }
    });

    return { status: exited ?? status, events };
  }

  test('ends the run at once, quietly, with status 141, at a write which finds the reader of stdout gone', () => {
    for (const program of [
      'stdout.printStr("x\\n")',
      'stdout.printStr("x\\n"); intrinsics.exit.break(3)',
      'stdout.printStr("x\\n"); while (true) { stdout.printStr("y\\n") }'
    ]) {
      expect(runFailing(['--eval', program], { 1: 'EPIPE' }))
        .toStrictEqual({ status: 141, events: ['exit 141'] });
    }
  });

  test('still writes what was written to stderr, whose writing out of stdout found its reader gone', () => {
    expect(runFailing(['--eval', ''
      + 'stdout.printStr("x\\n"); stderr.printStr("after\\n"); '
      + 'stderr.printStr("more\\n")'], { 1: 'EPIPE' }))
      .toStrictEqual({ status: 141, events: ['2: after\n', 'exit 141'] });
    expect(runFailing(['--eval', 'stdout.printStr("x\\n"); [1][@x]'],
      { 1: 'EPIPE' }))
      .toStrictEqual({
        status: 141,
        events: [
          '2: (program):1:25-31: Index must be an `Int`; got a value of class'
            + ' `Symbol`.\n',
          'exit 141'
        ]
      });
  });

  test('ends the run at once, with status 141, at a write which finds the reader of stderr gone, stdout\'s output written', () => {
    expect(runFailing(['--no-such-option'], { 2: 'EPIPE' }))
      .toStrictEqual({ status: 141, events: ['exit 141'] });
    expect(runFailing(['--eval', ''
      + 'stdout.printStr("x\\n"); stderr.printStr("y\\n"); '
      + 'stdout.printStr("z\\n")'], { 2: 'EPIPE' }))
      .toStrictEqual({ status: 141, events: ['1: x\n', 'exit 141'] });
  });

  test('reports a write which fails otherwise as a runtime error, with status 1', () => {
    expect(runFailing(['--eval', 'stdout.printStr("x\\n")'], { 1: 'EBADF' }))
      .toStrictEqual({
        status: 1, events: ['2: Cannot write to `stdout`: EBADF.\n']
      });
    expect(runFailing(['--eval', 'stdout.writeBytes(#0x[41])'],
      { 1: 'EBADF' }))
      .toStrictEqual({
        status: 1,
        events: ['2: (program):1:1-26: Cannot write to `stdout`: EBADF.\n']
      });
    expect(runFailing(['--eval', '[1][@x]'], { 2: 'EBADF' }))
      .toStrictEqual({ status: 1, events: [] });
  });

  test('reports the program\'s own error first, where stdout\'s output can\'t be written before it', () => {
    expect(runFailing(['--eval', 'stdout.printStr("x\\n"); [1][@x]'],
      { 1: 'ENOSPC' }))
      .toStrictEqual({
        status: 1,
        events: [
          '2: (program):1:25-31: Index must be an `Int`; got a value of class'
            + ' `Symbol`.\n',
          '2: Cannot write to `stdout`: ENOSPC.\n'
        ]
      });
    expect(runFailing(['--eval', 'stdout.printStr("x\\n"); [1][@x]'],
      { 1: 'ENOSPC', 2: 'EIO' }))
      .toStrictEqual({ status: 1, events: [] });
  });

  test('reports a reader gone as any other failure where the host cannot exit', () => {
    expect(runFailing(['--eval', 'stdout.printStr("x\\n")'], { 1: 'EPIPE' },
      false))
      .toStrictEqual({
        status: 1, events: ['2: Cannot write to `stdout`: EPIPE.\n']
      });
  });
});
