//! The messages which the system has for supervisors (see "Supervisors" in `docs/flan/vats.md`),
//! which wait until they can be delivered. Nobody waits for what comes of one.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;

use flan_data_model::{RuntimeError, Value};

use crate::runtime_value::{ErrorObject, ErrorStack, RuntimeValue};
use crate::session::EvalError;
use crate::system_iotas;
use crate::vat_crossing::cross_value;
use crate::vats::{VatId, VatTable};

/// How many steps of handling one message and so sending another there may be. What would be one
/// more step isn't sent to a supervisor.
const MAX_STEPS: u32 = 10;

/// How many messages may wait for one vat. No more are sent to it until there are fewer.
const MAX_WAITING: usize = 1000;

/// A vat's supervisor, and the `Vat` which the making vat has for the vat, both as values of the
/// making vat's.
#[derive(Clone)]
pub(crate) struct Supervision {
    pub(crate) supervisor: RuntimeValue,
    pub(crate) vat: RuntimeValue,
}

/// An error which no code is told of by a call which raised it, and so which is for the supervisors
/// above where it arose, or at last for the host.
#[derive(Clone)]
pub(crate) enum UnhandledError {
    /// One which the system found.
    System(RuntimeError),
    /// One which a method of a supervisor threw, and the vat which that is in.
    Thrown(Arc<ErrorObject>, VatId),
}

impl UnhandledError {
    /// Gets the error as an `Error` of a vat's. If the vat's program `is_given` it, it takes a
    /// number of the vat's, and otherwise it's only to cross into another vat.
    pub(crate) fn value_in(&self, vat: VatId, vats: &mut VatTable, is_given: bool) -> RuntimeValue {
        match self {
            Self::System(err) => {
                let id = if is_given {
                    vats.get_mut(vat).expect("it hasn't ended").alloc_iota_id()
                } else {
                    system_iotas::INTERNAL_ID
                };
                let problem = RuntimeValue::Data(Value::Pickle(err.problem().clone()));
                let stack = ErrorStack::Raw(Vec::new());
                let error = ErrorObject::in_vat(id, vat, problem, None, stack);
                RuntimeValue::Error(Arc::new(error))
            }
            Self::Thrown(err, from) => {
                let err = RuntimeValue::Error(Arc::clone(err));
                cross_value(&err, *from, vat, vats, None)
            }
        }
    }

    /// Gets the error as a host is to have it.
    fn for_host(self) -> EvalError {
        match self {
            Self::System(err) => EvalError::Runtime(err),
            Self::Thrown(err, vat) => match err.to_runtime_error() {
                Some(re) if vat == VatId::ROOT && err.has_own_stack() => EvalError::Runtime(re),
                _ => EvalError::Thrown(err),
            },
        }
    }
}

/// What a message tells.
#[derive(Clone)]
pub(crate) enum News {
    /// That a vat has ended, and why, as a value.
    Ended(RuntimeValue),
    /// That there is an error of a vat's.
    Unhandled(UnhandledError),
}

/// A message which waits.
pub(crate) struct VatMessage {
    pub(crate) news: News,
    /// The vat which it's of, and its supervisor, as values of `from`.
    pub(crate) supervision: Supervision,
    /// The vat which gave the supervisor.
    pub(crate) from: VatId,
    /// The vat whose object the supervisor is, which is another if what `from` has is a forwarder.
    pub(crate) to: VatId,
    /// 1, or one more than that of the message whose handling sent this one.
    pub(crate) step: u32,
    /// Its place in the order in which messages were sent.
    order: u64,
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
    /// What there is to know of the one being handled, if one is.
    handling: Option<Handling>,
}

/// A message which is being handled.
struct Handling {
    /// The error which it's of, unless that has gone up.
    unhandled: Option<UnhandledError>,
    /// The vat which gave the supervisor, or if that has ended, the nearest above it which hasn't.
    from: VatId,
    to: VatId,
    step: u32,
}

impl VatMessages {
    /// Returns whether a message is being handled.
    pub(crate) fn is_handling(&self) -> bool {
        self.handling.is_some()
    }

    /// Notes that no message is being handled any more.
    pub(crate) fn finish_handling(&mut self) {
        self.handling = None;
    }

    /// Iterates over the values which the messages have, for the collector.
    fn values(&self) -> impl Iterator<Item = RuntimeValue> {
        let value_of = |unhandled: &UnhandledError| match unhandled {
            UnhandledError::Thrown(err, _) => Some(RuntimeValue::Error(Arc::clone(err))),
            UnhandledError::System(_) => None,
        };
        let handled = self
            .handling
            .iter()
            .flat_map(|handling| &handling.unhandled);
        let waiting = self.waiting.values().flatten().flat_map(move |message| {
            let Supervision { supervisor, vat } = message.supervision.clone();
            let error = match &message.news {
                News::Unhandled(unhandled) => value_of(unhandled),
                News::Ended(_) => None,
            };
            [Some(supervisor), Some(vat), error].into_iter().flatten()
        });
        handled.filter_map(value_of).chain(waiting)
    }

