import {
  FlanArgError, FlanInternalError, FlanRuntimeError
} from '@this/error';
import { FlanText, IdentifierUtil, TextBuilder } from '@this/text-syntax';
import { TextWidth } from '@this/text-width';
import { StringUtil } from '@this/util';

import { PointRun } from '#p/PointRun';
import { TextPiece } from '#p/TextPiece';
import { Trees } from '#p/Trees';
import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricArray } from '#x/FabricArray';
import { FabricBoolean } from '#x/FabricBoolean';
import { FabricChar } from '#x/FabricChar';
import { FabricInt } from '#x/FabricInt';
import { FabricObject } from '#x/FabricObject';
import { FabricSymbol } from '#x/FabricSymbol';

/** @typedef {import('#p/TextPiece').WantedText} WantedText */

/**
 * A `FabricValue` of type `string`: a sequence of Unicode code points, any
 * surrogate among them. Length and indexing are by code point, and an element
 * is a `char`.
 *
 * An instance is made with a JS string, in the form which `FlanText` defines.
 * In nearly every one, each code unit is a code point, and the methods work on
 * the JS string as it is. One with a surrogate in it, be it half of a pair or
 * not, is turned into a tree of pieces (see `TextPiece`) when a method first
 * needs its code points, and is held as that from then on. So a string is held
 * in one way at a time, and nothing which is found out about it is kept beside
 * it, but for whether it has been looked into.
 *
 * A string made of others is made of their trees, if most of it has been looked
 * into, and otherwise of their texts. So if a program makes a long text by
 * steps, and at each step calls a method which needs its code points, all but
 * the newest part of the text is looked into just once. So it is, too, if a
 * program makes many texts from one long one: see {@link #base}.
 */
export class FabricString extends BaseFabricValue {
  /**
   * @type {*} The text, in the form `FlanText` defines, or its tree (see
   * `TextPiece`).
   */
  #held;

  /**
   * @type {number} What has been done with this string, which is one of
   * {@link FabricString.#NEW}, {@link FabricString.#JOINED},
   * {@link FabricString.#WANTED}, and {@link FabricString.#SETTLED}.
   */
  #status;

  /**
   * @type {?FabricString} A long string which this one was made from, and which
   * had been made a part of another before, or `null` if there is none.
   *
   * A program may make many strings from one long one, and look into each of
   * those but never into the long one, so that each would be taken apart from
   * its start. So when this string is looked into, it tells the one here, which
   * is then looked into itself when it is next joined, and from there on shares
   * its tree. In a program which only writes what it makes, that never happens.
   *
   * It is the nearest such string, however many joins there were since. It is
   * dropped once it has been told. That may never be, so a string is kept from
   * holding on to a long line of them: see {@link #setBase}.
   */
  #base = null;

  /**
   * Constructs an instance.
   *
   * @param {string} value The text, in the form `FlanText` defines. (For a JS
   *   string from outside, that is `FlanText.fromUtf16()` of it, which differs
   *   only where it has unpaired surrogates.)
   */
  constructor(value) {
    super();

    if (typeof value !== 'string') {
      throw FlanArgError.mustBe('value', 'string');
    }

    this.#held   = value;
    this.#status = FabricString.#NEW;
  }

  //
  // Instance members
  //

  /**
   * @returns {number} The display width, in columns: the cells the string
   * occupies on one line, as {@link TextWidth.of} measures it.
   */
  get displayWidth() {
    return TextWidth.of(this.text);
  }

