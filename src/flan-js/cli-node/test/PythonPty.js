import * as childProcess from 'node:child_process';

/**
 * What the tests here which drive a program at a pseudo-terminal share. The
 * pseudo-terminal comes from Python's `pty` module, since Node has no way to
 * make one, so each such test runs a Python program, its driver.
 */
export class PythonPty {
  //
  // Static members
  //

  /**
   * @type {number} How long a driver waits for any one thing, in seconds. A
   * test passes without waiting this long, and one which fails for having
   * waited says so. So it is far longer than anything takes, even on a machine
   * which is very busy.
   */
  static LIMIT = 60;

  /**
   * @type {number} How long a whole run of a driver may take, in milliseconds.
   */
  static RUN_TIMEOUT_MSEC = 300_000;

  /**
   * @type {string} Python source of what a driver may call:
   *
   * * `open_pty()` opens a pseudo-terminal, and returns its master and its
   *   slave. On macOS, opening one fails now and then where another process
   *   does so at once, so this tries again.
   * * `read_rest(master, slave)` reads the rest of what was written to a
   *   pseudo-terminal, by a program which has ended. Some of that may not be
   *   there to read yet, so this writes a mark after it, and reads up to that.
   *   The driver is to have had the slave open since before the program ended:
   *   macOS throws away what has not been read once no process has it open.
   */
  static #SOURCE = [
    'import os, pty, select, time',
    'def open_pty():',
    '  for tries_left in range(200, -1, -1):',
    '    try:',
    '      return pty.openpty()',
    '    except OSError:',
    '      if tries_left == 0:',
    '        raise',
    '      time.sleep(0.01)',
    'def read_rest(master, slave):',
    '  mark = b"<nothing more>"',
    '  rest = b""',
    '  try:',
    // What is there already goes first, so that there is room for the mark.
    '    while select.select([master], [], [], 0)[0]:',
    '      data = os.read(master, 65536)',
    '      if not data:',
    '        return rest',
    '      rest += data',
    '    os.write(slave, mark)',
    '    while mark not in rest:',
    '      data = os.read(master, 65536)',
    '      if not data:',
    '        return rest',
    '      rest += data',
    '  except OSError:',
    // The system can take a terminal away from all who have it open when the
    // leader of its session ends. All that was written was read by then.
    '    return rest',
    '  return rest[:rest.index(mark)]'
  ].join('\n');

  /**
   * Finds why the tests which use a driver cannot run, if they cannot.
   *
   * @returns {?string} The reason, or `null` if they can run.
   */
  static skipReason() {
    const probe = childProcess.spawnSync(
      'python3', ['-c', `${PythonPty.#SOURCE}\nopen_pty()`],
      { encoding: 'utf-8', timeout: PythonPty.RUN_TIMEOUT_MSEC });

    if (probe.error) {
      return `\`python3\` could not be run (${probe.error.message})`;
    } else if (probe.status !== 0) {
      return `\`python3\` could not make a pseudo-terminal (status ${probe.status})`;
    }

    return null;
  }

  /**
   * Runs a driver, which prints its result as JSON.
   *
   * @param {string} driver The driver's Python source, which goes after
   *   {@link PythonPty.#SOURCE}, and `LIMIT`, which is
   *   {@link PythonPty.LIMIT}.
   * @param {object} spec What to give it, as JSON in `argv[1]`.
   * @returns {*} The result.
   */
  static run(driver, spec) {
    const source = `${PythonPty.#SOURCE}\nLIMIT = ${PythonPty.LIMIT}\n${driver}`;
    const result = childProcess.spawnSync(
      'python3', ['-c', source, JSON.stringify(spec)],
      { encoding: 'utf-8', timeout: PythonPty.RUN_TIMEOUT_MSEC });

    if (result.status !== 0) {
      throw new Error(`The driver failed (${result.status}): ${result.stderr}`);
    }

    return JSON.parse(result.stdout);
  }

  static {
    Object.freeze(this);
  }
}
