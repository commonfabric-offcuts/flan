import {
  FabricArray, FabricIota, FabricMessage, FabricObject, FabricPickle,
  FabricRecord, IotaFactory
} from '@this/data-model';
import { FlanError, FlanRuntimeError } from '@this/error';
import { BuiltIns, FabricDebugState } from '@this/std-builtins';
import {
  FabricBreaker, FabricError, FabricFileSystem, FabricForwarder,
  FabricInputStream, FabricIntrinsics, FabricOutputStream, FabricTerminal,
  FabricVats
} from '@this/std-core';

import { ErrorValues } from '#p/ErrorValues';
import { Frames } from '#p/Frames';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/std-core').ByteSource} ByteSource */
/** @typedef {import('@this/std-core').PrintSink} PrintSink */
/** @typedef {import('#x/Vat').Vat} Vat */
/** @typedef {import('#p/VatHandle').VatHandle} VatHandle */

/**
 * One vat, as crossing between vats sees it: its maker of `iota`s (by which
 * it is known), the vat itself and its host side where there are such, what
 * of other vats it holds in their place (its forwarders, the objects made
 * again in it, and its stand-in `iota`s), so that a value crossing into it
 * twice is the same thing in it both times, and which of its own objects
 * each forwarder or object made again in another vat stands for, until it
 * ends.
 */
export class VatSide {
  /** @type {IotaFactory} The vat's maker of `iota`s. */
  #iotaFactory;

  /**
   * @type {?Vat} The vat, once it says so; `null` before (or for none), and
   * once it has ended.
   */
  vat = null;

  /**
   * @type {?VatHandle} The vat's host side, if another vat (or a host) made
   * it with `VatMaker`; `null` for a vat a host made itself.
   */
  handle = null;

  /**
   * @type {WeakMap<BaseFabricValue, BaseFabricValue>} What stands in this
   * vat for each object or `iota` of another vat which has crossed into it:
   * a forwarder, an object made again, or a stand-in `iota`. Weak, so that
   * an object nothing else holds, such as one of a vat which has ended, is
   * not kept alive by having crossed.
   */
  #locals = new WeakMap();

  /**
   * @type {WeakMap<FabricObject, BaseFabricValue>} What each object of
   * another vat which stands for an object of this one (a forwarder, or an
   * object made again) stands for. Weak, so that an entry lives as long as
   * what stands for the object; and let go of at this vat's ending, so that
   * what stands for an object of an ended vat holds nothing of it.
   */
  #origins = new WeakMap();

  /**
   * @type {Map<bigint, FabricIota>} The `iota` this vat holds for each fixed
   * number of a built-in capability object (`stdout` `-2`, and so on): its
   * own object's, or that of the one of the kind which crossed into it
   * first.
   */
  #claims = new Map();

  /**
   * @type {Array<FabricFileSystem|FabricVats>} The `fileSystem` and `vats`
   * objects made again in this vat, beside its own, which its ending
   * finishes as it does its own.
   */
  #extras = [];

  /**
   * Constructs an instance. Use {@link VatSides.of}.
   *
   * @param {IotaFactory} iotaFactory The vat's maker of `iota`s.
   */
  constructor(iotaFactory) {
    this.#iotaFactory = iotaFactory;
    Object.seal(this);
  }

  /** @returns {IotaFactory} The vat's maker of `iota`s. */
  get iotaFactory() {
    return this.#iotaFactory;
  }

  /**
   * @returns {ReadonlyArray<FabricFileSystem|FabricVats>} The `fileSystem`
   * and `vats` objects made again in this vat.
   */
  get extras() {
    return this.#extras;
  }

  /**
   * Notes that this vat holds a built-in capability object (or its `iota`)
   * with a fixed number, which is then this vat's for that object.
   *
   * @param {FabricIota} iota The object's `iota`.
   */
  claim(iota) {
    if (VatSides.isCapabilityNumber(iota.sequence)
        && !this.#claims.has(iota.sequence)) {
      this.#claims.set(iota.sequence, iota);
    }
  }

  /**
   * Gets the `iota` this vat holds for a fixed number, if any.
   *
   * @param {bigint} sequence The number.
   * @returns {?FabricIota} The `iota`, or `null`.
   */
  claimElseNull(sequence) {
    return this.#claims.get(sequence) ?? null;
  }

