import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/**
 * @typedef {string|VarId} Id What says which variable a node is of: a string
 *   for a variable which a program names, and a `VarId` for one which the
 *   language makes.
 */

/**
 * A `VarId`, per the manual's page on Flan AST types: the `id` of a variable
 * which the language makes, and which no program can declare. It says what the
 * variable is for, its `role`. A `block`'s breaker, whose role is `breaker`,
 * has the block's `name` too. Make one with {@link VarId.ofBreaker}, or use the
 * one of another role, such as {@link VarId.RETURN} or {@link VarId.THIS}.
 *
 * There is only ever one instance of each role and name, so two ids (see {@link
 * Id}) are the same one iff they are `===`, and a `Set` or a `Map` may have
 * them as keys.
 *
 * As a value, it is the pickle `core.flan.ast.VarId@1 { role, name? }`, both of
 * which are `symbol`s. It is not a node, and has no span.
 */
export class VarId extends FabricPickle {
  /** @type {string} The role. */
  #role;

  /** @type {?string} The block's name, for a `block`'s breaker, or `null`. */
  #name;

  /**
   * Constructs an instance. Nothing but this class may, so that there is only
   * one of each.
   *
   * @param {object} key What only this class has.
   * @param {string} role The role.
   * @param {?string} name The block's name, or `null`.
   */
  constructor(key, role, name) {
    if (key !== VarId.#KEY) {
      throw FlanArgError.mustBe('key', 'that of `VarId` itself');
    }

    /** @type {Array<[string, import('@this/data-model').BaseFabricValue]>} */
    const fields = [['role', AstPayload.symbol(role)]];

    if (name !== null) {
      fields.push(['name', AstPayload.symbol(name)]);
    }

    super(VarId.TAG, AstPayload.payload(fields, null));

    this.#role = role;
    this.#name = name;
  }

  //
  // Instance members
  //

  /**
   * @returns {?string} The name of the block whose breaker this is of, or
   * `null` if it has any other role.
   */
  get name() {
    return this.#name;
  }

  /**
   * @returns {boolean} Whether it is the id of a block's breaker, of whatever
   * kind of block: one which a `Block` may have as its `breakerId`.
   */
  get isBreaker() {
    return VarId.BREAKER_ROLES.includes(this.#role);
  }

  /** @returns {string} The role, one of {@link VarId.ROLES}. */
  get role() {
    return this.#role;
  }

  //
  // Static members
  //

  /** @type {string} The role of a `block`'s breaker. */
  static BREAKER_ROLE = 'breaker';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('VarId');

  /** @type {object} What the constructor takes only from here. */
  static #KEY = Object.freeze({});

  /**
   * @type {VarId} The id of what `break` ends: the breaker of a loop's outer
   * block.
   */
  static BREAK = new VarId(VarId.#KEY, 'break', null);

  /**
   * @type {VarId} The id of what `continue` ends: the breaker of a loop's inner
   * block.
   */
  static CONTINUE = new VarId(VarId.#KEY, 'continue', null);

  /**
   * @type {VarId} The id of what `return` ends: the breaker of the block around
   * a function's body.
   */
  static RETURN = new VarId(VarId.#KEY, 'return', null);

  /**
   * @type {VarId} The id of what `this` refers to: in the code of a class's
   * object, the object, and in the class's static code, the class.
   */
  static THIS = new VarId(VarId.#KEY, 'this', null);

  /**
   * @type {VarId} The id of what `class` refers to in `class.<name>`: in the
   * code of a class's object, the class.
   */
  static CLASS = new VarId(VarId.#KEY, 'class', null);

  /**
   * @type {VarId} The id of a top-level program's emit function, which its
   * statements are given to: the first argument of the program's function.
   */
  static EMIT = new VarId(VarId.#KEY, 'emit', null);

  /** @type {ReadonlyArray<string>} The roles of blocks' breakers. */
  static BREAKER_ROLES = Object.freeze([VarId.BREAKER_ROLE,
    VarId.BREAK.role, VarId.CONTINUE.role, VarId.RETURN.role]);

  /** @type {ReadonlyArray<string>} All of the roles. */
  static ROLES = Object.freeze([...VarId.BREAKER_ROLES,
    VarId.THIS.role, VarId.CLASS.role, VarId.EMIT.role]);

  /** @type {ReadonlyMap<string, VarId>} The ids with no name, by role. */
  static #UNNAMED = new Map([VarId.BREAK, VarId.CONTINUE, VarId.RETURN,
    VarId.THIS, VarId.CLASS, VarId.EMIT].map((id) => [id.role, id]));

  /**
   * @type {Map<string, WeakRef<VarId>>} The ids of `block`s' breakers, by the
   * blocks' names, while anything else has them.
   */
  static #breakers = new Map();

  /**
   * @type {FinalizationRegistry<string>} What removes an id from {@link
   * #breakers} once nothing else has it.
   */
  static #registry = new FinalizationRegistry((/** @type {string} */ name) => {
    // There may be another by now.
    if (VarId.#breakers.get(name)?.deref() === undefined) {
      VarId.#breakers.delete(name);
    }
  });

  /**
   * Checks that something is an id. A lookup in a scope does this, since a
   * mistake in what is looked up would otherwise only find nothing.
   *
   * @param {*} id The something.
   * @returns {Id} The id.
   * @throws {FlanArgError} Thrown if it isn't one.
   */
  static check(id) {
    if ((typeof id !== 'string') && !(id instanceof VarId)) {
      throw FlanArgError.mustBe('id', 'string|VarId');
    }

    return id;
  }

  /**
   * Gets the id of a `block`'s breaker.
   *
   * @param {string} name The block's name, which may be any string.
   * @returns {VarId} The id.
   */
  static ofBreaker(name) {
    if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    }

    const found = VarId.#breakers.get(name)?.deref();

    if (found !== undefined) {
      return found;
    }

    const result = new VarId(VarId.#KEY, VarId.BREAKER_ROLE, name);

    VarId.#breakers.set(name, new WeakRef(result));
    VarId.#registry.register(result, name);

    return result;
  }

  /**
   * Gets the id of a role which goes with no name.
   *
   * @param {string} role The role.
   * @returns {?VarId} The id, or `null` if that is no such role.
   */
  static ofRoleElseNull(role) {
    return VarId.#UNNAMED.get(role) ?? null;
  }

  static {
    Object.freeze(this);
  }
}
