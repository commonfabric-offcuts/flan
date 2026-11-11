import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricInteger } from '#x/FabricInteger';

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
 *   holes in order, or reads one index with {@link #getOrNull}.
 * * Nothing here applies a JS builtin that walks every index (`forEach`,
 *   `slice`, spread, `for...of`, `Array.from`, and the like) to the storage,
 *   since those cost per slot or turn holes into `undefined`; the linter
 *   checks this file for them. The storage is visited by index while it is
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

  /** @type {number} The depth; see {@link BaseFabricValue#depth}. */
  #depth;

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
      this.#depth          = FabricArray.#adoptedDepth;
      return;
    } else if (!Array.isArray(elements)) {
      throw FabrivalArgumentError.mustBe('elements', 'Array');
    }

    const storage = [];

    this.#size     = FabricArray.#copyPresent(elements, storage);
    this.#depth    = BaseFabricValue.depthOver(FabricArray.#copiedDepth);
    this.#elements = Object.freeze(storage);
  }

  /** @override */
  get depth() {
    return this.#depth;
  }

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
  getOrNull(index) {
    if (!Number.isSafeInteger(index) || (index < 0)) {
      throw FabrivalArgumentError.mustBeNonNegativeInteger('index', index);
    } else if (index >= this.#elements.length) {
      throw FabrivalArgumentError.mustBeAtMost(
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
            || !element.nestedEquals(theirElement)) {
          return false;
        }
      }
    }

    return true;
  }

  /** @returns {FabricInteger} The model accessor `.length`: the length. */
  get _model_length() {
    return FabricInteger.from(this.length);
  }

  /** @returns {FabricInteger} The model accessor `.size`: the size. */
  get _model_size() {
    return FabricInteger.from(this.size);
  }

  /**
   * Gets the element at the given index.
   *
   * @param {BaseFabricValue} key The index, an integer.
   * @returns {BaseFabricValue} The element.
   * @throws {FabrivalRuntimeError} Thrown if the index is out of range or at a
   *   hole.
   */
  ['_model_[]'](key) {
    const index  = this._prot_indexFromKey(key, this.#elements.length);
    const result = this.#elements[index];

    if (result === undefined) {
      throw FabrivalRuntimeError.indexIsHole(index);
    }

    return result;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'array';

  // A structural type: no primitive form.
  /** @override */
  static HAS_PRIMITIVE_FORM = false;

  /**
   * @type {number} The most elements, holes included, that an array can
   * hold in this implementation: 2^32 - 1, the most a JS array can hold. Not
   * a rule of the data model; a reader refuses a longer array (which a hole
   * run can make cheaply) with an error of its own, before storing the run
   * or element that would make it.
   */
  static MAX_LENGTH = 2 ** 32 - 1;

  /**
   * @type {number} How many slots per element, at most, the storage is
   * visited by index rather than through `Object.keys()`. Visiting a slot by
   * index costs a few nanoseconds while the engine (V8) stores the array
   * densely, and tens once it stores it as a dictionary; enumerating a
   * present index costs tens to a few hundred. At this ratio or under,
   * visiting by index is the cheaper, or close to it, either way.
   */
  static #SLOTS_PER_ELEMENT = 4;

  /**
   * @type {number} How many slots, beyond {@link #SLOTS_PER_ELEMENT} per
   * element, the storage is visited by index regardless, so that a short
   * array is never enumerated.
   */
  static #SLOTS_SLACK = 64;

  /**
   * @type {number} How many more holes than storage being built has slots
   * it may be extended by through setting its length (see {@link #extend}):
   * the engine's own bound on a gap it leaves in dense storage.
   */
  static #EXTEND_SLACK = 1024;

  /**
   * Builder of an array from its elements and runs of holes, in order, in
   * time and memory in proportion to the elements and runs however long the
   * array. Not frozen: an instance is a stateful handle, not a piece of data.
   * A reader checks a run against {@link FabricArray.MAX_LENGTH} before
   * adding it, so as to report the error its own way; the builder refuses
   * one that would pass the limit as an argument error, and likewise an
   * element that would make the array deeper than
   * `BaseFabricValue.MAX_DEPTH`.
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

    /** @type {number} The greatest depth among the elements so far. */
    #innerDepth = 0;

    /** @returns {number} The length so far, holes included. */
    get length() {
      return this.#length;
    }

    /**
     * Appends an element.
     *
     * @param {BaseFabricValue} element The element.
     */
    addElement(element) {
      if (!(element instanceof BaseFabricValue)) {
        throw FabrivalArgumentError.mustBe('element', 'FabricValue');
      }

      const length = this.#length;
      const depth  = element.depth;

      if (length === FabricArray.MAX_LENGTH) {
        throw FabrivalArgumentError.mustBeAtMost(
          'length', FabricArray.MAX_LENGTH, length + 1);
      } else if (depth > this.#innerDepth) {
        // Checked here, so that a too-deep element is refused as it is
        // added.
        BaseFabricValue.depthOver(depth);
        this.#innerDepth = depth;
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
        throw FabrivalArgumentError.mustBeNonNegativeInteger('count', count);
      } else if (count > (FabricArray.MAX_LENGTH - this.#length)) {
        throw FabrivalArgumentError.mustBeAtMost(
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
      const depth   = BaseFabricValue.depthOver(this.#innerDepth);
      let   storage = this.#storage;

      this.#storage    = null;
      this.#length     = 0;
      this.#holes      = 0;
      this.#innerDepth = 0;

      if (length === 0) {
        return FabricArray.#fromStorage(FabricArray.#EMPTY, 0, depth);
      }

      // The trailing run of holes, if any.
      storage ??= [];
      FabricArray.#extend(storage, length);

      return FabricArray.#fromStorage(Object.freeze(storage), size, depth);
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
     * `null`, and the storage is visited by index.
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

  /**
   * Copies the present indices of a JS array into an empty one, checking
   * that each holds a `FabricValue`, and gives the copy the same length. The
   * source is visited by index while it is dense enough, and through
   * `Object.keys()` from the first point it is not, so the copy takes time
   * in proportion to the elements. The greatest depth among the elements is
   * left in {@link #copiedDepth}.
   *
   * @param {ReadonlyArray<*>} source The array to copy.
   * @param {Array<BaseFabricValue>} target The empty array to copy into.
   * @returns {number} The count of elements copied.
   */
  static #copyPresent(source, target) {
    const length = source.length;
    let   size   = 0;
    let   index  = 0;

    FabricArray.#copiedDepth = 0;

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
   * Checks that an element is a `FabricValue`, noting its depth in
   * {@link #copiedDepth}.
   *
   * @param {*} element The would-be element.
   * @returns {BaseFabricValue} The element.
   */
  static #checkElement(element) {
    if (!(element instanceof BaseFabricValue)) {
      throw FabrivalArgumentError.mustBe('element', 'FabricValue');
    }

    const depth = element.depth;

    if (depth > FabricArray.#copiedDepth) {
      FabricArray.#copiedDepth = depth;
    }

    return element;
  }

  /**
   * Extends storage being built to the given length with holes. Setting the
   * length directly makes the engine (V8) allocate a slot for each hole, for
   * lengths up to some tens of millions, so a run longer than the storage
   * so far (plus {@link #EXTEND_SLACK}) is made instead by storing at its
   * last index, where the engine makes the storage a dictionary (as it does
   * for any store that far past the end), and deleting that again.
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
   * Makes an instance which takes over the given storage, without copying.
   *
   * @param {ReadonlyArray<BaseFabricValue>} storage The storage, frozen.
   * @param {number} size The count of its elements.
   * @param {number} depth The array's depth, already checked.
   * @returns {FabricArray} The instance.
   */
  static #fromStorage(storage, size, depth) {
    FabricArray.#adopted      = storage;
    FabricArray.#adoptedSize  = size;
    FabricArray.#adoptedDepth = depth;

    return new FabricArray(storage);
  }

  /**
   * @type {?ReadonlyArray<BaseFabricValue>} Storage {@link #fromStorage} is
   * handing to the constructor, which takes it over instead of copying, or
   * `null` outside that handover.
   */
  static #adopted = null;

  /** @type {number} The count of elements of {@link #adopted}. */
  static #adoptedSize = 0;

  /** @type {number} The depth of the array {@link #adopted} makes. */
  static #adoptedDepth = 0;

  /**
   * @type {number} The greatest depth among the elements {@link
   * #copyPresent} last copied.
   */
  static #copiedDepth = 0;

  /** @type {ReadonlyArray<BaseFabricValue>} Empty storage, shared. */
  static #EMPTY = Object.freeze([]);

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
