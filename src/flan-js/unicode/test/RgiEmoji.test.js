import { RgiEmoji } from '@this/unicode';

describe('has()', () => {
  test.each`
    label                            | text
    ${'a single character'}          | ${'\u{1f600}'}
    ${'a skin tone alone'}           | ${'\u{1f3fb}'}
    ${'an emoji presentation'}       | ${'\u00a9\ufe0f'}
    ${'a keycap'}                    | ${'#\ufe0f\u20e3'}
    ${'a flag'}                      | ${'\u{1f1ef}\u{1f1f5}'}
    ${'a flag of tags'}              | ${'\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}'}
    ${'a modified emoji'}            | ${'\u{1f44d}\u{1f3fd}'}
    ${'a joined emoji'}              | ${'\u{1f468}\u200d\u{1f469}\u200d\u{1f467}'}
  `('returns `true` given $label', ({ text }) => {
    expect(RgiEmoji.has(text)).toBe(true);
  });

  test.each`
    label                                   | text
    ${'a letter'}                           | ${'a'}
    ${'a digit'}                            | ${'1'}
    ${'an emoji of text presentation'}      | ${'\u00a9'}
    ${'a keycap with no variation selector'} | ${'#\u20e3'}
    ${'half of a flag'}                     | ${'\u{1f1ef}'}
    ${'halves which make no flag'}          | ${'\u{1f1fd}\u{1f1fd}'}
    ${'two emoji'}                          | ${'\u{1f600}\u{1f600}'}
    ${'an unpaired surrogate'}              | ${'\ud83d'}
  `('returns `false` given $label', ({ text }) => {
    expect(RgiEmoji.has(text)).toBe(false);
  });
});
