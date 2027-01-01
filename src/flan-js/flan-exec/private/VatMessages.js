import { FabricForwarder } from '@this/std-core';

import { Frames } from '#p/Frames';
import { UnhandledError } from '#p/UnhandledError';
import { VatSides } from '#p/VatSides';

/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */
/** @typedef {import('#x/Vat').Vat} Vat */
/** @typedef {import('#p/VatHandle').Supervision} Supervision */
/** @typedef {import('#p/VatHandle').VatHandle} VatHandle */
/** @typedef {import('#p/VatSides').VatSide} VatSide */

/**
 * @typedef {{
 *   supervision: Supervision,
 *   reason:      ?FabricPickle,
 *   unhandled:   ?UnhandledError,
 *   from:        VatSide,
 *   to:          VatSide,
 *   step:        number,
 *   order:       number
 * }} VatMessage
 * A message which waits: that a vat has ended, with the `reason`, or that
 * there is an `unhandled` error of a vat's, the other being `null`. The vat and
 * its supervisor are as `supervision` has them, values of the vat `from`, which
 * gave the supervisor. The vat `to` is the one whose object the supervisor is,
 * which is another if what `from` has is a forwarder. The `step` is how many
 * steps of handling one message and so sending another led to this one, and the
 * `order` its place among all which were sent.
 */

/**
 * The messages which the system has for supervisors (see "Supervisors" on the
 * manual's page on vats), which wait here until they can be delivered. Nobody
 * waits for what comes of one.
 *
 * There is an instance only while a message waits or is being handled, as
 * `Frames.state.messages`. So where no vat has a supervisor, all that this
 * costs is that each call between vats looks, as it returns, whether that is
 * `null`.
 */
export class VatMessages {
  /**
   * @type {Map<VatSide, Array<VatMessage>>} The messages which wait, oldest
   * first, by the vat which they're for. Each array has at least one.
   */
  #waiting = new Map();

  /** @type {?VatMessage} The message being handled, or `null` for none. */
  #handling = null;

  /**
   * @type {boolean} Whether the message being handled is of an error, which has
   * not gone up.
   */
  #hasError = false;

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Notes that the handling of a message, if there is one, was interrupted,
   * since nothing runs on its way out. An error which it is of goes up.
   */
  abandonHandling() {
    this.#sendUpHandled();
    this.#handling = null;
    this.#dropIfDone();
  }

  /**
   * Delivers the messages which can be as control returns to a vat, out of a
   * call into another.
   *
   * @param {VatSide} caller The vat which control has returned to.
   */
  deliverAfterCall(caller) {
    this.#deliver(caller, false);
  }

  /**
   * Delivers the messages for a vat and all those beneath it, once the program
   * which a host evaluates in that vat is done.
   *
   * @param {VatSide} root The vat.
   * @throws {*} What a method of a supervisor in that vat threw, if it ends the
   *   run of the program.
   */
  deliverAfterRun(root) {
    this.#deliver(root, true);
  }

  /**
   * Takes out the messages for a vat and all those beneath it, as the run of
   * the program which a host evaluates in that vat is over: nothing more is
   * delivered there. The errors among them are for the host.
   *
   * @param {VatSide} root The vat.
   */
  endRun(root) {
    const messages = this.#takeOut(
      ({ to }) => VatMessages.#topOf(to) === root);

    for (const { unhandled } of messages) {
      if (unhandled !== null) {
        root.unhandledErrors.push(unhandled.error);
      }
    }

    this.#dropIfDone();
  }

  /**
   * Takes out the messages which can't be delivered any more, since one of the
   * two vats has ended, and sends the errors among them up. An error whose
   * handling ended the vat which was told of it goes up too.
   */
  takeOutDead() {
    if (this.#handling?.to.ended) {
      this.#sendUpHandled();
    }

    const dead = this.#takeOut(({ from, to }) => to.ended || from.ended);

    for (const { from, step, unhandled } of dead) {
      if (unhandled !== null) {
        VatMessages.#sendUp(unhandled, from, step);
      }
    }

    this.#dropIfDone();
  }

