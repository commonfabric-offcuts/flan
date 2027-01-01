//! The reading of a value with objects in it as an AST, by a copy of it which has a
//! stand-in for each.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use flan_ast::StandIns;
use flan_ast::core_ast::{AstError, CoreProgram};
use flan_data_model::Value;
use flan_parse::program_from_value_with_stand_ins;
use flan_util::FlanStringAtom;

use crate::runtime_value::RuntimeValue;

/// Reads a program's AST from a value which is an object, or which has one in it. No
/// AST does, so this fails. The error is about the first thing in the value which is
/// wrong, which may be something other than an object.
pub(crate) fn program_from_objects(value: &RuntimeValue) -> Result<CoreProgram, AstError> {
    let mut stand_ins = StandIns::default();
    let copy = with_stand_ins(value, &mut stand_ins);
    let result = program_from_value_with_stand_ins(&copy, &stand_ins);
    debug_assert!(result.is_err(), "an object is nowhere in an AST");
    result
}

/// Copies a value, with a stand-in which it adds to `stand_ins` in place of each
/// object. What is in several places in the value is copied once, since the number of
/// ways to reach it could be exponential in the size of the value.
fn with_stand_ins(value: &RuntimeValue, stand_ins: &mut StandIns) -> Value {
    let mut copies = HashMap::new();
    let mut stack = vec![value];
    while let Some(&container) = stack.last() {
        let Some(address) = address_of(container) else {
            stack.pop();
            continue;
        };
        if copies.contains_key(&address) {
            stack.pop();
            continue;
        }
        let count = stack.len();
        push_uncopied(container, &copies, &mut stack);
        if stack.len() == count {
            let copy = copy_of_container(container, &copies, stand_ins);
            copies.insert(address, copy);
            stack.pop();
        }
    }
    copy_of(value, &copies, stand_ins)
}

/// Returns the address of a container which has an object in it, or `None` for any
/// other value.
fn address_of(value: &RuntimeValue) -> Option<usize> {
    match value {
        RuntimeValue::RuntimeArray(array) => Some(array.address()),
        RuntimeValue::RuntimeRecord(record) => Some(Arc::as_ptr(record) as usize),
        RuntimeValue::RuntimePickle(pickle) => Some(Arc::as_ptr(pickle) as usize),
        RuntimeValue::RuntimeMessage(message) => Some(Arc::as_ptr(message) as usize),
        _ => None,
    }
}

/// Puts on `stack` each part of a container which is to be copied before it is.
fn push_uncopied<'a>(
    container: &'a RuntimeValue,
    copies: &HashMap<usize, Value>,
    stack: &mut Vec<&'a RuntimeValue>,
) {
    let mut push = |part: &'a RuntimeValue| {
        if address_of(part).is_some_and(|address| !copies.contains_key(&address)) {
            stack.push(part);
        }
    };
    match container {
        RuntimeValue::RuntimeArray(array) => array.objects().for_each(push),
        RuntimeValue::RuntimeRecord(record) => record.values().for_each(push),
        RuntimeValue::RuntimePickle(pickle) => push(&pickle.payload),
        RuntimeValue::RuntimeMessage(message) => {
            push(&message.args);
            push(&message.keywords);
        }
        _ => {}
    }
}

/// Copies a container whose own containers are all in `copies`.
fn copy_of_container(
    container: &RuntimeValue,
    copies: &HashMap<usize, Value>,
    stand_ins: &mut StandIns,
) -> Value {
    let mut copy = |part: &RuntimeValue| RuntimeValue::Data(copy_of(part, copies, stand_ins));
    let result = match container {
        RuntimeValue::RuntimeArray(array) => {
            let parts: Vec<RuntimeValue> = array.objects().map(copy).collect();
            Ok(array.with_objects(parts))
        }
        RuntimeValue::RuntimeRecord(record) => {
            let entries: BTreeMap<FlanStringAtom, RuntimeValue> =
                record.iter().map(|(k, v)| (k.clone(), copy(v))).collect();
            RuntimeValue::from_record_map(entries)
        }
        RuntimeValue::RuntimePickle(pickle) => {
            RuntimeValue::from_pickle(pickle.tag.clone(), copy(&pickle.payload))
        }
        RuntimeValue::RuntimeMessage(message) => RuntimeValue::from_message_containers(
            message.name.clone(),
            copy(&message.args),
            Some(copy(&message.keywords)),
        ),
        _ => unreachable!("only a container is copied"),
    };
    match result {
        Ok(RuntimeValue::Data(value)) => value,
        _ => unreachable!("a copy is of the same size, and all data"),
    }
}

/// Returns the copy of a value whose containers are all in `copies`.
fn copy_of(
    value: &RuntimeValue,
    copies: &HashMap<usize, Value>,
    stand_ins: &mut StandIns,
) -> Value {
    match (value, address_of(value)) {
        (RuntimeValue::Data(value), _) => value.clone(),
        (_, Some(address)) => copies[&address].clone(),
        (object, None) => stand_ins.add(object.class_name()),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use flan_data_model::Value;
    use flan_util::FlanStringAtom;

    use super::program_from_objects;
    use crate::runtime_array::RuntimeArrayBuilder;
    use crate::runtime_value::{BuiltinClass, ClassObject, RuntimeRecordObject, RuntimeValue};

    /// Makes a pickle for a node of the AST with one field.
    fn node(type_name: &str, field: &str, value: RuntimeValue) -> RuntimeValue {
        let fields = RuntimeRecordObject::new([(FlanStringAtom::from(field), value)].into());
        let tag = FlanStringAtom::from(format!("core.flan.ast.{type_name}@1"));
        RuntimeValue::from_pickle(tag, RuntimeValue::RuntimeRecord(Arc::new(fields)))
            .expect("a short tag")
    }

    /// Reads the AST of a program whose body is a literal, and returns the error.
    fn error_of_literal(value: RuntimeValue) -> String {
        let program = node("Program", "body", node("Literal", "value", value));
        program_from_objects(&program)
            .expect_err("an object is nowhere in an AST")
            .message
    }

    /// Makes an array of values, one of which is an object.
    fn array(values: Vec<RuntimeValue>) -> RuntimeValue {
        let mut builder = RuntimeArrayBuilder::new();
        for value in values {
            builder.push(value).expect("a short array");
        }
        builder.finish().expect("a short array")
    }

    fn class() -> RuntimeValue {
        RuntimeValue::Class(ClassObject::Class(BuiltinClass::Int))
    }

    #[test]
    fn copies_once_what_is_in_several_places() {
        let mut value = array(vec![RuntimeValue::Data(Value::int(1i64)), class()]);
        for _ in 0..100 {
            value = array(vec![value.clone(), value]);
        }
        assert_eq!(
            error_of_literal(value),
            format!(
                "At `body.value{}[1]`: A `Literal` cannot hold a value of class `\"metaclass Int\"`.",
                "[0]".repeat(100)
            )
        );
    }

    #[test]
    fn copies_a_deep_value() {
        let mut value = class();
        for _ in 0..100_000 {
            value = array(vec![value]);
        }
        let error = error_of_literal(value);
        assert!(
            error.ends_with("[0]`: A `Literal` cannot hold a value of class `\"metaclass Int\"`.")
        );
    }
}
