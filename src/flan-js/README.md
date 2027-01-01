JavaScript implementation of `flan` / `fvi`
===========================================

This includes:

* an implementation of the `flan` library for parsing, stringifying, and
  accessing `FabricValue` values.
* an implementation of the CLI tools `flan` and `fvi`, as described in the
  manual (`docs/tools/flan.md` and `docs/tools/fvi.md`).

The implementation in this directory is pure JavaScript, using modest
dependencies available via `npm`. As a standalone tool and library, it is
built to be run using Node, though other standalone JS runtimes may also work.
The library is also built to be run in a browser environment. The CLI tools
are not: they are front ends for a POSIX terminal, and their features (the
tty handling, line input, the `terminal` object) are designed only for that.

## Layout

A set of packages under the umbrella name `@this`, one directory each; see the
"Packages" section of `docs/development/coding-guidelines/javascript.md` for
what a package contains and how packages import one another. In dependency
order, each depending only on those before it:

* `unicode/` (`@this/unicode`): what the implementation needs of Unicode, from
  data of its own, of the version which the release provides:
  `UnicodeProperties` (the properties of a character), `GraphemeCluster` (the
  division of a text into grapheme clusters), and `RgiEmoji` (the emoji
  recommended for general interchange).
* `text-syntax/` (`@this/text-syntax`): the basics of Flan's text syntax
  which the error classes need, with no dependency but `@this/unicode`:
  `IdentifierUtil` (the identifier syntax) and `StringEscapes` (a string's
  escapes).
* `error/` (`@this/error`): the error classes, `FlanError` and its
  subclasses `FlanSyntaxError` and `FlanRuntimeError` (the
  language-level errors, whose texts the manual specifies),
  `FlanArgError` (misuse of this library's API),
  `FlanInternalError` (a bug in this library), and `FlanAstError` (a value
  given as a Flan AST which is not one); `ProblemCatalog`, the catalog of the
  system's problems (each one's payload and the message it renders), and
  `ProblemDocs`, the description of each, from which the site makes the manual's
  catalog of runtime errors; `SpanText`, the text of where a span is, as error
  messages give it; and `StandardPayloadProblem`, what is wrong with the payload
  of a pickle under a standard pickle tag.
* `util/` (`@this/util`): general utilities with no `FabricValue` knowledge:
  `Base64Url`, `Hex`, `StringUtil`, `TagSyntax` (the interchange tag
  syntax, which FVAL1 and FVJ1 share), `TwosComplement`, `Utf8`, and
  `Utf8Decoder` (incremental strict UTF-8 decoding), with `Base64UrlProblem`
  and `Utf8Problem`, what is wrong with a malformed input; and `FormatLimits`,
  the limits this implementation sets on the interchange formats as it reads
  them.
* `text-width/` (`@this/text-width`): the display width of text, as a
  terminal lays it out: `TextWidth`, and `TextCell`, a grapheme cluster
  with its width.
* `sha256/` (`@this/sha256`): `Sha256`, which picks the best available
  implementation: the host's `node:crypto` under Node (private
  `NodeHasher`, the one library file that touches a Node module, which it
  asks the host for at run time rather than importing), chosen as it loads,
  and otherwise the pure-JS `@noble/hashes` (`NobleHasher`), the
  project's one external runtime dependency, imported on demand by
  `Sha256.init()` (which `Flan.init()` calls).
* `lexer/` (`@this/lexer`): lexing infrastructure with no knowledge of any
  grammar: `CharStream` (a bounded-lookahead character stream over a chunk
  source, with marks), `Token`, `BaseTokenizer`, `PunctuationSet` (a
  tokenizer's punctuation tokens), and `TextBuilder` (which builds a token's
  text from its pieces).
