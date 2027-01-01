import { VarId } from '@this/flan-ast';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan-ast').Id} Id */
/** @typedef {import('#p/ExecFrame').CaptureSpec} CaptureSpec */
/**
 * @typedef {'localValue'|'localCell'|'captureValue'|'captureCell'|'external'
 *   |'constant'} SlotKind
 * How a resolved name is accessed at run time:
 * * `localValue`: direct value (or `null` for `void`) in `frame.locals[slot]`.
 * * `localCell`: `Cell` (or `GuardedCell`) in `frame.locals[slot]`.
 * * `captureValue`: direct value (or `null` for `void`) in
 *   `frame.captures[slot]`.
 * * `captureCell`: `Cell` (or `GuardedCell`) in `frame.captures[slot]`.
 * * `external`: raw binding from the host `Environment` in
 *   `frame.captures[slot]` (value, `Cell`, `null`, or
 *   `Environment.UNBOUND`).
 * * `constant`: compile-time constant `value` (resolved import), needing no
 *   runtime slot or capture.
 */
/**
 * @typedef {{ promoteToCell: () => void }} CellPromotable
 * An exec node (`VarDefExec`, `VarRefExec`, or `VarSetExec`) initially
 * accessing an uncaptured local `let` directly, promoted to a `Cell`
 * if a nested closure later resolves that binding across a closure boundary.
 */
/**
 * @typedef {{
 *   kind: SlotKind,
 *   slot: number,
 *   mutable: boolean,
 *   isLet: boolean,
 *   opt: boolean,
 *   guarded: boolean,
 *   mayBePending: boolean,
 *   value: ?BaseFabricValue,
 *   promotables: ?Array<CellPromotable>
 * }} SlotRef
 * A statically resolved variable reference or assignment target.
 */

/**
 * Compile-time lexical scope for one closure boundary (a root expression or
 * program, a `Function`, a `Class`'s capture boundary, or a `Class`'s instance
 * or static level) during translation. Tracks block-scoped bindings, assigns
 * flat local slot indices with reuse across disjoint sibling blocks, and
 * records flat capture descriptors (`CaptureSpec`) for every free variable
 * resolved in an enclosing boundary.
 */
export class LexicalScope {
  /**
   * @type {?LexicalScope} The enclosing closure boundary, or `null` at root.
   */
  #parent;

  /**
   * @type {?string} The closure's own name for lazy self-binding (a standalone
   * function or class expression), or `null` for none.
   */
  #selfName;

  /**
   * @type {number} The slot in {@link #captures} reserved for {@link #selfName}
   * once referenced, or `-1` if never referenced.
   */
  #selfCaptureSlot = -1;

  /**
   * @type {boolean} Whether this scope's runtime `ExecFrame#captures` is the
   * enclosing scope's capture array directly (as a class's instance or static
   * level shares its class's array), so unresolved names delegate straight to
   * {@link #parent} without copying.
   */
  #sharesParentCaptures;

  /**
   * @type {Array<Map<Id|symbol, SlotRef>>} Stack of block scopes inside
   * this closure boundary, from outermost to innermost.
   */
  #blocks = [new Map()];

  /** @type {number} Next available local slot index. */
  #nextSlot = 0;

  /** @type {number} High-water mark of local slots needed by this boundary. */
  #maxSlots = 0;

  /** @type {Array<CaptureSpec>} Flat capture descriptors, in slot order. */
  #captures = [];

  /**
   * @type {Map<Id|symbol, SlotRef>} Already-captured names in this
   * boundary.
   */
  #captureMap = new Map();

  /**
   * @type {Array<Id>} External (free-in-root) variables' ids, in slot
   * order. Used only when {@link #parent} is `null`.
   */
  #externalIds = [];

  /**
   * @type {Map<Id, number>} External variables' ids to their capture slot
   * indices. Used only when {@link #parent} is `null`.
   */
  #externalMap = new Map();

  /**
   * @type {?ReadonlyMap<string, { opt: boolean, guarded: boolean }>} External
   * names bound as mutable `let` cells in a REPL session, so reads and writes
   * go straight to `captureCell` / `guardedCaptureCell` and guard references
   * fail with `MutableGuard`; `null` outside REPL entries.
   */
  #externalLets;

