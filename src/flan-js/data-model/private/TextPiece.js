import { FlanText, TextBuilder } from '@this/text-syntax';

import { PointRun } from '#p/PointRun';
import { SliceSharing } from '#p/SliceSharing';
import { Trees } from '#p/Trees';

/**
 * @typedef {{ text: string, tree: *, first: number }} WantedText Some code
 *   points to look for: their text, their tree, and the first of them.
 */

/**
 * The operations on the pieces of a string whose code points are held as a tree
 * (see `Trees`). A piece is one of two things:
 *
 * * A JS string with no surrogate in it, however long, so that each code unit
 *   is a code point.
 * * A {@link PointRun}, for a part of the string which has a surrogate in it,
 *   be it half of a pair or not. (One which is a view of a longer one may have
 *   none in what it shows.)
 *
 * Two JS strings which come together always make one, which an engine does with
 * no copy of either. So a string with no surrogate is one JS string, and one
 * with a few is long JS strings with short runs between them.
 *
 * The items which count for `Trees.sizeOf()` are those of `PointRun.extra`. So
 * the length of a tree's text, or a bound on it, can be found from the tree,
 * without making the text.
 */
export class TextPiece {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {number} The length of the parts, in code units, in which a text with
   * a surrogate in it is taken apart. Those with none stay as they are.
   */
  static #CHUNK_LENGTH = 65536;

  /** @type {number} The most code points of a run made of two pieces. */
  static #MAX_JOINED = 1024;

  /** @type {RegExp} Matcher for anything but `U+FFFF`. */
  static #NOT_MARK = /[^\uffff]/;

  /** @type {RegExp} Matcher for a surrogate, be it half of a pair or not. */
  static #SURROGATE_REGEX = /[\ud800-\udfff]/;

  /** @type {Trees} The operations on trees of these pieces. */
  static TREES = new Trees({
    joinedElseNull: (piece, after) => TextPiece.#joinedElseNull(piece, after),
    partOf:         (piece, from, to) => TextPiece.#partOf(piece, from, to),
    countOf:        (piece) => (typeof piece === 'string') ? 0 : piece.extra
  });

  /**
   * Gets a code point, as a number.
   *
   * @param {string|PointRun} piece The piece.
   * @param {number} index The index in it.
   * @returns {number} The code point.
   */
  static codeAt(piece, index) {
    return (typeof piece === 'string')
      ? piece.charCodeAt(index)
      : piece.points[index];
  }

  /**
   * Compares some code points of a piece with as many of another, as
   * `Trees.firstDifference()` has it.
   *
   * @param {string|PointRun} piece The one piece.
   * @param {number} from The index in it of the first.
   * @param {string|PointRun} other The other.
   * @param {number} otherFrom The index in it of the first.
   * @param {number} count How many to compare.
   * @returns {number} The difference of the first two which differ, or `0`.
   */
  static compare(piece, from, other, otherFrom, count) {
    if ((piece instanceof PointRun) && (other instanceof PointRun)) {
      const points      = piece.points;
      const otherPoints = other.points;

      for (let i = 0; i < count; i++) {
        const difference = points[from + i] - otherPoints[otherFrom + i];

        if (difference !== 0) {
          return difference;
        }
      }

      return 0;
    }

    if ((typeof piece === 'string') && (typeof other === 'string')
        && piece.startsWith(other.slice(otherFrom, otherFrom + count), from)) {
      return 0;
    }

    for (let i = 0; i < count; i++) {
      const difference = TextPiece.codeAt(piece, from + i)
        - TextPiece.codeAt(other, otherFrom + i);

      if (difference !== 0) {
        return difference;
      }
    }

    return 0;
  }

  /**
   * Indicates whether a text has a surrogate in it.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff so.
   */
  static hasSurrogate(text) {
    return TextPiece.#SURROGATE_REGEX.test(text);
  }

  /**
   * Finds the first place where some code points are, all of them in one piece.
   *
   * @param {string|PointRun} piece The piece.
   * @param {WantedText} wanted What to look for.
   * @param {number} from The index in the piece to start at.
   * @returns {number} The index in the piece, or `-1` if there is none.
   */
  static indexOf(piece, wanted, from) {
    if (typeof piece === 'string') {
      // This piece has no surrogate, so if what is wanted has one, we find
      // none.
      return piece.indexOf(wanted.text, from);
    }

    const { tree, first } = wanted;
    const { points }      = piece;
    const last            = points.length - tree.length;

    for (let at = points.indexOf(first, from); (at >= 0) && (at <= last);
      at = points.indexOf(first, at + 1)) {
      if (TextPiece.#isAt(piece, at, tree)) {
        return at;
      }
    }

    return -1;
  }

