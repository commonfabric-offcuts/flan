Sub-namespaces of `core:`
=========================

`core:` holds only namespaces today (`base`, `dataFormats`, `errors`,
`implementation`, `intrinsics`, `options`, `tty`), and `core:base` holds every
base and core class (see [import sources](../manual/runtime/imports.md)). As
`core:base` grows, it may be split into sub-namespaces, such as an `io`
namespace for the stream classes.

Decided so far: `core:` may be split up later; the design waits until
`core:base` has grown enough to want it.

Open: the grouping, and how the names are written in imports.
