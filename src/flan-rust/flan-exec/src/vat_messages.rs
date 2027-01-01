//! The messages which the system has for supervisors (see "Supervisors" in `docs/flan/vats.md`),
//! which wait until they can be delivered. Nobody waits for what comes of one.

use std::collections::{BTreeMap, VecDeque};

use crate::runtime_value::RuntimeValue;
use crate::vats::{VatId, VatTable};

/// How many steps of handling one message and so sending another there may be. A message which
/// would be one more is dropped.
const MAX_STEPS: u32 = 10;

/// How many messages may wait for one vat. One sent after that is dropped.
const MAX_WAITING: usize = 1000;

/// The supervisor which a vat was made with.
pub(crate) struct Supervision {
    /// The supervisor, as a value of the making vat.
    pub(crate) supervisor: RuntimeValue,
    /// The `Vat` which the making vat has for the one which it made.
    pub(crate) vat: RuntimeValue,
}

/// A message which waits: a call of a method of a supervisor.
pub(crate) struct VatMessage {
    /// The name of the method.
    pub(crate) method: &'static str,
    /// The arguments, as values of `from`.
    pub(crate) args: Vec<RuntimeValue>,
    /// The supervisor, as a value of `from`.
    pub(crate) supervisor: RuntimeValue,
    /// The vat which gave the supervisor.
    pub(crate) from: VatId,
    /// The vat whose object the supervisor is, which is another if what `from` has is a forwarder.
    pub(crate) to: VatId,
    /// 1, or one more than that of the message whose handling sent this one.
    step: u32,
    /// Its place in the order in which messages were sent.
    order: u64,
}

impl VatMessage {
    /// Makes the message that a vat has ended.
    pub(crate) fn of_ending(supervision: Supervision, maker: VatId, reason: RuntimeValue) -> Self {
        let Supervision { supervisor, vat } = supervision;
        let to = match &supervisor {
            RuntimeValue::Forwarder(fwd) => fwd.origin_vat(),
            _ => maker,
        };
        Self {
            method: "vatEnded",
            args: vec![vat, reason],
            supervisor,
            from: maker,
            to,
            step: 0,
            order: 0,
        }
    }

    fn values(&self) -> impl Iterator<Item = &RuntimeValue> {
        self.args.iter().chain([&self.supervisor])
    }
}

/// The messages of a [`VatTable`]. It has this only while a message waits or is being handled. So
/// where no vat has a supervisor, all that this costs is that each call between vats looks, as it
/// returns, whether it's there.
#[derive(Default)]
pub(crate) struct VatMessages {
    /// Those which wait, oldest first, by the vat which they're for.
    waiting: BTreeMap<VatId, VecDeque<VatMessage>>,
    /// How many have been sent.
    sent_count: u64,
    /// The `step` of the one being handled, if one is.
    handling: Option<u32>,
}

impl VatMessages {
    /// Returns whether a message is being handled.
    pub(crate) fn is_handling(&self) -> bool {
        self.handling.is_some()
    }

    /// Returns whether there is nothing more to do.
    pub(crate) fn is_done(&self) -> bool {
        self.waiting.is_empty() && self.handling.is_none()
    }

    /// Notes that no message is being handled any more.
    pub(crate) fn finish_handling(&mut self) {
        self.handling = None;
    }

    /// Adds a message to those which wait, unless there have been too many.
    pub(crate) fn send(&mut self, mut message: VatMessage) {
        message.step = self.handling.unwrap_or(0) + 1;
        message.order = self.sent_count;
        let waiting = self.waiting.get(&message.to).map_or(0, VecDeque::len);
        if message.step <= MAX_STEPS && waiting < MAX_WAITING {
            self.sent_count += 1;
            self.waiting
                .entry(message.to)
                .or_default()
                .push_back(message);
        }
    }

    /// Drops the messages which wait for a vat, as it ends.
    pub(crate) fn drop_for(&mut self, to: VatId) {
        self.waiting.remove(&to);
    }

    /// Iterates over the values which the messages have, for the collector.
    pub(crate) fn values(&self) -> impl Iterator<Item = &RuntimeValue> {
        self.waiting.values().flatten().flat_map(VatMessage::values)
    }

    /// Takes the oldest message which can be delivered, and notes that it's being handled. Drops
    /// any from a vat which has ended.
    ///
    /// * `in_calls`: the vats which are in the middle of a call, but for `current`.
    /// * `current`: the vat which control is with.
    /// * `is_run_done`: whether that vat's own program is done, so that it can have a message too.
    pub(crate) fn take_next(
        &mut self,
        vats: &VatTable,
        in_calls: &[VatId],
        current: VatId,
        is_run_done: bool,
    ) -> Option<VatMessage> {
        for messages in self.waiting.values_mut() {
            messages.retain(|message| !vats.is_ended(message.from));
        }
        self.waiting.retain(|_, messages| !messages.is_empty());

        // A message is delivered to a vat which isn't in the middle of a call, while control is
        // with a vat above it. So its code never runs on the stack of a vat which might mean it
        // harm.
        let can_deliver = |to: VatId| {
            let first = if is_run_done {
                Some(to)
            } else {
                vats.maker_of(to)
            };
            !in_calls.contains(&to)
                && std::iter::successors(first, |&id| vats.maker_of(id)).any(|id| id == current)
        };
        let (_, to) = self
            .waiting
            .iter()
            .filter(|&(&to, _)| can_deliver(to))
            .map(|(&to, messages)| (messages[0].order, to))
            .min()?;
        let messages = self.waiting.get_mut(&to)?;
        let message = messages.pop_front()?;
        if messages.is_empty() {
            self.waiting.remove(&to);
        }
        self.handling = Some(message.step);
        Some(message)
    }
}
