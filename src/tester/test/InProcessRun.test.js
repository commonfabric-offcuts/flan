import { CaseFile } from 'flan-tester/conformance/CaseFile.js';
import { CommandLine } from 'flan-tester/conformance/CommandLine.js';
import { InProcessRun } from 'flan-tester/conformance/InProcessRun.js';

const file = CaseFile.parse('area/area-what.case.txt', [
  'in.txt:', 'abc', '--', '$ flan x', '--', ''
].join('\n'), () => new Uint8Array(0));

/**
 * Runs a command whose tool is a given function of its `io`.
 *
 * @param {Function} tool The function, which returns what goes to stdout.
 * @returns {string} What it returned, or the message of what it threw.
 */
function outputOf(tool) {
  const run = (args_unused, io) => {
    try {
      io.write(1, tool(io));
    } catch (e) {
      io.write(1, (e instanceof Error) ? e.message : '');
    }
    return 0;
  };
  const { runCommand } = InProcessRun.forLibrary({
    FlanCmd: { run }, Fvi: { run }, Utf8: null
  });

  return runCommand(file, CommandLine.recognize('flan x')).stdout;
}

/**
 * Reads all of a file.
 *
 * @param {object} io The tool's `io`.
 * @param {string} path The file's path.
 * @returns {string} Its text.
 */
function read(io, path) {
  const buffer = new Uint8Array(100);
  const count  = io.openSource(path).read(buffer);

  return new TextDecoder().decode(buffer.subarray(0, count));
}

describe('the files a command writes', () => {
  test('can be read back', () => {
    expect(outputOf((io) => {
      const out = io.openOutput('out.txt', false);
      out.write('é');
      out.writeBytes(Uint8Array.of(0x21));
      out.close();
      return read(io, 'out.txt');
    })).toBe('é!');
  });

  test.each([
    ['empties', false, 'x'],
    ['appends to', true, 'abc\nx']
  ])('%s one of the case\'s files, for that command alone',
    (what_unused, append, expected) => {
      expect(outputOf((io) => {
        io.openOutput('in.txt', append).write('x');
        return read(io, 'in.txt');
      })).toBe(expected);
      expect(outputOf((io) => read(io, 'in.txt'))).toBe('abc\n');
    });

  test.each([
    ['.', 'EISDIR'],
    ['', 'ENOENT'],
    ['nowhere/out.txt', 'ENOENT']
  ])('cannot be at `%s`', (path, code) => {
    expect(outputOf((io) => io.openOutput(path, false)))
      .toBe(`Cannot open file: ${code}.`);
  });
});
