import { TreePair } from '#p/TreePair';

/**
 * Immutable sequences as balanced trees of small pieces, which values share. An
 * instance is the operations on trees of one kind of piece.
 *
 * Everything is made of two operations: {@link #join}, of two trees, and {@link
 * #slice}. Each takes time in proportion to the _depth_ of the tree, that is,
 * to the logarithm of the length, and what it makes shares all but a few pieces
 * with what it was given. So it does not matter how a sequence is taken apart
 * or put together: from either end, in the middle, or from one base again and
 * again. A slice also keeps nothing in memory which it does not show, since it
 * has a copy of its own of any piece which it shows just a part of.
 *
 * A **tree** is either one piece, just as it is, or a {@link TreePair} of two
 * trees. So a short sequence, as most are, is one piece and nothing more. What
 * a piece is, is for the user of the class to say, but that it has a `length`,
 * the number of its items.
 *
 * Two pieces which are next to each other are always too large to be one, by
 * the function `joinedElseNull`. So where the largest piece has `n` items, all
 * are more than half full on average, and a sequence of up to `n` is one piece.
 * What is above the pieces is an AVL tree: the heights of the two parts of a
 * node differ by at most one. The deepest there can be, of 2^32 - 1 items, is
 * under 50, so recursion over a tree takes little stack. (That is of the tree
 * itself. An item may hold another sequence, and so on, without a limit.)
 *
 * It is up to the caller that a sequence is not made longer than it may be.
 */
export class Trees {
  /** @type {(piece: *, after: *) => *} See the constructor. */
  #joinedElseNull;

  /** @type {(piece: *, from: number, to: number) => *} See the constructor. */
  #partOf;

  /** @type {(piece: *) => number} See the constructor. */
  #countOf;

  /**
   * Constructs an instance.
   *
   * @param {{ joinedElseNull: (piece: *, after: *) => *, partOf: (piece: *,
   *   from: number, to: number) => *, countOf: (piece: *) => number }} kind The
   *   operations on the kind of piece: `joinedElseNull` makes one piece of two,
   *   or gives `null` if that would be too large (and where it is, so is what
   *   any longer piece would make in place of either); `partOf` makes a piece
   *   of some items of one, those from one index up to but not including
   *   another; and `countOf` gets the number of a piece's items which count for
   *   {@link #sizeOf}.
   */
  constructor(kind) {
    this.#joinedElseNull = kind.joinedElseNull;
    this.#partOf         = kind.partOf;
    this.#countOf        = kind.countOf;

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Makes a tree of one tree's items and then another's.
   *
   * @param {*} tree The one.
   * @param {*} after The other.
   * @returns {*} The tree, which is one of the two if the other is empty.
   */
  join(tree, after) {
    if (tree.length === 0) {
      return after;
    } else if (after.length === 0) {
      return tree;
    }

    // The two pieces at the join may make one. No other piece can be part of
    // it: each of the two was already too large to be one with the piece on its
    // other side.
    const last  = Trees.#lastOf(tree);
    const first = Trees.#firstOf(after);
    const piece = this.#joinedElseNull(last, first);

    if (piece === null) {
      return this.#link(tree, after);
    } else if (first === after) {
      return this.withPiece(tree, tree.length - 1, piece);
    } else if (last === tree) {
      return this.withPiece(after, 0, piece);
    }

    return this.#link(
      this.withPiece(tree, tree.length - 1, piece),
      this.slice(after, first.length, after.length));
  }

  /**
   * Makes a tree of pieces, no two of which in a row may be such that they
   * could be one.
   *
   * @param {Array<*>} pieces The pieces, at least one, none of them empty.
   * @returns {*} The tree.
   */
  ofPieces(pieces) {
    let trees = pieces;

    while (trees.length > 1) {
      const pairs = [];

      for (let i = 0; i < trees.length; i += 2) {
        pairs.push(((i + 1) < trees.length)
          ? this.#link(trees[i], trees[i + 1])
          : trees[i]);
      }

      trees = pairs;
    }

    return trees[0];
  }

  /**
   * Gets the number of a tree's items which count.
   *
   * @param {*} tree The tree.
   * @returns {number} The number.
   */
  sizeOf(tree) {
    return (tree instanceof TreePair) ? tree.size : this.#countOf(tree);
  }

  /**
   * Makes a tree of some items of one.
   *
   * @param {*} tree The one.
   * @param {number} from The index of the first of them.
   * @param {number} to The index just past the last.
   * @returns {*} The tree, which may be a part of the one given, or all of it.
   */
  slice(tree, from, to) {
    if ((from === 0) && (to === tree.length)) {
      return tree;
    } else if (!(tree instanceof TreePair)) {
      return this.#partOf(tree, from, to);
    }

    const { left, right } = tree;
    const mid             = left.length;

    if (to <= mid) {
      return this.slice(left, from, to);
    } else if (from >= mid) {
      return this.slice(right, from - mid, to - mid);
    }

    const before = this.slice(left, from, mid);
    const after  = this.slice(right, 0, to - mid);

    // Each is cut at its other end, if at all. So unless one is a single piece,
    // the pieces at the join are as they were, and too large to be one.
    return ((before instanceof TreePair) && (after instanceof TreePair))
      ? this.#link(before, after)
      : this.join(before, after);
  }

