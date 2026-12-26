import { TreePair } from '#p/TreePair';
import { Trees } from '#p/Trees';

/** The most items in a test's piece. */
const MAX_PIECE = 4;

/** How many items have been copied into new pieces. */
let copied = 0;

/** Trees whose pieces are arrays of numbers, of which the odd ones count. */
const TREES = new Trees({
  joinedElseNull: (piece, after) => {
    if ((piece.length + after.length) > MAX_PIECE) {
      return null;
    }

    copied += piece.length + after.length;
    return [...piece, ...after];
  },
  partOf: (piece, from, to) => {
    copied += to - from;
    return piece.slice(from, to);
  },
  countOf: (piece) => piece.filter((n) => ((n % 2) === 1)).length
});

/**
 * Gets a tree's pieces in order, checking each node on the way.
 *
 * @param {*} tree The tree.
 * @returns {Array<Array<number>>} The pieces.
 */
function piecesOf(tree) {
  if (!(tree instanceof TreePair)) {
    return [tree];
  }

  const { left, right }   = tree;
  const [lHeight, rHeight] = [left, right].map(TreePair.heightOf);

  // Not by `expect()` each time, which would take many seconds.
  if ((Math.abs(lHeight - rHeight) > 1)
      || (TreePair.heightOf(tree) !== (1 + Math.max(lHeight, rHeight)))
      || (tree.length !== (left.length + right.length))
      || (tree.size !== (TREES.sizeOf(left) + TREES.sizeOf(right)))) {
    throw new Error('A node is not as it should be.');
  }

  return [...piecesOf(left), ...piecesOf(right)];
}

/**
 * Checks that a tree is as it should be, and has the given items.
 *
 * @param {*} tree The tree.
 * @param {Array<number>} expected The items.
 */
function check(tree, expected) {
  const pieces = piecesOf(tree);
  const isFull = pieces.every((piece, i) =>
    (piece.length <= MAX_PIECE)
    && ((i === 0) || ((pieces[i - 1].length + piece.length) > MAX_PIECE)));

  if (!isFull || (pieces.flat().join() !== expected.join())
      || (TREES.sizeOf(tree) !== expected.filter((n) => (n % 2)).length)) {
    throw new Error(`Got ${JSON.stringify(pieces)}, not ${expected}.`);
  }
}

/**
 * Makes a function which gives a number less than the one it is given, by
 * chance, but the same ones each time the test is run.
 *
 * @returns {function(number): number} The function.
 */
function chanceMaker() {
  let state = 12345;

  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
}

test('is as an array is after anything', () => {
  const chance  = chanceMaker();
  const all     = [{ tree: [1], items: [1] }];
  let   highest = 0;

  for (let i = 0; i < 20000; i++) {
    const { tree, items } = all[chance(all.length)];
    const from            = chance(items.length);
    const to              = from + 1 + chance(items.length - from);
    let   made;

    switch (chance(5)) {
      case 0: {
        made = { tree: TREES.join(tree, [i]), items: [...items, i] };
        break;
      }

      case 1: {
        made = {
          tree:  TREES.slice(tree, from, to),
          items: items.slice(from, to)
        };
        break;
      }

      case 2: {
        const changed = items.with(from, i);
        const pieces  = piecesOf(tree);
        let   start   = 0;
        let   at      = 0;

        while ((start + pieces[at].length) <= from) {
          start += pieces[at].length;
          at++;
        }

        made = {
          tree:  TREES.withPiece(tree, from,
            changed.slice(start, start + pieces[at].length)),
          items: changed
        };
        break;
      }

      default: {
        const other = all[chance(all.length)];

        if ((items.length + other.items.length) > 1000) {
          continue;
        }

        made = {
          tree:  TREES.join(tree, other.tree),
          items: [...items, ...other.items]
        };
        break;
      }
    }

    check(made.tree, made.items);
    highest = Math.max(highest, TreePair.heightOf(made.tree));

    const place = chance(200);

    if (place < all.length) {
      all[place] = made;
    } else {
      all.push(made);
    }
  }

  expect(highest).toBeGreaterThanOrEqual(8);
});