* `data-model/` (`@this/data-model`): the in-memory representation of values.
  `BaseFabricValue` is the abstract base of every value. Each class defines the
  manual's methods its type has as the model protocol,
  <code>&#95;model&#95;<i>name</i>()</code> (see "Value model" in the
  [implementation
  notes](../../docs/development/implementation-notes.md#value-model)). The
  implementation API is `typeName`, `equals()`, and each class's plain-named
  getters returning natural JS values. The fifteen datatypes are its concrete
  subclasses, `FabricArray` through `FabricUndefined`. Beside them are the
  identity-bearing objects: `FabricObject`, their base; `FabricIota`;
  `FabricFunction`; `FabricClass`, the class of classes, with `FabricUserClass`
  for a class a program defines and `FabricUserObject` for its instances;
  `IotaFactory`, the maker of a vat's `iota`s; and `SystemIotas`, those which
  are numbered outside a vat's sequence. The base also holds the registry of
  hash algorithms that `hash()` looks up by name; `registerHashAlgorithm()`
  fills it. `JsValueUtil` converts between plain JS values and Fabric values,
  for the implementation's JS code which hands data to Flan code and takes it
  back.
* `fval-syntax/` (`@this/fval-syntax`): `BaseParser` (recursive descent over
  tokens) and `BaseValueParser`, the abstract base of the value grammars: every
  value production, with the tag check (`_impl_checkTag()`) left to a subclass.
  The two grammars are `@this/codec-fval1`'s `Fval1Parser` (FVAL1) and
  `@this/flan-parse`'s private `LanguageValueParser` (Flan's literals). Private
  to the package: the tokenizers over the stream (`ValueTokenizer` for ordinary
  syntax, `HexTokenizer` for bytes content, `Base64UrlTokenizer` for a hash
  payload, `StringTokenizer` for the contents of a string literal,
  `WhitespaceTokenizer` for whitespace and comments).
* `output/` (`@this/output`): the format-neutral writing machinery:
  `IntfOutputSink`, which every writer lays a value out through, with
  `TextSink` (plain text) and `SpanSink` (`Span`s, each a `SpanKind` plus
  text) behind it, and `TextPassSink`, which passes plain text on as it is
  made, in batches that `TextBatcher` makes.
* `codec-fval1/` (`@this/codec-fval1`): FVAL1, the strict interchange syntax.
  `Fval1Parser` reads it (a `BaseValueParser` adding the document level and
  throwing a syntax error for any tag outside the tag syntax, quoted tags
  included); `Fval1Stringifier` writes the output forms (compact and simple
  indented, optionally prefixed) as text or as spans, and throws a runtime error
  for a value with a tag outside the tag syntax; `Fval1Writer` is its layout,
  exported for the debug writer, which gives it its own tag writing and depth,
  and an `IntfObjectWalk` of the objects it writes.
* `codec-debug/` (`@this/codec-debug`): the `debug` output form,
  `DebugStringifier`, which writes with `Fval1Writer`, sharing FVAL1's layout
  and differing only in writing every tag (quoting what the unquoted syntax
  cannot write), in writing objects, with labels, and in cutting a large value
  short.
* `codec-json/` (`@this/codec-json`): JSON and JSONC, `JsonParser` and
  `JsoncParser` (concrete subclasses of `BaseJsonParser`, which holds the
  shared grammar over `JsonReader` and the tokenizers) and `JsonStringifier`;
  `JsonNode` and `JsonEntry` are the read structure, and `JsonText` the
  shared escaping.
* `standard-pickles/` (`@this/standard-pickles`): `StandardPickleTag`,
  the one description of each of the two standard pickle tags
  (`KeyPair@1` and `Unavailable@1`), whose values are plain pickles but
  which FVJ1 gives forms of its own, with the payload each tag takes (each
  of its properties a `StandardPickleField`); and
  `StandardQuantUnit`, the one description of each of the four standard
  quant units (`epochNsec` and the rest), with its FVJ1 tag and the tag byte
  of its hash stream. `@this/codec-fvj1` and `@this/hash-fid1` use them, and
  nothing else does.
* `codec-fvj1/` (`@this/codec-fvj1`): the FVJ1 encoding, `Fvj1Parser` and
  `Fvj1Stringifier`, over `@this/codec-json`'s reader and a private decoder
  (`Fvj1Decoder`) of the format's reserved forms; and `Fvj1Guarantees`, this
  implementation's FVJ1 guarantees, as the manual's `fvj1.md` states them.