  /**
   * Forgets what this vat holds of other vats, and what stands in other
   * vats for its own objects holds of them, as its ending does.
   */
  clear() {
    this.#locals  = new WeakMap();
    this.#origins = new WeakMap();
    this.#extras.length = 0;
  }

  /**
   * Gets what stands in this vat for a value of another vat, if anything
   * does yet.
   *
   * @param {BaseFabricValue} origin The value.
   * @returns {?BaseFabricValue} What stands for it, or `null`.
   */
  localElseNull(origin) {
    return this.#locals.get(origin) ?? null;
  }

  /**
   * Gets the object of this vat which an object of another stands for, if
   * this vat has not ended.
   *
   * @param {FabricObject} standIn What stands for it: a forwarder, or an
   *   object made again.
   * @returns {?BaseFabricValue} The object, or `null`.
   */
  originElseNull(standIn) {
    return this.#origins.get(standIn) ?? null;
  }

  /**
   * Records the object of this vat which an object of another stands for.
   *
   * @param {FabricObject} standIn What stands for it.
   * @param {BaseFabricValue} origin The object.
   */
  setOrigin(standIn, origin) {
    this.#origins.set(standIn, origin);
  }

  /**
   * Records what stands in this vat for a value of another vat.
   *
   * @param {BaseFabricValue} origin The value.
   * @param {BaseFabricValue} local What stands for it.
   * @returns {BaseFabricValue} `local`.
   */
  setLocal(origin, local) {
    this.#locals.set(origin, local);
    return local;
  }

  /**
   * Notes a `fileSystem` or `vats` object made again in this vat.
   *
   * @param {FabricFileSystem|FabricVats} extra The object.
   */
  addExtra(extra) {
    this.#extras.push(extra);
  }

  static {
    Object.freeze(this);
  }
}

/**
 * Crossing between vats, per the manual's page on `vats`: how a value
 * crosses from one vat into another (in a vat's grant, the arguments of a
 * call of a vat, and its result, and in a cross-vat call of a forwarder),
 * and the cross-vat call itself. A value crosses as follows:
 *
 * * Data crosses as it is, being immutable.
 * * An `Error` is made again in the receiving vat, of the same problem and
 *   stack (each crossing as a value does), with its cause made again too.
 * * A built-in capability object (an output or input stream, a terminal
 *   object, a `fileSystem`, or `vats`) is made again in the receiving vat,
 *   of the same class and bound to the same host facility (a stream made
 *   again is closed with the original: closing either closes both):
 *   the one of each kind with a fixed number keeps it, where the receiving
 *   vat has no other with that number, and any other takes a fresh number
 *   of the vat's own. The exceptions are the standard streams (`stdin`,
 *   `stdout`, and `stderr`, by their fixed numbers), which cross as
 *   themselves where the receiving vat has no other with that number: the
 *   one sharing of an object between vats.
 * * The built-in objects every vat shares (the built-in classes and the
 *   built-in functions) cross as themselves. A vat's intrinsics are its
 *   own (their `iota()` is the vat's), and cross as any other object does.
 * * Any other object (an exit breaker or a block's breaker among them)
 *   becomes a forwarder (`FabricForwarder`) in the receiving vat, and any
 *   other `iota` a stand-in `iota`, each with a
 *   fresh number of the receiving vat's own; one which crosses back into
 *   its own vat is itself again, and one which crosses on to a third vat
 *   stands there for the original.
 *
 * Each vat holds one of these for each value which crosses into it, so that
 * a value crossing twice is the same thing both times. A class of static
 * methods only.
 */
export class VatSides {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {WeakMap<IotaFactory, VatSide>} Each vat's side, by its maker of
   * `iota`s.
   */
  static #SIDES = new WeakMap();

  /**
   * @type {WeakMap<FabricIota, { origin: FabricIota, side: VatSide }>} Each
   * stand-in `iota`'s original, and the vat that is of.
   */
  static #STAND_INS = new WeakMap();

  /**
   * @type {WeakMap<FabricObject, VatSide>} Each object made again in a vat
   * (a built-in capability object or an `Error`): the vat its original is
   * of, which holds the original (see `VatSide.originElseNull()`).
   */
  static #REMADE = new WeakMap();

