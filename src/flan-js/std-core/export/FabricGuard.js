import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricClass, FabricFunction,
  FabricObject, FabricSymbol, FabricUserObject, SystemIotas
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError, SpanText } from '@this/error';
import { IdentifierUtil } from '@this/text-syntax';

import { FabricForwarder } from '#x/FabricForwarder';

/** @typedef {import('@this/data-model').Caller} Caller */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('@this/data-model').IotaMaker} IotaMaker */
/** @typedef {{ path?: string, start?: number, length?: number }} ErrorSpan */

/**
 * A built-in guard, per the manual's page on `Guard`: an object of class
 * `Guard` (in `core:base`, final, under `Object`, not constructable with
 * `new`), made by the constructors of `core:guards` (`exact`, `union`, `oneOf`,
 * `arrayOf`, and `from`). Implements the guard protocol (`.accepts()` and
 * `.assertAccepts()`, throwing `NotAccepted` on failure, as `Class` does) and
 * `.name`, a `symbol` used in `NotAccepted` messages (or, when named by a
 * `span:`, the span's location form, with `NotAccepted` carrying that span).
 */
export class FabricGuard extends FabricObject {
  /** @type {FabricSymbol} The guard's display name (what `.name` yields). */
  #guardName;

  /**
   * @type {?ErrorSpan} The span where this guard was made when it is
   * identified by `span:` (no explicit `name:`), or `null` otherwise.
   */
  #guardSpan;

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
   * @param {?ErrorSpan} [guardSpan] The span if this guard is identified by
   *   `span:`, or `null` (the default).
   */
  constructor(iota, guardName, acceptsFn, unionMembers = null,
      exactValue = null, guardSpan = null) {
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

    if ((guardSpan !== null) && (typeof guardSpan !== 'object')) {
      throw FlanArgError.mustBe('guardSpan', 'ErrorSpan|null');
    }

    this.#guardName    = new FabricSymbol(guardName);
    this.#guardSpan    = guardSpan;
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
    return this.#guardName.string;
  }

  /**
   * @returns {?ErrorSpan} The span identifying this guard when it was named by
   * `span:`, or `null` otherwise.
   */
  get guardSpanElseNull() {
    return this.#guardSpan;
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
      if (this.#guardSpan !== null) {
        throw FlanRuntimeError.notAcceptedAt(this.#guardSpan, item.className);
      }

      throw FlanRuntimeError.notAccepted(this.guardName, item.className);
    }
  }

  /**
   * @returns {FabricSymbol} The model method `get name`: this guard's name, as
   * a `symbol`.
   */
  ['_model_get name']() {
    return this.#guardName;
  }

  /**
   * The model method `accepts`, of the guard protocol: whether this guard
   * accepts the item.
   *
   * @param {BaseFabricValue} item The item.
   * @returns {FabricBoolean} The result.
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
  static CLASS = FabricClass.define('Guard');

  /** @type {string} Neutral name for an exact-value guard. */
  static EXACT_NAME = '(exact guard)';

  /** @type {string} Neutral name for a union guard. */
  static UNION_NAME = '(union guard)';

  /** @type {string} Neutral name for an array-element guard. */
  static ARRAY_NAME = '(array guard)';

  /** @type {string} Neutral name for a predicate guard. */
  static PREDICATE_NAME = '(predicate guard)';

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

      FabricObject.noteCallback();