    /// Takes out the messages for which `is_out` is so, in the order in which they were sent.
    fn take_out(&mut self, is_out: impl Fn(&VatMessage) -> bool) -> Vec<VatMessage> {
        let mut out = Vec::new();
        for messages in self.waiting.values_mut() {
            for message in std::mem::take(messages) {
                if is_out(&message) {
                    out.push(message);
                } else {
                    messages.push_back(message);
                }
            }
        }
        self.waiting.retain(|_, messages| !messages.is_empty());
        out.sort_by_key(|message| message.order);
        out
    }

    /// Takes the oldest message which can be delivered, and notes that it's being handled.
    fn take_next(&mut self, can_deliver: impl Fn(VatId) -> bool) -> Option<VatMessage> {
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
        self.handling = Some(Handling {
            unhandled: match &message.news {
                News::Unhandled(unhandled) => Some(unhandled.clone()),
                News::Ended(_) => None,
            },
            from: message.from,
            to: message.to,
            step: message.step,
        });
        Some(message)
    }
}

impl VatTable {
    /// Gets the values which are held for the sake of supervisors, for the collector: each
    /// supervisor of a vat which hasn't ended, and what there is to tell them or the host.
    pub(crate) fn supervision_roots(&self) -> Vec<RuntimeValue> {
        let live = self.iter_vats().filter(|vat| !vat.is_ended());
        let mut roots: Vec<RuntimeValue> = live
            .filter_map(|vat| vat.supervision.as_deref())
            .flat_map(|supervision| [supervision.supervisor.clone(), supervision.vat.clone()])
            .collect();
        roots.extend(self.messages.iter().flat_map(|messages| messages.values()));
        roots.extend(self.unhandled_errors.iter().filter_map(|err| match err {
            EvalError::Thrown(err) => Some(RuntimeValue::Error(err.clone())),
            _ => None,
        }));
        roots
    }

    /// Lets go of `messages` if there is nothing more to do with it.
    pub(crate) fn drop_messages_if_done(&mut self) {
        self.messages
            .take_if(|messages| messages.waiting.is_empty() && messages.handling.is_none());
    }

    /// Takes the oldest message which can be delivered.
    ///
    /// * `in_calls`: the vats which are in the middle of a call, but for `current`.
    /// * `current`: the vat which control is with.
    /// * `is_run_done`: whether that vat's own program is done, so that it can have a message too.
    pub(crate) fn take_next_message(
        &mut self,
        in_calls: &[VatId],
        current: VatId,
        is_run_done: bool,
    ) -> Option<VatMessage> {
        self.take_out_dead_messages();
        let mut messages = self.messages.take()?;
        // A message is delivered to a vat which isn't in the middle of a call, while control is
        // with a vat above it. So its code never runs on the stack of a vat which might mean it
        // harm.
        let next = messages.take_next(|to| {
            let first = if is_run_done {
                Some(to)
            } else {
                self.maker_of(to)
            };
            !in_calls.contains(&to)
                && std::iter::successors(first, |&id| self.maker_of(id)).any(|id| id == current)
        });
        self.messages = Some(messages);
        next
    }

    /// Takes out the messages which can't be delivered any more, since one of the two vats has
    /// ended, and sends the errors among them up. An error whose handling ended the vat which was
    /// told of it goes up too.
    fn take_out_dead_messages(&mut self) {
        let handling = self
            .messages
            .as_ref()
            .and_then(|messages| messages.handling.as_ref());
        if let Some((from, to)) = handling.map(|handling| (handling.from, handling.to)) {
            if self.is_ended(to) {
                self.send_up_handled();
            }
            // A vat which has ended may be taken away while the message is handled, and with it
            // what made it. So we note that now.
            let live = std::iter::successors(Some(from), |&id| self.maker_of(id))
                .find(|&id| !self.is_ended(id));
            if let Some(live) = live
                && let Some(messages) = &mut self.messages
                && let Some(handling) = &mut messages.handling
            {
                handling.from = live;
            }
        }
        let Some(mut messages) = self.messages.take() else {
            return;
        };
        let dead =
            messages.take_out(|message| self.is_ended(message.to) || self.is_ended(message.from));
        self.messages = Some(messages);
        for message in dead {
            if let News::Unhandled(unhandled) = message.news {
                self.send_up(unhandled, message.from, message.step);
            }
        }
    }

