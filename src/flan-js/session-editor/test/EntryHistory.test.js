import { EntryHistory } from '#x/EntryHistory';

/**
 * Makes a history and adds entries to it.
 *
 * @param {Array<string>} entries The entries, in the order they are added.
 * @returns {ReadonlyArray<string>} What it keeps, the latest first.
 */
function kept(entries) {
  const history = new EntryHistory();

  for (const entry of entries) {
    history.add(entry);
  }

  return history.entries;
}

describe('EntryHistory', () => {
  test('keeps entries as typed, the latest first', () => {
    expect(kept(['1', ' 2 ', '3\n4'])).toEqual(['3\n4', ' 2 ', '1']);
  });

  test('keeps no blank entry', () => {
    expect(kept(['1', '', '  ', '\t\n\u{3000}\u{feff}', '\u{85}']))
      .toEqual(['\u{85}', '1']);
  });

  test('keeps one of the same entry in a row, and each of those apart', () => {
    expect(kept(['1', '2', '2', '  ', '2', '1'])).toEqual(['1', '2', '1']);
  });

  test('keeps the latest `MAX_COUNT` entries', () => {
    const entries = Array.from({ length: 1002 }, (_unused, i) => `${i}`);

    expect(EntryHistory.MAX_COUNT).toBe(1000);
    expect(kept(entries)).toEqual(entries.slice(2).reverse());
  });

  test('keeps the latest entries of up to `MAX_BYTES`, counted in UTF-8', () => {
    // Two bytes to a character.
    const half = 'é'.repeat(EntryHistory.MAX_BYTES / 4);

    expect(EntryHistory.MAX_BYTES).toBe(1_048_576);
    expect(kept([half, `a${half.slice(1)}b`])).toHaveLength(2);
    expect(kept(['1', half, `a${half.slice(1)}bc`]))
      .toEqual([`a${half.slice(1)}bc`]);
  });

  test('keeps no entry over `MAX_BYTES`, and drops none for it', () => {
    const most = 'x'.repeat(EntryHistory.MAX_BYTES);

    expect(kept(['1', '2', `${most}x`])).toEqual(['2', '1']);
    expect(kept(['1', '2', most])).toEqual([most]);
  });
});