* `std-tty/` (`@this/std-tty`): tty rendering, as the manual's
  `formats/styled-output.md` specifies: `AnsiRenderer`, which lays spans out to
  a width and colors them with ANSI SGR sequences through a `Palette` of
  `Style`s (`Color`, each exactly one color written in its own form, plus bold
  or dim), and `AnsiPassSink`, the sink that renders the text as it is made.
  Also the default palettes, which `fvi` colors output with and `core:tty`
  serves as `defaultPalettes` (`DefaultPalette`), whose colors may be given per
  depth (`DepthColor`), and the judgment of a terminal's background as light or
  dark (`ColorLuma`).
* `std-print/` (`@this/std-print`): printing, the one path by which a value
  becomes printed text, for a data format's `write()` and for a host which
  writes values of its own. `PrintFormat` is how a value is printed, as a data
  format's `write()` options give it, with its format (a layout, a prefix, a
  width, and a style, a `PrintStyle`, which carries the whole palette to style
  by), and `PrintTextStyle` is the style `printStr()`'s options give text;
  `ValueFormatter` writes a value in a format given as data (a `PrintFormat`);
  `ValuePrinter` prints values in one such format, whole or as the text is made
  (as the format says), styled if the format has a style and laid out if it has
  a width; and `TextPrintSink` is a print sink for a vat's stream which writes
  text to a function, styled where the program's options ask (by a
  `ValuePrinter` for a value, and by `ValueFormatter` for a string with a
  `PrintTextStyle`).
* `std-core/` (`@this/std-core`): the runtime library's object classes,
  streams, the intrinsics object, and the run's inputs: `FabricIntrinsics`, the intrinsics
  object, whose methods the comparison, arithmetic, and bitwise operators,
  messages, and the computed pickle, array, and record literals call;
  `FabricOutputStream`, the output stream object, a place to print to (such
  as the standard output) which hands what a program prints to its print
  sink; `FabricInputStream`, the input stream object, a place to read
  bytes from (such as the standard input) through its byte source;
  `FabricFileSystem`, the file system object, which opens files as streams;
  `FabricBreaker`, the breaker a `block`, a `while`, or a function using
  `return` makes; `FabricTerminal`, the terminal object; `FabricTty`,
  `core:tty`'s built-in members; `FabricError` and `FabricErrors`, the
  class `Error` and `core:errors`; `FabricGuard` and `FabricGuards`, the
  class `Guard` and `core:guards`; `FabricVats` and `FabricVat`, `vats` and
  the vats it makes; `FabricLoader`, what gives a vat its code; and
  `FabricForwarder`, what stands in one vat for an object of another.
* `flan-ast/` (`@this/flan-ast`): Flan's parsed form, the AST, data which
  does nothing, each node a value (a pickle tagged
  <code>core.flan.ast.<i>ClassName</i>@1</code>). `Block` (whose `vars` are
  declarations, `const` and `let`, each a `VarDef`; whose `funcs` are function
  statements; whose statements are expressions and assignments, each a `VarSet`;
  and which may have a breaker), `VarRef`, `Literal`, `Call`, `Message`,
  `VoidWrangler`, `If`, `Loop`, `Function`, `Arg`, `OptionalGuard`,
  `VoidGuard`, `IsVoid`, `GuardCheck`, `Intrinsics`, `Try`, `Throw`, `Class`,
  `ClassVar`, `StaticRef`, `Super`, `SuperConstruct`, `Import`, `ModuleExport`,
  and `Program`, each with a `kind` and a static factory; the checks of a parsed
  tree (`ClassChecks`, `IgnoredResults`, `LoopBreaks`, `OwnDeclarationUses`,
  `PlainVoids`, `UnusedBindings`, and the like) and its analyses (`BreakPaths`, `TailBreaks`, `ClassRefs`,
  `Completion`, `TopLevelBlocks`); `Project`, a program's declaration of its
  project; `UniversalPrelude`, the names every program has without
  writing them; `ReservedWords`, the one list of Flan's reserved words, which
  the parser checks names against and by which `VarRef` writes a reference;
  `FreeVariables.of()` lists the names a program or expression refers to (and
  `occurrencesOf()` where each first appears), and
  `FlanAst.withoutSpans()` takes the spans out of a tree.
