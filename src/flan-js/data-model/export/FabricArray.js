import { FlanArgError, FlanRuntimeError } from '@this/error';
import { TextBuilder } from '@this/text-syntax';
import { StringUtil } from '@this/util';

import { HoleRun } from '#p/HoleRun';
import { TreePair } from '#p/TreePair';
import { Trees } from '#p/Trees';
import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricBoolean } from '#x/FabricBoolean';
import { FabricInt } from '#x/FabricInt';
import { FabricObject } from '#x/FabricObject';
import { FabricSymbol } from '#x/FabricSymbol';

/**
 * A `FabricValue` of type `array`: an ordered sequence of elements, each a
 * `FabricValue`, some of whose indices may be holes. Holes count toward
 * `length` but not `size`, and indexing one is an error.
 *
 * An array is a tree (see `Trees`) of small pieces, each a run of elements as a
 * frozen JS array, or a run of holes as a {@link HoleRun}. So an array made out
 * of others shares most of its storage with them, and takes time in proportion
 * to the logarithm of the length; and a run of holes takes no more than an
 * element does, though there may be billions in it. A short array with no holes
 * is just its one piece.
 *
 * Only this class touches the storage. Everything else visits an array through
 * {@link #items}, which yields each element and each maximal run of holes in
 * order, or reads one index with {@link #getElseNull}. To visit all of an array
 * by index would take a walk down the tree for each.
 */
export class FabricArray extends BaseFabricValue {
  /**
   * @type {*} The tree of {@link #TREES} which holds the elements and holes. An
   * empty array's is a piece of none.
   */
  #tree;

