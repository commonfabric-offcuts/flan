import { RunProgress } from 'flan-tester/conformance/RunProgress.js';

/**
 * Notes some files done, and gives the lines written.
 *
 * @param {number} total The number of files in the run.
 * @param {number} done How many of them to note done.
 * @returns {Array<string>} The lines.
 */
function linesOf(total, done) {
  const lines    = [];
  const progress = new RunProgress(total, (line) => lines.push(line));

  for (let i = 0; i < done; i++) {
    progress.fileDone();
  }

  return lines;
}

describe('RunProgress', () => {
  test('writes a line every ten files', () => {
    expect(linesOf(35, 35)).toStrictEqual([
      'Working... 10 of 35 files done.',
      'Working... 20 of 35 files done.',
      'Working... 30 of 35 files done.'
    ]);
  });

  test('writes none for the last file, which the summary follows', () => {
    expect(linesOf(20, 20)).toStrictEqual(['Working... 10 of 20 files done.']);
  });

  test('writes none for a run of fewer than ten files', () => {
    expect(linesOf(9, 9)).toStrictEqual([]);
  });
});