    /// Takes out all the messages, as the run of a host's program is over: nothing more is
    /// delivered. The errors among them are for the host.
    pub(crate) fn end_messages(&mut self) {
        let Some(mut messages) = self.messages.take() else {
            return;
        };
        for message in messages.take_out(|_| true) {
            if let News::Unhandled(unhandled) = message.news {
                self.unhandled_errors.push(unhandled.for_host());
            }
        }
    }

    /// Sends up the error which the message being handled is of, if that hasn't been done.
    pub(crate) fn send_up_handled(&mut self) {
        let messages = self.messages.as_mut();
        if let Some(handling) = messages.and_then(|messages| messages.handling.as_mut())
            && let Some(unhandled) = handling.unhandled.take()
        {
            let (from, step) = (handling.from, handling.step);
            self.send_up(unhandled, from, step);
        }
    }

    /// Sends up an error which the handling of a message raised.
    pub(crate) fn send_up_from_handling(&mut self, unhandled: UnhandledError) {
        let messages = self.messages.as_ref();
        let handling = messages.and_then(|messages| messages.handling.as_ref());
        if let Some((from, step)) = handling.map(|handling| (handling.from, handling.step)) {
            self.send_up(unhandled, from, step);
        }
    }

    fn next_step(&self) -> u32 {
        let messages = self.messages.as_ref();
        let handling = messages.and_then(|messages| messages.handling.as_ref());
        handling.map_or(0, |handling| handling.step) + 1
    }

    /// Sends the supervisor of a vat, if it has one, the message that the vat has ended.
    pub(crate) fn send_ending(&mut self, id: VatId, reason: RuntimeValue) {
        self.send(id, &News::Ended(reason), self.next_step());
    }

    /// Passes on failures to close files, which no call raises, as where a vat ended by itself:
    /// each to the vat's supervisor; or if that can't be told, to that of the vat which made it, and
    /// so on up, and at last to the host (see [`Self::take_unhandled_errors`]). The vat has ended,
    /// so this also sends on what it, or one beneath it, was yet to be told, and lets go of its
    /// supervisor.
    pub(crate) fn pass_on(&mut self, id: VatId, failures: Vec<RuntimeError>) {
        self.take_out_dead_messages();
        for failure in failures {
            self.send_up(UnhandledError::System(failure), id, self.next_step());
        }
        if let Some(vat) = self.get_mut(id) {
            vat.supervision = None;
        }
        self.drop_messages_if_done();
    }

    /// Gives the host failures to close files which no supervisor is to be told of.
    pub(crate) fn report(&mut self, failures: Vec<RuntimeError>) {
        let errors = failures.into_iter().map(EvalError::Runtime);
        self.unhandled_errors.extend(errors);
    }

    /// Takes the errors which no call raised and no supervisor handled, in order, for the host.
    pub(crate) fn take_unhandled_errors(&mut self) -> Vec<EvalError> {
        std::mem::take(&mut self.unhandled_errors)
    }

    /// Sends an error to the nearest supervisor which can be told of it, from that of a vat on up,
    /// or else to the host.
    fn send_up(&mut self, unhandled: UnhandledError, id: VatId, step: u32) {
        let news = News::Unhandled(unhandled.clone());
        let mut next = Some(id);
        while let Some(id) = next {
            if self.send(id, &news, step) {
                return;
            }
            next = self.maker_of(id);
        }
        self.unhandled_errors.push(unhandled.for_host());
    }

    /// Sends a message to the supervisor of a vat, if it can be told, and returns whether it was. It
    /// can't if the vat has none, or one of the vats which that depends on has ended, or a limit has
    /// been reached.
    fn send(&mut self, id: VatId, news: &News, step: u32) -> bool {
        let Some(vat) = self.get(id) else {
            return false;
        };
        let (Some(supervision), Some(from)) = (vat.supervision.as_deref(), vat.maker) else {
            return false;
        };
        let to = match &supervision.supervisor {
            RuntimeValue::Forwarder(fwd) => fwd.origin_vat(),
            _ => from,
        };
        if step > MAX_STEPS || self.is_ended(from) || self.is_ended(to) {
            return false;
        }
        let supervision = supervision.clone();
        let messages = self.messages.get_or_insert_default();
        let waiting = messages.waiting.entry(to).or_default();
        // If it's at the limit, this entry isn't a new one.
        if waiting.len() >= MAX_WAITING {
            return false;
        }
        let order = messages.sent_count;
        messages.sent_count += 1;
        waiting.push_back(VatMessage {
            news: news.clone(),
            supervision,
            from,
            to,
            step,
            order,
        });
        true
    }
}