  /**
   * Finds the last place where some code points are, all of them in one piece.
   *
   * @param {string|PointRun} piece The piece.
   * @param {WantedText} wanted What to look for.
   * @param {number} from The index in the piece to start at, which leaves room
   *   for all of them.
   * @returns {number} The index in the piece, or `-1` if there is none.
   */
  static lastIndexOf(piece, wanted, from) {
    if (typeof piece === 'string') {
      return piece.lastIndexOf(wanted.text, from);
    }

    const { tree, first } = wanted;

    // A negative index would be taken as one from the end.
    for (let at = piece.points.lastIndexOf(first, from); at >= 0;
      at = (at === 0) ? -1 : piece.points.lastIndexOf(first, at - 1)) {
      if (TextPiece.#isAt(piece, at, tree)) {
        return at;
      }
    }

    return -1;
  }

  /**
   * Gets a code point, as a text.
   *
   * @param {string|PointRun} piece The piece.
   * @param {number} index The index in it.
   * @returns {string} The text.
   */
  static pointAt(piece, index) {
    return (typeof piece === 'string')
      ? piece[index]
      : String.fromCodePoint(piece.points[index]);
  }

  /**
   * Counts the code units of the text of a tree of pieces, in the form which
   * `FlanText` defines, without making it. It goes through all of the tree; a
   * caller which needs only whether the count is within some bound tries
   * {@link #textLengthBound} first.
   *
   * @param {*} tree The tree.
   * @returns {number} The count.
   */
  static textLengthOf(tree) {
    if (typeof tree === 'string') {
      return tree.length;
    }

    let result = 0;

    // Whether what is so far ends with a lead surrogate, or one and then
    // `U+FFFF`s, so that a trail surrogate next has a mark before it.
    let isOpen = false;

    for (let at = 0; at < tree.length;) {
      const { piece } = Trees.pieceAt(tree, at);

      result += piece.length;
      at     += piece.length;

      if (typeof piece === 'string') {
        isOpen &&= !TextPiece.#NOT_MARK.test(piece);
        continue;
      }

      for (const point of piece.points) {
        if ((point > 0xffff) || (isOpen && ((point & ~0x3ff) === 0xdc00))) {
          result++;
        }

        isOpen = ((point & ~0x3ff) === 0xd800)
          || (isOpen && (point === 0xffff));
      }
    }

    return result;
  }

  /**
   * Gets an upper bound on the count of the code units of the text of a tree of
   * pieces. It is their count, unless there is an unpaired trail surrogate.
   *
   * @param {*} tree The tree.
   * @returns {number} The count.
   */
  static textLengthBound(tree) {
    return (typeof tree === 'string')
      ? tree.length
      : (tree.length + TextPiece.TREES.sizeOf(tree));
  }

  /**
   * Gets the text of a tree of pieces.
   *
   * @param {*} tree The tree.
   * @returns {string} The text, in the form which `FlanText` defines.
   */
  static textOf(tree) {
    if (typeof tree === 'string') {
      return tree;
    } else if (tree instanceof PointRun) {
      return FlanText.ofPoints(tree.points);
    }

    const builder = new TextBuilder();

    for (let at = 0; at < tree.length;) {
      const { piece } = Trees.pieceAt(tree, at);

      builder.add(TextPiece.textOf(piece));
      at += piece.length;
    }

    return builder.text;
  }

  /**
   * Makes a tree of a text.
   *
   * @param {string} text The text, in the form which `FlanText` defines.
   * @returns {*} The tree, which is the text itself if it has no surrogate.
   */
  static treeOf(text) {
    if (!TextPiece.hasSurrogate(text)) {
      return text;
    } else if (text.length <= TextPiece.#CHUNK_LENGTH) {
      return TextPiece.#runOf(FlanText.pointsOf(text));
    }

    const pieces     = [];
    let   plainStart = 0;

    for (let start = 0; start < text.length;) {
      const end   = FlanText.cutAt(text, start + TextPiece.#CHUNK_LENGTH);
      const chunk = text.slice(start, end);

      if (TextPiece.hasSurrogate(chunk)) {
        if (plainStart < start) {
          pieces.push(text.slice(plainStart, start));
        }

        pieces.push(TextPiece.#runOf(FlanText.pointsOf(chunk)));
        plainStart = end;
      }

      start = end;
    }

    if (plainStart < text.length) {
      pieces.push(text.slice(plainStart));
    }

    return TextPiece.TREES.ofPieces(pieces);
  }

  /**
   * Counts the code points which are for `PointRun.extra`.
   *
   * @param {Uint32Array} points The code points.
   * @returns {number} The count.
   */
  static #extraOf(points) {
    let result = 0;

    for (let i = 0; i < points.length; i++) {
      const point = points[i];

      if ((point >= 0xdc00) && ((point <= 0xdfff) || (point > 0xffff))) {
        result++;
      }
    }

    return result;
  }

  /**
   * Indicates whether some code points are in a run at an index, which leaves
   * room for all of them.
   *
   * @param {PointRun} run The run.
   * @param {number} at The index, where the first of them is.
   * @param {*} tree The tree of the code points.
   * @returns {boolean} `true` iff so.
   */
  static #isAt(run, at, tree) {
    return (tree.length === 1)
      || (Trees.firstDifference(run, at, tree, TextPiece.compare) === 0);
  }