  /**
   * Constructs an instance from a JS array, which is copied. A hole in it (an
   * absent index) is a hole in the result; a present index must hold a
   * `FabricValue`. The copy takes time in proportion to the elements, however
   * long the array.
   *
   * @param {ReadonlyArray<*>} elements The elements, possibly with holes,
   *   each present one a `FabricValue`.
   */
  constructor(elements) {
    super();

    if ((elements === FabricArray.#adopted) && (elements !== null)) {
      // A tree handed over by `#ofTree()`.
      FabricArray.#adopted = null;
      this.#tree           = elements;
    } else if (!Array.isArray(elements)) {
      throw FlanArgError.mustBe('elements', 'Array');
    } else {
      this.#tree = FabricArray.#treeOf(elements);
    }
  }

  //
  // Instance members
  //

  /** @returns {number} The length, holes included. */
  get length() {
    return this.#tree.length;
  }

  /** @returns {number} The count of elements, holes excluded. */
  get size() {
    return FabricArray.#TREES.sizeOf(this.#tree);
  }

  /**
   * Gets the element at the given index, or `null` if the index is a hole.
   *
   * @param {number} index The index, an integer from `0` through `length - 1`.
   * @returns {?BaseFabricValue} The element, or `null`.
   */
  getElseNull(index) {
    if (!Number.isSafeInteger(index) || (index < 0)) {
      throw FlanArgError.mustBeNonNegativeInteger('index', index);
    } else if (index >= this.length) {
      throw FlanArgError.mustBeAtMost('index', this.length - 1, index);
    }

    return this.#at(index);
  }

  /**
   * Makes a cursor over this array's items, in order: each element, and each
   * maximal run of holes, as one item. See {@link FabricArray.ItemCursor}.
   *
   * @param {number} [from] The index to start at, in `0 <= from <= length`:
   *   by default, `0`. Of a run of holes which it is inside, the first item
   *   is just the rest.
   * @returns {InstanceType<typeof FabricArray.ItemCursor>} The cursor.
   */
  items(from = 0) {
    return new FabricArray.ItemCursor(this, from);
  }

  /** @override */
  _impl_equals(other) {
    const that = /** @type {FabricArray} */ (other);

    if ((this.length !== that.length) || (this.size !== that.size)) {
      return false;
    }

    // Same length and size, so the holes match if each element of this one
    // has an equal element at its index in the other.
    const mine   = this.items();
    const theirs = that.items();

    while (mine.nextUnshared(theirs)) {
      const element = mine.element;

      if (element !== null) {
        theirs.nextTo(mine.index);

        const theirElement = theirs.element;

        if ((theirElement === null) || !element.equals(theirElement)) {
          return false;
        }
      }
    }

    return true;
  }

  /**
   * Order index by index: the first index at which the two differ decides,
   * a hole being before any element and two elements being in their own
   * order, and an array which begins another is before it. This visits the
   * two arrays' items in step, so a run of holes costs one step however long
   * it is, and passes over storage which they share.
   *
   * @override
   */
  _impl_compare(other) {
    const that   = /** @type {FabricArray} */ (other);
    const mine   = this.items();
    const theirs = that.items();
    const length = Math.min(this.length, that.length);
    let   at     = 0;

    while ((at += mine.passShared(theirs)) < length) {
      // Move each cursor to the item which covers the index `at`.
      mine.nextTo(at);
      theirs.nextTo(at);

      const element      = mine.element;
      const theirElement = theirs.element;

      if ((element === null) && (theirElement === null)) {
        // Holes in both, to the end of the shorter run.
        at = Math.min(
          mine.index + mine.holeCount, theirs.index + theirs.holeCount);
      } else if (element === null) {
        return -1;
      } else if (theirElement === null) {
        return 1;
      } else {
        const result = element.compare(theirElement);

        if (result !== 0) {
          return result;
        }

        at++;
      }
    }

    return this.length - that.length;
  }

  /**
   * The method `append`: makes an array of this one's elements and holes
   * followed by each argument, in order, as an element. It takes any number
   * of arguments, none included (see `BaseFabricValue._prot_variadic()`).
   * With none, the result is this array itself, not a copy.
   *
   * @param {...BaseFabricValue} items The elements to follow this array's.
   * @returns {FabricArray} The extended array.
   * @throws {FlanRuntimeError} Thrown if the result would be longer than
   *   an array may be.
   */
  _model_append(...items) {
    if (items.length === 0) {
      return this;
    } else if ((this.length + items.length) > FabricArray.MAX_LENGTH) {
      throw FlanRuntimeError.arrayTooLong(FabricArray.MAX_LENGTH);
    }

    return FabricArray.#ofTree(FabricArray.#TREES.join(
      this.#tree, FabricArray.#treeOf(items)));
  }

  /**
   * The method `concat`: makes an array of this one's elements and holes
   * followed by those of each argument, in order. It takes any number of
   * arguments, none included (see `BaseFabricValue._prot_variadic()`), each an
   * `array`; it does not convert other values (a spread's conversion is the
   * syntax's, before the call). A hole stays a hole, and adjacent runs of holes
   * join. Where the result is equal to one of the arrays given (when every
   * other one is empty), it is that array, not a copy.
   *
   * @param {...BaseFabricValue} arrays The arrays to follow this one.
   * @returns {FabricArray} The concatenation.
   * @throws {FlanRuntimeError} Thrown if an argument is not an `array`,
   *   or if the result would be longer than an array may be.
   */
  _model_concat(...arrays) {
    // A program's values, so checked: what they are is not known by
    // construction.
    let length   = this.length;
    let count    = (length === 0) ? 0 : 1;

    /** @type {?FabricArray} The one non-empty array so far, if just one. */
    let nonEmpty = (length === 0) ? null : this;

    for (let i = 0; i < arrays.length; i++) {
      const array = arrays[i];

      if (!(array instanceof FabricArray)) {
        throw FlanRuntimeError.methodArgClass(
          'concat', i + 1, 'Array', array.className);
      } else if (array.length !== 0) {
        nonEmpty = array;
        count++;
      }

      length += array.length;
    }

    if (count === 0) {
      return this;
    } else if (count === 1) {
      // Every other array is empty: the result is the one which is not.
      return /** @type {FabricArray} */ (nonEmpty);
    } else if (length > FabricArray.MAX_LENGTH) {
      throw FlanRuntimeError.arrayTooLong(FabricArray.MAX_LENGTH);
    }

    let tree = this.#tree;

    for (let i = 0; i < arrays.length; i++) {
      tree = FabricArray.#TREES.join(
        tree, /** @type {FabricArray} */ (arrays[i]).#tree);
    }

    return FabricArray.#ofTree(tree);
  }

  /**
   * The method `filter`: makes an array of the elements for which the given
   * function, called once for each element in order of index with two
   * arguments, the index (an `int`) and the element, yields `true`, in their
   * order and with no holes, so that indices are renumbered. Holes are skipped;
   * the function must yield a `boolean`, anything else (`void` included) being
   * an error. The function is called as any call is (see
   * `FabricObject.callerForArg()`), and an escape from it passes through. The
   * array is walked once; where nothing is left out and there are no holes, the
   * result is this array, not a copy.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {FabricArray} The array.
   * @throws {FlanRuntimeError} Thrown if `fn` cannot be called, if a
   *   result is not a `boolean`, or by a call of it.
   */
  _model_filter(fn) {
    const call    = FabricObject.callerForArg('filter', 1, fn);
    const items   = this.items();
    const kept    = new FabricArray.Builder();
    let   changed = false;

    while (items.next()) {
      const element = items.element;

      if (element === null) {
        changed = true;
      } else {
        const result = call([FabricInt.from(items.index), element]);

        if (FabricBoolean.valueOfFunctionResult('filter', result)) {
          kept.addElement(element);
        } else {
          changed = true;
        }
      }
    }

    return changed ? kept.build() : this;
  }

  /**
   * The method `forEach`: calls the given function once for each element, in
   * order of index, with two arguments, the index (an `int`) and the element;
   * holes are skipped. The function is called as any call is (see
   * `FabricObject.callerForArg()`), so it must take two arguments, and an
   * escape from it (such as `break` or `return`) passes through. The result is
   * `void`.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {null} `null`, for `void`.
   * @throws {FlanRuntimeError} Thrown if `fn` cannot be called, or by a
   *   call of it.
   */
  _model_forEach(fn) {
    const call  = FabricObject.callerForArg('forEach', 1, fn);
    const items = this.items();

    while (items.next()) {
      const element = items.element;

      if (element !== null) {
        call([FabricInt.from(items.index), element]);
      }
    }

    return null;
  }

  /**
   * The method `keys`: the indices of this array's elements, in order, as an
   * array of `int`s; holes are skipped.
   *
   * @returns {FabricArray} The indices.
   */
  _model_keys() {
    const indices = new FabricArray.Builder();
    const items   = this.items();

    while (items.next()) {
      if (items.element !== null) {
        indices.addElement(FabricInt.from(items.index));
      }
    }

    return indices.build();
  }

  /**
   * The method `endsWith`: whether this array's last index holds an element
   * equal to the given value (by the data model's equality, see
   * `BaseFabricValue.equals()`). A hole there, or an empty array, is `false`.
   *
   * @param {BaseFabricValue} item The value.
   * @returns {FabricBoolean} The answer.
   */
  _model_endsWith(item) {
    const length = this.length;
    const last   = (length === 0) ? null : this.#at(length - 1);

    return FabricBoolean.from((last !== null) && last.equals(item));
  }

  /**
   * The method `endsWithSeq`: whether this array ends with the elements of
   * the given one, a hole in this array matching nothing. Every array ends
   * with the empty array.
   *
   * @param {BaseFabricValue} seq The array to look for, which has no holes.
   * @returns {FabricBoolean} The answer.
   * @throws {FlanRuntimeError} Thrown if `seq` is not an array without
   *   holes.
   */
  _model_endsWithSeq(seq) {
    const search = FabricArray.#seqArg('endsWithSeq', seq);
    const at     = this.length - search.length;

    return FabricBoolean.from((at >= 0) && this.#matchesAt(search, at));
  }

  /**
   * The method `locate`: the index of the first element at or after the
   * keyword argument `from` (see `BaseFabricValue._prot_searchFrom()`;
   * default `0`) which is equal to the given value (by the data model's
   * equality), or `void` if there is none. Holes are skipped.
   *
   * @param {BaseFabricValue} item The value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `from` is not an `int`.
   */
  _model_locate(item, keywords = null) {
    const from  = this._prot_searchFrom(keywords, this.length, 0);
    const items = this.items(from);

    while (items.next()) {
      const element = items.element;

      if ((element !== null) && element.equals(item)) {
        return FabricInt.from(items.index);
      }
    }

    return null;
  }

  /**
   * The method `locateLast`: the index of the last element at or before the
   * keyword argument `from` (default the length) which is equal to the given
   * value, or `void` if there is none. Holes are skipped.
   *
   * @param {BaseFabricValue} item The value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `from` is not an `int`.
   */
  _model_locateLast(item, keywords = null) {
    const length = this.length;
    const from   = this._prot_searchFrom(keywords, length, length);
    const items  = this.items();
    let   result = null;

    while (items.next() && (items.index <= from)) {
      const element = items.element;

      if ((element !== null) && element.equals(item)) {
        result = items.index;
      }
    }

    return (result === null) ? null : FabricInt.from(result);
  }

  /**
   * The method `locateLastSeq`: the index of the last occurrence of the
   * given array's elements, in order and with no hole among them, starting
   * at or before the keyword argument `from` (default the length), or `void`
   * if there is none. The empty array occurs at `from`.
   *
   * @param {BaseFabricValue} seq The array to look for, which has no holes.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `seq` is not an array without
   *   holes, or `from` is not an `int`.
   */
  _model_locateLastSeq(seq, keywords = null) {
    const search = FabricArray.#seqArg('locateLastSeq', seq);
    const length = this.length;
    const from   = this._prot_searchFrom(keywords, length, length);
    const last   = Math.min(from, length - search.length);

    if (search.length === 0) {
      return FabricInt.from(from);
    }

    const first  = /** @type {BaseFabricValue} */ (search.#at(0));
    const items  = this.items();
    let   result = null;

    while (items.next() && (items.index <= last)) {
      // The first is asked by itself, so as not to go to the index each time.
      if (items.element?.equals(first)
          && this.#matchesAt(search, items.index)) {
        result = items.index;
      }
    }

    return (result === null) ? null : FabricInt.from(result);
  }

  /**
   * The method `locateSeq`: the index of the first occurrence of the given
   * array's elements, in order and with no hole among them, starting at or
   * after the keyword argument `from` (default `0`), or `void` if there is
   * none. The empty array occurs at `from`.
   *
   * @param {BaseFabricValue} seq The array to look for, which has no holes.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` for none.
   * @returns {?FabricInt} The index, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `seq` is not an array without
   *   holes, or `from` is not an `int`.
   */
  _model_locateSeq(seq, keywords = null) {
    const search = FabricArray.#seqArg('locateSeq', seq);
    const length = this.length;
    const from   = this._prot_searchFrom(keywords, length, 0);
    const last   = length - search.length;

    if (search.length === 0) {
      return FabricInt.from(from);
    }

    const first = /** @type {BaseFabricValue} */ (search.#at(0));
    const items = this.items(from);

    while (items.next() && (items.index <= last)) {
      // As in `locateLastSeq`.
      if (items.element?.equals(first)
          && this.#matchesAt(search, items.index)) {
        return FabricInt.from(items.index);
      }
    }

    return null;
  }

  /**
   * The method `map`: makes an array of the results of calling the given
   * function once for each element, in order of index, with two arguments, the
   * index (an `int`) and the element, each result at its element's index. Holes
   * are skipped and stay holes, and a result of `void` makes a hole. The
   * function is called as any call is (see `FabricObject.callerForArg()`), and
   * an escape from it passes through. The array is walked once; where every
   * result is the very element it was called with, the result is this array,
   * not a copy.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {FabricArray} The array.
   * @throws {FlanRuntimeError} Thrown if `fn` cannot be called, or by a
   *   call of it.
   */
  _model_map(fn) {
    const call    = FabricObject.callerForArg('map', 1, fn);
    const items   = this.items();
    const builder = new FabricArray.Builder();
    let   changed = false;

    while (items.next()) {
      const element = items.element;

      if (element === null) {
        builder.addHoles(items.holeCount);
      } else {
        const result = call([FabricInt.from(items.index), element]);

        if (result === null) {
          builder.addHoles(1);
          changed = true;
        } else {
          builder.addElement(result);
          changed ||= (result !== element);
        }
      }
    }

    const array = builder.build();

    return changed ? array : this;
  }

  /**
   * The method `overlay`: makes an array of this one's elements and holes
   * with each argument's elements laid over them at their own indices, the
   * arguments in order, so that a later one's element wins; an argument's
   * holes lay nothing. The result's length is the longest of this array's
   * and the arguments'. It takes any number of arguments, none included
   * (see `BaseFabricValue._prot_variadic()`), each an `array`. Where the
   * result is equal to this array or to an argument (nothing else lays an
   * element over it), it is that array, not a copy.
   *
   * @param {...BaseFabricValue} arrays The arrays to lay over this one.
   * @returns {FabricArray} The array.
   * @throws {FlanRuntimeError} Thrown if an argument is not an `array`.
   */
  _model_overlay(...arrays) {
    // A program's values, so checked: what they are is not known by
    // construction.
    let length = this.length;

    /** @type {?FabricArray} The one array with an element so far, if one. */
    let only  = (this.size === 0) ? null : this;
    let count = (this.size === 0) ? 0 : 1;

    for (let i = 0; i < arrays.length; i++) {
      const array = arrays[i];

      if (!(array instanceof FabricArray)) {
        throw FlanRuntimeError.methodArgClass(
          'overlay', i + 1, 'Array', array.className);
      } else if (array.size !== 0) {
        only = array;
        count++;
      }

      length = Math.max(length, array.length);
    }

    // With elements in at most one array, nothing is laid over an element:
    // the result is that array (or, with none, this one), if it is as long as
    // the result.
    if (count <= 1) {
      const sole = /** @type {FabricArray} */ ((count === 0) ? this : only);

      if (sole.length === length) {
        return sole;
      }
    }

    const changes = new FabricArray.#Changes();

    for (let i = 0; i < arrays.length; i++) {
      const cursor = /** @type {FabricArray} */ (arrays[i]).items();

      while (cursor.next()) {
        const element = cursor.element;

        if (element !== null) {
          changes.set(cursor.index, element);
        }
      }
    }

    return this.#withChanges(changes, length);
  }

  /**
   * The method `with`: makes an array of this one's elements and holes with
   * the given ones set at their indices. The arguments are pairs, an index
   * (an `int`, at least `0`) and its element; a later pair wins over an
   * earlier one of the same index. An index at or past the end lengthens the
   * result, with holes before it. Exactly one argument, an index alone, is
   * that index with no element, which sets nothing: the result is this
   * array, as a record's `with` of a key alone is that record. Where the
   * result is equal to this array, it is this array, not a copy.
   *
   * @param {...BaseFabricValue} args The arguments: index and element
   *   alternating, or one index.
   * @returns {FabricArray} The array.
   * @throws {FlanRuntimeError} Thrown if there is an odd number of
   *   arguments other than one, if an index is not an `int` or is negative,
   *   or if the result would be longer than an array may be.
   */
  _model_with(...args) {
    // A program's values, so checked: what they are is not known by
    // construction.
    if (args.length === 1) {
      // An index alone, with no element: nothing is set. Its type is checked
      // all the same.
      FabricArray.#indexArg('with', 1, args[0]);
      return this;
    } else if ((args.length % 2) !== 0) {
      throw FlanRuntimeError.methodArgsUnpaired(
        'with', args.length, true);
    }

    const changes = new FabricArray.#Changes();
    let   length  = this.length;

    for (let i = 0; i < args.length; i += 2) {
      const index = FabricArray.#indexArg('with', i + 1, args[i]);

      changes.set(index, BaseFabricValue.mustBeValue(args[i + 1]));
      length = Math.max(length, index + 1);
    }

    return this.#withChanges(changes, length);
  }

  /**
   * The method `without`: makes an array of this one's elements and holes
   * with a hole at each of the given indices (each an `int`, at least `0`).
   * An index at or past the end lengthens the result to include it, with
   * holes. It takes any number of arguments, none included (see
   * `BaseFabricValue._prot_variadic()`). Where the result is equal to this
   * array, it is this array, not a copy.
   *
   * @param {...BaseFabricValue} indices The indices.
   * @returns {FabricArray} The array.
   * @throws {FlanRuntimeError} Thrown if an index is not an `int` or is
   *   negative, or if the result would be longer than an array may be.
   */
  _model_without(...indices) {
    // A program's values, so checked: what they are is not known by
    // construction.
    const changes = new FabricArray.#Changes();
    let   length  = this.length;

    for (let i = 0; i < indices.length; i++) {
      const index = FabricArray.#indexArg('without', i + 1, indices[i]);

      changes.set(index, null);
      length = Math.max(length, index + 1);
    }

    return this.#withChanges(changes, length);
  }

  /**
   * The method `startsWith`: whether this array's first index holds an
   * element equal to the given value (by the data model's equality). A hole
   * there, or an empty array, is `false`.
   *
   * @param {BaseFabricValue} item The value.
   * @returns {FabricBoolean} The answer.
   */
  _model_startsWith(item) {
    const first = (this.length === 0) ? null : this.#at(0);

    return FabricBoolean.from((first !== null) && first.equals(item));
  }

  /**
   * The method `startsWithSeq`: whether this array starts with the elements
   * of the given one, a hole in this array matching nothing. Every array
   * starts with the empty array.
   *
   * @param {BaseFabricValue} seq The array to look for, which has no holes.
   * @returns {FabricBoolean} The answer.
   * @throws {FlanRuntimeError} Thrown if `seq` is not an array without
   *   holes.
   */
  _model_startsWithSeq(seq) {
    const search = FabricArray.#seqArg('startsWithSeq', seq);

    return FabricBoolean.from((search.length <= this.length)
      && this.#matchesAt(search, 0));
  }

  /** @returns {FabricInt} The model method `get length`: the length. */
  ['_model_get length']() {
    return FabricInt.from(this.length);
  }

  /** @returns {FabricInt} The model method `get size`: the size. */
  ['_model_get size']() {
    return FabricInt.from(this.size);
  }

  /**
   * The method `op []`, which a bracket form (`x[k]`) calls: the element at
   * the given index, or `void` if there is none: if the index is out of
   * range (negative included) or at a hole.
   *
   * @param {BaseFabricValue} key The index, an `int`.
   * @returns {?BaseFabricValue} The element, or `null` for `void`.
   * @throws {FlanRuntimeError} Thrown if `key` is not an `int`.
   */
  ['_model_op []'](key) {
    const index = this._prot_getIndexElseNull(key, this.length);

    return (index === null) ? null : this.#at(index);
  }

  /**
   * The model method `op [..]`, which the slice form `[<start>..<end>]`
   * calls: the array of the elements and holes of the indexes from `start`
   * through `end`, both included, or from `start` to the end with no `end`.
   * See `BaseFabricValue._prot_sliceRange()` for the bounds and their
   * clamping; a slice of the whole value is the value itself.
   *
   * @param {BaseFabricValue} start The start, a non-negative `int`.
   * @param {?BaseFabricValue} [end] The end, an `int` not less than the
   *   start, or `null` for none.
   * @returns {FabricArray} The slice.
   */
  ['_model_op [..]'](start, end = null) {
    return this.#sliced('op [..]', start, end);
  }

  /**
   * The model method `op [..!]`, which the slice form `[<start>..!<end>]`
   * calls: the array of the elements and holes of the indexes from `start`
   * up to but not including `end`, or from `start` to the end with no `end`.
   * As `op [..]` otherwise.
   *
   * @param {BaseFabricValue} start The start, a non-negative `int`.
   * @param {?BaseFabricValue} [end] The end, an `int` not less than the
   *   start, or `null` for none.
   * @returns {FabricArray} The slice.
   */
  ['_model_op [..!]'](start, end = null) {
    return this.#sliced('op [..!]', start, end);
  }

  /**
   * The method `op as`, an array's side of the coercion protocol (see the
   * intrinsics object's `infix as`): the array as a `string` (every element a
   * one-code-point `string`, joined), a `blob` (every element an `int` from `0`
   * through `255`, a byte), or a `record` (every element a record of exactly
   * the two properties `key`, a `symbol`, and `value`, the keys all different).
   * These are exact: an element which does not fit, including a hole, is an
   * error. Any other target is no answer.
   *
   * @param {BaseFabricValue} cls The target.
   * @returns {?BaseFabricValue} The converted value, or `null` (`void`) for
   *   no answer.
   * @throws {FlanRuntimeError} Thrown if the target is one of those
   *   three but an element does not fit it.
   */
  ['_model_op as'](cls) {
    switch (BaseFabricValue.typeNameOfClassElseNull(cls)) {
      case 'blob':   return this.#asBlob();
      case 'record': return this.#asRecord();
      case 'string': return this.#asString();
      default:       return null;
    }
  }

  /**
   * Gets the lengths of the pieces which this array is made of, in order, that
   * of a run of holes negated.
   *
   * @returns {Array<number>} The lengths.
   */
  _testing_pieceLengths() {
    const result = [];

    for (let at = 0; at < this.length;) {
      const { piece } = FabricArray.#pieceAt(this.#tree, at);

      result.push((piece instanceof HoleRun) ? -piece.length : piece.length);
      at += piece.length;
    }

    return result;
  }

  /**
   * Gets the element at an index, or `null` if it is a hole.
   *
   * @param {number} index The index, which must be in range.
   * @returns {?BaseFabricValue} The element, or `null`.
   */
  #at(index) {
    let tree = this.#tree;
    let at   = index;

    while (tree instanceof TreePair) {
      const left = tree.left;
      const mid  = left.length;

      if (at < mid) {
        tree = left;
      } else {
        at   -= mid;
        tree  = tree.right;
      }
    }

    return (tree instanceof HoleRun) ? null : tree[at];
  }

  /**
   * Converts this array to a `blob`, for `op as`.
   *
   * @returns {BaseFabricValue} The `blob`.
   * @throws {FlanRuntimeError} Thrown if an element is not a byte.
   */
  #asBlob() {
    const bytes = new Uint8Array(this.length);
    const items = this.items();

    while (items.next()) {
      const index   = items.index;
      const element = FabricArray.#elementForAs(items, 'Blob');
      const byte    = (element instanceof FabricInt) ? element.value : -1n;

      if ((byte < 0n) || (byte > 255n)) {
        throw FabricArray.#notConvertible('Blob',
          `element ${index} is not an \`int\` from 0 to 255`);
      }

      bytes[index] = Number(byte);
    }

    const FabricBlob = /** @type {*} */ (
      BaseFabricValue.classForTypeName('blob'));

    return new FabricBlob(bytes);
  }

  /**
   * Converts this array to a `record`, for `op as`.
   *
   * @returns {BaseFabricValue} The `record`.
   * @throws {FlanRuntimeError} Thrown if an element is not a
   *   `{ key, value }` record with a `symbol` key, or two have the same key.
   */
  #asRecord() {
    /** @type {Map<string, number>} Each key so far, to its element's index. */
    const indices = new Map();
    const entries = [];
    const items   = this.items();

    while (items.next()) {
      const index   = items.index;
      const element = FabricArray.#elementForAs(items, 'Record');
      const pair    = /** @type {*} */ (element);
      const key     = (element.typeName === 'record') && (pair.size === 2)
        ? pair.getElseNull('key')
        : null;
      const value   = (key === null) ? null : pair.getElseNull('value');

      if (value === null) {
        throw FabricArray.#notConvertible('Record',
          `element ${index} is not a \`{ key, value }\` record`);
      } else if (!(key instanceof FabricSymbol)) {
        throw FabricArray.#notConvertible('Record',
          `the \`key\` of element ${index} is not a \`symbol\``);
      }

      const name  = key.string;
      const first = indices.get(name);

      if (first !== undefined) {
        throw FabricArray.#notConvertible('Record',
          `elements ${first} and ${index} have the same \`key\``);
      }

