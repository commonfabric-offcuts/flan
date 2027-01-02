import { FabricIota, FabricRecord, SystemIotas } from '@this/data-model';
import {
  FlanRuntimeError, FlanSyntaxError, ProblemCatalog
} from '@this/error';
import { FabricDebugger, FabricDebuggerFormat } from '@this/std-builtins';
import {
  FabricError, FabricFileSystem, FabricForwarder, FabricInputStream,
  FabricLoader, FabricOutputStream, FabricRewindableInputStream, FabricTerminal,
  FabricVats
} from '@this/std-core';

import { CallSite } from '#p/CallSite';
import { ErrorFrame } from '#p/ErrorFrame';
import { ErrorValues } from '#p/ErrorValues';
import { Frames } from '#p/Frames';
import { IdentityWalk } from '#p/IdentityWalk';
import { MethodCaller } from '#p/MethodCaller';
import { VatUnwind } from '#p/VatUnwind';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('@this/data-model').FabricObject} FabricObject */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('@this/error').FlanError} FlanError */
/** @typedef {import('#p/IdentityWalk').IdentityMap} IdentityMap */
/** @typedef {import('#x/Vat').Vat} Vat */
/** @typedef {import('#p/VatMessages').VatMessage} VatMessage */
/** @typedef {import('#p/Frames').VatCall} VatCall */
/** @typedef {import('#p/VatHandle').VatHandle} VatHandle */

/**
 * @typedef {{ ending: *, hasFirst: boolean, isFirst: boolean,
 *   thrown: ?FlanRuntimeError }} FailedDelivery
 * What went wrong in the delivery of a message: the carrier of the `Error`
 * which the method threw, or `null` if the vat of the supervisor ended; whether
 * that is the very `Error` which the method was given; whether it has that, as
 * itself or among its causes; and what ends the run of the program which a host
 * evaluates, or `null` if nothing does.
 */

/**
 * One vat, as the code for crossing between vats holds it: its maker of `iota`s
 * (which identifies it), the vat itself and its host side where there are such,
 * what of other vats it holds in their place (its forwarders, the objects made
 * again in it, and its stand-in `iota`s), so that a value crossing into it
 * twice is the same thing in it both times, and which of its own objects each
 * forwarder or object made again in another vat stands for, until it ends.
 */
export class VatSide {
  /** @type {IotaFactory} The vat's maker of `iota`s. */
  #iotaFactory;

  /**
   * @type {?Vat} The vat, once the constructor of `Vat` sets this; `null`
   * before (or for none), and once it has ended.
   */
  vat = null;

  /**
   * @type {?VatHandle} The vat's host side, if another vat (or a host) made
   * it with `VatMaker`; `null` for a vat a host made itself.
   */
  handle = null;

  /**
   * @type {boolean} Whether what this is the side of is a host, rather than a
   * vat. A host is never blocked.
   */
  isHost = false;

  /**
   * @type {Array<FlanError>} Errors which no call raised and no supervisor
   * handled, in order, of vats beneath this one (see
   * `VatMessages.sendError()`). Only a vat which a host made itself has any,
   * for the host to take.
   */
  unhandledErrors = [];

