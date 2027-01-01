import { PartialLine } from '#x/PartialLine';

/**
 * Notes writes, and gets what ending the line then writes.
 *
 * @param {Array<[string, boolean, string|Uint8Array]>} notes The writes, each
 *   the name of its output, whether that is a terminal, and what was written.
 * @returns {Array<string>} What was written, as `<name>: <text>`.
 */
function endedAfter(notes) {
  const partialLine = new PartialLine();
  const written     = [];

  for (const [name, isTTY, data] of notes) {
    partialLine.note(isTTY, data, (text) => written.push(`${name}: ${text}`));
  }

  partialLine.end();

  return written;
}

describe('end()', () => {
  test.each([
    ['nothing written',         [],                                           []],
    ['a whole line',            [['out', true, 'a\n']],                       []],
    ['part of a line',          [['out', true, 'a']],                         ['out: \n']],
    ['part, then its end',      [['out', true, 'a'], ['out', true, 'b\n']],   []],
    ['part, then nothing',      [['out', true, 'a'], ['err', true, '']],      ['out: \n']],
    ['part on another output',  [['out', true, 'a'], ['err', true, 'b']],     ['err: \n']],
    ['a line on another',       [['out', true, 'a'], ['err', true, 'b\n']],   []],
    ['part, not to a terminal', [['out', false, 'a']],                        []],
    ['part, then to a file',    [['out', true, 'a'], ['file', false, 'b\n']], ['out: \n']],
    ['bytes',                   [['out', true, new Uint8Array([0x41])]],      ['out: \n']],
    ['bytes which end a line',  [['out', true, new Uint8Array([0x0a])]],      []]
  ])('ends the line which is left, after %s', (label_unused, notes, expected) => {
    expect(endedAfter(/** @type {*} */ (notes))).toStrictEqual(expected);
  });

  test('ends a line once', () => {
    const partialLine = new PartialLine();
    const written     = [];

    partialLine.note(true, 'a', (text) => written.push(text));
    partialLine.end();
    partialLine.end();

    expect(written).toStrictEqual(['\n']);
  });

  test('ends a line again if the write which was to end it failed', () => {
    const partialLine = new PartialLine();
    const written     = [];
    let   fails       = true;

    partialLine.note(true, 'a', (text) => {
      if (fails) {
        throw new Error('EIO');
      }

      written.push(text);
    });

    expect(() => partialLine.end()).toThrow('EIO');
    fails = false;
    partialLine.end();
    partialLine.end();

    expect(written).toStrictEqual(['\n']);
  });
});
