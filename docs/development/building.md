Building
========

Instructions for building this project.

## First-time setup

The dev scripts depend on two layers: system tools, installed once per
machine (see "Prerequisites" below), and project-local items, which
`scripts/dev-install-deps` installs at the versions the checked-in lockfiles
pin (see "Dependency versions" below): the `npm` packages of each `npm` tree
under `out/`, Playwright's Chromium (into Playwright's own cache), the
official Node build that the standalone binary is built with, the Rust
workspace's crates (into Cargo's cache), and the Tree-sitter CLI that the
editor tooling under `src/editors/` runs. On a fresh machine, one command
installs both layers, and a second builds:

```
scripts/dev-install-deps --prerequisites
scripts/dev-build
```

`--prerequisites` first runs `scripts/dev-check-prerequisites --install`,
which installs the missing system tools that can be installed automatically,
in order (on macOS through Homebrew; on Linux, what `rustup` and `cargo`
install). It asks before anything destructive, and the one such step is
removing Homebrew's `rust` formula, which conflicts with `rustup`; so run it
from a terminal. What it does not install is installed by hand first:
Homebrew itself on macOS, Node, Python, and `rustup` on Linux, and on both, the
C compiler that the editor tooling needs.

Without `--prerequisites`, `scripts/dev-install-deps` reports the system tools
without installing any, then installs each project-local item whose own system
tools are present (Node and `npm` for the `npm` trees, Playwright's Chromium,
the standalone build's Node, and the Tree-sitter CLI; the Rust toolchain for the
crates) and skips the others. Either way, it ends with one list of what is still
missing, at both layers, and the command that installs it, and exits nonzero if
anything is. Each step runs only if what it installs is not already in place, so
a second run only verifies; `--dry-run` shows the steps without running them (at
both layers), and `--reinstall` reinstalls the `npm` trees from scratch.

### Scopes

`scripts/dev-install-deps` and `scripts/dev-check-prerequisites` take scopes as
options, and with none, act on every scope. The scopes are those that
`scripts/dev-build` and `scripts/dev-conformance` take, the `--browser` that
`scripts/dev-test` takes, and `--editors`, for the editor tooling:

* `--js`: The system tools are Node, `npm`, and Python. The project-local items
  are the `npm` trees of the JS build and its checks (test tooling, library,
  linter, typechecker).
* `--sea`: The system tools are those of `--js`. The project-local items are
  those of `--js`, and the Node for the standalone build.
* `--browser`: The system tools are those of `--js`. The project-local items are
  those of `--js`, and Playwright's Chromium.
* `--rust`: The system tools are the `rustup`-managed Rust toolchain, and no
  Homebrew `rust` formula. The project-local items are the Rust workspace's
  crates.
* `--wasm`: The system tools are those of `--rust`, the `wasm32-wasip2` target,
  `wasm-tools`, and `wasmtime`. The project-local items are those of `--rust`.
* `--editors`: The system tools are Node, `npm`, and a C compiler (`cc`).
  The project-local items are the editor tooling's `npm` tree
  (`out/editors`), which pins the `tree-sitter-cli` package, and the
  Tree-sitter CLI (`tree-sitter`) of that package's version, which the
  install step downloads into it and checks against the SHA-256 in source.

`scripts/lib/dev-common.sh` defines the scopes and the checks, and each
script states exactly what it needs of them:

* `scripts/dev-build`: for `--js` and `--sea`, what those scopes have,
  except Python and the linter's and the typechecker's trees; for `--rust`,
  the Rust toolchain, the crates, the `wasm32-wasip2` target, and
  `wasm-tools`; for `--rust-native`, the first two of those.
* `scripts/dev-test`: Node, `npm`, the tested trees' `npm` packages (and
  Playwright's Chromium, for the browser runs); for `--rust`, the Rust
  toolchain and the crates.
* `scripts/dev-lint`: Node, `npm`, and the linter's tree (and for the docs and
  for `--rust-examples`, Python and the library tree); for the Rust, the Rust
  toolchain and the crates.
* `scripts/dev-conformance`: Node, for the runner; Python; the library tree
  with `--js`; `wasmtime` with `--wasm`.
* `scripts/dev-check`: everything of `--sea`, `--browser`, `--rust`, and
  `--editors`, checked before its first step; `--full` adds the
  `wasm32-wasip2` target and `wasm-tools`.
* `scripts/dev-check-rust`: Node, and the library tree; Python, for
  `--sessions` and `--growth`; the Rust toolchain and the crates, for
  `--terminal`.
* `scripts/dev-build-site`: Node, `npm`, and the `npm` trees of the tester and
  of the library, and everything of `--editors`.
* The others (`scripts/dev-typecheck`, `scripts/dev-bench`,
  `scripts/dev-diff`, `scripts/dev-render-png`): Node, `npm`, and the `npm`
  trees they run from (and Playwright's Chromium, for
  `scripts/dev-render-png`).
* The editor tooling's scripts
  (`src/editors/tree-sitter-flan/build-grammar.sh` and `check-repo-flan.sh`,
  their `tree-sitter-fval1/` and `tree-sitter-flan-case/` counterparts, and
  `src/editors/zed/prepare-dev-extension.sh`): Node, `npm`, the editor
  tooling's `npm` tree, and the Tree-sitter CLI; for the `check-repo-*.sh`
  scripts, which compile the parsers, the C compiler too (everything of
  `--editors`), as for `scripts/dev-check-editors`, which runs them.

So `scripts/dev-build --js --sea` needs no Rust or WASM tools, and
`scripts/dev-install-deps --sea` installs everything it needs on a machine
with Node, `npm`, and Python alone.

### What a dev script reports as missing

A dev script that finds something it needs missing stops before its work,
and exits with status 1 after one message, on stderr, that lists everything
missing at both layers and then the commands to run, in order:

```
Missing development dependencies:
  * wasm-tools: not found
    (`brew install wasm-tools` installs it)
  * npm packages in out/tester
To install them, run (system tools first, then project-local items):
  scripts/dev-install-deps --prerequisites --js --wasm
```

The command names the scopes of what is missing. With only project-local
items missing, it is `scripts/dev-install-deps` with those scopes; with only
system tools missing, `scripts/dev-check-prerequisites --install`. Before
writing the message, the script runs the full checks of the system tools of
those scopes (the version of Node, the conflicting Homebrew `rust` formula,
and so on), so that the list covers everything the command will need. A step
that needs a person's decision (removing Homebrew's `rust` formula) is named
in the message. A tool that cannot be installed automatically is listed as one
to install by hand first, and where the script also needs a build that is not
there, the message ends with the `scripts/dev-build` command that makes it.

Re-run `scripts/dev-install-deps` when a dev script names it: after pulling a
change to a lockfile or to a declared dependency, after a change of the
standalone build's Node, and after `scripts/dev-clean`.

### No networking

No dev script other than `scripts/dev-install-deps` and
`scripts/dev-check-prerequisites --install` reaches the network; the editor
tooling's scripts under `src/editors/` count as dev scripts here. Each of the
others checks, before doing its work, that what it needs is in place. The check
only looks for things: for each system tool it needs, on `PATH`, and for the
project-local items' files (the `npm` trees' install stamps, Playwright's cache,
the downloaded Node, Cargo's cache, with `cargo` itself always run offline and
never changing `Cargo.lock`, and the Tree-sitter CLI, which is asked its
version). It adds no noticeable time to a script's run; the full checks of the
system tools run only once something is found missing, to write the message
described above.

So the install step runs where the network is available, and everything else
(build, test, conformance, benchmarks, rendering, typechecking, linting) runs
with networking denied. The scripts themselves deny it. A dev script other than
the two above, before it does anything else, runs itself again inside an
environment with no network access, by the mechanism of the platform:

* On macOS, `sandbox-exec`, with a profile that denies networking
  (`(deny network*)`) and also denies writing, as below. (Its manual page
  marks `sandbox-exec` deprecated; it is what macOS has for this, and works
  as of macOS 27.)
* On Linux, `unshare -rn`, or else `bwrap --unshare-net`, whichever is
  installed and permitted. These deny networking only.

Everything the script runs, the other dev scripts included, is inside that
environment with it, so nothing is restricted twice. Connections to the
machine itself are denied along with the rest (nothing the scripts run
listens on or connects to a port), except under `bwrap`: it brings the
loopback interface of its network namespace up, so there only networking
beyond the machine is denied.

On macOS, writing is denied too, everywhere but in these places: the project's
directory; the temporary directories (`/tmp`, and the user's own under
`/var/folders`, where `TMPDIR` points); `/dev`; and wherever the script's own
<code>--out=<i>path</i></code> or <code>--dump=<i>dir</i></code> option names.
Everything the scripts write is in one of those: the caches outside the project
(Playwright's and Cargo's) are only read once the install step has run, and the
Tree-sitter CLI is run with its cache (the parsers it compiles) in
`out/editors/cache/` in place of the user's cache directory. So a script that
would leave something in the home directory, or anywhere else it was not told
to, fails there instead. Reading is not restricted anywhere.

A script that tries the network there fails rather than quietly fetching, so
every run doubles as a check of the rule, and `scripts/dev-check-network`
checks the restriction itself: that a connection is in fact denied (under
`bwrap`, one beyond the machine), and, on macOS, a write to the home
directory; that the two installing scripts stop with a message where networking
is denied; and that the `--unrestricted` option below denies nothing. It is the
first step of `scripts/dev-check`, whose first line of output says how the run
is restricted.

Three cases are not the default one:

