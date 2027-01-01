import { SystemIotas } from '@this/data-model';
import {
  FlanRuntimeError, FlanSyntaxError, ProblemCatalog
} from '@this/error';
import { VatMains } from '@this/flan-parse';
import { FabricError, FabricFileSystem, FabricVats } from '@this/std-core';

import { ErrorValues } from '#p/ErrorValues';
import { Frames } from '#p/Frames';
import { VatMessages } from '#p/VatMessages';
import { VatSides } from '#p/VatSides';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricObject} FabricObject */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('@this/error').FlanError} FlanError */
/** @typedef {import('@this/flan-ast').Program} Program */
/** @typedef {import('@this/std-core').FabricVat} FabricVat */
/** @typedef {import('#p/Frames').RawFrame} RawFrame */
/** @typedef {import('#x/Vat').Vat} Vat */
/** @typedef {import('#p/VatLoader').VatLoader} VatLoader */
/** @typedef {import('#p/VatSides').VatSide} VatSide */
/**
 * @typedef {import('@this/std-core').VatHandle} HostVat
 * A vat's host side, as `FabricVat` and `FabricVats` see it (which this
 * class is).
 */

/**
 * @typedef {{
 *   name:   string,
 *   facts:  Readonly<Record<string, *>>,
 *   stack?: ReadonlyArray<RawFrame>
 * }} Ending
 * Why a vat has ended: the problem which ended it, by name and facts, and,
 * for an error which ended it, the error's stack.
 */

/**
 * The host side of a vat made by `VatMaker`: what a call of it does, which
 * is to call the vat's main function, its arguments and result crossing
 * between the vats (see `VatSides`).
 */
export class VatHandle {
  /**
   * @type {?Vat} The vat, or `null` once it has ended: an ended vat keeps
   * nothing of its program, only what reporting it takes (why it ended, and
   * its children).
   */
  #vat;

  /**
   * @type {?VatLoader} The vat's code, and what adds to it, or `null` once the
   * vat has ended.
   */
  #loader;

  /** @type {boolean} Whether its initialization has begun. */
  #isBegun = false;

  /**
   * @type {?FabricVats} The vat's own `vats`, which lists the vats it made
   * (its children), or `null` if it was not granted one.
   */
  #vats;

  /** @type {IotaFactory} The factory of the making vat's identities. */
  #callerIotas;

  /**
   * @type {VatSide} The vat, as the code for crossing between vats holds it.
   */
  #side;

  /**
   * @type {?ReadonlyArray<FabricVats>} Once the vat has ended, the `vats`
   * objects which made its children (see {@link #allVats}); `null` before
   * then.
   */
  #endedVats = null;

  /** @type {?Ending} Why the vat has ended, or `null` while it lives. */
  #ending = null;

  /**
   * @type {?FabricPickle} The problem which ended the vat, as a value, made
   * when first asked for; `null` before then.
   */
  #endReason = null;

  /**
   * @type {?{ supervisor: FabricObject, vat: FabricVat }} The supervisor which
   * the making vat gave, and the `Vat` which that vat has for this one; or
   * `null` if it gave none, or once this vat has ended and there is nothing
   * more to tell.
   */
  #supervision = null;

  /**
   * @type {Array<() => void>} The functions to call once the vat ends (see
   * {@link #whenEnded}).
   */
  #endListeners = [];

