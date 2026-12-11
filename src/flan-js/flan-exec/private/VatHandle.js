import {
  FabricArray, FabricIota, FabricObject, FabricPickle, FabricRecord
} from '@this/data-model';
import {
  FlanError, FlanRuntimeError, FlanSyntaxError, ProblemCatalog
} from '@this/error';
import { FabricError, FabricFileSystem, FabricVats } from '@this/std-core';

import { ErrorValues } from '#p/ErrorValues';
import { Frames } from '#p/Frames';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('#p/Frames').RawFrame} RawFrame */
/** @typedef {import('#x/Vat').Vat} Vat */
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
 * is to call the vat's main function, data in and data out (see
 * `VatMaker` for the rules), and what crossing between vats checks.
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
   * @type {?FabricFunction} Its run function, which each run calls, or
   * `null` before it is initialized (or once ended).
   */
  #main = null;

  /**
   * @type {?FabricVats} The vat's own `vats`, which lists the vats it made
   * (its children), or `null` if it was not granted one.
   */
  #vats;

  /** @type {IotaFactory} The factory of the making vat's identities. */
  #callerIotas;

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
    return this.#vats?.madeHandles ?? [];
  }

  /**
   * Drops one of the vats this vat made from its children, as its
   * controller's reaping does. The caller has checked that it is one, and
   * that it has ended.
   *
   * @param {HostVat} child The child.
   */
  reap(child) {
    this.#vats?.drop(child);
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
   * Initializes the vat: calls its init function, which runs the program's
   * one-time initialization and gives its run function. Once only: before
   * any run.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @param {IotaFactory} [callerIotas] The factory of the calling vat's
   *   identities, whose errors the initialization's errors become.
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
      this.#main = /** @type {FabricFunction} */
        (this.#invoke(init, args, keywords, callerIotas, false));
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
   * Runs the vat: calls its run function, which it has once it is
   * initialized.
   *
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @param {IotaFactory} [callerIotas] The factory of the calling vat's
   *   identities, whose errors a call's errors become; by default, the
   *   making vat's (a vat's controller further up its tree calls it too).
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  call(args, keywords, callerIotas = this.#callerIotas) {
    if (this.#ending !== null) {
      throw this.#endedError(callerIotas);
    } else if (this.#main === null) {
      throw FlanRuntimeError.ofProblem('VatNotInitialized', {});
    }

    return this.#invoke(this.#main, args, keywords, callerIotas, true);
  }

  /**
   * Initializes the vat for a host which runs it directly, as a tool runs a
   * user's program: as {@link #init}, except that an error the
   * initialization raises reaches the host as it is (see {@link
   * #runFromHost}).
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
      this.#main = /** @type {FabricFunction} */
        (this.#invoke(init, args, keywords, this.#callerIotas, false, true));
    } catch (e) {
      if (this.#ending === null) {
        this.#end({ name: 'VatInitFailed', facts: {} });
      }

      throw e;
    }
  }

  /**
   * Runs the vat for a host which runs it directly, as a tool runs a user's
   * program and prints what it gives: as {@link #call}, except that its
   * result is the host's to print, whatever it is (not checked as data, the
   * host being no vat), and an error the vat's program raises reaches the
   * host as it is (not made again in a vat), so the host reports it as it
   * reports any of its own program's errors. A vat which ends ends as with
   * {@link #call} ({@link #exitStatusElseNull} giving the status of an
   * `exit`), and the error which ended it reaches the host as it is too,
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
      throw FlanRuntimeError.ofProblem('VatNotInitialized', {});
    }

    return this.#invoke(
      this.#main, args, keywords, this.#callerIotas, false, true);
  }

  /**
   * Calls a function of the vat's program, data in, and data out if asked.
   *
   * @param {FabricFunction} func The function.
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @param {IotaFactory} callerIotas The factory of the calling vat's
   *   identities.
   * @param {boolean} checkResult Whether the result crosses to the caller,
   *   to be checked as data.
   * @param {boolean} [forHost] Whether the caller is a host running the vat
   *   directly, to which an error reaches as it is (see {@link
   *   #runFromHost}).
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  #invoke(func, args, keywords, callerIotas, checkResult, forHost = false) {
    const main = func;

    for (const arg of args) {
      VatHandle.checkCrossing(arg);
    }

    for (const value of keywords?.values() ?? []) {
      VatHandle.checkCrossing(value);
    }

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
      result = main.call(args, keywords);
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

    if (checkResult && (result !== null)) {
      VatHandle.checkCrossing(result);
    }

    return result;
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

    if (status !== null) {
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

    return VatHandle.#remade(error, callerIotas).carrier;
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

  /**
   * Checks that a value can cross between vats: it is data, nothing in it
   * identity-bearing (an object or an `iota`).
   *
   * @param {BaseFabricValue} value The value.
   * @throws {FlanRuntimeError} Thrown if it is not (`NotCrossable`).
   */
  static checkCrossing(value) {
    const found = VatHandle.identityInElseNull(value);

    if (found !== null) {
      throw FlanRuntimeError.ofProblem('NotCrossable', {
        type:  found.typeName,
        class: (found instanceof FabricObject) ? found.className : null
      });
    }
  }

  /**
   * Finds an identity-bearing value (an object or an `iota`) in a value, if
   * there is one: the value itself, or one held by it (an element, a
   * property, or a pickle's payload), at any depth.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {?(FabricObject|FabricIota)} The first one found, or `null` if
   *   the value is data.
   */
  static identityInElseNull(value) {
    if ((value instanceof FabricObject) || (value instanceof FabricIota)) {
      return value;
    } else if (value instanceof FabricPickle) {
      return VatHandle.identityInElseNull(value.payload);
    } else if (value instanceof FabricRecord) {
      for (const v of value.values()) {
        const found = VatHandle.identityInElseNull(v);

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
          (element === null) ? null : VatHandle.identityInElseNull(element);

        if (found !== null) {
          return found;
        }
      }
    }

    return null;
  }

  /**
   * Makes an `Error` of one vat again in another: of the same problem and
   * stack, with its cause made again too.
   *
   * @param {FabricError} error The error.
   * @param {IotaFactory} iotas The factory of the other vat's identities.
   * @returns {FabricError} The error made again.
   * @throws {FlanRuntimeError} Thrown if its problem is no data.
   */
  static #remade(error, iotas) {
    VatHandle.checkCrossing(error.problem);

    const cause = (error.cause === null)
      ? null
      : VatHandle.#remade(error.cause, iotas);

    return new FabricError(iotas.makeIota(), error.problem, cause,
      error.stack);
  }

  static {
    Object.freeze(this);
  }
}