  /**
   * @returns {number} The length, in code points. A short text's are counted in
   * the JS string, since a caller which gets a length may well index nothing.
   */
  get length() {
    if (this.#status !== FabricString.#SETTLED) {
      const held = /** @type {string} */ (this.#held);

      if ((held.length <= FabricString.#COUNTED_LENGTH)
          && TextPiece.hasSurrogate(held)) {
        return FlanText.lengthOf(held);
      }
    }

    return this.#tree.length;
  }

  /** @returns {number} The length, in code points (same as `length`). */
  get size() {
    return this.length;
  }

  /**
   * @returns {string} The text: what code which makes text of this string's
   * takes, and joins with `FlanText` or `TextBuilder`.
   */
  get text() {
    return TextPiece.textOf(this.#held);
  }

  /**
   * @returns {string} The value as a JS string, for a host. A string with a
   * split surrogate pair has none, and what might be given one checks for it
   * first, with an error of its own (see `FlanText.hasSplitPair()`).
   * @throws {FlanInternalError} Thrown if the string has none.
   */
  get value() {
    const result = FlanText.toUtf16ElseNull(this.text);

    if (result === null) {
      throw FlanInternalError.splitSurrogatePair();
    }

    return result;
  }

  /** @override */
  _impl_equals(other) {
    const that   = /** @type {FabricString} */ (other);
    const held   = this.#held;
    const theirs = that.#held;

    if ((typeof held === 'string') && (typeof theirs === 'string')) {
      return held === theirs;
    }

    const tree   = this.#tree;
    const wanted = that.#tree;

    return (tree.length === wanted.length)
      && FabricString.#hasAt(tree, wanted, 0);
  }

  /**
   * Order by code point, a surrogate counting as itself: the order record keys
   * are kept in.
   *
   * @override
   */
  _impl_compare(other) {
    const that   = /** @type {FabricString} */ (other);
    const held   = this.#held;
    const theirs = that.#held;

    if ((typeof held === 'string') && (typeof theirs === 'string')) {
      return FlanText.compare(held, theirs);
    }

    const tree      = this.#tree;
    const otherTree = that.#tree;
    const result    =
      Trees.firstDifference(tree, 0, otherTree, TextPiece.compare);

    return (result === 0) ? (tree.length - otherTree.length) : result;
  }

  /**
   * @returns {FabricInt} The model method `get displayWidth`: the display
   * width in columns.
   */
  ['_model_get displayWidth']() {
    return FabricInt.from(this.displayWidth);
  }

  /**
   * The method `append`: makes a string of this one's code points followed by
   * the given ones. It takes any number of arguments, none included (see
   * `BaseFabricValue._prot_variadic()`).
   *
   * @param {ReadonlyArray<BaseFabricValue>} items The code points, each a
   *   `char`.
   * @returns {FabricString} The string.
   * @throws {FlanRuntimeError} Thrown if an argument is not a `char`, or if the
   *   result would be longer than a string may be.
   */
  _model_append(items) {
    return this.#joined(
      items.map((item, i) => FabricString.#itemOf('append', item, i + 1)));
  }

  /**
   * The method `concat`: makes a string of this one's code points followed by
   * those of each argument, in order. It takes any number of arguments, none
   * included (see `BaseFabricValue._prot_variadic()`), each a `string`; it
   * converts no other value.
   *
   * @param {ReadonlyArray<BaseFabricValue>} strings The strings to follow this
   *   one.
   * @returns {FabricString} The string.
   * @throws {FlanRuntimeError} Thrown if an argument is not a `string`, or if
   *   the result would be longer than a string may be.
   */
  _model_concat(strings) {
    return this.#joined(
      strings.map((string, i) => FabricString.#seqOf('concat', string, i + 1)));
  }

  /**
   * The method `forEach`: calls the given function once for each code point, in
   * order of index, with two arguments, the code-point index (an `int`) and the
   * code point (a `char`, as `[index]` gives it). The function
   * is called as any call is (see `FabricObject.callerForArg()`), so it must
   * take two arguments, and an escape from it (such as `break`) passes through.
   * The string is walked once. The result is `void`.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {null} `null`, for `void`.
   * @throws {FlanRuntimeError} Thrown if `fn` cannot be called, or by a
   *   call of it.
   */
  _model_forEach(fn) {
    const call = FabricObject.callerForArg('forEach', 1, fn);
    const tree = this.#tree;

    for (let at = 0; at < tree.length;) {
      const { piece } = Trees.pieceAt(tree, at);

      for (let i = 0; i < piece.length; i++) {
        call([FabricInt.from(at + i), FabricString.#charAt(piece, i)]);
      }

      at += piece.length;
    }

    return null;
  }

  /** @returns {FabricInt} The model method `get length`: the length. */
  ['_model_get length']() {
    return FabricInt.from(this.length);
  }

  /**
   * The method `map`: makes a string of the results of calling the given
   * function once for each code point, in order of index, with two arguments,
   * the code-point index (an `int`) and the code point (a `char`, as `[index]`
   * gives it). Each result must be a `char`, which takes its code point's
   * place; `void` and anything else are errors. The function is called
   * as any call is (see `FabricObject.callerForArg()`), and an escape from it
   * passes through. The string is walked once; where every result is the code
   * point it was called with, the result is this string, not a copy. Results
   * which would make a string longer than a string may be are an error, as soon
   * as the results so far would.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {FabricString} The string.
   * @throws {FlanRuntimeError} Thrown if `fn` cannot be called, if a
   *   result is not a `char`, if the string would be longer than a string may
   *   be, or by a call of it.
   */
  _model_map(fn) {
    const call    = FabricObject.callerForArg('map', 1, fn);
    const max     = StringUtil.MAX_LENGTH;
    const tree    = this.#tree;
    const builder = new TextBuilder();
    let   changed = false;

    for (let at = 0; at < tree.length;) {
      const { piece } = Trees.pieceAt(tree, at);

      for (let i = 0; i < piece.length; i++) {
        const point  = FabricString.#charAt(piece, i);
        const result =
          FabricString.#charResult(call([FabricInt.from(at + i), point]));

        builder.add(result.text);

        if (builder.length > max) {
          // Past the bound on strings, which the engine would reach first.
          throw FlanRuntimeError.textTooLong(max);
        }

        changed ||= (result.value !== point.value);
      }

      at += piece.length;
    }

    return changed ? new FabricString(builder.text) : this;
  }

  /**
   * The method `keys`: the code-point indices of this string, in order, as
   * an array of `int`s.
   *
   * @returns {FabricArray} The indices.
   */
  _model_keys() {
    const length  = this.length;
    const indices = [];

    for (let i = 0; i < length; i++) {
      indices.push(FabricInt.from(i));
    }

    return new FabricArray(indices);
  }

  /**
   * The method `endsWith`: whether this string's last code point is the
   * given `char`.
   *
   * @param {BaseFabricValue} item The code point, a `char`.
   * @returns {FabricBoolean} The result.
   * @throws {FlanRuntimeError} Thrown if `item` is not a `char`.
   */
  _model_endsWith(item) {
    return this.#endsWith(FabricString.#itemOf('endsWith', item));
  }

  /**
   * The method `endsWithSeq`: whether this string ends with the given one,
   * by code point (so a search string never matches half of a surrogate
   * pair). Every string ends with the empty string.
   *
   * @param {BaseFabricValue} seq The string to look for.
   * @returns {FabricBoolean} The result.
   * @throws {FlanRuntimeError} Thrown if `seq` is not a `string`.
   */
  _model_endsWithSeq(seq) {
    return this.#endsWith(FabricString.#seqOf('endsWithSeq', seq));
  }

  /**
   * The method `locate`: the code-point index of the first occurrence of the
   * given code point at or after the keyword argument `from` (see
   * `BaseFabricValue._prot_searchFrom()`; default `0`), or `void` if there
   * is none.
   *
   * @param {BaseFabricValue} item The code point, a `char`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `item` is not a `char`, or `from` is
   *   not an `int`.
   */
  _model_locate(item, keywords = null) {
    return this.#locate(FabricString.#itemOf('locate', item), keywords);
  }

  /**
   * The method `locateLast`: the code-point index of the last occurrence of
   * the given code point at or before the keyword argument `from` (default
   * the length), or `void` if there is none.
   *
   * @param {BaseFabricValue} item The code point, a `char`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `item` is not a `char`, or `from` is
   *   not an `int`.
   */
  _model_locateLast(item, keywords = null) {
    return this.#locateLast(FabricString.#itemOf('locateLast', item),
      keywords);
  }

  /**
   * The method `locateLastSeq`: the code-point index of the last occurrence
   * of the given string starting at or before the keyword argument `from`
   * (default the length), or `void` if there is none. The empty string
   * occurs at `from`.
   *
   * @param {BaseFabricValue} seq The string to look for.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `seq` is not a `string`, or
   *   `from` is not an `int`.
   */
  _model_locateLastSeq(seq, keywords = null) {
    return this.#locateLast(FabricString.#seqOf('locateLastSeq', seq),
      keywords);
  }

  /**
   * The method `locateSeq`: the code-point index of the first occurrence of
   * the given string starting at or after the keyword argument `from`
   * (default `0`), or `void` if there is none. The empty string occurs at
   * `from`.
   *
   * @param {BaseFabricValue} seq The string to look for.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `seq` is not a `string`, or
   *   `from` is not an `int`.
   */
  _model_locateSeq(seq, keywords = null) {
    return this.#locate(FabricString.#seqOf('locateSeq', seq), keywords);
  }

  /**
   * The method `split`: the substrings of this string between the
   * occurrences of the given separator, in order, as an array of `string`s,
   * as JS's `String.prototype.split()` makes them: empty pieces are kept
   * (between adjacent separators, and before a leading or after a trailing
   * one), and with no occurrence the result is this string alone. An
   * occurrence counts only whole code points, so a separator never matches
   * half of a surrogate pair. A `char` splits as the string of just it does. An
   * empty separator splits this string into its code points, each a string of
   * its own, so the empty string splits into no pieces at all. The string is
   * walked once; where nothing is split off, the one piece is this string, not
   * a copy.
   *
   * @param {BaseFabricValue} separator The separator, a `string` or a `char`.
   * @returns {FabricArray} The pieces.
   * @throws {FlanRuntimeError} Thrown if `separator` is neither.
   */
  _model_split(separator) {
    const sep    = FabricString.#separatorOf(separator);
    const length = sep.length;
    const parts  = [];

    if (length === 0) {
      return this.#arrayOf((piece, i) =>
        new FabricString(TextPiece.pointAt(piece, i)));
    }

    const wanted = sep.#wanted();
    let   start  = 0;

    for (let at = this.#indexOf(wanted, 0); at >= 0;
      at = this.#indexOf(wanted, start)) {
      parts.push(this.#part(start, at));
      start = at + length;
    }

    parts.push((start === 0) ? this : this.#part(start, this.length));

    return new FabricArray(parts);
  }

  /**
   * The method `startsWith`: whether this string's first code point is the
   * given `char`.
   *
   * @param {BaseFabricValue} item The code point, a `char`.
   * @returns {FabricBoolean} The result.
   * @throws {FlanRuntimeError} Thrown if `item` is not a `char`.
   */
  _model_startsWith(item) {
    return this.#startsWith(FabricString.#itemOf('startsWith', item));
  }

  /**
   * The method `startsWithSeq`: whether this string starts with the given
   * one, by code point (so a search string never matches half of a
   * surrogate pair). Every string starts with the empty string.
   *
   * @param {BaseFabricValue} seq The string to look for.
   * @returns {FabricBoolean} The result.
   * @throws {FlanRuntimeError} Thrown if `seq` is not a `string`.
   */
  _model_startsWithSeq(seq) {
    return this.#startsWith(FabricString.#seqOf('startsWithSeq', seq));
  }

  /** @returns {FabricInt} The model method `get size`: the size. */
  ['_model_get size']() {
    return FabricInt.from(this.length);
  }

  /**
   * The method `op []`, which a bracket form (`x[k]`) calls: the code point
   * at the given code-point index, as a `char`, or `void` if the index is
   * out of range (negative included).
   *
   * @param {BaseFabricValue} key The index, an `int`.
   * @returns {?FabricChar} The code point, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `key` is not an `int`.
   */
  ['_model_op []'](key) {
    const tree  = this.#tree;
    const index = this._prot_getIndexElseNull(key, tree.length);

    if (index === null) {
      return null;
    } else if (typeof tree === 'string') {
      return new FabricChar(tree.charCodeAt(index));
    }

    const { piece, start } = Trees.pieceAt(tree, index);

    return FabricString.#charAt(piece, index - start);
  }

  /**
   * The model method `op [..]`, which the slice form `[<start>..<end>]`
   * calls: the string of the code points of the indexes from `start`
   * through `end`, both included, or from `start` to the end with no `end`.
   * See `BaseFabricValue._prot_sliceRange()` for the bounds and their
   * clamping; a slice of the whole value is the value itself.
   *
   * @param {BaseFabricValue} start The start, a non-negative `int`.
   * @param {?BaseFabricValue} [end] The end, an `int` not less than the
   *   start, or `null` for none.
   * @returns {FabricString} The slice.
   */
  ['_model_op [..]'](start, end = null) {
    return this.#sliced('op [..]', start, end);
  }

  /**
   * The model method `op [..!]`, which the slice form `[<start>..!<end>]`
   * calls: the string of the code points of the indexes from `start`
   * up to but not including `end`, or from `start` to the end with no `end`.
   * As `op [..]` otherwise.
   *
   * @param {BaseFabricValue} start The start, a non-negative `int`.
   * @param {?BaseFabricValue} [end] The end, an `int` not less than the
   *   start, or `null` for none.
   * @returns {FabricString} The slice.
   */
  ['_model_op [..!]'](start, end = null) {
    return this.#sliced('op [..!]', start, end);
  }

  /**
   * The method `op as`, a string's side of the coercion protocol (see the
   * intrinsics object's `infix as`): the string as an `array` of its code
   * points, each a `char`, as `[i]` and `forEach` give them, as the `char`
   * which is the whole of it, or as the `symbol` whose string it is. For any
   * other target, there is no answer.
   *
   * @param {BaseFabricValue} cls The target.
   * @returns {?BaseFabricValue} The converted value, or `null` (`void`) for
   *   no answer.
   * @throws {FlanRuntimeError} Thrown if the target is the class of `char`
   *   but this string is not one code point, or if it is that of `symbol` but
   *   this string is longer than a symbol's may be.
   */
  ['_model_op as'](cls) {
    switch (BaseFabricValue.typeNameOfTargetElseNull(cls)) {
      case 'array':  return this.#arrayOf(FabricString.#charAt);
      case 'char':   return FabricChar.forAs(this, this.text);
      case 'symbol': return new FabricSymbol(this.text);
      default:       return null;
    }
  }

  /**
   * Counts the strings which this one keeps in memory by {@link #base}, for
   * unit tests: its base, that one's, and so on.
   *
   * @returns {number} The count.
   */
  _testing_baseCount() {
    let result = 0;

    for (let at = this.#base; at !== null; at = at.#base) {
      result++;
    }

    return result;
  }

  /**
   * Indicates whether this string has been looked into, for unit tests: whether
   * it is held in the form which finding a code point by its index needs.
   *
   * @returns {boolean} `true` iff so.
   */
  _testing_isSettled() {
    return this.#status === FabricString.#SETTLED;
  }

  /**
   * Gets the texts of the pieces which hold this string, for unit tests. (One
   * which has not been looked into is one piece.)
   *
   * @returns {Array<string>} The texts, in order.
   */
  _testing_pieces() {
    const tree   = this.#held;
    const result = [];

    for (let at = 0; at < tree.length;) {
      const { piece } = Trees.pieceAt(tree, at);

      result.push(TextPiece.textOf(piece));
      at += piece.length;
    }

    return result;
  }

  /**
   * Gets an array of what stands for each of this string's code points.
   *
   * @param {(piece: string|PointRun, index: number) => BaseFabricValue}
   *   elementAt Function which gets that of one, given the piece which it is in
   *   and its index in that.
   * @returns {FabricArray} The array.
   */
  #arrayOf(elementAt) {
    const tree     = this.#tree;
    const elements = [];

    while (elements.length < tree.length) {
      const { piece } = Trees.pieceAt(tree, elements.length);

      for (let i = 0; i < piece.length; i++) {
        elements.push(elementAt(piece, i));
      }
    }

    return new FabricArray(elements);
  }

  /**
   * Indicates whether this string ends with another.
   *
   * @param {FabricString} seq The other.
   * @returns {FabricBoolean} The result.
   */
  #endsWith(seq) {
    const tree   = this.#tree;
    const wanted = seq.#tree;

    return FabricBoolean.from(
      FabricString.#hasAt(tree, wanted, tree.length - wanted.length));
  }

  /**
   * Finds the first occurrence of another string at or after an index.
   *
   * @param {WantedText} wanted The other, as {@link #wanted} gives it.
   * @param {number} from The index, from `0` through the length.
   * @returns {number} The index, or `-1` if there is none.
   */
  #indexOf(wanted, from) {
    const tree = this.#tree;

    if (typeof tree === 'string') {
      return tree.indexOf(wanted.text, from);
    }

    return Trees.locate(tree, wanted.tree.length, from,
      (piece, at) => TextPiece.indexOf(piece, wanted, at),
      (piece, at, index) => (TextPiece.codeAt(piece, at) === wanted.first)
        && FabricString.#hasAt(tree, wanted.tree, index));
  }

  /**
   * Makes a string of this one followed by others.
   *
   * @param {Array<FabricString>} strings The others, in order.
   * @returns {FabricString} The string, which is this one if there are none.
   * @throws {FlanRuntimeError} Thrown if it would be longer than a string may
   *   be.
   */
  #joined(strings) {
    if (strings.length === 0) {
      return this;
    }

    const builder = new FabricString.Builder();

    builder.add([this, ...strings]);

    return builder.build();
  }

  /**
   * Finds the last occurrence of another string at or before an index.
   *
   * @param {FabricString} seq The other.
   * @param {number} from The index, from `0` through the length.
   * @returns {number} The index, or `-1` if there is none.
   */
  #lastIndexOf(seq, from) {
    const tree = this.#tree;

    if (typeof tree === 'string') {
      return tree.lastIndexOf(seq.text, from);
    }

    const wanted = seq.#wanted();

    return Trees.locateLast(tree, wanted.tree.length, from,
      (piece, at) => TextPiece.lastIndexOf(piece, wanted, at),
      (piece, at, index) => (TextPiece.codeAt(piece, at) === wanted.first)
        && FabricString.#hasAt(tree, wanted.tree, index));
  }

  /**
   * Finds the first occurrence of another string at or after the keyword
   * argument `from`.
   *
   * @param {FabricString} seq The other.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   */
  #locate(seq, keywords) {
    const from = this._prot_searchFrom(keywords, this.#tree.length, 0);
    const at   = this.#indexOf(seq.#wanted(), from);

    return (at === -1) ? null : FabricInt.from(at);
  }

  /**
   * Finds the last occurrence of another string starting at or before the
   * keyword argument `from`.
   *
   * @param {FabricString} seq The other.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   */
  #locateLast(seq, keywords) {
    const length = this.#tree.length;
    const from   = this._prot_searchFrom(keywords, length, length);
    const at     = this.#lastIndexOf(seq, from);

    return (at === -1) ? null : FabricInt.from(at);
  }

  /**
   * Gets the string of this one's code points from one index to another.
   *
   * @param {number} from The index to start at.
   * @param {number} to The index to stop before.
   * @returns {FabricString} The string.
   */
  #part(from, to) {
    const tree = this.#tree;

    if (typeof tree === 'string') {
      return FabricString.#ofTree(tree.slice(from, to));
    } else if ((to - from) <= FabricString.#SHORT_LENGTH) {
      const { piece, start } = Trees.pieceAt(tree, from);

      if ((piece instanceof PointRun)
          && (to <= (start + piece.length))) {
        // A short text takes less room as a JS string than as an array.
        return new FabricString(
          FlanText.ofPoints(piece.points.subarray(from - start, to - start)));
      }
    }

    return FabricString.#ofTree(TextPiece.TREES.slice(tree, from, to));
  }

  /**
   * Notes that this string, which has not been looked into, was made from
   * another, for {@link #base}.
   *
   * @param {FabricString} part The other.
   */
  #setBase(part) {
    if ((part.#status === FabricString.#SETTLED)
        || (part.#held.length <= FabricString.#COUNTED_LENGTH)) {
      return;
    }

    if (part.#status === FabricString.#NEW) {
      // This is the first string made from the other, which may be no more than
      // a step on the way here. So what counts is the other's own base.
      part.#status = FabricString.#JOINED;
      this.#base   = part.#base ?? this.#base;
      return;
    }

    this.#base = part;

    // The base may have one of its own, for when it is itself looked into, but
    // no more than that. Otherwise, a program which joins its every string
    // twice would keep all of them in memory by the last.
    if (part.#base !== null) {
      part.#base.#base = null;
    }
  }

  /**
   * Looks into this string, which has not been: makes it held as {@link #tree}
   * gives it, from here on.
   */
  #settle() {
    this.#held   = TextPiece.treeOf(this.#held);
    this.#status = FabricString.#SETTLED;

    const base = this.#base;

    if (base !== null) {
      if (base.#status !== FabricString.#SETTLED) {
        base.#status = FabricString.#WANTED;
      }

      this.#base = null;
    }
  }

  /**
   * Makes a slice of this string, for `op [..]` and `op [..!]`: its code
   * points from one index to another.
   *
   * @param {string} name The method's name.
   * @param {BaseFabricValue} start The start.
   * @param {?BaseFabricValue} end The end, or `null` for none.
   * @returns {FabricString} The slice.
   */
  #sliced(name, start, end) {
    const length       = this.#tree.length;
    const { from, to } = this._prot_sliceRange(name, start, end, length);

    return ((from === 0) && (to === length)) ? this : this.#part(from, to);
  }

  /**
   * Indicates whether this string starts with another.
   *
   * @param {FabricString} seq The other.
   * @returns {FabricBoolean} The result.
   */
  #startsWith(seq) {
    return FabricBoolean.from(
      FabricString.#hasAt(this.#tree, seq.#tree, 0));
  }

  /**
   * @returns {*} The tree of the code points, for finding one by its index: the
   * JS string which this instance is held as, if there is no surrogate in it,
   * or else a tree which it is held as from then on.
   */
  get #tree() {
    if (this.#status !== FabricString.#SETTLED) {
      this.#settle();
    }

    return this.#held;
  }