      indices.set(name, index);
      entries.push([name, value]);
    }

    const FabricRecord = /** @type {*} */ (
      BaseFabricValue.classForTypeName('record'));

    return new FabricRecord(entries);
  }

  /**
   * Converts this array to a `string`, for `op as`.
   *
   * @returns {BaseFabricValue} The `string`.
   * @throws {FlanRuntimeError} Thrown if an element is not a
   *   one-code-point `string`, or if the string would be longer than a
   *   string may be.
   */
  #asString() {
    const max     = StringUtil.MAX_LENGTH;
    const items   = this.items();
    const builder = new TextBuilder();

    while (items.next()) {
      const index   = items.index;
      const element = FabricArray.#elementForAs(items, 'String');
      const string  = /** @type {*} */ (element);

      if ((element.typeName !== 'string') || (string.length !== 1)) {
        throw FabricArray.#notConvertible('String',
          `element ${index} is not a one-code-point \`string\``);
      } else if ((builder.length + string.text.length) > max) {
        // Past the bound on strings, which the engine would reach first.
        throw FlanRuntimeError.textTooLong(max);
      }

      builder.add(string.text);
    }

    const FabricString = /** @type {*} */ (
      BaseFabricValue.classForTypeName('string'));

    return new FabricString(builder.text);
  }

  /**
   * Makes a slice of this array, for `op [..]` and `op [..!]`: its elements
   * and holes from one index to another.
   *
   * @param {string} name The method's name.
   * @param {BaseFabricValue} start The start.
   * @param {?BaseFabricValue} end The end, or `null` for none.
   * @returns {FabricArray} The slice.
   */
  #sliced(name, start, end) {
    const length       = this.length;
    const { from, to } = this._prot_sliceRange(name, start, end, length);

    if ((from === 0) && (to === length)) {
      return this;
    }

    return FabricArray.#ofTree(FabricArray.#TREES.slice(this.#tree, from, to));
  }

  /**
   * Indicates whether the given elements occur in this array at an index,
   * which leaves room for all of them: each index holds an element (not a
   * hole) equal to the corresponding one.
   *
   * @param {FabricArray} search The elements, an array with no holes.
   * @param {number} at The index, in `0 <= at <= length - search.length`.
   * @returns {boolean} `true` iff so.
   */
  #matchesAt(search, at) {
    const mine   = this.items(at);
    const theirs = search.items();

    while (theirs.next()) {
      mine.next();

      if (!mine.element?.equals(
        /** @type {BaseFabricValue} */ (theirs.element))) {
        return false;
      }
    }

    return true;
  }

  /**
   * Makes an array of this one's elements and holes with the given changes:
   * at each index, the element given, or a hole for `null`; and as long as
   * the given length, with holes. Changes at indices in a row are made at once.
   * Where the result is equal to this array, it is this array, not a copy.
   *
   * @param {{ indices: Array<number>, values: Array<?BaseFabricValue> }}
   *   changes The changes: an element, or a hole (`null`), for each index.
   * @param {number} length The result's length, at least this array's and
   *   past every index changed.
   * @returns {FabricArray} The array.
   */
  #withChanges(changes, length) {
    const { indices, values } = changes;
    const count               = indices.length;
    let   changed             = (length !== this.length);

    for (let i = 0; !changed && (i < count); i++) {
      const element = values[i];
      const current = this.#at(indices[i]);

      changed = (element === null)
        ? (current !== null)
        : !current?.equals(element);
    }

    if (!changed) {
      return this;
    }

    const run  = new FabricArray.Builder();
    let   tree = this.#tree;

    for (let i = 0; i < count;) {
      const from = indices[i];

      do {
        const element = values[i];

        if (element === null) {
          run.addHoles(1);
        } else {
          run.addElement(element);
        }

        i++;
      } while ((i < count) && (indices[i] === (from + run.length)));

      tree = FabricArray.#treeWith(tree, from, run.build().#tree);
    }

    if (tree.length < length) {
      // What makes it longer is only holes.
      tree =
        FabricArray.#TREES.join(tree, new HoleRun(length - tree.length));
    }

    return FabricArray.#ofTree(tree);
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'array';

  /** @override */
  static IS_CONTAINER = true;

  /**
   * @type {number} The most elements, holes included, that an array can hold in
   * this implementation: 2^32 - 1, the most a JS array can hold (ECMA-262's
   * `ArrayCreate()`). Not a rule of the data model; a reader throws a syntax
   * error of its own for a longer array (which a hole run can make cheaply),
   * before storing the run or element that would make it.
   */
  static MAX_LENGTH = 2 ** 32 - 1;

  /**
   * @type {number} How many slots per element, at most, we visit the storage
   * by index rather than through `Object.keys()`: at this ratio or under,
   * visiting by index is the cheaper, or close to it. The ratio is based on
   * a measurement of V8 14.6 (Node 26, 2026), not on anything the language
   * guarantees. On that engine, visiting a slot by index cost about half a
   * nanosecond while V8 stored the array densely and 25 to 40 once it stored
   * it as a dictionary, and enumerating a present index cost 25 to 160.
   * Measure again before relying on these figures or changing the ratio.
   */
  static #SLOTS_PER_ELEMENT = 4;

  /**
   * @type {number} How many slots, beyond {@link #SLOTS_PER_ELEMENT} per
   * element, we visit the storage by index regardless, so that a short array
   * is never enumerated.
   */
  static #SLOTS_SLACK = 64;

  /**
   * @type {number} The most elements in one piece. With longer ones, finding an
   * element by its index takes fewer steps, and so does going through all of an
   * array; with shorter ones, there is less to copy for each array made of
   * another. The Rust implementation has the same, which was chosen by
   * measuring it there. In this one, as of V8 14.6 (Node 26, 2026), whole
   * programs took the same time within a few percent with 16, 32, 64, and 128,
   * but for a stack about 200 deep, which took a tenth more with 128, and
   * indexes at random in 1,000,000 elements, which took a twentieth more with
   * 16 and less with 128.
   */
  static #PIECE_LENGTH = 32;

  /**
   * @type {*} Tree which {@link #ofTree} is handing to the constructor, which
   * takes it over instead of copying, or `null` outside that handover.
   */
  static #adopted = null;

  /**
   * @type {ReadonlyArray<BaseFabricValue>} A piece of no elements, which empty
   * instances share.
   */
  static #EMPTY = Object.freeze([]);

  /** @type {Trees} The operations on arrays' trees, whose elements count. */
  static #TREES = new Trees({
    joinedElseNull: (piece, after) => FabricArray.#joinedElseNull(piece, after),
    partOf:         (piece, from, to) => FabricArray.#partOf(piece, from, to),
    countOf:        (piece) => (piece instanceof HoleRun) ? 0 : piece.length
  });

  /**
   * Gets the index an argument of the method `with` or `without` gives: an
   * `int` of at least `0`, which, as an index to set, must be less than
   * {@link FabricArray.MAX_LENGTH}.
   *
   * @param {string} name The method's name, for errors.
   * @param {number} position The argument's position, from `1`, for errors.
   * @param {BaseFabricValue} key The argument.
   * @returns {number} The index.
   * @throws {FlanRuntimeError} Thrown if `key` is not an `int`, is
   *   negative, or would make the array longer than it may be.
   */
  static #indexArg(name, position, key) {
    BaseFabricValue.mustBeValue(key);

    if (key.typeName !== 'int') {
      throw FlanRuntimeError.methodArgClass(
        name, position, 'Int', key.className);
    }

    const index = /** @type {bigint} */ (/** @type {*} */ (key).value);

    if (index < 0n) {
      throw FlanRuntimeError.methodArgNegative(name, position, index);
    } else if (index >= BigInt(FabricArray.MAX_LENGTH)) {
      throw FlanRuntimeError.arrayTooLong(FabricArray.MAX_LENGTH);
    }

    return Number(index);
  }

  /**
   * Gets a search method's sequence argument, which must be an array without
   * holes.
   *
   * @param {string} name The method's name, for an error.
   * @param {BaseFabricValue} arg The argument.
   * @returns {FabricArray} The argument.
   * @throws {FlanRuntimeError} Thrown if `arg` is not an array, or has a
   *   hole.
   */
  static #seqArg(name, arg) {
    if (!(arg instanceof FabricArray)) {
      throw FlanRuntimeError.methodArgClass(
        name, 1, 'Array', arg.className);
    } else if (arg.size !== arg.length) {
      const items = arg.items();

      while (items.next()) {
        if (items.element === null) {
          throw FlanRuntimeError.methodArgHole(name, 1, items.index);
        }
      }
    }

    return arg;
  }

  /**
   * Gets the current item's element, for an array's `op as`, which takes no
   * holes.
   *
   * @param {InstanceType<typeof FabricArray.ItemCursor>} items The items,
   *   at an item.
   * @param {string} toClassName The name of the class converted to, for an
   *   error.
   * @returns {BaseFabricValue} The element.
   * @throws {FlanRuntimeError} Thrown if the item is a run of holes.
   */
  static #elementForAs(items, toClassName) {
    const element = items.element;

    if (element === null) {
      throw FabricArray.#notConvertible(toClassName,
        `element ${items.index} is a hole`);
    }

    return element;
  }

  /**
   * Makes the error for an array which cannot be converted to a class, for
   * `op as`.
   *
   * @param {string} toClassName The class's name.
   * @param {string} why Why not.
   * @returns {FlanRuntimeError} The error.
   */
  static #notConvertible(toClassName, why) {
    return FlanRuntimeError.cannotConvertExactly('Array', toClassName, why);
  }

  /**
   * Makes one piece of two, if they are of one kind and it would not be too
   * long.
   *
   * @param {HoleRun|ReadonlyArray<BaseFabricValue>} piece The first.
   * @param {HoleRun|ReadonlyArray<BaseFabricValue>} after The one after it.
   * @returns {?(HoleRun|ReadonlyArray<BaseFabricValue>)} The piece, or `null`.
   */
  static #joinedElseNull(piece, after) {
    const length = piece.length + after.length;

    if (piece instanceof HoleRun) {
      return (after instanceof HoleRun) ? new HoleRun(length) : null;
    } else if ((after instanceof HoleRun)
        || (length > FabricArray.#PIECE_LENGTH)) {
      return null;
    }

    const result = new Array(length);
    const mid    = piece.length;

    for (let i = 0; i < mid; i++) {
      result[i] = piece[i];
    }

    for (let i = mid; i < length; i++) {
      result[i] = after[i - mid];
    }

    return Object.freeze(result);
  }

  /**
   * Makes an instance of a tree.
   *
   * @param {*} tree The tree.
   * @returns {FabricArray} The instance.
   */
  static #ofTree(tree) {
    FabricArray.#adopted = tree;

    return new FabricArray(tree);
  }

  /**
   * Makes a piece of part of one.
   *
   * @param {HoleRun|ReadonlyArray<BaseFabricValue>} piece The one.
   * @param {number} from The index to start at.
   * @param {number} to The index to stop before.
   * @returns {HoleRun|ReadonlyArray<BaseFabricValue>} The piece.
   */
  static #partOf(piece, from, to) {
    const length = to - from;

    if (piece instanceof HoleRun) {
      return new HoleRun(length);
    }

    const result = new Array(length);

    for (let i = 0; i < length; i++) {
      result[i] = piece[from + i];
    }

    return Object.freeze(result);
  }

  /**
   * Finds the piece of a tree which holds an index.
   *
   * @param {*} tree The tree.
   * @param {number} index The index, which must be in range.
   * @returns {{ piece: (HoleRun|ReadonlyArray<BaseFabricValue>),
   *   start: number }} The piece, and the index in the tree of its first item.
   */
  static #pieceAt(tree, index) {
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
   * Makes a piece of a short JS array, as most are, if every slot of it holds a
   * `FabricValue`.
   *
   * @param {ReadonlyArray<*>} source The array.
   * @returns {?ReadonlyArray<BaseFabricValue>} The piece, or `null` if a slot
   *   does not.
   */
  static #pieceOfElseNull(source) {
    const length = source.length;

    if (length === 0) {
      return FabricArray.#EMPTY;
    }

    const result = new Array(length);

    for (let i = 0; i < length; i++) {
      const element = source[i];

      if (!(element instanceof BaseFabricValue)) {
        return null;
      }

      result[i] = element;
    }

    return Object.freeze(result);
  }

  /**
   * Makes a tree of the elements and holes of a JS array, checking that each
   * present index holds a `FabricValue`. We visit the array by index while it
   * is dense enough, and through `Object.keys()` from the first point it is
   * not, so this takes time in proportion to the elements.
   *
   * @param {ReadonlyArray<*>} source The array.
   * @returns {*} The tree.
   */
  static #treeOf(source) {
    const length = source.length;

    if (length <= FabricArray.#PIECE_LENGTH) {
      const piece = FabricArray.#pieceOfElseNull(source);

      if (piece !== null) {
        return piece;
      }
    }

    const builder = new FabricArray.Builder();
    let   size    = 0;
    let   index   = 0;

    for (; index < length; index++) {
      const element = source[index];

      if ((element !== undefined) || (index in source)) {
        builder.addElement(element);
        size++;
      } else if (index > ((FabricArray.#SLOTS_PER_ELEMENT * size)
          + FabricArray.#SLOTS_SLACK)) {
        break;
      } else {
        builder.addHoles(1);
      }
    }

    if (index < length) {
      // Sparse: the rest by present index. The keys come in index order, the
      // indices first, so the first that is not an index ends them.
      const keys = Object.keys(source);

      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const at  = Number(key);

        if (!(Number.isInteger(at) && (at < length) && (String(at) === key))) {
          break;
        } else if (at > index) {
          builder.addHoles(at - builder.length);
          builder.addElement(source[at]);
        }
      }

      builder.addHoles(length - builder.length);
    }

    return builder.build().#tree;
  }

  /**
   * Makes a tree of another's elements and holes with a run of others in place
   * of those from an index on. If the index is past the end, there are holes
   * from the end up to it.
   *
   * @param {*} tree The tree.
   * @param {number} from The index.
   * @param {*} run The others, a tree of at least one.
   * @returns {*} The tree made.
   */
  static #treeWith(tree, from, run) {
    const length = tree.length;
    const to     = from + run.length;

    if (Array.isArray(run)) {
      // Elements in place of others in one piece leave each piece as long as it
      // is.
      const { piece, start } = FabricArray.#pieceAt(tree, from);

      if (Array.isArray(piece) && (to <= (start + piece.length))) {
        const changed = [...piece];

        for (let i = 0; i < run.length; i++) {
          changed[(from - start) + i] = run[i];
        }

        return FabricArray.#TREES.withPiece(tree, from, Object.freeze(changed));
      }
    }

    const trees  = FabricArray.#TREES;
    let   result = run;

    if (from > length) {
      result = trees.join(new HoleRun(from - length), result);
    }

    if ((from > 0) && (length > 0)) {
      result = trees.join(
        trees.slice(tree, 0, Math.min(from, length)), result);
    }

    return (to < length)
      ? trees.join(result, trees.slice(tree, to, length))
      : result;
  }

  /**
   * Changes to make to an array, for {@link #withChanges}: an element, or a
   * hole (`null`), for each of some indices, the last one given for an index
   * winning. Not frozen: an instance is a stateful handle, not a piece of
   * data.
   */
  static #Changes = class Changes {
    /** @type {Array<number>} The indices, each once, in first-given order. */
    indices = [];

    /** @type {Array<?BaseFabricValue>} The change at each index, in step. */
    values = [];

    /** @type {Map<number, number>} Each index's place in the lists. */
    #places = new Map();

    /**
     * Sets the change at an index, replacing any given before.
     *
     * @param {number} index The index.
     * @param {?BaseFabricValue} value The element, or `null` for a hole.
     */
    set(index, value) {
      const place = this.#places.get(index);

      if (place === undefined) {
        this.#places.set(index, this.indices.length);
        this.indices.push(index);
        this.values.push(value);
      } else {
        this.values[place] = value;
      }
    }

    static {
      Object.freeze(this);
    }
  };

  /**
   * Builder of an array from its elements and runs of holes, in order, in time
   * and memory in proportion to the elements and runs however long the array.
   * Not frozen: an instance is a stateful handle, not a piece of data. A reader
   * checks a run against {@link FabricArray.MAX_LENGTH} before adding it, so as
   * to report the error its own way; the builder throws an argument error for
   * one that would pass the limit.
   */
  static Builder = class Builder {
    /**
     * @type {*} The tree of what came before {@link #pieces}, if an array has
     * been added whole, or `null`.
     */
    #before = null;

    /**
     * @type {?Array<HoleRun|ReadonlyArray<BaseFabricValue>>} The pieces after
     * that and before {@link #last}, no two in a row of them runs of holes, or
     * `null` if there are none.
     */
    #pieces = null;

    /**
     * @type {Array<BaseFabricValue>} The elements after those, fewer than a
     * piece can hold.
     */
    #last = [];

    /** @type {number} The length so far, holes included. */
    #length = 0;

    /** @returns {number} The length so far, holes included. */
    get length() {
      return this.#length;
    }

    /**
     * Appends an array's elements and runs of holes, in order: a hole stays a
     * hole.
     *
     * @param {FabricArray} array The array.
     */
    addArray(array) {
      if (!(array instanceof FabricArray)) {
        throw FlanArgError.mustBe('array', 'FabricArray');
      } else if (array.length > (FabricArray.MAX_LENGTH - this.#length)) {
        throw FlanArgError.mustBeAtMost(
          'length', FabricArray.MAX_LENGTH, this.#length + array.length);
      }

      this.#before  = FabricArray.#TREES.join(this.#takeTree(), array.#tree);
      this.#length += array.length;
    }

    /**
     * Appends an element.
     *
     * @param {BaseFabricValue} element The element.
     */
    addElement(element) {
      if (!(element instanceof BaseFabricValue)) {
        throw FlanArgError.mustBe('element', 'FabricValue');
      } else if (this.#length === FabricArray.MAX_LENGTH) {
        throw FlanArgError.mustBeAtMost(
          'length', FabricArray.MAX_LENGTH, this.#length + 1);
      }

      this.#length++;
      this.#last.push(element);

      if (this.#last.length === FabricArray.#PIECE_LENGTH) {
        this.#finishLast();
      }
    }

    /**
     * Appends a run of holes, in constant time.
     *
     * @param {number} count The count, a non-negative integer.
     */
    addHoles(count) {
      if (!Number.isSafeInteger(count) || (count < 0)) {
        throw FlanArgError.mustBeNonNegativeInteger('count', count);
      } else if (count > (FabricArray.MAX_LENGTH - this.#length)) {
        throw FlanArgError.mustBeAtMost(
          'length', FabricArray.MAX_LENGTH, this.#length + count);
      } else if (count === 0) {
        return;
      }

      this.#length += count;
      this.#finishLast();

      const pieces = (this.#pieces ??= []);
      const at     = pieces.length - 1;
      const before = pieces[at];

      if (before instanceof HoleRun) {
        pieces[at] = new HoleRun(before.length + count);
      } else {
        pieces.push(new HoleRun(count));
      }
    }

    /**
     * Makes the array built so far, and empties this builder for reuse.
     *
     * @returns {FabricArray} The array.
     */
    build() {
      const result = FabricArray.#ofTree(this.#takeTree());

      this.#before = null;
      this.#length = 0;

      return result;
    }

    /**
     * Makes a piece of the last elements, if there are any.
     */
    #finishLast() {
      if (this.#last.length !== 0) {
        (this.#pieces ??= []).push(this.#takeLast());
      }
    }

    /**
     * Makes a piece of the last elements, and leaves none.
     *
     * @returns {ReadonlyArray<BaseFabricValue>} The piece.
     */
    #takeLast() {
      const last = this.#last;

      this.#last = [];

      // A copy, which holds exactly its elements: on V8 14.6 (Node 26, 2026),
      // an array of three which was grown took 184 bytes, and a copy 72.
      return Object.freeze([...last]);
    }

    /**
     * Makes a tree of all there is so far, and leaves none of it in
     * {@link #pieces} or {@link #last}.
     *
     * @returns {*} The tree.
     */
    #takeTree() {
      const trees  = FabricArray.#TREES;
      const before = this.#before ?? FabricArray.#EMPTY;

      if (this.#pieces === null) {
        return (this.#last.length === 0)
          ? before
          : trees.join(before, this.#takeLast());
      }

      this.#finishLast();

      const pieces = this.#pieces;

      this.#pieces = null;

      return trees.join(before, trees.ofPieces(pieces));
    }

    static {
      Object.freeze(this);
    }
  };

  /**
   * Cursor over an array's items, made by {@link FabricArray#items}: each
   * element, and each maximal run of holes, in index order. Each call to {@link
   * #next} moves to the next item, after which {@link #index}, {@link
   * #element}, and {@link #holeCount} describe it. Visiting every item takes
   * time in proportion to the elements and runs, however long the array.
   * Starting partway does not visit the items before it. Not frozen: an
   * instance is a stateful handle, not a piece of data.
   */
  static ItemCursor = class ItemCursor {
    /** @type {*} The array's tree. */
    #source;

    /**
     * @type {ReadonlyArray<BaseFabricValue>} The piece of elements we are in,
     * or one of none if we are at the end of a piece.
     */
    #piece = FabricArray.#EMPTY;

    /** @type {number} The place in {@link #piece} of the next element. */
    #place = 0;

    /** @type {number} The index just past the current item. */
    #end;

    /** @type {number} The index of the current item's first slot. */
    #index = -1;

    /** @type {?BaseFabricValue} The current element, or `null`. */
    #element = null;

    /** @type {number} The current run's count of holes, or `0`. */
    #holeCount = 0;

    /**
     * Constructs an instance, before the first item.
     *
     * @param {FabricArray} array The array.
     * @param {number} from The index to start at, in `0 <= from <= length`.
     */
    constructor(array, from) {
      this.#source = array.#tree;
      this.#end  = from;
    }

    /**
     * @returns {?BaseFabricValue} The current item's element, or `null` if
     * the item is a run of holes.
     */
    get element() {
      return this.#element;
    }

    /**
     * @returns {number} The current item's count of holes, or `0` if the
     * item is an element.
     */
    get holeCount() {
      return this.#holeCount;
    }

    /**
     * @returns {number} The index of the current item: an element's index,
     * or a run's first. After the last item, the array's length.
     */
    get index() {
      return this.#index;
    }

    /**
     * Moves to the next item.
     *
     * @returns {boolean} `true` if there is one, `false` if the items are
     *   used up.
     */
    next() {
      const at = this.#end;

      this.#index = at;

      if (this.#place === this.#piece.length) {
        this.#element   = null;
        this.#holeCount = 0;

        if (at === this.#source.length) {
          return false;
        }

        const { piece, start } = FabricArray.#pieceAt(this.#source, at);

        if (piece instanceof HoleRun) {
          this.#end       = start + piece.length;
          this.#holeCount = this.#end - at;
          return true;
        }

        this.#piece = piece;
        this.#place = at - start;
      }

      this.#element = this.#piece[this.#place];
      this.#place++;
      this.#end = at + 1;

      return true;
    }

    /**
     * Moves as {@link #next} does, but first passes over what comes next in
     * both this cursor's array and another's, as {@link #passShared} does.
     *
     * @param {ItemCursor} other The cursor over the other.
     * @returns {boolean} `true` if there is a next item, `false` if the items
     *   are used up.
     */
    nextUnshared(other) {
      this.passShared(other);
      return this.next();
    }

    /**
     * Passes over what comes next in both this cursor's array and another's, if
     * it is the same storage at the same place, as most of an array made out of
     * another is. What it passes over is equal in the two.
     *
     * @param {ItemCursor} other The cursor over the other. It is moved too.
     * @returns {number} How many slots were passed over.
     */
    passShared(other) {
      const from = this.#end;

      // What is shared starts with a piece.
      if ((this.#place !== this.#piece.length) || (from !== other.#end)) {
        return 0;
      }

      const length = Math.min(this.#source.length, other.#source.length);
      let   at     = from;

      while (at < length) {
        const count = Trees.sharedAt(this.#source, other.#source, at);

        if (count === 0) {
          break;
        }

        at += count;
      }

      this.#end  = at;
      other.#end = at;

      return at - from;
    }

    /**
     * Moves to the item which covers an index, if the current one does not.
     * This is one step after another.
     *
     * @param {number} index The index, which is less than the array's length
     *   and not before the current item.
     */
    nextTo(index) {
      while (this.#end <= index) {
        this.next();
      }
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    this._prot_register();
    this._prot_variadic('append');
    this._prot_variadic('concat');
    this._prot_variadic('overlay');
    this._prot_variadic('with');
    this._prot_variadic('without');
    this._prot_optArgs('op [..]', 1);
    this._prot_optArgs('op [..!]', 1);
    this._prot_keywordArgs('locate', ['from']);
    this._prot_keywordArgs('locateLast', ['from']);
    this._prot_keywordArgs('locateLastSeq', ['from']);
    this._prot_keywordArgs('locateSeq', ['from']);
    Object.freeze(this);
  }
}