* **`--unrestricted`.** Every dev script takes this option, which runs it,
  and the scripts it runs, with nothing denied. It is for a machine where
  no mechanism works (a container which forbids both of Linux's, say): there,
  a script without the option stops with a message naming it, rather than run
  unrestricted unasked.
* **Networking already denied.** A script first tries a connection to a
  loopback port. If that is denied, something outside the scripts has already
  restricted the run (a sandbox the scripts were started in), and the script
  goes on as it is, adding no restriction of its own. An outer restriction
  which denies the network but allows loopback connections, as `bwrap`
  does, is not found this way; setting `FLAN_DEV_RESTRICTION=outside` in the
  environment says it is there. (So `scripts/dev-check-network` skips its
  check that a script restricts itself under `bwrap`.)
* **The installing scripts.** `scripts/dev-install-deps` and
  `scripts/dev-check-prerequisites --install` are never restricted, and stop
  with a message if they are run where networking is denied, as from another
  dev script: run them directly.

A script sets `FLAN_DEV_RESTRICTION` to tell the scripts it runs how the run is
already restricted, so that they do nothing about it themselves. Its value is
the name of the mechanism, `outside`, or `unrestricted`.

## Dependency versions

Every project-local dependency is installed at a version that source control
fixes, so that two checkouts, or one checkout on two days, build, test, and
benchmark against the same code. The scheme follows the
[`lactoserv`](https://github.com/danfuzz/lactoserv) project's: each `npm`
tree's lockfile (`package-lock.json`) is checked in beside the source of the
tree's manifest, and the install copies it next to the manifest generated
under `out/`, so the source directories hold no installed packages. Where
`lactoserv` installs with `npm install` during the build and copies the
resulting lockfile back into the source each time, here the install never
re-resolves a version and only an explicit update writes a lockfile.

### The lockfiles

Each dependency's range is declared in exactly one place, and each tree's
lockfile sits beside where its ranges are declared:

* `out/tester` (the test tooling): ranges in `src/tester/package.json`;
  lockfile `src/tester/package-lock.json`.
* `out/flan-js` (the library tree): ranges in each package's own
  `package.json` under `src/flan-js/`, which the tree's generated
  manifest collects; lockfile `src/flan-js/package-lock.json`.
* `out/lint` (ESLint and its plugins): ranges in
  `scripts/lib/lint/package.json`; lockfile
  `scripts/lib/lint/package-lock.json`.
* `out/typecheck` (the TypeScript compiler): ranges for the compiler and the
  type declarations in `scripts/lib/typecheck/package.json`, plus those of
  the trees it checks (the library's packages and the test tooling), which
  its generated manifest collects; lockfile
  `scripts/lib/typecheck/package-lock.json`.
* `out/editors` (the Tree-sitter CLI, for the editor tooling): range in
  `src/editors/package.json`; lockfile `src/editors/package-lock.json`.
* The Rust workspace: requirements in its `Cargo.toml` files; lockfile
  `src/flan-rust/Cargo.lock`.

`src/tester/build/make-tree-manifest.js` writes each generated manifest; given
two different ranges for one dependency, it reports each conflict and exits with
status 1, writing nothing.

### Installing, checking, and updating

`scripts/dev-install-deps` installs each `npm` tree with `npm ci`, which
installs exactly the lockfile's versions and checks each package against the
lockfile's integrity hash. It runs no package's install script
(`--ignore-scripts`, as `lactoserv` does), since those scripts are a way for a
package to run code on the machine of whoever installs it. Three installed
packages have one. Two do not need it: esbuild's checks its platform binary, and
`@parcel/watcher`'s (a dependency of Jest's) builds a native module from source
where no prebuilt one fits; each gets its binary as a platform-specific package
that the lockfile pins. The third, `tree-sitter-cli`'s, is how that package gets
its binary at all: it downloads the one for the platform from the Tree-sitter
project's GitHub release of the package's version, and checks nothing. In its
place, the install step downloads the same binary itself, after installing the
tree, and checks it against a SHA-256 in source (see "The Tree-sitter CLI"
below), as an explicit step like the one that fetches Playwright's browser
(Playwright has no install script). Before the install,
`src/tester/build/check-lockfile.js` checks that the lockfile was made from the
manifest (its root entry declares exactly the manifest's ranges), since `npm ci`
accepts a lockfile whose versions merely satisfy the ranges; if not, the tree is
not installed. The install fetches the Rust crates with `cargo --locked`, which
fails rather than change `Cargo.lock`.

The install leaves copies of the manifest and the lockfile it was made from
in the tree's `node_modules/` (`.installed-package.json` and
`.installed-package-lock.json`). A tree counts as installed exactly when both
match the manifest and the lockfile as they now stand and `npm`'s own record
of the install (`node_modules/.package-lock.json`) is not newer than they
are. So a pulled lockfile change, or a hand-run `npm` in `out/`, makes every
dev script that needs the tree report it missing, and so does a changed
range for the scripts that write the tree's manifest (`scripts/dev-build`,
`scripts/dev-lint`, and `scripts/dev-typecheck`). Every `cargo` run outside
the install step is `--frozen`.

Updating is the only operation that writes a checked-in lockfile:

* `scripts/dev-install-deps --update` rewrites each lockfile to agree with
  the declared ranges, keeping every pinned version that the ranges still
  allow. Run it after adding a dependency or changing a range.
* `scripts/dev-install-deps --upgrade` rewrites each lockfile with every
  dependency at the newest version its range allows (`cargo update`, for the
  Rust workspace).

Either takes the name of one lockfile to rewrite in place of all of them
(`--upgrade=lint`, say): an `npm` tree's name, or `cargo`. Either checks first
that its registry can be reached, and stops at once if it cannot. Either reports
each lockfile as updated or unchanged and then installs as usual. An update that
changes the version of `tree-sitter-cli` that the editor tooling's lockfile pins
also needs that version's checksums in source; until they are there, the install
stops at the Tree-sitter CLI with a message saying so (see "The Tree-sitter CLI"
below). An update resolves the `npm` lockfiles in a scratch directory,
`out/npm-update/`, with `npm install --package-lock-only`, so a failed update
leaves the checked-in lockfiles as they were. Commit changed lockfiles with the
change that needed them; to take only some of an `--upgrade`, restore the others
with `git checkout`.

In short:

* After pulling: run `scripts/dev-install-deps` when a dev script reports
  missing dependencies.
* To add or change a dependency: edit its range where it is declared, run
  `scripts/dev-install-deps --update`, and commit the range and the
  lockfile together.
* To take newer versions within the ranges: run
  `scripts/dev-install-deps --upgrade`, review the lockfile diffs, run the
  checks, and commit.

### What is pinned

* Every `npm` package, direct or transitive: its version and integrity hash,
  in the lockfiles. That includes platform-specific optional packages (such
  as esbuild's binaries) for every platform, so one lockfile serves macOS
  and Linux.
* Playwright's Chromium: the browser revision is the one the installed
  `playwright-core` names, so the test tooling's lockfile pins it.
* The Tree-sitter CLI: the release whose binary is downloaded is the one of
  the installed `tree-sitter-cli`'s version, so the editor tooling's lockfile
  pins it, and the binary is checked against the SHA-256 in source for that
  version and the platform (see "The Tree-sitter CLI" below).
* Rust crates: their versions and checksums, in `Cargo.lock`.
* The `wasm-tools` which CI runs: one version, named in source with the SHA-256
  of its archive for each kind of runner (see "Updating the supported versions of
  Rust and the WASM tools" below). Any other machine has its own, which is not
  pinned.
* The Node of the standalone binary: one version, named in source with the
  SHA-256 of its official archive for each platform (see "The Node of the
  standalone build" below).
* The GitHub Actions that CI runs: each to a full commit SHA, in the workflow or
  composite action that uses it (see "The GitHub Actions" below).
* The Node that runs the dev scripts: not pinned, but bounded from below: it
  is of the oldest release line the project supports or a newer one (see
  "Node" below), at whatever minor and patch version is installed.
* Not pinned, but bounded from below: `npm`, Python, the Rust toolchain
  (`rustup`'s `stable`), and the WASM tooling.
  `scripts/dev-check-prerequisites` checks that each is at least the oldest
  version the project supports (see "Prerequisites"), and so does every dev
  script that uses one.

### The Tree-sitter CLI

The `tree-sitter-cli` package that the editor tooling's lockfile pins holds no
binary, and its install script, which would download one, is not run (see
"Installing, checking, and updating" above). `scripts/dev-install-deps`
downloads the binary for the host from the Tree-sitter project's GitHub release
of the package's version (the gzipped `tree-sitter-<os>-<arch>.gz` that the
package's script would fetch), checks it against the SHA-256 that
`src/tester/build/TreeSitterCliRelease.js` holds for that platform (and against
nothing fetched with it; a mismatch is an error, and nothing is kept), and puts
it in the installed package, `out/editors/node_modules/tree-sitter-cli/`
(`src/tester/build/tree-sitter-cli.js` does this). The checksums cover macOS
and Linux, each on arm64 and x64, and are of one version, `VERSION` in that
file, which must be the version the lockfile pins: if it is not, the install
says so and stops.

To change the version (after `scripts/dev-install-deps --update=editors` or
`--upgrade=editors` has changed it in the lockfile, or with the range in
`src/editors/package.json` changed first):

* Run `node src/tester/build/tree-sitter-cli.js --digests <version>`, which
  fetches each supported platform's asset of that release, checks that its
  SHA-256 is the one GitHub lists for the asset in the release, and prints the
  `VERSION` and `ASSETS` to put in `TreeSitterCliRelease.js`. (The Tree-sitter
  project publishes no signed checksums, so this checks the download against
  GitHub's own record of the asset, not against a second source; from then on,
  as with the lockfiles' integrity hashes, every install is checked against the
  checked-in values.)
* Run `scripts/dev-install-deps --editors`, then the editor tooling's scripts,
  and commit the lockfile and `TreeSitterCliRelease.js` together.

### The GitHub Actions

The workflows in `.github/workflows/` and the composite action
`.github/actions/setup` name each action they use by the full SHA of a commit,
with the version that the commit is in a comment beside it:

```yaml
uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
```

A tag such as `v7` or `v7.0.1` can be moved to other code, which would then run
in CI with no change here; a commit's SHA always names the same code.

Dependabot proposes the updates, as `.github/dependabot.yml` configures it: once
a week, one pull request with every action that has a newer release, the SHA and
the comment both changed. The checks of a pull request run only the actions that
the checks use, so read the release notes of any other.

To add an action, or update one by hand, look up the commit of its release:

<pre>
gh api repos/<i>owner</i>/<i>repo</i>/commits/<i>tag</i> --jq .sha
</pre>

Then write that SHA and, in the comment, the tag, everywhere the action is used.
Dependabot changes a comment only if it ends with the version that the SHA
beside it is of, so keep the two in step.

## Prerequisites

These notes cover two platforms: macOS with Homebrew, and Linux. The Linux notes
assume you know your distribution's package manager and do not enumerate
alternatives.

Each tool has an oldest supported version and no newest one: a version newer
than any the checks have been run on is accepted. The oldest is never older
than what the tool's own project still supports, and is newer than that
where a feature the project uses needs it, or where the checks have not been
run on anything older; each section says which. Python is the exception, and its
section gives the reason.

### Node

Node 26 or later, with the `npm` it comes with (version 11 or later, which
is what Node 26 carries). `scripts/dev-check-prerequisites` checks the
version, and so does every dev script that runs Node.

The rule is to support the release lines that Node itself supports (see
Node's [release schedule](https://github.com/nodejs/Release#release-schedule)),
less any that lack something the project uses; a line that Node has dropped
is not supported, whether or not the code would run on it. As of November
2026 Node supports lines 22, 24, and 26, and the project uses two things
that the first two lack:

* **`node --build-sea`**, which arrived in Node 25.5, builds the standalone
  binary. The binary is built by, and holds, a Node of its own named version
  (see "The Node of the standalone build" below), which is of line 26; the
  unit tests and the conformance suite against the JS build run on the
  running Node, and are run on the line the binary holds.
* **`Uint8Array`'s base64 and hex methods**, which arrived in Node 25, are
  what the library's byte codecs are built and measured with on Node: its
  base64url and hex coding of all but short inputs, and with them reading
  and writing `blob` and large `int` values and FVJ1. The library also has a
  portable codec, which it uses for short inputs, where it is the faster of
  the two, and on a host without the methods, as a browser may be; so the
  library runs without them, but its measured speeds on Node are those of a Node
  that has them.

So line 26 is the oldest supported, and it is the line which CI runs the checks
on. A version newer than 26 is accepted, untested.

* macOS: `brew install node`.
* Linux: your distribution's package, or `nvm`/`fnm`, or NodeSource; whatever
  gets you a current Node and `npm` on `PATH`.

Nothing global beyond that. `scripts/dev-install-deps` installs the JS tooling
(Jest, Playwright, esbuild, ESLint, the TypeScript compiler) and the
Tree-sitter CLI into `out/`. (A `tree-sitter` installed on the system is not
used. Note that Homebrew's `tree-sitter` formula is only the library; its CLI
is the `tree-sitter-cli` formula.)

Playwright needs a Chromium build, which `scripts/dev-install-deps` downloads
to Playwright's own cache outside this tree (`~/Library/Caches/ms-playwright`
on macOS, `~/.cache/ms-playwright` on Linux). On Linux, that Chromium also
needs system libraries; `npx playwright install --deps chromium` (run in
`out/tester` after the install step) installs them on Debian and Ubuntu, and
Playwright's docs list them for other distributions.

#### Updating the supported Node versions

The versions are a pattern in `scripts/lib/dev-common.sh`,
`nodeVersionRegex`, with a label in words beside it, plus the text of this
section. `npmMinVersion`, in the same file, follows the oldest supported
Node. (The Node of the standalone binary is a separate matter, with its own
section below.)

* When Node starts a release line, there is nothing to change for it to be
  accepted. It is named above as supported once `scripts/dev-check --full`
  has been run on it.
* The oldest supported line rises when the project comes to use a feature
  that the line lacks, in which case the feature is named in the list above
  as what sets the floor; and when Node drops the line, which is reason
  enough.
* The typechecker's declarations of Node's API (`@types/node`, whose range
  is in `scripts/lib/typecheck/package.json`) are those of the oldest
  supported line, so that the typecheck reports a use of anything newer.
  When the oldest line changes, change that range to its major version and
  run `scripts/dev-install-deps --update=typecheck`.

### Python

Python 3.6 or later, as `python3`, with its standard library and no other
package.

`scripts/dev-lint --docs` and `--rust-examples` require it for one thing: running
the examples which are interactive `flan` sessions (see "Interactive sessions"
below).
`scripts/dev-check-rust --growth` requires it for another like it: running a
session over many entries (`src/tester/growth/run-long-session.py`).
`scripts/dev-conformance` requires it for the cases of interactive sessions
(`src/tester/conformance/session.py`), and `scripts/dev-check-rust --sessions`
for the same script.
`flan` starts a session only when stdin is a terminal, so each needs a
pseudo-terminal to run one in. Node has no way to make one by itself, and
Python's standard library does (the `pty` module). The unit tests of
`NodeRepl` and of `TerminalQuery` use Python for the same reason where it is
present, the latter for a terminal which answers the background query; where
it is not, those that need a pseudo-terminal are skipped.

The project avoids using Python unless it is really the best option or the only
one. Tooling is written in JavaScript, or in `bash` under `scripts/`, and a new
use of Python needs a reason as strong as this one, stated here.

* macOS: the `python3` of Xcode's command-line tools will do. Without them,
  `/usr/bin/python3` is only a stub that offers to install them, and the check
  counts it as missing; `brew install python3` installs another.
* Linux: your distribution's `python3` package.

The oldest version, `pythonMinVersion` in `scripts/lib/dev-common.sh`, is the
one which introduced the newest feature that these scripts use (f-strings),
though Python's own project no longer supports it. The
`python3` of Xcode's command-line tools is also older than what that project
supports, and a few small scripts are not worth having a second Python installed
for. The checks last ran on 3.9.6.

### Rust

The Rust toolchain must be managed by `rustup`, because the WASM target is
added through it.

* macOS: Homebrew's `rust` formula does _not_ include `rustup` and conflicts
  with the `rustup` formula, so remove it first if present:
  ```
  brew uninstall rust       # only if `brew list rust` shows it
  brew install rustup
  ```
  The `rustup` formula is keg-only, so neither its `bin` (which carries
  `rustup` and proxies for `cargo`, `rustc`, etc.) nor `~/.cargo/bin` (which
  `rustup` may also populate) is on the default `PATH`.
* Linux: the standard installer from <https://rustup.rs>, or a distribution
  package of `rustup` (not of `rust`, which generally lacks it). The installer
  puts everything under `~/.rustup` and `~/.cargo`, with the binaries in
  `~/.cargo/bin`; decline its offer to edit your shell profile if you prefer,
  since the setup script below handles `PATH`.

Rather than editing your shell profile, source the project's setup script in
each shell you work in (it is safe to source repeatedly):

```
. scripts/dev-setup.sh
```

Then install the stable toolchain (which includes `cargo`, `rustfmt`, and
`clippy`) and the WASM target:

```
rustup default stable
rustup target add wasm32-wasip2
```

Rust 1.99 or later. Rust supports only its current stable release, which is
1.100 as of November 2026; the project also takes the release before it,
since a `stable` toolchain stays at the release it was installed at until
`rustup update` is run. That is what sets the oldest supported version:
nothing the crates use needs it (the 2024 edition arrived in 1.85, and the
newest release any dependency asks for is 1.88). The checks have been run
on 1.99.1.

### WASM tooling

* `wasm-tools`: extracts the `.wit` from the built component, in
  `scripts/dev-build --rust`. Version 1.262 or later. The tool states no
  support period and has a new release every few weeks; 1.262 (October
  2026) is the oldest the checks have been run on.
* `wasmtime`: runs the `wasip2` build of the `fvi` CLI, in
  `scripts/dev-conformance --wasm`. Version 50 or later. Wasmtime supports
  its two newest releases and its long-term-support releases (36 and 48, as
  of November 2026); 50, the current release, is the oldest the checks have
  been run on.

The component is built with `wit-bindgen` for the plain `wasm32-wasip2`
target, so it needs no tool beyond these and the target.

Install them:

* macOS: `brew install wasm-tools wasmtime`.
* Linux: `cargo install wasm-tools` puts it in `~/.cargo/bin`. For
  `wasmtime`, either `cargo install wasmtime-cli` (same place, but a long
  build) or the installer from <https://wasmtime.dev>, which puts it in
  `~/.wasmtime/bin`; the setup script puts that directory on `PATH` too.

### Updating the supported versions of Rust and the WASM tools

The oldest supported versions are `rustMinVersion` and `wasmtimeMinVersion` in
`scripts/lib/dev-common.sh`, and `VERSION` in
`src/tester/build/WasmToolsRelease.js`, plus the text of the two sections above.

* When a tool's own project drops a version, raise the oldest supported
  version past it: that it is no longer supported upstream is reason enough.
  For Rust that is every six weeks, with each stable release: the oldest
  supported version becomes the release before the new one.
* When the project comes to use a feature that the oldest supported version
  lacks, raise it to the version with the feature, and name the feature in
  the tool's section as what sets it.
* To change that of `wasm-tools`, run <code>node src/tester/build/wasm-tools.js
  --digests <i>version</i></code>, which fetches the archive of that release for
  each kind of runner, checks that its SHA-256 is the one which GitHub lists for
  it in the release, and prints the `VERSION` and `ARCHIVES` to put in
  `WasmToolsRelease.js`. CI runs that version, downloaded by the same script,
  which checks the archive against the SHA-256 there and against nothing fetched
  with it; if they differ, that is an error, and nothing is kept. The project
  also publishes an attestation of how each archive was built, which
  <code>gh attestation verify <i>archive</i> --repo
  bytecodealliance/wasm-tools</code> checks, given a downloaded archive.
* To lower one, run the checks that use the tool on the older version
  first (`scripts/dev-check --full`), and only to a version its own project
  still supports.

### Editor tooling

The editor tooling's `check-repo-*.sh` scripts (see "Scopes" above) need a C
compiler, as `cc`, with which the Tree-sitter CLI compiles the generated parsers
to run the corpus tests and parse files. `scripts/dev-check-prerequisites`
checks for it (with `--editors`, or with no scope), as do those scripts, and
reports it as one to install by hand:

* macOS: Xcode's command-line tools (`xcode-select --install`, which starts
  an installer of its own), or Xcode itself. The check is that a developer
  directory is set (`xcode-select -p`), since without one `/usr/bin/cc` is
  only a stub that offers to install the tools.
* Linux: your distribution's `gcc` or `clang` package, which provides `cc`.

Any version will do: the parsers are plain C, and the check asks for none.

### Verify

`scripts/dev-check-prerequisites` checks all of the above, or with scope
options (see "Scopes" above) the tools of those scopes, and reports each item
as present or missing, with the reason and the install command beside each
miss. With `--install` it performs the automatable missing steps (asking
before anything destructive); add `--dry-run` to see what it would do. On
Linux it does not install Node, Python, or `rustup` itself, only what Node
and `rustup` can then install. `scripts/dev-install-deps` reports the same
checks first, and with `--prerequisites` runs this script with `--install`.

By hand, with `scripts/dev-setup.sh` sourced, each of these should print a
version, and `cargo` should be a `rustup` proxy, not a distribution or Homebrew
`rust` binary:

```
node --version
npm --version
python3 --version
which cargo              # expect a rustup proxy, per the note above
cargo --version
rustup target list --installed   # expect a line: wasm32-wasip2
wasm-tools --version
wasmtime --version
cc --version
```

## Philosophy

A build touches only files in the `out` subdirectory, which is _not_
source-controlled. Nothing is built, generated, installed, or run inside the
source tree, even when the built artifact is a plain copy of source files: all
such output goes under `out/`. After building, `out` hermetically contains
everything needed to run; that is, it does not refer back to the
source-controlled directories of the project. The build itself never reaches
the network; see "No networking" above. The two caches outside `out` that
`scripts/dev-install-deps` fills (Playwright's and Cargo's) are shared by
every checkout on the machine.

So `.gitignore` holds only `/out/`, `/.worktrees`, and `.DS_Store`, which the
macOS Finder makes. Needing another entry in `.gitignore` means something is
writing into the source tree where it should not; fix the writer rather than
adding to the ignore list.

Build output is never committed, whether under `out/` or where a build or a
tool writes when run outside the dev scripts (a `node_modules/`, Cargo's
`target/`, and the like): `scripts/dev-lint` fails if a tracked file is in
any such place (see "Linting" below). Of those places, only `out/` is in
`.gitignore`, so whatever lands in another shows as untracked in `git status`,
to be removed and its writer fixed, rather than left unseen.

## Checking a change

Before opening a pull request, run the checks that bear on the change, enough
for confidence in it, and leave the rest to the pull request's CI (see
"Continuous integration" below), which must pass before the merge in any
case. These are the checks, each for a change which it bears on:

* The unit tests of what it touches: `scripts/dev-test`, narrowed with
  `--node`, `--rust`, or `--tree` (see "Testing" below).
* The lint for the kinds of files in it (`scripts/dev-lint` with `--js`,
  `--rust`, or `--docs`), and for JavaScript, `scripts/dev-typecheck`.
* For the manual, the reference, or the top-level `README.md`,
  `scripts/dev-build-site`.
* The conformance cases it adds or changes: <code>scripts/dev-conformance --js
  --only=<i>text</i></code>.

The same goes for a commit, and for each later push to the pull request.

CI on a pull request does not run everything, so a change to one of these
calls for a local run before the merge:

* The CLIs' own code (argument and environment handling, the reading and
  writing of real files and streams, the exit status), which the in-process run
  of the conformance suite does not use: the whole suite against the standalone
  binary, `scripts/dev-conformance --sea`.
* Anything that could behave differently in the JS build and the standalone
  binary: the suite against the JS build, `scripts/dev-conformance --js`.
* The importers of the `labs` fixtures, or the fixtures:
  `scripts/dev-sync-labs-fixtures --recorded`.
* Anything in the Rust tree that could behave differently in its WASM builds:
  `scripts/dev-build --rust`, since CI on a pull request builds only the native
  ones.
* Behavior of the Rust `flan` which the conformance suite does not cover: the
  comparison with the JS, `scripts/dev-check-rust --diff`; and for a change
  which could affect how its time or its memory grows, `--growth`.
* The syntax of Flan, its AST, or the errors of either parser: made-up texts,
  most of them malformed, through the parser written in Flan and the built-in
  one, `scripts/dev-check-flan-parser --generate`.
* The bench cases, or a limit that their inputs could exceed:
  `scripts/dev-bench --time=1`.
* What runs only on macOS (listed under "Continuous integration"): the script
  concerned, on macOS.

### Running every check at once

```
scripts/dev-check [--full]
```

Runs a whole set of checks locally, each of them one of the scripts described
below, stopping at the first that fails. It is not a step of every change. It is
for when you want the whole set, as when CI is not available or a change is
far-reaching. The first check, in either set, is `scripts/dev-check-network`
(see "No networking" above). Before the first, it checks that what all of them
need is in place (see "Scopes"), so that one message lists anything missing.

* Without `--full`, it runs the everyday set, which takes about two and a half
  minutes on an otherwise idle machine: it builds the JS trees, the standalone
  binary, and the native Rust CLIs, lints, typechecks, runs the unit tests,
  checks the editor tooling's grammars (see "Checking the editor grammars"
  below), compares the parser written in Flan with the built-in one over the
  repository's Flan (see "Checking the parser written in Flan" below), builds
  the manual and the reference as a site (see "Building the manual as a site"
  below), and runs part of the conformance suite against the standalone binary:
  the `cli/` area, and the command lines that only a shell can run
  (`--shell-only`; see "Conformance" below). It runs the whole suite against the
  Rust `fvi` and `flan` (`--rust`; likewise), and the `flan` commands against a
  Rust `flan` which collects garbage at every chance (likewise), and then the
  manual's examples by the Rust (see "Command examples" below). The unit tests
  run the rest of the suite by the JS in-process, in Node and in the browser,
  through the library's `Fvi.run()`, in a few seconds; through a binary, the
  suite starts a process for each of its commands, which takes the Rust's about
  half a minute, and the standalone binary about three minutes.
* With `--full`, it runs the whole set, which takes about twenty minutes: it
  builds everything, the Rust WASM builds included, and besides the steps of the
  everyday set it runs the whole conformance suite against the standalone binary
  and against the JS build, each as an update (`scripts/dev-conformance --update
  --sea` and `--update --js`), and regenerates the cases made from the `labs`
  fixtures at the `labs` commit the last import recorded
  (`scripts/dev-sync-labs-fixtures --recorded`, as CI runs it; see "Syncing the
  labs fixtures" below), checks the Rust `flan` against the JS and over long
  runs (`scripts/dev-check-rust`; see "Checking the Rust `flan` at length"
  below), compares the parser written in Flan with the built-in ones over
  made-up texts too, and runs every in-process bench case for a moment
  (`scripts/dev-bench --time=1`; see "Benchmarks in CI" below). An update must
  change nothing under `conformance/`: one which exits 0 and changes nothing is
  a run in which every case passed and the updater has nothing to update, so it
  checks all that a plain run does, and more. The fixture sync reads the sibling
  `labs` checkout, and is skipped, with a note saying so, where that checkout is
  absent or lacks the recorded commit.

### Checking the editor grammars

```
scripts/dev-check-editors
```

Runs the checks of the editor tooling's Tree-sitter grammars (see
`src/editors/README.md`), `src/editors/tree-sitter-flan/check-repo-flan.sh`,
`src/editors/tree-sitter-fval1/check-repo-fval1.sh`, and
`src/editors/tree-sitter-flan-case/check-repo-flan-case.sh`: each builds its
grammar under `out/`, runs the grammar's tests (corpus tests, and for Flan
and FVAL1 highlight tests), validates its queries, and parses the
repository's inputs in its syntax (the `.flan` files, the FVAL1 inputs of
the conformance suite, and the suite's case files), failing on any `ERROR`
or `MISSING` node. So a change to the syntax of Flan, of FVAL1, or of the
case files fails the check until the grammars follow it.