  /**
   * Makes a tree with a piece in place of the one which holds a given item. The
   * pieces beside it must still be such that it could not be one with either.
   *
   * @param {*} tree The tree.
   * @param {number} index The item's index.
   * @param {*} piece The piece.
   * @returns {*} The tree made.
   */
  withPiece(tree, index, piece) {
    if (!(tree instanceof TreePair)) {
      return piece;
    }

    const { left, right } = tree;
    const mid             = left.length;

    return (index < mid)
      ? this.#pair(this.withPiece(left, index, piece), right)
      : this.#pair(left, this.withPiece(right, index - mid, piece));
  }

  /**
   * Makes a tree of two whose heights differ by at most two, by a rotation if
   * they differ by that much.
   *
   * @param {*} left The first.
   * @param {*} right The one after it.
   * @returns {*} The tree.
   */
  #balanced(left, right) {
    const lean = TreePair.heightOf(left) - TreePair.heightOf(right);

    if (lean > 1) {
      const { left: a, right: b } = left;

      return (TreePair.heightOf(b) > TreePair.heightOf(a))
        ? this.#pair(this.#pair(a, b.left), this.#pair(b.right, right))
        : this.#pair(a, this.#pair(b, right));
    } else if (lean < -1) {
      const { left: b, right: c } = right;

      return (TreePair.heightOf(b) > TreePair.heightOf(c))
        ? this.#pair(this.#pair(left, b.left), this.#pair(b.right, c))
        : this.#pair(this.#pair(left, b), c);
    }

