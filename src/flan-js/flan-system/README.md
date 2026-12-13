@this/flan-system
=================

The JavaScript implementation's loading of system Flan: the Flan source which
is part of the implementation, the same for every implementation, kept in
`src/flan-system/` beside `flan-js` (whose `README.md` gives the module
format). `SystemFlan` loads a module the first time it is asked for (parsed,
checked to name nothing but the intrinsics and what it imports from the
`core:` sources, the only ones it may import from, and evaluated in the
system modules' own vat, which has no capabilities) and calls its functions
from JavaScript, with plain JS values in and out. It also runs the system
programs (`src/flan-system/programs/`), each in a vat of its own, made with
`VatMaker` as `vats.make` makes one, initialized with the grant the host
gives it, and run by its face's `run()`.

The modules' and programs' text is not in this directory: `scripts/dev-build`
embeds it in the built package, as `generated/sources.js` and
`generated/programs.js` (imported as `#generated/sources` and
`#generated/programs`), so that every build carries them and none reads a
file to get one. See "System Flan" in
`docs/development/implementation-notes.md`.

This is the interim loading of system Flan; `import` (the backlog's BL-102)
is to bind the same modules' exports for programs.
