import {
  FlanError, FlanInternalError, FlanRuntimeError, FlanSyntaxError,
  ProblemCatalog
} from '@this/error';
import {
  FabricBreaker, FabricError, FabricFileSystem, FabricVats
} from '@this/std-core';

import { ErrorValues } from '#p/ErrorValues';
import { Frames } from '#p/Frames';
import { MethodCaller } from '#p/MethodCaller';
import { VatSides } from '#p/VatSides';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */
/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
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
   * @type {?FabricFunction} Its init function, which its initialization
   * calls, or `null` once called (or once ended).
   */
  #init;

  /**
   * @type {?BaseFabricValue} Its face, as a host which runs it directly
   * has it (see {@link #initFromHost}): a top-level program's, whose `run`
   * each of the host's runs calls; or `null` before then (or once ended).
   */
  #main = null;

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
   * @param {FabricFunction} init Its init function, which gives its run
   *   function.
   * @param {IotaFactory} callerIotas The factory of the making vat's
   *   identities.
   */
  constructor(vat, init, callerIotas) {
    const vats = vat.capabilityElseNull(FabricVats.NAME);

    this.#vat         = vat;
    this.#init        = init;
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
    return this.#errorFor(e, callerIotas, false);
  }

  /**
   * Makes the error a call into this vat raises once it has ended:
   * `VatEnded`, an `Error` of the calling vat.
   *
   * @param {IotaFactory} callerIotas The factory of the calling vat's
   *   identities.
   * @returns {FlanRuntimeError} The error's carrier.
   */
  endedErrorFor(callerIotas) {
    return this.#endedError(callerIotas);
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
   * Initializes the vat: calls its init function with the arguments (the
   * grant), which cross into the vat, and gives its result, the vat's
   * face, which crosses out of it. Once only.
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
    if (this.#ending !== null) {
      throw this.#endedError(callerIotas);
    } else if (this.#init === null) {
      throw FlanRuntimeError.ofProblem('VatAlreadyInitialized', {});
    }

    const init = this.#init;

    this.#init = null;

    try {
      return this.#invoke(init, args, keywords, callerIotas, true);
    } catch (e) {
      // A vat whose initialization did not finish is in no state to run:
      // it ends, and the error reaches the caller.
      if (this.#ending === null) {
        this.#end({ name: 'VatInitFailed', facts: {} });
      }

      throw e;
    }
  }

  /**
   * Initializes the vat for a host which runs it directly, as a tool runs a
   * user's program: as {@link #init}, except that the face (a top-level
   * program's, whose `run` writes its results) is kept for {@link
   * #runFromHost} rather than given, and an error the initialization
   * raises reaches the host as it is (see {@link #runFromHost}).
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   */
  initFromHost(args, keywords) {
    if (this.#ending !== null) {
      throw this.#endedError(this.#callerIotas);
    } else if (this.#init === null) {
      throw FlanRuntimeError.ofProblem('VatAlreadyInitialized', {});
    }

    const init = this.#init;

    this.#init = null;

    try {
      this.#main =
        this.#invoke(init, args, keywords, this.#callerIotas, false, true);
    } catch (e) {
      if (this.#ending === null) {
        this.#end({ name: 'VatInitFailed', facts: {} });
      }

      throw e;
    }
  }

  /**
   * Runs the vat for a host which runs it directly, as a tool runs a user's
   * program: calls the method `run` of the face its initialization gave
   * (see {@link #initFromHost}), a top-level program's, whose result is the
   * host's,
   * whatever it is (not checked as data, the host being no vat), and an
   * error the vat's program raises reaches the host as it is (not made
   * again in a vat), so the host reports it as it reports any of its own
   * program's errors. A vat which ends ends as a call into it through a
   * forwarder would end it ({@link #exitStatusElseNull} giving the status
   * of an `exit`), and the error which ended it reaches the host as it is too,
   * but for a failure of the engine, which reaches it as a runtime error of
   * the problem `EngineFailure`, the problem the vat ended with.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  runFromHost(args, keywords) {
    if (this.#ending !== null) {
      throw this.#endedError(this.#callerIotas);
    } else if (this.#main === null) {
      throw FlanInternalError.unexpectedState(
        'a vat run by its host before its initialization');
    }

    return this.#invoke(this.#main, args, keywords, this.#callerIotas, false,
      true, VatHandle.#RUN_METHOD);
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
   * Calls a function of the vat's program, or a method of an object of it,
   * the arguments crossing into the vat, and the result out of it if asked,
   * as values cross between vats.
   *
   * @param {*} func The function, or the object whose method is called.
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @param {IotaFactory} callerIotas The factory of the calling vat's
   *   identities.
   * @param {boolean} checkResult Whether the result crosses to the caller
   *   (as values cross between vats; see `VatSides`).
   * @param {boolean} [forHost] Whether the caller is a host running the vat
   *   directly, to which an error reaches as it is (see {@link
   *   #runFromHost}).
   * @param {?string} [method] The name of the method of `func` to call, or
   *   `null` (the default) to call `func` itself.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  #invoke(func, args, keywords, callerIotas, checkResult, forHost = false,
      method = null) {
    const main       = func;
    const side       = this.#side;
    const callerSide = VatSides.of(callerIotas);
    const inArgs     = args.map((a) => VatSides.cross(a, callerSide, side));
    const inKeywords = (keywords === null)
      ? null
      : new Map([...keywords].map(([k, v]) =>
        [k, VatSides.cross(v, callerSide, side)]));

    // The call starts at the top of the vat's program, as far as stack
    // traces go (see `Frames`), and leaves the state as it found it.
    const state       = Frames.state;
    const top         = state.top;
    const callSite    = state.callSite;
    const iotaFactory = state.iotaFactory;

    state.top         = null;
    state.callSite    = null;
    state.iotaFactory = null;

    let result;

    try {
      result = (method === null)
        ? main.call(inArgs, inKeywords)
        : new MethodCaller(method).invoke(main, inArgs,
          inKeywords ?? VatHandle.#NO_KEYWORDS);
    } catch (e) {
      state.top         = top;
      state.callSite    = callSite;
      state.iotaFactory = iotaFactory;
      throw this.#errorFor(e, callerIotas, forHost);
    } finally {
      state.top         = top;
      state.callSite    = callSite;
      state.iotaFactory = iotaFactory;
    }

    return (checkResult && (result !== null))
      ? VatSides.cross(result, side, callerSide)
      : result;
  }

  /**
   * Gets what a call raises for an error the vat's program raised:
   * either an error of the calling vat made again from it, or, for one
   * which ends the vat, the `VatEnded` error, the vat now ended.
   *
   * @param {*} e The error.
   * @param {IotaFactory} callerIotas The factory of the calling vat's
   *   identities.
   * @param {boolean} forHost Whether the caller is a host, to which the
   *   error reaches as it is (an engine's failure as the problem
   *   `EngineFailure`), the vat ending (or not) as for any caller.
   * @returns {*} What to throw.
   */
  #errorFor(e, callerIotas, forHost) {
    const vat    = /** @type {Vat} */ (this.#vat);
    const status  = vat.exitStatusOf(e);
    let   ending  = null;
    let   failure = null;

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
            format: e.format, message: e.catalogMessage, path: e.path,
            line: e.line, column: e.column
          },
          stack
        }
        : { ...(/** @type {FlanRuntimeError} */ (e).problem), stack };
    } else if (!(e instanceof FlanError)) {
      failure = FlanRuntimeError.engineFailure(e);
      ending  = failure.problem;
    }

    if (ending !== null) {
      this.#end(/** @type {Ending} */ (ending));

      // A host gets an engine's failure as the runtime error it is in the
      // language, which it reports as it does any other.
      return forHost ? (failure ?? e) : this.#endedError(callerIotas);
    } else if (forHost) {
      return e;
    }

    // An error which ends the call: as an `Error` of this vat, then made
    // again in the calling vat. One which is no runtime error a program
    // can catch (an internal error) ends the vat.
    const carrier =
      ErrorValues.carrierOf(e, vat.globalEnvironment.iotaFactory);
    const error   = (carrier instanceof FlanRuntimeError)
      ? carrier.value
      : null;

    if (!(error instanceof FabricError)) {
      this.#end(/** @type {Ending} */
        (FlanRuntimeError.engineFailure(e).problem));
      return this.#endedError(callerIotas);
    }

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
    this.#vat  = null;
    this.#init = null;
    this.#main = null;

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
   * did.
   *
   * @param {IotaFactory} iotas The factory of the calling vat's identities.
   * @returns {FlanRuntimeError} The error's carrier.
   */
  #endedError(iotas) {
    const ending = /** @type {Ending} */ (this.#ending);
    const { name, facts } = ending;
    const stack  = Frames.capture(Frames.state.callSite);
    const cause  = new FabricError(iotas.makeIota(),
      ErrorValues.problemValueOf(name, facts), null, ending.stack ?? []);
    const reason = ProblemCatalog.messageOf(name, facts) ?? name;

    return new FabricError(iotas.makeIota(),
      ErrorValues.problemValueOf('VatEnded', { reason }), cause, stack)
      .carrier;
  }


  //
  // Static members
  //

  /** @type {string} The method of a top-level program's face a host runs. */
  static #RUN_METHOD = 'run';

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  static {
    Object.freeze(this);
  }
}
