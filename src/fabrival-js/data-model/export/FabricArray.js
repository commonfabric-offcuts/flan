import { FabrivalArgError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { Coercion } from '#x/Coercion';
import { FabricBoolean } from '#x/FabricBoolean';
import { FabricFunction } from '#x/FabricFunction';
import { FabricInt } from '#x/FabricInt';
import { FabricSymbol } from '#x/FabricSymbol';

/**
 * A `FabricValue` of type `array`: an ordered sequence of elements, each a
 * `FabricValue`, some of whose indices may be holes. Holes count toward
 * `length` but not `size`, and indexing one is an error.
 *
 * The elements are stored as the Common Fabric `labs` data model stores a
 * plain array: a frozen JS array in which a hole is an absent index. Such an
 * array may be billions of slots long and hold a handful of elements, so the
 * cost of every operation here is in proportion to the elements and the runs
 * of holes between them, never to the length:
 *
 * * Only this class touches the storage. Everything else visits an array
 *   through {@link #items}, which yields each element and each maximal run of
 *   holes in order, or reads one index with {@link #getElseNull}.
 * * Nothing here applies a JS builtin that walks every index (`forEach`,
 *   `slice`, spread, `for...of`, `Array.from`, and the like) to the storage,
 *   since those cost per slot or turn holes into `undefined`; the linter
 *   checks this file for them. We visit the storage by index while it is
 *   dense, and through `Object.keys()` (present indices only) once it is
 *   sparse.
 * * An array with holes is built with {@link FabricArray.Builder}, which takes
 *   a run of holes as a count, or from a JS array with holes, which is copied
 *   by its present indices.
 */
export class FabricArray extends BaseFabricValue {
  /**
   * @type {ReadonlyArray<BaseFabricValue>} The storage: each element at its
   * index, a hole an absent index. Frozen.
   */
  #elements;

  /** @type {number} The count of elements, holes excluded. */
  #size;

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
      // Storage handed over by `#fromStorage()`, checked and frozen.
      FabricArray.#adopted = null;
      this.#elements       = elements;
      this.#size           = FabricArray.#adoptedSize;
      return;
    } else if (!Array.isArray(elements)) {
      throw FabrivalArgError.mustBe('elements', 'Array');
    } else if (elements.length === 0) {
      this.#elements = FabricArray.#EMPTY;
      this.#size     = 0;
      return;
    }

    const storage = [];

    this.#size     = FabricArray.#copyPresent(elements, storage);
    this.#elements = Object.freeze(FabricArray.#fitted(storage, this.#size));
  }

  //
  // Instance members
  //

  /** @returns {number} The length, holes included. */
  get length() {
    return this.#elements.length;
  }

  /** @returns {number} The count of elements, holes excluded. */
  get size() {
    return this.#size;
  }

  /**
   * Gets the element at the given index, or `null` if the index is a hole.
   *
   * @param {number} index The index, an integer from `0` through `length - 1`.
   * @returns {?BaseFabricValue} The element, or `null`.
   */
  getElseNull(index) {
    if (!Number.isSafeInteger(index) || (index < 0)) {
      throw FabrivalArgError.mustBeNonNegativeInteger('index', index);
    } else if (index >= this.#elements.length) {
      throw FabrivalArgError.mustBeAtMost(
        'index', this.#elements.length - 1, index);
    }

    return this.#elements[index] ?? null;
  }

  /**
   * Makes a cursor over this array's items, in order: each element, and each
   * maximal run of holes, as one item. See {@link FabricArray.ItemCursor}.
   *
   * @returns {InstanceType<typeof FabricArray.ItemCursor>} The cursor.
   */
  items() {
    return new FabricArray.ItemCursor(this);
  }

  /**
   * Equal by the intra-type rule if the two are at every index: a hole is
   * equal to a hole and to no element, and two elements are as their own
   * comparison has it. See {@link #_impl_compareIntraType}, which this is the
   * like of, for the shape and the walk.
   *
   * @override
   */
  _impl_equalsIntraType(other) {
    const that   = /** @type {FabricArray} */ (other);
    const length = this.length;

    if (that.length !== length) {
      throw FabrivalRuntimeError.cannotCompareLengths(length, that.length);
    }

    const mine   = this.items();
    const theirs = that.items();
    let   at     = 0;
    let   result = true;

    try {
      mine.next();
      theirs.next();

      while (at < length) {
        // Move each cursor to the item which covers the index `at`.
        while ((mine.index + Math.max(mine.holeCount, 1)) <= at) {
          mine.next();
        }

        while ((theirs.index + Math.max(theirs.holeCount, 1)) <= at) {
          theirs.next();
        }

        const element      = mine.element;
        const theirElement = theirs.element;

        if ((element === null) && (theirElement === null)) {
          // Holes in both, to the end of the shorter run.
          at = Math.min(
            mine.index + mine.holeCount, theirs.index + theirs.holeCount);
          continue;
        }

        if ((element === null) || (theirElement === null)) {
          result = false;
        } else if (!element.equalsIntraType(theirElement)) {
          // Not `result &&= ...`: the elements are compared whatever an
          // earlier index's answer, for their shapes.
          result = false;
        }

        at++;
      }
    } catch (e) {
      throw FabrivalRuntimeError.inComparedPart(e, `[${at}]`);
    }

    return result;
  }

  /**
   * Index by index, by the intra-type rule: the first index at which the two
   * are not equal decides, a hole being before any element and two elements
   * being as their own comparison has it, so that the arrays are unordered
   * if those two elements are. The length is the array's shape: two of
   * different lengths are an error, as are two with elements of different
   * shapes at an index, so every index is visited, whatever an earlier one
   * decided. Like {@link #_impl_compare}, this visits the two arrays' items
   * in step, so a run of holes in both costs one step however long it is.
   *
   * @override
   */
  _impl_compareIntraType(other) {
    const that   = /** @type {FabricArray} */ (other);
    const length = this.length;

    if (that.length !== length) {
      throw FabrivalRuntimeError.cannotCompareLengths(length, that.length);
    }

    const mine   = this.items();
    const theirs = that.items();
    let   at     = 0;
    let   result = 0;

    try {
      mine.next();
      theirs.next();

      while (at < length) {
        // Move each cursor to the item which covers the index `at`.
        while ((mine.index + Math.max(mine.holeCount, 1)) <= at) {
          mine.next();
        }

        while ((theirs.index + Math.max(theirs.holeCount, 1)) <= at) {
          theirs.next();
        }

        const element      = mine.element;
        const theirElement = theirs.element;

        if ((element === null) && (theirElement === null)) {
          // Holes in both, to the end of the shorter run.
          at = Math.min(
            mine.index + mine.holeCount, theirs.index + theirs.holeCount);
          continue;
        }

        let one;

        if (element === null) {
          one = -1;
        } else if (theirElement === null) {
          one = 1;
        } else {
          one = element.compareIntraType(theirElement);
        }

        // The first answer which is not "equal" is the arrays', `NaN`
        // (unordered) included.
        if (result === 0) {
          result = one;
        }

        at++;
      }
    } catch (e) {
      throw FabrivalRuntimeError.inComparedPart(e, `[${at}]`);
    }

    return result;
  }

  /** @override */
  _impl_equals(other) {
    const that   = /** @type {FabricArray} */ (other);
    const theirs = that.#elements;

    if ((this.#elements.length !== theirs.length)
        || (this.#size !== that.#size)) {
      return false;
    }

    // Same length and size, so the holes match if each element of this one
    // has an equal element at its index in the other.
    const items = this.items();

    while (items.next()) {
      const element = items.element;

      if (element !== null) {
        const theirElement = theirs[items.index];

        if ((theirElement === undefined)
            || !element.equals(theirElement)) {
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
   * it is.
   *
   * @override
   */
  _impl_compare(other) {
    const that   = /** @type {FabricArray} */ (other);
    const mine   = this.items();
    const theirs = that.items();
    const length = Math.min(this.length, that.length);
    let   at     = 0;

    mine.next();
    theirs.next();

    while (at < length) {
      // Move each cursor to the item which covers the index `at`.
      while ((mine.index + Math.max(mine.holeCount, 1)) <= at) {
        mine.next();
      }

      while ((theirs.index + Math.max(theirs.holeCount, 1)) <= at) {
        theirs.next();
      }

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
   * @throws {FabrivalRuntimeError} Thrown if the result would be longer than
   *   an array may be.
   */
  _model_append(...items) {
    if (items.length === 0) {
      return this;
    } else if ((this.length + items.length) > FabricArray.MAX_LENGTH) {
      throw FabrivalRuntimeError.arrayTooLong(FabricArray.MAX_LENGTH);
    }

    const builder = new FabricArray.Builder();

    builder.addArray(this);

    for (let i = 0; i < items.length; i++) {
      builder.addElement(items[i]);
    }

    return builder.build();
  }

  /**
   * The method `concat`: makes an array of this one's elements and holes
   * followed by those of each argument, in order. It takes any number of
   * arguments, none included (see `BaseFabricValue._prot_variadic()`), each
   * an `array`, or a value which converts to one by the coercion protocol
   * (`Coercion.spreadArrayOf()`), as a spread's value does: so an array
   * literal's spread of a `string`, a `blob`, or a `record` spreads its
   * elements. A hole stays a hole, and adjacent runs of holes join, so the
   * time taken is in proportion to the elements and runs, however long the
   * arrays. Where the result is equal to one of the arrays given (when every
   * other one is empty), it is that array, not a copy.
   *
   * @param {...BaseFabricValue} arrays The arrays to follow this one, or
   *   values which convert to arrays.
   * @returns {FabricArray} The concatenation.
   * @throws {FabrivalRuntimeError} Thrown if an argument is not an `array`
   *   and does not convert to one (the conversion's error, located at the
   *   argument), or if the result would be longer than an array may be.
   */
  _model_concat(...arrays) {
    // A program's values, so checked: what they are is not known by
    // construction.
    let length   = this.length;
    let count    = (length === 0) ? 0 : 1;

    /** @type {?FabricArray} The one non-empty array so far, if just one. */
    let nonEmpty = (length === 0) ? null : this;

    /** @type {Array<FabricArray>} The arguments, each as an array. */
    const pieces = [];

    for (let i = 0; i < arrays.length; i++) {
      const array = FabricArray.#spreadArg(arrays[i], 'concat', i + 1);

      if (array.length !== 0) {
        nonEmpty = array;
        count++;
      }

      length += array.length;
      pieces.push(array);
    }

    if (count === 0) {
      return this;
    } else if (count === 1) {
      // Every other array is empty: the result is the one which is not.
      return /** @type {FabricArray} */ (nonEmpty);
    } else if (length > FabricArray.MAX_LENGTH) {
      throw FabrivalRuntimeError.arrayTooLong(FabricArray.MAX_LENGTH);
    }

    const builder = new FabricArray.Builder();

    builder.addArray(this);

    for (let i = 0; i < pieces.length; i++) {
      builder.addArray(pieces[i]);
    }

    return builder.build();
  }


  /**
   * The method `filter`: makes an array of the elements for which the given
   * function, called once for each element in order of index with two
   * arguments, the index (an `int`) and the element, yields `true`, in their
   * order and with no holes, so that indices are renumbered. Holes are
   * skipped; the function must yield a `boolean`, anything else (`void`
   * included) being an error. The function is called as any call is (see
   * `FabricFunction.call()`), and an escape from it passes through. The
   * array is walked once; where nothing is left out and there are no holes,
   * the result is this array, not a copy.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {FabricArray} The array.
   * @throws {FabrivalRuntimeError} Thrown if `fn` is not a function, if a
   *   result is not a `boolean`, or by a call of it.
   */
  _model_filter(fn) {
    const func    = FabricFunction.mustBeFunctionArg('filter', 1, fn);
    const items   = this.items();
    const kept    = [];
    let   changed = false;

    while (items.next()) {
      const element = items.element;

      if (element === null) {
        changed = true;
      } else {
        const result = func.call([FabricInt.from(items.index), element]);

        if (FabricBoolean.valueOfFunctionResult('filter', result)) {
          kept.push(element);
        } else {
          changed = true;
        }
      }
    }

    return changed ? new FabricArray(kept) : this;
  }

  /**
   * The method `forEach`: calls the given function once for each element,
   * in order of index, with two arguments, the index (an `int`) and the
   * element; holes are skipped. The function is called as any call is (see
   * `FabricFunction.call()`), so it must take two arguments, and an escape
   * from it (such as `break` or `return`) passes through. The result is
   * `void`.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {null} `null`, for `void`.
   * @throws {FabrivalRuntimeError} Thrown if `fn` is not a function, or by a
   *   call of it.
   */
  _model_forEach(fn) {
    const func  = FabricFunction.mustBeFunctionArg('forEach', 1, fn);
    const items = this.items();

    while (items.next()) {
      const element = items.element;

      if (element !== null) {
        func.call([FabricInt.from(items.index), element]);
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
    const indices = [];
    const items   = this.items();

    while (items.next()) {
      if (items.element !== null) {
        indices.push(FabricInt.from(items.index));
      }
    }

    return new FabricArray(indices);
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
    const elements = this.#elements;
    const last     = elements[elements.length - 1];

    return FabricBoolean.from((last !== undefined) && last.equals(item));
  }

  /**
   * The method `endsWithSeq`: whether this array ends with the elements of
   * the given one, a hole in this array matching nothing. Every array ends
   * with the empty array.
   *
   * @param {BaseFabricValue} seq The array to look for, which has no holes.
   * @returns {FabricBoolean} The answer.
   * @throws {FabrivalRuntimeError} Thrown if `seq` is not an array without
   *   holes.
   */
  _model_endsWithSeq(seq) {
    const search = FabricArray.#seqArg('endsWithSeq', seq);
    const at     = this.#elements.length - search.length;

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
   * @throws {FabrivalRuntimeError} Thrown if `from` is not an `int`.
   */
  _model_locate(item, keywords = null) {
    const from  = this._prot_searchFrom(keywords, this.length, 0);
    const items = this.items();

    while (items.next()) {
      const element = items.element;

      if ((element !== null) && (items.index >= from)
          && element.equals(item)) {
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
   * @throws {FabrivalRuntimeError} Thrown if `from` is not an `int`.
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
   * @throws {FabrivalRuntimeError} Thrown if `seq` is not an array without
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

    const items  = this.items();
    let   result = null;

    while (items.next() && (items.index <= last)) {
      if ((items.element !== null) && this.#matchesAt(search, items.index)) {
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
   * @throws {FabrivalRuntimeError} Thrown if `seq` is not an array without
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

    const items = this.items();

    while (items.next() && (items.index <= last)) {
      if ((items.element !== null) && (items.index >= from)
          && this.#matchesAt(search, items.index)) {
        return FabricInt.from(items.index);
      }
    }

    return null;
  }

  /**
   * The method `map`: makes an array of the results of calling the given
   * function once for each element, in order of index, with two arguments,
   * the index (an `int`) and the element, each result at its element's
   * index. Holes are skipped and stay holes, and a result of `void` makes a
   * hole. The function is called as any call is (see
   * `FabricFunction.call()`), and an escape from it passes through. The
   * array is walked once; where every result is the very element it was
   * called with, the result is this array, not a copy.
   *
   * @param {BaseFabricValue} fn The function.
   * @returns {FabricArray} The array.
   * @throws {FabrivalRuntimeError} Thrown if `fn` is not a function, or by a
   *   call of it.
   */
  _model_map(fn) {
    const func    = FabricFunction.mustBeFunctionArg('map', 1, fn);
    const items   = this.items();
    const builder = new FabricArray.Builder();
    let   changed = false;

    while (items.next()) {
      const element = items.element;

      if (element === null) {
        builder.addHoles(items.holeCount);
      } else {
        const result = func.call([FabricInt.from(items.index), element]);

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
   * @throws {FabrivalRuntimeError} Thrown if an argument is not an `array`.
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
        throw FabrivalRuntimeError.methodArgType(
          'overlay', i + 1, 'array', array.typeName);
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
   * that index with no element, a hole there, as {@link #_model_without}
   * makes. Where the result is equal to this array, it is this array, not a
   * copy.
   *
   * @param {...BaseFabricValue} args The arguments: index and element
   *   alternating, or one index.
   * @returns {FabricArray} The array.
   * @throws {FabrivalRuntimeError} Thrown if there is an odd number of
   *   arguments other than one, if an index is not an `int` or is negative,
   *   or if the result would be longer than an array may be.
   */
  _model_with(...args) {
    // A program's values, so checked: what they are is not known by
    // construction.
    if (args.length === 1) {
      return this._model_without(args[0]);
    } else if ((args.length % 2) !== 0) {
      throw FabrivalRuntimeError.methodArgsUnpaired(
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
   * @throws {FabrivalRuntimeError} Thrown if an index is not an `int` or is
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
    const first = this.#elements[0];

    return FabricBoolean.from((first !== undefined) && first.equals(item));
  }

  /**
   * The method `startsWithSeq`: whether this array starts with the elements
   * of the given one, a hole in this array matching nothing. Every array
   * starts with the empty array.
   *
   * @param {BaseFabricValue} seq The array to look for, which has no holes.
   * @returns {FabricBoolean} The answer.
   * @throws {FabrivalRuntimeError} Thrown if `seq` is not an array without
   *   holes.
   */
  _model_startsWithSeq(seq) {
    const search = FabricArray.#seqArg('startsWithSeq', seq);

    return FabricBoolean.from((search.length <= this.#elements.length)
      && this.#matchesAt(search, 0));
  }

  /**
   * The method `op ?[]`, which a bracket form (`x[k]`) calls in a position
   * which accepts `void`: the element at the given index, or `void` if there
   * is none: if the index is out of range (negative included) or at a hole.
   * The lookup of `op []`, with `void` in place of those errors.
   *
   * @param {BaseFabricValue} key The index, an `int`.
   * @returns {?BaseFabricValue} The element, or `null` for `void`.
   * @throws {FabrivalRuntimeError} Thrown if `key` is not an `int`.
   */
  ['_model_op ?[]'](key) {
    const elements = this.#elements;
    const index    = this._prot_getIndexElseNull(key, elements.length);

    return (index === null) ? null : (elements[index] ?? null);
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
   * Gets the element at the given index.
   *
   * @param {BaseFabricValue} key The index, an `int`.
   * @returns {BaseFabricValue} The element.
   * @throws {FabrivalRuntimeError} Thrown if the index is out of range or at a
   *   hole.
   */
  ['_model_op []'](key) {
    const index  = this._prot_indexFromKey(key, this.#elements.length);
    const result = this.#elements[index];

    if (result === undefined) {
      throw FabrivalRuntimeError.indexIsHole(index);
    }

    return result;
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
   * The method `op as`, an array's side of the coercion protocol (see
   * `Coercion.coerce()`): the array as a `string` (every element a
   * one-code-point `string`, joined), a `blob` (every element an `int` from
   * `0` through `255`, a byte), or a `record` (every element a record of
   * exactly the two properties `key`, a `symbol`, and `value`, the keys
   * all different). These are exact: an element which does not fit,
   * including a hole, is an error. Any other target is no answer.
   *
   * @param {BaseFabricValue} type The target.
   * @returns {?BaseFabricValue} The converted value, or `null` (`void`) for
   *   no answer.
   * @throws {FabrivalRuntimeError} Thrown if the target is one of those
   *   three but an element does not fit it.
   */
  ['_model_op as'](type) {
    if (!(type instanceof FabricSymbol)) {
      return null;
    }

    switch (type.string) {
      case 'blob':   return this.#asBlob();
      case 'record': return this.#asRecord();
      case 'string': return this.#asString();
      default:       return null;
    }
  }

  /**
   * Converts this array to a `blob`, for `op as`.
   *
   * @returns {BaseFabricValue} The `blob`.
   * @throws {FabrivalRuntimeError} Thrown if an element is not a byte.
   */
  #asBlob() {
    const bytes = new Uint8Array(this.#elements.length);
    const items = this.items();

    while (items.next()) {
      const index   = items.index;
      const element = FabricArray.#elementForAs(items, 'blob');
      const byte    = (element instanceof FabricInt) ? element.value : -1n;

      if ((byte < 0n) || (byte > 255n)) {
        throw FabricArray.#notConvertible('blob',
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
   * @throws {FabrivalRuntimeError} Thrown if an element is not a
   *   `{ key, value }` record with a `symbol` key, or two have the same key.
   */
  #asRecord() {
    /** @type {Map<string, number>} Each key so far, to its element's index. */
    const indices = new Map();
    const entries = [];
    const items   = this.items();

    while (items.next()) {
      const index   = items.index;
      const element = FabricArray.#elementForAs(items, 'record');
      const pair    = /** @type {*} */ (element);
      const key     = (element.typeName === 'record') && (pair.size === 2)
        ? pair.getElseNull('key')
        : null;
      const value   = (key === null) ? null : pair.getElseNull('value');

      if (value === null) {
        throw FabricArray.#notConvertible('record',
          `element ${index} is not a \`{ key, value }\` record`);
      } else if (!(key instanceof FabricSymbol)) {
        throw FabricArray.#notConvertible('record',
          `the \`key\` of element ${index} is not a \`symbol\``);
      }

      const name  = key.string;
      const first = indices.get(name);

      if (first !== undefined) {
        throw FabricArray.#notConvertible('record',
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
   * @throws {FabrivalRuntimeError} Thrown if an element is not a
   *   one-code-point `string`.
   */
  #asString() {
    const items = this.items();
    let   text  = '';

    while (items.next()) {
      const index   = items.index;
      const element = FabricArray.#elementForAs(items, 'string');
      const string  = /** @type {*} */ (element);

      if ((element.typeName !== 'string') || (string.length !== 1)) {
        throw FabricArray.#notConvertible('string',
          `element ${index} is not a one-code-point \`string\``);
      }

      text += string.value;
    }

    const FabricString = /** @type {*} */ (
      BaseFabricValue.classForTypeName('string'));

    return new FabricString(text);
  }

  /**
   * Makes a slice of this array, for `op [..]` and `op [..!]`: its elements
   * and holes from one index to another, in time in proportion to the
   * elements and runs of holes before the slice's end.
   *
   * @param {string} name The method's name.
   * @param {BaseFabricValue} start The start.
   * @param {?BaseFabricValue} end The end, or `null` for none.
   * @returns {FabricArray} The slice.
   */
  #sliced(name, start, end) {
    const length       = this.#elements.length;
    const { from, to } = this._prot_sliceRange(name, start, end, length);

    if ((from === 0) && (to === length)) {
      return this;
    }

    const builder = new FabricArray.Builder();
    const items   = this.items();
    let   at      = 0;

    while ((at < to) && items.next()) {
      const element = items.element;

      if (element === null) {
        const count = items.holeCount;
        const low   = (at > from) ? at : from;
        const high  = ((at + count) < to) ? (at + count) : to;

        if (high > low) {
          builder.addHoles(high - low);
        }

        at += count;
      } else {
        if (at >= from) {
          builder.addElement(element);
        }

        at++;
      }
    }

    return builder.build();
  }

  /**
   * Indicates whether the given elements occur in this array at an index,
   * which leaves room for all of them: each index holds an element (not a
   * hole) equal to the corresponding one.
   *
   * @param {ReadonlyArray<BaseFabricValue>} search The elements.
   * @param {number} at The index, in `0 <= at <= length - search.length`.
   * @returns {boolean} `true` iff so.
   */
  #matchesAt(search, at) {
    const elements = this.#elements;

    for (let i = 0; i < search.length; i++) {
      const element = elements[at + i];

      if ((element === undefined) || !element.equals(search[i])) {
        return false;
      }
    }

    return true;
  }

  /**
   * Makes an array of this one's elements and holes with the given changes:
   * at each index, the element given, or a hole for `null`; and as long as
   * the given length, with holes. The time taken is in proportion to the
   * elements, runs, and changes, however long the array. Where the result is
   * equal to this array, it is this array, not a copy.
   *
   * @param {{ indices: Array<number>, values: Array<?BaseFabricValue> }}
   *   changes The changes: an element, or a hole (`null`), for each index.
   * @param {number} length The result's length, at least this array's and
   *   past every index changed.
   * @returns {FabricArray} The array.
   */
  #withChanges(changes, length) {
    const elements = this.#elements;
    let   changed  = (length !== elements.length);

    const { indices, values } = changes;

    if (!changed) {
      for (let i = 0; i < indices.length; i++) {
        const element = values[i];
        const current = elements[indices[i]];

        if ((element === null)
          ? (current !== undefined)
          : ((current === undefined) || !current.equals(element))) {
          changed = true;
          break;
        }
      }
    }

    if (!changed) {
      return this;
    }

    const storage = [];
    let   size    = FabricArray.#copyPresent(elements, storage);

    FabricArray.#extend(storage, length);

    for (let i = 0; i < indices.length; i++) {
      const index   = indices[i];
      const element = values[i];
      const present = (storage[index] !== undefined);

      if (element === null) {
        if (present) {
          delete storage[index];
          size--;
        }
      } else {
        storage[index] = element;

        if (!present) {
          size++;
        }
      }
    }

    return FabricArray.#fromStorage(
      Object.freeze(FabricArray.#fitted(storage, size)), size);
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
   * @type {number} How many more holes than its own slots we add to storage
   * being built by setting its length (see {@link #extend}). This is the
   * gap that V8 14.6 (Node 26, 2026) leaves in dense storage when we store
   * past the end: storing at index 1024 of a one-element array kept it
   * dense, and storing at index 1025 made it a dictionary.
   */
  static #EXTEND_SLACK = 1024;

  /**
   * @type {?ReadonlyArray<BaseFabricValue>} Storage {@link #fromStorage} is
   * handing to the constructor, which takes it over instead of copying, or
   * `null` outside that handover.
   */
  static #adopted = null;

  /** @type {number} The count of elements of {@link #adopted}. */
  static #adoptedSize = 0;

  /**
   * @type {ReadonlyArray<BaseFabricValue>} The storage of every empty
   * instance, shared.
   */
  static #EMPTY = Object.freeze([]);

  /**
   * Copies the present indices of a JS array into an empty one, checking
   * that each holds a `FabricValue`, and gives the copy the same length. We
   * visit the source by index while it is dense enough, and through
   * `Object.keys()` from the first point it is not, so the copy takes time
   * in proportion to the elements.
   *
   * @param {ReadonlyArray<*>} source The array to copy.
   * @param {Array<BaseFabricValue>} target The empty array to copy into.
   * @returns {number} The count of elements copied.
   */
  static #copyPresent(source, target) {
    const length = source.length;
    let   size   = 0;
    let   index  = 0;

    for (; index < length; index++) {
      const element = source[index];

      if (element !== undefined) {
        target[index] = FabricArray.#checkElement(element);
        size++;
      } else if (index in source) {
        FabricArray.#checkElement(element);
      } else if (index > ((FabricArray.#SLOTS_PER_ELEMENT * size)
          + FabricArray.#SLOTS_SLACK)) {
        break;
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
          target[at] = FabricArray.#checkElement(source[at]);
          size++;
        }
      }
    }

    FabricArray.#extend(target, length);
    return size;
  }

  /**
   * Gets the index an argument of the method `with` or `without` gives: an
   * `int` of at least `0`, which, as an index to set, must be less than
   * {@link FabricArray.MAX_LENGTH}.
   *
   * @param {string} name The method's name, for errors.
   * @param {number} position The argument's position, from `1`, for errors.
   * @param {BaseFabricValue} key The argument.
   * @returns {number} The index.
   * @throws {FabrivalRuntimeError} Thrown if `key` is not an `int`, is
   *   negative, or would make the array longer than it may be.
   */
  static #indexArg(name, position, key) {
    BaseFabricValue.mustBeValue(key);

    if (key.typeName !== 'int') {
      throw FabrivalRuntimeError.methodArgType(
        name, position, 'int', key.typeName);
    }

    const index = /** @type {bigint} */ (/** @type {*} */ (key).value);

    if (index < 0n) {
      throw FabrivalRuntimeError.methodArgNegative(name, position, index);
    } else if (index >= BigInt(FabricArray.MAX_LENGTH)) {
      throw FabrivalRuntimeError.arrayTooLong(FabricArray.MAX_LENGTH);
    }

    return Number(index);
  }

  /**
   * Checks that an element is a `FabricValue`.
   *
   * @param {*} element The would-be element.
   * @returns {BaseFabricValue} The element.
   */
  static #checkElement(element) {
    if (!(element instanceof BaseFabricValue)) {
      throw FabrivalArgError.mustBe('element', 'FabricValue');
    }

    return element;
  }

  /**
   * Extends storage being built to the given length with holes.
   *
   * For a run of at most the storage's own length plus
   * {@link #EXTEND_SLACK} holes, we use the plain idiom,
   * `storage.length = length`. We make a longer run by storing at the last
   * index and then deleting that element. This unusual choice avoids a
   * problem with V8 (14.6, Node 26, 2026), which otherwise allocates a slot
   * per hole: setting the length kept the storage dense for every length up
   * to 2^25, so that a run of 2^24 holes cost 128 MiB and about 20 ms.
   * Storing at an index far past the end made the storage a dictionary
   * instead, and a run of any length then cost nothing measurable.
   *
   * This describes one engine at one version, not JS arrays in general.
   * Measure again before relying on it or extending it: the `array-holes-*`
   * cases in `bench/FabricArray.bench.js` show the difference, in particular
   * on the input `run-at-end-2^24`, whose read took about 2 microseconds and
   * no measurable memory this way, and about 21 milliseconds and 128 MiB
   * with the plain idiom.
   *
   * @param {Array<*>} storage The storage.
   * @param {number} length The length, at least the storage's.
   */
  static #extend(storage, length) {
    const holes = length - storage.length;

    if (holes <= (storage.length + FabricArray.#EXTEND_SLACK)) {
      storage.length = length;
    } else {
      storage[length - 1] = null;
      delete storage[length - 1];
    }
  }

  /**
   * Gets storage that holds exactly its slots, for keeping: a copy of storage
   * that was grown an element at a time, if it has no holes, and otherwise
   * the storage itself. Grown storage has room for more elements, which
   * frozen storage never uses: on V8 14.6 (Node 26, 2026), an array of three
   * elements grown so took 184 bytes, and a copy 72. Storage with holes is
   * kept as it is, since it may be far longer than its elements.
   *
   * @param {Array<BaseFabricValue>} storage The storage, complete.
   * @param {number} size The count of its elements.
   * @returns {Array<BaseFabricValue>} The storage to keep.
   */
  static #fitted(storage, size) {
    const length = storage.length;

    if (size !== length) {
      return storage;
    }

    const result = new Array(length);

    for (let i = 0; i < length; i++) {
      result[i] = storage[i];
    }

    return result;
  }

  /**
   * Gets the elements of a search method's sequence argument, which must be
   * an array without holes.
   *
   * @param {string} name The method's name, for an error.
   * @param {BaseFabricValue} arg The argument.
   * @returns {ReadonlyArray<BaseFabricValue>} Its elements, in order.
   * @throws {FabrivalRuntimeError} Thrown if `arg` is not an array, or has a
   *   hole.
   */
  static #seqArg(name, arg) {
    if (!(arg instanceof FabricArray)) {
      throw FabrivalRuntimeError.methodArgType(
        name, 1, 'array', arg.typeName);
    } else if (arg.#size !== arg.#elements.length) {
      const items = arg.items();

      while (items.next()) {
        if (items.element === null) {
          throw FabrivalRuntimeError.methodArgHole(name, 1, items.index);
        }
      }
    }

    return arg.#elements;
  }

  /**
   * Gets the current item's element, for an array's `op as`, which takes no
   * holes.
   *
   * @param {InstanceType<typeof FabricArray.ItemCursor>} items The items,
   *   at an item.
   * @param {string} target The type converted to, for an error.
   * @returns {BaseFabricValue} The element.
   * @throws {FabrivalRuntimeError} Thrown if the item is a run of holes.
   */
  static #elementForAs(items, target) {
    const element = items.element;

    if (element === null) {
      throw FabricArray.#notConvertible(target,
        `element ${items.index} is a hole`);
    }

    return element;
  }

  /**
   * Makes the error for an array which cannot be converted to a type, for
   * `op as`.
   *
   * @param {string} target The type.
   * @param {string} why Why not.
   * @returns {FabrivalRuntimeError} The error.
   */
  static #notConvertible(target, why) {
    return FabrivalRuntimeError.cannotConvertExactly('an `array`', target, why);
  }

  /**
   * Gets a method's argument which takes a spread's value as an array: an
   * array itself, and anything else converted to one by the coercion
   * protocol (`Coercion.spreadArrayOf()`), a failure being located at the
   * argument.
   *
   * @param {BaseFabricValue} arg The argument.
   * @param {string} name The method's name, for an error.
   * @param {number} index The argument's index, counting from `1`.
   * @returns {FabricArray} The array.
   * @throws {FabrivalRuntimeError} Thrown if the argument is not an array
   *   and does not convert to one.
   */
  static #spreadArg(arg, name, index) {
    if (arg instanceof FabricArray) {
      return arg;
    }

    try {
      return /** @type {FabricArray} */ (Coercion.spreadArrayOf(arg));
    } catch (e) {
      throw FabrivalRuntimeError.atArg(e, name, index);
    }
  }

  /**
   * Makes an instance which takes over the given storage, without copying.
   *
   * @param {ReadonlyArray<BaseFabricValue>} storage The storage, frozen.
   * @param {number} size The count of its elements.
   * @returns {FabricArray} The instance.
   */
  static #fromStorage(storage, size) {
    FabricArray.#adopted     = storage;
    FabricArray.#adoptedSize = size;

    return new FabricArray(storage);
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
     * @type {?Array<BaseFabricValue>} The storage so far, made with the
     * first element (`null` until then). Its own length may fall short of
     * {@link #length} by a pending run of holes.
     */
    #storage = null;

    /** @type {number} The length so far, holes included. */
    #length = 0;

    /** @type {number} The count of holes so far. */
    #holes = 0;

    /** @returns {number} The length so far, holes included. */
    get length() {
      return this.#length;
    }

    /**
     * Appends an array's elements and runs of holes, in order: a hole stays a
     * hole. It takes time in proportion to the array's elements and runs,
     * however long the array.
     *
     * @param {FabricArray} array The array.
     */
    addArray(array) {
      if (!(array instanceof FabricArray)) {
        throw FabrivalArgError.mustBe('array', 'FabricArray');
      } else if (array.length > (FabricArray.MAX_LENGTH - this.#length)) {
        throw FabrivalArgError.mustBeAtMost(
          'length', FabricArray.MAX_LENGTH, this.#length + array.length);
      }

      const items  = array.items();
      let   length = this.#length;

      while (items.next()) {
        const element = items.element;

        if (element === null) {
          length      += items.holeCount;
          this.#holes += items.holeCount;
        } else {
          // Assigned past the end, as in `addElement()`.
          (this.#storage ??= [])[length] = element;
          length++;
        }
      }

      this.#length = length;
    }

    /**
     * Appends an element.
     *
     * @param {BaseFabricValue} element The element.
     */
    addElement(element) {
      if (!(element instanceof BaseFabricValue)) {
        throw FabrivalArgError.mustBe('element', 'FabricValue');
      }

      const length = this.#length;

      if (length === FabricArray.MAX_LENGTH) {
        throw FabrivalArgError.mustBeAtMost(
          'length', FabricArray.MAX_LENGTH, length + 1);
      }

      // Assigned past the end rather than pushed, so that a pending run of
      // holes costs nothing until here.
      (this.#storage ??= [])[length] = element;
      this.#length = length + 1;
    }

    /**
     * Appends a run of holes, in constant time.
     *
     * @param {number} count The count, a non-negative integer.
     */
    addHoles(count) {
      if (!Number.isSafeInteger(count) || (count < 0)) {
        throw FabrivalArgError.mustBeNonNegativeInteger('count', count);
      } else if (count > (FabricArray.MAX_LENGTH - this.#length)) {
        throw FabrivalArgError.mustBeAtMost(
          'length', FabricArray.MAX_LENGTH, this.#length + count);
      }

      this.#length += count;
      this.#holes  += count;
    }

    /**
     * Makes the array built so far, and empties this builder for reuse.
     *
     * @returns {FabricArray} The array.
     */
    build() {
      const length  = this.#length;
      const size    = length - this.#holes;
      let   storage = this.#storage;

      this.#storage = null;
      this.#length  = 0;
      this.#holes   = 0;

      if (length === 0) {
        return FabricArray.#fromStorage(FabricArray.#EMPTY, 0);
      }

      // The trailing run of holes, if any.
      storage ??= [];
      FabricArray.#extend(storage, length);

      return FabricArray.#fromStorage(
        Object.freeze(FabricArray.#fitted(storage, size)), size);
    }

    static {
      Object.freeze(this);
    }
  };

  /**
   * Cursor over an array's items, made by {@link FabricArray#items}: each
   * element, and each maximal run of holes, in index order. Each call to
   * {@link #next} moves to the next item, after which {@link #index},
   * {@link #element}, and {@link #holeCount} describe it. Visiting every item
   * takes time in proportion to the elements and runs, however long the
   * array. Not frozen: an instance is a stateful handle, not a piece of data.
   */
  static ItemCursor = class ItemCursor {
    /** @type {ReadonlyArray<BaseFabricValue>} The array's storage. */
    #storage;

    /** @type {boolean} Whether the array has no holes. */
    #dense;

    /**
     * @type {?Array<string>} The present indices, as `Object.keys()` gives
     * them, if the array is sparse enough to be visited that way; else
     * `null`, and we visit the storage by index.
     */
    #keys = null;

    /** @type {number} The position in {@link #keys} of the next element. */
    #keyAt = 0;

    /** @type {number} The index just past the current item. */
    #end = 0;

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
     */
    constructor(array) {
      const storage = array.#elements;
      const size    = array.#size;

      this.#storage = storage;
      this.#dense   = (size === storage.length);

      if (storage.length > ((FabricArray.#SLOTS_PER_ELEMENT * size)
          + FabricArray.#SLOTS_SLACK)) {
        this.#keys = Object.keys(storage);
      }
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
      const storage = this.#storage;
      const at      = this.#end;
      const length  = storage.length;

      if (at === length) {
        this.#index     = length;
        this.#element   = null;
        this.#holeCount = 0;
        return false;
      }

      this.#index = at;

      if (this.#dense) {
        this.#element = storage[at];
        this.#end     = at + 1;
        return true;
      }

      let present;

      if (this.#keys === null) {
        present = at;
        while ((present < length) && (storage[present] === undefined)) {
          present++;
        }
      } else {
        present = (this.#keyAt < this.#keys.length)
          ? Number(this.#keys[this.#keyAt])
          : length;
      }

      if (present === at) {
        this.#element   = storage[at];
        this.#holeCount = 0;
        this.#end       = at + 1;
        this.#keyAt++;
      } else {
        this.#element   = null;
        this.#holeCount = present - at;
        this.#end       = present;
      }

      return true;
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