  /**
   * Gets the form of this string which a search for it uses.
   *
   * @returns {WantedText} It. The first code point means nothing for an empty
   *   string.
   */
  #wanted() {
    const tree      = this.#tree;
    const { piece } = Trees.pieceAt(tree, 0);

    return { text: this.text, tree, first: TextPiece.codeAt(piece, 0) };
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'string';

  /**
   * @type {number} The most code units of a text with a surrogate in it whose
   * code points {@link #length} counts, and does not turn into a tree.
   */
  static #COUNTED_LENGTH = 1024;

  /**
   * @type {number} The most code points of a slice with a surrogate in it which
   * is made as a JS string.
   */
  static #SHORT_LENGTH = 16;

  /** @type {number} The status of a string as it is made with a text. */
  static #NEW = 0;

  /**
   * @type {number} The status of a long string which has been made a part of
   * another, and not been looked into.
   */
  static #JOINED = 1;

  /**
   * @type {number} The status of a string like that, once a string which was
   * made from it has been looked into: see {@link #base}.
   */
  static #WANTED = 2;

  /**
   * @type {number} The status of a string which has been looked into, so that
   * it is held as {@link #tree} gives it, and is a JS string only if there is
   * no surrogate in it.
   */
  static #SETTLED = 3;

  /**
   * Gets an instance for the given value, which may be a JS `string` or
   * already a `FabricString` (in which case it is returned as is). This is
   * the lenient form for constructors and factories that accept either.
   *
   * @param {string|FabricString} value The value, a JS string being as the
   *   constructor takes it.
   * @returns {FabricString} The corresponding instance.
   * @throws {FlanArgError} Thrown if `value` is neither.
   */
  static from(value) {
    if (value instanceof FabricString) {
      return value;
    } else if (typeof value === 'string') {
      return new FabricString(value);
    }

    throw FlanArgError.mustBeOneOf('value', ['string', 'FabricString']);
  }