  /**
   * Constructs an instance.
   *
   * @param {?LexicalScope} [parent] The enclosing closure boundary, or `null`
   *   (the default) for the root boundary.
   * @param {?string} [selfName] The closure's own name for lazy self-binding,
   *   or `null` (the default) for none.
   * @param {boolean} [sharesParentCaptures] Whether this boundary shares its
   *   parent's runtime capture array (`false` by default).
   * @param {?ReadonlyMap<string, { opt: boolean, guarded: boolean }>}
   *   [externalLets] External names bound as mutable `let` cells (for REPL
   *   entries), or `null` (the default).
   */
  constructor(parent = null, selfName = null, sharesParentCaptures = false,
      externalLets = null) {
    this.#parent               = parent;
    this.#selfName             = selfName;
    this.#sharesParentCaptures = sharesParentCaptures;
    this.#externalLets         = externalLets;
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<CaptureSpec>} The flat capture descriptors. */
  get captureSpecs() {
    return (this.#captures.length === 0)
      ? LexicalScope.#NO_CAPTURES
      : Object.freeze([...this.#captures]);
  }

  /**
   * @returns {ReadonlyArray<Id>} The external variables' ids (root scope only),
   * in slot order. That of a breaker is there if no block around a reference to
   * it has it, and no environment binds it.
   */
  get externalIds() {
    return (this.#externalIds.length === 0)
      ? LexicalScope.#NO_NAMES
      : Object.freeze([...this.#externalIds]);
  }

  /** @returns {number} The number of local slots this boundary needs. */
  get frameSize() {
    return this.#maxSlots;
  }

  /**
   * @returns {number} The capture slot index reserved for this closure's own
   * name, or `-1` if its body never referred to it.
   */
  get selfCaptureSlot() {
    return this.#selfCaptureSlot;
  }

  /**
   * Allocates an unnamed local slot in this boundary without binding any name
   * in scope (used for a guarded placeholder argument whose value is checked
   * on entry but never readable by the body).
   *
   * @returns {number} The allocated local slot index.
   */
  allocateAnonymousSlot() {
    const slot = this.#nextSlot++;

    if (this.#nextSlot > this.#maxSlots) {
      this.#maxSlots = this.#nextSlot;
    }

    return slot;
  }

  /**
   * Captures an anonymous local slot from {@link #parent} into this boundary's
   * flat capture list and returns its capture slot index.
   *
   * @param {number} parentLocalSlot The local slot index in the parent scope.
   * @returns {number} The capture slot index in this boundary.
   */
  captureParentLocal(parentLocalSlot) {
    const slot = this.#captures.length;

    this.#captures.push(
      Object.freeze({ fromLocal: true, index: parentLocalSlot }));
    return slot;
  }

  /**
   * Declares a compile-time constant binding (such as a resolved import) in
   * the current block. Takes no local slot and no closure capture.
   *
   * @param {string} name The name.
   * @param {BaseFabricValue} value Its constant value.
   */
  declareConstant(name, value) {
    this.#currentBlock().set(name, Object.freeze({
      kind:         'constant',
      slot:         -1,
      mutable:      false,
      isLet:        false,
      opt:          false,
      guarded:      false,
      mayBePending: false,
      value,
      promotables:  null
    }));
  }

  /**
   * Declares a local binding in the current block, allocating the next local
   * slot index and updating the high-water mark.
   *
   * @param {Id|symbol} id The id, or {@link LexicalScope.SUPERCLASS}.
   * @param {{ cell?: boolean, mutable?: boolean, isLet?: boolean,
   *   opt?: boolean, guarded?: boolean, mayBePending?: boolean }} [options]
   *   Storage and mutability properties.
   * @returns {number} The allocated local slot index.
   */
  declareLocal(id, options = {}) {
    return this.declareLocalRef(id, options).slot;
  }

  /**
   * Declares a local binding in the current block and returns its
   * {@link SlotRef}. For an unboxed mutable `let` (`mutable: true`,
   * `cell: false`), the returned `SlotRef` carries a `promotables` array into
   * which the translator registers the declaration and same-boundary accesses
   * so they are promoted to `Cell`s if a nested closure later
   * captures the binding.
   *
   * @param {Id|symbol} id The id, or {@link LexicalScope.SUPERCLASS}.
   * @param {{ cell?: boolean, mutable?: boolean, isLet?: boolean,
   *   opt?: boolean, guarded?: boolean, mayBePending?: boolean }} [options]
   *   Storage and mutability properties.
   * @returns {SlotRef} The declared local binding's slot descriptor.
   */
  declareLocalRef(id, options = {}) {
    const {
      cell = false, mutable = false, isLet = false, opt = false,
      guarded = false, mayBePending = false
    } = options;
    const slot = this.#nextSlot++;

    if (this.#nextSlot > this.#maxSlots) {
      this.#maxSlots = this.#nextSlot;
    }

    const ref = Object.freeze({
      kind:         cell ? 'localCell' : 'localValue',
      slot,
      mutable,
      isLet,
      opt,
      guarded,
      mayBePending,
      value:        null,
      promotables:  (mutable && !cell) ? [] : null
    });

    this.#currentBlock().set(id, ref);

    return ref;
  }

  /**
   * Declares, as {@link #declareLocal} does, what the code of a class is
   * running for, both by name and as {@link LexicalScope.SELF}.
   *
   * @param {string} name The name.
   * @returns {number} The allocated local slot index.
   */
  declareSelf(name) {
    const ref = this.declareLocalRef(name);

    this.#currentBlock().set(LexicalScope.SELF, ref);

    return ref.slot;
  }

  /**
   * Enters a nested lexical block within this closure boundary, returning the
   * saved slot watermark to pass to {@link #leaveBlock}.
   *
   * @returns {number} The saved local slot index.
   */
  enterBlock() {
    this.#blocks.push(new Map());
    return this.#nextSlot;
  }

  /**
   * Leaves the innermost nested lexical block, releasing its local slot
   * indices for reuse by subsequent sibling blocks.
   *
   * @param {number} savedSlot The watermark returned by {@link #enterBlock}.
   */
  leaveBlock(savedSlot) {
    this.#blocks.pop();
    this.#nextSlot = savedSlot;
  }

  /**
   * Resolves `id` lexically from this scope: in this boundary's block stack,
   * its lazy self-name, its captures (recursively capturing from enclosing
   * boundaries), or (at root) as an external binding from the host
   * environment.
   *
   * @param {Id|symbol} id The id, or {@link LexicalScope.SELF} or
   *   {@link LexicalScope.SUPERCLASS}.
   * @returns {SlotRef} How to access the binding at run time.
   */
  resolve(id) {
    if (typeof id !== 'symbol') {
      VarId.check(id);
    }

    return this.#resolve(id, false);
  }

  /**
   * Resolves `id` in the scope enclosing this closure boundary (bypassing
   * this boundary's own locals and lazy self-name), recording a flat capture
   * in this boundary if needed. Used for argument guards, which resolve in the
   * scope around the function rather than among its declared arguments.
   *
   * @param {Id} id The id.
   * @returns {SlotRef} How to access the binding at run time from this
   *   boundary's frame.
   */
  resolveOuter(id) {
    VarId.check(id);

    if (this.#sharesParentCaptures) {
      return /** @type {LexicalScope} */ (this.#parent).resolveOuter(id);
    }

    const captured = this.#captureMap.get(id);

    if (captured !== undefined) {
      return captured;
    }

    if (this.#parent === null) {
      return this.#resolveExternal(id);
    }

    return this.#captureFromParent(id);
  }

  /**
   * Resolves `id` lexically, promoting any unboxed mutable local `let` to a
   * `Cell` when resolved across a closure boundary
   * (`fromChildBoundary` is `true`).
   *
   * @param {Id|symbol} id The id, as for {@link #resolve}.
   * @param {boolean} fromChildBoundary Whether a nested closure boundary is
   *   capturing this binding.
   * @returns {SlotRef} How to access the binding at run time.
   */
  #resolve(id, fromChildBoundary) {
    const blocks = this.#blocks;

    for (let i = blocks.length - 1; i >= 0; i--) {
      const local = blocks[i].get(id);

      if (local !== undefined) {
        if (fromChildBoundary && (local.kind === 'localValue')
            && local.mutable) {
          const promoted = Object.freeze({
            kind:         'localCell',
            slot:         local.slot,
            mutable:      true,
            isLet:        local.isLet,
            opt:          local.opt,
            guarded:      local.guarded,
            mayBePending: local.mayBePending,
            value:        null,
            promotables:  null
          });

          blocks[i].set(id, promoted);

          if (local.promotables !== null) {
            for (const exec of local.promotables) {
              exec.promoteToCell();
            }
          }

          return promoted;
        }

        return local;
      }
    }

    if (this.#selfName === id) {
      if (this.#selfCaptureSlot === -1) {
        this.#selfCaptureSlot = this.#captures.length;
        this.#captures.push(LexicalScope.#SELF_CAPTURE);
      }

      return Object.freeze({
        kind:         'captureValue',
        slot:         this.#selfCaptureSlot,
        mutable:      false,
        isLet:        false,
        opt:          false,
        guarded:      false,
        mayBePending: false,
        value:        null,
        promotables:  null
      });
    }

    if (this.#sharesParentCaptures) {
      return /** @type {LexicalScope} */ (this.#parent).#resolve(
        id, fromChildBoundary);
    }

    const captured = this.#captureMap.get(id);

    if (captured !== undefined) {
      return captured;
    }

    if (this.#parent === null) {
      return this.#resolveExternal(/** @type {Id} */ (id));
    }

    return this.#captureFromParent(id);
  }

  /**
   * Captures `id` from {@link #parent} into this boundary's flat capture
   * list, or returns a compile-time constant directly.
   *
   * @param {Id|symbol} id The id, as for {@link #resolve}.
   * @returns {SlotRef} The captured or constant binding descriptor.
   */
  #captureFromParent(id) {
    const outer = /** @type {LexicalScope} */ (this.#parent).#resolve(
      id, true);

    if (outer.kind === 'constant') {
      return outer;
    }

    const fromLocal = (outer.kind === 'localValue')
      || (outer.kind === 'localCell');
    const slot      = this.#captures.length;

    this.#captures.push(Object.freeze({ fromLocal, index: outer.slot }));

    /** @type {SlotKind} */
    let kind;

    if (outer.kind === 'external') {
      kind = 'external';
    } else if ((outer.kind === 'localCell') || (outer.kind === 'captureCell')) {
      kind = 'captureCell';
    } else {
      kind = 'captureValue';
    }

    const entry = Object.freeze({
      kind,
      slot,
      mutable:      outer.mutable,
      isLet:        outer.isLet,
      opt:          outer.opt,
      guarded:      outer.guarded,
      mayBePending: outer.mayBePending,
      value:        null,
      promotables:  null
    });

    this.#captureMap.set(id, entry);
    return entry;
  }

  /**
   * Resolves `id` as an external (free-in-root) binding from the host
   * environment.
   *
   * @param {Id} id The id.
   * @returns {SlotRef} The external binding descriptor.
   */
  #resolveExternal(id) {
    let slot = this.#externalMap.get(id);

    if (slot === undefined) {
      slot = this.#externalIds.length;
      this.#externalIds.push(id);
      this.#externalMap.set(id, slot);
    }

    const externalLet = ((this.#externalLets === null)
        || (typeof id !== 'string'))
      ? undefined
      : this.#externalLets.get(id);

    if (externalLet !== undefined) {
      return Object.freeze({
        kind:         'captureCell',
        slot,
        mutable:      true,
        isLet:        true,
        opt:          externalLet.opt,
        guarded:      externalLet.guarded,
        mayBePending: false,
        value:        null,
        promotables:  null
      });
    }

    return Object.freeze({
      kind:         'external',
      slot,
      mutable:      true,
      isLet:        false,
      opt:          true,
      guarded:      false,
      mayBePending: false,
      value:        null,
      promotables:  null
    });
  }

  /** @returns {Map<Id|symbol, SlotRef>} The innermost block map. */
  #currentBlock() {
    return this.#blocks[this.#blocks.length - 1];
  }

  //
  // Static members
  //

  /**
   * @type {symbol} What binds, in a class's code, the object (or, in its static
   * code, the class) which the code is running for: what `this` is, for a form
   * of the language which needs it without naming it. It is not a name, so no
   * declaration of one hides it, not even one of the name `this` refers to,
   * `#ident("class this")`.
   */
  static SELF = Symbol('LexicalScope.SELF');

  /**
   * @type {symbol} What binds, in a class's code which uses `super`, the
   * class's superclass. It is not a name, and neither is {@link
   * LexicalScope.SELF}, so no `#ident(...)` refers to it.
   */
  static SUPERCLASS = Symbol('LexicalScope.SUPERCLASS');

  /** @type {ReadonlyArray<never>} Shared empty capture list. */
  static #NO_CAPTURES = Object.freeze([]);

  /** @type {ReadonlyArray<never>} Shared empty list of external ids. */
  static #NO_NAMES = Object.freeze([]);

  /** @type {CaptureSpec} Placeholder capture spec for a closure's own name. */
  static #SELF_CAPTURE = Object.freeze({ fromLocal: false, index: -1 });

  static {
    Object.freeze(this);
  }
}