  /**
   * @type {Set<bigint>} The fixed numbers of the built-in objects each vat
   * has its own of: the capability objects (`BuiltIns`), its intrinsics,
   * whose `iota()` is the vat's, and its exit breaker.
   */
  static #CAPABILITY_NUMBERS = new Set([...BuiltIns.SEQUENCES,
    FabricIntrinsics.SEQUENCE, FabricBreaker.EXIT_SEQUENCE]);

  /**
   * @type {Set<bigint>} The fixed numbers of the standard streams,
   * which cross as themselves.
   */
  static #STANDARD_STREAM_NUMBERS = new Set([-2n, -3n, -5n]);

  /**
   * Makes a cross-vat call: calls a method of an object of one vat, from
   * another, in the object's vat. The arguments cross into the object's vat,
   * and the result back into the calling one; an error the call raises is
   * made again in the calling vat, as a call of a vat's is, and one which
   * ends the object's vat ends it, the call then raising `VatEnded`.
   *
   * @param {FabricForwarder} forwarder The forwarder for the object.
   * @param {string} name The method's name.
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments.
   * @param {VatSide} callerSide The calling vat.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  static call(forwarder, name, args, keywords, callerSide) {
    const originSide = /** @type {VatSide} */ (forwarder.originSide);
    const handle     = originSide.handle;

    if (handle?.ended) {
      throw handle.endedErrorFor(callerSide.iotaFactory);
    }

    // The object's vat has not ended, so it still holds the object.
    const origin = /** @type {BaseFabricValue} */
      (originSide.originElseNull(forwarder));

    const inArgs     =
      args.map((a) => VatSides.cross(a, callerSide, originSide));
    const inKeywords = (keywords.size === 0)
      ? keywords
      : new Map([...keywords].map(([k, v]) =>
        [k, VatSides.cross(v, callerSide, originSide)]));

    // The call starts at the top of its vat's program, as far as stack
    // traces go, and leaves the state as it found it.
    const state       = Frames.state;
    const top         = state.top;
    const callSite    = state.callSite;
    const iotaFactory = state.iotaFactory;

    state.top         = null;
    state.callSite    = null;
    state.iotaFactory = originSide.iotaFactory;

    let result;

    try {
      result = new MethodCaller(name).invoke(origin, inArgs, inKeywords);
    } catch (e) {
      state.top         = top;
      state.callSite    = callSite;
      state.iotaFactory = iotaFactory;
      throw VatSides.#errorFor(e, originSide, callerSide);
    } finally {
      state.top         = top;
      state.callSite    = callSite;
      state.iotaFactory = iotaFactory;
    }

    return (result === null)
      ? null
      : VatSides.cross(result, originSide, callerSide);
  }

  /**
   * Crosses a value from one vat into another (see the class comment).
   *
   * @param {BaseFabricValue} value The value.
   * @param {VatSide} from The vat it is of.
   * @param {VatSide} to The vat it crosses into.
   * @returns {BaseFabricValue} What it is in `to`.
   */
  static cross(value, from, to) {
    if ((from === to) || (VatSides.identityInElseNull(value) === null)) {
      return value;
    }

    return VatSides.#crossDeep(value, from, to);
  }

  /**
   * Finds an identity-bearing value (an object or an `iota`) in a value, if
   * there is one: the value itself, or one held by it (an element, a
   * property, a pickle's payload, or a message's argument), at any depth.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {?(FabricObject|FabricIota)} The first one found, or `null` if
   *   the value is data.
   */
  static identityInElseNull(value) {
    if ((value instanceof FabricObject) || (value instanceof FabricIota)) {
      return value;
    } else if (value instanceof FabricPickle) {
      return VatSides.identityInElseNull(value.payload);
    } else if (value instanceof FabricMessage) {
      return VatSides.identityInElseNull(value.args)
        ?? VatSides.identityInElseNull(value.keywords);
    } else if (value instanceof FabricRecord) {
      for (const v of value.values()) {
        const found = VatSides.identityInElseNull(v);

        if (found !== null) {
          return found;
        }
      }
    } else if (value instanceof FabricArray) {
      // By item, so that a long run of holes is one step.
      const items = value.items();

      while (items.next()) {
        const element = items.element;
        const found   =
          (element === null) ? null : VatSides.identityInElseNull(element);

        if (found !== null) {
          return found;
        }
      }
    }

    return null;
  }

  /**
   * Tells whether a number is the fixed number of a built-in capability
   * object.
   *
   * @param {bigint} sequence The number.
   * @returns {boolean} Whether it is.
   */
  static isCapabilityNumber(sequence) {
    return VatSides.#CAPABILITY_NUMBERS.has(sequence);
  }

  /**
   * Gets the side of the vat a maker of `iota`s is of, making it if need be.
   *
   * @param {IotaFactory} iotaFactory The maker.
   * @returns {VatSide} The side.
   */
  static of(iotaFactory) {
    let side = VatSides.#SIDES.get(iotaFactory);

    if (side === undefined) {
      side = new VatSide(iotaFactory);
      VatSides.#SIDES.set(iotaFactory, side);
    }

    return side;
  }

  /**
   * Gets what an `Error` of one vat is in another, as it crosses as a value
   * does (see the class comment): made again there, once, and that one
   * each time it crosses.
   *
   * @param {FabricError} error The error.
   * @param {VatSide} from The vat it is of.
   * @param {VatSide} to The vat it crosses into.
   * @returns {FabricError} The error in `to`.
   */
  static remade(error, from, to) {
    return /** @type {FabricError} */ (VatSides.#objectFor(error, from, to));
  }

  /**
   * Crosses a value which holds something identity-bearing.
   *
   * @param {BaseFabricValue} value The value.
   * @param {VatSide} from The vat it is of.
   * @param {VatSide} to The vat it crosses into.
   * @returns {BaseFabricValue} What it is in `to`.
   */
  static #crossDeep(value, from, to) {
    if (value instanceof FabricIota) {
      return VatSides.#iotaFor(value, from, to);
    } else if (value instanceof FabricObject) {
      return VatSides.#objectFor(value, from, to);
    } else if (VatSides.identityInElseNull(value) === null) {
      return value;
    } else if (value instanceof FabricPickle) {
      return new FabricPickle(value.tag,
        VatSides.#crossDeep(value.payload, from, to));
    } else if (value instanceof FabricMessage) {
      return new FabricMessage(value.name,
        /** @type {FabricArray} */
        (VatSides.#crossDeep(value.args, from, to)),
        /** @type {FabricRecord} */
        (VatSides.#crossDeep(value.keywords, from, to)));
    } else if (value instanceof FabricRecord) {
      return new FabricRecord([...value.entries()].map(([k, v]) =>
        [k, VatSides.#crossDeep(v, from, to)]));
    } else if (value instanceof FabricArray) {
      const builder = new FabricArray.Builder();
      const items   = value.items();

      while (items.next()) {
        const element = items.element;

        if (element === null) {
          builder.addHoles(items.holeCount);
        } else {
          builder.addElement(VatSides.#crossDeep(element, from, to));
        }
      }

      return builder.build();
    }

    return value;
  }

  /**
   * Gets the error a cross-vat call raises for an error its call raised in
   * the object's vat.
   *
   * @param {*} e The error.
   * @param {VatSide} originSide The object's vat.
   * @param {VatSide} callerSide The calling vat.
   * @returns {*} What to throw.
   */
  static #errorFor(e, originSide, callerSide) {
    if ((FabricBreaker.escapeBreakerElseNull(e) !== null)
        && ((originSide.vat?.exitStatusOf(e) ?? null) === null)) {
      // A breaker's escape, other than the object's vat's own `exit` (which
      // ends that vat, below), goes on as it is, through the calling vat's
      // code, to the block, or the vat, it ends.
      return e;
    }

    const handle = originSide.handle;

    if (handle !== null) {
      return handle.errorForCaller(e, callerSide.iotaFactory);
    } else if (ErrorValues.endsRun(e) || !(e instanceof FlanError)) {
      // An error which ends the run of a vat a host made itself, or a
      // failure of the engine, goes on as it is, to its host.
      return e;
    }

    const carrier = ErrorValues.carrierOf(e, originSide.iotaFactory);
    const error   = (carrier instanceof FlanRuntimeError)
      ? carrier.value
      : null;

    return (error instanceof FabricError)
      ? VatSides.remade(error, originSide, callerSide).carrier
      : e;
  }

  /**
   * Gets the forwarder in a vat for an object of another.
   *
   * @param {BaseFabricValue} origin The object.
   * @param {VatSide} originSide The vat it is of.
   * @param {VatSide} to The vat the forwarder is in.
   * @returns {FabricForwarder} The forwarder.
   */
  static #forwarderFor(origin, originSide, to) {
    const already = to.localElseNull(origin);

    if (already !== null) {
      return /** @type {FabricForwarder} */ (already);
    }

    const name      = /** @type {FabricObject} */ (origin).iota.name;
    const forwarder = new FabricForwarder(
      to.iotaFactory.makeSystemIota(name), originSide,
      (method, args, keywords) =>
        VatSides.call(forwarder, method, args, keywords, to));

    originSide.setOrigin(forwarder, origin);

    return /** @type {FabricForwarder} */ (to.setLocal(origin, forwarder));
  }

  /**
   * Gets what an `iota` of one vat is in another.
   *
   * @param {FabricIota} iota The `iota`.
   * @param {VatSide} from The vat it is of.
   * @param {VatSide} to The vat it crosses into.
   * @returns {FabricIota} What it is in `to`.
   */
  static #iotaFor(iota, from, to) {
    const already = to.localElseNull(iota);

    if (already !== null) {
      return /** @type {FabricIota} */ (already);
    }

    const standIn = VatSides.#STAND_INS.get(iota);

    if (standIn !== undefined) {
      return (standIn.side === to)
        ? standIn.origin
        : VatSides.#iotaFor(standIn.origin, standIn.side, to);
    }

    const sequence = iota.sequence;

    if ((sequence < 0n) && (sequence > IotaFactory.SYSTEM_FIRST)) {
      if (!VatSides.isCapabilityNumber(sequence)) {
        // A built-in every vat shares.
        return iota;
      }

      const claimed = to.claimElseNull(sequence);

      if ((claimed === null) || (claimed === iota)) {
        return iota;
      }
    }

    const local = to.iotaFactory.makeSystemIota(iota.name);

    VatSides.#STAND_INS.set(local, { origin: iota, side: from });

    return /** @type {FabricIota} */ (to.setLocal(iota, local));
  }

  /**
   * Gets what an object of one vat is in another.
   *
   * @param {FabricObject} object The object.
   * @param {VatSide} from The vat it is of.
   * @param {VatSide} to The vat it crosses into.
   * @returns {BaseFabricValue} What it is in `to`.
   */
  static #objectFor(object, from, to) {
    // What stands for an object of another vat (a forwarder, or an object
    // made again) is that object again in its own vat, and stands for it in
    // any other. Once that vat has ended, it stands for nothing, and crosses
    // as any other object of its own vat does.
    const originSide = (object instanceof FabricForwarder)
      ? /** @type {VatSide} */ (object.originSide)
      : (VatSides.#REMADE.get(object) ?? null);
    const origin     = originSide?.originElseNull(object) ?? null;

    if (origin !== null) {
      const side = /** @type {VatSide} */ (originSide);

      if (side === to) {
        return origin;
      }

      return (object instanceof FabricForwarder)
        ? VatSides.#forwarderFor(origin, side, to)
        : VatSides.#objectFor(/** @type {FabricObject} */ (origin), side, to);
    }

    const already = to.localElseNull(object);

    if (already !== null) {
      return already;
    }

    const { iota }   = object;
    const sequence   = iota.sequence;
    const fixed      = VatSides.isCapabilityNumber(sequence);
    const claimed    = fixed ? to.claimElseNull(sequence) : null;
    const claimFree  = (claimed === null) || (claimed === iota);
    const newIota    = () => {
      if (fixed && (claimed === null)) {
        const result = IotaFactory.builtIn(sequence, /** @type {string} */
          (iota.name));

        to.claim(result);
        return result;
      }

      return to.iotaFactory.makeSystemIota(iota.name);
    };

    /** @type {BaseFabricValue} */
    let local;

    if (object instanceof FabricError) {
      const cause = (object.cause === null)
        ? null
        : VatSides.remade(object.cause, from, to);

      local = new FabricError(to.iotaFactory.makeIota(),
        VatSides.cross(object.problem, from, to), cause,
        /** @type {FabricArray} */ (VatSides.cross(object.stack, from, to)));
    } else if ((object instanceof FabricOutputStream)
        || (object instanceof FabricInputStream)) {
      if (VatSides.#STANDARD_STREAM_NUMBERS.has(sequence) && claimFree) {
        // A standard stream, the one object vats share.
        // TODO(danfuzz): Make a standard stream again in each vat it
        // crosses into, as every other built-in is, once a vat's reads and
        // writes go to the vat holding the stream as messages, so that no
        // object is shared between vats.
        to.claim(iota);
        return object;
      }

      // An input stream made again reads from the same source, with a
      // buffer of its own, so that which bytes each stream's reads get is
      // not specified. Either stream's closing is the other's too.
      // TODO(danfuzz): Route a stream made again's reads through the vat
      // holding the original, once cross-vat calls are messages, so that
      // the two share no source and lose no bytes to each other's buffers.
      local = (object instanceof FabricOutputStream)
        ? new FabricOutputStream(newIota(), VatSides.#sinkOf(object))
        : new FabricInputStream(newIota(), VatSides.#sourceOf(object));
    } else if (object instanceof FabricTerminal) {
      local = new FabricTerminal(newIota(), object.facility);
    } else if (object instanceof FabricDebugState) {
      local = new FabricDebugState(newIota());
    } else if (object instanceof FabricFileSystem) {
      const own = to.vat?.capabilityElseNull('fileSystem') ?? null;

      if ((own instanceof FabricFileSystem) && (own.opener === object.opener)) {
        local = own;
      } else {
        local = new FabricFileSystem(newIota(), to.iotaFactory, object.opener);
        to.addExtra(/** @type {FabricFileSystem} */ (local));
      }
    } else if (object instanceof FabricVats) {
      const own = to.vat?.capabilityElseNull(FabricVats.NAME) ?? null;

      if ((own instanceof FabricVats) && (own.maker === object.maker)) {
        local = own;
      } else {
        local = new FabricVats(newIota(), to.iotaFactory, object.maker);
        to.addExtra(/** @type {FabricVats} */ (local));
      }
    } else if ((sequence < 0n) && (sequence > IotaFactory.SYSTEM_FIRST)
        && !fixed) {
      // A built-in every vat shares.
      return object;
    } else {
      return VatSides.#forwarderFor(object, from, to);
    }

    if (local !== object) {
      VatSides.#REMADE.set(/** @type {FabricObject} */ (local), from);
      from.setOrigin(/** @type {FabricObject} */ (local), object);
    }

    return to.setLocal(object, local);
  }

  /**
   * Makes the print sink of an output stream made again from another: the
   * original's sink, but closed with the original, so that closing either
   * stream closes both.
   *
   * @param {FabricOutputStream} original The original stream.
   * @returns {PrintSink} The sink.
   */
  static #sinkOf(original) {
    const sink = original.sink;

    return Object.freeze({
      printStr:   (/** @type {string} */ text, /** @type {*} */ style) =>
        sink.printStr(text, style),
      printValue: (/** @type {BaseFabricValue} */ value,
          /** @type {*} */ format) =>
        sink.printValue(value, format),
      writeBytes: (typeof sink.writeBytes === 'function')
        ? (/** @type {Uint8Array} */ bytes) => sink.writeBytes?.(bytes)
        : undefined,
      close:      () => original.close(),
      get closed() { return original.closed; },
      get isTerminal() { return sink.isTerminal; },
      get columns() { return sink.columns; }
    });
  }

  /**
   * Makes the byte source of an input stream made again from another: the
   * original's source, but closed with the original, so that closing either
   * stream closes both.
   *
   * @param {FabricInputStream} original The original stream.
   * @returns {ByteSource} The source.
   */
  static #sourceOf(original) {
    const source = original.source;

    return Object.freeze({
      read:  (/** @type {Uint8Array} */ buffer) => source.read(buffer),
      close: () => original.close(),
      get closed() { return original.closed; },
      get isTerminal() { return source.isTerminal; }
    });
  }

  static {
    Object.freeze(this);
  }
}
