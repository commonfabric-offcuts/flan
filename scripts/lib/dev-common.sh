# Common definitions for the `dev-*` scripts. Sourced, not run.

# Project directories, derived from this file's location.
devCommonDir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
projectDir="$(cd "${devCommonDir}/../.." && pwd)"
srcDir="${projectDir}/src"
outDir="${projectDir}/out"
unset devCommonDir

# The umbrella under which the project's own JS packages live, as in
# `@this/fval-syntax`. The sources write it literally; a library distribution
# renames it by rewriting package names and import specifiers mechanically.
umbrellaName='@this'

# The Rust workspace, and where Cargo puts its output (see the project's
# `.cargo/config.toml`, at its top).
rustDir="${srcDir}/flan-rust"
rustTargetDir="${outDir}/rust-target"

# Unicode's data files, which the build and the checks take their Unicode data
# from. See the directory's `README.md`.
unicodeDataDir="${srcDir}/vendor/unicode"

# Where the standalone build keeps the official Node it builds with. See
# `src/tester/build/sea-node.js`.
seaNodeDistDir="${outDir}/node-sea/node-dist"

# The default `labs` checkout: `labs` beside this project's top-level
# repository. In a git worktree, that is beside the main checkout (whose
# `.git` directory the worktree shares), not beside the worktree. Prints the
# path, which may not exist.
function default-labs-dir {
    local gitDir
    gitDir="$(git -C "${projectDir}" rev-parse --path-format=absolute \
        --git-common-dir 2>/dev/null)"

    if [[ ${gitDir} == '' ]]; then
        # Not in a repository after all. This project is its repository's
        # top level.
        echo "${projectDir}/../labs"
    else
        echo "$(dirname "$(dirname "${gitDir}")")/labs"
    fi
}


#
# No networking
#
# A dev script runs with networking denied, and on macOS with writing denied
# outside a few places, unless it is one of the two that install things (see
# "No networking" in `docs/development/building.md`). The
# code at the end of this section does it, as this file is sourced: a script
# that is not yet restricted runs itself again under the platform's mechanism,
# and `FLAN_DEV_RESTRICTION`, exported, says how the run is restricted, so
# that the script, once run again, and every script it runs in turn, goes
# straight on. Its values:
#
# * `sandbox-exec`, `unshare`, `bwrap`: networking is denied, by that
#   mechanism, which a script here applied. `sandbox-exec` denies writing
#   too, outside the places `sandbox-profile` lists. Under `bwrap`, the
#   loopback interface is up, so connections to the machine itself (within
#   the namespace) are not denied, only networking beyond it.
# * `outside`: networking is denied by something outside the scripts, which a
#   script found by trying a connection (or which whoever set the variable
#   vouches for).
# * `unrestricted`: networking is allowed, because a script was given
#   `--unrestricted`.
#
# A script that needs the network sets `devNeedsNetwork=1` before sourcing
# this file. It is never run again; it fails if the run is restricted, and it
# leaves the variable alone otherwise, so that the scripts it runs restrict
# themselves.

# The `sandbox-exec` profile which denies networking and nothing else, which
# is what trying the mechanism takes. (`sandbox-exec` is marked deprecated in
# its manual page; it is still what macOS has for this, and works as of
# macOS 27.)
devSandboxProfile='(version 1)(allow default)(deny network*)'

# Prints the given path as a string of a `sandbox-exec` profile.
function sandbox-string {
    local text="$1"

    text="${text//\\/\\\\}"
    text="${text//\"/\\\"}"
    echo "\"${text}\""
}

# Prints the `sandbox-exec` profile a script runs under: networking denied,
# and writing denied but in the project's directory, the temporary
# directories (the system's, and the user's own, which is where `TMPDIR`
# points and Jest's and the browser's scratch files go), `/dev`, and the
# places the script's own output options name (`devOutputPaths`). Everything
# the scripts write is in one of those; the caches outside the project
# (Playwright's and Cargo's) are only read once the install step has run. A
# profile's later rules take precedence over its earlier ones.
function sandbox-profile {
    local realProjectDir
    local path

    realProjectDir="$(cd -P "${projectDir}" && pwd -P)"

    echo "${devSandboxProfile}"
    echo '(deny file-write*)'
    echo '(allow file-write*'
    echo "    (subpath $(sandbox-string "${realProjectDir}"))"
    echo '    (subpath "/private/tmp")'
    echo '    (subpath "/private/var/folders")'
    echo '    (subpath "/dev")'
    if [[ ${TMPDIR} != '' && -d ${TMPDIR} ]]; then
        echo "    (subpath $(sandbox-string "$(cd -P "${TMPDIR}" && pwd -P)"))"
    fi
    for path in "${devOutputPaths[@]}"; do
        echo "    (subpath $(sandbox-string "${path}"))"
    done
    echo ')'
}