The three take a few seconds together, the parsers' compilation included, so
they are in the everyday set. What they need (the `editors` scope: the
Tree-sitter CLI, which `scripts/dev-install-deps` installs with no scope as with
`--editors`, and a C compiler) is checked with the rest before
`scripts/dev-check`'s first step. The C compiler is the one system tool the
scope adds, and a machine that builds the Rust tree has one already: Rust links
with it.

### Checking the parser written in Flan

<pre>
scripts/dev-check-flan-parser [--build] [--rust] [--files] [--generate] \
    [--seed=<i>n</i>] [--count=<i>n</i>] [--jobs=<i>n</i>]
</pre>

Compares the parser written in Flan, `src/examples/flan-parser/` (see
`src/examples/README.md`), with the built-in one of the JS `flan`, or with
`--rust`, of the Rust one, which is also what runs it. The two are to make the
same AST of each text, spans included, or to have the same error for it, at the
same place. So a change to the syntax, to the AST, or to a syntax error fails
the check until the parser in Flan has it too. It does the part named, or both:

* `--files` compares them over the `.flan` files of `src/` and `docs/`, and the
  programs of the conformance suite: its `.flan` files, and those on its command
  lines, many of which are malformed. The suite's are each parsed as one of the
  forms of program which `flanCode.parse()` has, taking turns, and any other
  file as every form. It takes about half a minute.
* `--generate` compares them over texts made from a seed: those which the
  generators of `scripts/dev-diff` make, `--count` from each (default 1000), and
  10 times that many of the repository's programs with a token or two of each
  changed, most of which are malformed. The forms take turns here too. `--seed`
  is by default today's date. The run states the command which repeats it. It
  takes a minute or less.

The Rust `flan` takes some four times as long as the JS one, unless it is a
release build.

There are no exceptions: any difference fails the check. The report has the
shortest ten texts with one, each with where it is from, the forms in which it
differs, where in the text that is, and what each parser has there: the two
values at the first place where the ASTs differ, or the two errors. The program
of `src/examples/flan-parser/`, which makes the comparison, can also be run by
hand on a text. A difference is settled by what the manual states: whichever
parser departs from it is fixed, and if the manual does not cover the point, the
parser in Flan is made to do as the built-in one does.

A text which is past a limit of the built-in parser, such as an array which is
too long, ends the run of the program there. It is counted as `not compared`,
and the rest have a run of their own. If it is the parser in Flan which stops,
the check fails.

### Continuous integration

GitHub Actions runs the checks of `scripts/dev-check` on Linux, by the
workflow `.github/workflows/ci.yml`:

* On each push to a pull request into `main` (and when one is opened or
  reopened): the everyday set, on the pull request merged with `main`, the
  merge commit that GitHub makes for it. A later push cancels the run it
  supersedes.
* On each push to `main`, which is to say after each merge: the full set, except
  the run of the conformance suite against the JS build.
* Once a day: the full set, on the head of `main`. The run is skipped, with
  a notice saying so, when the last scheduled run that was not cancelled was
  on the same commit, so a day with no merge costs nothing.

It runs on Linux only: macOS runners cost more than the project's budget
allows. So the paths taken only on macOS are exercised only by local runs:
`sandbox-exec` in the network check, the standalone binary's `codesign`,
`/usr/bin/time -l` in the CLI benchmarks, and the download of the
darwin-arm64 Node.

The run left out after a merge, `scripts/dev-conformance --update --js`, is
left for the daily run because it takes the longest of all the checks and
finds the least: the JS build
nearly always agrees with the standalone binary, which runs the whole suite
after each merge, as an update. The daily run repeats the rest as well, which
also turns up a check that passes only some of the time.

The results show as checks on the commit or the pull request, and in the
repository's Actions tab; the check `Result` stands for the whole set.

The workflow calls `.github/workflows/checks.yml`, which splits the set into
jobs that run in parallel, each on a runner of its own. Each job first runs
`.github/actions/setup`, which installs the system tools of the scopes the
job needs, runs `scripts/dev-install-deps` for those scopes, and runs
`scripts/dev-check-network`. Then the job builds what it needs and runs its
steps, with networking denied as it is locally:

* Lint: `scripts/dev-lint --js --docs`, with the runner's own Python.
* Typecheck: `scripts/dev-typecheck`.
* Unit tests (JS): `scripts/dev-test --node --browser`.
* Rust: `scripts/dev-lint --rust`; `scripts/dev-test --rust`; the whole
  conformance suite by the Rust `fvi` and `flan`, `scripts/dev-conformance
  --rust`; the suite's `flan` commands by the `flan` which collects garbage at
  every chance (see "Collecting garbage at every chance" below); and the manual's
  examples by the Rust, `scripts/dev-lint --rust-examples` (see "Command
  examples" below). They come after `scripts/dev-build --js --rust-gc-stress`
  with `--rust-native`, or outside the everyday set with `--rust`, and share one
  Cargo build. The WASM builds are built there, and nothing runs them.
* Editor grammars: `scripts/dev-check-editors`, with the runner's own C
  compiler.
* Parser in Flan: `scripts/dev-check-flan-parser --files` (see "Checking the
  parser written in Flan" above), after `scripts/dev-build --js`. Daily, it's
  over made-up texts too, and then, with `--rust --generate --count=300`, over
  some of those by the Rust `flan`, which is a debug build and so slower, after
  `scripts/dev-build --js --rust-native`. The seed is the number of the
  workflow's run, as it is for the comparison of the Rust with the JS (below),
  so running a failed job again tries the same texts. The job's log has the
  command which repeats the run.
* Site: `scripts/dev-build-site`, with the runner's own C compiler. The job
  fails on a problem in the Markdown or on a broken link.
* Conformance (standalone binary): in the everyday set,
  `scripts/dev-conformance --sea` with `--only=cli/` and with
  `--shell-only`; otherwise the whole suite as an update,
  `scripts/dev-conformance --update --sea`. The job fails if the update
  changes a file, so each merge also checks that the updater has nothing to
  update.
* Labs fixture sync, after a merge and daily:
  `scripts/dev-sync-labs-fixtures --recorded`, at the `labs` commit that
  `conformance/labs/provenance.json` records, which the job fetches. The job
  fails if the sync changes a file. A new commit of `labs` does not change
  the result; importing one is a change of its own.
* Conformance update (JS build), daily: the whole suite as an update,
  `scripts/dev-conformance --update --js`. The job fails if the update
  changes a file.
* Rust against JS, daily: `scripts/dev-check-rust --diff --sessions` (see
  "Checking the Rust `flan` at length" below), after `scripts/dev-build --js
  --rust-native`. Its seed is the number of the workflow's run, so that each
  day's run tries other programs and keys, and running a failed job again tries the same
  ones. The job's log has the command which repeats the run.
* Rust, long runs, daily: `scripts/dev-check-rust --growth --terminal`
  (likewise), after the same build, in a job of its own so that nothing else
  runs beside what it times.
* Bench smoke run, daily: every in-process bench case, each run for a
  moment, `scripts/dev-bench --time=1` (see "Benchmarks in CI" below).

Each job runs on one of GitHub's standard Linux runners, except that the job
a pull request waits for longest (Unit tests (JS), in the everyday set), and
the conformance update through the JS build in every set (51 minutes on a
standard runner), run on the runner that the repository variable
`FLAN_CI_PR_HEAVY_RUNNER` names, when it is set: a larger runner, which the
organization provides. It is billed by the minute, where the standard runners
cost a public repository nothing, so the other jobs keep to the standard ones,
and every job for a pull request from a fork runs on a standard runner.

Node is of the release line that the standalone binary holds (see "The
Node of the standalone build" below), the Rust toolchain is `rustup`'s
`stable`, and `wasm-tools` is the oldest supported version (see "WASM
tooling" above). The runs cache what `scripts/dev-install-deps` installs,
and Cargo's build output, keyed on the lockfiles. The install step checks
what a cache restored against the lockfiles as they stand, so a stale cache
costs time and nothing else.

To run a set by hand on the head of a branch, with no check for an earlier
run:

<pre>
gh workflow run ci.yml --ref <i>branch</i> [-f set=<i>set</i>]
</pre>

The sets are `everyday`; `main`, that of a merge; `js`, the run left out of
`main`; and `full`, all of them (the daily set, and the default).

### Benchmarks in CI

The workflow `.github/workflows/bench.yml` compares the speed of a change
with that of its base, as <code>scripts/dev-bench --baseline</code> does
locally (see "Benchmarking" below): in one job, on the runner that
`FLAN_CI_PR_HEAVY_RUNNER` names (or a standard one), it builds both trees and
runs the bench over them, each round alternating between the two, so that the
runner's variance falls on both alike. It never runs by itself. Start it by
hand for a pull request, which benches the pull request merged with `main`
against `main`, or for a ref against a base ref (`main` by default):

<pre>
gh workflow run bench.yml -f pr=<i>number</i> [-f only=<i>text</i>[,<i>text</i>...]] [-f rounds=<i>n</i>]
gh workflow run bench.yml -f ref=<i>ref</i> [-f base=<i>ref</i>] [-f only=...] [-f rounds=<i>n</i>]
</pre>

`only` is a list of `--only` filters, separated by commas, and `rounds` the
number of rounds (3 by default). By default, `only` selects the reading and
writing of the data formats, which matter most (see "Benchmarking" below),
`fvi`'s per-value loop over FVAL1 among them, with the filters `fvj1/`,
`fvj1-read`, `json-compact`, `json-indented`, `json-read`, `fval1-compact`,
`fval1-indented`, `fval1-read`, and `fvi-incremental`, which leave out the
memory cases of one long token. A change to how Flan is read or evaluated is
benched with `only=lang-`. Giving a pull request the label `bench`
starts it for that pull request too, on a standard runner if the pull request
is from a fork; a run started by hand does not make that distinction. The
comparison table goes to the run's summary, and, for a pull request, to a
comment on it, which a separate job posts, so that the job running the
change's code has no write permission.

Apart from that workflow, the daily run of the full set runs every
in-process bench case for a moment, `scripts/dev-bench --time=1`, as
`scripts/dev-check --full` does: its figures mean nothing, but a case that
can no longer run (an input past a limit of the implementation, say) fails
the run, where otherwise only a full bench run by hand would find it.

### Deploying the site

The workflow `.github/workflows/site.yml` builds the manual and the reference
as a site, with `scripts/dev-build-site` (see "Building the manual as a site"
below), and deploys it to GitHub Pages. It runs on each push to `main`, which is
to say after each merge, and does not wait for the checks of that push. To run
it by hand, on the head of `main`, the one branch which it deploys:

```
gh workflow run site.yml
```

It does nothing in a fork. It has two jobs, so that the one which runs the
repository's code has no write permission:

* Build: builds the site, and keeps it for a day as an artifact of the run.
* Deploy: deploys that artifact, in the environment `github-pages`, and runs
  none of the repository's code.

One run goes at a time. A later one waits for the run in progress to finish, and
takes the place of any other which is waiting, so the newest goes next.

It needs two of the repository's settings: the source of Pages is GitHub
Actions, and the environment `github-pages` allows deployment only from `main`,
so that no workflow on another branch can deploy. Where Pages is off, the Build
job succeeds and the Deploy job fails, with a message which says to turn it on.

When only the Deploy job has failed, re-run the failed job, within the day for
which the artifact is kept, or start a new run by hand. Re-running all of a
run's jobs makes a second artifact of the same name, and the deployment then
fails.

## Linting

```
scripts/dev-lint [--js] [--rust] [--docs] [--rust-examples] [--fix]
```

JavaScript: ESLint over the JavaScript trees under `src/` (`flan-js`,
`flan-js-wasm`, and `tester`; not the editor tooling's grammars), with the
configuration in `src/eslint.config.mjs`, run from its install in `out/lint/`
(made by `scripts/dev-install-deps`, from `scripts/lib/lint/package.json` and
its lockfile); nothing lands in `src/`. Paths (relative to `src/`) narrow the
run, and it is an error if one names nothing to lint. A warning fails the lint
as an error does, whatever the rule's level. It also checks that each `TODO` in
the shell scripts under `scripts/` names its person, as ESLint does in the
JavaScript (see "`TODO` comments" in the coding guidelines), and that the
package diagram's source, `docs/development/packages.dot`, is what the package
manifests make (see "Rendering the package diagram" below). And it checks that
Unicode's data files are the listed ones, all of one version (see "Checks" in
the [README](../../src/vendor/unicode/README.md#checks) of
`src/vendor/unicode`).

Rust: `cargo fmt --check` and `cargo clippy` with warnings as errors, and the
same check of each `TODO`.

Docs: six checks over the project's Markdown files (every `*.md` outside `out/`
and `archive/labs/`, whose files are copies of another project's), the example
files the manual ships beside them, and the doc comments of the system Flan
modules in `src/flan-system/` and of the skeletons there, which the reference is
made from, each a script in `src/tester/lint/`:

* `check-reference.js`: the reference can be made from those doc comments. It is
  an error if it cannot, as when a module has no doc comment, or exports a
  function whose arguments have no docs. A skeleton is also checked against the
  built-in members it declares, their values included, and an error names each
  difference (see "Skeletons" in the [Flan coding
  guidelines](./coding-guidelines/flan.md#skeletons)). A `core:` source which
  has built-in members and no skeleton is an error, and so is a built-in class
  which has none. The modules, and the built-in members, are those the built JS
  tree holds, so after changing a module, rebuild first, with
  `scripts/dev-build --js`; the skeletons are read from `src/`.
* `check-docs.js`: wherever the manual states something which each
  implementation has in its source too, the two are the same. The default
  palettes in `src/flan-js/std-tty/export/DefaultPalette.js`, and in
  `src/flan-rust/flan-tty/src/palette.rs`, must match the fenced records in
  `src/flan-system/core/tty.flan` byte for byte; and the reserved words of
  `src/flan-js/flan-ast/export/ReservedWords.js`, and of
  `src/flan-rust/flan-ast/src/lib.rs`, must be those of the table in
  `docs/flan/grammar.md`, in the same order; and the version of Unicode which
  [the
  manual](../../src/flan-system/skeletons/core/implementation.flan#the-unicode-version)
  states must be that of the data files in `src/vendor/unicode/`.
* `check-changelog.js`: every section of `CHANGELOG.md` is a release's,
  <code>## <i>version</i> (<i>date</i>)</code>: it has no section for
  unreleased changes (see "Historical records" in the
  [documentation guidelines](./documentation-guidelines.md#historical-records)).
* `check-links.js`: every relative link resolves, in the Markdown files, in
  those doc comments, and in the entries of the manual's catalog of runtime
  errors, which are made from the code (see "Building the manual as a site"
  below). A link's target must exist, relative to the linking file; a directory
  stands for its `README.md`, which must exist; an anchor must be one the
  target's headings make, by GitHub's rules. An anchor on the `.flan` file of a
  module or a skeleton must be that of an entry of something which the file
  declares, or of a section, on the reference's page which is made from it. The
  anchors of the catalog's page, `docs/flan/errors.md`, are those of the
  page with its entries, and a problem in an entry is reported at its problem's
  name and the line of `ProblemDocs.js` where its docs begin. Links inside code
  spans and fenced code are not links.
* `check-doc-paths.js`: every path of a doc which a file of the project names in
  plain text, as a comment does (`docs/development/building.md`), is that of a
  file or a directory which exists. This check reads every tracked file, of any
  kind, except the archive, the changelog, and the unit tests of the test
  tooling, whose paths are mostly made up. A path is one from the top of the
  project, or from the directory of the file. The few docs of `labs` which the
  project refers to by path are listed in the script.
* `check-examples.js`: the command examples, in the Markdown files, in those doc
  comments, and in the entries of the catalog, show what the commands do (see
  "Command examples" below), and `fvi` takes each example file under `docs/`: a
  value (`*.fval`, such as the style demo `docs/formats/style-demo.fval`)
  reads as FVAL1, and a program (`*.flan`) runs, its value written in `debug`
  form. They run against the built JS CLIs, so the docs check needs
  `scripts/dev-build --js` first, and reports it if not built. The interactive
  sessions among the examples need Python (see "Python" above).
  `--rust-examples` runs the same script against the native Rust CLIs, which
  `scripts/dev-build --js --rust-native` builds, with the JS that reads the docs.

The last check is that each conformance case's files are in their places (see
"Tidying the cases' files" below).

Build output, checked first whichever parts run: no tracked file is build
output (see "Philosophy" above), as one listing of the tracked files
(`git ls-files`) shows. Build output is a file in one of these places,
relative to the top of the project:

* `out/`: the build directory.
* A `node_modules/`, anywhere: what `npm` installs beside a `package.json` it
  is run next to. The project's own installs are under `out/`.
* A `target/` beside a `Cargo.toml`: Cargo's output, where Cargo runs without
  the project's `.cargo/config.toml`, which sends it to `out/rust-target` (see
  "Building" below).
* In a Tree-sitter grammar's directory (one with a `tree-sitter.json`): what
  `tree-sitter generate` writes there (`src/parser.c`, `src/grammar.json`,
  `src/node-types.json`, and `src/tree_sitter/`), and the library
  `tree-sitter build` writes there (`*.dylib`, `*.so`, `*.dll`, or `*.wasm`).
  The grammars' own scripts write them under `out/` (see "Checking the editor
  grammars" above).
* `src/editors/zed/grammars/`: the compiled grammars Zed writes into a
  directory installed as a dev extension. The extension is staged under `out/`
  instead (see `src/editors/zed/README.md`).

It names each such place that holds a tracked file, a directory once with the
number of its tracked files, and says what to do: untrack it
(`git rm -r --cached`), delete it unless it is under `out/`, and have whatever
wrote it write under `out/` instead.

`--js`, `--rust`, `--docs`, or `--rust-examples` runs just that part, after the
check of build output. With none of them, every part runs but for
`--rust-examples`, which needs the Rust to be built. `--fix` applies ESLint's
automatic fixes, runs `rustfmt`, and tidies the conformance cases' files; it
untracks no build output. See the coding guidelines under
`docs/development/coding-guidelines/` for what the rules mean.

### Command examples

An example block is a fenced block with the info string `console` (which
GitHub highlights as a shell session) whose first non-blank line begins with
`$ `. A block with no info string whose first non-blank line begins with `$ `
is an error, so that no example goes unchecked because it lacks the tag. So is a
`console` block whose first non-blank line does not begin that way. Each `$ `
line is a command, as typed at a shell (it continues over the following lines
while a quote is open or a line ends in a backslash), and the lines after it, up
to the next command or a blank line, are what the terminal shows: stdout and
stderr together. In those lines, `...` elides any text, line breaks included.

The check runs each example block as one shell session, in a fresh empty
directory with empty stdin, under the conformance harness's environment (see
"The harness" in `conformance/README.md`), whose command lines start with just
`PATH` and `HOME`, with `fvi` and `flan` those of the implementation under test:
the JS for `scripts/dev-lint --docs`, and the Rust for `--rust-examples`. So an
example shows what is the same in both. Since the commands of a block share the
session, an exit status is shown as it would be by hand, with `$ echo $?`. Color
is shown through `| cat -v` or `| fvi --read-format=string:whole-file`, as a
person would see it.

So an example is self-contained when its input is a here-string, a
`--read-value`, or `--no-read`. One that depends on the host (files it does
not provide, a real terminal, the environment, the version) is marked by an
HTML comment on the line before its block, which the rendered page does not
show:

```
<!-- examples: skip: reads files the page does not provide -->
```

The reason is required. A marker skips its whole block, so a page puts
host-dependent examples in a block of their own. The check reports how many
examples it ran and skipped.

#### Interactive sessions

An example whose command is just `flan` is a transcript of an interactive
session (see "Interactive session" in the
[`flan` page](../tools/flan.md#interactive-session)):

```console
$ flan
> const add = fn (x, y) => x + y
> add(2, 3)
5
> fn twice(x) {
|   return add(x, x)
| }
> twice("a", "b")
(entry #4):1:1-15: Function `twice` takes 1 argument; got 2.
```

* An entry starts on a line beginning with `> `, and each further line of it
  begins with `| ` (or is just `|`, for an empty line). What the entry prints
  follows it, as in any other example.
* The transcript leaves out the line which `flan` prints as it starts, and it
  has no `/exit`: the session is over when the transcript is. An entry which
  ends the session fails the check.
* As with any example, a blank line ends the transcript, and the next command of
  the block, if it is `flan`, starts a new session.
* In what an entry prints, `...` elides any text, as in any other example. It
  is how to show output which has a blank line in it, or a line beginning with
  `> `. In an entry itself, `...` is not an elision but Flan's own `...`.

The check types the entries, each as a paste followed by Enter, into a `flan`
running in a pseudo-terminal 80 columns wide, with `NO_COLOR` set, and compares
the transcript. An entry has 30 seconds to finish. A failure is reported at the
line of the first entry whose output differs.

## Building

```
scripts/dev-build [--clean] [--js] [--rust | --rust-native] \
    [--rust-gc-stress] [--release] [--sea]
```

JavaScript: assembles `src/flan-js` as a Node-resolvable tree under
`out/flan-js` and copies `src/tester` to `out/tester`. Nothing in `out/`
points back at `src/`. `scripts/dev-install-deps` installs the `npm`
dependencies of both, not the build: before building, the build writes each
tree's manifest and checks the install against it and the lockfile (see
"Dependency versions"; a changed dependency is reported as a missing
prerequisite, and never leaves a stale tree; see "Scopes" for what each side
needs).

### Package layout

`src/flan-js` is a set of packages under the umbrella name `@this`
(`@this/fval-syntax`, `@this/fvi`, and so on; see the JavaScript coding
guidelines for what a package contains). The build makes them resolvable the
ordinary Node way: each package is copied to
<code>out/flan-js/node&#95;modules/@this/<i>pkg</i>/</code>, and a generated
`out/flan-js/package.json` (named `flan-js-build`) carries the packages'
external dependencies, if any, which the install step satisfies before the build
copies the packages in (so `npm` never sees them as extraneous; an install that
does run removes them, and the next build puts them back). The umbrella name is
defined once, in `scripts/lib/dev-common.sh`, and the source writes `@this/`
literally, so a distribution that renames it is a mechanical rewrite.

### Dependencies

The library has one external runtime dependency, `@noble/hashes`,
which `@this/sha256` falls back on for SHA-256 where the host has no
implementation of its own (under Node it uses `node:crypto`). It is allowed
because cryptographic code should come from a well-tested, widely trusted
source rather than be written here. A further cryptographic primitive takes
the same shape, which is that of `base/content-hash` in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project: a module that picks
the best implementation available as it loads (the host's, such as
`node:crypto` under Node) and otherwise falls back on the matching Noble
package (`@noble/hashes`, `@noble/ed25519`, and so on). The project otherwise
keeps to the ECMAScript built-ins, and to data of its own for what those would
take from the host's version of Unicode (see "Runtime neutrality" in the
[JavaScript guidelines](./coding-guidelines/javascript.md#runtime-neutrality)).

Each package's `package.json` declares its own external dependencies, the tree
manifest collects them, and the typechecker's install in `out/typecheck/` has
the same ones beside the compiler so that the copied source resolves them.

`out/flan-js/bin/fvi.js` and `out/flan-js/bin/flan.js` are generated
two-line runners that import the CLIs from `@this/fvi` and `@this/flan-cmd`; they
are the stable paths that `scripts/dev-conformance` and the manual's examples
use.

The build also embeds the system Flan programs
(`src/flan-system/programs/*.flan`) in the built `@this/flan-system`
package, as `generated/programs.js`, and the system Flan modules in the
built `@this/flan-exec`, which serves them: the internal ones
(`src/flan-system/*.flan`, the `sys:` sources) as `generated/sys-sources.js`,
and those of the `core:` sources written in Flan
(`src/flan-system/core/*.flan`) as `generated/core-sources.js` (all by
`src/tester/build/generate-flan-system.js`), so every build carries them;
none of those files is ever in the source tree. See "System Flan" in the
[implementation notes](./implementation-notes.md#system-flan). In the same
way it writes the build's name (`flan-js`) and version (the umbrella
package's, `src/flan-js/flan/package.json`) into the built
`@this/std-builtins` package, as `generated/build.js`
(`src/tester/build/generate-build-info.js`), which `core:implementation`'s
`build` record holds. And it makes the library's Unicode data from Unicode's own
files, in [`src/vendor/unicode/`](../../src/vendor/unicode/README.md), into the
built `@this/unicode` package, as `generated/data.js`
(`src/tester/build/generate-unicode.js`), so that no build takes that data from
what runs it.

Rust: builds the workspace in `src/flan-rust` natively and for
`wasm32-wasip2`. Cargo's own output goes to `out/rust-target`, as the
project's `.cargo/config.toml` sets. That file is at the top of the project,
not in the workspace, because Cargo looks for its configuration in the
directory it is run from and in each directory above it, not beside the
manifest it is given: so `cargo` run by hand from anywhere in the project
(from the top with `--manifest-path`, in the workspace, or in a crate) writes
there too, and makes no `target/` in the source tree. The build collects the
deliverables in `out/flan-rust/`: `flan` and `fvi` (native CLIs), `fvi.wasm`
(the CLI for `wasmtime`), and `flan.wasm` with its extracted `flan.wit`.
`--rust-native` builds only the two native CLIs, which needs no WASM tools.
Cargo runs offline and never changes the workspace's checked-in `Cargo.lock`,
using the crates that `scripts/dev-install-deps` fetched into its cache; the
build checks for them first.

The Rust is built in one of two ways, the native deliverables and the WASM ones
alike. Either way they go to `out/flan-rust/`, so what is there is whichever was
built last:

* Without `--release`, a **debug build**, as with Cargo itself. It is faster to
  build, above all after an edit, and it checks for its own defects at run time:
  an integer overflow or a failed `debug_assert!` ends it with a panic. It is
  optimized only a little, and the evaluator not at all (`[profile.dev]` in the
  workspace's `Cargo.toml`), and has no other advantage for whoever runs it.
* With `--release`, a **release build**, optimized as the workspace's
  `Cargo.toml` says (`[profile.release]`). This is the one to use, and the one to
  time: the speed of a debug build is not a measure of the speed of the Rust.

`--release` goes with `--rust`, `--rust-native`, or `--rust-gc-stress` (see
"Collecting garbage at every chance" below), or with no option that selects what
to build. It is an error where the options leave the Rust out (as `--js` or
`--sea` by itself does). The scripts which run what is in `out/flan-rust/`, such
as `scripts/dev-conformance` and `scripts/dev-check-rust`, take either build,
and their own `--build` makes a debug one.

`--js`, `--rust`, `--rust-native`, or `--rust-gc-stress` builds just that.
`--clean` first removes everything in `out/` except what
`scripts/dev-install-deps` installed there, so a clean build needs no network
either. `scripts/dev-clean` removes all of `out/`, installed dependencies
included; run the install step again after it.

### Standalone binary

```
scripts/dev-build --sea
```

Builds `out/node-sea/fvi` and `out/node-sea/flan`, a standalone `fvi` and
`flan` that run with no Node installation: each a Node [single-executable
application](https://nodejs.org/docs/latest-v26.x/api/single-executable-applications.html),
which is a copy of a `node` binary with the CLI injected. The build
(`src/tester/build/build-sea.js`) bundles each of `out/flan-js`'s CLIs
into one ES module with esbuild (baking the version in, since the binary
carries no package manifest), writes the SEA configuration, has Node build the
executable, and on macOS re-signs it. It is opt-in (`--sea` implies `--js`)
because each result is the size of Node itself, about 140 MiB.

`scripts/dev-conformance --sea` runs the conformance suite against the binary.

#### The Node of the standalone build

The `node` that builds the SEA is the one copied into it, and it is not the
running Node: it is the official build of one named version, 26.13.1, for the
host platform and architecture. So the binary is the same whatever Node the
dev scripts run on; one build of Node both prepares the application (with its
code cache) and holds it, as Node requires; and it is a build compiled with
SEA support, which the Homebrew build of Node is not. The running Node only
bundles the CLI and starts that `node`.

`src/tester/build/SeaNodeRelease.js` names the version and holds the SHA-256
of its archive for each platform the standalone build supports: macOS and
Linux, each on arm64 and x64. `scripts/dev-install-deps` downloads the
archive for the host from `nodejs.org`, checks it against that checked-in
SHA-256 (and against nothing fetched with it; a mismatch is an error, and
nothing is kept), and keeps the `node` from it under
`out/node-sea/node-dist/`, where the build uses it
(`src/tester/build/sea-node.js` does the download, and finds the `node` for the
build). The build itself reaches no network.

The version is changed when there is a reason to change it, and not to keep
it current: a security fix that matters to the binary (which reads files and
its arguments, and opens no connection), a feature the project comes to
need, or the release line nearing the end of Node's support for it. The
version stays within a line that Node still supports. To change it:

* Set `VERSION` in `SeaNodeRelease.js`, and each entry of `ARCHIVES` to the
  SHA-256 that
  <code>https://nodejs.org/dist/<i>version</i>/SHASUMS256.txt</code> lists for
  <code>node-<i>version</i>-<i>platform</i>-<i>arch</i>.tar.gz</code>.
* Check those against something other than that file as fetched once. Verify
  the file's signature with `gpg`, which this one step needs (it is not
  among the prerequisites, since no build or check uses it), against Node's
  release keys as the `nodejs/release-keys` repository on GitHub publishes
  them (`gpg/pubring.kbx`), in a keyring home made for the purpose:

  ```
  gpg --homedir <dir> --no-default-keyring --keyring <pubring.kbx> \
      --output signed.txt --decrypt SHASUMS256.txt.asc
  ```

  The signer it names must be one of the releasers that Node's `README.md`
  lists, and each entry of `ARCHIVES` must be the one `signed.txt` gives.
  Also fetch each archive and compute its SHA-256; and on macOS, check that
  the `node` in each macOS archive is signed by Node's developer identity
  (`codesign --verify --strict` on it, and `spctl -a -t exec -vv` names the
  signer).
* Change the version in this section, run `scripts/dev-install-deps`, and
  run `scripts/dev-check --full`.

## Testing

<pre>
scripts/dev-test [--build] [--node] [--browser] [--rust] [--tree=<i>name</i>]
</pre>

Runs the unit tests three ways:

* Under Node, with Jest, via `out/tester/jest.config.mjs`, on each built JS
  tree (default: `flan-js` and `tester`, the test tooling's own tests). A
  product tree's tests are found inside its assembled packages, under
  <code>node&#95;modules/@this/<i>pkg</i>/test/</code>.
* In headless Chromium, via Playwright: `out/tester/browser/build-bundle.js`
  bundles the tree's `*/test/**/*.test.js` with a small Jest-compatible harness
  (see `src/tester/README.md`), and `run.js` drives the page and reports.
* `cargo test` and `cargo test --release` in the Rust workspace, the latter
  without the link-time optimization of the release build, which would be done
  again for each test program, and changes nothing which the tests check. The
  conformance suite can be run on the release build itself (see "Building").

`--node`, `--browser`, or `--rust` selects runs; <code>--tree=<i>name</i></code>
(repeatable) selects JS trees; `--build` runs `scripts/dev-build --js` first,
for the JS runs (`cargo test` builds what it tests, in both debug and release
profiles). The same JS test files run
in Node and in the browser, so write them to Jest's API and stay within what the
browser harness supports.

## Typechecking

```
scripts/dev-typecheck [--update-baseline]
```

The JavaScript is plain JavaScript, but the TypeScript compiler checks its
JSDoc types. The script copies `src/flan-js` and `src/tester` into
`out/src-for-typecheck/`, writes a `tsconfig.json` beside them (with the
`@this/*` and `flan-tester/*` path mappings, and a declaration for the
build-generated conformance module), writes the modules of system Flan
sources into the copy as the build does, and runs the compiler from its
install in `out/typecheck/` (made by `scripts/dev-install-deps`) with
`checkJs`. The script touches nothing in `src/`, and no TypeScript syntax
appears in the source.

`src/tester/typecheck/filter-diagnostics.js` filters the diagnostics. A
diagnostic is kept, and fails the check, unless it is in a suppressed category:
a pattern each instance of which only a cast or a redundant guard in the source
would fix, suppressed as a whole rather than annotated at each instance. The
suppressed categories, each explained in that script's header, are: the
`typeName`-dispatch pattern (a member of a specific value class used, on a value
typed `BaseFabricValue`, after the type has been checked by name), and
nullability the compiler cannot see past (a `catch` binding, `codePointAt()`).
A property that exists on no value class, a missing property on any type other
than `BaseFabricValue`, a wrong argument in library code, and a wrong JSDoc
annotation are all kept.

A deliberate type error in a test (a wrong argument passed to assert that the
library rejects it) is marked where it is, with <code>// @ts-expect-error:
<i>reason</i></code> on the line before it. The compiler reports such a
directive when its line has no error, and that report is kept, so a directive
cannot outlive its error. The script also scans the source for `@ts-` directives
and keeps a problem for each one that is not a `@ts-expect-error` with a reason
in a test file.

If the compiler itself fails, so does the check, since the code may not have been
checked: the compiler is missing, or crashes, or reports an error with no place
in a file, as it does for a problem with its configuration.

The suppressed counts are ratcheted: `scripts/lib/typecheck-baseline.json`
records them, and a category that grows fails the check, so a new instance
cannot hide in a suppressed category. A deliberate increase is recorded with
`--update-baseline`.

## Conformance

<pre>
scripts/dev-conformance [--build] [--js] [--rust] [--wasm] [--sea] \
    [--only=<i>text</i>] [--only-file=<i>path</i>] [--xfail-file=<i>path</i>] \
    [--xfail-update] [--flan-only] [--gc-stress] [--shell-only] \
    [--jobs=<i>n</i>] [--timeout=<i>seconds</i>] [--fvi=<i>path</i>] \
    [--flan=<i>path</i>] [--update]
</pre>

Runs the conformance cases in `conformance/` against the built implementations,
by default all three: the JS `fvi` and `flan`, the native Rust ones, and the
Rust `wasip2` `fvi` under `wasmtime`, which has no `flan`, so that its run skips
the commands which use one. <code>--fvi=<i>path</i></code> runs against any
other executable instead, with <code>--flan=<i>path</i></code> naming its `flan`
binary. <code>--only=<i>text</i></code> restricts the run to cases whose case
file's path contains the text (an area path such as `fval1/types/float/` or a
group such as `fvj1/` is the usual choice); <code>--only-file=<i>path</i></code>
restricts the run to the case files or single commands listed one per line in
_path_ (either an exact case file path, or <code><i>path</i>:<i>line</i></code>
selecting the command whose `$` begins on that 1-based line; `#` comments and
blank lines are ignored); <code>--xfail-file=<i>path</i></code> marks the
commands listed in _path_ as expected to fail, in the form which "The list of
expected failures" below describes (an expected failure counts as
`expected-fail` only when the command exits normally with an unsupported-feature
diagnostic — `not supported yet` on stderr, or on stdout when the command has
`2>&1`, or a non-zero exit with empty stderr when the command has `2>/dev/null`;
abnormal failures such as timeouts, signal kills, or panics, non-unsupported
failures such as wrong answers, and listed commands that pass as
`unexpected-pass` all fail the run); `--flan-only` runs only `flan` commands (by
default against the JS and native Rust implementations, or the chosen `--js`,
`--rust`, `--sea`, or `--flan` implementations); `--shell-only` restricts the
run to the command lines that the in-process run (see below) skips, which only a
real shell checks; <code>--jobs=<i>n</i></code> sets how many processes run at
once (by default, as many as Node's `os.availableParallelism()` reports); and
<code>--timeout=<i>seconds</i></code> sets the per-command timeout before the
command's process group is killed and reported as timed out (default `60`; `0`
disables the timeout; positive values must round to at least `1` ms and fit in a
32-bit signed millisecond timer, i.e., `0.0005` to `2147483.647` seconds).
`--build` runs `scripts/dev-build` first, with `--js` (the runner is part of the
JS build), and `--rust`, `--rust-gc-stress`, and `--sea` as the run needs.

The runner is `src/tester/conformance/run-cli.js`; it runs each case's
command line through a real shell under the harness contract that
`conformance/README.md` specifies, with the chosen implementation as `fvi` and
`flan`.
Every implementation is checked with this one runner, and is complete when it
passes every case. As it goes, it writes a line every ten case files done,
<code>Working... <i>n</i> of <i>m</i> files done.</code>, the plain run and
`--update` alike. Then it reports any failing case with its file
and line, the command line, the exit status, and the expected and actual
stdout and stderr. Note that an `fvi` which fails every input with exit
status 1 passes every case that expects exactly that status; the cases that
expect output are the positive controls.

`--update`, with exactly one implementation option, rewrites the case files'
expectations to what that implementation produced, touching nothing else in
them; `conformance/README.md` ("Updating expectations") states exactly what is
rewritten and what is kept for review. It exits with status 1 if it kept
anything, as a run with a failing case does. Use it when a code change warrants
new expectations, and review the result with `git diff`.

The same cases also reach the unit tests, in Node and in the browser, via the
generated module `out/tester/conformance/generated/files.js` and the parser
`CaseFile` (see `src/tester/README.md`), so that a library can be checked
against them in-process, without going through its CLI: the in-process run
recognizes the one shape of command line `conformance/README.md` documents
for it, runs it through the library's `Fvi.run()`, and skips any other.

### The list of expected failures

`src/flan-rust/conformance-xfail.txt` lists each command of the suite which fails
with the Rust `fvi` or `flan` because it needs something that the Rust does not
support yet, with the first such thing. It is empty while there are none.
`scripts/dev-conformance --rust` takes that file as its `--xfail-file` unless it
is given another, and so fails on a command which fails and is not listed, on a
listed one which fails in any other way than by reporting something as not
supported yet, and on a listed one which passes.

Each entry is a line:

<pre>
<i>case file</i>: <i>start of the command</i> &#91;<i>id</i>&#93; <i>reason</i>
</pre>

The id is made from the whole text of the command (with `.2` and so on after it
where the file has the same command again), so an entry stays as it is when the
case file changes around the command. The start of the command is for a reader.

Entries are not written by hand. After a change to the Rust which makes commands
pass, or one to the suite which adds or changes commands that the Rust cannot
run yet, this writes the list again from a run:

```
scripts/dev-conformance --rust --xfail-update
```

A command which passes leaves the list, and so does one which the suite no
longer has. One which fails by reporting something as not supported yet is
written with that as its reason, whether or not it was already in the list. Any
other failure is reported as usual, and is not added. With `--flan-only` or
<code>--only=<i>text</i></code>, the entries of what the run leaves out stay as
they are. The review is `git diff`.

A merge conflict in the list is resolved by the same command, run with the
conflict in place, once the Rust is built from the merged source: it takes the
entries of both sides, and keeps those which still hold.

### Collecting garbage at every chance

```
scripts/dev-build --js --rust-native --rust-gc-stress
scripts/dev-conformance --rust --flan-only --gc-stress
```

The Rust `flan` collects its own garbage, and its code has to tell the collector
of each value which is still to be used. If the code fails to do so for a value,
the value is lost only if a collection happens just then, so a run rarely shows
the mistake. The `flan` which this builds, with the Cargo feature `gc-stress`,
collects at every chance it has, and never reuses the place of what it
collected. So such a value is gone at once, and a program which goes on to use
it ends with a panic. If the mistake is about a vat, the vat ends too early
instead, which shows as an error in what the program writes.

There is no such `fvi`, so the run is of the suite's `flan` commands. Those which
pipe what `flan` writes into an `fvi` have the usual one.

It's a build of its own, rather than something which an environment variable
turns on, so that no other build can be made to do this, and because the suite
gives its commands an environment without the variables that it was run with.

The suite covers only some of the ways in which code can hold a value while
something else is evaluated. The unit test
`collection_keeps_what_is_still_to_be_used` of `flan-exec` goes through them on
purpose. When you write code which holds a value in a new way, add that way to
the test.

### Tidying the cases' files

<pre>
scripts/dev-tidy-conformance [--check] [--only=<i>text</i>]
</pre>

Puts each case's files where the suite's placement rule has them, beside the
case file or inline in it; `conformance/README.md` ("Where a case's files go")
states the rule. So a new case can be written as a single file, with all its
files inline, and then tidied. Where the rule leaves a choice, in a case whose
files are each a single line, the script puts them inline. It leaves the
generated cases under `conformance/labs/` alone. A second run changes nothing.

The form of a case follows its files. One whose first file moves out becomes a
directory, so that <code><i>case</i>.case.txt</code> is then
<code><i>case</i>/main.case.txt</code>. One whose last file moves in, or which
is a directory with only a case file, becomes a single file.

A file that moves keeps its name and its exact bytes. In the case file, only
the moved sections and the blank lines next to them change: comments stay where
they are, so check that one which introduced a moved file still reads well. A
file which moves inline goes after the header comment, or at the top of a case
file which has none.

Before it writes anything, the script parses each case as it would become, and
checks that its files, commands, and expectations are the same, and that the
case file keeps every other line. If any case has a problem, the script reports
it, changes nothing, and exits nonzero. Besides a malformed case or a misplaced
file (under `conformance/labs/` too), a problem is a section that must move when
its name is not one that a file beside the case file may have, or when there is
a different file of that name there already. If a file cannot be written, the
script stops there. Nothing is lost, and running it again finishes the work. A
run which is killed may also leave a temporary file, `.main.case.txt.tidying`,
which the script and the suite then report; delete it.

`--check` changes nothing, and instead reports each case which the script would
change, exiting nonzero if there is one; `scripts/dev-lint --docs` does the
same. <code>--only=<i>text</i></code> restricts the run to case files whose path
contains the text; it is an error if there is none. Review a run with `git
diff`.

### Syncing the labs fixtures

<pre>
scripts/dev-sync-labs-fixtures [--labs=<i>dir</i>] [--ref=<i>git-ref</i> | --recorded]
</pre>

The areas `conformance/labs/fvj1Fixture/` and `conformance/labs/hashFixture/`
are generated from the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's two conformance
fixtures, copies of which are kept beside them (`fvj1-fixture.json` and
`hash-fixture.json`) as the record of exactly what was imported. This script
does the whole import: it reads both fixtures from a committed state of the
sibling `labs` checkout (`--labs`, by default `../labs` beside this project's
repository; `--ref`, by default `origin/main`, so fetch first to import the
latest), writes the copies, writes `provenance.json` beside them (the `labs`
commit and date, and each copy's path within `labs`, SHA-256, and case count),
and regenerates both areas through the converters against a fresh `--js` build.
It is idempotent at a given ref. `--recorded`, in place of `--ref`, reads the
commit that `provenance.json` already records, and records the ref it names
again, so that it changes nothing unless the importers' output has changed:
the check that `scripts/dev-check --full` and CI make of the importers. The
converters list what they skip and fail on a finding (an error or a re-encoding
which the fixture states and the JavaScript `fvi` does not give, and which is
not among the known differences); see `conformance/README.md`.

### Rendering colored output as an image

<pre>
scripts/dev-render-png --out=<i>png</i> [<i>option</i>...] [<i>file</i>]
</pre>

`scripts/dev-render-png` renders ANSI-colored text, such as colored `fvi`
output piped in or given as a file, as a PNG:
`src/tester/docs/render-ansi-png.js` turns the SGR subset `fvi` emits at every
depth into HTML, as the site does (`src/tester/site/AnsiText.js`), and has
headless Chromium take a screenshot of it (the script checks that the tester's
dependencies and Playwright's Chromium are installed). Options set the page
background and the color of unstyled text (`--background`, `--foreground`, as
`#rrggbb`), the font size (`--font-size`, pixels), and the device scale factor
(`--scale`). Nothing in the build uses it: it is for making an image of colored
output by hand.

### Rendering the package diagram

```
scripts/dev-render-graph
```

[Package dependencies](./packages.md) shows how the JavaScript packages depend
on one another. `src/tester/lint/package-graph.js` reads each package's
`package.json` under `src/flan-js/` for its `@this/*` dependencies, takes
the transitive reduction of that graph, and writes it as DOT to
`docs/development/packages.dot`; `scripts/dev-render-graph` runs it and then
renders the DOT to `docs/development/packages.svg` with Graphviz compiled to
WASM (the `@viz-js/viz` package of the tester's `npm` tree, so its version is
pinned with the rest; a Graphviz installed on the system is not used). Re-run
it after a change to any package's `@this/*` dependencies, and commit both
files. `scripts/dev-lint` runs the same generator with `--check` and fails if
the committed DOT differs from what it makes; it does not check the SVG, whose
exact text depends on the renderer's version.

### Building the manual as a site

```
scripts/dev-build-site
```

Builds the [manual](../README.md), with its
[reference](../../src/flan-system/), as a static HTML site, in `out/site/`, with
`src/tester/site/build-site.js`. To read it, open `out/site/index.html` in a
browser; it needs no server. It builds what it needs first, the JS tree
(`scripts/dev-build --js`) and the editor tooling's grammars, so it is the one
command to run. It takes a few seconds, and the same input makes the same files.

* **Pages.** The manual's Markdown is all of `docs/` except its list of pages,
  `docs/README.md`, and the docs of `docs/development/`. Each file has an HTML
  page at the matching path (`docs/flan/blocks.md` is `flan/blocks.html`), a
  `README.md`'s being its directory's `index.html`, and the top-level
  `README.md` is the front page. The pages of the reference are made from the
  doc comments in `src/flan-system/`, those of the system Flan modules and of
  the [skeletons](./coding-guidelines/flan.md#skeletons): one for each import
  source (`core/tty.html`, `sys/ttyPolicy.html`), one for each built-in class
  (`core/base/Int.html`), and an index (`core/index.html`). The repository has
  none of those pages. The entries of the manual's [catalog of runtime
  errors](../flan/errors.md#runtime-error-catalog) are made from the built code
  too, `ProblemCatalog` and `ProblemDocs` (in `src/flan-js/error/export/`), by
  `ErrorCatalog.js`, and are put on their page in place of the paragraph which
  links to them on the site, by its URL; the repository has no copy of them
  either. A paragraph which is nothing but a link to a value (`.fval`) or a
  program (`.flan`) beside a page of the manual is a style demo, as on the page
  of [styled output](../formats/styled-output.md#the-demo-renderings): the site
  shows it in each default palette, as colored text, which the built `fvi`
  writes (a value as FVAL1, with its prefix, and a program's value in `debug`
  form) at the depth `rgb` and the width 80, with the palette's `default` given
  a background which suits it (see `StyleDemo.js`).
* **Navigation.** The site has one list of its pages, those of the manual and of
  the reference alike, [`docs/README.md`](../README.md). The navigation at the
  side of each page is made from it, with its labels, and so are the links at
  the page's end to the previous page and the next. It shows what is under a
  page on that page and on those under it. A new page needs an entry there, as
  does a new module or built-in class, which has a page of the reference: the
  script exits with status 1 if a page has no entry, or more than one, or if an
  entry's page is not there. An item is just a link, for a page, or just text,
  for a group of pages which has no page of its own. Wherever the navigation
  shows a group, it shows what is in the group too. A group does not affect the
  paths of the pages in it.
* **Links.** A link from one page to another is relative, so that the site can
  be served from any path, and a link to any other file is to that file on
  GitHub, on `main`. A link to the `.flan` file of a module or a skeleton, in
  the manual or in a doc comment, leads to the page of the reference which is
  made from it, and one to the directory, `src/flan-system/`, to the reference's
  index. A link to a page by its URL on the web, under
  `https://commonfabric-offcuts.github.io/flan/` (`SITE_URL`, in
  `SitePaths.js`), is made relative too, so that the top-level `README.md`,
  which is read on GitHub and as the front page, can link to the site. The
  script checks every link and anchor of the pages it built, and exits with
  status 1 if one is broken. Each page also has a link to the repository, in its
  header, and one to what it is made from, at its end: its Markdown, or for a
  page of the reference, its module, its skeleton, or both.
* **Highlighting.** Flan and FVAL1 are highlighted by the [editor
  tooling](../../src/editors/README.md)'s Tree-sitter grammars, each block of
  the Markdown by its info string (see "Form" in the [documentation
  guidelines](./documentation-guidelines.md#form)), as are the entries of an
  [interactive session](#interactive-sessions), the program given to a command's
  `--eval`, and signatures and type declarations, which are not Flan, by
  highlighting similar text which is (see `TypeNotation.js`). Code which does
  not parse is shown plain. For each kind of block, the script prints how many
  pieces of code are highlighted, and how many are plain.
* **Markdown.** The script reads the Markdown which the docs use, in files and
  in doc comments, and stops with an error at a construct which they do not.
  Text which Markdown surely takes as something other than what its author meant
  is a problem: a line of a paragraph which begins with `>`, a backslash before
  a backtick in a code span, a `|` in a code span in a table (write `\|`), or a
  `<name>` meant as text. The script lists every such problem, with its line
  (that of the `.flan` file, for a doc comment), and exits with status 1 if
  there is one.

## Benchmarking

<pre>
scripts/dev-bench [--build] [--time=<i>ms</i>] [--only=<i>text</i>] [--warm=<i>text</i>] \
    [--styled] [--dump=<i>dir</i>]
</pre>

What matters most is the speed of reading and writing the data formats, the
interchange ones above all (FVJ1 and JSON, then FVAL1): a change must not
slow those, and a row of theirs that moves beyond the spread is worth
rerunning and explaining. Reading and evaluating Flan matters much less: it
need only be reasonably performant, which is to say not particularly
noticeable at human timescales for a program of modest size. For the code
which reads Flan, clarity and readability count for far more than speed. So
the `lang-*` rows are read for large changes, and a few percent on one of
them is not worth chasing, least of all at a cost to how the code reads.

Runs the JavaScript benchmarks against the built tree `out/flan-js`. A
package's benchmark cases live in its `bench/` directory, beside `test/`, as
<code><i>Subject</i>.bench.js</code> files that each export `CASES`. A writing
case has a name, whether it is the styled path, and a function that writes a
value; those are the writers: FVAL1 compact and indented
(`@this/codec-fval1`), FVJ1 (`@this/codec-fvj1`), and JSON compact and
indented (`@this/codec-json`). A reading case (`kind: 'read'`) has a name, a
function that writes the text it reads (once, before timing), optionally a
function that prepares that text (to UTF-8 bytes, say), and a function that
reads it back; those are the readers of the same formats, with each `errors`
read option (`-read` located, `-read-minimal`), and reading bytes as `fvi`
does, in 64 KiB chunks through the UTF-8 decoder (`-read-bytes`); and
reading a document as a Flan program (`@this/flan-parse` and
`@this/flan-exec`), one expression per value, parsed and evaluated, with each
value written as its literal (`lang-literal-read`) or as a computed value, every
array element and
record value parenthesized (`lang-computed-value-read`); and `fvi`'s
per-value loop (`@this/fvi`), run in-process over a document's FVAL1 bytes as
stdin, with every identifier string written as a symbol, evaluating `it`
against each value and writing each result compact (`fvi-fval1-compact`) or
indented (`fvi-fval1-indented`), each made whole and then written, and the
same written as it is made (`--incremental-writes=on`; `fvi-incremental-compact`
and `fvi-incremental-indented`, named apart so that a `--warm` or `--only` of
`fval1-` does not run them beside the others), and each written compact and
styled, in color, as `fvi` writes to a terminal (`fvi-styled-compact`),
timing all of `fvi`'s work but the system calls.
Hashing with `.hash(@fid1)` (`@this/hash-fid1`, as `hash-fid1`) is another, timed
over the values read back from compact FVAL1 (whose megabytes it reports),
each value of a stream hashed on its own, as `fvi` hashes them; and hashing
with `.hash(@flan)` (`@this/hash-flan`, as `hash-flan`) likewise, beside it.
Each case
is timed over six generated documents: a record-heavy array; an array of
numbers; an array of long strings; a stream of small values, written one
at a time, and read as one text of one value per line; a record-heavy
array like the first whose keys are tags (`Tag@1`, `com.example.Thing@2`)
rather than identifiers; and an array of records as content-addressed,
signed data has them (`binary`), each with hashes, `blob`s (32-byte keys, a
64-byte signature, a nonce of tens of bytes), and integers of 64 to 512
bits, and one record in a hundred with an attachment of a few kilobytes.
JSON has no form for `blob`s, hashes, or integers, so the JSON cases report
the last as skipped. Each case reports
megabytes of text (UTF-8, written or read) per second, values per second
(every value counts, however deeply nested), and milliseconds per document.
A call case (`kind: 'call'`) is a micro-benchmark of a single function, not
timed over the documents: it has its own named inputs, and a function that
calls the code under test a given number of times on one of them (1000 per
timed run, unless the case sets fewer as `callsPerRun`); each input is timed
on its own, and reported in nanoseconds per call. Those are the tag syntax
predicates (`@this/util`'s `TagSyntax`, as
<code>tag-syntax-<i>predicate</i></code>); parsing a Flan program dense with
identifiers (variables, getter calls, and method calls, with names of one or two
characters, of typical lengths, and of the longest an identifier may be),
without evaluating it (`lang-identifier-parse`); and the terminal renderer
(`@this/std-tty`'s `AnsiRenderer`) wrapping one line far longer than the width,
at 25k through 200k columns so that the scaling
shows: one string span of ASCII or of mixed text
(`ansi-render-long-string`), and many short spans, as a compact array
(`ansi-render-long-line`).
The display width measure (`@this/text-width`'s `TextWidth`) is another,
timed on a line of ordinary text (`text-width-line`: ASCII, mixed scripts,
and text bearing escapes) and on texts of nothing but unterminated control
strings, at 10k through 160k strings so that the scaling shows
(`text-width-unterminated`).
The byte codecs (`@this/util`'s `Base64Url`, `Hex`, and `TwosComplement`)
are others, each direction timed on small values, so that the cost of a
call shows (`base64url-decode`, `base64url-encode`, `hex-decode`,
`hex-encode`, `twos-complement-from-bigint`, and `twos-complement-to-bigint`),
and, as the same name with `-large`, on 1 MiB, so that the cost per byte
shows.
Decoding UTF-8 (`@this/util`'s `Utf8` and `Utf8Decoder`) is another:
`Utf8.decode()` of bytes taken whole (`utf8-decode`), `Utf8Decoder` over the
same bytes in 64 KiB chunks (`utf8-decode-chunked`), and `LineTally` counting
the text of those chunks, as the stream readers count what they decode
(`line-tally`), each on about 1 MiB of text with each kind of line break (`\n`
as `lf`, `\r\n` as `crlf`, and `\r` alone as `cr`) and with none (`none`), so
that what a kind of line break costs shows.
Arrays with holes (`@this/data-model`, as
<code>array-holes-<i>operation</i></code>) are another: read from FVAL1 and
FVJ1, written as both, and hashed, with one run of holes at 2^16 through 2^32 -
1 slots so that the cost's independence of the length shows, and with many
elements, each after a short run, after a long one, or after none.
Records (`@this/data-model`, as <code>record-<i>operation</i></code>) are
another: reading one from FVAL1, FVJ1, and JSON, of 1 through 10,000 properties,
with its keys in code point order (as every writer writes them) and shuffled
(`record-read-fval1`, `record-read-fvj1`, `record-read-json`); looking a
property up through the library (`record-lookup`: the first key, the last,
and an absent one) and as a Flan bracket form (`record-lookup-bracket`), in
records of
1 through 2^20 properties; comparing two records, equal or differing in the
last key's value (`record-equals`); and reading, writing, and hashing one
record of 2^14, 2^16, and 2^20 properties, so that the scaling shows
(`record-large-read-fval1`, `record-large-write-fval1`, and
`record-large-hash`).
Crossing a value from one vat into another (`@this/flan-exec`'s `VatSides`,
as `vat-cross`) is another: an array of a thousand records, and arrays nested
500 deep, each holding nothing identity-bearing (`data-wide`, `data-deep`) or
an `iota` in each record or at the bottom (`identity-wide`,
`identity-deep`), crossed again and again, as a value crossing into a vat
more than once is.
Hashing is another: SHA-256 by each implementation `@this/sha256` selects
among (<code>sha256-node-<i>operation</i></code> and
<code>sha256-noble-<i>operation</i></code>, skipped with the reason where it is
not available), in one update, in 8-byte updates, and in 64 KiB updates, on 32
bytes, 1 KiB, and 1 MiB; the `sha256` algorithm on `blob` values
(`hash-sha256`); and `fid1` on `blob` and `int` values of 1 MiB and 16 MiB
(`hash-fid1-blobs`, `hash-fid1-ints`) and on a `string` of 16 MiB of ASCII
characters (`hash-fid1-large-strings`), whose cost is per byte of the payload,
and `flan` on a `blob` value of 16 MiB (`hash-flan-blobs`); `fid1` on strings,
short and long, of ASCII, of other characters, and with unpaired surrogates
(`hash-fid1-strings`); and on values hashed one at a time
(`hash-fid1-values`): the small record, medium record, and tree of the
`labs` hashing bench, a float, and a record holding a value of every type
JSON has no form for.
A memory case (`kind: 'memory'`) also has its own named inputs, and a
function that reads one of them once, sampling the heap as it goes; each
input is measured on its own, after a garbage collection, and reported as
the heap's peak growth while it was read, in bytes per character of its
text. Those are texts of one long token, about 8 million characters (a
string literal of each kind, runs of hex and base64 digits, a hex `int`
literal, and FVJ1 states), each within the implementation's
[limits](../limits.md): the `int` literal is mostly leading zeros,
before the most digits the `int` limit allows, and the FVJ1 `BigInt@1`
state, which is minimal and so has no leading zeros, is at that limit, about
87 thousand characters. They are read as `fvi` reads them, in 64 KiB chunks
through the UTF-8 decoder, by the FVAL1, JSON, and FVJ1 parsers
(`@this/lexer`, as <code>long-token/<i>input</i></code>): a token spanning many
chunks is where holding text across chunks costs memory, which no throughput
case shows. Arrays with holes read from FVAL1 are another
(`array-holes-read-memory`): a short text can stand for a long array.
Hashing 16 MiB `blob`, `int`, and `string` values with `fid1` is another
(`hash-fid1-memory`), reported per byte of the payload: it shows the heap
only, not memory outside it, where a string's UTF-8 form and an integer's
bytes are made.
A memory case may also read some of the documents, report per value rather
than per character, and report what the read retains (on a line of its own,
<code><i>case</i>/<i>input</i>/retained</code>), the heap in use after a
collection forced once the read is done, with what it read still held: reading
the `records` and `stream` documents' compact FVAL1 (`fval1-read-memory`) and an
array of many elements, each after a short run of holes or after none
(`array-holes-many-memory`), are such cases. So is reading arrays of many
elements of one kind each (`fval1-element-memory`), reported per element
(`B/element`), each element's figure including the 8 bytes of its slot in
the array: small integers, floats, strings and symbols of 8 and 64
characters, arrays empty and of three integers, and records of no, one,
three, ten, and a hundred integer properties, so that what a value of each
kind costs to hold shows.
`--time` sets how long each case is timed (default 1000), after a warmup of a
quarter of that; `--only` restricts the run to the cases whose name
(<code><i>case</i>/<i>document</i></code>, such as `fvj1/records` or
`fvj1-read/records`, or <code><i>case</i>/<i>input</i></code> for a call case)
contains the text; `--warm` first runs the writing, reading, and call cases
whose names contain its text, untimed and unreported (a quarter of `--time`
each), so that the timed cases run in a process that has run those too, as `fvi`
reads values after it has parsed its program (`--warm=lang- --only=fval1-read/`
times FVAL1 reading after Flan parsing); `--styled` adds the
styled path (each writer's spans, unrendered); `--dump` writes each case's
text to a file in the given directory, so that two versions' outputs can be
compared with `cmp`. `--build` runs
`scripts/dev-build --js` first.

The generic parts live in the test tooling: the runner,
`src/tester/bench/run.js`, which finds the cases in the built tree and times
them, and the documents, which `src/tester/bench/documents.js` makes. That
module imports only `HashData.js` beside it, and both run anywhere, so another
implementation's benchmark can import it and time the same documents: the
`labs` FVJ1 encoder and decoder, for example, under Deno.

<pre>
scripts/dev-bench --cli [--build] [--runs=<i>n</i>] [--size=<i>MB</i>] \
    [--only=<i>text</i>] [--keep]
</pre>

The CLI bench runs the built `fvi` executables as child processes, to show what
the in-process cases cannot, since those make no system calls: what the reads
and writes themselves cost, how many there are, and when results go out. The
executables are `out/flan-js/bin/fvi.js` under Node (`node`) and the
standalone `out/node-sea/fvi` (`sea`, skipped with a note if not built);
`--build` runs `scripts/dev-build --js --sea` first. The inputs are generated
once per run into <code>out/cli-bench-<i>random</i>/</code> (removed afterward
unless `--keep`), written as the in-process `fvi` cases write theirs, every
identifier string a symbol: the stream document's small values, repeated to
about `--size` megabytes (default 10), in compact FVAL1 (`stream`) and in FVJ1
(`stream-fvj1`), and the record-heavy document's records, repeated to about the
same size, as one value (`records`). A case is named
<code><i>executable</i>/<i>input</i>/<i>from</i>-<i>to</i>/<i>format</i></code>:
the input arrives on stdin from the file (`file`), through <code>cat
<i>file</i> |</code> (`pipe`), or by `--read-from` (`readfrom`); the output goes
to `/dev/null` (`null`), a regular file (`file`), or `| cat > /dev/null`
(`pipe`); the writer is the default (`indented`) or `--write-format=compact`,
each value made whole and then written (the default when the output is not a
terminal) or, with `-incremental` (`--incremental-writes=on`), written as it is
made. The combinations are those with distinct code paths, not the whole
product; `src/tester/bench/CliBenchCase.js` lists them and states what each is
for. <code><i>executable</i>/startup</code> runs `fvi` reading nothing: the
fixed cost every other run includes. Each case runs `--runs` times (default 3),
after one warm-up run per executable, and reports the median as megabytes of
input per second, values per second (every value counts, however deeply nested),
and milliseconds per run, with the least and greatest time, and the median peak
resident set size of the `fvi` process alone, measured by `/usr/bin/time` (`-l`
on macOS, GNU `-v` on Linux; elsewhere it is not reported). Last,
<code><i>executable</i>/latency</code> feeds `cat | fvi --write-format=compact`
five values, 200 milliseconds apart, and reports the milliseconds from writing
each to reading its result. And
<code><i>executable</i>/first-byte/<i>format</i></code> writes the `records`
input's one value to a pipe in each format, made whole and incrementally, and
reports the median milliseconds from starting `fvi` to reading the first byte of
its output, and to its end. `--only` selects cases by name, as in the in-process
bench.

To read it: the first line is the load average at the start, and on a busy
machine the numbers move together from run to run, so compare cases within
one run, or two versions run back to back, and trust differences well
beyond the spread. Within a run, a `file-file` case well slower than its
`file-null` means many writes; a `stream` case much slower than `records`
per megabyte means a cost per value, such as per-symbol work. A latency
under a few milliseconds means each result goes out as soon as its value is
read; tens to hundreds mean input is polled; delays that shrink by 200
toward the last, with no startup result, mean results are held until the
input ends. A first byte that comes at about the end means the value's text
was made whole first; one well before it, that the text went out as it was
made.

To see where one run of `fvi` uses memory,
`src/tester/bench/run-fvi-memory.js` runs `fvi` in-process over an input
file and reports the heap and the process's memory at the boundaries of the
run (the input's first read, its last, its end, the first write of output,
and that write's text once encoded as the CLI encodes it), with `--gc` after
a forced collection at each, so that live data can be told apart from
garbage; its header states what each figure is:

<pre>
node out/tester/bench/run-fvi-memory.js out/flan-js [--gc] \
    <i>input-file</i> [<i>fvi-arg</i>...]
</pre>

### Comparing two builds

<pre>
scripts/dev-bench --baseline=<i>tree-dir</i> [--build] [--rounds=<i>n</i>] \
    [--time=<i>ms</i>] [--warm=<i>text</i>] [--styled] [--only=<i>text</i>]...
</pre>

Compares the built tree `out/flan-js` with a baseline tree: a copy of
`out/flan-js` saved before a change (<code>cp -R out/flan-js
<i>dir</i>/</code>), say. It runs the in-process bench over each tree
alternately, each run in a fresh process, for `--rounds` rounds (default 3),
with the first tree of each round alternating, so that both see the same load on
the machine. `--time`, `--warm`, and `--styled` pass to the runner; `--only` may
be given more than once, to run each text's cases in turn. Each tree runs its
own cases, so a case added since the baseline shows only for the tree under
test. The report gives the load average at the start and at the end, then a line
per case: its unit, each tree's median with its spread (least and greatest), the
ratio of the tree's median to the baseline's, and a verdict, `better` or
`worse` when the two spreads are apart (every measurement of one beat every
one of the other) and `~` when they overlap, with none for fewer than three
rounds.
Which way is better follows from the unit: higher `MB/s` is, lower
`ns/call` and `B/char` are. The runner is `src/tester/bench/run-ab.js`.

### Comparing hashing with `labs`

<pre>
scripts/dev-bench --labs[=<i>dir</i>] [--build] [--rounds=<i>n</i>] [--time=<i>ms</i>] \
    [--only=<i>text</i>]
</pre>

Compares flan's `fid1` hashing with that of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project, which runs under Deno.
It needs Deno on the `PATH` and a `labs` checkout: by default `labs` beside this
project's top-level repository (beside the main checkout, from a git worktree),
or the one <code>--labs=<i>dir</i></code> names. Without Deno, or without a
checkout in the default place, it reports that and does nothing; with a checkout
that has uncommitted changes, it reports that and exits with status 2 without
timing anything, since the code it timed would not be that of any commit of
`labs`. It writes nothing into the checkout and reaches no network: the `labs`
side runs as `deno run --frozen --cached-only --no-check` with the configuration
of `labs`' `base/data-model` member (whose import map resolves the `labs`
modules' imports), with permission to read only the checkout and the tooling, so
a dependency Deno has not cached is an error rather than a fetch.

Both sides build the same values from one seeded source
(`src/tester/bench/HashCompareCase.js`): the bench documents, each hashed
whole (<code>doc-<i>name</i></code>, the stream's values one by one), the
`binary` one included; the values of `labs`' own hashing bench
(`base/data-model/bench/hashing.bench.ts`, as <code>labs-<i>name</i></code>);
and strings, short and long, of ASCII, of other characters, and with unpaired
surrogates (<code>string-<i>kind</i></code>). Flan hashes with `.hash('fid1')`
under Node; `labs` with `ValueHasher.computeHash()` under Deno, its blobs and
hashes made as its `FabricBytes` and `FabricHash`. First each side hashes every
value once, and the runner compares the digests: it lists any difference and
ends the run (status 1) before timing anything. Then it times the sides
alternately, `--rounds` times (default 3), each in a fresh process, for
`--time` milliseconds per case (default 1000: a quarter of that to warm up,
then five runs, whose median is the round's figure). `--only` restricts the
run to the cases whose name contains the text. A full run takes about four
minutes.

The report gives the load average at the start, the `labs` commit, each
side's runtime, and the count of values whose digests agreed; then, per
case, nanoseconds per hash on each side (the median over the rounds, and
its spread), the ratio of flan's median to `labs`', and a verdict as
for `--baseline`; then the SHA-256 backends of each side on 32 bytes, 1
KiB, and 1 MiB, in nanoseconds per digest: `node-crypto-hasher` (a
`node:crypto` hash context made, fed, and digested, which is `labs`'
`denoImplementation.sha256()`) on both, so that Deno's `node:crypto` and Node's can be set
side by side, and each side's others.

To read it: `labs` keeps a cache of string encodings (8 MiB), and flan
caches nothing, so a long string hashed again costs `labs` almost nothing;
the `string-long-*` cases, `labs-assertion-16KB`, and `doc-strings` (a
hundred long strings, hashed again each time) show that cache, and the
`distinct-*` cases, a thousand different long strings each, more than it
holds, show the encoding and digest themselves. Every other case is the
work of the walk and the hasher on both sides. The two sides also run
different engines (Deno's V8 and Node's), and their `node:crypto`s differ
for short inputs, which the backend table shows. The runner is
`src/tester/bench/compare-labs.js`; the two sides are
`compare-labs-node.js` and `compare-labs-deno.js` beside it.

## Comparing two builds' behavior

<pre>
scripts/dev-diff --baseline=<i>build</i> [--tree=<i>build</i>] [--build] \
    [--tool=fvi|flan] \
    [--corpus-from=<i>dir</i>|none] [--corpus=<i>dir</i>] [--read-format=<i>format</i>] \
    [--generate=<i>kind</i>[,<i>kind</i>...]|all] [--seed=<i>n</i>] [--count=<i>n</i>] \
    [--only=<i>mode</i>[,<i>mode</i>...]] [--program=<i>text</i>]... [--programs=<i>file</i>] \
    [--expect=<i>file</i>] [--via=fvj1|fval1 | --map=<i>side</i>:<i>file</i>...] \
    [--show=<i>n</i>|all] [--minimize=<i>n</i>] [--out=<i>dir</i>] [--jobs=<i>n</i>]
</pre>

Runs a corpus through two builds of `fvi` (or of `flan`: see "Comparing two
builds of `flan`" below), compares what they do, and
reports where they differ. A change to syntax, to types, or to output is
checked this way, against a build made before the change: save a copy of
`out/flan-js` first (<code>cp -R out/flan-js <i>dir</i>/</code>), make the
change, build, and compare, with <code>--baseline=<i>dir</i>/flan-js</code>.

A build is a built JS tree (`out/flan-js`, or a copy of it), which is run
in process: each run is a call of the tree's own `Fvi.run()`, with no process
started, so a comparison of the whole corpus in every mode takes seconds. Or it
is an `fvi` executable (the standalone `out/node-sea/fvi`, or the Rust CLI),
which is run as a process, in a scratch directory under `out/` with an
environment of just `PATH` and `HOME`, as the conformance harness runs it:
slower, and the way to compare two implementations. `--baseline` names the
build to compare against, and `--tree` the build under test, by default
`out/flan-js`. `--build` runs `scripts/dev-build --js` first.

The corpus has three sources, and an item with the same format and text as
one before it counts once:

* The conformance suite's values: every file of every case that holds values.
  One named `.fval`, `.fvj1`, `.json`, or `.jsonc` is read in that format; any
  other (a `values` section, decoded as the harness decodes it, or a `.txt` or
  `.flan` file) is read in each format a command of its case reads it in, on
  stdin or by `--read-from`, with its `--read-format`. The suite is this tree's
  `conformance/`, or the one `--corpus-from` names (`none` for none): after a
  syntax change, the suite of the tree before the change holds what the baseline
  reads. A directory with no cases in it is a usage error. A case that does not
  parse, and a `values` section that this tree's library does not decode, are
  left out, with a note.
* The files under <code>--corpus=<i>dir</i></code>, each read in the format its
  extension names, or all in `--read-format`.
* Generated items, from each generator `--generate` names (`all` for every one):
  each generator's fixed items, and `--count` (default 20) more made from
  `--seed` (default 1). The generators are `scalars` (`null`, `undefined`, the
  booleans, symbols at their limits, the `fval1:` prefix), `ints` (around 2^53,
  ±2^63, 2^64, and 2^256, of thousands of digits, every literal form), `floats`
  (`-0.0`, subnormals, the ends of the range, powers of ten around the switch to
  exponent notation, `nan`, the infinities), `chars` (by strings and by numbers,
  of every kind of character, with every escape and form of a number), `strings`
  (every escape class, control characters, lone surrogates, characters of every
  width, multi-line strings), `blobs` (0, 1, 32, 33, and many bytes, base64
  digits that begin `0x`, `0X`, or `base64`), `hashes` (several tags, empty and
  of 32 bytes, the same base64 digits), `quants` (the standard quant units with
  `int` and `float` values, other units, every number form, and pickles under
  the standard units' FVJ1 tags), `arrays` (holes singly and in runs, up to
  2^32 - 1), `records` (keys in and out of identifier and tag form), `pickles` (the
  two standard pickle tags with valid and malformed payloads, and other tags),
  `nesting` (to the limit of 512 levels, past it, and far past it), `documents`
  (the bench documents, and smaller ones of their shapes), and `malformed`
  (valid texts of the others, truncated or with one character replaced). Beside
  each valid form, a generator makes the malformed forms near it, so that errors
  are compared too.

Each item is run through both builds in each mode: `fval1`, `fval1-compact`,
`fval1-prefixed`, `fvj1`, `json`, `json-compact`, `jsonc`, `jsonc-compact`,
`debug`, and `debug-compact` (each write format and layout); `hash`
(`it.hash(@fid1)`), `hash-sha256` (`it.hash(@sha256)`), `hash-flan`
(`it.hash(@flan)`), and `class` (`it.class.name`), written compact; and one
mode per program given, <code>program-<i>n</i></code>, written compact:
<code>--program=<i>text</i></code>, which may be repeated, and
<code>--programs=<i>file</i></code>, a file of programs separated by blank
lines, with `#` lines left out. `--only` selects modes. Each run's exit status,
stdout, and stderr are compared.

### Expected differences

<code>--expect=<i>file</i></code> names the differences a change is expected to
make, each by name, so that a comparison of a change that does what it should
ends with no unexplained difference. The file holds two kinds of entry, in any
order; blank lines and lines whose first non-blank character is `#` are ignored
throughout.

A rewrite rule is one line, written as `sed` writes a substitution, with a
name:

```
# Type names in the messages.
int-type: s/`integer`/`int`/g
int-symbol: s/(?<![\w-])@integer(?![\w-])/@int/g
```

The character after `s` is the delimiter (written with a `\` before it, it is
part of the pattern or the replacement); the pattern is a JavaScript regular
expression, the replacement is in the form `String.replace()` takes (`$1`),
and the flags are a regular expression's (`g` for every match). A rule
applies to every run. Several rules may have one name.

An expectation block is a line <code>expect <i>name</i></code>, then its
<code><i>key</i>: <i>value</i></code> lines, each indented; the block ends at
the next line that is not indented. No other entry may have the same name. The
keys:

* `modes`: the modes of its scope, separated by commas, or `all` (the
  default).
* `input`: a pattern the item's text must match, as either build read it
  (after `--via` or `--map`); `baseline input` and `tree input` name one
  build's input.
* `source`: a pattern the item's source must match, as the report gives it:
  <code>conformance <i>path</i>: <i>section</i></code>, <code>generated
  <i>generator</i> #<i>n</i></code>, or <code>file <i>path</i></code>.
* `status`: how the statuses compare, success being status 0 and failure any
  other: `same` (the default), `both fail`, `failure to success`, `success to
  failure` (from the baseline to the tree), `changed` (either of those), or
  `any`.
* `stdout` and `stderr`, and each with `baseline ` or `tree ` before it: a
  pattern the output must match, on both sides or on the one named, as the
  build wrote it.
* `rewrite`: a substitution,
  <code>s/<i>pattern</i>/<i>replacement</i>/<i>flags</i></code>, as in a rewrite
  rule; there may be several.
* `rewrite both`: a substitution which rewrites the tree's output as well as the
  baseline's, for a part of it which each build chooses for itself (a number,
  say), so that the rest is still compared; there may be several.

A pattern is written <code>/<i>pattern</i>/<i>flags</i></code>, with `/` inside
it written as `\/`, and is matched anywhere in the text unless it is anchored
(`^`, `$`); it takes no `g` or `y` flag. A run is in a block's scope when its
mode is one of the block's `modes` and its item matches the block's `input` and
`source` patterns, each that the block has; the block applies to a run in its
scope whose outcomes meet its `status` and its output patterns.

A block with `rewrite` or `rewrite both` lines is a rewrite block, a rewrite
rule with a scope and conditions: its status is `same`. A block without them is
a condition block: it states that the outputs of the runs it applies to may
differ in any way its patterns allow. So these state, in turn, that an error
became a success, that a hash changed while staying a hash, and that both builds
fail with the tree giving a message of its own:

```
expect state-in-the-new-form-now-reads
  input: /KeyPair@1/
  status: failure to success
  baseline stderr: /Bad state for `KeyPair@1`/

expect hash-is-plain-pickle-hash
  modes: hash
  input: /KeyPair@1|Unavailable@1/
  stdout: /^(#base64\[fid1:[-_A-Za-z0-9]{43}\]\n)+$/
  stderr: /^$/

expect state-checked-at-the-border
  input: /KeyPair@1|Unavailable@1/
  status: both fail
  tree stderr: /Bad state for `(KeyPair|Unavailable|Bytes)@1`/
```

A run whose outcomes differ is compared in two steps. First, the rewrite
rules, and the rewrite blocks that apply to the run, rewrite the baseline's
stdout and stderr, each in turn, in file order; if that makes them the
tree's and the statuses are equal, the run is explained, and counts under
the name of each rule and block that changed something. Otherwise the first
condition block, in file order, that applies to the run explains it, and it
counts under that block's name alone. Otherwise the run is unexplained, and
is classed by what still differs after the first step: <code>status <i>a</i>
against <i>b</i></code>; `stdout differs`, `stderr differs`, or `stdout and
stderr differ`, after `both fail; ` when both statuses are nonzero; `both fail
with different messages`, when only stderr differs; and <code>stderr differs
only in column number (shifted by <i>n</i>)</code>, `... only in column
numbers`, or `... only in line and column numbers`, when it differs only in the
numbers of its locations. A file that does not parse is a usage error, reported
with its line number.

The report gives each entry's count, in file order: how many runs it
explained, and, for a block, how many runs in its scope were identical
anyway, which shows a scope that is wider than it needs to be. An entry that
explained nothing is marked `unused`, and the unused entries are listed
together: a file that has gone stale, or whose scopes reach none of the
inputs it was written for, shows there.

### Comparing two builds of `flan`

With `--tool=flan`, the builds compared are of `flan`: a built JS tree, whose
`FlanCmd.run()` is run in process, or a `flan` executable (the Rust CLI, or
`out/node-sea/flan`). It differs in these ways from the comparison of `fvi`:

* The corpus has Flan programs too: those of the conformance suite (every
  `.flan` file, and every argument of its recognized commands which could be a
  program), the `.flan` files under `--corpus`, those which `--program` and
  `--programs` give, and those which these generators make, which `--generate`
  names, or takes with the others as `all`: `calls` (calls and messages, with
  arguments of every form), `functions` (functions of every form, and calls of
  them), `control` (nested blocks, loops, `try`s, `throw`s, and imports),
  `collections` (templates, spreads, slices, and the collections' methods),
  `char-programs` (`char`s with every operator, conversions, and templates),
  `texts` (each way of making text of text, with split surrogate pairs),
  `classes` (classes of every form, and uses of them), `doc-comments` (programs
  with doc comments, and small changes to them), `guards` (what `core:guards`
  makes, and guards on declarations, functions, classes, and expressions),
  `grant-output` (output by `debugger`, `terminal`, and `printStr()`'s
  `style:`), `hashing` (each hash algorithm, of values of every type),
  `projects` (programs which declare projects, and import from sources of every
  form, with small changes to them, and parses of such texts in each of
  `flanCode.parse()`'s forms), `modules` (projects of a program and modules of
  its own, some of them with something wrong), and
  `malformed-programs` (programs of the others with a token or two changed, and
  programs with two errors, so that which one is reported is compared).
* A program is run in four modes: `eval` (as the argument of `--eval`), `stdin`,
  `file`, and `check` (as a file, with `--check`). A project is run in four, with
  a file for the program and for each module: `project`, `check-project` (with
  `--check`), `load-project`, in which a Flan program reads the files, and gives
  the code to a vat by its `loader`, and `make-project`, in which one makes a vat
  of the path. A value's text is run in one, `data-formats`: a program which holds
  the text reads it, and writes the value with each data format.
* A run of an executable has a time limit of 10 seconds. Two which both reach
  it count as identical.
* Where the baseline is a JS tree, a difference which nothing explains is
  confirmed by running the program again with the tree's own runner,
  `bin/flan.js`, and is reported only if it is there too, since a run in process
  has no files of its own.
* `--via` does not apply.

### Small inputs

<code>--minimize=<i>n</i></code> (default 0) finds a small input for each of the
first _n_ kinds of unexplained difference, and shows each as `--show` does.
Differences are of one kind when they are of one class, and the first lines in
which the outputs differ are the same but for numbers, locations, and what is
quoted. The search leaves out lines, stretches of tokens, and bracketed groups,
and cuts strings, for as long as the difference is still of that kind, and takes
at most about half a minute for each.

### Checking the Rust `flan` at length

<pre>
scripts/dev-check-rust [--build] [--diff] [--sessions] [--growth] [--terminal] \
    [--seed=<i>n</i>] [--count=<i>n</i>] [--jobs=<i>n</i>]
</pre>

Checks the native Rust `flan` in the ways which take too long for every change.
It runs the parts named, or all four, and fails if any of them does:

* `--diff` compares it with the JS `flan`: see below. It takes about a minute.
* `--sessions` compares its interactive session with the JS's: it types the same
  generated keys and texts at both, `--count` sessions of them (default 1000),
  and compares what the two terminals then show (see "Interactive sessions" in
  `conformance/README.md`). It takes about half a minute, and allows no
  difference. A session which differs is reported as a command line of the
  conformance suite, which is most of a new case.
* `--growth` checks how its time and its memory grow, in about a minute:
  * Time: each of a few dozen programs (`src/tester/growth/TimeCase.js`) is run,
    or for some, checked with `--check`, at one size and at 4 times that, and
    the check fails if the larger takes more than 8 times as long. Where the
    time is in proportion to the size, it takes 4 times as long, and where it is
    to the square of the size, 16.
  * Memory: for each of several kinds of entry
    (`src/tester/growth/SessionCase.js`), an interactive session is run over
    4,000 of them, and another over 44,000, and the check fails if the most that
    the second holds is over 1 MiB more than the most that the first does.

  Each limit is far from what is measured where nothing is wrong, and from what
  a defect gives (`src/tester/growth/GrowthLimits.js` has the figures). A time
  is the least of several, and what goes past a limit is measured again, and
  fails only if it does so each time.
* `--terminal` runs the Rust tests which use a pseudo-terminal 40 times over, in
  a minute or two, and fails if any run does. It finds a test, or a `flan`,
  which goes wrong only some of the time.

The comparison runs `scripts/dev-diff --tool=flan` with the JS `flan` as the
baseline and the Rust `flan` as the tree, over the conformance suite and every
generator, `--count` items from each (default 1000). `--seed` is by default
today's date. The run states the command which repeats it.

`src/flan-rust/diff-expect.txt` is its file of expected differences: any known
defect of either which is still to be fixed. It has no entries while there are
none. The check fails on any other difference. A difference which it finds is
settled by what the manual states: whichever `flan` departs from it is fixed,
or, if that is to come later, the difference gets an entry in the file, as
narrow as can be, which states which one is wrong. If the manual does not cover
the point, the answer goes into the manual, with a conformance case. An entry
which the report marks `unused` is removed once its reason is gone.

### Example expectation files

The expectation files of recent changes may be kept in the directory
`src/tester/diff/examples/`, each with the `--programs` or `--map` file it
was run with beside it; the directory is there only while it holds one. A
file there is of use when its change is checked, and for a short while after
as a pattern for the next one: it is removed (`git rm`) about a week after
its change landed. Nothing reads the directory, and a file in it is left as
it was written: a later change of syntax or wording does not update it.

Each file states its own removal date on its first line, as a comment, which
all three formats allow (each ignores lines whose first non-blank character
is `#`). The rest of the comment at its top states what change it is for and how
it was run:

```
# Remove after 2026-12-11.
# For `x as T` (2026-12-04); run with --programs=as-coercion-programs.txt.
```

An expectations file and the `--programs` or `--map` file beside it carry
the same date, and are removed together. At the start of a work session, the
files whose date has passed are removed; this lists each file with its date,
where there are any:

```
grep -r '^# Remove after' src/tester/diff/examples/
```

### Inputs for builds that read different texts

When the two builds do not read the same text, as after a change of syntax,
the same value has to reach both, in one of two ways:

* `--via=fvj1` writes each item as FVJ1 with the baseline, or with the tree if
  the baseline cannot read it, and gives both builds that FVJ1. It applies
  whenever FVJ1 itself is unchanged. An item neither build reads is given to
  both as it is. `--via=fval1` does the same with compact FVAL1, for a change
  to FVJ1. The errors the builds report for the original texts are then not
  compared.
* <code>--map=baseline:<i>file</i></code> and
  <code>--map=tree:<i>file</i></code> rewrite each item's text for that build,
  by rewrite rules in the form of an `--expect` file's (and no blocks), such as
  `long-hand: s/##epochDay\(([^)]*)\)/#EpochDay@1($1)/g`. They apply when the
  change is one of spelling that rules can state, and keep the original
  texts, errors included, in the comparison.

### The report

The report gives the builds, the corpus by source, the modes, the time, and
the counts of runs (an item in a mode), identical, explained (by expectation,
as above), and unexplained (by class, with the count in each mode); then the
first `--show` (default 3, or `all`) of each class in full: the item's
source, the mode, the item's text, what each build read where that is not
the item (after `--via` or `--map`), the arguments, and each build's status,
stdout, and stderr. <code>--out=<i>dir</i></code> (empty or absent) writes every
unexplained difference to a directory of its own there, with an `index.txt` of
them all. A difference's directory holds `about.txt` (the source, the mode, the
class, the arguments, and the input files); the item's text, always as
<code>input.<i>extension</i></code>; what a build read, as
<code>baseline-input.<i>extension</i></code> or
<code>tree-input.<i>extension</i></code>, for each build that read something
other than the item; and each build's <code><i>build</i>.stdout</code>,
<code><i>build</i>.stderr</code>, and <code><i>build</i>.status</code>. The exit
status is 0 when no difference is unexplained, 1 when one is, and 2 for a usage
error.

### Running an executable

An executable is run on many items at once where it can be: the items of one
format are read in a series of `--read-from` files (up to 64 items and about
4 MiB), by both builds. Identical outcomes with status 0 count every item of
the series as identical; identical outcomes that fail at a file `fvi` names
in its error count the items up to it as identical, and the series goes on
after it; any other outcome runs each remaining item of the series alone, on
stdin. `--jobs` sets how many runs of an executable are under way at once
(default: a quarter of the CPUs, at least 1, so that the two builds together
use about half of them and leave room for other work). Comparing the
conformance corpus and every generator takes well under a minute between two
JS trees, and several minutes between a JS tree and the standalone binary;
more `--jobs` makes it faster on an otherwise idle machine.

The tool is `src/tester/diff/run-diff.js`; `src/tester/README.md` lists its
classes.
