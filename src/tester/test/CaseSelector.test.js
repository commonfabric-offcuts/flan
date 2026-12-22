import { CaseSelector } from 'flan-tester/conformance/CaseSelector.js';

describe('CaseSelector', () => {
  const sampleFiles = [
    {
      path:     'flan/functions/functions-results.case.txt',
      commands: [{ line: 5 }, { line: 12 }, { line: 20 }]
    },
    {
      path:     'flan/while/while-results.case.txt',
      commands: [{ line: 3 }]
    }
  ];

  /**
   * Parses selector text and asserts it succeeds.
   *
   * @param {string} text Selector file text.
   * @param {{ requireReason?: boolean }} [options] Parse options.
   * @returns {CaseSelector} Parsed selector.
   */
  function parseOk(text, options) {
    const { selector, error } = CaseSelector.parse(text, options);

    expect(error).toBeNull();
    if (selector === null) {
      throw new Error('Expected CaseSelector instance.');
    }
    return selector;
  }

  test('parses whole-file and per-command entries and validates them', () => {
    const text = [
      '# Whole file and single command',
      '',
      'flan/while/while-results.case.txt',
      'flan/functions/functions-results.case.txt:12 # optional comment',
      ''
    ].join('\n');

    const selector = parseOk(text);

    expect(selector.validateAgainst(sampleFiles, '--only-file')).toBeNull();
    expect(selector.matchesFile('flan/while/while-results.case.txt')).toBe(true);
    expect(selector.matchesCommand('flan/while/while-results.case.txt', 3)).toBe(true);
    expect(selector.matchesCommand('flan/functions/functions-results.case.txt', 5)).toBe(false);
    expect(selector.matchesCommand('flan/functions/functions-results.case.txt', 12)).toBe(true);
    expect(selector.matchesCommand('flan/functions/functions-results.case.txt', 20)).toBe(false);
  });

  test('requires reasons when requireReason is true and returns matching reason', () => {
    const missing = CaseSelector.parse(
      'flan/while/while-results.case.txt:3\n',
      { requireReason: true });

    expect(missing.selector).toBeNull();
    expect(missing.error).toMatch(/expected `# <reason>`/);

    const ok = parseOk([
      'flan/while/while-results.case.txt # loops not implemented yet',
      'flan/functions/functions-results.case.txt:20 # needs classes'
    ].join('\n'), { requireReason: true });

    expect(ok.validateAgainst(sampleFiles, '--xfail-file')).toBeNull();
    expect(ok.reasonFor('flan/while/while-results.case.txt', 3))
      .toBe('loops not implemented yet');
    expect(ok.reasonFor('flan/functions/functions-results.case.txt', 20))
      .toBe('needs classes');
    expect(ok.reasonFor('flan/functions/functions-results.case.txt', 12))
      .toBeNull();
  });

  test('rejects unknown file paths and unknown command line numbers', () => {
    const badFile = parseOk('flan/missing/missing-one.case.txt\n');

    expect(badFile.validateAgainst(sampleFiles, '--only-file'))
      .toMatch(/Unknown conformance case/);

    const badLine = parseOk(
      'flan/functions/functions-results.case.txt:99\n');

    expect(badLine.validateAgainst(sampleFiles, '--only-file'))
      .toMatch(/Unknown conformance command line/);
  });
});

describe('parse(), with `withoutReason`', () => {
  test('leaves out the entries with that reason alone', () => {
    const { selector } = CaseSelector.parse(
      'a.case.txt:1 # needs x\na.case.txt:2 # needs y\nb.case.txt # needs x\n',
      { requireReason: true, withoutReason: 'needs x' });

    expect(selector?.matchesCommand('a.case.txt', 1)).toBe(false);
    expect(selector?.reasonFor('a.case.txt', 2)).toBe('needs y');
    expect(selector?.matchesFile('b.case.txt')).toBe(false);
  });
});
