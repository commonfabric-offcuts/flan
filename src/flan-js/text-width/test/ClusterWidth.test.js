import { ClusterWidth } from '#p/ClusterWidth';

describe('of()', () => {
  // The tables are by the rules of "The width of a grapheme cluster" in the
  // skeleton of `String`.

  test.each`
    label                                     | cluster             | width
    ${'NUL'}                                  | ${'\0'}             | ${0}
    ${'a line break'}                         | ${'\r\n'}           | ${0}
    ${'`SUB`'}                                | ${'\x1a'}           | ${1}
    ${'a nonspacing mark'}                    | ${'\u0301'}         | ${0}
    ${'an enclosing mark'}                    | ${'\u20dd'}         | ${0}
    ${'a variation selector'}                 | ${'\ufe0f'}         | ${0}
    ${'a soft hyphen'}                        | ${'\xad'}           | ${0}
    ${'a zero-width joiner'}                  | ${'\u200d'}         | ${0}
    ${'a Hangul filler'}                      | ${'\u3164'}         | ${0}
    ${'an unpaired surrogate'}                | ${'\ud800'}         | ${0}
    ${'a mark on an unpaired surrogate'}      | ${'\ud800\u0301'}   | ${0}
    ${'two Hangul fillers'}                   | ${'\u115f\u1160'}   | ${0}
    ${'a mark which is new in Unicode 18.0'}  | ${'\u1ade'}         | ${0}
  `('gets $width for $label (nothing visible)', ({ cluster, width }) => {
    expect(ClusterWidth.of(cluster)).toBe(width);
  });

  test.each`
    label                                     | cluster                                      | width
    ${'a single emoji'}                       | ${'\u{1f600}'}                               | ${2}
    ${'an emoji presentation'}                | ${'\u2764\ufe0f'}                            | ${2}
    ${'a text presentation'}                  | ${'\u2764'}                                  | ${1}
    ${'a keycap'}                             | ${'1\ufe0f\u20e3'}                           | ${2}
    ${'a keycap with no variation selector'}  | ${'1\u20e3'}                                 | ${2}
    ${'a letter in a keycap'}                 | ${'a\u20e3'}                                 | ${1}
    ${'a digit of emoji presentation'}        | ${'0\ufe0f'}                                 | ${1}
    ${'a flag'}                               | ${'\u{1f1fa}\u{1f1f8}'}                      | ${2}
    ${'a pair which is no flag'}              | ${'\u{1f1fd}\u{1f1fd}'}                      | ${1}
    ${'half of a flag'}                       | ${'\u{1f1fa}'}                               | ${1}
    ${'a modified emoji'}                     | ${'\u{1f44d}\u{1f3fd}'}                      | ${2}
    ${'a joined emoji'}                       | ${'\u{1f468}\u200d\u{1f469}\u200d\u{1f467}'} | ${2}
    ${'a joined one which isn\'t recommended'} | ${'\u2764\u200d\u2764'}                     | ${2}
    ${'a joiner after just one pictograph'}   | ${'\u2764\u200d'}                            | ${1}
    ${'joined ones of any length'}            | ${`\u2764${'\u0301'.repeat(100)}\u200d\u2764`} | ${2}
    ${'a modified one with a selector'}       | ${'\u270c\ufe0f\u{1f3fd}'}                  | ${2}
    ${'a skin tone alone'}                    | ${'\u{1f3fd}'}                               | ${2}
  `('gets $width for $label (emoji)', ({ cluster, width }) => {
    expect(ClusterWidth.of(cluster)).toBe(width);
  });

  test.each`
    label                                     | cluster             | width
    ${'a leading jamo'}                       | ${'\u1100'}         | ${2}
    ${'a vowel jamo'}                         | ${'\u1161'}         | ${1}
    ${'a vowel jamo with a mark'}             | ${'\u1161\u0301'}   | ${1}
    ${'a trailing jamo'}                      | ${'\u11a8'}         | ${1}
    ${'two vowel jamo'}                       | ${'\u1161\u1161'}   | ${2}
    ${'a vowel jamo and a trailing one'}      | ${'\ud7b0\ud7cb'}   | ${2}
    ${'a leading jamo and a vowel jamo'}      | ${'\u1100\u1161'}   | ${2}
    ${'a filler and a vowel jamo'}            | ${'\u115f\u1161'}   | ${2}
    ${'a filler and a trailing jamo'}         | ${'\u1160\u11a8'}   | ${2}
    ${'a syllable'}                           | ${'\ud55c'}         | ${2}
    ${'two Kirat Rai vowel signs'}            | ${'\u{16d63}\u{16d67}'} | ${1}
  `('gets $width for $label (Hangul)', ({ cluster, width }) => {
    expect(ClusterWidth.of(cluster)).toBe(width);
  });

  test.each`
    label                                     | cluster             | width
    ${'a letter'}                             | ${'a'}              | ${1}
    ${'a letter with marks'}                  | ${'e\u0301\u0302'}  | ${1}
    ${'an East Asian wide character'}         | ${'\u6f22'}         | ${2}
    ${'one of plane 2'}                       | ${'\u{20000}'}      | ${2}
    ${'a wide one of text presentation'}      | ${'\u231a\ufe0e'}   | ${2}
    ${'a fullwidth character'}                | ${'\uff21'}         | ${2}
    ${'a halfwidth character'}                | ${'\uff76'}         | ${1}
    ${'one with a voiced sound mark'}         | ${'\uff76\uff9e'}   | ${2}
    ${'an East Asian ambiguous character'}    | ${'\u03b1'}         | ${1}
    ${'a spacing mark after a letter'}        | ${'\u0915\u093f'}   | ${2}
    ${'a spacing mark alone'}                 | ${'\u093f'}         | ${1}
    ${'one on an unpaired surrogate'}         | ${'\ud800\u093f'}   | ${1}
    ${'two spacing marks after a letter'}     | ${'\u0d15\u0d46\u0d3e'} | ${2}
    ${'a letter which attaches'}              | ${'\u0e01\u0e33'}   | ${2}
    ${'a letter which attaches, alone'}       | ${'\u0e33'}         | ${1}
    ${'two letters joined by a virama'}       | ${'\u0915\u094d\u0937'} | ${1}
    ${'a prepended mark'}                     | ${'\u0600'}         | ${1}
    ${'a prepended mark and a digit'}         | ${'\u0600\u0661'}   | ${1}
    ${'one and a wide character'}             | ${'\u0600\u6f22'}   | ${2}
  `('gets $width for $label (any other)', ({ cluster, width }) => {
    expect(ClusterWidth.of(cluster)).toBe(width);
  });
});