  /**
   * @type {boolean} Whether the vat is blocked: a call which it made into
   * another has not returned.
   */
  #isBlocked = false;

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
   * @returns {boolean} Whether the vat is blocked, so that a call into it is
   * an error (see {@link #blockedError}).
   */
  get isBlocked() {
    return this.#isBlocked;
  }

  /** @returns {boolean} Whether the vat has ended. */
  get ended() {
    return this.handle?.ended ?? false;
  }

  /**
   * @returns {ReadonlyArray<FabricFileSystem|FabricVats>} The `fileSystem`
   * and `vats` objects made again in this vat.
   */
  get extras() {
    return this.#extras;
  }

  /**
   * @returns {?VatSide} What made the vat with `VatMaker`: another vat, or a
   * host; or `null` for a vat which a host made itself.
   */
  get makerElseNull() {
    return this.handle?.makerSide ?? null;
  }

  /**
   * Notes that the vat is making a call into another, which blocks it until
   * {@link #unblock}. It can make no other meanwhile, as none of its code runs.
   */
  block() {
    this.#isBlocked = !this.isHost;
  }

  /**
   * Makes the error of a call into this vat while it is blocked: `VatBlocked`,
   * an `Error` of the calling vat, as `VatHandle.endedError()` makes one for a
   * vat which has ended.
   *
   * @returns {FlanRuntimeError} The error's carrier.
   */
  blockedError() {
    return new FabricError(SystemIotas.INTERNAL.makeIota(),
      ErrorValues.problemValueOf('VatBlocked', {}), null,
      Frames.captureInBuiltIn()).carrier;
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
   * Calls a function which crosses values into this vat for the system's own
   * use in it, which no program in the vat can reach. What stands for an object
   * of theirs takes no number of the vat's sequence, and is apart from what
   * stands for it if it crosses into the vat otherwise.
   *
   * @template T
   * @param {() => T} func The function.
   * @returns {T} What it returns.
   */
  internally(func) {
    const locals = this.#locals;

    this.#locals = new WeakMap();

    try {
      return this.#iotaFactory.internally(func);
    } finally {
      this.#locals = locals;
    }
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

  /** Notes that the call which the vat was making has returned. */
  unblock() {
    this.#isBlocked = false;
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
 * * A built-in capability object (an output or input stream, standard streams
 *   included, a terminal object, a `debugger` and its `format`, a `fileSystem`,
 *   `vats`, or a vat's `loader`) is made again in the receiving vat with a
 *   fresh `iota` from the receiving vat's `IotaFactory`, of the same class and
 *   bound to the same host facility (or, for `fileSystem` and `vats`, resolved
 *   to the receiving vat's own instance when it has one over the same host
 *   facility). Every stream made again shares its underlying state with the
 *   original (for an input stream: its source, buffered bytes, and closed
 *   state; for an output stream: its print sink and closed state), so reads and
 *   writes interleave in order and closing either closes both.
 * * The built-in objects every vat shares (built-in classes, metaclasses,
 *   shared `core:` functions, the data formats of `core:dataFormats`, and
 *   `core:intrinsics`'s standard set, whose `iota`s say so:
 *   `FabricIota#isShared`) cross as themselves.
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

  /** @type {MethodCaller} The method which a supervisor has to have. */
  static #UNHANDLED_ERROR = new MethodCaller('unhandledError');

  /** @type {MethodCaller} The method which a supervisor may have. */
  static #VAT_ENDED = new MethodCaller('vatEnded');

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
   * Makes a cross-vat call: calls a method of an object of one vat, from
   * another, in the object's vat. The arguments cross into the object's vat,
   * and the result back into the calling one; an error the call raises is
   * made again in the calling vat, as a call of a vat's is, and one which
   * ends the object's vat ends it, the call then raising `VatEnded`. The
   * calling vat is blocked until the call returns, and a call of an object of
   * a vat which is blocked raises `VatBlocked`, running none of its code. An
   * error from before any of the object's vat's code runs is the calling vat's
   * own, as one of a call within a vat is (see {@link #errorOfCall}).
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
    const origin     = originSide.originElseNull(forwarder);

    // A forwarder for an object of a vat which has ended crosses as an object
    // of the vat which has it. Yet a call by way of that vat is one into the
    // ended vat, even while the one between is blocked.
    const { handle } = (origin instanceof FabricForwarder)
      ? /** @type {VatSide} */ (origin.originSide)
      : originSide;

    if (callerSide.ended) {
      // A built-in's cleanup, on the way out of the ended vat, calls nothing.
      throw new VatUnwind();
    } else if (handle?.ended) {
      throw handle.endedError();
    } else if (originSide.isBlocked) {
      throw originSide.blockedError();
    }

    const [inArgs, inKeywords] =
      VatSides.crossArgs(args, keywords, callerSide, originSide);

    // The call starts at the top of its vat's program, as far as stack
    // traces go, and leaves the state as it found it.
    const state       = Frames.state;
    const top         = state.top;
    const callSite    = state.callSite;
    const iotaFactory = state.iotaFactory;
    const vatCall     = state.vatCall;
    const isChecking  = state.isCheckingArg;
    const call        =
      { side: originSide, outer: vatCall, held: null, isDone: false };

    state.top           = null;
    state.callSite      = null;
    state.iotaFactory   = originSide.iotaFactory;
    state.vatCall       = call;
    state.isCheckingArg = false;
    callerSide.block();

    let result;

    try {
      try {
        // The object's vat has not ended, so it still holds the object.
        result = new MethodCaller(name).invoke(
          /** @type {BaseFabricValue} */ (origin), inArgs,
          /** @type {ReadonlyMap<string, BaseFabricValue>} */ (inKeywords));
      } catch (e) {
        state.top           = top;
        state.callSite      = callSite;
        state.iotaFactory   = iotaFactory;
        state.isCheckingArg = isChecking;
        state.unsettled     = {
          thrown: e, side: originSide, outer: state.unsettled
        };

        throw VatSides.errorFor(
          VatSides.#errorOfCall(e, /** @type {BaseFabricValue} */ (origin),
            name, originSide, callerSide),
          originSide, callerSide);
      } finally {
        callerSide.unblock();
        state.top           = top;
        state.callSite      = callSite;
        state.iotaFactory   = iotaFactory;
        state.vatCall       = vatCall;
        state.isCheckingArg = isChecking;
        call.isDone         = true;
      }

      if (call.held !== null) {
        VatSides.writeOut(call, callerSide);
      }
    } finally {
      if (state.messages !== null) {
        state.messages.deliverAfterCall(callerSide);
      }
    }

    return VatSides.resultFor(result, originSide, callerSide);
  }

  /**
   * Crosses a value from one vat into another (see the class comment): data
   * as it is, and anything holding something identity-bearing with each such
   * thing in it crossed, in one walk of the value (see `IdentityWalk`).
   *
   * @param {BaseFabricValue} value The value.
   * @param {VatSide} from The vat it is of.
   * @param {VatSide} to The vat it crosses into.
   * @returns {BaseFabricValue} What it is in `to`.
   */
  static cross(value, from, to) {
    return (from === to)
      ? value
      : IdentityWalk.mapped(value, VatSides.#mapFor(from, to));
  }

  /**
   * Crosses the arguments of a call from one vat into another: the positional
   * ones, in order, and then the keyword ones, in the order of their keywords,
   * as a message's do.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @param {VatSide} from The vat they are of.
   * @param {VatSide} to The vat they cross into.
   * @returns {[Array<BaseFabricValue>, ?ReadonlyMap<string, BaseFabricValue>]}
   *   What each is in `to`.
   */
  static crossArgs(args, keywords, from, to) {
    const inArgs = args.map((a) => VatSides.cross(a, from, to));

    if ((keywords === null) || (keywords.size === 0)) {
      return [inArgs, keywords];
    }

    const record = /** @type {FabricRecord} */ (
      VatSides.cross(new FabricRecord([...keywords]), from, to));

    return [inArgs, new Map(record.entries())];
  }

  /**
   * Checks that an object can be a supervisor: that it has the method
   * `unhandledError()`. For a forwarder, that's the object which it stands for,
   * which we look at without a call. One of a vat which has ended passes.
   *
   * @param {FabricObject} supervisor The object.
   * @throws {FlanRuntimeError} Thrown if it lacks the method, as by a call of
   *   that.
   */
  static checkSupervisor(supervisor) {
    const object = (supervisor instanceof FabricForwarder)
      ? /** @type {VatSide} */ (supervisor.originSide)
        .originElseNull(supervisor)
      : supervisor;

    if (object !== null) {
      VatSides.#UNHANDLED_ERROR.checkHasMethod(object);
    }
  }

  /**
   * Delivers a message: calls the method of the supervisor which it's for, in
   * that object's vat, the arguments crossing into it. Nobody waits for what
   * comes of the call. One which ends the supervisor's vat ends that.
   *
   * @param {VatMessage} message The message, whose vats have not ended.
   * @param {?VatSide} caller The vat which control has returned to, whose code
   *   goes on once this is done, and so which takes no call meanwhile; or
   *   `null` for none.
   * @returns {{ failed: ?FailedDelivery, unwritten: ?FlanRuntimeError }} What
   *   went wrong, or `null` if nothing did; and the failure to write what the
   *   method printed, if that was held back, or `null` if there is none.
   */
  static deliver(message, caller) {
    const { from, reason, supervision, to, unhandled } = message;
    const { supervisor, vat } = supervision;
    const isOwn  = (from === to);
    const object = isOwn
      ? supervisor
      : /** @type {BaseFabricValue} */ (to.originElseNull(supervisor));
    const method = (unhandled === null)
      ? VatSides.#VAT_ENDED
      : VatSides.#UNHANDLED_ERROR;

    if (!method.isMethodOf(object)) {
      // It need not have `vatEnded()`. It was made sure to have the other.
      return { failed: null, unwritten: null };
    }

    const args = (unhandled === null)
      ? [vat, /** @type {FabricPickle} */ (reason)]
      : [unhandled.valueIn(from, isOwn), vat];

    // The call starts at the top of its vat's program, as one which another vat
    // makes does (see {@link #call}).
    const state       = Frames.state;
    const top         = state.top;
    const callSite    = state.callSite;
    const iotaFactory = state.iotaFactory;
    const vatCall     = state.vatCall;
    const isChecking  = state.isCheckingArg;
    const unsettled   = state.unsettled;
    const call        =
      { side: to, outer: vatCall, held: null, isDone: false };

    state.top           = null;
    state.callSite      = null;
    state.iotaFactory   = to.iotaFactory;
    state.vatCall       = call;
    state.isCheckingArg = false;
    state.unsettled     = null;
    caller?.block();

    /** @type {Array<BaseFabricValue>} */
    let inArgs = [];

    /** @type {?FailedDelivery} */
    let failed = null;

    try {
      try {
        inArgs = VatSides.crossArgs(args, null, from, to)[0];
        method.invoke(object, inArgs);
      } catch (e) {
        state.unsettled = { thrown: e, side: to, outer: state.unsettled };
        VatSides.settle();
        failed = VatSides.#failedDeliveryOf(
          e, to, (unhandled === null) ? null : inArgs[0]);
      }

      // The vat which control is with didn't make this call, so what was
      // printed in it is written out while it's still the call's.
      return { failed, unwritten: VatSides.#unwrittenOf(call) };
    } finally {
      caller?.unblock();
      state.top           = top;
      state.callSite      = callSite;
      state.iotaFactory   = iotaFactory;
      state.vatCall       = vatCall;
      state.isCheckingArg = isChecking;
      state.unsettled     = unsettled;
      call.isDone         = true;
    }
  }

  /**
   * Ends each vat which a `Ctrl-C` stopped in the middle of a call. It runs
   * nothing on its way out, and so leaves the calls which it cut off noted as
   * in progress, where a failure leaves none, having ended the vats itself.
   *
   * @param {?VatCall} outer The call into a vat which was in progress before
   *   what was interrupted began, or `null` for none.
   */
  static endInterrupted(outer) {
    /** @type {Array<VatHandle>} */
    const handles = [];

    for (let call = Frames.state.vatCall; (call !== outer) && (call !== null);
      call = call.outer) {
      const { handle } = call.side;

      if (handle !== null) {
        handles.push(handle);
      }
    }

    // All are marked first, as the ending of one ends those beneath it, for
    // another reason.
    for (const handle of handles) {
      handle.markInterrupted();
    }

    for (const handle of handles) {
      handle.passOn(handle.end());
    }
  }

  /**
   * Gets what a call from one vat into another throws in the calling vat, for
   * what its code threw in the called one. What ends the called vat ends it
   * here, and every vat beneath it. Then no more of an ended vat's code runs:
   * if the calling vat has ended (being beneath the called one, or having been
   * ended during the call), that is a {@link VatUnwind}, which its code cannot
   * catch. So the first code to observe an ending is that of the nearest caller
   * which has not itself ended, as `VatEnded`.
   *
   * @param {*} thrown What was thrown, which `Frames.state.unsettled` has too.
   * @param {VatSide} originSide The called vat.
   * @param {VatSide} callerSide The calling vat.
   * @returns {*} What to throw.
   */
  static errorFor(thrown, originSide, callerSide) {
    VatSides.settle();

    if (callerSide.ended) {
      return new VatUnwind();
    } else if (originSide.ended) {
      return /** @type {VatHandle} */ (originSide.handle).endedError();
    } else if (VatSides.#isOfCaller(thrown)) {
      return thrown;
    }

    // An error which ends the call: as an `Error` of the called vat, then made
    // again in the calling one.
    const carrier = ErrorValues.carrierOf(thrown, originSide.iotaFactory);
    const error   = (carrier instanceof FlanRuntimeError)
      ? carrier.value
      : null;

    return (error instanceof FabricError)
      ? VatSides.remade(error, originSide, callerSide).carrier
      : thrown;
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
    return /** @type {FabricError} */ (VatSides.cross(error, from, to));
  }

  /**
   * Gets what a call from one vat into another gives in the calling vat, for
   * what it gave in the called one.
   *
   * @param {?BaseFabricValue} result The result, or `null` for `void`.
   * @param {VatSide} originSide The called vat.
   * @param {VatSide} callerSide The calling vat.
   * @returns {?BaseFabricValue} What it is in the calling vat.
   * @throws {VatUnwind} Thrown if the calling vat was ended during the call,
   *   so that no more of its code runs.
   */
  static resultFor(result, originSide, callerSide) {
    if (callerSide.ended) {
      throw new VatUnwind();
    }

    return (result === null)
      ? null
      : VatSides.cross(result, originSide, callerSide);
  }

  /**
   * Settles what calls into vats threw: ends each vat which its throw ends.
   * There is more than one such throw only where the engine ran out of stack
   * in settling one, deep in calls, and threw in its turn, which the next call
   * out, or the host, then settles with it. So each is noted, by means which
   * take no stack, before anything is done about it, until all is done.
   */
  static settle() {
    for (let at = Frames.state.unsettled; at !== null; at = at.outer) {
      at.side.handle?.endFor(at.thrown);
    }

    Frames.state.unsettled = null;
  }

  /**
   * Writes out what was printed in a call into a vat and is still held back,
   * once the call has come to its end with a result, and the calling vat's
   * state is restored. A failure to write it is an error of the calling vat's,
   * as that of a call into a vat which is blocked is. This does nothing for a
   * call from a host, which writes out what is held itself, or from a vat which
   * has ended.
   *
   * @param {VatCall} call The call, whose `held` is not `null`.
   * @param {VatSide} callerSide The calling vat.
   * @throws {*} Thrown if it can't be written: an `Error` of the problem
   *   `IoFailed`.
   */
  static writeOut(call, callerSide) {
    if (callerSide.isHost || callerSide.ended) {
      return;
    }

    const problem = VatSides.#unwrittenOf(call)?.problem ?? null;

    if (problem !== null) {
      throw new FabricError(SystemIotas.INTERNAL.makeIota(),
        ErrorValues.problemValueOf(problem.name, problem.facts), null,
        Frames.captureInBuiltIn()).carrier;
    }
  }

  /**
   * Does what {@link #errorOfCall} does, for an error which is an `Error`
   * already, as one is which the system makes: that of a call which a built-in
   * object of the vat (a `Vat`, say) made into another which has ended or is
   * blocked, and what a `core:` function written in Flan raises. It has the
   * frames of that function's code, if any, before those of the call.
   *
   * @param {FabricError} error The error.
   * @param {VatSide} from The object's vat.
   * @param {VatSide} to The calling vat.
   * @returns {FabricError} The error, with an internal `iota` as it had.
   */
  static #builtInErrorOfCall(error, from, to) {
    const { cause, iota, problem } = error;
    const { callSite } = Frames.state;

    const inner = error.builtInFrames;
    const stack = (inner.length === 0)
      ? Frames.captureInBuiltIn()
      : [...inner, ...Frames.capture(
        callSite?.span ?? null, callSite?.builtIns ?? null)];

    return new FabricError(iota,
      /** @type {FabricPickle} */ (VatSides.cross(problem, from, to)),
      ((cause === null) || SystemIotas.isInternal(cause.iota))
        ? cause
        : VatSides.remade(cause, from, to),
      stack);
  }

  /**
   * Gets what a cross-vat call threw, with the frames of the built-ins which it
   * arose in, if it is an error from before any of the object's vat's code ran.
   * Such an error is of the call, and so is raised in the calling vat, with its
   * stack, just as the same call of an object of that vat would raise it (see
   * `Frames.errorOfCall()`): with the frames of the built-ins which made the
   * call, if any did, after that of the method, if it is one of a built-in
   * object which found the error itself. (An error which has left code of the
   * object's vat's program carries an `Error` with an `iota` of that vat's.)
   *
   * This is called with the calling vat's state restored.
   *
   * @param {*} thrown What was thrown.
   * @param {BaseFabricValue} origin The object which was called.
   * @param {string} name The method's name.
   * @param {VatSide} from The object's vat.
   * @param {VatSide} to The calling vat.
   * @returns {*} The error, or `thrown` if it is not such an error.
   */
  static #errorOfCall(thrown, origin, name, from, to) {
    if (!VatSides.#isOfCaller(thrown)) {
      return thrown;
    } else if ((thrown instanceof FlanRuntimeError)
        && (thrown.value !== null)) {
      return VatSides.#builtInErrorOfCall(
        /** @type {FabricError} */ (thrown.value), from, to).carrier;
    }

    const isOfCall = (thrown instanceof FlanRuntimeError)
      && ((thrown.builtIns !== null)
        || ProblemCatalog.isOfCall(thrown.problem?.name ?? '')
        || !new MethodCaller(name).isAnsweredBy(origin));

    if (!isOfCall) {
      // What made the call gives it the frames which it gives an error of an
      // object of its own.
      return thrown;
    }

    // The site is `null` for a host's call. One which calls another method is
    // of a built-in which made this call, such as an operator; but for the
    // check of an argument, which is part of the call that the site is of.
    const { callSite: site, isCheckingArg } = Frames.state;
    const outer = ((isCheckingArg || (site?.name === name))
      ? site
      : site?.calledBack())?.builtIns ?? CallSite.NONE;

    // One may be settled in the object's vat as being of the call (an argument
    // which its guard does not accept), where what made that is not known.
    const { name: problemName, facts } =
      /** @type {{ name: string, facts: object }} */ (thrown.problem);

    return FlanRuntimeError.withSpan(
      (thrown.builtIns === null)
        ? thrown
        : FlanRuntimeError.ofProblem(problemName, facts),
      site?.span ?? null, outer);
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
      to.iotaFactory.makeIota(name), originSide,
      (method, args, keywords) =>
        VatSides.call(forwarder, method, args, keywords, to),
      (origin instanceof FabricInputStream) ? origin.sourceName : null);

    originSide.setOrigin(forwarder, origin);

    return /** @type {FabricForwarder} */ (to.setLocal(origin, forwarder));
  }

  /**
   * Gets what went wrong in the delivery of a message.
   *
   * @param {*} thrown What the method threw, which has been settled.
   * @param {VatSide} to The supervisor's vat.
   * @param {?BaseFabricValue} first The `Error` which the method was given, or
   *   `null` if the message was not of one.
   * @returns {FailedDelivery} It.
   */
  static #failedDeliveryOf(thrown, to, first) {
    // The program of a vat which has no handle is run by a host, which ends the
    // vat.
    const endsRun = (to.handle === null) && (ErrorValues.endsVat(thrown)
      || ((to.vat?.exitStatusOf(thrown) ?? null) !== null));

    if (to.ended || endsRun) {
      return {
        ending: endsRun ? thrown : null, hasFirst: false, isFirst: false,
        thrown: null
      };
    }

    const carrier  = ErrorValues.carrierOf(thrown, to.iotaFactory);
    let   hasFirst = false;

    for (let error = carrier.value; error !== null; error = error.cause) {
      hasFirst ||= (error === first);
    }

    return {
      ending: null, hasFirst, isFirst: (carrier.value === first),
      thrown: carrier
    };
  }

  /**
   * Indicates whether what a call from one vat into another threw is an error
   * of the calling vat's: one which has left none of a program's code in the
   * called one, and which does not end the run. So it is one of a problem (or a
   * syntax error) which is not an `Error` yet, or it is an `Error` which has
   * the internal `iota` that the system made it with.
   *
   * @param {*} thrown What was thrown.
   * @returns {boolean} Whether it is.
   */
  static #isOfCaller(thrown) {
    return !ErrorValues.endsRun(thrown)
      && ((thrown instanceof FlanSyntaxError)
        || ((thrown instanceof FlanRuntimeError) && ((thrown.value === null)
          ? (thrown.problem !== null)
          : SystemIotas.isInternal(
            /** @type {FabricError} */ (thrown.value).iota))));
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

    if (iota.isShared) {
      // A built-in every vat shares.
      return iota;
    }

    const local = to.iotaFactory.makeIota(iota.name);

    VatSides.#STAND_INS.set(local, { origin: iota, side: from });

    return /** @type {FabricIota} */ (to.setLocal(iota, local));
  }

  /**
   * Gets the function which a walk of a value replaces each identity-bearing
   * value in it with, for crossing it.
   *
   * @param {VatSide} from The vat the value is of.
   * @param {VatSide} to The vat it crosses into.
   * @returns {IdentityMap} The function.
   */
  static #mapFor(from, to) {
    return (v) => ((v instanceof FabricIota)
      ? VatSides.#iotaFor(v, from, to)
      : VatSides.#objectFor(v, from, to));
  }

  /**
   * Gets what an object of one vat is in another.
   *
   * @param {FabricObject} object The object.
   * @param {VatSide} from The vat it is of.
   * @param {VatSide} to The vat it crosses into.
   * @returns {BaseFabricValue|ErrorFrame} What it is in `to`; or, for an
   *   `Error` which is not in `to` yet, the frame with which the walk makes it
   *   again there, once the walk has crossed the error's parts. The code of
   *   `from` determines how many errors are inside one another, so we leave
   *   them to the walk, which takes none of the engine's stack for them.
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

    const { iota } = object;

    /** @type {BaseFabricValue} */
    let local;

    if (object instanceof FabricError) {
      // It takes its number before what it holds does.
      const errorIota = to.iotaFactory.makeIota();

      return new ErrorFrame(object, VatSides.#mapFor(from, to),
        (problem, cause, stack) => VatSides.#setRemade(object,
          new FabricError(errorIota, problem, cause, stack,
            object.stackVat ?? from.iotaFactory),
          from, to));
    } else if ((object instanceof FabricOutputStream)
        || ((object instanceof FabricInputStream)
            && !(object instanceof FabricRewindableInputStream))) {
      // A remade stream shares its underlying state object with the original
      // so buffered bytes, position, line/column counts, parser state, and
      // closed state stay in sync across vats. `RewindableInputStream` crosses
      // as a forwarder instead, keeping its rewindable state private to its
      // own vat.
      // TODO(danfuzz): Route a remade stream's reads and writes through the
      // vat holding the original once cross-vat calls are messages.
      local = object.remake(to.iotaFactory.makeIota(iota.name));
    } else if (object instanceof FabricTerminal) {
      local = new FabricTerminal(
        to.iotaFactory.makeIota(iota.name), object.facility);
    } else if (object instanceof FabricLoader) {
      local = new FabricLoader(
        to.iotaFactory.makeIota(iota.name), to.iotaFactory, object.vat);
    } else if (object instanceof FabricDebugger) {
      const remade = new FabricDebugger(
        to.iotaFactory.makeIota(iota.name),
        to.iotaFactory.makeIota(FabricDebuggerFormat.NAME));

      VatSides.#REMADE.set(remade.format, from);
      from.setOrigin(remade.format, object.format);
      to.setLocal(object.format, remade.format);
      local = remade;
    } else if (object instanceof FabricDebuggerFormat) {
      // The format of its debugger made again.
      local = /** @type {FabricDebugger} */ (
        VatSides.#objectFor(object.debugger, from, to)).format;
    } else if (object instanceof FabricFileSystem) {
      const own = to.vat?.capabilityElseNull('fileSystem') ?? null;

      if ((own instanceof FabricFileSystem) && (own.opener === object.opener)) {
        return to.setLocal(object, own);
      }

      local = new FabricFileSystem(
        to.iotaFactory.makeIota(iota.name), to.iotaFactory, object.opener);
      to.addExtra(/** @type {FabricFileSystem} */ (local));
    } else if (object instanceof FabricVats) {
      const own = to.vat?.capabilityElseNull(FabricVats.NAME) ?? null;

      if ((own instanceof FabricVats) && (own.maker === object.maker)) {
        return to.setLocal(object, own);
      }

      local = new FabricVats(
        to.iotaFactory.makeIota(iota.name), to.iotaFactory, object.maker);
      to.addExtra(/** @type {FabricVats} */ (local));
    } else if (iota.isShared) {
      // A built-in every vat shares.
      return object;
    } else {
      return VatSides.#forwarderFor(object, from, to);
    }

    return VatSides.#setRemade(
      object, /** @type {FabricObject} */ (local), from, to);
  }

  /**
   * Records an object made again in a vat.
   *
   * @param {FabricObject} object The object it was made from.
   * @param {FabricObject} local The object made again.
   * @param {VatSide} from The vat which `object` is of.
   * @param {VatSide} to The vat which `local` is in.
   * @returns {BaseFabricValue} `local`.
   */
  static #setRemade(object, local, from, to) {
    VatSides.#REMADE.set(local, from);
    from.setOrigin(local, object);

    return to.setLocal(object, local);
  }

  /**
   * Writes out what was printed in a call into a vat, if it is still held back.
   *
   * @param {VatCall} call The call.
   * @returns {?FlanRuntimeError} The failure to write text of the current call,
   *   of the problem `IoFailed`, or `null` if there is none.
   */
  static #unwrittenOf(call) {
    try {
      call.held?.flush();
      return null;
    } catch (e) {
      if ((e instanceof FlanRuntimeError) && (e.value === null)
          && (e.problem?.name === 'IoFailed')) {
        return e;
      }

      throw e;
    }
  }

  static {
    Object.freeze(this);
  }
}