  /**
   * Makes a string which is held as a tree of the given pieces, for unit tests,
   * as no other way makes such short ones.
   *
   * @param {Array<string>} texts The texts of the pieces, in order.
   * @returns {FabricString} The string.
   */
  static _testing_ofPieces(texts) {
    return FabricString.#ofTree(TextPiece.TREES.ofPieces(
      (texts.length === 0) ? [''] : texts.map(TextPiece.treeOf)));
  }

  /**
   * Gets the code point at an index, as a `char`.
   *
   * @param {string|PointRun} piece The piece which it is in.
   * @param {number} index The index in that.
   * @returns {FabricChar} The `char`.
   */
  static #charAt(piece, index) {
    return new FabricChar(TextPiece.codeAt(piece, index));
  }

  /**
   * Indicates whether some code points occur at an index among others.
   *
   * @param {*} tree The tree of the others.
   * @param {*} wanted The tree of the code points to look for.
   * @param {number} at The index, which may be out of range.
   * @returns {boolean} `true` iff so.
   */
  static #hasAt(tree, wanted, at) {
    if ((at < 0) || ((at + wanted.length) > tree.length)) {
      return false;
    } else if ((typeof tree === 'string') && (typeof wanted === 'string')) {
      return tree.startsWith(wanted, at);
    }

    return Trees.firstDifference(tree, at, wanted, TextPiece.compare) === 0;
  }

  /**
   * Gets a method's item argument, which must be a `char`, as a string to look
   * for or to add.
   *
   * @param {string} name The method's name, for an error.
   * @param {BaseFabricValue} arg The argument.
   * @param {number} [index] The argument's position, 1-based, for an error.
   * @returns {FabricString} The string of just the `char`.
   * @throws {FlanRuntimeError} Thrown if `arg` is not a `char`.
   */
  static #itemOf(name, arg, index = 1) {
    if (!(arg instanceof FabricChar)) {
      throw FlanRuntimeError.methodArgClass(name, index, 'Char', arg.className);
    }

    return new FabricString(arg.text);
  }

  /**
   * Checks a result of the function given to `map`, which must be a `char`.
   *
   * @param {?BaseFabricValue} result The result, or `null` for `void`.
   * @returns {FabricChar} The result.
   * @throws {FlanRuntimeError} Thrown if `result` is `void` or not a `char`.
   */
  static #charResult(result) {
    if (!(result instanceof FabricChar)) {
      throw FlanRuntimeError.methodFunctionResult('map', 'a `Char`',
        (result === null)
          ? '`void`'
          : `a value of class \`${IdentifierUtil.loneNameTextOf(result.className)}\``);
    }

    return result;
  }

  /**
   * Makes an instance which is held as a tree.
   *
   * @param {*} tree The tree (see `TextPiece`).
   * @returns {FabricString} The instance.
   */
  static #ofTree(tree) {
    const result = new FabricString('');

    result.#held   = tree;
    result.#status = FabricString.#SETTLED;

    return result;
  }

  /**
   * Gets a method's sequence argument, which must be a `string`.
   *
   * @param {string} name The method's name, for an error.
   * @param {BaseFabricValue} arg The argument.
   * @param {number} [index] The argument's position, 1-based, for an error.
   * @returns {FabricString} The argument.
   * @throws {FlanRuntimeError} Thrown if `arg` is not a `string`.
   */
  static #seqOf(name, arg, index = 1) {
    if (!(arg instanceof FabricString)) {
      throw FlanRuntimeError.methodArgClass(
        name, index, 'String', arg.className);
    }

    return arg;
  }

  /**
   * Gets the separator given to `split`, as a string to look for.
   *
   * @param {BaseFabricValue} arg The argument, a `string` or a `char`.
   * @returns {FabricString} The string, which is just the `char` for one.
   * @throws {FlanRuntimeError} Thrown if `arg` is neither.
   */
  static #separatorOf(arg) {
    if (arg instanceof FabricString) {
      return arg;
    } else if (arg instanceof FabricChar) {
      return new FabricString(arg.text);
    }

    throw FlanRuntimeError.methodArgClass(
      'split', 1, ['String', 'Char'], arg.className);
  }

  /**
   * Builds a string of parts in order, each a string or a text. Its text is
   * held to the bound on strings (`StringUtil.MAX_LENGTH`) as the parts are
   * added.
   *
   * It makes the text of the parts' trees if most of it has been looked into,
   * and otherwise of the parts' texts, which it neither counts nor reads.
   *
   * An instance is a stateful handle, not a piece of data, so it is not frozen.
   */
  static Builder = class Builder {
    /** @type {Array<string|FabricString>} The parts, up to {@link #text}. */
    #parts = [];

    /** @type {number} An upper bound on the length of the text so far. */
    #lengthBound = 0;

    /** @type {number} The length of the parts which have been looked into. */
    #settledLength = 0;

    /** @type {number} The length of the other parts. */
    #restLength = 0;

    /**
     * @type {?TextBuilder} The text of all that has been added, once it may be
     * past the bound on strings, or `null` before then.
     */
    #text = null;

    // @defaultConstructor

    //
    // Instance members
    //

    /**
     * Adds parts, if the string would not be too long with all of them.
     *
     * @param {Array<string|FabricString>} parts The parts, each a string or, in
     *   the form which `FlanText` defines, a text.
     * @throws {FlanRuntimeError} Thrown if it would be, counting none of the
     *   marks which `FlanText` would put between these parts, or before them.
     */
    add(parts) {
      for (const part of parts) {
        const isText = (typeof part === 'string');

        if (!isText && (part.#status === FabricString.#WANTED)) {
          part.#settle();
        }

        const held = isText ? part : part.#held;

        // The one more is for a mark before it.
        this.#lengthBound += 1 + TextPiece.textLengthBound(held);

        if (!isText && (part.#status === FabricString.#SETTLED)) {
          this.#settledLength += held.length;
        } else {
          this.#restLength += held.length;
        }
      }

      if (this.#lengthBound > StringUtil.MAX_LENGTH) {
        // Nearly every string is far shorter, and does not need this.
        this.#addNearBound(parts);
        return;
      }

      for (const part of parts) {
        this.#parts.push(part);
      }
    }

    /**
     * Makes the string. The builder is not to be used any further.
     *
     * @returns {FabricString} The string.
     */
    build() {
      if (this.#text !== null) {
        return new FabricString(this.#text.text);
      }

      const parts = this.#parts;

      if (this.#settledLength <= this.#restLength) {
        const result = new FabricString(Builder.#textBuilderOf(parts).text);

        for (const part of parts) {
          if (typeof part !== 'string') {
            result.#setBase(part);
          }
        }

        return result;
      }

      let tree = '';

      for (const part of parts) {
        const after =
          (typeof part === 'string') ? TextPiece.treeOf(part) : part.#tree;

        // The first way is all that most need, and is what the second does.
        tree = ((typeof tree === 'string') && (typeof after === 'string'))
          ? (tree + after)
          : TextPiece.TREES.join(tree, after);
      }

      return FabricString.#ofTree(tree);
    }

    /**
     * Does {@link #add}, where the string may be too long. If it is, that is
     * found before any text is made. If not, it is built as a text from here
     * on, whose length is just what it is.
     *
     * @param {Array<string|FabricString>} parts The parts.
     * @throws {FlanRuntimeError} Thrown if the string would be too long.
     */
    #addNearBound(parts) {
      const max    = StringUtil.MAX_LENGTH;
      const length = Builder.#lengthOf(parts);

      // Past the bound on strings, which the engine would reach first. (The
      // first count is without the marks between parts, and needs no text.)
      if (((this.#text === null)
            && ((Builder.#lengthOf(this.#parts) + length) > max))
          || ((this.#textSoFar.length + length) > max)) {
        throw FlanRuntimeError.textTooLong(max);
      }

      for (const part of parts) {
        this.#textSoFar.add(Builder.#textOf(part));
      }
    }

    /**
     * @returns {TextBuilder} The text so far, which is made from the parts the
     *   first time this is read.
     */
    get #textSoFar() {
      this.#text ??= Builder.#textBuilderOf(this.#parts);

      return this.#text;
    }

    //
    // Static members
    //

    /**
     * Gets the length of the texts of some parts, together.
     *
     * @param {Array<string|FabricString>} parts The parts.
     * @returns {number} The length, in UTF-16 code units.
     */
    static #lengthOf(parts) {
      let result = 0;

      for (const part of parts) {
        result += TextPiece.textLengthOf(
          (typeof part === 'string') ? part : part.#held);
      }

      return result;
    }

    /**
     * Starts a text with some parts.
     *
     * @param {Array<string|FabricString>} parts The parts.
     * @returns {TextBuilder} The builder of the text.
     */
    static #textBuilderOf(parts) {
      const result = new TextBuilder();

      for (const part of parts) {
        result.add(Builder.#textOf(part));
      }

      return result;
    }

    /**
     * Gets a part's text.
     *
     * @param {string|FabricString} part The part.
     * @returns {string} The text.
     */
    static #textOf(part) {
      return (typeof part === 'string') ? part : part.text;
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    this._prot_register();
    this._prot_variadic('append');
    this._prot_variadic('concat');
    this._prot_optArgs('op [..]', 1);
    this._prot_optArgs('op [..!]', 1);
    this._prot_keywordArgs('locate', ['from']);
    this._prot_keywordArgs('locateLast', ['from']);
    this._prot_keywordArgs('locateLastSeq', ['from']);
    this._prot_keywordArgs('locateSeq', ['from']);
    Object.freeze(this);
  }
}
