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

  test('parses whole-file and per-command entries and validates them', () => {
    const text = [
      '# Whole file and single command',
      '',
      'flan/while/while-results.case.txt',
      'flan/functions/functions-results.case.txt:12 # optional comment',
      ''
    ].join('\n');

    const { selector, error } = CaseSelector.parse(text);

    expect(error).toBeNull();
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

    const ok = CaseSelector.parse([
      'flan/while/while-results.case.txt # loops not implemented yet',
      'flan/functions/functions-results.case.txt:20 # needs classes'
    ].join('\n'), { requireReason: true });

    expect(ok.error).toBeNull();
    expect(ok.selector.validateAgainst(sampleFiles, '--xfail-file')).toBeNull();
    expect(ok.selector.reasonFor('flan/while/while-results.case.txt', 3))
      .toBe('loops not implemented yet');
    expect(ok.selector.reasonFor('flan/functions/functions-results.case.txt', 20))
      .toBe('needs classes');
    expect(ok.selector.reasonFor('flan/functions/functions-results.case.txt', 12))
      .toBeNull();
  });

  test('rejects unknown file paths and unknown command line numbers', () => {
    const badFile = CaseSelector.parse('flan/missing/missing-one.case.txt\n');

    expect(badFile.selector.validateAgainst(sampleFiles, '--only-file'))
      .toMatch(/Unknown conformance case/);

    const badLine = CaseSelector.parse(
      'flan/functions/functions-results.case.txt:99\n');

    expect(badLine.selector.validateAgainst(sampleFiles, '--only-file'))
      .toMatch(/Unknown conformance command line/);
  });
});
