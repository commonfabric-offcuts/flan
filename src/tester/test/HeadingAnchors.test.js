import { HeadingAnchors } from 'flan-tester/lint/HeadingAnchors.js';

describe('slugOf()', () => {
  test.each`
    text                         | expected
    ${'Reading strings'}         | ${'reading-strings'}
    ${'The --tty option'}        | ${'the---tty-option'}
    ${'x <=> y, and the like'}   | ${'x--y-and-the-like'}
    ${'Quoted *stars* and _x_'}  | ${'quoted-stars-and-_x_'}
    ${' À la 漢字 '}             | ${'à-la-漢字'}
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
});