  /**
   * Constructs an instance.
   *
   * @param {Vat} vat The vat.
   * @param {VatLoader} loader The vat's code, and what adds to it.
   * @param {IotaFactory} callerIotas The factory of the making vat's
   *   identities.
   */
  constructor(vat, loader, callerIotas) {
    const vats = vat.capabilityElseNull(FabricVats.NAME);

    this.#vat         = vat;
    this.#loader      = loader;
    this.#vats        = (vats instanceof FabricVats) ? vats : null;
    this.#callerIotas = callerIotas;
    this.#side        = VatSides.of(
      /** @type {IotaFactory} */ (vat.globalEnvironment.iotaFactory));
    this.#side.handle = this;
    Object.seal(this);
  }

  //
  // Instance members
  //

  /** @returns {boolean} Whether the vat has ended. */
  get ended() {
    return this.#ending !== null;
  }

  /** @returns {boolean} Whether the vat has been initialized. */
  get initialized() {
    return this.#isBegun && (this.#ending === null);
  }

  /** @returns {VatSide} The vat, or the host, which made this one. */
  get makerSide() {
    return VatSides.of(this.#callerIotas);
  }

  /**
   * Gets the vats this vat made, its children, in the order made, ended
   * ones included (listed after the vat ends, too).
   *
   * @returns {ReadonlyArray<HostVat>} The children.
   */
  children() {
    return this.#allVats().flatMap((v) => v.madeHandles);
  }

  /**
   * Drops one of the vats this vat made from its children, as its
   * controller's reaping does. The caller has checked that it is one, and
   * that it has ended.
   *
   * @param {HostVat} child The child.
   */
  reap(child) {
    for (const vats of this.#allVats()) {
      vats.drop(child);
    }
  }

  /**
   * Ends the vat, if it has not ended: no more of its program runs, it
   * releases what it holds, and every later call of it raises `VatEnded`,
   * for the problem `EndedByController`. A call of this when the vat has
   * ended does nothing.
   *
   * @returns {Array<FlanError>} The failures to close the files which the vat
   *   had open, or a vat beneath it, in the order they were closed. None keeps
   *   anything else from being closed or ended.
   */
  end() {
    return this.#end(VatHandle.#BY_CONTROLLER);
  }

  /**
   * Passes on failures to close files of this vat's, or of vats beneath it,
   * which no call raises, as where the vat ended by itself. The host which made
   * the first of the vats above this one is given them, to report (see
   * {@link Vat#takeCloseFailures}).
   *
   * @param {ReadonlyArray<FlanError>} failures The failures, in order.
   */
  passOn(failures) {
    if (failures.length === 0) {
      return;
    }

    /** @type {VatSide} */
    let side = this.#side;

    while (side.handle !== null) {
      side = VatSides.of(side.handle.#callerIotas);
    }

    side.closeFailures.push(...failures);
  }

  /**
   * Marks the vat as ended by an interrupt, if it has not ended, leaving what
   * it holds for {@link #end} to release. So several vats may be marked before
   * any ends the vats which it made.
   */
  markInterrupted() {
    if (this.#ending === null) {
      this.#ending = { name: 'EndedByInterrupt', facts: {} };
    }
  }

  /**
   * Ends the vat for what its code threw, if that ends it: its `exit`, an error
   * which ends the run, or a failure of the engine. If the vat has ended, this
   * does what is left of ending it, if anything is.
   *
   * @param {*} thrown What was thrown.
   */
  endFor(thrown) {
    if (this.#ending !== null) {
      this.passOn(this.end());
      return;
    }

    const status = /** @type {Vat} */ (this.#vat).exitStatusOf(thrown);
    let   ending = null;

    if (status !== null) {
      ending = { name: 'Exited', facts: { status } };
    } else if (ErrorValues.endsRun(thrown)) {
      const stack = ErrorValues.endingStackOf(thrown);

      ending = (thrown instanceof FlanSyntaxError)
        ? {
          name:  'NotWellFormed',
          facts: {
            formatName: thrown.formatName, message: thrown.catalogMessage,
            path: thrown.path, line: thrown.line, column: thrown.column
          },
          stack
        }
        : { ...(/** @type {FlanRuntimeError} */ (thrown).problem), stack };
    } else if (ErrorValues.endsVat(thrown)) {
      ending = FlanRuntimeError.engineFailure(thrown).problem;
    }

    if (ending !== null) {
      this.passOn(this.#end(/** @type {Ending} */ (ending)));
    }
  }

  /**
   * Makes the error a call into this vat raises once it has ended:
   * `VatEnded`, an `Error` of the calling vat.
   *
   * @returns {FlanRuntimeError} The error's carrier.
   */
  endedError() {
    return this.#endedError();
  }

  /**
   * Gets the problem which ended the vat, as a value.
   *
   * @returns {?FabricPickle} The problem, or `null` if the vat has not
   *   ended.
   */
  endReasonElseNull() {
    if (this.#ending === null) {
      return null;
    }

    if (this.#endReason === null) {
      const { name, facts } = this.#ending;

      this.#endReason = ErrorValues.problemValueOf(name, facts);
    }

    return this.#endReason;
  }

  /**
   * Gets the exit status the vat ended with, if it ended by its program
   * calling `exit`.
   *
   * @returns {?number} The status, or `null` if the vat has not ended, or
   *   ended some other way.
   */
  exitStatusElseNull() {
    const ending = this.#ending;

    return ((ending !== null) && (ending.name === 'Exited'))
      ? /** @type {number} */ (ending.facts.status)
      : null;
  }

  /**
   * Gets what adds code to the vat. That runs none of the vat's own code, so it
   * makes no difference whether the vat is blocked.
   *
   * @returns {VatLoader} It.
   * @throws {FlanRuntimeError} Thrown if the vat has ended (`VatEnded`).
   */
  loader() {
    if (this.#ending !== null) {
      throw this.#endedError();
    }

    return /** @type {VatLoader} */ (this.#loader);
  }

  /**
   * Gives the vat its supervisor, which is told of what becomes of it.
   *
   * @param {FabricObject} supervisor The supervisor, as a value of the making
   *   vat.
   * @param {FabricVat} vat The `Vat` which that vat has for this one.
   */
  supervise(supervisor, vat) {
    this.#supervision = { supervisor, vat };
  }

  /**
   * Registers a function to call once the vat ends, or calls it now if the
   * vat has ended.
   *
   * @param {() => void} listener The function.
   */
  whenEnded(listener) {
    if (this.#ending === null) {
      this.#endListeners.push(listener);
    } else {
      listener();
    }
  }

  /**
   * Gets what a module of the vat's exports, evaluating the module first if it
   * is not yet. In the vat itself, the record is its own. For any other vat,
   * this is a call into it, and the record crosses out of it.
   *
   * @param {string} name The module's whole name.
   * @param {boolean} allowPrivate Whether it may be private.
   * @param {IotaFactory} callerIotas The factory of the calling vat's
   *   identities.
   * @returns {BaseFabricValue} The record.
   * @throws {*} Thrown if the vat has ended (`VatEnded`), is blocked
   *   (`VatBlocked`), or has not been initialized (`VatNotInitialized`); if
   *   there is no such module which is loaded and can be used; or if the
   *   evaluation fails, which does not end the vat.
   */
  exportsOf(name, allowPrivate, callerIotas) {
    const callerSide = VatSides.of(callerIotas);
    const isOwn      = (callerSide === this.#side);

    if (this.#ending !== null) {
      throw this.#endedError();
    } else if (!isOwn && this.#side.isBlocked) {
      throw this.#side.blockedError();
    } else if (!this.#isBegun) {
      throw FlanRuntimeError.ofProblem('VatNotInitialized', {});
    }

    const loader = /** @type {VatLoader} */ (this.#loader);

    // What is wrong with the call itself is an error of the calling vat's.
    loader.checkHasExports(name, allowPrivate);

    if (isOwn) {
      return loader.exportsOf(name);
    }

    try {
      return /** @type {BaseFabricValue} */ (
        this.#callInto(callerSide, () => loader.exportsOf(name)));
    } finally {
      Frames.state.messages?.deliverAfterCall(callerSide);
    }
  }

  /**
   * Initializes the vat: calls its init function with the arguments, which
   * cross into the vat, and gives its result, the vat's face, which crosses
   * out of it. Once only.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @param {IotaFactory} [callerIotas] The factory of the calling vat's
   *   identities, whose errors the initialization's errors become, and
   *   into which the face crosses.
   * @returns {?BaseFabricValue} The face, or `null` for `void`.
   * @throws {*} Thrown if the vat has ended (`VatEnded`), is blocked
   *   (`VatBlocked`), has been initialized (`VatAlreadyInitialized`), has not
   *   been given all of its code (`CodeNeeded`), or its
   *   initialization fails, in which case the vat ends too
   *   (`VatInitFailed`).
   */
  init(args, keywords, callerIotas = this.#callerIotas) {
    if (this.#ending !== null) {
      throw this.#endedError();
    } else if (this.#side.isBlocked) {
      throw this.#side.blockedError();
    } else if (this.#isBegun) {
      throw FlanRuntimeError.ofProblem('VatAlreadyInitialized', {});
    }

    const loader = /** @type {VatLoader} */ (this.#loader);

    // Nothing has run, so this doesn't end the vat.
    loader.checkReady();

    const program = /** @type {Program} */ (loader.program);

    try {
      const argError = VatMains.initErrorElseNull(program, args, keywords);

      if (argError !== null) {
        throw argError;
      }

      return this.#invoke(loader, args, keywords, callerIotas,
        VatMains.isTopLevel(program));
    } catch (e) {
      // A vat whose initialization did not finish can't run:
      // it ends, and the error reaches the caller.
      if (this.#ending === null) {
        this.#end({ name: 'VatInitFailed', facts: {} });
      }

      throw e;
    } finally {
      // Only now is it settled whether the vat has ended.
      Frames.state.messages?.deliverAfterCall(VatSides.of(callerIotas));
    }
  }

  /**
   * Gets the `vats` objects of this vat which have made its children: its
   * own, if it has one, and each one which crossed into it (made again in
   * it; see `VatSides`), as its grant or otherwise.
   *
   * @returns {ReadonlyArray<FabricVats>} The objects.
   */
  #allVats() {
    if (this.#endedVats !== null) {
      return this.#endedVats;
    }

    const extras = /** @type {Array<FabricVats>} */ (
      this.#side.extras.filter((e) => e instanceof FabricVats));

    return (this.#vats === null) ? extras : [this.#vats, ...extras];
  }

  /**
   * Calls the vat's init function, the arguments crossing into the vat, and
   * the result out of it, as values cross between vats.
   *
   * @param {VatLoader} loader The vat's code, which gives the init function.
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @param {IotaFactory} callerIotas The factory of the calling vat's
   *   identities.
   * @param {boolean} isInternal Whether the arguments are for the system's use
   *   in the vat, and no program there can reach them.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  #invoke(loader, args, keywords, callerIotas, isInternal) {
    const side       = this.#side;
    const callerSide = VatSides.of(callerIotas);
    const crossed    = () => VatSides.crossArgs(
      args, keywords, callerSide, side);

    const [inArgs, inKeywords] = isInternal
      ? side.internally(crossed)
      : crossed();

    return this.#callInto(callerSide, () => {
      // Only now has its initialization begun: a `Ctrl-C` while the arguments
      // crossed leaves it still to be done.
      this.#isBegun = true;

      return loader.makeInit().call(inArgs, inKeywords);
    });
  }

  /**
   * Does something in the vat, for a call from another.
   *
   * @param {VatSide} callerSide The calling vat.
   * @param {() => ?BaseFabricValue} work Function which does it, giving a value
   *   of the vat's, or `null` for `void`.
   * @returns {?BaseFabricValue} That value, crossed into the calling vat.
   */
  #callInto(callerSide, work) {
    const side = this.#side;

    // The call starts at the top of the vat's program, as far as stack
    // traces go (see `Frames`), and leaves the state as it found it.
    const state       = Frames.state;
    const top         = state.top;
    const callSite    = state.callSite;
    const iotaFactory = state.iotaFactory;
    const vatCall     = state.vatCall;

    state.top         = null;
    state.callSite    = null;
    state.iotaFactory = null;
    state.vatCall     = { side, outer: vatCall };
    callerSide.block();

    let result;

    try {
      result = work();
    } catch (e) {
      state.top         = top;
      state.callSite    = callSite;
      state.iotaFactory = iotaFactory;
      state.unsettled   = { thrown: e, side, outer: state.unsettled };

      throw VatSides.errorFor(e, side, callerSide);
    } finally {
      callerSide.unblock();
      state.top         = top;
      state.callSite    = callSite;
      state.iotaFactory = iotaFactory;
      state.vatCall     = vatCall;
    }

    return VatSides.resultFor(result, side, callerSide);
  }

  /**
   * Ends the vat: no more of its program runs, and it releases what it holds,
   * which ends the vats it made, and so on at any depth. We keep the vats which
   * we are in the middle of ending in a list, innermost last, rather than on
   * the engine's stack, since a program may make a tree of any depth.
   *
   * The engine can still run out of stack part way through, where the vat ended
   * deep in calls, and so a later call of this does over what was not finished;
   * once it is done, a call does nothing.
   *
   * @param {Ending} ending Why, if the vat has not ended already.
   * @returns {Array<FlanError>} The failures to close files, in order.
   */
  #end(ending) {
    this.#ending ??= ending;

    /** @type {Array<FlanError>} */
    const failures = [];
    const releases = [this.#release(failures)];

    while (releases.length !== 0) {
      const { done, value: child } = releases[releases.length - 1].next();

      if (done) {
        releases.pop();
      } else if (child instanceof VatHandle) {
        child.#ending ??= VatHandle.#BY_CONTROLLER;
        releases.push(child.#release(failures));
      } else {
        // One which a host's own facility made.
        const host = /** @type {HostVat} */ (child);

        failures.push(...host.end());
      }
    }

    return failures;
  }

  /**
   * Releases what the vat holds, once it has ended: the files it opened are
   * closed, in the order it opened them, and then the vats it made end too.
   * This gives each of those vats when it is to end, for {@link #end} to end it
   * before this goes on.
   *
   * @param {Array<FlanError>} failures Where to add each failure to close a
   *   file.
   * @yields {HostVat} A vat to end.
   */
  *#release(failures) {
    const vat = this.#vat;

    if (vat === null) {
      return;
    }

    vat.finish();

    // Its files are those of its own `fileSystem`, and of any which crossed
    // into it.
    const fileSystems =
      [vat.capabilityElseNull('fileSystem'), ...this.#side.extras]
        .filter((files) => files instanceof FabricFileSystem);

    failures.push(...FabricFileSystem.closeAllOf(fileSystems));

    // The vats this one made (its controlled vats) end with it, by its own
    // `vats` or by one which crossed into it. They stay listed as its children,
    // so the `vats` objects which made them are kept, though the vat lets go of
    // all else that it held.
    yield* this.children();

    this.#endedVats = this.#allVats();
    this.#side.clear();

    // Nothing of the vat's program is needed any more.
    this.#vat      = null;
    this.#loader   = null;
    this.#side.vat = null;

    Frames.state.messages?.dropFor(this.#side);
    this.#tellSupervisor();

    const listeners = this.#endListeners;

    this.#endListeners = [];

    for (const listener of listeners) {
      listener();
    }
  }

  /**
   * Tells the vat's supervisor, if it has one, that the vat has ended, unless
   * its controller ended it. Nothing tells of the vat again after this.
   */
  #tellSupervisor() {
    const supervision = this.#supervision;

    if (supervision === null) {
      return;
    }

    this.#supervision = null;

    if (this.#ending !== VatHandle.#BY_CONTROLLER) {
      const { supervisor, vat } = supervision;
      const reason = /** @type {FabricPickle} */ (this.endReasonElseNull());

      VatMessages.send(
        supervisor, this.makerSide, 'vatEnded', [vat, reason]);
    }
  }

  /**
   * Makes the error a call of the ended vat raises: `VatEnded`, an `Error`
   * of the calling vat, whose cause is an `Error` of the problem which
   * ended the vat, with the stack of the error which ended it, if an error
   * did. Each has an internal `iota`, and is given the calling vat's next ones
   * where the calling code can reach it (see `ErrorValues.carrierOf()`), as
   * any error which a built-in raises there is.
   *
   * @returns {FlanRuntimeError} The error's carrier.
   */
  #endedError() {
    const ending = /** @type {Ending} */ (this.#ending);
    const { name, facts } = ending;
    const stack  = Frames.captureInBuiltIn();
    const cause  = new FabricError(SystemIotas.INTERNAL.makeIota(),
      ErrorValues.problemValueOf(name, facts), null, ending.stack ?? [],
      this.#side.iotaFactory);
    const reason = ProblemCatalog.messageOf(name, facts) ?? name;

    return new FabricError(SystemIotas.INTERNAL.makeIota(),
      ErrorValues.problemValueOf('VatEnded', { reason }), cause, stack)
      .carrier;
  }

  //
  // Static members
  //

  /** @type {Ending} Why a vat has ended which its controller ended. */
  static #BY_CONTROLLER =
    Object.freeze({ name: 'EndedByController', facts: Object.freeze({}) });

  static {
    Object.freeze(this);
  }
}