  /**
   * Indicates whether a message for a vat can be delivered: whether the vat is
   * not in the middle of a call, and control is with a vat above it (the one
   * which made it, or that one's maker, and so on). So its code never runs on
   * the stack of a vat which might mean it harm.
   *
   * @param {VatSide} to The vat.
   * @param {VatSide} current The vat which control is with.
   * @param {boolean} isDone Whether that vat's own program is done, so that it
   *   can have a message too.
   * @returns {boolean} Whether it can.
   */
  #canDeliver(to, current, isDone) {
    for (let call = Frames.state.vatCall; call !== null; call = call.outer) {
      if (call.side === to) {
        return false;
      }
    }

    for (let at = isDone ? to : to.makerElseNull; at !== null;
      at = at.makerElseNull) {
      if (at === current) {
        return true;
      }
    }

    return false;
  }

  /**
   * Delivers each message which can be, one at a time, oldest first, until none
   * can. Does nothing if a message is being handled: what can be delivered is,
   * once that's done.
   *
   * @param {VatSide} current As {@link #canDeliver} takes it.
   * @param {boolean} isDone The same.
   * @throws {*} As {@link #deliverAfterRun} does.
   */
  #deliver(current, isDone) {
    if (this.#handling !== null) {
      return;
    }

    try {
      for (;;) {
        const message = this.#takeNextElseNull(current, isDone);

        if (message === null) {
          return;
        }

        this.#handling = message;
        this.#hasError = (message.unhandled !== null);

        const { failed, unwritten } =
          VatSides.deliver(message, isDone ? null : current);

        try {
          this.#settle(message, failed);
        } finally {
          if (unwritten !== null) {
            VatMessages.#sendUp(
              new UnhandledError(unwritten), message.from, message.step);
          }
        }
      }
    } finally {
      this.#handling = null;
      this.#dropIfDone();
    }
  }

  /** Sends up the error of the message being handled, if it has not gone. */
  #sendUpHandled() {
    if (this.#hasError) {
      const { from, step, unhandled } = /** @type {VatMessage} */ (
        this.#handling);

      this.#hasError = false;
      VatMessages.#sendUp(
        /** @type {UnhandledError} */ (unhandled), from, step);
    }
  }

  /** Drops this instance, if it has nothing more to do. */
  #dropIfDone() {
    if ((this.#waiting.size === 0) && (this.#handling === null)) {
      Frames.state.messages = null;
    }
  }

  /**
   * Settles what came of a message's delivery. An error which was not handled
   * goes up, to the supervisor of the vat which gave the one that was told of
   * it, and so does one which a method of a supervisor threw.
   *
   * @param {VatMessage} message The message.
   * @param {?import('#p/VatSides').FailedDelivery} failed What went wrong, or
   *   `null` if nothing did.
   * @throws {*} What ends the run of the program which a host evaluates, if
   *   that is what the method threw.
   */
  #settle(message, failed) {
    if (failed === null) {
      return;
    }

    const { from, step, to } = message;
    const { ending, hasFirst, isFirst, thrown } = failed;

    if (isFirst || !hasFirst) {
      this.#sendUpHandled();
    }

    if ((thrown !== null) && !isFirst) {
      VatMessages.#sendUp(new UnhandledError(thrown, to), from, step);
    }

    if (ending !== null) {
      throw ending;
    }
  }

  /**
   * Takes out the messages for which a function gives `true`.
   *
   * @param {(message: VatMessage) => boolean} isOut The function.
   * @returns {Array<VatMessage>} The messages, in the order in which they were
   *   sent.
   */
  #takeOut(isOut) {
    /** @type {Array<VatMessage>} */
    const out = [];

    for (const [to, messages] of this.#waiting) {
      const left = messages.filter((message) => !isOut(message));

      if (left.length === messages.length) {
        continue;
      }

      out.push(...messages.filter(isOut));

      if (left.length === 0) {
        this.#waiting.delete(to);
      } else {
        this.#waiting.set(to, left);
      }
    }

    return out.sort((a, b) => a.order - b.order);
  }

  /**
   * Takes the oldest message which can be delivered out of those which wait.
   * Any for a vat which has ended, or from one, is taken out too, and if it is
   * of an error, that goes up.
   *
   * @param {VatSide} current As {@link #canDeliver} takes it.
   * @param {boolean} isDone The same.
   * @returns {?VatMessage} The message, or `null` if there is none.
   */
  #takeNextElseNull(current, isDone) {
    this.takeOutDead();

    let found = null;

    for (const [to, messages] of this.#waiting) {
      if (((found === null) || (messages[0].order < found[0].order))
          && this.#canDeliver(to, current, isDone)) {
        found = messages;
      }
    }

    if (found === null) {
      return null;
    }

    const message = /** @type {VatMessage} */ (found.shift());

    if (found.length === 0) {
      this.#waiting.delete(message.to);
    }

    return message;
  }

  //
  // Static members
  //

  /**
   * @type {number} How many steps of handling one message and so sending
   * another there may be. What would be one more step isn't sent to a
   * supervisor.
   */
  static MAX_STEPS = 10;

  /**
   * @type {number} How many messages may wait for one vat. No more are sent to
   * it until there are fewer.
   */
  static MAX_WAITING = 1000;

  /** @type {number} How many messages have been sent. */
  static #sentCount = 0;

  /**
   * Sends the supervisor of a vat, if it has one, the message that the vat has
   * ended.
   *
   * @param {VatSide} side The vat.
   * @param {FabricPickle} reason Why it ended, as a value.
   */
  static sendEnding(side, reason) {
    VatMessages.#sendElseFalse(
      side, { reason, unhandled: null }, VatMessages.#nextStep());
  }

  /**
   * Sends an error of a vat's, which no call raised, to the supervisor of that
   * vat; or if that can't be told, to the supervisor of the vat which made it,
   * and so on up, and at last to the host (see {@link
   * Vat#takeUnhandledErrors}).
   *
   * @param {VatSide} side The vat.
   * @param {UnhandledError} unhandled The error.
   */
  static sendError(side, unhandled) {
    VatMessages.#sendUp(unhandled, side, VatMessages.#nextStep());
  }

  /** @returns {number} The `step` of a message which is sent now. */
  static #nextStep() {
    const { messages } = Frames.state;

    return ((messages === null) ? 0 : (messages.#handling?.step ?? 0)) + 1;
  }

  /**
   * Sends a message to the supervisor of a vat, if it can be told.
   *
   * @param {VatSide} side The vat.
   * @param {{ reason: ?FabricPickle, unhandled: ?UnhandledError }} content The
   *   parts of the message which are what it tells.
   * @param {number} step The message's `step`.
   * @returns {boolean} Whether it was sent. If not, the vat has no supervisor,
   *   or one of the vats which that depends on has ended, or a limit has been
   *   reached.
   */
  static #sendElseFalse(side, content, step) {
    const handle      = /** @type {VatHandle} */ (side.handle);
    const supervision = handle.supervisionElseNull;
    const from        = handle.makerSide;

    if ((supervision === null) || from.ended
        || (step > VatMessages.MAX_STEPS)) {
      return false;
    }

    const { supervisor } = supervision;
    const to             = (supervisor instanceof FabricForwarder)
      ? /** @type {VatSide} */ (supervisor.originSide)
      : from;

    if (to.ended) {
      return false;
    }

    const messages = (Frames.state.messages ??= new VatMessages());
    const list     = messages.#waiting.get(to) ?? [];

    // If it is at its limit, there is a message, so this is not a new instance.
    if (list.length >= VatMessages.MAX_WAITING) {
      return false;
    }

    const order = VatMessages.#sentCount++;

    list.push({ supervision, ...content, from, to, step, order });
    messages.#waiting.set(to, list);
    return true;
  }

  /**
   * Sends an error to the nearest supervisor which can be told of it, from that
   * of a given vat on up, or else to the host.
   *
   * @param {UnhandledError} unhandled The error.
   * @param {VatSide} side The vat.
   * @param {number} step The `step` of the message.
   */
  static #sendUp(unhandled, side, step) {
    let at = side;

    while (at.handle !== null) {
      if (VatMessages.#sendElseFalse(at, { reason: null, unhandled }, step)) {
        return;
      }

      at = at.handle.makerSide;
    }

    at.unhandledErrors.push(unhandled.error);
  }

  /**
   * Gets the vat, or the host, which is above a given vat and which nothing
   * made, as far as we have a record.
   *
   * @param {VatSide} side The vat.
   * @returns {VatSide} It.
   */
  static #topOf(side) {
    let at = side;

    while (at.handle !== null) {
      at = at.handle.makerSide;
    }

    return at;
  }

  static {
    Object.freeze(this);
  }
}
