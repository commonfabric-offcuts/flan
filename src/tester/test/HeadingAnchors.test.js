import { HeadingAnchors } from 'flan-tester/lint/HeadingAnchors.js';

describe('slugOf()', () => {
  test.each`
    text                         | expected
    ${'Reading strings'}         | ${'reading-strings'}
    ${'The --tty option'}        | ${'the---tty-option'}
    ${'x <=> y, and the like'}   | ${'x--y-and-the-like'}
    ${'Quoted *stars* and _x_'}  | ${'quoted-stars-and-_x_'}
    ${'À la 漢字'}               | ${'à-la-漢字'}
  `('is `$expected` for `$text`', ({ text, expected }) => {
    expect(HeadingAnchors.slugOf(text)).toBe(expected);
  });
});

describe('add()', () => {
  test('numbers each repeat', () => {
    const anchors = new HeadingAnchors();

    expect(['F', 'f()', 'G', '.f'].map((text) => anchors.add(text)))
      .toStrictEqual(['f', 'f-1', 'g', 'f-2']);
  });

  // The expected anchors are those which `github-slugger` 2.0.0 makes.
  test.each`
    texts                              | expected
    ${['x', 'x', 'x-1']}               | ${['x', 'x-1', 'x-1-1']}
    ${['x', 'x-1', 'x']}               | ${['x', 'x-1', 'x-2']}
    ${['x-1', 'x', 'x', 'x']}          | ${['x-1', 'x', 'x-2', 'x-3']}
    ${['x', 'x', 'x-1', 'x-1', 'x']}   | ${['x', 'x-1', 'x-1-1', 'x-1-2', 'x-2']}
    ${['x-1-1', 'x', 'x', 'x-1']}      | ${['x-1-1', 'x', 'x-1', 'x-1-2']}
    ${['', '?', '-1', '-1']}           | ${['', '-1', '-1-1', '-1-2']}
  `('gives $expected for $texts', ({ texts, expected }) => {
    const anchors = new HeadingAnchors();

    expect(texts.map((text) => anchors.add(text))).toStrictEqual(expected);
  });
});