  /**
   * Makes one piece of two, for {@link #TREES}.
   *
   * @param {string|PointRun} piece The one.
   * @param {string|PointRun} after The one after it.
   * @returns {string|PointRun|null} The piece, or `null` if they are to be two.
   */
  static #joinedElseNull(piece, after) {
    if ((typeof piece === 'string') && (typeof after === 'string')) {
      return piece + after;
    }

    const length = piece.length + after.length;

    if (length > TextPiece.#MAX_JOINED) {
      return null;
    }

    const points = new Uint32Array(length);

    TextPiece.#put(points, 0, piece);
    TextPiece.#put(points, piece.length, after);

    return new PointRun(points,
      TextPiece.TREES.sizeOf(piece) + TextPiece.TREES.sizeOf(after));
  }

  /**
   * Makes a piece of a part of one, for {@link #TREES}. For a JS string, see
   * {@link #partOfString}. Of a run, it is a view or a copy of it, as
   * {@link SliceSharing} determines, or a JS string if it would be a copy and
   * has no surrogate in it.
   *
   * @param {string|PointRun} piece The piece.
   * @param {number} from The index in it to start at.
   * @param {number} to The index to stop before.
   * @returns {string|PointRun} The part.
   */
  static #partOf(piece, from, to) {
    if (typeof piece === 'string') {
      return TextPiece.#partOfString(piece, from, to);
    }

    const { points } = piece;
    const part       = points.subarray(from, to);
    const stored     = points.buffer.byteLength / points.BYTES_PER_ELEMENT;

    if (SliceSharing.isShared(part.length, stored)) {
      // What is left out is less than what is shown, and is often very little.
      return new PointRun(part, piece.extra
        - TextPiece.#extraOf(points.subarray(0, from))
        - TextPiece.#extraOf(points.subarray(to)));
    }

    return part.some((point) => (point >= 0xd800)
        && ((point <= 0xdfff) || (point > 0xffff)))
      ? TextPiece.#runOf(part.slice())
      : FlanText.ofPoints(part);
  }

  /**
   * Does {@link #partOf} for a JS string. An engine's own slice of it may keep
   * all of it in memory, so a short part which is less than half is a copy. (To
   * copy a long one each time would take too long, as when a long text is
   * changed again and again.)
   *
   * @param {string} piece The piece.
   * @param {number} from The index in it to start at.
   * @param {number} to The index to stop before.
   * @returns {string} The part.
   */
  static #partOfString(piece, from, to) {
    const length = to - from;

    if ((length > TextPiece.#MAX_JOINED) || ((length * 2) >= piece.length)) {
      return piece.slice(from, to);
    }

    const units = new Uint16Array(length);

    for (let i = 0; i < length; i++) {
      units[i] = piece.charCodeAt(from + i);
    }

    return String.fromCharCode.apply(null, /** @type {*} */ (units));
  }

  /**
   * Puts the code points of a piece in an array.
   *
   * @param {Uint32Array} target The array.
   * @param {number} at The index in it to start at.
   * @param {string|PointRun} piece The piece.
   */
  static #put(target, at, piece) {
    if (typeof piece === 'string') {
      for (let i = 0; i < piece.length; i++) {
        target[at + i] = piece.charCodeAt(i);
      }
    } else {
      target.set(piece.points, at);
    }
  }

  /**
   * Makes a run of code points.
   *
   * @param {Uint32Array} points The code points, handed over.
   * @returns {PointRun} The run.
   */
  static #runOf(points) {
    return new PointRun(points, TextPiece.#extraOf(points));
  }

  static {
    Object.freeze(this);
  }
}
