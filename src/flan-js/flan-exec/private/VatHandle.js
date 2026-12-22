import { SystemIotas } from '@this/data-model';
import {
  FlanRuntimeError, FlanSyntaxError, ProblemCatalog
} from '@this/error';
import { VatMains } from '@this/flan-parse';
import {
  FabricBreaker, FabricError, FabricFileSystem, FabricVats
} from '@this/std-core';

import { ErrorValues } from '#p/ErrorValues';
import { Frames } from '#p/Frames';
import { VatSides } from '#p/VatSides';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */
/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('@this/flan-ast').Program} Program */
/** @typedef {import('#p/Frames').RawFrame} RawFrame */
/** @typedef {import('#x/Vat').Vat} Vat */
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
   * @type {?Program} The program it was made of, as given, which says what
   * its initialization takes, or `null` once initialized (or once ended).
   */
  #program;

  /**
   * @type {?FabricFunction} Its init function, which its initialization
   * calls, or `null` once called (or once ended).
   */
  #init;

  /**
   * @type {?FabricVats} The vat's own `vats`, which lists the vats it made
   * (its children), or `null` if it was not granted one.
   */
  #vats;

  /** @type {IotaFactory} The factory of the making vat's identities. */
  #callerIotas;

  /** @type {VatSide} The vat, as crossing between vats knows it. */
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
   * @type {boolean} Whether {@link #init} is currently running; if a `Ctrl-C`
   * interrupt skips its `catch`, a later access notices this and ends the vat
   * with `VatInitFailed`.
   */
  #initializing = false;

  /**
   * @type {?FabricPickle} The problem which ended the vat, as a value, made
   * when first asked for; `null` before then.
   */
  #endReason = null;

  /**
   * @type {Array<() => void>} The functions to call once the vat ends (see
   * {@link #whenEnded}).
   */
  #endListeners = [];

  /**
   * Constructs an instance.
   *
   * @param {Vat} vat The vat.
   * @param {Program} program The program it was made of, as given.
   * @param {FabricFunction} init Its init function, which gives its run
   *   function.
   * @param {IotaFactory} callerIotas The factory of the making vat's
   *   identities.
   */
  constructor(vat, program, init, callerIotas) {
    const vats = vat.capabilityElseNull(FabricVats.NAME);

    this.#vat         = vat;
    this.#program     = program;
    this.#init        = init;
    this.#vats        = (vats instanceof FabricVats) ? vats : null;
    this.#callerIotas = callerIotas;
    this.#side        = VatSides.of(
      /** @type {IotaFactory} */ (vat.globalEnvironment.iotaFactory));
    this.#side.handle = this;
    Object.seal(this);
  }

  /** @returns {boolean} Whether the vat has ended. */
  get ended() {
    this.#checkInterruptedInit();
    return this.#ending !== null;
  }

  /** @returns {boolean} Whether the vat has been initialized. */
  get initialized() {
    this.#checkInterruptedInit();
    return (this.#init === null) && (this.#ending === null);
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
   */
  end() {
    if (this.#ending === null) {
      this.#end({ name: 'EndedByController', facts: {} });
    }
  }

  /**
   * Gets the error a cross-vat call into this vat raises in the calling vat
   * for an error its call raised here: an `Error` of the calling vat made
   * again from it, or, for one which ends this vat, `VatEnded`, this vat now
   * ended (as for a call of the vat).
   *
   * @param {*} e The error.
   * @param {IotaFactory} callerIotas The factory of the calling vat's
   *   identities.
   * @returns {*} What to throw.
   */
  errorForCaller(e, callerIotas) {
    return this.#errorFor(e, callerIotas);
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
    this.#checkInterruptedInit();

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
   * @throws {*} Thrown if the vat has ended (`VatEnded`), has been
   *   initialized (`VatAlreadyInitialized`), or its initialization fails,
   *   in which case the vat ends too (`VatInitFailed`).
   */
  init(args, keywords, callerIotas = this.#callerIotas) {
    this.#checkInterruptedInit();

    if (this.#ending !== null) {
      throw this.#endedError();
    } else if (this.#init === null) {
      throw FlanRuntimeError.ofProblem('VatAlreadyInitialized', {});
    }

    const init    = this.#init;
    const program = /** @type {Program} */ (this.#program);

    this.#init         = null;
    this.#program      = null;
    this.#initializing = true;

    try {
      const argError = VatMains.initErrorElseNull(program, args, keywords);

      if (argError !== null) {
        throw argError;
      }

      const result = this.#invoke(init, args, keywords, callerIotas,
        VatMains.isTopLevel(program));

      this.#initializing = false;
      return result;
    } catch (e) {
      this.#initializing = false;

      // A vat whose initialization did not finish is in no state to run:
      // it ends, and the error reaches the caller.
      if (this.#ending === null) {
        this.#end({ name: 'VatInitFailed', facts: {} });
      }

      throw e;
    }
  }

  /**
   * Ends the vat with `VatInitFailed` if an earlier {@link #init} call was
   * interrupted mid-flight by `Ctrl-C` (skipping its `catch`), rather than
   * being still in progress, as when what it calls calls back into the vat.
   */
  #checkInterruptedInit() {
    if (this.#initializing && !Frames.isInCall(this.#side)) {
      this.#initializing = false;

      if (this.#ending === null) {
        this.#end({ name: 'VatInitFailed', facts: {} });
      }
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
   * @param {FabricFunction} init The init function.
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @param {IotaFactory} callerIotas The factory of the calling vat's
   *   identities.
   * @param {boolean} isInternal Whether the arguments are for the system's use
   *   in the vat, and no program there can reach them.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  #invoke(init, args, keywords, callerIotas, isInternal) {
    const side       = this.#side;
    const callerSide = VatSides.of(callerIotas);
    const crossed    = () => VatSides.crossArgs(
      args, keywords, callerSide, side);

    const [inArgs, inKeywords] = isInternal
      ? side.internally(crossed)
      : crossed();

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

    let result;

    try {
      result = init.call(inArgs, inKeywords);
    } catch (e) {
      state.top         = top;
      state.callSite    = callSite;
      state.iotaFactory = iotaFactory;
      state.vatCall     = vatCall;

      throw this.#errorFor(e, callerIotas);
    } finally {
      state.top         = top;
      state.callSite    = callSite;
      state.iotaFactory = iotaFactory;
      state.vatCall     = vatCall;
    }

    return (result === null)
      ? null
      : VatSides.cross(result, side, callerSide);
  }

  /**
   * Gets what a call raises for an error the vat's program raised:
   * either an error of the calling vat made again from it, or, for one
   * which ends the vat, the `VatEnded` error, the vat now ended.
   *
   * @param {*} e The error.
   * @param {IotaFactory} callerIotas The factory of the calling vat's
   *   identities.
   * @returns {*} What to throw.
   */
  #errorFor(e, callerIotas) {
    const vat    = /** @type {Vat} */ (this.#vat);
    const status = vat.exitStatusOf(e);
    let   ending = null;

    if ((status === null)
        && (FabricBreaker.escapeBreakerElseNull(e) !== null)) {
      // The escape of a breaker of another vat (the exit of a vat which
      // called into this one, by a cross-vat call): it goes on as it is, to
      // that vat.
      return e;
    } else if (status !== null) {
      ending = { name: 'Exited', facts: { status } };
    } else if (ErrorValues.endsRun(e)) {
      const stack = ErrorValues.endingStackOf(e);

      ending = (e instanceof FlanSyntaxError)
        ? {
          name:  'NotWellFormed',
          facts: {
            formatName: e.formatName, message: e.catalogMessage,
            path: e.path, line: e.line, column: e.column
          },
          stack
        }
        : { ...(/** @type {FlanRuntimeError} */ (e).problem), stack };
    } else if (ErrorValues.endsVat(e)) {
      ending = FlanRuntimeError.engineFailure(e).problem;
    }

    if (ending !== null) {
      this.#end(/** @type {Ending} */ (ending));
      return this.#endedError();
    }

    // An error which ends the call: as an `Error` of this vat, then made
    // again in the calling vat.
    const carrier = /** @type {FlanRuntimeError} */ (
      ErrorValues.carrierOf(e, vat.globalEnvironment.iotaFactory));
    const error   = /** @type {FabricError} */ (carrier.value);

    return VatSides.remade(error, this.#side, VatSides.of(callerIotas))
      .carrier;
  }

  /**
   * Ends the vat: no more of its program runs, the files it opened are
   * closed, and the vats it made end too.
   *
   * @param {Ending} ending Why.
   */
  #end(ending) {
    const vat = /** @type {Vat} */ (this.#vat);

    this.#ending = ending;
    vat.finish();

    const fileSystem = vat.capabilityElseNull('fileSystem');

    if (fileSystem instanceof FabricFileSystem) {
      fileSystem.closeAll();
    }

    // The vats this one made (its controlled vats) end with it, and stay
    // listed as its children.
    this.#vats?.endAll();

    // So do the files and vats of the `fileSystem` and `vats` objects which
    // crossed into it; and it lets go of all it held of other vats.
    for (const extra of this.#side.extras) {
      if (extra instanceof FabricFileSystem) {
        extra.closeAll();
      } else {
        extra.endAll();
      }
    }

    // Its children stay listed, so the `vats` objects which made them are
    // kept, though the vat lets go of the rest.
    this.#endedVats = this.#allVats();
    this.#side.clear();

    // Nothing of the vat's program is needed any more.
    this.#vat      = null;
    this.#program  = null;
    this.#side.vat = null;
    this.#init     = null;

    const listeners = this.#endListeners;

    this.#endListeners = [];

    for (const listener of listeners) {
      listener();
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
    const stack  = Frames.capture(Frames.state.callSite);
    const cause  = new FabricError(SystemIotas.INTERNAL.makeIota(),
      ErrorValues.problemValueOf(name, facts), null, ending.stack ?? []);
    const reason = ProblemCatalog.messageOf(name, facts) ?? name;

    return new FabricError(SystemIotas.INTERNAL.makeIota(),
      ErrorValues.problemValueOf('VatEnded', { reason }), cause, stack)
      .carrier;
  }


  static {
    Object.freeze(this);
  }
}
