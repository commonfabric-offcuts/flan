//! The WASM Component Model build of `flan`. A stub, until the component
//! is implemented: the interface is in `wit/flan.wit`, and every function
//! reports "not yet implemented".

wit_bindgen::generate!({
    world: "flan",
    path: "wit",
});

use exports::flan::flan::inspector::{Format, Guest};

struct Component;

impl Guest for Component {
    fn reformat(_text: String, _format: Format) -> Result<String, String> {
        Err("Not yet implemented.".to_string())
    }

    fn evaluate(_text: String, _expr: String, _format: Format) -> Result<String, String> {
        Err("Not yet implemented.".to_string())
    }
}

export!(Component);