    return this.#pair(left, right);
  }

  /**
   * Makes a tree of two of any heights, whose pieces at the join are too large
   * to be one. It goes down the near side of the taller one to a part which is
   * about as low as the other, joins the two there, and balances each node on
   * the way back up.
   *
   * @param {*} left The first.
   * @param {*} right The one after it.
   * @returns {*} The tree.
   */
  #link(left, right) {
    const lean = TreePair.heightOf(left) - TreePair.heightOf(right);

    if (lean > 1) {
      return this.#balanced(left.left, this.#link(left.right, right));
    } else if (lean < -1) {
      return this.#balanced(this.#link(left, right.left), right.right);
    }

    return this.#pair(left, right);
  }

  /**
   * Makes a node of two trees whose heights differ by at most one.
   *
   * @param {*} left The first.
   * @param {*} right The one after it.
   * @returns {TreePair} The node.
   */
  #pair(left, right) {
    return new TreePair(left, right, this.sizeOf(left) + this.sizeOf(right));
  }

  //
  // Static members
  //

  /**
   * Goes through one tree, from an index on, and another, side by side, up to
   * where either ends or a function finds a difference. It passes over what the
   * two share, if they start together.
   *
   * @param {*} tree The one tree.
   * @param {number} index The index in it to start at.
   * @param {*} other The other.
   * @param {(piece: *, from: number, otherPiece: *, otherFrom: number,
   *   count: number) => number} compare Function which compares some items of a
   *   piece, those from an index on, with as many of a piece of the other, and
   *   gives `0` if there is no difference.
   * @returns {number} What `compare` gave for the first difference, or `0` if
   *   there is none.
   */
  static firstDifference(tree, index, other, compare) {
    const length = Math.min(tree.length - index, other.length);

    for (let at = 0; at < length;) {
      const { piece, start } = Trees.pieceAt(tree, index + at);
      const { piece: otherPiece, start: otherStart } =
        Trees.pieceAt(other, at);

      if ((index === 0) && (piece === otherPiece) && (start === otherStart)) {
        // They share this piece, and maybe more which it is a part of. Pieces
        // end together before one which is shared, so `at` is where it starts.
        at += Trees.sharedAt(tree, other, at);
        continue;
      }

      const from      = (index + at) - start;
      const otherFrom = at - otherStart;
      const count     =
        Math.min(piece.length - from, otherPiece.length - otherFrom);
      const result    = compare(piece, from, otherPiece, otherFrom, count);

      if (result !== 0) {
        return result;
      }

      at += count;
    }

    return 0;
  }

  /**
   * Finds the first place, at or after an index, of a run of items which the
   * caller has.
   *
   * @param {*} tree The tree.
   * @param {number} count How many they are. Where there are none of them, the
   *   place is the index itself.
   * @param {number} from The index, at most the tree's length.
   * @param {(piece: *, from: number) => number} inPiece Function which finds
   *   the first place in a piece, at or after an index in it, where all of them
   *   are, as an index in it, or `-1` if there is none.
   * @param {(piece: *, at: number, index: number) => boolean} isAt Function
   *   which tells whether they are at a place, given as an index in a piece,
   *   for a look at the first of them, and as one in the tree.
   * @returns {number} The index, or `-1` if there is none.
   */
  static locate(tree, count, from, inPiece, isAt) {
    if (count === 0) {
      return from;
    }

    const last = tree.length - count;

    for (let at = from; at <= last;) {
      const { piece, start } = Trees.pieceAt(tree, at);
      const end              = start + piece.length;
      const found            = inPiece(piece, at - start);

      if (found >= 0) {
        return start + found;
      }

      // They may begin in this piece and go on past its end.
      const stop = Math.min(end, last + 1);

      for (let i = Math.max(at, end - count + 1); i < stop; i++) {
        if (isAt(piece, i - start, i)) {
          return i;
        }
      }

      at = end;
    }

    return -1;
  }

  /**
   * Like {@link #locate}, but finds the last place at or before an index.
   *
   * @param {*} tree The tree.
   * @param {number} count How many items there are.
   * @param {number} from The index, at most the tree's length.
   * @param {(piece: *, from: number) => number} inPiece Function which finds
   *   the last place in a piece, at or before an index in it, where all of them
   *   are, as an index in it, or `-1` if there is none.
   * @param {(piece: *, at: number, index: number) => boolean} isAt Function
   *   which tells whether they are at a place, as for `locate`.
   * @returns {number} The index, or `-1` if there is none.
   */
  static locateLast(tree, count, from, inPiece, isAt) {
    if (count === 0) {
      return from;
    }

    for (let at = Math.min(from, tree.length - count); at >= 0;) {
      const { piece, start } = Trees.pieceAt(tree, at);
      const inside           = piece.length - count;

      // They may begin in this piece and go on past its end.
      for (let i = at - start; (i > inside) && (i >= 0); i--) {
        if (isAt(piece, i, start + i)) {
          return start + i;
        }
      }

      const found =
        (inside < 0) ? -1 : inPiece(piece, Math.min(at - start, inside));

      if (found >= 0) {
        return start + found;
      }

      at = start - 1;
    }

    return -1;
  }

  /**
   * Finds the piece which holds an item.
   *
   * @param {*} tree The tree.
   * @param {number} index The item's index. Past the end, what is found is the
   *   last piece.
   * @returns {{ piece: *, start: number }} The piece, and the index in the tree
   *   of its first item.
   */
  static pieceAt(tree, index) {
    let piece = tree;
    let start = 0;

    while (piece instanceof TreePair) {
      const left = piece.left;
      const mid  = start + left.length;

      if (index < mid) {
        piece = left;
      } else {
        start = mid;
        piece = piece.right;
      }
    }

    return { piece, start };
  }

  /**
   * Finds how many items there are, from an index on, which are in one part of
   * two trees, at the same place in each. There may be more of them after
   * those.
   *
   * @param {*} tree The one tree.
   * @param {*} other The other.
   * @param {number} index The index, less than the length of each.
   * @returns {number} The number, or `0` if none are known to be.
   */
  static sharedAt(tree, other, index) {
    let mine   = Trees.#partAtElseNull(tree, index);
    let theirs = Trees.#partAtElseNull(other, index);

    while ((mine !== null) && (theirs !== null)) {
      if (mine === theirs) {
        return mine.length;
      } else if (mine.length >= theirs.length) {
        mine = (mine instanceof TreePair) ? mine.left : null;
      } else {
        theirs = (theirs instanceof TreePair) ? theirs.left : null;
      }
    }

    return 0;
  }

  /**
   * Gets a tree's first piece.
   *
   * @param {*} tree The tree.
   * @returns {*} The piece.
   */
  static #firstOf(tree) {
    let result = tree;

    while (result instanceof TreePair) {
      result = result.left;
    }

    return result;
  }

  /**
   * Gets the largest part of a tree whose first item is at an index.
   *
   * @param {*} tree The tree.
   * @param {number} index The index, less than the tree's length.
   * @returns {*} The part, or `null` if no part starts there.
   */
  static #partAtElseNull(tree, index) {
    let result = tree;
    let at     = index;

    while (at > 0) {
      if (!(result instanceof TreePair)) {
        return null;
      }

      const left = result.left;
      const mid  = left.length;

      if (at < mid) {
        result = left;
      } else {
        at     -= mid;
        result  = result.right;
      }
    }

    return result;
  }

  /**
   * Gets a tree's last piece.
   *
   * @param {*} tree The tree.
   * @returns {*} The piece.
   */
  static #lastOf(tree) {
    let result = tree;

    while (result instanceof TreePair) {
      result = result.right;
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
