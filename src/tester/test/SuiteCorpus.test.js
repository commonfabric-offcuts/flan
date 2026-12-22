import { CaseFile } from 'flan-tester/conformance/CaseFile.js';
import { SuiteCorpus } from 'flan-tester/diff/SuiteCorpus.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Decodes a `values` section for the fixture: its text, trimmed, in angle
 * brackets.
 *
 * @param {string} text The section's text.
 * @returns {Uint8Array} The bytes.
 */
const values = (text) => encoder.encode(`<${text.trim()}>`);

/** The fixture suite: two case files. */
const SUITE = [
  {
    path: 'fval1/types/int/int-round-trips.case.txt',
    text: `
#
# A fixture.
#

value.fval:
1
--

other.fvj1:
fvj1:1
--

data.json:
[1]
--

loose.jsonc:
// x
1
--

read-as-fvj1.txt:
{"a": 1}
--

read-twice.txt: values
"bytes"
--

never-read.txt:
1
--

program.flan:
it + 1
--

as-string.txt:
text
--

$ fvi < value.fval
1
--

$ fvi --read-format=fvj1 'it' < read-as-fvj1.txt
--

$ fvi --read-format=json --read-from=read-twice.txt
--

$ fvi --read-format=fvj1:whole-file < read-twice.txt
--

$ fvi < program.flan
--
exit 1

$ fvi --load-from=program.flan --no-read
--

$ fvi --read-format=string < as-string.txt
--

$ fvi --no-read < never-read.txt
--

$ cat never-read.txt | fvi
--
`
  },
  {
    path: 'json/core/core-conversions.case.txt',
    text: `
same.fval:
1
--

$ fvi < same.fval
--
`
  }
];

/**
 * Gets the items of the fixture suite, as `<source> <format> <text>`.
 *
 * @param {(section: *) => boolean} [skip] Which sections to leave out.
 * @returns {Array<string>} The items.
 */
function itemsOf(skip) {
  const files =
    SUITE.map(({ path, text }) => CaseFile.parse(path, text, values));

  return SuiteCorpus.itemsOf(files, skip).map(
    (item) => `${item.source} ${item.format} ${decoder.decode(item.bytes)}`);
}

describe('itemsOf()', () => {
  test('gets every section that holds values, in the format it is read in', () => {
    const f = 'conformance fval1/types/int/int-round-trips';

    expect(itemsOf()).toStrictEqual([
      `${f}: value.fval fval1 1\n`,
      `${f}: other.fvj1 fvj1 fvj1:1\n`,
      `${f}: data.json json [1]\n`,
      `${f}: loose.jsonc jsonc // x\n1\n`,
      `${f}: read-as-fvj1.txt (read as fvj1) fvj1 {"a": 1}\n`,
      `${f}: read-twice.txt (read as json) json <"bytes">`,
      `${f}: read-twice.txt (read as fvj1) fvj1 <"bytes">`,
      `${f}: program.flan (read as fval1) fval1 it + 1\n`,
      'conformance json/core/core-conversions: same.fval fval1 1\n'
    ]);
  });

  test('gets the files of a case directory as it does file sections', () => {
    const file = CaseFile.parse('json/core/core-1/main.case.txt',
      '$ fvi --read-format=json < b.txt\n--\n', values, [
        { path: 'json/core/core-1/a.fval', text: '1\n' },
        { path: 'json/core/core-1/b.txt',  text: '[2]\n' },
        { path: 'json/core/core-1/c.flan', text: 'it\n' }
      ]);

    expect(SuiteCorpus.itemsOf([file]).map(
      (item) => `${item.source} ${item.format} ${decoder.decode(item.bytes)}`))
      .toStrictEqual([
        'conformance json/core/core-1: a.fval fval1 1\n',
        'conformance json/core/core-1: b.txt (read as json) json [2]\n'
      ]);
  });

  test('leaves out the sections the given function picks', () => {
    const items = itemsOf((section) => section.name.endsWith('.txt'));

    expect(items.some((i) => /\.txt \(read as/.test(i))).toBe(false);
    expect(items.length).toBe(6);
  });
});

describe('programsOf()', () => {
  test('gets the `.flan` files, and the arguments which could be programs', () => {
    const [file] = CaseFile.parseAll([{
      path: 'flan/a/a-programs.case.txt',
      text: `
p.flan:
=> 1
--

v.fval:
1
--

$ flan p.flan
1
--

$ flan --eval '=> 2'
2
--

$ fvi --write-format=compact '[it, "x y"]' < v.fval
[1,"x y"]
--

$ flan - < p.flan
1
--

$ flan --eval 3 | cat
3
--
`
    }], values);

    expect(SuiteCorpus.programsOf([file])
      .map((i) => [i.format, decoder.decode(i.bytes)])).toStrictEqual([
      ['flan', '=> 1\n'], ['flan', '=> 2'], ['flan', '[it, "x y"]']
    ]);
  });
});