* `flan-parse/` (`@this/flan-parse`): `FlanParser` makes the AST from Flan text
  (`parseTopLevelProgram()`, `parseProgram()`, `parseEvalProgram()`, and
  `parseModule()`, each giving a `Program`; `parseExpression()`, `parseBlock()`,
  by the private `LanguageParser`); `VatMains` desugars a program a vat is made
  of into its init function. An expression's literals are read by the private
  `LanguageValueParser`, Flan's value grammar: FVAL1's, plus the broad tag forms
  (any quoted tag, and an unquoted tag with a prefix and no version).
* `std-builtins/` (`@this/std-builtins`): what a vat is made with, above the
  codecs and `@this/flan-parse`: `BuiltIns`, the table of the built-in
  objects, which makes those a host makes and those a vat makes;
  `CoreSources`, the `core:` import sources' built-in members;
  `FabricDataFormats`, the data formats (`core:dataFormats`), each an object
  of a subclass of `FabricDataFormat`; `FabricDebugger`, `debugger`, and
  `FabricDebuggerFormat`, its `format`; and
  `FabricImplementation`, `core:implementation`.
* `flan-exec/` (`@this/flan-exec`): Flan's evaluation, whose only way in is a
  vat. A `Vat` prepares an AST for evaluation in it (with the private
  `FlanRuntime`), translating it once into private internal objects which carry
  the behavior: `prepareTopLevelProgram()` makes a `PreparedTopLevelProgram` of
  a `Program` whose body is a top-level program's function, whose `run(env,
  onResult, item)` evaluates the statements in order and emits each expression's
  result to `onResult`; `prepareProgram()` (of a `Program` whose body is an
  expression) and `prepareExpression()` (of an expression) make a
  `PreparedExpression`, whose `evaluate(env)` returns a value, and throws if the
  expression produces none, and whose `evaluateElseNull(env)` returns `null`
  then, for a caller which accepts that. An `Environment` (private) holds the
  bindings. An `ImportSources` is an import resolution, what each source a
  program imports from resolves to (with the intrinsics, and the host's file
  opener), depending on no vat; `StandardImports.of()` makes the standard one
  from a host's facilities, which `fvi` and `flan` both use, among them a
  `VatMaker`, the host's facility for making vats. A `Vat` is handed only that,
  with the host's grant. It makes its own grant, by adding what takes identities
  from its sequence (`fileSystem` around the file opener, and `vats`). It also
  makes its own intrinsics, and evaluates for itself the sources written in Flan
  (the `core:` ones, and, in a vat of system Flan, made of
  `ImportSources.SYSTEM`, the `sys:` ones). It has the vat's `IotaFactory` and
  its global environment, which binds no names. A program evaluates in
  environments made from `vat.globalEnvironment`. `new Vat(StandardImports.of({
  stdout, stderr }))` gives the vat's streams their print sinks, where what a
  program prints goes (`@this/std-print`'s `TextPrintSink` is one over a
  function that takes text, which styles a printed value when the program's
  options ask for it); a stream given none is not in its grant. `ProgramModules`
  runs a program in a vat with modules of its own. It uses `@this/flan-parse` to
  parse the system Flan modules and a program's own, and to desugar a program a
  vat is made of (`VatMains`).
* `flan-system/` (`@this/flan-system`): system Flan, the Flan source which is
  part of the implementation (`src/flan-system/`, beside this tree, the same
  for every implementation). `SystemFlan` reads an internal module, a
  `sys:` source, through a vat of system Flan of its own with no
  capabilities, and calls its functions with plain JS values in and out;
  and runs a system program, in a vat of system Flan of its own, with the
  grant the host gives it. The programs' text is not in the package's
  source: `scripts/dev-build` embeds it in the built package
  (`generated/programs.js`), and the modules' in `@this/flan-exec`.
* `hash-fid1/` (`@this/hash-fid1`): `Fid1`, the `fid1` hash algorithm (the
  byte stream the manual's hashing page specifies, digested with `Sha256`),
  over a private `ByteSink`; and `Fid1Stream`, that stream with a prefix and
  an encoding of identity, for an algorithm built on it. Nothing registers it on import; `Flan.init()`
  does.
* `hash-flan/` (`@this/hash-flan`): `FlanHash`, the `flan` hash algorithm, which
  hashes identity-bearing objects too: SHA-256 over `flan:` and then the
  stream `@this/hash-fid1`'s `Fid1Stream` makes, the `fid1` stream with an
  encoding of identity. Nothing registers it on import; `Flan.init()`
  does.
* `hash-sha256/` (`@this/hash-sha256`): `HashSha256`, the `sha256` hash
  algorithm (the raw `Sha256` digest of a `blob` value, throwing a runtime
  error for any other type). Nothing registers it on import; `Flan.init()`
  does.
* `flan/` (`@this/flan`): the library's public API, which its `README.md`
  lists: `Flan`, whose `init()` a program calls once, and whose promise it
  awaits, before hashing (it registers the hash algorithms, `Fid1`,
  `FlanHash`, and `HashSha256` by default, or the list it is given, and makes
  sure `Sha256` has its implementation), and, re-exported by name, the
  classes of the packages above which a host uses. What else those packages
  export is the implementation's own, which its packages import from one
  another directly, never through this one (only `Flan` is taken from it).
  This is what a library distribution ships.
* `cli-common/` (`@this/cli-common`): what the command-line tools share. The
  `--tty` option (`TtyOptions`, over the system Flan modules `ttyOptions` and
  `ttyPolicy`), and the settings a program's `stdout` and `stderr` are printed
  with (`StreamStyles`). Also usage and located errors
  and option files (`CliTool`), the end of a run with a status (`Exit`), the
  command-line prelude (`CommandLinePrelude`), what the tools check of a
  program before running it (`ProgramChecks`) and grant it beyond its
  streams (`HostGrants`), reading text (`TextInput`), the locations of spans
  (`SpanLocations`), output batching (`OutputBuffer`), and the terminal
  background query's replies (`TerminalReply`, `ColorMode`).
  Runtime-neutral.
* `session-editor/` (`@this/session-editor`): the editor of an interactive
  `flan` session's entries: the keys a terminal sends (`KeyReader`), and the
  entry which they edit and how it is drawn (`EntryEditor`). Runtime-neutral.
* `cli-node/` (`@this/cli-node`): the Node side of the tools, `NodeIo` and
  `TerminalQuery`, which only the tools' `bin/` entries use. The one
  Node-only package; the browser test run leaves out its tests.
* `fvi/` (`@this/fvi`): the CLI, `Fvi`, run by `bin/fvi.js`, whose Node side is
  `@this/cli-node`'s `NodeIo`. The tool itself is written in Flan, as the system
  program `fviMain`, and this package is its host: the private `FviHost` gives
  the program what it is granted, and runs it, and `RunOutput` has the rules for
  what is written to stdout, stderr, and the result file.
* `flan-cmd/` (`@this/flan-cmd`): the `flan` CLI, `FlanCmd`, run by
  `bin/flan.js`, which runs a Flan program once with its arguments (or checks
  it, `--check`, or writes its AST, `--debug-ast`), or with no program, runs an
  interactive session (`FlanRepl`).

Each package's `test/` holds its unit tests,
<code><i>Subject</i>.test.js</code>, Jest-style; `flan/test/` holds the
conformance tests, which exercise the whole API. They run under Node (with Jest)
and in Chromium (bundled, with a Jest-compatible harness); see
`src/tester/README.md`. A package may also have a `bench/`, its benchmarks,
<code><i>Subject</i>.bench.js</code>, which `scripts/dev-bench` runs (see
`src/tester/README.md` again).

Nothing is built or installed in this directory. `scripts/dev-build` assembles
the packages under `out/flan-js/node_modules/@this/` and generates the runners
`out/flan-js/bin/flan.js` and `out/flan-js/bin/fvi.js`; `scripts/dev-test` runs
the tests from there. See `docs/development/building.md`.
