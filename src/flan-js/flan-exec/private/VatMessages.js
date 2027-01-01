import { FabricForwarder } from '@this/std-core';

import { Frames } from '#p/Frames';
import { VatSides } from '#p/VatSides';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricObject} FabricObject */
/** @typedef {import('#p/VatSides').VatSide} VatSide */

/**
 * @typedef {{
 *   name:       string,
 *   args:       ReadonlyArray<BaseFabricValue>,
 *   supervisor: FabricObject,
 *   from:       VatSide,
 *   to:         VatSide,
 *   step:       number,
 *   order:      number
 * }} VatMessage
 * A message which waits: a call of the method `name` of `supervisor`, with
 * `args`, all of them values of the vat `from`, which gave the supervisor; the
 * vat `to` whose object the supervisor is, which is another if what `from` has
 * is a forwarder; how many steps of handling one message and so sending
 * another led to it; and its place in the order in which messages were sent.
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

  /**
   * @type {?number} The `step` of the message being handled, or `null`
   * while none is.
   */
  #handling = null;

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Forgets that a message is being handled, as an interrupt leaves it, since
   * nothing runs on its way out.
   */
  abandonHandling() {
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
   * Drops the messages which wait for a vat, as it ends.
   *
   * @param {VatSide} to The vat.
   */
  dropFor(to) {
    this.#waiting.delete(to);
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

        this.#handling = message.step;
        VatSides.deliver(message, isDone ? null : current);
      }
    } finally {
      this.#handling = null;
      this.#dropIfDone();
    }
  }

  /** Drops this instance, if it has nothing more to do. */
  #dropIfDone() {
    if ((this.#waiting.size === 0) && (this.#handling === null)) {
      Frames.state.messages = null;
    }
  }

  /**
   * Takes the oldest message which can be delivered out of those which wait.
   * Drops any from a vat which has ended.
   *
   * @param {VatSide} current As {@link #canDeliver} takes it.
   * @param {boolean} isDone The same.
   * @returns {?VatMessage} The message, or `null` if there is none.
   */
  #takeNextElseNull(current, isDone) {
    let found = null;

    for (const [to, messages] of this.#waiting) {
      while ((messages.length !== 0) && messages[0].from.ended) {
        messages.shift();
      }

      if (messages.length === 0) {
        this.#waiting.delete(to);
      } else if (((found === null) || (messages[0].order < found[0].order))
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
   * another there may be. A message which would be one more is dropped.
   */
  static MAX_STEPS = 10;

  /**
   * @type {number} How many messages may wait for one vat. One sent after that
   * is dropped.
   */
  static MAX_WAITING = 1000;

  /** @type {number} How many messages have been sent. */
  static #sentCount = 0;

  /**
   * Sends a message to a supervisor: notes it, for when it can be delivered.
   *
   * @param {FabricObject} supervisor The supervisor, as the vat which gave it
   *   has it.
   * @param {VatSide} from That vat.
   * @param {string} name The name of the method to call.
   * @param {ReadonlyArray<BaseFabricValue>} args The arguments, as values of
   *   that vat.
   */
  static send(supervisor, from, name, args) {
    const state    = Frames.state;
    const messages = (state.messages ??= new VatMessages());
    const waiting  = messages.#waiting;
    const step     = (messages.#handling ?? 0) + 1;
    const to       = (supervisor instanceof FabricForwarder)
      ? /** @type {VatSide} */ (supervisor.originSide)
      : from;
    const list     = waiting.get(to) ?? [];

    if (!to.ended && (step <= VatMessages.MAX_STEPS)
        && (list.length < VatMessages.MAX_WAITING)) {
      const order = VatMessages.#sentCount++;

      list.push({ name, args, supervisor, from, to, step, order });
      waiting.set(to, list);
    }

    messages.#dropIfDone();
  }

  static {
    Object.freeze(this);
  }
}