# Prints the given path of an output option as the path to allow writing at:
# absolute, and with its directory as the file system has it (no symbolic
# links), since that is the form a profile is matched against.
function output-path {
    local path="$1"
    local dir
    local base

    if [[ -d ${path} ]]; then
        (cd -P "${path}" && pwd -P)
        return
    fi

    dir="$(dirname "${path}")"
    base="$(basename "${path}")"

    if [[ -d ${dir} ]]; then
        echo "$(cd -P "${dir}" && pwd -P)/${base}"
    elif [[ ${path} == /* ]]; then
        echo "${path}"
    else
        echo "${PWD}/${path}"
    fi
}

# Whether networking is denied in this process, judged by trying to connect
# to a loopback port: the attempt is refused outright where networking is
# denied (`sandbox-exec` denies the connection itself; the network namespace
# of `unshare -rn` has its loopback interface down), and otherwise fails for
# want of a listener, or succeeds. Under `bwrap`, whose network namespace has
# its loopback interface up, it is not denied; see
# `network-beyond-loopback-is-denied`. Reaches no host but this one.
function network-is-denied {
    local message

    message="$( (exec 3<>/dev/tcp/127.0.0.1/9) 2>&1 )"

    [[ ${message} == *'Operation not permitted'* \
        || ${message} == *'Permission denied'* \
        || ${message} == *'Network is unreachable'* \
        || ${message} == *'Cannot assign requested address'* ]]
}

# Whether networking beyond this machine is denied in this process, judged by
# trying to connect to an address reserved for documentation (192.0.2.1,
# which no host may use). In a network namespace with only a loopback
# interface, as under `bwrap`, the attempt fails at once for want of a route.
# Where networking is allowed, the connection would wait for an answer that
# never comes, so it is given two seconds, and running out of them counts as
# not denied. For Linux, where `timeout` is.
function network-beyond-loopback-is-denied {
    local message

    message="$(timeout 2 bash -c '(exec 3<>/dev/tcp/192.0.2.1/9) 2>&1')"

    [[ ${message} == *'Network is unreachable'* ]]
}

# Whether this run has networking denied, as `FLAN_DEV_RESTRICTION`
# records it.
function run-is-restricted {
    case "${FLAN_DEV_RESTRICTION}" in
        sandbox-exec|bwrap|unshare|outside) return 0 ;;
    esac

    return 1
}

# Prints one line saying how this run is restricted, or that it is not.
function describe-restriction {
    case "${FLAN_DEV_RESTRICTION}" in
        sandbox-exec)
            echo 'Networking is denied, and writing outside the project and' \
                'the temporary directories, by `sandbox-exec`.'
            ;;
        unshare)
            echo 'Networking is denied, by `unshare`.'
            ;;
        bwrap)
            echo 'Networking beyond this machine is denied, by `bwrap`.'
            ;;
        outside)
            echo 'Networking is denied, from outside the dev scripts.'
            ;;
        unrestricted)
            echo 'Networking is not restricted (`--unrestricted`).'
            ;;
        *)
            echo 'Networking is not restricted.'
            ;;
    esac
}

# Sets `devRestrictionMechanism` to the mechanism that denies networking on
# this machine, having tried it: `sandbox-exec` on macOS; on Linux `unshare`,
# or else `bwrap` (which denies less; see `network-is-denied`). Empty if none
# works here (a container commonly forbids both of Linux's).
function find-restriction-mechanism {
    devRestrictionMechanism=''

    if [[ ${OSTYPE} == darwin* ]]; then
        if command -v sandbox-exec > /dev/null \
            && sandbox-exec -p "${devSandboxProfile}" /usr/bin/true \
                > /dev/null 2>&1; then
            devRestrictionMechanism='sandbox-exec'
        fi
    elif command -v unshare > /dev/null \
        && unshare -rn true > /dev/null 2>&1; then
        devRestrictionMechanism='unshare'
    elif command -v bwrap > /dev/null \
        && bwrap --unshare-net --dev-bind / / true > /dev/null 2>&1; then
        devRestrictionMechanism='bwrap'
    fi
}

# Runs the given command with networking denied, in place of this process,
# by the mechanism `devRestrictionMechanism` names.
function exec-restricted {
    export FLAN_DEV_RESTRICTION="${devRestrictionMechanism}"

    case "${devRestrictionMechanism}" in
        sandbox-exec)
            exec sandbox-exec -p "$(sandbox-profile)" "$@"
            ;;
        unshare)
            # `-r` because an unprivileged process may make a network
            # namespace only inside a user namespace of its own.
            exec unshare -rn "$@"
            ;;
        bwrap)
            exec bwrap --unshare-net --dev-bind / / "$@"
            ;;
    esac
}

# The arguments without `--unrestricted`, which every script takes and none
# parses for itself; and the paths of the options with which a script is told
# where to write (`--out=<path>` and `--dump=<dir>`, whichever script takes
# them), for `sandbox-profile`. This is not in a function because it is the
# script's own arguments that `set` must replace.
devUnrestricted=0
devWantsHelp=0
devArgs=()
devOutputPaths=()
for devArg in "$@"; do
    case "${devArg}" in
        --unrestricted) devUnrestricted=1 ;;
        --help|-h)      devWantsHelp=1; devArgs+=("${devArg}") ;;
        --out=?*|--dump=?*)
            devOutputPaths+=("$(output-path "${devArg#*=}")")
            devArgs+=("${devArg}")
            ;;
        *)              devArgs+=("${devArg}") ;;
    esac
done
set -- "${devArgs[@]}"
unset devArg devArgs

if (( devUnrestricted )); then
    if run-is-restricted; then
        echo 'This run already has networking denied, so `--unrestricted`' \
            'cannot apply.' 1>&2
        echo 'Run the script directly, outside the restricted one.' 1>&2
        exit 1
    fi
    export FLAN_DEV_RESTRICTION='unrestricted'
fi

if (( devWantsHelp )); then
    # The usage message needs nothing.
    :
elif [[ ${devNeedsNetwork} == 1 ]]; then
    if run-is-restricted || network-is-denied; then
        echo "$(basename "$0") needs the network, and this run has" \
            'networking denied.' 1>&2
        echo 'Run it directly, not from a restricted script or' \
            'environment.' 1>&2
        exit 1
    fi
elif [[ ${FLAN_DEV_RESTRICTION} == '' ]]; then
    if network-is-denied; then
        export FLAN_DEV_RESTRICTION='outside'
    else
        find-restriction-mechanism
        if [[ ${devRestrictionMechanism} == '' ]]; then
            echo 'Cannot deny networking on this machine: no mechanism for' \
                'it works here' 1>&2
            echo '(`sandbox-exec` on macOS; `unshare` or `bwrap` on Linux).' \
                'See "No networking" in' 1>&2
            echo '`docs/development/building.md`. To run without the' \
                'restriction, pass `--unrestricted`.' 1>&2
            exit 1
        fi
        exec-restricted "$0" "$@"
    fi
fi
unset devUnrestricted devWantsHelp


#
# Dependencies and scopes
#
# The dev scripts depend on two layers: system tools, installed once per
# machine (see "Prerequisites" in `docs/development/building.md`), and
# project-local items, which `scripts/dev-install-deps` installs (into `out/`,
# and into Playwright's and Cargo's caches). Both layers are grouped into
# scopes, named as `scripts/dev-build` names what it builds, as
# `scripts/dev-test` names its browser run, and, for the editor tooling under
# `src/editors/`, `editors`:
#
# * `js`: Node, `npm`, and Python; the `npm` trees of the JS build and its
#   checks.
# * `sea`: what `js` has, and the Node for the standalone build.
# * `browser`: what `js` has, and Playwright's Chromium.
# * `rust`: the `rustup`-managed Rust toolchain (with no Homebrew `rust`
#   formula); the Rust workspace's crates.
# * `wasm`: what `rust` has, and the `wasm32-wasip2` target, `wasm-tools`,
#   and `wasmtime`.
# * `editors`: Node, `npm`, and a C compiler (`cc`); the editor tooling's
#   `npm` tree, and the Tree-sitter CLI (`tree-sitter`) in it.
#
# `scripts/dev-check-prerequisites` and `scripts/dev-install-deps` take the
# scopes as options. Every other script states exactly what it needs, with
# `require-tool` and the `require-<item>` functions, and then calls
# `exit-if-missing-deps`. Those look only at what is already in place, and
# cheaply: whether each tool is on `PATH`, and each item's files. Only when
# something is missing does `exit-if-missing-deps` run the full checks (those
# of `scripts/dev-check-prerequisites`) over the scopes of what is missing,
# so that its one message lists everything that the command it names will
# need, at both layers.
#
# Networking rule: only `scripts/dev-install-deps` and
# `scripts/dev-check-prerequisites --install` reach the network. Everything
# below that installs is called from there alone.
#

# Every scope, in order.
allScopes=(js sea browser rust wasm editors)

# The system tools, in the order they are checked and installed: each may be
# a precondition of those after it.
allTools=(node python3 rust wasm-target wasm-tools wasmtime cc)

# The versions of Node the project supports, as a pattern for what
# `node --version` prints, and as words: line 26, which is the oldest that
# has what the project uses, and anything newer, which is accepted untested.
# (See "Node" under "Prerequisites" in `docs/development/building.md`, which
# gives the reasons and says how to change these.) After the `lactoserv`
# project's version check, except that this one sets no upper bound.
nodeVersionRegex='^v(2[6-9]|[3-9][0-9])\.'
nodeVersionLabel='26 or later'

# The oldest supported versions of the other system tools: for each, the
# oldest that its own project still supports, or a newer one where that is
# as far back as the checks here have been run; for Python, the oldest that
# has what the one script in it uses. None has an upper bound.
# ("Prerequisites" in the doc gives the reason for each.)
npmMinVersion='11'
pythonMinVersion='3.6'
rustMinVersion='1.99'

# Prints the oldest supported version of `wasm-tools` or `wasmtime`, which is the
# one that CI runs, and is written where the checksums of its release are. Node
# may be what is missing, so this does not use it.
function wasm-tool-min-version {
    local tool="$1"
    local version
    version="$(sed -n \
        "s/^.* = new WasmToolsRelease('${tool}', '\([0-9.]*\)', {\$/\1/p" \
        "${srcDir}/tester/build/WasmToolsRelease.js")"

    if [[ ${version} == '' ]]; then
        echo "Cannot read the version of \`${tool}\` in" \
            'src/tester/build/WasmToolsRelease.js.' 1>&2
        return 1
    fi

    echo "${version}"
}

# Whether the first dotted version number in the given text is at least the
# given one, comparing number by number (a number the text's version lacks
# counts as zero). False if the text has no version number.
function version-at-least {
    local text="$1"
    local least="$2"
    local have i
    local haveParts leastParts

    [[ ${text} =~ ([0-9]+(\.[0-9]+)*) ]] || return 1
    have="${BASH_REMATCH[1]}"

    IFS='.' read -r -a haveParts <<< "${have}"
    IFS='.' read -r -a leastParts <<< "${least}"

    for (( i = 0; i < ${#leastParts[@]}; i++ )); do
        if (( ${haveParts[i]:-0} > leastParts[i] )); then
            return 0
        elif (( ${haveParts[i]:-0} < leastParts[i] )); then
            return 1
        fi
    done

    return 0
}

# Prints what `node --version` prints, or nothing if there is no `node`. It
# is run at most once per run of a script.
function running-node-version {
    if [[ ${runningNodeVersionKnown} != 1 ]]; then
        runningNodeVersion="$(node --version 2>/dev/null)"
        runningNodeVersionKnown=1
    fi

    echo "${runningNodeVersion}"
}

# Labels of the project-local items that the `require-*` functions found
# missing, and the scopes of those items.
missingDeps=()
missingItemScopes=' '

# The system tools this run needs, and those of them found absent.
neededTools=' '
missingTools=' '

# The build that this run needs and does not find, as the command that makes
# it, and how else to have it made, if the script found it missing (see
# `note-not-built`).
buildStep=''
buildStepNote=''

# Notes that this run needs the given build (a `scripts/dev-build` command
# line) and does not find it, with an optional note on how else to have it
# made, such as "or pass `--build`". `exit-if-missing-deps` then names it as
# the step after the installs, and `exit-if-not-built` reports it if nothing
# is missing.
function note-not-built {
    buildStep="$1"
    buildStepNote="${2:+ ($2)}"
}

# Whether the JS build is complete: `scripts/dev-build --js` writes these two
# files last, after the dependency check, so a build stopped by that check
# leaves them absent.
function js-is-built {
    [[ -r ${outDir}/flan-js/bin/fvi.js \
        && -r ${outDir}/tester/conformance/generated/files.js ]]
}

# If `note-not-built` was called, reports the build to run on stderr and
# exits nonzero. Call after `exit-if-missing-deps`.
function exit-if-not-built {
    if [[ ${buildStep} != '' ]]; then
        echo "Not built. Run \`${buildStep}\`${buildStepNote}." 1>&2
        exit 1
    fi
}

# Sets `scopeTools` and `scopeItems` to the system tools and the project-local
# items of the named scope, space-separated. (It sets variables rather than
# printing, as `npm-tree-home` does.)
function scope-needs {
    case "$1" in
        js)
            scopeTools='node python3'
            scopeItems="${npmTrees[*]/#/npm:}"
            ;;
        sea)
            scopeTools='node python3'
            scopeItems="${npmTrees[*]/#/npm:} sea-node"
            ;;
        browser)
            scopeTools='node python3'
            scopeItems="${npmTrees[*]/#/npm:} playwright"
            ;;
        rust)
            scopeTools='rust'
            scopeItems='cargo'
            ;;
        wasm)
            scopeTools='rust wasm-target wasm-tools wasmtime'
            scopeItems='cargo'
            ;;
        editors)
            scopeTools='node cc'
            scopeItems='npm:editors tree-sitter'
            ;;
    esac
}

# Sets `needScope` to the smallest scope that has the given system tool or
# project-local item, or to empty if no scope has it (Homebrew, which is only
# a means of installing).
function need-scope {
    case "$1" in
        cc|npm:editors|tree-sitter)      needScope='editors' ;;
        node|npm:*|python3)              needScope='js' ;;
        sea-node)                        needScope='sea' ;;
        playwright)                      needScope='browser' ;;
        rust|cargo)                      needScope='rust' ;;
        wasm-target|wasm-tools|wasmtime) needScope='wasm' ;;
        *)                               needScope='' ;;
    esac
}

# Sets `scopeFlags` to the options that name the given scopes, leaving out a
# scope that another one given includes (`js` with `sea` or `browser`, `rust`
# with `wasm`).
function scope-flags {
    local scope
    scopeFlags=''

    for scope in "${allScopes[@]}"; do
        if [[ " $* " != *" ${scope} "* ]] \
            || [[ ${scope} == 'js' && " $* " == *' sea '* ]] \
            || [[ ${scope} == 'js' && " $* " == *' browser '* ]] \
            || [[ ${scope} == 'rust' && " $* " == *' wasm '* ]]; then
            continue
        fi
        scopeFlags+=" --${scope}"
    done
}

# Handles a scope option (`--js`, `--sea`, `--browser`, `--rust`, `--wasm`,
# or `--editors`) for the scripts that take them, adding the scope to
# `scopes`. Returns nonzero if the argument is not a scope option.
function scope-option {
    case "$1" in
        --js|--sea|--browser|--rust|--wasm|--editors) scopes+=("${1#--}") ;;
        *)                                            return 1 ;;
    esac
}

# Sets `scopes` to the given scopes (every scope if none), with the scopes
# they include, in order.
function expand-scopes {
    local given=" $* "
    local scope
    scopes=()

    if [[ ${given} == '  ' ]]; then
        given=" ${allScopes[*]} "
    fi

    if [[ ${given} == *' sea '* || ${given} == *' browser '* ]]; then
        given+='js '
    fi

    if [[ ${given} == *' wasm '* ]]; then
        given+='rust '
    fi

    for scope in "${allScopes[@]}"; do
        if [[ ${given} == *" ${scope} "* ]]; then
            scopes+=("${scope}")
        fi
    done
}

# Puts the project's `PATH` additions into effect, once per run (see
# `scripts/dev-setup.sh`).
function use-dev-setup {
    if [[ ${devSetupDone} != 1 ]]; then
        . "${projectDir}/scripts/dev-setup.sh"
        devSetupDone=1
    fi
}

# Whether the given system tool is present, judged cheaply: by what is on
# `PATH` (and, for the WASM target, a toolchain directory), running nothing
# but a tool's own `--version` (Node's once per run), since a tool of a version
# the project does not support counts as not present. The full checks are the
# `check-*` functions below.
function tool-is-present {
    case "$1" in
        node)
            command -v node > /dev/null && command -v npm > /dev/null \
                && [[ $(running-node-version) =~ ${nodeVersionRegex} ]]
            ;;
        python3)
            python-is-present \
                && version-at-least "$(python3 --version 2>/dev/null)" \
                    "${pythonMinVersion}"
            ;;
        rust)
            use-dev-setup
            command -v rustup > /dev/null && command -v cargo > /dev/null \
                && version-at-least "$(cargo --version 2>/dev/null)" \
                    "${rustMinVersion}"
            ;;
        wasm-target)
            local rustupHome="${RUSTUP_HOME:-${HOME}/.rustup}"
            compgen -G \
                "${rustupHome}/toolchains/*/lib/rustlib/wasm32-wasip2" \
                > /dev/null
            ;;
        wasm-tools)
            local least
            least="$(wasm-tool-min-version wasm-tools)" || exit "$?"
            use-dev-setup
            version-at-least "$(wasm-tools --version 2>/dev/null)" "${least}"
            ;;
        wasmtime)
            local least
            least="$(wasm-tool-min-version wasmtime)" || exit "$?"
            use-dev-setup
            version-at-least "$(wasmtime --version 2>/dev/null)" "${least}"
            ;;
        cc)
            cc-is-present
            ;;
    esac
}