test('joins trees of any two heights', () => {
  // Each is made a piece at a time, from one side or the other, and so leans.
  const all = [];

  for (const atEnd of [true, false]) {
    let tree  = [];
    let items = [];

    for (let i = 0; i < 70; i++) {
      const piece = [i * 4, (i * 4) + 1, (i * 4) + 2];

      all.push({ tree, items });
      tree  = atEnd ? TREES.join(tree, piece) : TREES.join(piece, tree);
      items = atEnd ? [...items, ...piece] : [...piece, ...items];
    }
  }

  for (const a of all) {
    check(a.tree, a.items);

    for (const b of all) {
      check(TREES.join(a.tree, b.tree), [...a.items, ...b.items]);
    }
  }
});

test('makes a tree of any number of pieces', () => {
  for (let count = 1; count < 100; count++) {
    const pieces = Array.from({ length: count }, (_unused, i) => [i, i, i]);

    check(TREES.ofPieces(pieces), pieces.flat());
  }
});

test('copies no more than a few pieces, and shares the rest', () => {
  const pieces =
    Array.from({ length: 5000 }, (_unused, i) => [i, i + 1, i + 2]);
  const tree   = TREES.ofPieces(pieces);
  const before = new Set(pieces);

  for (const make of [
    () => TREES.join(tree, [1]),
    () => TREES.join([1], tree),
    () => TREES.join(tree, tree),
    () => TREES.slice(tree, 1, tree.length),
    () => TREES.slice(tree, 0, tree.length - 1),
    () => TREES.slice(tree, 5000, 10001),
    () => TREES.join(TREES.slice(tree, 7001, tree.length),
      TREES.slice(tree, 0, 7001)),
    () => TREES.withPiece(tree, 7001, [1, 2, 3])
  ]) {
    copied = 0;

    const made = piecesOf(make());

    expect(copied).toBeLessThanOrEqual(8 * MAX_PIECE);
    expect(made.filter((piece) => !before.has(piece)).length)
      .toBeLessThanOrEqual(4);
  }
});

test('finds what two trees share', () => {
  const pieces =
    Array.from({ length: 1000 }, (_unused, i) => [i, i + 1, i + 2]);
  const tree   = TREES.ofPieces(pieces);

  for (const [other, expected] of [
    [tree, 3000],
    [TREES.withPiece(tree, 1500, [1, 2, 3]), 2997],
    [TREES.join(tree, [1, 2]), 3000],
    [TREES.join(tree, [1]), 2997],
    [TREES.slice(tree, 0, 1500), 1500],
    [TREES.slice(tree, 0, 1501), 1497],
    [TREES.join(tree, tree), 3000],
    // Nothing is at the same place.
    [TREES.join([1, 2, 3, 4], tree), 0],
    [TREES.ofPieces(pieces.map((piece) => [...piece])), 0]
  ]) {
    const length = Math.min(tree.length, other.length);
    let   shared = 0;
    let   looks  = 0;

    for (let at = 0; at < length; looks++) {
      const count = Trees.sharedAt(tree, other, at);

      expect(Trees.sharedAt(other, tree, at)).toBe(count);
      shared += count;
      at     += Math.max(count, 1);
    }

    expect(shared).toBe(expected);

    if (expected !== 0) {
      expect(looks).toBeLessThan(40);
    }
  }
});

test('finds nothing shared from the middle of a piece on', () => {
  const tree = TREES.ofPieces([[1, 2, 3], [4, 5, 6], [7, 8, 9]]);

  expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((at) =>
    Trees.sharedAt(tree, tree, at))).toStrictEqual([9, 0, 0, 3, 0, 0, 3, 0, 0]);
});

test('gives what it was given where there is nothing to make', () => {
  const tree = TREES.ofPieces([[1, 2, 3], [4, 5, 6], [7, 8, 9]]);

  expect(TREES.join(tree, [])).toBe(tree);
  expect(TREES.join([], tree)).toBe(tree);
  expect(TREES.slice(tree, 0, 9)).toBe(tree);
});

