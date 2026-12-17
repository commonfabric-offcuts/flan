import { DebugStringifier } from '@this/codec-debug';
import {
  BaseFabricValue, FabricArray, FabricBlob, FabricBoolean, FabricClass,
  FabricFunction, FabricObject, FabricString, FabricSymbol, FabricUserObject
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

import { FabricForwarder } from '#x/FabricForwarder';

/** @typedef {import('@this/data-model').Caller} Caller */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */

/**
 * A built-in guard, per the manual's runtime chapter: an object of class
 * `Guard` (in `core:base`, final, under `Object`, not constructable with
 * `new`), made by the constructors of `core:guards` (`exact`, `union`,
 * `oneOf`, `arrayOf`, and `from`). Implements the guard protocol (`.accepts()`
 * and `.assertAccepts()`, throwing `NotAccepted` on failure, as `Class` does)
 * and `.name`, a `symbol` used in `NotAccepted` messages.
 */
export class FabricGuard extends FabricObject {
  /** @type {string} The guard's display name (what `.name` yields). */
  #guardName;

  /**
   * @type {(item: BaseFabricValue) => boolean} The underlying check predicate.
   */
  #acceptsFn;

  /**
   * @type {?ReadonlyArray<BaseFabricValue>} The flattened, deduplicated
   * members if this is a union guard, or `null` otherwise.
   */
  #unionMembers;

  /**
   * @type {?BaseFabricValue} The expected value if this is an exact guard, or
   * `null` otherwise.
   */
  #exactValue;

  /**
   * Constructs an instance. Use the static factory methods ({@link #exact},
   * {@link #union}, {@link #oneOf}, {@link #arrayOf}, {@link #from}) rather
   * than calling this directly.
   *
   * @param {FabricIota} iota The guard's `iota`.
   * @param {string} guardName The guard's name, as `.name` yields it.
   * @param {(item: BaseFabricValue) => boolean} acceptsFn The check predicate.
   * @param {?ReadonlyArray<BaseFabricValue>} [unionMembers] The flattened
   *   union members if this is a union guard, or `null` (the default).
   * @param {?BaseFabricValue} [exactValue] The expected value if this is an
   *   exact guard, or `null` (the default).
   */
  constructor(iota, guardName, acceptsFn, unionMembers = null,
      exactValue = null) {
    super(iota);

    if (typeof guardName !== 'string') {
      throw FlanArgError.mustBe('guardName', 'string');
    } else if (typeof acceptsFn !== 'function') {
      throw FlanArgError.mustBe('acceptsFn', 'function');
    } else if ((unionMembers !== null) && !Array.isArray(unionMembers)) {
      throw FlanArgError.mustBe('unionMembers', 'Array|null');
    } else if (exactValue !== null) {
      BaseFabricValue.mustBeValue(exactValue);
    }

    this.#guardName    = guardName;
    this.#acceptsFn    = acceptsFn;
    this.#unionMembers = unionMembers;
    this.#exactValue   = exactValue;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The guard's name as a plain JS string. */
  get guardName() {
    return this.#guardName;
  }

  /**
   * @returns {?ReadonlyArray<BaseFabricValue>} The flattened union members if
   * this is a union guard, or `null` otherwise.
   */
  get unionMembersElseNull() {
    return this.#unionMembers;
  }

  /**
   * @returns {?BaseFabricValue} The expected value if this is an exact guard,
   * or `null` otherwise.
   */
  get exactValueElseNull() {
    return this.#exactValue;
  }

  /**
   * Whether this guard accepts `item`, as a JS boolean.
   *
   * @param {BaseFabricValue} item The item to check.
   * @returns {boolean} `true` if accepted, `false` otherwise.
   */
  accepts(item) {
    BaseFabricValue.mustBeValue(item);
    return this.#acceptsFn(item);
  }

  /**
   * Asserts that this guard accepts `item`, throwing `NotAccepted` otherwise.
   *
   * @param {BaseFabricValue} item The item to check.
   * @throws {FlanRuntimeError} Thrown if `item` is not accepted (or if an
   *   underlying predicate/guard throws).
   */
  assertAccepts(item) {
    if (!this.accepts(item)) {
      throw FlanRuntimeError.notAccepted(this.#guardName, item.className);
    }
  }

  /**
   * @returns {FabricSymbol} The model method `get name`: this guard's name, as
   * a `symbol`.
   */
  ['_model_get name']() {
    return new FabricSymbol(this.#guardName);
  }

  /**
   * The model method `accepts`, of the guard protocol: whether this guard
   * accepts the item.
   *
   * @param {BaseFabricValue} item The item.
   * @returns {FabricBoolean} The answer.
   */
  _model_accepts(item) {
    return FabricBoolean.from(this.accepts(item));
  }

  /**
   * The model method `assertAccepts`, of the guard protocol: produces `void`
   * if this guard accepts the item, and otherwise throws `NotAccepted`.
   *
   * @param {BaseFabricValue} item The item.
   * @returns {null} `null`, which is to say `void`.
   * @throws {FlanRuntimeError} Thrown if the item is not accepted.
   */
  _model_assertAccepts(item) {
    this.assertAccepts(item);
    return null;
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Guard';

  /** @type {FabricClass} The class of these objects, `Guard`. */
  static CLASS = FabricClass.define('Guard', -82n);

  /** @type {string} Default name for a guard made from an unnamed callable. */
  static DEFAULT_NAME = '(guard)';

  /** @type {number} Max character length for an exact scalar guard's name. */
  static #MAX_EXACT_NAME_LENGTH = 40;

  /** @type {Set<string>} Data types formatted verbatim for `exact`. */
  static #SCALAR_TYPES = new Set([
    'boolean', 'null', 'undefined', 'int', 'float', 'symbol', 'string',
    'blob', 'hash', 'quant'
  ]);

  /** @type {ReadonlyMap<string, BaseFabricValue>} Empty keyword map. */
  static #NO_KEYWORDS = new Map();

  /**
   * Whether `value` satisfies the guard protocol structurally: a class, a
   * built-in `Guard`, a `Forwarder` (checked across its vat on call), or a
   * user object whose class defines both `accepts` and `assertAccepts`.
   *
   * @param {BaseFabricValue} value The value to test.
   * @returns {boolean} `true` iff `value` is a guard.
   */
  static isGuard(value) {
    BaseFabricValue.mustBeValue(value);

    if ((value instanceof FabricClass) || (value instanceof FabricGuard)
        || (value instanceof FabricForwarder)) {
      return true;
    } else if (value instanceof FabricUserObject) {
      return (value.methodElseNull('accepts') !== null)
        && (value.methodElseNull('assertAccepts') !== null);
    }

    return false;
  }

  /**
   * Checks whether `guard` accepts `item`, using fast paths for classes and
   * built-in guards and calling `.accepts(item)` on user objects and
   * forwarders (requiring a `Boolean` result).
   *
   * @param {BaseFabricValue} guard The guard.
   * @param {BaseFabricValue} item The item to test.
   * @returns {boolean} `true` if accepted, `false` otherwise.
   */
  static memberAccepts(guard, item) {
    if (guard instanceof FabricClass) {
      return guard.isInstance(item);
    } else if (guard instanceof FabricGuard) {
      return guard.accepts(item);
    } else if (guard instanceof FabricUserObject) {
      const method = guard.methodElseNull('accepts');

      if (method === null) {
        throw FlanRuntimeError.objectLacksMethod(
          'method', guard.name, 'accepts');
      }

      return FabricGuard.#booleanOfMethodResult('accepts', method.call([item]));
    } else if (guard instanceof FabricForwarder) {
      const result = guard.forward(
        'accepts', [item], FabricGuard.#NO_KEYWORDS);

      return FabricGuard.#booleanOfMethodResult('accepts', result);
    }

    throw FlanRuntimeError.unsupportedMethod('accepts', guard.className);
  }

  /**
   * Gets the display name of a guard, without invoking any user methods.
   *
   * @param {BaseFabricValue} guard The guard.
   * @returns {string} Its name.
   */
  static nameOfGuard(guard) {
    if (guard instanceof FabricClass) {
      return guard.classNameString;
    } else if (guard instanceof FabricGuard) {
      return guard.guardName;
    } else if (guard instanceof FabricObject) {
      return guard.name ?? guard.className;
    }

    return guard.className;
  }

  /**
   * Computes the bounded display name for an exact-value guard: compact debug
   * form for short scalars (at most 40 characters), `(exact <className>)` for
   * a class (using the class's own name rather than its metaclass's), or
   * `(exact <ClassName>)` for compounds, other objects, iotas, and longer
   * scalars.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The name.
   */
  static exactNameOf(value) {
    if (value instanceof FabricClass) {
      return `(exact ${value.classNameString})`;
    }

    const typeName = value.typeName;

    if (FabricGuard.#SCALAR_TYPES.has(typeName)) {
      const tooLong =
        ((value instanceof FabricString)
          && (value.value.length > FabricGuard.#MAX_EXACT_NAME_LENGTH))
        || ((value instanceof FabricBlob)
          && (value.length > FabricGuard.#MAX_EXACT_NAME_LENGTH))
        || ((value instanceof FabricSymbol)
          && (value.string.length > FabricGuard.#MAX_EXACT_NAME_LENGTH));

      if (!tooLong) {
        const text = DebugStringifier.stringify(
          value, DebugStringifier.COMPACT);

        if (text.length <= FabricGuard.#MAX_EXACT_NAME_LENGTH) {
          return text;
        }
      }
    }

    return `(exact ${value.className})`;
  }

  /**
   * Makes an exact-value guard accepting only values equal to `value` by
   * `:==:`.
   *
   * @param {IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {BaseFabricValue} value The expected value.
   * @returns {FabricGuard} The guard.
   */
  static exact(iotaFactory, value) {
    BaseFabricValue.mustBeValue(value);

    const guardName = FabricGuard.exactNameOf(value);

    return new FabricGuard(
      iotaFactory.makeIota(guardName),
      guardName,
      (item) => item.equals(value),
      null,
      value);
  }

  /**
   * Makes a union guard from one or more already-validated guards: flattens
   * nested built-in unions, deduplicates by identity (and exact guards by
   * `:==:` of their values) keeping the first occurrence, and returns the lone
   * member (or an input union whose members already match) directly.
   *
   * @param {IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {ReadonlyArray<BaseFabricValue>} members Non-empty list of guards.
   * @returns {BaseFabricValue} The union guard, or an existing guard.
   */
  static union(iotaFactory, members) {
    /** @type {Array<BaseFabricValue>} */
    const flat = [];
    /** @type {Set<BaseFabricValue>} */
    const seen = new Set();
    /** @type {Array<BaseFabricValue>} */
    const seenExacts = [];

    for (const member of members) {
      const parts = (member instanceof FabricGuard)
        ? (member.unionMembersElseNull ?? [member])
        : [member];

      for (const part of parts) {
        if (seen.has(part)) {
          continue;
        }

        const exactVal = (part instanceof FabricGuard)
          ? part.exactValueElseNull
          : null;

        if (exactVal !== null) {
          if (seenExacts.some((v) => v.equals(exactVal))) {
            continue;
          }

          seenExacts.push(exactVal);
        }

        seen.add(part);
        flat.push(part);
      }
    }

    if (flat.length === 1) {
      return flat[0];
    }

    for (const member of members) {
      if (member instanceof FabricGuard) {
        const existing = member.unionMembersElseNull;

        if ((existing !== null) && (existing.length === flat.length)
            && existing.every((m, i) => m === flat[i])) {
          return member;
        }
      }
    }

    const frozen    = Object.freeze(flat);
    const guardName = frozen.map((m) => FabricGuard.nameOfGuard(m)).join(' | ');

    return new FabricGuard(
      iotaFactory.makeIota(guardName),
      guardName,
      (item) => {
        for (const m of frozen) {
          if (FabricGuard.memberAccepts(m, item)) {
            return true;
          }
        }

        return false;
      },
      frozen);
  }

  /**
   * Makes a guard accepting any of one or more values by `:==:`: deduplicates
   * values by `:==:` keeping the first occurrence, returning a single exact
   * guard if one remains and a union of exact guards otherwise.
   *
   * @param {IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {ReadonlyArray<BaseFabricValue>} values Non-empty list of values.
   * @returns {FabricGuard} The guard.
   */
  static oneOf(iotaFactory, values) {
    /** @type {Array<BaseFabricValue>} */
    const unique = [];

    for (const value of values) {
      BaseFabricValue.mustBeValue(value);

      if (!unique.some((seen) => seen.equals(value))) {
        unique.push(value);
      }
    }

    if (unique.length === 1) {
      return FabricGuard.exact(iotaFactory, unique[0]);
    }

    const exacts = unique.map((v) => FabricGuard.exact(iotaFactory, v));

    return /** @type {FabricGuard} */ (FabricGuard.union(iotaFactory, exacts));
  }

  /**
   * Makes an array-element guard accepting dense arrays (no holes) whose
   * elements all pass `element`.
   *
   * @param {IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {BaseFabricValue} element The already-validated element guard.
   * @returns {FabricGuard} The guard.
   */
  static arrayOf(iotaFactory, element) {
    const elemName  = FabricGuard.nameOfGuard(element);
    const guardName = FabricGuard.#hasTopLevelUnion(elemName)
      ? `[...(${elemName})]`
      : `[...${elemName}]`;

    return new FabricGuard(
      iotaFactory.makeIota(guardName),
      guardName,
      (item) => {
        if (!(item instanceof FabricArray) || (item.size !== item.length)) {
          return false;
        }

        const len = item.length;

        for (let i = 0; i < len; i++) {
          const el = /** @type {BaseFabricValue} */ (item.getElseNull(i));

          if (!FabricGuard.memberAccepts(element, el)) {
            return false;
          }
        }

        return true;
      });
  }

  /**
   * Makes a guard wrapping a callable predicate that must return a `Boolean`.
   *
   * @param {IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {BaseFabricValue} predicate The callable object.
   * @param {Caller} caller Its validated caller.
   * @param {?string} [explicitName] Explicit name from `name:`, or `null`.
   * @returns {FabricGuard} The guard.
   */
  static from(iotaFactory, predicate, caller, explicitName = null) {
    // Only inherit a name from a `Function`; a callable user object's `iota`
    // name is its class's name, which would read like that class guard.
    const iotaName  = explicitName
      ?? ((predicate instanceof FabricFunction) ? predicate.name : null);
    const guardName = iotaName ?? FabricGuard.DEFAULT_NAME;

    return new FabricGuard(
      iotaFactory.makeIota(iotaName),
      guardName,
      (item) => {
        const result = caller([item]);

        if (result instanceof FabricBoolean) {
          return result.value;
        }

        const got = (result === null)
          ? '`void`'
          : `a value of class \`${result.className}\``;

        throw FlanRuntimeError.functionFunctionResult(
          'from', 'a `Boolean`', got);
      });
  }

  /**
   * Whether `name` contains ` | ` at top level (outside `(...)`, `[...]`, and
   * double-quoted strings), so `arrayOf` wraps it in parentheses.
   *
   * @param {string} name The element guard's display name.
   * @returns {boolean} `true` if `name` has a top-level union separator.
   */
  static #hasTopLevelUnion(name) {
    if (!name.includes(' | ')) {
      return false;
    }

    let depth    = 0;
    let inString = false;

    for (let i = 0; i < name.length; i++) {
      const ch = name[i];

      if (inString) {
        if (ch === '\\') {
          i++;
        } else if (ch === '"') {
          inString = false;
        }
      } else if (ch === '"') {
        inString = true;
      } else if ((ch === '(') || (ch === '[')) {
        depth++;
      } else if (((ch === ')') || (ch === ']')) && (depth > 0)) {
        depth--;
      } else if ((depth === 0) && name.startsWith(' | ', i)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Checks that a protocol method (`.accepts()`) returned a `Boolean`.
   *
   * @param {string} methodName The method name.
   * @param {?BaseFabricValue} result The returned value, or `null` for `void`.
   * @returns {boolean} The JS boolean.
   */
  static #booleanOfMethodResult(methodName, result) {
    if (result instanceof FabricBoolean) {
      return result.value;
    }

    const got = (result === null)
      ? '`void`'
      : `a value of class \`${result.className}\``;

    throw FlanRuntimeError.methodResult(methodName, 'a `Boolean`', got);
  }

  static {
    Object.freeze(this);
  }
}
