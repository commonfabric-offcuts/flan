import { FlanText } from '@this/text-syntax';

import { PointRun } from '#p/PointRun';
import { TextPiece } from '#p/TextPiece';

/** The code points of the texts here, among them the halves of a pair. */
const POINTS = [0x61, 0xd83d, 0xde00, 0xffff, 0x1f600];

/**
 * Makes every sequence of some of the points, up to a length.
 *
 * @param {number} length The length.
 * @returns {Array<Array<number>>} The sequences.
 */
const sequencesTo = (length) => (length === 0)
  ? [[]]
  : [[], ...sequencesTo(length - 1).flatMap((s) =>
    POINTS.map((p) => [p, ...s]))];

/**
 * Gets the text of code points.
 *
 * @param {Array<number>} points The code points.
 * @returns {string} The text.
 */
const textOf = (points) => FlanText.ofPoints(Uint32Array.from(points));

test('knows how long the text of a tree is, and what it is no longer than', () => {
  for (const points of sequencesTo(4)) {
    const text  = textOf(points);
    const count = 2 ** Math.max(points.length - 1, 0);

    // Cut into pieces in every way.
    for (let cuts = 0; cuts < count; cuts++) {
      /** @type {Array<Array<number>>} */
      const parts = [[]];

      points.forEach((point, i) => {
        if ((i > 0) && ((cuts >> (i - 1)) & 1)) {
          parts.push([]);
        }

        parts.at(-1)?.push(point);
      });

      const tree   = TextPiece.TREES.ofPieces(
        parts.map((part) => TextPiece.treeOf(textOf(part))));
      const bound  = TextPiece.textLengthBound(tree);
      const isBare = !points.includes(0xde00);

      expect(TextPiece.textOf(tree)).toBe(text);
      expect(TextPiece.textLengthOf(tree)).toBe(text.length);
      expect(isBare ? (bound === text.length) : (bound >= text.length))
        .toBe(true);
    }
  }
});

test('makes a part of a run, with a count of its own', () => {
  const points = Array.from({ length: 100 }, (_unused, i) => POINTS[i % 5]);
  const run    = TextPiece.treeOf(textOf(points));
  let   shared = 0;

  for (let from = 0; from < 100; from++) {
    for (let to = from + 1; to <= 100; to++) {
      const part  = TextPiece.TREES.slice(run, from, to);
      const wide  = points.slice(from, to).filter((p) =>
        ((p === 0xde00) || (p === 0x1f600))).length;

      expect(TextPiece.textOf(part)).toBe(textOf(points.slice(from, to)));
      expect(TextPiece.TREES.sizeOf(part)).toBe(wide);

      if (part instanceof PointRun) {
        const isShared = (part.points.buffer === run.points.buffer);

        expect(isShared).toBe((to - from) >= 50);
        shared += isShared ? 1 : 0;
      }
    }
  }

  expect(shared).toBeGreaterThan(1000);
});

test('joins what comes to a run of up to 1,024, with a count of its own', () => {
  const emoji = '\u{1f600}';

  for (const [one, other] of [
    [emoji.repeat(3), emoji.repeat(1021)], [emoji.repeat(1000), 'a'.repeat(24)],
    ['a'.repeat(1000), emoji.repeat(24)], [emoji, '\ude00'.repeat(1023)]
  ]) {
    const [first, second] = [one, other].map(TextPiece.treeOf);
    const joined          = TextPiece.TREES.join(first, second);
    const longer          = TextPiece.TREES.join(joined, second);

    expect(joined).toBeInstanceOf(PointRun);
    expect(joined.length).toBe(1024);
    expect(TextPiece.TREES.sizeOf(joined)).toBe(
      TextPiece.TREES.sizeOf(first) + TextPiece.TREES.sizeOf(second));
    expect(TextPiece.textOf(joined)).toBe(one + other);
    expect(longer.left).toBe(joined);
  }
});

test('holds a copy with no surrogate in it as a JS string', () => {
  const run = TextPiece.treeOf(`${'a'.repeat(100)}\u{1f600}`);

  expect(run).toBeInstanceOf(PointRun);
  expect(TextPiece.TREES.slice(run, 10, 40)).toBe('a'.repeat(30));
});

test('takes apart only the parts of a long text which have a surrogate', () => {
  // The pair is across the end of the first part.
  const text = `${'a'.repeat(65535)}\u{1f600}${'b'.repeat(200000)}`;
  const tree = TextPiece.treeOf(text);

  expect(tree.left).toBeInstanceOf(PointRun);
  expect(tree.left.length).toBe(65536);
  expect(tree.right).toBe('b'.repeat(200000));
  expect(TextPiece.textOf(tree) === text).toBe(true);
});

test('takes any part of a JS string', () => {
  const text = Array.from({ length: 3000 }, (_unused, i) =>
    '\u{732b}abcdefg'[i % 8]).join('');

  for (const [from, to] of [
    [0, 1], [2999, 3000], [7, 1031], [7, 1030], [7, 1032], [1500, 3000],
    [1501, 3000], [1, 3000], [5, 5]
  ]) {
    expect(TextPiece.TREES.slice(text, from, to)).toBe(text.slice(from, to));
  }
});

test('compares parts of two JS strings', () => {
  const text = 'abcdefgh'.repeat(20);

  /** @type {Array<[string, number]>} */
  const cases = [
    [text, 0], [`${text.slice(0, 159)}i`, -1], [`${text.slice(0, 159)}g`, 1],
    [`b${text.slice(1)}`, 0], [`${text.slice(0, 5)}\u{732b}`, 0x66 - 0x732b]
  ];

  for (const [other, expected] of cases) {
    expect(TextPiece.compare(text, 1, other, 1, other.length - 1))
      .toBe(expected);
  }
});