# Notes that this run needs the given system tool (and, for the WASM target,
# the Rust toolchain it is added to), and notes it as missing if it is not
# present (see `tool-is-present`). Returns nonzero if it is not.
function require-tool {
    local tool="$1"

    if [[ ${neededTools} == *" ${tool} "* ]]; then
        [[ ${missingTools} != *" ${tool} "* ]]
        return
    fi

    neededTools+="${tool} "

    if [[ ${tool} == 'wasm-target' ]] && ! require-tool rust; then
        # Without the toolchain, no target of it is usable.
        missingTools+="${tool} "
        return 1
    fi

    if ! tool-is-present "${tool}"; then
        missingTools+="${tool} "
        return 1
    fi
}

# Notes the given project-local item, with the given label, as missing.
function note-missing-item {
    local item="$1"
    local label="$2"

    missingDeps+=("${label}")
    need-scope "${item}"
    if [[ ${missingItemScopes} != *" ${needScope} "* ]]; then
        missingItemScopes+="${needScope} "
    fi
}

# Notes everything that the given scope has, at both layers, as needed by this
# run. Writes the `npm` trees' manifests first, so that their installs are
# checked against them.
function require-scope {
    local tool item

    scope-needs "$1"

    for tool in ${scopeTools}; do
        require-tool "${tool}"
    done

    for item in ${scopeItems}; do
        case "${item}" in
            npm:*)
                if require-tool node; then
                    write-npm-tree-manifest "${item#npm:}" || exit "$?"
                fi
                require-npm-tree "${item#npm:}"
                ;;
            playwright)  require-playwright-chromium ;;
            sea-node)    require-sea-node ;;
            cargo)       require-cargo-crates ;;
            tree-sitter) require-tree-sitter-cli ;;
        esac
    done
}