      return FabricGuard.#booleanOfMethodResult('accepts', method.call([item]));
    } else if (guard instanceof FabricForwarder) {
      FabricObject.noteCallback();

      const result = guard.forward(
        'accepts', [item], FabricGuard.#NO_KEYWORDS);

      return FabricGuard.#booleanOfMethodResult('accepts', result);
    }

    throw FlanRuntimeError.unsupportedMethod('accepts', guard.className);
  }

  /**
   * Makes an exact-value guard accepting only values equal to `value` by
   * `:==:`.
   *
   * @param {IotaMaker} iotaFactory The vat's `iota` factory, or
   *   `SystemIotas.INTERNAL` for a guard which no program can reach.
   * @param {BaseFabricValue} value The expected value.
   * @param {?string} [explicitName] Explicit name from `name:`, or `null`.
   * @param {?ErrorSpan} [span] Span from `span:`, or `null`.
   * @returns {FabricGuard} The guard.
   */
  static exact(iotaFactory, value, explicitName = null, span = null) {
    BaseFabricValue.mustBeValue(value);

    const { guardName, iotaName, guardSpan } = FabricGuard.#resolveNaming(
      explicitName, span, null, FabricGuard.EXACT_NAME);

    return new FabricGuard(
      iotaFactory.makeIota(iotaName),
      guardName,
      (item) => item.equals(value),
      null,
      value,
      guardSpan);
  }

  /**
   * Makes a union guard from one or more already-validated guards: flattens
   * nested built-in unions, deduplicates by identity (and exact guards by
   * `:==:` of their values) keeping the first occurrence, and -- when neither
   * `explicitName` nor a locatable `span` is given -- returns the lone member
   * (or an input union whose members already match) directly.
   *
   * @param {IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {ReadonlyArray<BaseFabricValue>} members Non-empty list of guards.
   * @param {?string} [explicitName] Explicit name from `name:`, or `null`.
   * @param {?ErrorSpan} [span] Span from `span:`, or `null`.
   * @returns {BaseFabricValue} The union guard, or an existing guard.
   */
  static union(iotaFactory, members, explicitName = null, span = null) {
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

    const hasNaming = (explicitName !== null)
      || (FabricGuard.#spanLocation(span) !== null);

    if (!hasNaming) {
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
    }

    const frozen = Object.freeze(flat);
    const { guardName, iotaName, guardSpan } = FabricGuard.#resolveNaming(
      explicitName, span, null, FabricGuard.UNION_NAME);

    return new FabricGuard(
      iotaFactory.makeIota(iotaName),
      guardName,
      (item) => {
        for (const m of frozen) {
          if (FabricGuard.memberAccepts(m, item)) {
            return true;
          }
        }

        return false;
      },
      frozen,
      null,
      guardSpan);
  }

  /**
   * Makes a guard accepting any of one or more values by `:==:`: deduplicates
   * values by `:==:` keeping the first occurrence, returning a single exact
   * guard if one remains and a union of exact guards otherwise.
   *
   * @param {IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {ReadonlyArray<BaseFabricValue>} values Non-empty list of values.
   * @param {?string} [explicitName] Explicit name from `name:`, or `null`.
   * @param {?ErrorSpan} [span] Span from `span:`, or `null`.
   * @returns {FabricGuard} The guard.
   */
  static oneOf(iotaFactory, values, explicitName = null, span = null) {
    /** @type {Array<BaseFabricValue>} */
    const unique = [];

    for (const value of values) {
      BaseFabricValue.mustBeValue(value);

      if (!unique.some((seen) => seen.equals(value))) {
        unique.push(value);
      }
    }

    if (unique.length === 1) {
      return FabricGuard.exact(iotaFactory, unique[0], explicitName, span);
    }

    // No program can reach these: it has only the union.
    const exacts = unique.map((v) =>
      FabricGuard.exact(SystemIotas.INTERNAL, v));

    return /** @type {FabricGuard} */ (
      FabricGuard.union(iotaFactory, exacts, explicitName, span));
  }

  /**
   * Makes an array-element guard accepting dense arrays (no holes) whose
   * elements all pass `element`.
   *
   * @param {IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {BaseFabricValue} element The already-validated element guard.
   * @param {?string} [explicitName] Explicit name from `name:`, or `null`.
   * @param {?ErrorSpan} [span] Span from `span:`, or `null`.
   * @returns {FabricGuard} The guard.
   */
  static arrayOf(iotaFactory, element, explicitName = null, span = null) {
    const { guardName, iotaName, guardSpan } = FabricGuard.#resolveNaming(
      explicitName, span, null, FabricGuard.ARRAY_NAME);

    return new FabricGuard(
      iotaFactory.makeIota(iotaName),
      guardName,
      (item) => {
        if (!(item instanceof FabricArray) || (item.size !== item.length)) {
          return false;
        }

        const items = item.items();

        while (items.next()) {
          const el = /** @type {BaseFabricValue} */ (items.element);

          if (!FabricGuard.memberAccepts(element, el)) {
            return false;
          }
        }

        return true;
      },
      null,
      null,
      guardSpan);
  }

  /**
   * Makes a guard wrapping a callable predicate that must return a `Boolean`.
   *
   * @param {IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {BaseFabricValue} predicate The callable object.
   * @param {Caller} caller Its validated caller.
   * @param {?string} [explicitName] Explicit name from `name:`, or `null`.
   * @param {?ErrorSpan} [span] Span from `span:`, or `null`.
   * @returns {FabricGuard} The guard.
   */
  static from(iotaFactory, predicate, caller, explicitName = null,
      span = null) {
    // Only inherit a name from a `Function`; a callable user object's `iota`
    // name is its class's name, which would read like that class guard.
    const inherited = (predicate instanceof FabricFunction)
      ? predicate.name
      : null;
    const { guardName, iotaName, guardSpan } = FabricGuard.#resolveNaming(
      explicitName, span, inherited, FabricGuard.PREDICATE_NAME);

    return new FabricGuard(
      iotaFactory.makeIota(iotaName),
      guardName,
      (item) => {
        FabricObject.noteCallback();

        const result = caller([item]);

        if (result instanceof FabricBoolean) {
          return result.value;
        }

        const got = (result === null)
          ? '`void`'
          : `a value of class \`${IdentifierUtil.loneNameTextOf(result.className)}\``;

        throw FlanRuntimeError.functionFunctionResult(
          'from', 'a `Boolean`', got);
      },
      null,
      null,
      guardSpan);
  }

  /**
   * Resolves a guard's display name, `iota` name, and identifying span from
   * `name:`, `span:`, an optional inherited function name, and the neutral
   * kind name.
   *
   * @param {?string} explicitName Explicit name from `name:`, or `null`.
   * @param {?ErrorSpan} span Span from `span:`, or `null`.
   * @param {?string} inheritedName Inherited `Function` name, or `null`.
   * @param {string} kindName Neutral fallback name for this guard kind.
   * @returns {{
   *   guardName: string, iotaName: ?string, guardSpan: ?ErrorSpan
   * }} The resolved naming.
   */
  static #resolveNaming(explicitName, span, inheritedName, kindName) {
    if (explicitName !== null) {
      return {
        guardName: explicitName, iotaName: explicitName, guardSpan: null
      };
    }

    const loc = FabricGuard.#spanLocation(span);

    if (loc !== null) {
      return { guardName: loc, iotaName: loc, guardSpan: span };
    }

    if (inheritedName !== null) {
      return {
        guardName: inheritedName, iotaName: inheritedName, guardSpan: null
      };
    }

    return { guardName: kindName, iotaName: null, guardSpan: null };
  }

  /**
   * Gets the without-text location string of `span`, or `null` if `span` is
   * `null` or produces no non-empty location (such as `{}` or `{ length: 3 }`).
   *
   * @param {?ErrorSpan} span The span, or `null`.
   * @returns {?string} The location text, or `null`.
   */
  static #spanLocation(span) {
    if (span === null) {
      return null;
    }

    const loc = SpanText.locationOf(null, null, span);

    return ((loc === null) || (loc === '')) ? null : loc;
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
      : `a value of class \`${IdentifierUtil.loneNameTextOf(result.className)}\``;

    throw FlanRuntimeError.methodResult(methodName, 'a `Boolean`', got);
  }

  static {
    Object.freeze(this);
  }
}
