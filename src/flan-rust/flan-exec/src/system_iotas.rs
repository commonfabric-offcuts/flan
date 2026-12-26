//! The numbers of the `iota`s which are outside every vat's sequence: those of
//! the system's own things, each of which has a unique name, and a number below
//! `0` which follows from the place of that name in the order of them all, up to
//! `-1` (see the manual's page on `iota`, "Sequence numbers").
//!
//! The names are listed here, those of things which this implementation does not
//! support yet included, so that the numbers of the others are right.

/// The names of the built-in classes, which `core:base` exports, in order. The
/// unique name of each is `core:base.<name>`, and its metaclass's is that and
/// then `.class`, so these are the first of the unique names, two for each.
pub(crate) const CLASS_NAMES: &[&str] = &[
    "Any",
    "Array",
    "Blob",
    "Boolean",
    "Breaker",
    "Char",
    "Class",
    "DataFormat",
    "DebugFormat",
    "Debugger",
    "DebuggerFormat",
    "Error",
    "FileSystem",
    "FlanCodeFormat",
    "Float",
    "FormatReader",
    "Forwarder",
    "Function",
    "Guard",
    "Hash",
    "InputStream",
    "Int",
    "Intrinsics",
    "Iota",
    "Message",
    "Null",
    "Object",
    "OutputStream",
    "Pickle",
    "Quant",
    "Record",
    "RewindableInputStream",
    "StreamMark",
    "String",
    "StringFormat",
    "Symbol",
    "Terminal",
    "Undefined",
    "Value",
    "ValueFormat",
    "Vat",
    "Vats",
];

/// The unique names which come after the classes', in order: what the other
/// `core:` sources export, and what the vat of a top-level program has for
/// running it.
pub(crate) const OTHER_NAMES: &[&str] = &[
    "core:dataFormats.debug",
    "core:dataFormats.flanCode",
    "core:dataFormats.fval1",
    "core:dataFormats.fvj1",
    "core:dataFormats.json",
    "core:dataFormats.jsonc",
    "core:dataFormats.string",
    "core:errors.locationOf",
    "core:errors.messageOf",
    "core:guards.arrayOf",
    "core:guards.exact",
    "core:guards.from",
    "core:guards.oneOf",
    "core:guards.union",
    "core:intrinsics.intrinsics",
    "core:options.parse",
    "core:tty.modeOf",
    "core:tty.overlayPalette",
    "core:tty.resolvePalette",
    "vat emit",
    "vat face",
    "vat face.class",
    "vat face.class.class",
];

/// The number of an `iota` which no program can reach, such as that of a breaker
/// which a program only breaks to. It means nothing.
pub(crate) const INTERNAL_ID: i64 = i64::MIN;

/// Returns the number of a built-in class, given its name.
pub(crate) fn class_id(name: &str) -> i64 {
    let at = CLASS_NAMES
        .binary_search(&name)
        .expect("every built-in class is listed");

    from_end(at * 2)
}

/// Returns the number of a built-in class's metaclass, given the class's name.
pub(crate) fn metaclass_id(name: &str) -> i64 {
    class_id(name) + 1
}

/// Returns the number of anything else which has a unique name, given that name.
pub(crate) fn id_of(unique_name: &str) -> i64 {
    try_id_of(unique_name).expect("every unique name is listed")
}

/// Returns the number of a unique name if it is listed, or `None` if it is
/// not (such as a `sys:` module's or test module's export, which gets
/// [`INTERNAL_ID`]).
pub(crate) fn try_id_of(unique_name: &str) -> Option<i64> {
    let at = OTHER_NAMES.binary_search(&unique_name).ok()?;
    Some(from_end(CLASS_NAMES.len() * 2 + at))
}

/// Returns the number of the unique name at a place in the order of them all.
fn from_end(at: usize) -> i64 {
    let count = CLASS_NAMES.len() * 2 + OTHER_NAMES.len();

    at as i64 - count as i64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime_value::BuiltinClass;

    #[test]
    fn the_names_are_in_order_and_each_once() {
        assert!(CLASS_NAMES.windows(2).all(|w| w[0] < w[1]));
        assert!(OTHER_NAMES.windows(2).all(|w| w[0] < w[1]));
        assert!(OTHER_NAMES[0] > "core:base.~");
    }

    #[test]
    fn every_built_in_class_is_listed() {
        let mut names: Vec<_> = BuiltinClass::ALL.iter().map(|c| c.name()).collect();
        names.sort_unstable();
        assert_eq!(names, CLASS_NAMES);
    }

    #[test]
    fn numbers_go_up_to_minus_one() {
        assert_eq!(class_id("Any"), -107);
        assert_eq!(metaclass_id("Any"), -106);
        assert_eq!(metaclass_id("Vats"), -24);
        assert_eq!(id_of("core:dataFormats.debug"), -23);
        assert_eq!(id_of("vat face.class.class"), -1);
    }
}