# If anything was found missing, reports it on stderr (see
# `report-missing-deps`) and exits nonzero. Otherwise does nothing.
function exit-if-missing-deps {
    local tool
    local deepScopes=()

    if (( ${#missingDeps[@]} == 0 )) && [[ ${missingTools} == ' ' ]]; then
        return 0
    fi

    for tool in ${missingTools}; do
        need-scope "${tool}"
        deepScopes+=("${needScope}")
    done

    # A tool that the cheap look did not find may still pass the full checks
    # (a toolchain directory elsewhere, say); then there is nothing to report.
    if report-missing-deps ${missingItemScopes} "${deepScopes[@]}"; then
        return 0
    fi

    exit 1
}

# Runs the full checks of every system tool of the given scopes (and of the
# scopes they include), and prints on stderr one message listing what those
# checks found missing and the project-local items that the `require-*`
# functions found missing, followed by what to run to install all of it, in
# order. Returns nonzero if there was anything to report.
function report-missing-deps {
    local scope tool i verb
    local tools=' '
    local fixScopes="${missingItemScopes}"
    local autoCount=0
    local manualNames=''
    local destructiveFixes=''
    local lines=()

    expand-scopes "$@"
    if (( $# == 0 )); then
        scopes=()
    fi

    for scope in "${scopes[@]}"; do
        scope-needs "${scope}"
        for tool in ${scopeTools}; do
            tools+="${tool} "
        done
    done

    collect-tool-checks ${tools}

    for (( i = 0; i < ${#checkNames[@]}; i++ )); do
        case "${checkStatuses[i]}" in
            missing)
                (( autoCount++ ))
                if (( checkDestructive[i] )); then
                    destructiveFixes+=", \`${checkFixes[i]}\`"
                    verb='removes'
                else
                    verb='installs'
                fi
                lines+=("${checkNames[i]}: ${checkDetails[i]}
    (\`${checkFixes[i]}\` ${verb} it)")
                ;;
            manual)
                manualNames+=", ${checkNames[i]}"
                lines+=("${checkNames[i]}: ${checkDetails[i]}")
                ;;
            *)
                continue
                ;;
        esac

        need-scope "${checkTools[i]}"
        if [[ ${needScope} != '' && ${fixScopes} != *" ${needScope} "* ]]; then
            fixScopes+="${needScope} "
        fi
    done

    if (( ${#lines[@]} == 0 && ${#missingDeps[@]} == 0 )); then
        return 0
    fi

    lines+=("${missingDeps[@]}")
    scope-flags ${fixScopes}

    {
        echo 'Missing development dependencies:'
        printf '  * %s\n' "${lines[@]}"

        if [[ ${manualNames} != '' ]]; then
            echo "Install by hand first: ${manualNames#, }" \
                '(see `docs/development/building.md`, "Prerequisites").'
            if (( autoCount > 0 || ${#missingDeps[@]} > 0 )); then
                printf 'Then, to install the rest, run'
            fi
        else
            printf 'To install them, run'
        fi

        if (( autoCount == 0 && ${#missingDeps[@]} == 0 )); then
            : # Only what is installed by hand.
        elif (( autoCount == 0 )); then
            echo ':'
            echo "  scripts/dev-install-deps${scopeFlags}"
        elif (( ${#missingDeps[@]} == 0 )); then
            echo ':'
            echo "  scripts/dev-check-prerequisites --install${scopeFlags}"
        else
            echo ' (system tools first, then project-local items):'
            echo "  scripts/dev-install-deps --prerequisites${scopeFlags}"
        fi

        if [[ ${destructiveFixes} != '' ]]; then
            echo "It asks before it runs ${destructiveFixes#, }, so run it" \
                'from a terminal.'
        fi

        if [[ ${buildStep} != '' ]]; then
            echo "Then build${buildStepNote}:"
            echo "  ${buildStep}"
        fi
    } 1>&2

    return 1
}


#
# System tools: full checks
#
# Each `check-*` function sets these globals:
#
# * `itemName` -- short name of the prerequisite.
# * `itemStatus` -- `ok`, `missing` (installable by `itemFix`), `manual`
#   (missing, and not something `scripts/dev-check-prerequisites --install`
#   installs), or `skip` (does not apply here).
# * `itemDetail` -- version or other detail for an `ok`; the reason otherwise.
# * `itemFix` -- shell command that installs it, when `itemStatus` is
#   `missing`. It may need an earlier item's fix first, as `itemDetail` then
#   states.
# * `itemDestructive` -- `1` if `itemFix` removes something; else `0`.
#

docPointer='see `docs/development/building.md`, "Prerequisites"'


# The platform, from what `bash` itself records (no command run).
if [[ ${OSTYPE} == darwin* ]]; then
    platform='mac'
else
    platform='linux'
fi

# Sets `toolChecks` to the `check-*` functions of the given system tool,
# space-separated, in order.
function tool-checks {
    case "$1" in
        node)        toolChecks='check-node check-npm' ;;
        python3)     toolChecks='check-python' ;;
        rust)
            toolChecks='check-no-brew-rust check-rustup check-toolchain'
            ;;
        wasm-target) toolChecks='check-wasm-target' ;;
        wasm-tools)  toolChecks='check-wasm-tools' ;;
        wasmtime)    toolChecks='check-wasmtime' ;;
        cc)          toolChecks='check-cc' ;;
    esac
}

# Sets `checkFunctions` to the `check-*` functions of the given system tools,
# and `checkFunctionTools` to the tool of each, in order.
function tools-check-functions {
    local tool fn
    checkFunctions=()
    checkFunctionTools=()

    for tool in "${allTools[@]}"; do
        if [[ " $* " == *" ${tool} "* ]]; then
            tool-checks "${tool}"
            for fn in ${toolChecks}; do
                checkFunctions+=("${fn}")
                checkFunctionTools+=("${tool}")
            done
        fi
    done
}

# Runs the full checks of the given system tools, in order, and records each
# result, other than a `skip`, in the arrays `checkNames`, `checkStatuses`,
# `checkDetails`, `checkFixes`, `checkDestructive`, and `checkTools`. On
# macOS, if a fix needs Homebrew and it is not installed, Homebrew comes
# first, as a `manual` item.
function collect-tool-checks {
    local i needsBrew=0

    checkNames=()
    checkStatuses=()
    checkDetails=()
    checkFixes=()
    checkDestructive=()
    checkTools=()

    use-dev-setup
    tools-check-functions "$@"

    for (( i = 0; i < ${#checkFunctions[@]}; i++ )); do
        "${checkFunctions[i]}"
        if [[ ${itemStatus} == 'skip' ]]; then
            continue
        fi
        if [[ ${itemStatus} == 'missing' && ${itemFix} == 'brew '* ]]; then
            needsBrew=1
        fi
        checkNames+=("${itemName}")
        checkStatuses+=("${itemStatus}")
        checkDetails+=("${itemDetail}")
        checkFixes+=("${itemFix}")
        checkDestructive+=("${itemDestructive}")
        checkTools+=("${checkFunctionTools[i]}")
    done

    if (( needsBrew )) && ! command -v brew > /dev/null; then
        checkNames=('homebrew' "${checkNames[@]}")
        checkStatuses=('manual' "${checkStatuses[@]}")
        checkDetails=("not found; install from https://brew.sh; ${docPointer}"
            "${checkDetails[@]}")
        checkFixes=('' "${checkFixes[@]}")
        checkDestructive=(0 "${checkDestructive[@]}")
        checkTools=('' "${checkTools[@]}")
    fi
}

function reset-item {
    itemName="$1"
    itemStatus='ok'
    itemDetail=''
    itemFix=''
    itemDestructive=0
}

function version-of {
    "$@" 2>/dev/null | head -1
}

function check-node {
    reset-item 'node'
    if command -v node >/dev/null 2>&1; then
        itemDetail="$(version-of node --version)"
        if ! [[ ${itemDetail} =~ ${nodeVersionRegex} ]]; then
            itemStatus='manual'
            itemDetail+="; Node must be version ${nodeVersionLabel};"
            itemDetail+=" ${docPointer}"
        fi
    elif [[ ${platform} == 'mac' ]]; then
        itemStatus='missing'
        itemDetail='not found'
        itemFix='brew install node'
    else
        itemStatus='manual'
        itemDetail="install a current Node with npm; ${docPointer}"
    fi
}

# Without Node, the check of Node covers `npm` too.
function check-npm {
    reset-item 'npm'
    if ! command -v node >/dev/null 2>&1; then
        itemStatus='skip'
    elif command -v npm >/dev/null 2>&1; then
        itemDetail="$(version-of npm --version)"
        if ! version-at-least "${itemDetail}" "${npmMinVersion}"; then
            itemStatus='manual'
            itemDetail+="; \`npm\` must be version ${npmMinVersion} or later"
            itemDetail+=" (it comes with Node); ${docPointer}"
        fi
    else
        itemStatus='manual'
        itemDetail="comes with Node; ${docPointer}"
    fi
}

# Whether there is a Python to run as `python3`. On macOS,
# `/usr/bin/python3` is there even without a developer directory, as a stub
# that offers to install Xcode's command-line tools, so if that is the one on
# `PATH`, the developer directory must be there too.
function python-is-present {
    local path
    path="$(command -v python3)" || return 1

    if [[ ${platform} == 'mac' && ${path} == '/usr/bin/python3' ]]; then
        xcode-select -p > /dev/null 2>&1
    fi
}

# Python, which runs the interactive sessions among the docs' examples.
function check-python {
    reset-item 'python3'
    if python-is-present; then
        itemDetail="$(version-of python3 --version)"
        if version-at-least "${itemDetail}" "${pythonMinVersion}"; then
            return
        fi
        itemDetail+="; \`python3\` must be version ${pythonMinVersion} or later"
    else
        itemDetail='not found'
    fi

    if [[ ${platform} == 'mac' ]]; then
        itemStatus='missing'
        itemFix='brew install python3'
    else
        itemStatus='manual'
        itemDetail+=$'; install your distribution\'s `python3` package;'
        itemDetail+=" ${docPointer}"
    fi
}

# Homebrew's `rust` formula conflicts with `rustup`; it must be absent.
# Removing it is the one destructive fix.
function check-no-brew-rust {
    reset-item 'no homebrew rust'
    if [[ ${platform} != 'mac' ]] || ! command -v brew >/dev/null 2>&1; then
        itemStatus='skip'
    elif brew list --formula 2>/dev/null | grep -qx 'rust'; then
        itemStatus='missing'
        itemDetail='the `rust` formula is installed, which conflicts with'
        itemDetail+=' `rustup`'
        itemFix='brew uninstall rust'
        itemDestructive=1
    else
        itemDetail='the `rust` formula is not installed'
    fi
}

function check-rustup {
    reset-item 'rustup'
    if command -v rustup >/dev/null 2>&1; then
        itemDetail="$(version-of rustup --version)"
    elif [[ ${platform} == 'mac' ]]; then
        itemStatus='missing'
        itemDetail='not found'
        itemFix='brew install rustup'
    else
        itemStatus='manual'
        itemDetail="install via https://rustup.rs; ${docPointer}"
    fi
}

function check-toolchain {
    reset-item 'rust toolchain'
    if ! command -v rustup >/dev/null 2>&1; then
        itemStatus='missing'
        itemDetail='not installed; needs `rustup` first'
        itemFix='rustup default stable'
    elif ! rustup default >/dev/null 2>&1; then
        itemStatus='missing'
        itemDetail='no default toolchain'
        itemFix='rustup default stable'
    else
        local cargoPath
        cargoPath="$(command -v cargo)"
        case "${cargoPath}" in
            */.cargo/bin/cargo|*/rustup/bin/cargo)
                itemDetail="$(version-of cargo --version)"
                if version-at-least "${itemDetail}" "${rustMinVersion}"; then
                    itemDetail+=" (${cargoPath})"
                else
                    itemStatus='missing'
                    itemDetail+="; Rust must be version ${rustMinVersion}"
                    itemDetail+=' or later'
                    itemFix='rustup update stable'
                fi
                ;;
            '')
                itemStatus='manual'
                itemDetail='no `cargo` on PATH; is `scripts/dev-setup.sh`'
                itemDetail+=' sourced?'
                ;;
            *)
                itemStatus='manual'
                itemDetail="cargo at ${cargoPath} is not a rustup proxy;"
                itemDetail+=" ${docPointer}"
                ;;
        esac
    fi
}

function check-wasm-target {
    reset-item 'wasm32-wasip2 target'
    if ! command -v rustup >/dev/null 2>&1 \
        || ! rustup default >/dev/null 2>&1; then
        itemStatus='missing'
        itemDetail='not installed; needs the Rust toolchain first'
        itemFix='rustup target add wasm32-wasip2'
    elif rustup target list --installed 2>/dev/null \
        | grep -qx 'wasm32-wasip2'; then
        itemDetail='installed'
    else
        itemStatus='missing'
        itemDetail='not installed'
        itemFix='rustup target add wasm32-wasip2'
    fi
}

# Common shape for the WASM tools: `$1` is the command to probe, `$2` the
# Homebrew formula, `$3` the `cargo install` crate, `$4` the oldest supported
# version.
function check-wasm-tool {
    local name="$1" formula="$2" crate="$3" least="$4"
    reset-item "${name}"
    local versionText
    versionText="$(version-of "${name}" --version)"
    if [[ -n ${versionText} ]] && version-at-least "${versionText}" "${least}"
    then
        itemDetail="${versionText}"
    elif [[ -n ${versionText} ]]; then
        itemStatus='missing'
        itemDetail="${versionText}; \`${name}\` must be version ${least} or"
        itemDetail+=' later'
        if [[ ${platform} == 'mac' ]]; then
            itemFix="brew upgrade ${formula}"
        else
            itemFix="cargo install ${crate}"
        fi
    elif [[ ${platform} == 'mac' ]]; then
        itemStatus='missing'
        itemDetail='not found'
        itemFix="brew install ${formula}"
    else
        itemStatus='missing'
        itemDetail='not found'
        itemFix="cargo install ${crate}"
    fi
}

function check-wasm-tools {
    local least
    least="$(wasm-tool-min-version wasm-tools)" || exit "$?"
    check-wasm-tool 'wasm-tools' 'wasm-tools' 'wasm-tools' "${least}"
}

function check-wasmtime {
    local least
    least="$(wasm-tool-min-version wasmtime)" || exit "$?"
    check-wasm-tool 'wasmtime' 'wasmtime' 'wasmtime-cli' "${least}"
}

# Whether a C compiler is at hand as `cc`. On macOS, `/usr/bin/cc` is there
# even without a developer directory, as a stub that offers to install
# Xcode's command-line tools, so the developer directory must be there too.
function cc-is-present {
    if [[ ${platform} == 'mac' ]] && ! xcode-select -p > /dev/null 2>&1; then
        return 1
    fi

    command -v cc > /dev/null
}

# The C compiler, which the Tree-sitter CLI compiles parsers with. Installed by
# hand: on macOS, `xcode-select --install` only starts an installer that runs
# on its own.
function check-cc {
    reset-item 'cc'
    if cc-is-present; then
        itemDetail="$(version-of cc --version)"
    elif [[ ${platform} == 'mac' ]]; then
        itemStatus='manual'
        itemDetail=$'no C compiler; install Xcode\'s command-line tools'
        itemDetail+=" (\`xcode-select --install\`); ${docPointer}"
    else
        itemStatus='manual'
        itemDetail=$'no C compiler (`cc`); install your distribution\'s'
        itemDetail+=" \`gcc\` or \`clang\` package; ${docPointer}"
    fi
}


#
# `npm` dependency trees
#
# Each is a directory `out/<name>/` with a `package.json` written from the
# tree's declared dependencies (see `npm-tree-manifest`), into whose
# `node_modules/` `scripts/dev-install-deps` installs exactly the versions
# that the tree's checked-in lockfile pins (see `npm-tree-home`), with
# `npm ci`. The install leaves copies of the manifest and the lockfile it was
# made from as stamps, and a tree counts as installed exactly when both
# stamps match the manifest and lockfile as they stand and `npm` has not
# changed the install since. Lockfiles change only through
# `scripts/dev-install-deps --update` or `--upgrade`. No package's install
# script is run (`--ignore-scripts`), as in `lactoserv`: the scripts are a
# way for a package to run code on the machine of whoever installs it, and
# nothing installed here needs its own (see "Installing, checking, and
# updating" in the doc). Based on the
# `lactoserv` project's checked-in lockfiles, with installing and updating
# separated; see "Dependency versions" in `docs/development/building.md`.
#

# The `npm` trees of the JS build and its checks (the `js` scope's): the test
# tooling, the library tree that `scripts/dev-build` assembles, the linter
# (`scripts/dev-lint`), and the typechecker (`scripts/dev-typecheck`).
npmTrees=(tester flan-js lint typecheck)

# Every `npm` tree: those above, and the editor tooling's (the `editors`
# scope's), which holds the Tree-sitter CLI.
allNpmTrees=("${npmTrees[@]}" editors)

# Sets `npmTreeHome` to the checked-in directory that holds the named `npm`
# tree's lockfile (`package-lock.json`) and the source of its manifest: for
# the test tooling, its own `package.json`; for the library tree, its
# packages, each declaring its own external dependencies; for the linter and
# the typechecker, a `package.json` of their own; for the editor tooling,
# `src/editors/package.json`. The linter's follows the major versions that the
# `lactoserv` project's linter uses. (It sets a variable rather than printing,
# to spare the install checks that every dev script makes at startup a
# subshell.)
function npm-tree-home {
    case "$1" in
        tester|flan-js|editors) npmTreeHome="${srcDir}/$1" ;;
        lint|typecheck)         npmTreeHome="${projectDir}/scripts/lib/$1" ;;
        *)
            echo "Unknown npm tree: $1" 1>&2
            return 1
            ;;
    esac
}

# Prints the manifest (`package.json`) of the named `npm` tree. The library
# tree's carries its packages' external dependencies. The typechecker's
# carries its own (the compiler and type declarations) plus those of the
# trees it checks, the library's packages and the test tooling, so that the
# copied source resolves its imports there; each range stays declared in one
# place.
function npm-tree-manifest {
    local name="$1"
    local makeManifest="${srcDir}/tester/build/make-tree-manifest.js"

    npm-tree-home "${name}" || return "$?"
    local home="${npmTreeHome}"

    case "${name}" in
        tester|lint|editors)
            cat "${home}/package.json"
            ;;
        flan-js)
            node "${makeManifest}" flan-js-build "${home}"
            ;;
        typecheck)
            node "${makeManifest}" flan-typecheck "${home}/package.json" \
                "${srcDir}/flan-js" "${srcDir}/tester/package.json"
            ;;
    esac
}

# Writes the named `npm` tree's manifest to `out/<name>/package.json`, leaving
# the file untouched if it is already current.
function write-npm-tree-manifest {
    local name="$1"
    local dir="${outDir}/${name}"
    local manifest

    manifest="$(npm-tree-manifest "${name}")" || return "$?"
    mkdir -p "${dir}" || return "$?"

    if [[ ! -r ${dir}/package.json ]] \
        || [[ "$(cat "${dir}/package.json")" != "${manifest}" ]]; then
        printf '%s\n' "${manifest}" > "${dir}/package.json"
    fi
}

# Whether the named `npm` tree is installed from its current
# `out/<name>/package.json` and its checked-in lockfile, and untouched by
# `npm` since (which rewrites `node_modules/.package-lock.json` whenever it
# changes the install). Looks only at files; runs no `npm`.
function npm-tree-is-installed {
    local name="$1"
    local dir="${outDir}/${name}"
    local stamp="${dir}/node_modules/.installed"

    npm-tree-home "${name}" || return 1
    local lockfile="${npmTreeHome}/package-lock.json"

    [[ -r ${dir}/package.json && -r ${lockfile} ]] \
    && cmp -s "${dir}/package.json" "${stamp}-package.json" \
    && cmp -s "${lockfile}" "${stamp}-package-lock.json" \
    && [[ ! ${dir}/node_modules/.package-lock.json -nt \
        ${stamp}-package-lock.json ]]
}

# Notes Node as needed, and the named `npm` tree as missing if it is not
# installed from its `out/<name>/package.json` and its checked-in lockfile.
function require-npm-tree {
    local name="$1"

    require-tool node

    if ! npm-tree-is-installed "${name}"; then
        note-missing-item "npm:${name}" "npm packages in out/${name}"
    fi
}

# Checks that the named `npm` tree's checked-in lockfile exists and was made
# from its manifest (which must already be written), with
# `src/tester/build/check-lockfile.js`. If not, reports that, naming the update
# step, and returns nonzero. Reaches nothing.
function check-npm-tree-lockfile {
    local name="$1"
    local problems

    npm-tree-home "${name}" || return "$?"
    local lockfile="${npmTreeHome}/package-lock.json"

    if [[ ! -r ${lockfile} ]]; then
        echo "No lockfile ${lockfile#"${projectDir}/"} for out/${name}."
        echo '`scripts/dev-install-deps --update` makes it; commit the result.'
        return 1
    fi

    if problems="$(
        node "${srcDir}/tester/build/check-lockfile.js" \
            "${outDir}/${name}/package.json" "${lockfile}"
    )"; then
        return 0
    fi

    echo "The lockfile ${lockfile#"${projectDir}/"} was not made from" \
        "out/${name}/package.json:"
    sed 's/^/  * /' <<< "${problems}"
    echo 'After changing a declared dependency, update the lockfile to agree'
    echo 'with `scripts/dev-install-deps --update`, and commit the result.'
    return 1
}

# Network: installs the named `npm` tree's packages exactly as its checked-in
# lockfile pins them, with `npm ci`, unless they are installed already. The
# manifest must already be written. Installs nothing if the lockfile is
# missing or was not made from the manifest.
function install-npm-tree {
    local name="$1"
    local dir="${outDir}/${name}"
    local stamp="${dir}/node_modules/.installed"
    local lockfile

    if npm-tree-is-installed "${name}"; then
        return 0
    fi

    check-npm-tree-lockfile "${name}" || return "$?"
    npm-tree-home "${name}" || return "$?"
    lockfile="${npmTreeHome}/package-lock.json"

    rm -f "${stamp}-package.json" "${stamp}-package-lock.json" \
    && cp "${lockfile}" "${dir}/package-lock.json" \
    && (
        cd "${dir}" \
        && npm ci --ignore-scripts --no-audit --no-fund --loglevel=error
    ) \
    || return "$?"

    # With no dependencies, `npm ci` makes no `node_modules` at all.
    mkdir -p "${dir}/node_modules" \
    && cp "${dir}/package.json" "${stamp}-package.json" \
    && cp "${lockfile}" "${stamp}-package-lock.json"
}

# Network: exits with a message if the given URL cannot be fetched within
# ten seconds. An update of a lockfile checks its registry with this first,
# since `npm` otherwise retries for minutes before it reports that it cannot
# reach one. The second argument says what the URL is, for the message.
function exit-if-unreachable {
    local url="$1"
    local what="$2"

    if ! node -e '
        fetch(process.argv[1], { signal: AbortSignal.timeout(10_000) })
            .then(() => process.exit(0), () => process.exit(1));
    ' "${url}"; then
        echo "Cannot reach the ${what} (${url}); updating a lockfile needs" \
            'the network.' 1>&2
        exit 1
    fi
}

# Network: rewrites the named `npm` tree's checked-in lockfile from its
# manifest (which must already be written), with `npm install
# --package-lock-only` in a scratch directory under `out/`, which resolves
# versions and installs nothing. With `keep`, resolution starts from the
# current lockfile, so every pinned version that the manifest still allows
# stays pinned; with `newest`, every dependency resolves to the newest
# version its range allows. Prints whether the lockfile changed.
function update-npm-tree-lockfile {
    local name="$1"
    local how="$2"
    local workDir="${outDir}/npm-update/${name}"

    npm-tree-home "${name}" || return "$?"
    local lockfile="${npmTreeHome}/package-lock.json"

    rm -rf "${workDir:?}" \
    && mkdir -p "${workDir}" \
    && cp "${outDir}/${name}/package.json" "${workDir}/package.json" \
    || return "$?"

    if [[ ${how} == 'keep' && -r ${lockfile} ]]; then
        cp "${lockfile}" "${workDir}/package-lock.json" || return "$?"
    fi

    (
        cd "${workDir}" \
        && npm install --package-lock-only --ignore-scripts --no-audit \
            --no-fund --loglevel=error > /dev/null
    ) \
    || return "$?"

    if cmp -s "${workDir}/package-lock.json" "${lockfile}"; then
        echo "unchanged: ${lockfile#"${projectDir}/"}"
    else
        cp "${workDir}/package-lock.json" "${lockfile}" || return "$?"
        echo "updated:   ${lockfile#"${projectDir}/"}"
    fi

    rm -rf "${workDir:?}"
}


#
# Playwright's Chromium
#
# Playwright keeps its browsers in its own cache, outside this tree. Which
# builds it needs depends on the installed Playwright, so the tester tree must
# be installed to find out.
#

# The Playwright command-line entry point in the tester tree.
playwrightCli="${outDir}/tester/node_modules/playwright/cli.js"

# Prints the directories Playwright needs for its Chromium (the browser, its
# headless shell, and `ffmpeg`), one per line. A dry run of its installer
# only reports them; it reaches nothing.
function playwright-chromium-dirs {
    node "${playwrightCli}" install --dry-run chromium \
    | sed -n 's/^ *Install location: *//p'
}

# Whether Playwright's Chromium is fully installed: every directory it needs
# is present and marked complete (as Playwright's installer marks them).
function playwright-chromium-is-installed {
    local dirs dir

    [[ -r ${playwrightCli} ]] || return 1
    dirs="$(playwright-chromium-dirs)" || return 1
    [[ ${dirs} != '' ]] || return 1

    while read -r dir; do
        [[ -e ${dir}/INSTALLATION_COMPLETE ]] || return 1
    done <<< "${dirs}"
}

# Notes Node as needed, and Playwright's Chromium as missing if it is not
# installed.
function require-playwright-chromium {
    if ! require-tool node; then
        note-missing-item playwright $'Playwright\'s Chromium'
    elif playwright-chromium-is-installed; then
        return 0
    elif [[ ! -r ${playwrightCli} ]]; then
        note-missing-item playwright \
            $'Playwright\'s Chromium (needs Playwright in out/tester)'
    else
        note-missing-item playwright $'Playwright\'s Chromium'
    fi
}

# Network: installs Playwright's Chromium (into Playwright's cache), unless it
# is installed already. The tester tree must be installed.
function install-playwright-chromium {
    if playwright-chromium-is-installed; then
        return 0
    fi

    node "${playwrightCli}" install chromium
}


#
# The Tree-sitter CLI
#
# The editor tooling's `npm` tree pins the `tree-sitter-cli` package, whose
# version is the CLI's. The package holds no binary: its install script
# downloads the one for the platform from the Tree-sitter project's release
# of that version, and checks nothing. That script is not run (no install
# script is; see "`npm` dependency trees" above); in its place, the install
# step downloads the same asset with `src/tester/build/tree-sitter-cli.js`,
# which checks it against the SHA-256 in source
# (`src/tester/build/TreeSitterCliRelease.js`), as the standalone build's Node
# is checked.
#

# The installed `tree-sitter-cli` package, and the CLI binary that the install
# step puts there. The editor tooling runs the binary directly (not the
# package's `cli.js`, which only starts it).
treeSitterCliDir="${outDir}/editors/node_modules/tree-sitter-cli"
treeSitterCli="${treeSitterCliDir}/tree-sitter"

# Where the Tree-sitter CLI keeps its cache (the parsers it compiles, and the
# lock files it compiles them under), in place of the user's cache directory,
# where a restricted run may not write.
treeSitterCacheDir="${outDir}/editors/cache"

# Runs the Tree-sitter CLI with the given arguments, with its cache under
# `out/` (see `treeSitterCacheDir`). The CLI finds its cache directory by the
# XDG convention, on macOS as on Linux.
function run-tree-sitter {
    XDG_CACHE_HOME="${treeSitterCacheDir}" "${treeSitterCli}" "$@"
}

# Whether the Tree-sitter CLI is in place: the binary is there and says it is
# of the installed package's version. Runs the binary, which reaches nothing.
function tree-sitter-cli-is-installed {
    local manifest

    [[ -x ${treeSitterCli} && -r ${treeSitterCliDir}/package.json ]] \
        || return 1

    manifest="$(< "${treeSitterCliDir}/package.json")"
    [[ ${manifest} =~ \"version\":\ *\"([^\"]+)\" ]] || return 1

    [[ "$("${treeSitterCli}" --version 2>/dev/null)" \
        == "tree-sitter ${BASH_REMATCH[1]}"* ]]
}

# Notes what running the Tree-sitter CLI needs, other than the C compiler with
# which its `test` and `parse` compile parsers: Node, and the editor tooling's
# `npm` tree (writing its manifest first) and the CLI in it.
function require-tree-sitter {
    if require-tool node; then
        write-npm-tree-manifest editors || exit "$?"
    fi
    require-npm-tree editors
    require-tree-sitter-cli
}

# Notes Node as needed, and the Tree-sitter CLI as missing if it is not in
# place.
function require-tree-sitter-cli {
    if ! require-tool node || ! tree-sitter-cli-is-installed; then
        note-missing-item tree-sitter \
            'Tree-sitter CLI (`tree-sitter`) in out/editors'
    fi
}

# Network: downloads the Tree-sitter CLI binary of the installed package's
# version, and checks it against the SHA-256 in source, unless it is in place
# already. The editor tooling's `npm` tree must be installed.
function install-tree-sitter-cli {
    if tree-sitter-cli-is-installed; then
        return 0
    fi

    node "${srcDir}/tester/build/tree-sitter-cli.js" --fetch \
        "${treeSitterCliDir}"
}


#
# The Node for the standalone build
#

# Whether the standalone build's Node is in place: the official build of the
# version `src/tester/build/sea-node.js` names, already downloaded.
function sea-node-is-installed {
    node "${srcDir}/tester/build/sea-node.js" --check "${seaNodeDistDir}" \
        > /dev/null
}

# Notes Node as needed, and the standalone build's Node as missing if it is
# not in place.
function require-sea-node {
    local what

    if ! require-tool node; then
        note-missing-item sea-node 'Node for the standalone build'
    elif what="$(
        node "${srcDir}/tester/build/sea-node.js" --check "${seaNodeDistDir}"
    )"; then
        return 0
    else
        note-missing-item sea-node "${what}"
    fi
}

# Network: downloads the official Node build for the standalone build, and
# checks it against the checksum in source, unless it is already in place.
function install-sea-node {
    node "${srcDir}/tester/build/sea-node.js" --fetch "${seaNodeDistDir}"
}


#
# Rust crates
#
# Cargo keeps downloaded crates in its own cache (under `~/.cargo`), outside
# this tree, and the workspace's checked-in `Cargo.lock` pins their versions.
# Every `cargo` run here is offline and leaves `Cargo.lock` as it stands
# (`--frozen`), except the fetch in the install step, which is online and
# still leaves it (`--locked`), and the install step's `--update` and
# `--upgrade`, which rewrite it.
#

# Runs `cargo` in the Rust workspace, offline and with `Cargo.lock` as it
# stands, with the project's `PATH` additions in effect (so that `cargo` is
# the `rustup` proxy).
function cargo-in-workspace {
    use-dev-setup
    (cd "${rustDir}" && cargo --frozen "$@")
}

# Whether every crate the Rust workspace needs (for any target), at the
# versions `Cargo.lock` pins, is in Cargo's cache.
function cargo-crates-are-installed {
    cargo-in-workspace fetch --quiet > /dev/null 2>&1
}

# Notes the Rust toolchain as needed, and the Rust workspace's crates as
# missing if any is not in Cargo's cache.
function require-cargo-crates {
    if ! require-tool rust || ! cargo-crates-are-installed; then
        note-missing-item cargo \
            $'Rust crates for src/flan-rust (in Cargo\'s cache)'
    fi
}

# Network: fetches every crate the Rust workspace needs, for every target, at
# the versions `Cargo.lock` pins, into Cargo's cache. Fails if `Cargo.lock`
# does not satisfy `Cargo.toml`.
function install-cargo-crates {
    use-dev-setup

    if ! (cd "${rustDir}" && cargo --locked fetch); then
        echo 'If `Cargo.lock` needs updating after a change to a `Cargo.toml`,'
        echo '`scripts/dev-install-deps --update` updates it.'
        return 1
    fi
}

# Network: rewrites the Rust workspace's `Cargo.lock`. With `keep`, only as
# far as the `Cargo.toml` files require (every pinned version they still allow
# stays pinned); with `newest`, every crate goes to the newest version its
# requirement allows. Prints whether the lockfile changed.
function update-cargo-lockfile {
    local how="$1"
    local lockfile="${rustDir}/Cargo.lock"
    local before

    use-dev-setup
    before="$(cat "${lockfile}")" || return "$?"

    if [[ ${how} == 'newest' ]]; then
        (cd "${rustDir}" && cargo update --quiet) || return "$?"
    else
        (cd "${rustDir}" && cargo fetch --quiet) || return "$?"
    fi

    if [[ "$(cat "${lockfile}")" == "${before}" ]]; then
        echo "unchanged: ${lockfile#"${projectDir}/"}"
    else
        echo "updated:   ${lockfile#"${projectDir}/"}"
    fi
}


#
# Building
#

# Mirrors a source tree (such as `tester`) into `out/`. What the build or the
# install step puts into the mirrored tree is kept: `node_modules/` and
# `package-lock.json` (from `scripts/dev-install-deps`), and
# `conformance/generated/` (the conformance file list that `dev-build --js`
# writes, which the tests need).
function sync-tree {
    local name="$1"

    mkdir -p "${outDir}/${name}" || return "$?"
    rsync -a --delete --exclude='/node_modules/' \
        --exclude='/package-lock.json' \
        --exclude='/conformance/generated/' \
        --exclude='/unicode/generated/' \
        "${srcDir}/${name}/" "${outDir}/${name}/"
}

# Assembles a JS package tree (a `src/` directory of packages, such as
# `flan-js`) under `out/` as a Node-resolvable tree: its generated
# top-level `package.json` (see `npm-tree-manifest`), whose external
# dependencies `scripts/dev-install-deps` installs, and each package copied to
# `node_modules/<umbrella>/<package>/`. The caller writes the manifest and
# checks the install first. The packages are copied after the install so that
# `npm` never sees them as extraneous; an install that does run removes them,
# and the next build puts them back.
function sync-package-tree {
    local name="$1"
    local treeSrc="${srcDir}/${name}"
    local treeOut="${outDir}/${name}"
    local modulesOut="${treeOut}/node_modules/${umbrellaName}"

    mkdir -p "${treeOut}" || return "$?"

    # The tree root holds only what is generated here (plus `node_modules`);
    # anything else is stale.
    local entry
    for entry in "${treeOut}"/* "${treeOut}"/.[!.]*; do
        case "$(basename "${entry}")" in
            node_modules|package.json|package-lock.json|bin) ;;
            *) [[ -e ${entry} ]] && rm -rf "${treeOut:?}/$(basename "${entry}")" ;;
        esac
    done

    mkdir -p "${modulesOut}" || return "$?"

    local pkgDir pkgName
    for pkgDir in "${treeSrc}"/*/; do
        pkgName="$(basename "${pkgDir}")"
        mkdir -p "${modulesOut}/${pkgName}" || return "$?"
        rsync -a --delete "${pkgDir}" "${modulesOut}/${pkgName}/" || return "$?"
    done

    # Drop packages that the source does not have.
    for pkgDir in "${modulesOut}"/*/; do
        pkgName="$(basename "${pkgDir}")"
        if [[ ! -d ${treeSrc}/${pkgName} ]]; then
            rm -rf "${modulesOut:?}/${pkgName}"
        fi
    done
}

# Removes everything in `out/` except what `scripts/dev-install-deps` put
# there: each `npm` tree's manifest, lockfile, and `node_modules/` (less the
# project's own packages, which the build copies in), and the standalone
# build's downloaded Node.
function remove-build-output {
    local entry name keep sub

    if [[ ! -d ${outDir} ]]; then
        return 0
    fi

    for entry in "${outDir}"/* "${outDir}"/.[!.]*; do
        [[ -e ${entry} ]] || continue
        name="$(basename "${entry}")"

        if [[ " ${allNpmTrees[*]} " == *" ${name} "* ]]; then
            keep='node_modules package.json package-lock.json'
        elif [[ ${name} == 'node-sea' ]]; then
            keep="$(basename "${seaNodeDistDir}")"
        else
            rm -rf "${entry}" || return "$?"
            continue
        fi

        for sub in "${entry}"/* "${entry}"/.[!.]*; do
            [[ -e ${sub} ]] || continue
            if [[ " ${keep} " != *" $(basename "${sub}") "* ]]; then
                rm -rf "${sub}" || return "$?"
            fi
        done
    done

    rm -rf "${outDir}/flan-js/node_modules/${umbrellaName}"
}
