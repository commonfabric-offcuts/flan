Tester
======

Test tooling for the JavaScript trees. Nothing in here is part of the product;
`scripts/dev-build` copies it to `out/tester/` (where
`scripts/dev-install-deps` installs its dependencies, at the versions
`package-lock.json` pins), and `scripts/dev-test` drives it.

* `jest.config.mjs`: configuration for the Node run, which uses Jest proper.
  The tree under test is passed as `--rootDir`; tests are found under
  `node_modules/@this/*/test/` (a product tree) and `test/` (this tooling).
* `browser/`: the Chromium run. `build-bundle.js` uses `esbuild` to bundle a
  tree's tests (a product tree's, inside its assembled packages under
  `node_modules/@this/*/test/`; this tooling's own, in `test/`) together with
  `shim.js`, a small Jest-compatible
  harness (`describe`, `test`, hooks, `test.each`) whose `expect` is
  `@vitest/expect`, and whose `test.each` tables and names are
  `EachNames.js`'s (apart from the shim, so tested under Node).
  `run.js` loads the bundle in headless Chromium via
  Playwright and reports.
* `conformance/`: the conformance suite tooling, over the cases in the
  top-level `conformance/` directory.
  * `CaseFile.js`: parser for the cases, runtime-neutral. The one parser of that
    format; every consumer below goes through it. A `values` section is decoded
    through a function the caller supplies (`ValuesDecoder.js` makes one over
    the library). It also takes the other files of a case directory, and
    `parseAll()` and `parseEach()` group a whole suite's files into cases. A
    parsed case holds its files, of both kinds, as `NamedFile`s, and its
    commands as `CommandSection`s.
  * `HostNeeds.js`: the names of what a command may need of its host.
  * `CommandLine.js`: the partial command recognizer for the in-process run,
    reading the one shape of command line that `conformance/README.md`
    documents for it.
  * `InProcessRun.js`: the runner of a recognized command for the in-process
    run, through the library's `Fvi.run()` with a case's files as its inputs,
    built over the library the caller has.
  * `CaseWriter.js`: writer of the text of case files, for the tools that
    generate them. `GeneratedArea.js` puts those cases on disk, and removes them
    before they are made again (Node).
  * `CaseUpdater.js`: rewrites a case file's expectations from the outcomes
    `run-cli.js --update` observes. `Inexpressible.js` is the error it throws
    and catches for an outcome that cannot be written as an expectation.
  * `tidy-cases.js`: moves files between sections of the case files and files
    beside them, by the placement rule in `conformance/README.md`, and makes
    each case a directory or a single file to match.
    `scripts/dev-tidy-conformance` wraps it. `CaseTidier.js` plans the moves,
    with no file access, and checks that a case stays equivalent; a
    `TidyPlan.js` instance is its plan for one case; and `TidyWriter.js`
    carries one out on disk.
  * `loadFiles.js`: reads every file under the conformance directory from
    disk (Node), for `CaseFile.parseAll()` to tell the cases' files from the
    others. One which is not a regular file of valid UTF-8 has `null` as its
    text, which the parser reports.
  * `list-case-files.js`: lists the paths of the case files, for a tool that
    is not in JavaScript (the editor tooling's checks).
  * `SyntaxInputs.js`: finds the cases' files that hold text in one syntax
    (Flan or FVAL1), and which of those must parse, as the cases' commands
    tell, each as a `SyntaxInput`. `write-syntax-inputs.js` writes those out,
    for the checks of the editor tooling's grammars.
  * `generate-files.js`: writes those files into a module,
    `conformance/generated/files.js` (build output; `scripts/dev-build` makes
    it), so that unit tests can get at them in the browser.
  * `run-cli.js`: the implementation-agnostic runner, which runs each case's
    command line through a real shell with any `fvi` as the implementation
    under test, per the harness contract in `conformance/README.md`.
    `scripts/dev-conformance` wraps it.
  * `CaseSelector.js`: the list of cases to run which `run-cli.js` takes
    (`--only-file`).
  * `RunProgress.js`: the progress lines a run writes as it goes, one every
    ten case files done.
  * `ShellHarness.js`: the shell side of that harness contract (the `fvi`,
    `quote`, and `session` wrappers, the environment, `bash -c`), shared by
    `run-cli.js` and `lint/check-examples.js`.
  * `session.py`: the `session` command of that contract, which runs a command
    in a pseudo-terminal, types at it, and writes what the terminal shows.
  * `import-fvj1-fixture.js`: converts the Common Fabric
    [`labs`](https://github.com/commonfabric/labs) project's FVJ1 conformance
    fixture into case files for the `labs/fvj1Fixture` area; its header and
    `conformance/README.md` state how the fixture's probes translate and what it
    skips, including its ahead-of-spec allowance (the `refused` entries that
    `fvi` deliberately reads without an error, because it implements a rule
    before the `labs` specification does, each reported as `AHEAD-OF-SPEC`; one
    that stops diverging is a finding). A fragment probe is checked by writing
    the accessed node as FVJ1 and comparing texts, which is why the FVJ1 unit
    tests pin each type's canonical text apart from the fixture.
  * `import-hash-fixture.js`: converts the `labs` project's hash conformance
    fixture into case files for the `labs/hashFixture` area, each
    expecting the entry's `fid1` hash; its header and `conformance/README.md`
    state what it skips. The unit test `flan/test/hashFixture.test.js`
    checks the byte stream of every entry in-process.
  * `LabsFixtures.js`: the two `labs` fixtures (names, paths within `labs`,
    where their copies live), and the parsing and shape check of a copy and
    of the provenance file, shared by the converters, the sync, and the
    unit tests (it has no filesystem access, for the browser's sake).
  * `sync-labs-fixtures.js`: the import itself: copies both fixtures from a
    committed state of the `labs` checkout, writes the provenance file, and
    regenerates both generated areas through the converters.
    `scripts/dev-sync-labs-fixtures` wraps it.
* `build/make-tree-manifest.js`: writes the top-level `package.json` of a built
  `npm` tree, collecting the dependencies of its sources: the external
  dependencies of a directory of packages, and all of those of a
  `package.json` (as the typechecker's tree has its own, the library's, and
  this tooling's). A dependency declared with two different ranges is an
  error. `scripts/lib/dev-common.sh` runs it, so that
  `scripts/dev-install-deps` installs against exactly the manifest that
  `scripts/dev-build` and `scripts/dev-typecheck` then check the install
  against.
* `build/check-lockfile.js`: checks that a checked-in lockfile was made from
  its tree's manifest (the same ranges, exactly); `scripts/dev-install-deps`
  runs it before each install. See "Dependency versions" in
  `docs/development/building.md`.
* `build/build-sea.js`: builds the standalone `fvi` and `flan` binaries (each a
  Node single-executable application) from the built tree; `scripts/dev-build
  --sea` runs it.
* `build/SeaNodeRelease.js`: the version of Node that the standalone binaries
  are built with and hold, and the SHA-256 of its official archive for each
  supported platform.
* `build/sea-node.js`: finds the `node` that `build-sea.js` builds with, and
  (with `--fetch`, from `scripts/dev-install-deps` only) downloads that
  official Node build and checks it against the checksum in
  `SeaNodeRelease.js`. Its `--check` reaches nothing, for the build's
  prerequisite check.
* `build/TreeSitterCliRelease.js`: the version of the Tree-sitter CLI that
  the editor tooling runs (the one `src/editors/package-lock.json` pins), and
  the SHA-256 of its release asset for each supported platform.
* `build/tree-sitter-cli.js`: with `--fetch`, from `scripts/dev-install-deps`
  only, downloads the Tree-sitter CLI binary of the installed
  `tree-sitter-cli` package's version and checks it against the checksum in
  `TreeSitterCliRelease.js`; with `--digests`, gets the checksums of another
  version, for changing it.
* `build/WasmToolsRelease.js`: the versions of `wasm-tools` and `wasmtime` that
  CI runs, and the SHA-256 of the archive of each for each kind of runner.
* `build/wasm-tools.js`: with `--fetch`, from `.github/actions/setup` only,
  downloads one of those tools and checks it against the checksum in
  `WasmToolsRelease.js`; with `--digests`, gets the checksums of another version,
  for changing it.
* `lint/check-deps.js`: checks a product tree's package structure: every
  import resolves; no circular dependencies; another package is imported only
  by its entry point; an entry point re-exports only its own `export/` files
  or other entry points, by name (never `export *`); each `package.json`
  declares exactly the `@this/*` packages its runtime files import. It also
  checks that every file's `import` statements come first and fall into the
  sections the coding guidelines define (Node builtins, external, project
  packages, intra-package), separated by single blank lines, with one after
  the last; with `--sections` it runs only that check, which
  `scripts/dev-lint` does over this tooling and the lint configuration.
  `scripts/dev-lint` runs it.
* `lint/package-graph.js`: writes the package dependency diagram's source,
  `docs/development/packages.dot`, from the package manifests, transitively
  reduced (`PackageGraph.js`, runtime-neutral); with `--check`, which
  `scripts/dev-lint` runs, it reports whether the committed file is current.
* `unicode/`: what reads Unicode's data files, in `src/vendor/unicode/`.
  * `UnicodeDataDir.js`: loads the directory, and checks that its files are the
    listed ones, all of the version which its `README.md` states (Node).
  * `UnicodeDataFile.js`: reads the text of one of the files. Runtime-neutral.
  * `PropertyTable.js`: the properties of every code point, in the compact form
    in which the library carries them. Runtime-neutral.
* `build/generate-unicode.js`: writes the library's Unicode data, and Unicode's
  test of grapheme clusters for the unit tests, as modules in the built trees;
  `scripts/dev-build` runs it.
* `lint/check-unicode-data.js`: makes the check which `UnicodeDataDir.js`
  (above) has; `scripts/dev-lint` runs it.
* The documentation checks in `lint/`, which `scripts/dev-lint --docs` runs
  (`docs/development/building.md`, "Linting", states what each checks):
  * `check-reference.js`: the reference can be made from the doc comments of the
    system Flan modules and skeletons, and each skeleton declares what is built
    in (see `reference/` below, whose reading makes the checks).
  * `check-docs.js`: wherever the manual states something which each
    implementation has in its source too, the two are the same: the two default
    palettes in `src/flan-system/core/tty.flan` must be verbatim those of
    `DefaultPalette.js` and `palette.rs`, and the table in
    `docs/flan/grammar.md` must have the reserved words of `ReservedWords.js`
    and of `flan-util`'s `identifier.rs`; and the version of Unicode which the manual
    states must be that of the data in `src/vendor/unicode/`.
  * `check-changelog.js`: `CHANGELOG.md` has a section for released
    versions only, none for unreleased changes.
  * `check-links.js`: every relative link in the Markdown files, and in those
    doc comments, resolves, anchors included.
  * `check-doc-paths.js`: every path of a doc which a file names in plain text,
    as a comment does, exists. `DocPathMention.js` finds them.
  * `check-examples.js`: runs the command examples in the Markdown files, and in
    those doc comments, against an `fvi` and a `flan`, through `ShellHarness`,
    and compares what they show; and checks that the `fvi` takes each example
    file under `docs/` (a `.fval` value, a `.flan` program).
  * `run-session.py`: runs one interactive session for `check-examples.js`, in
    a pseudo-terminal, and writes its transcript. It is in Python for the
    reason given under "Python" in `docs/development/building.md`.
  * `HeadingAnchors.js`: the anchors which GitHub makes from a page's headings,
    by the rules of `github-slugger`. Runtime-neutral.
  * `MarkdownDoc.js`: a Markdown file read as far as those checks need: its
    fenced blocks (`FencedBlock`), the links in its prose (`MarkdownLink`),
    and its headings, with their anchors (`MarkdownHeading`). Runtime-neutral.
  * `CommandExampleBlock.js`: the example blocks of a `MarkdownDoc`, and the
    skip marker; `CommandExample.js`: one example in a block, its command and
    expected output. Runtime-neutral.
  * `DocFiles.js`: loads the project's Markdown files, and finds the
    example files under `docs/` (Node).
* `reference/`: the model of the reference, and its reading from the doc
  comments of the system Flan modules and skeletons. The site's pages of the
  reference are made from it (see `site/`), and the documentation checks use it:
  the reading checks the docs and the skeletons, and the links and the examples
  in the docs are checked at their places in their files. All of it is
  runtime-neutral, except for what touches files:
  * Reading: `ProjectReader.js` (Node) finds the modules, the skeletons, and what
    is built in. `NamespaceReader.js` reads a source's module, its skeleton, or
    both, and the skeletons of its classes, into the model, and checks that each
    member is in one of them. `ModuleReader.js` reads the AST of one file, and
    checks that none of its docs is missing (`ReferenceProblems.js` is the error
    which these two readers throw for a failed check). `GuardTypes.js` works out
    the type which a guard stands for, and `ModuleText.js` has the text of a
    node. `SkeletonChecker.js` checks a skeleton's form, and what it declares
    against what is built in, with `ConstChecker.js` for a constant, over
    `GuardValues.js` (the guards as values, to ask what they accept) and
    `RecordFields.js` (the fields of a record which a doc lists);
    `ClassSkeletonChecker.js` for a class; and `SkeletonUtil.js` for what they
    share. `BuiltInClasses.js` reads the facts of the built-in classes from the
    library, each a `BuiltInClass.js`.
  * The model: `ReferenceNamespace.js`, which has the module's exports, each a
    `ReferenceFunction.js` (with its `ReferenceArg.js`s) or a
    `ReferenceConst.js`, and the source's classes, each a `ReferenceClass.js`.
    The model has nothing about the layout. These work from it: `NameOrder.js`
    (the order of names), `SignatureText.js` (the text of a signature),
    `MethodName.js` (how a method's name is written), `PageOutline.js` (the
    sections and the entries of a page, with their anchors), `DocText.js` (a
    doc's description and its examples), and `DocCommentFile.js` (the docs, each
    as Markdown at its place in its `.flan` file).

  The unit tests of the reading are in the library tree: `ModuleReader.test.js`,
  `SkeletonChecker.test.js`, `ConstChecker.test.js`,
  `ClassSkeletonChecker.test.js`, and `NamespaceReader.test.js` in
  `flan-parse/test/`, since they need the parser, and `BuiltInClasses.test.js`
  in `flan-exec/test/`, since it needs the classes.
* `typecheck/filter-diagnostics.js`: filters the TypeScript compiler's output
  for `scripts/dev-typecheck`, suppressing (and ratcheting the count of) the
  diagnostic categories whose only fix would be an inline annotation; its
  header states the policy.
* `docs/`: `render-ansi-png.js`, which renders ANSI-colored text as a PNG, by
  the HTML which `site/AnsiText.js` makes of it; `scripts/dev-render-png` wraps
  it for hand use. And `render-dot-svg.js`, which renders a DOT file as SVG with
  Graphviz compiled to WASM (`@viz-js/viz`); `scripts/dev-render-graph` uses it
  for the package dependency diagram.
* `site/`: builds the manual and the reference as a static HTML site, which
  `scripts/dev-build-site` runs (see "Building the manual as a site" in
  `docs/development/building.md`). `build-site.js` (Node) is the command. It
  works in two steps, with a document tree between them. All of it is
  runtime-neutral, except for what runs a program or touches files:
  * The tree: a `SiteDoc.js` is a page, with its place on the site and what it
    is made from, and its content is a tree of `DocNode.js`s. The header of
    `DocNode.js` lists the types of node. A block of code is made of
    `CodePart.js`s, which distinguish what a person types from what a command
    writes.
  * Reading Markdown: `MarkdownReader.js` reads a `MarkdownDoc`, all of a file or
    a part of one, into nodes. It is the only part which has to do with Markdown,
    and the only one which uses the Markdown library.
  * Laying out the reference: `ReferencePages.js` makes the pages of the
    namespaces and the index from the model of `reference/`, as `ProjectReader`
    reads it, and `ReferenceClassPage.js` that of a class, with
    `ReferenceEntry.js` for the entries of both and `DocSections.js` for the
    sections of their docs, by the pages' `PageOutline`s, and over
    `NodeUtil.js`, which makes nodes. The prose of the doc comments is
    Markdown: `DocCommentReader.js` reads it, each into a `DocComment.js`, which
    has the parts of one (its first sentence, a record's fields, and its
    examples).
    * The catalog of runtime errors: `ErrorCatalog.js` makes the entries of the
      manual's catalog from the library's `ProblemCatalog` and `ProblemDocs`, as
      Markdown, and puts them in the text of their page,
      `docs/flan/errors.md`, in place of the paragraph which links to
      them on the site. `ErrorCatalogReader.js` (Node) loads the two from the
      built JS tree. The docs lint checks the entries' links and examples by it.
  * The style demos: `StyleDemo.js` (Node) runs the built `fvi`, in each default
    palette, on each demo which a page has as a paragraph with nothing but a
    link, and `AnsiText.js` makes HTML of the colored text it writes, with
    `SgrState.js` (the style which SGR sequences set) and `XtermColors.js` (the
    xterm color table). `docs/render-ansi-png.js` uses `AnsiText.js` too.
  * Rendering: `HtmlRenderer.js` renders nodes, and `PageLayout.js` a whole
    page. `SitePaths.js` finds where a link leads, on the site or on GitHub,
    over `RelativeLink.js`, and `SiteNav.js` makes the navigation and the order
    of the pages, of `NavNode.js`s, from the list in `docs/README.md`.
    `Highlighter.js` (Node) runs the Tree-sitter CLI, whose output
    `HighlightedCode.js` holds, and `TypeNotation.js` is how the Flan grammar
    highlights a signature or a type. `HtmlUtil.js` is what they share, and
    `style.css` the style sheet.

  `SiteChecker.js` then checks the links of the built pages.
* `bench/`: the generic benchmark plumbing; the cases themselves live in
  each package's `bench/` (<code><i>Subject</i>.bench.js</code>, exporting
  `CASES`). `documents.js` generates the documents they are timed over (a
  record-heavy array, an array of numbers, an array of long strings, a stream of
  small values, a record-heavy array with tags for keys, and an array of records
  rich in hashes, `blob`s, and integers, which JSON cannot carry) as plain JS
  data from a fixed seed, with `HashData.js` for a hash, importing nothing
  else, so that another implementation's benchmark can time the same ones;
  `run.js` finds every package's cases in a built tree (writing cases, and
  reading cases, which read back text written once), times them over the
  documents, and reports megabytes and values per second; and it times call
  cases, micro-benchmarks of a single function over their own inputs, in
  nanoseconds per call; and it measures memory cases, reads whose heap
  growth it reports at its peak and, for a case with `retained` set, as what
  the read retains after a forced collection.
  `scripts/dev-bench` wraps it.
  `run-cli.js` is the CLI bench (Node), which runs the built `fvi`
  executables as child processes over generated input files, through files,
  pipes, and `/dev/null`, and reports throughput, peak memory, and the delay
  of each result when input arrives slowly; `scripts/dev-bench --cli` wraps
  it. Its logic with branches is in runtime-neutral classes:
  `CliBenchCase.js` (the cases, their names, and their command lines),
  `TimeReport.js` (the peak memory in `/usr/bin/time`'s report),
  `SampleSummary.js` (median and spread), and `LineArrivals.js` (when each
  line of output arrived).
  `run-fvi-memory.js` (Node) runs `fvi` in-process over an input file and
  reports its memory at the boundaries of the run's phases.
  `run-ab.js` compares two built trees by running `run.js` over each,
  alternately, for several rounds, and reporting each case's median and
  spread on each side; <code>scripts/dev-bench --baseline=<i>tree-dir</i></code>
  wraps it. Its runtime-neutral parts are `BenchFigure.js` (a figure parsed from
  a line of `run.js`'s output) and `FigureComparison.js` (the measurements of
  two sides, case by case, summarized and formatted as a table, with the
  ratio and a verdict).
  `compare-labs.js` compares `fid1` hashing with the Common Fabric `labs`
  project's: it checks that both sides give identical digests of every value,
  then times them alternately and reports one table through
  `FigureComparison`; `scripts/dev-bench --labs` wraps it. Its sides are
  `compare-labs-node.js` (flan, over a built tree) and
  `compare-labs-deno.js` (`labs`, under Deno, importing `labs` modules by
  path from a checkout); the runtime-neutral parts both import are
  `HashCompareCase.js` (the cases, as plain data from one seeded source) and
  `HashCompareSide.js` (the hashing, the timing, and the digest
  comparison).
* `diff/`: the comparison of two builds' behavior, of `fvi` or `flan`, over a
  corpus (`docs/development/building.md`, "Comparing two builds' behavior",
  states what it does); `scripts/dev-diff` wraps `run-diff.js`, which runs
  `DiffTool.js` (Node), the program: it loads the builds, the corpus, and the
  rule files, and prints the report. The rest is runtime-neutral, except where
  noted:
  * The builds: `BaseBuild.js`, with `InProcessBuild.js` (a built tree's
    `Fvi.run()` or `FlanCmd.run()`, in process) and `ExecutableBuild.js` (an
    executable, as a process; Node); `Invocation.js` is what a run is given, and
    `RunOutcome.js` what it produced.
  * The corpus: `CorpusItem.js` (a value's text and the format it is read in, or
    a Flan program), `Corpus.js` (the items, deduplicated, by source),
    `SuiteCorpus.js` (the items of a conformance suite's case files), and the
    generators, `BaseGenerator.js` and a subclass per kind (`IntGenerator.js`
    and the rest), listed in `Generators.js`, with `GeneratorRandom.js` (the
    seeded source, over `bench/documents.js`'s) and `TextForm.js` (hex and
    base64 digits). Those which make programs are `CallGenerator.js`,
    `FunctionGenerator.js`, `ControlGenerator.js` (over `ControlProgram.js`,
    which writes one program), `CollectionGenerator.js`,
    `CharProgramGenerator.js`, `TextGenerator.js`, `ClassGenerator.js`,
    `DocCommentGenerator.js`, `GuardGenerator.js`, `GrantOutputGenerator.js`,
    `HashingGenerator.js`, `ProjectGenerator.js`, `ModuleGenerator.js` (whose
    items are whole projects, each as one text, by `ProjectText.js`), and
    `MalformedProgramGenerator.js`, with `ProgramValues.js` (the values which
    programs have in them). `TextChanger.js` makes malformed texts out of
    programs, for that last one and for the check of the parser written in Flan
    (see `flan-parser/` below). A new generator is a subclass added to
    `Generators.VALUES` or `Generators.PROGRAMS`.
  * `compare-sessions.js` (Node): a program of its own, which compares the
    interactive sessions of two builds of `flan`, over generated keys, by the
    conformance harness's `session`. `scripts/dev-check-rust --sessions` wraps
    it.
  * The comparison: `BaseMode.js` (one of the ways each item is run), with
    `Mode.js` (those of `fvi`) and `FlanMode.js` (those of `flan`), `Differ.js`
    (runs the items through both builds, in series for an executable, after
    `--via` or `--map`), `ItemInputs.js` (what each build reads for an item),
    `Expectations.js` (an `--expect` file, and the comparison of two outcomes
    under it), `Expectation.js` (one block of it: a scope and conditions),
    `RewriteRule.js` (a rewrite rule, of `--expect` and `--map`), `Verdict.js`
    (identical, explained, or the class of the difference), `Difference.js` (an
    unexplained one, in full), and `Minimizer.js` (the search for a small input
    which shows one).
  * `examples/`: the `--expect` files of recent changes, each with the
    `--programs` or `--map` file it was run with. The directory is there only
    while it holds one (see "Example expectation files" in
    `docs/development/building.md`).
  * The output: `DiffReport.js` (the counts and the report's lines),
    `DifferenceFiles.js` (`--out`; Node), and `DiffOptions.js` (the
    arguments).

  The unit tests run the comparison with made-up builds, and
  `flan/test/diffTool.test.js`, in the library tree, runs it over the
  library: the generators' texts against the parser, their programs in `flan`,
  and `fvi` and `flan` each against itself and against an altered copy.
* `flan-parser/`: the check that the parser written in Flan,
  `src/examples/flan-parser/`, does as the built-in one does
  (`docs/development/building.md`, "Checking the parser written in Flan").
  `check-flan-parser.js` (Node), which `scripts/dev-check-flan-parser` wraps,
  finds the texts and reports. `ParserCorpus.js` has the texts: the
  repository's, and ones made from a seed by the generators of `diff/`. Each
  `ParserTask.js` is one of them and the form to parse it as.
  `ParserComparison.js` (Node) runs the program of that project over the tasks,
  a batch at a time, and makes a `ParserResult.js` for each, and
  `ParserReport.js` writes them up.
* `growth/`: the checks of how the time and the memory of a `flan` grow, which
  `scripts/dev-check-rust --growth` runs over the Rust one
  (`docs/development/building.md`, "Checking the Rust `flan` at length").
  `check-time-growth.js` (Node) times the programs of `TimeCase.js` at two
  sizes, and `check-memory-growth.js` (Node) measures interactive sessions over
  the entries of `SessionCase.js`, which `run-long-session.py` runs in a
  pseudo-terminal. `GrowthLimits.js` has the limits, and why they are what they
  are. A new case is added to `TimeCase.ALL` or `SessionCase.ALL`.
* `test/`: this tooling's own unit tests (for `CaseFile`, `CommandLine`,
  `MarkdownDoc`, `CommandExampleBlock`, and others), run the same way as a
  product tree's. Those in `test/node/` are of tooling which uses Node's own
  modules (`loadFiles`, `GeneratedArea`, and others), and run only under Node.
* `unit/`: helpers that the unit tests of several product packages share,
  such as `chunkySource.js`, which delivers a text in small chunks to a
  reader, and `spanText.js`, which rewrites a runtime error's message to name
  the source text its span covers, so a test can say where an error arose; and
  `ProjectModel.js`, a small model of which module an import in a project leads
  to, for the implementation to be compared with; and `MemoryTree.js`, a tree of
  files and links in memory, which the in-process run of the conformance suite
  uses too. A helper here imports nothing of the product tree, which it cannot
  reach.

The same test files run in both places; write them to Jest's API and stay
within what `shim.js` supports (see its header comment).

Tests in any tree import this tooling as <code>flan-tester/<i>path</i></code>,
for example `flan-tester/conformance/CaseFile.js`. Nothing is installed into the
tree to make that work: `jest.config.mjs` maps the prefix with
`moduleNameMapper`, and `build-bundle.js` with an `esbuild` alias, both to this
directory.

## References

* The conformance case-file format and harness are this project's own design
  (Dan Bornstein); `conformance/README.md` is their specification.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project:
  the FVJ1 and hash conformance fixtures the converters import, and their
  notation (`base/data-model/test/fixtures/value-probes.md`,
  `fvj1-conformance.md`, `hash-conformance.md`); and the values of its
  hashing bench (`base/data-model/bench/hashing.bench.ts`), which
  `bench/HashCompareCase.js` reproduces.
* Node's [single-executable
  applications](https://nodejs.org/api/single-executable-applications.html)
  documentation, for `build-sea.js` and `sea-node.js`.
* [Jest](https://jestjs.io/), [Playwright](https://playwright.dev/), and
  [esbuild](https://esbuild.github.io/), for the test harness and bundles; the
  browser shim mimics Jest's `describe`/`test`/`expect` API (its `test.each`
  name formatting and table parsing included) and runs assertions through
  [`chai`](https://www.chaijs.com/) with
  [`@vitest/expect`](https://vitest.dev/)'s Jest-compatible matchers, both MIT.
* Jest's [`jest-each`](https://github.com/jestjs/jest/tree/main/packages/jest-each)
  (MIT): the shim's `test.each` name formatting (`%s`, `%d`, `%i`, `%f`, `%j`,
  `%o`, `%p`, `%#`, `%%`, `$key`) and tagged-template table parsing are based
  on its behavior.
* The TypeScript compiler's
  [`checkJs`](https://www.typescriptlang.org/tsconfig/#checkJs), the check of
  JSDoc types in plain JavaScript that `typecheck/filter-diagnostics.js`
  filters the output of.
* Tommy Ettinger's
  [`mulberry32`](https://gist.github.com/tommyettinger/46a874533244883189143505d203312c)
  (2017, dedicated to the public domain under CC0), the pseudo-random number
  generator `bench/documents.js` transcribes from its C original; and bryc's
  JavaScript form of it in
  [`jshash/PRNGs.md`](https://github.com/bryc/code/blob/master/jshash/PRNGs.md)
  of the `bryc/code` repository (public domain, with MIT as a fallback),
  on which `randomFrom()`'s use of `Math.imul()` for the multiplications and
  its division of the 32-bit result by 2^32 into `[0, 1)` are based. Its steps
  are in the order of the C original.
* [RFC 9923](https://www.rfc-editor.org/info/rfc9923/), the FNV
  non-cryptographic hash: the 32-bit FNV-1a (section 2, and its constants in
  section 5) with which `diff/GeneratorRandom.js` hashes a generator's name,
  over UTF-16 code units rather than octets.
* Differential testing, which `diff/` does: one input run through two
  implementations and the outcomes compared, the technique of William M.
  McKeeman's "Differential Testing for Software" (_Digital Technical
  Journal_ 10(1), 1998), as cited by Wikipedia's
  [article](https://en.wikipedia.org/wiki/Differential_testing).
* Delta debugging, of which `diff/Minimizer.js`'s search is a simple form: the
  technique of Andreas Zeller's "Yesterday, my program worked. Today, it does
  not. Why?" (_Software Engineering -- ESEC/FSE '99_, Springer, 1999), as cited
  by Wikipedia's [article](https://en.wikipedia.org/wiki/Delta_debugging).
* The transitive reduction of a directed graph, which
  `lint/PackageGraph.js` computes for the package diagram: introduced by
  Aho, Garey, and Ullman, "The Transitive Reduction of a Directed Graph"
  (_SIAM Journal on Computing_ 1(2), 1972); for an acyclic graph it is unique,
  the edges that are the only path between their ends (see Wikipedia's
  [article](https://en.wikipedia.org/wiki/Transitive_reduction)).
* Graphviz's [DOT language](https://graphviz.org/doc/info/lang.html), which
  `lint/PackageGraph.js` writes, and Michael Daines's
  [Viz.js](https://github.com/mdaines/viz-js) (`@viz-js/viz`, MIT), Graphviz
  compiled to WASM, with which `docs/render-dot-svg.js` lays it out.
* The [CommonMark spec](https://spec.commonmark.org/0.31.2/) (version
  0.31.2): the fenced code blocks, code spans, inline links, and ATX and
  setext headings of which `lint/MarkdownDoc.js` reads a subset.
* [`marked`](https://github.com/markedjs/marked) (MIT), the Markdown library
  whose lexer `site/MarkdownReader.js` uses.
* [`github-slugger`](https://github.com/Flet/github-slugger) (Dan Flettre,
  ISC; version 2.0.0): a reimplementation of the anchors GitHub makes from
  headings. `HeadingAnchors.slugOf()` is based on its `slug()` (lowercase,
  remove the characters of some Unicode categories, make spaces hyphens), and
  the numbering of a repeat (`-1`, `-2`) in its `add()` on
  `BananaSlug.slug()`. The two differ only for letters, marks, and numbers
  assigned since Unicode 13: `github-slugger` has tables of that version, and
  removes those characters, where `slugOf()` uses the JS engine's, and keeps them.
* [ECMA-48](https://ecma-international.org/publications-and-standards/standards/ecma-48/)
  (5th edition, 1991), the SGR control sequences that `site/SgrState.js`
  interprets and `conformance/QuotedOutput.js` splits text at; and xterm's
  [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html), for the
  `38;5`/`48;5` indexed and `38;2`/`48;2` direct colors (after ISO/IEC 8613-6).
* xterm's 256-color extension (`256colres.pl` in the xterm distribution), for
  the color table in `site/XtermColors.js`, whose sixteen standard colors are
  xterm's default `color0` through `color15` (`XTerm-col.ad`, at the values of
  X11's `rgb.txt`).
* [`ansi_up`](https://github.com/drudru/ansi_up) (Dru Nelson, MIT) and
  [`ansi-to-html`](https://github.com/rburns/ansi-to-html) (Rob Burns, MIT):
  representative ANSI-to-HTML converters, which like `site/AnsiText.js` turn SGR
  sequences into *span*s with inline styles; they are stateful streaming
  parsers, where this project's is a one-pass regex scan.
* [`lactoserv`](https://github.com/danfuzz/lactoserv): the lint configuration
  this project's is adapted from (by Dan Bornstein, who licenses it here under
  [this project's
  license](../../docs/development/coding-guidelines/README.md#attribution)).