describe('what goes through trees by their pieces', () => {
  /** The most items in a sequence which is looked through. */
  const MAX_LENGTH = 6;

  /**
   * Makes every sequence of zeros and ones of a length.
   *
   * @param {number} length The length.
   * @returns {Array<Array<number>>} The sequences.
   */
  const sequencesOf = (length) =>
    Array.from({ length: 2 ** length }, (_unused, bits) =>
      Array.from({ length }, (_bit_unused, i) => (bits >> i) & 1));

  /**
   * Makes a tree of a sequence for every way to cut it into pieces.
   *
   * @param {Array<number>} items The sequence.
   * @returns {Array<*>} The trees.
   */
  const treesOf = (items) => {
    const count = 2 ** Math.max(items.length - 1, 0);

    return Array.from({ length: count }, (_unused, cuts) => {
      /** @type {Array<Array<number>>} */
      const pieces = [[]];

      items.forEach((item, i) => {
        if ((i > 0) && ((cuts >> (i - 1)) & 1)) {
          pieces.push([]);
        }

        pieces.at(-1)?.push(item);
      });

      return TREES.ofPieces(pieces);
    });
  };

  /**
   * Indicates whether a sequence is in another at an index.
   *
   * @param {Array<number>} items The other.
   * @param {Array<number>} wanted The sequence.
   * @param {number} at The index.
   * @returns {boolean} `true` iff so.
   */
  const isIn = (items, wanted, at) => (at >= 0)
    && ((at + wanted.length) <= items.length)
    && wanted.every((item, i) => item === items[at + i]);

  const compare = (piece, from, other, otherFrom, count) => {
    for (let i = 0; i < count; i++) {
      if (piece[from + i] !== other[otherFrom + i]) {
        return piece[from + i] - other[otherFrom + i];
      }
    }

    return 0;
  };

  test('finds the piece which holds each item', () => {
    for (const items of sequencesOf(MAX_LENGTH).slice(0, 3)) {
      for (const tree of treesOf(items)) {
        const pieces = piecesOf(tree);
        const found  = items.map((_unused, i) => Trees.pieceAt(tree, i));
        const wanted = pieces.flatMap((piece, i) => piece.map(() => ({
          piece, start: pieces.slice(0, i).flat().length
        })));

        expect(found).toStrictEqual(wanted);
        expect(Trees.pieceAt(tree, items.length)).toStrictEqual(wanted.at(-1));
      }
    }
  });

  test('finds every sequence in every small tree, from every place', () => {
    const wantedOnes = [0, 1, 2, 3, 4].flatMap(sequencesOf);
    let   wrong      = 0;

    for (const length of [0, 1, 2, MAX_LENGTH]) {
      for (const items of sequencesOf(length)) {
        for (const tree of treesOf(items)) {
          for (const wanted of wantedOnes) {
            const places =
              items.concat(0).map((_unused, i) => isIn(items, wanted, i));

            const inPiece = (piece, from) =>
              piece.findIndex((_unused, i) =>
                (i >= from) && isIn(piece, wanted, i));
            const inPieceLast = (piece, from) => {
              // It is told of no place which leaves no room for all of them.
              wrong += ((from + wanted.length) > piece.length) ? 1 : 0;

              return piece.findLastIndex((_unused, i) =>
                (i <= from) && isIn(piece, wanted, i));
            };
            const isAt = (piece, at, index) =>
              (piece[at] === items[index]) && isIn(items, wanted, index);

            for (let from = 0; from <= length; from++) {
              const first = places.indexOf(true, from);
              const last  = places.lastIndexOf(true, from);

              // Not by `expect()` each time, as above.
              if ((Trees.locate(tree, wanted.length, from, inPiece, isAt)
                    !== first)
                  || (Trees.locateLast(
                    tree, wanted.length, from, inPieceLast, isAt) !== last)) {
                wrong++;
              }
            }
          }
        }
      }
    }

    expect(wrong).toBe(0);
  });

  test('finds how every two small trees differ, from every place', () => {
    const others = [0, 1, 3].flatMap(sequencesOf).flatMap((items) =>
      treesOf(items).map((tree) => ({ tree, items })));
    let   wrong  = 0;

    for (const items of sequencesOf(5)) {
      for (const tree of treesOf(items)) {
        for (const other of others) {
          for (let from = 0; from <= items.length; from++) {
            const count = Math.min(items.length - from, other.items.length);
            const got   =
              Trees.firstDifference(tree, from, other.tree, compare);

            if (got !== compare(items, from, other.items, 0, count)) {
              wrong++;
            }
          }
        }
      }
    }

    expect(wrong).toBe(0);
  });

  test('passes over what two trees share', () => {
    const pieces  =
      Array.from({ length: 1000 }, (_unused, i) => [i, i + 1, i + 2]);
    const tree    = TREES.ofPieces(pieces);
    const changed = TREES.withPiece(tree, 1500, [500, 501, 0]);
    let   count   = 0;

    const counting = (...args) => {
      count++;
      return compare(...args);
    };

    expect(Trees.firstDifference(tree, 0, changed, counting)).toBe(502);
    expect(count).toBe(1);
    expect(Trees.firstDifference(tree, 0, tree, counting)).toBe(0);
    expect(count).toBe(1);
  });
});
