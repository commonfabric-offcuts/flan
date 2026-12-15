@this/flan-system
=================

The JavaScript implementation's loading of system Flan: the Flan source which
is part of the implementation, the same for every implementation, kept in
`src/flan-system/` beside `flan-js` (whose `README.md` gives the module
format). `SystemFlan` reads an internal module, the `sys:` source of its
name, through a vat of system Flan of its own, which has no capabilities
(`@this/flan-exec` serves the source, evaluating the module in the vat the
first time it is asked for), and calls its functions from JavaScript, with
plain JS values in and out. It also runs the system programs
(`src/flan-system/programs/`), each in a vat of system Flan of its own, made
with `VatMaker.SYSTEM` as `vats.make` makes one, initialized with the grant
the host gives it, and run by its face's `run()`.

The programs' text is not in this directory: `scripts/dev-build` embeds it
in the built package, as `generated/programs.js` (imported as
`#generated/programs`), so that every build carries them and none reads a
file to get one; the modules' text it embeds in `@this/flan-exec`, which
serves them. See "System Flan" in
`docs/development/implementation-notes.md`.

This is how JavaScript reaches system Flan; a system program reaches the same
modules' exports with `import`, as the `sys:` sources.
