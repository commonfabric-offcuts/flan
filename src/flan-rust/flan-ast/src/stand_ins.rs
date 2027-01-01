//! What stands for an object in a value which is read as an AST (`StandIns`).

use std::collections::HashMap;
use std::sync::Arc;

use flan_data_model::{FabricSymbol, Value};
use flan_util::{FlanStringAtom, lone_name_text_of_atom};

/// Stand-ins for the objects and the `iota`s in a value which is to be read as an
/// AST. A [`Value`] can't have an object in it, so what is read is a copy of the
/// value which has a stand-in for each. No AST has an object in it anywhere, so the
/// read fails at one of these, unless it fails at something else first. The error
/// has the class of the object which the stand-in is for.
#[derive(Default)]
pub struct StandIns {
    /// The class name of each object, by the address of its stand-in's storage. It
    /// has the storage too, which keeps the address from being used again.
    objects: HashMap<usize, (Arc<[u8]>, FlanStringAtom)>,
}

impl StandIns {
    /// Makes a stand-in for an object whose class has the given name.
    pub fn add(&mut self, class_name: FlanStringAtom) -> Value {
        let storage: Arc<[u8]> = Arc::from([0]);
        let tag = FabricSymbol::new(FlanStringAtom::from("object")).expect("a short name");
        self.objects
            .insert(address_of(&storage), (Arc::clone(&storage), class_name));
        // This could be of any type which no field of a node has to have.
        Value::Hash {
            tag,
            payload: storage,
        }
    }

    /// Returns the class name of the object which a value stands for, or `None` if it
    /// isn't a stand-in.
    pub fn class_name_of(&self, value: &Value) -> Option<&FlanStringAtom> {
        match value {
            Value::Hash { payload, .. } => self
                .objects
                .get(&address_of(payload))
                .map(|(_, class_name)| class_name),
            _ => None,
        }
    }
}

/// Returns the address of a stand-in's storage.
fn address_of(storage: &Arc<[u8]>) -> usize {
    Arc::as_ptr(storage).cast::<u8>() as usize
}

/// Returns the name of a value's class as a message has it, or that of the object
/// which the value stands for.
pub(crate) fn class_text_of(value: &Value, stand_ins: Option<&StandIns>) -> String {
    match stand_ins.and_then(|stand_ins| stand_ins.class_name_of(value)) {
        Some(class_name) => lone_name_text_of_atom(class_name),
        None => lone_name_text_of_atom(&value.class_name().into()),
    }
}

#[cfg(test)]
mod tests {
    use flan_data_model::Value;
    use flan_util::FlanStringAtom;

    use super::{StandIns, class_text_of};

    #[test]
    fn each_stand_in_has_the_class_name_of_its_own_object() {
        let mut stand_ins = StandIns::default();
        let one = stand_ins.add(FlanStringAtom::from("One"));
        let two = stand_ins.add(FlanStringAtom::from("a\nb"));
        assert_eq!(class_text_of(&one, Some(&stand_ins)), "One");
        assert_eq!(class_text_of(&two, Some(&stand_ins)), "\"a\\nb\"");
        assert_eq!(class_text_of(&one.clone(), Some(&stand_ins)), "One");
    }

    #[test]
    fn an_equal_value_is_not_a_stand_in() {
        let mut stand_ins = StandIns::default();
        let one = stand_ins.add(FlanStringAtom::from("One"));
        let Value::Hash { tag, payload } = one else {
            panic!("a stand-in is a hash");
        };
        let equal = Value::Hash {
            tag,
            payload: payload.to_vec().into(),
        };
        assert_eq!(class_text_of(&equal, Some(&stand_ins)), "Hash");
        assert_eq!(class_text_of(&equal, None), "Hash");
    }
}
