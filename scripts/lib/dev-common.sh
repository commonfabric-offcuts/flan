# Common definitions for the `dev-*` scripts. Sourced, not run.

# Project directories, derived from this file's location.
devCommonDir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
projectDir="$(cd "${devCommonDir}/../.." && pwd)"
srcDir="${projectDir}/src"
outDir="${projectDir}/out"
unset devCommonDir

# The umbrella under which the project's own JS packages live, as in
# `@this/parser`. The sources spell it literally; a library distribution
# renames it by rewriting package names and import specifiers mechanically.
umbrellaName='@this'

# The Rust workspace, and where Cargo puts its output (see the workspace's
# `.cargo/config.toml`).
rustDir="${srcDir}/fabrival-rust"
rustTargetDir="${outDir}/rust-target"

# Where the standalone build keeps the official Node it builds with, when the
# installed one lacks single-executable-application support. See
# `src/tester/build/sea-node.js`.
seaNodeDistDir="${outDir}/node-sea/node-dist"


#
# Networking rule
#
# Only `scripts/dev-install-deps` (and `scripts/dev-check-prerequisites
# --install`) reach the network. Everything below that installs is called from
# there alone; every other script calls the `require-*` functions instead,
# which only look at what is already in place, and then
# `exit-if-missing-deps`, which reports anything missing in one shared format
# and exits.
#

# What the `require-*` functions found missing, one description each.
missingDeps=()

# If anything was found missing, reports it on stderr, with the install step
# to run, and exits nonzero. Otherwise does nothing.
function exit-if-missing-deps {
    if (( ${#missingDeps[@]} == 0 )); then
        return 0
    fi

    {
        echo 'Missing development dependencies:'
        printf '  * %s\n' "${missingDeps[@]}"
        echo 'Run scripts/dev-install-deps first.'
    } 1>&2

    exit 1
}


#
# `npm` dependency trees
#
# Each is a directory `out/<name>/` with a generated `package.json`, whose
# dependencies `scripts/dev-install-deps` installs into its `node_modules/`.
# The install leaves a copy of the manifest it installed against as a stamp,
# and a tree counts as installed exactly when its manifest matches the stamp.
#

# The `npm` trees: the test tooling, the library tree that `scripts/dev-build`
# assembles, the linter (`scripts/dev-lint`), and the typechecker
# (`scripts/dev-typecheck`).
npmTrees=(tester fabrival-js lint typecheck)

# The linter's manifest, pinned at the major versions the Lactoserv project
# uses.
lintPackageJson=$'{
  "name": "fabrival-lint",
  "version": "0.0.1",
  "type": "module",
  "private": true,
  "dependencies": {
    "@eslint/js": "^10.0.1",
    "@stylistic/eslint-plugin": "^5.10.0",
    "eslint": "^10.10.0",
    "eslint-plugin-jest": "^29.16.6",
    "eslint-plugin-jsdoc": "^64.3.6",
    "globals": "^17.12.0"
  }
}'

# Prints the manifest (`package.json`) of the named `npm` tree. The library
# tree's carries its packages' external dependencies, and the typechecker's
# the same plus the compiler and type declarations (so that the copied source
# resolves its imports there).
function npm-tree-manifest {
    local name="$1"
    local makeManifest="${srcDir}/tester/build/make-tree-manifest.js"

    case "${name}" in
        tester)
            cat "${srcDir}/tester/package.json"
            ;;
        fabrival-js)
            node "${makeManifest}" "${srcDir}/fabrival-js" fabrival-js-build
            ;;
        lint)
            echo "${lintPackageJson}"
            ;;
        typecheck)
            node "${makeManifest}" "${srcDir}/fabrival-js" fabrival-typecheck \
                '@types/jest=^30.0.0' '@types/node=^24.0.0' \
                'esbuild=^0.28.2' 'typescript=^5.9.0'
            ;;
        *)
            echo "Unknown npm tree: ${name}" 1>&2
            return 1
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

# The stamp an install leaves in the named `npm` tree.
function npm-tree-stamp {
    echo "${outDir}/$1/node_modules/.installed-package.json"
}

# Whether the named `npm` tree is installed against its current
# `out/<name>/package.json`. Looks only at files; runs no `npm`.
function npm-tree-is-installed {
    local name="$1"
    local stamp

    stamp="$(npm-tree-stamp "${name}")"
    [[ -r ${outDir}/${name}/package.json && -r ${stamp} ]] \
    && cmp -s "${outDir}/${name}/package.json" "${stamp}"
}

# Notes the named `npm` tree as missing if it is not installed against its
# `out/<name>/package.json`.
function require-npm-tree {
    local name="$1"

    if ! npm-tree-is-installed "${name}"; then
        missingDeps+=("npm packages in out/${name}")
    fi
}

# Network: installs the named `npm` tree against its manifest (which must
# already be written), unless it is installed already.
function install-npm-tree {
    local name="$1"
    local dir="${outDir}/${name}"

    if npm-tree-is-installed "${name}"; then
        return 0
    fi

    (cd "${dir}" && npm install --no-audit --no-fund --loglevel=error) \
    || return "$?"

    # With no dependencies, `npm install` makes no `node_modules` at all.
    mkdir -p "${dir}/node_modules" \
    && cp "${dir}/package.json" "$(npm-tree-stamp "${name}")"
}


#
# Playwright's Chromium
#
# Playwright keeps its browsers in its own cache, outside this tree. Which
# builds it wants depends on the installed Playwright, so the tester tree must
# be installed to ask.
#

# The Playwright command-line entry point in the tester tree.
playwrightCli="${outDir}/tester/node_modules/playwright/cli.js"

# Prints the directories Playwright wants for its Chromium (the browser, its
# headless shell, and `ffmpeg`), one per line. A dry run of its installer
# only reports them; it reaches nothing.
function playwright-chromium-dirs {
    node "${playwrightCli}" install --dry-run chromium \
    | sed -n 's/^ *Install location: *//p'
}

# Whether Playwright's Chromium is fully installed: every directory it wants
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

# Notes Playwright's Chromium as missing if it is not installed.
function require-playwright-chromium {
    if playwright-chromium-is-installed; then
        return 0
    elif [[ ! -r ${playwrightCli} ]]; then
        missingDeps+=($'Playwright\'s Chromium (needs Playwright in out/tester)')
    else
        missingDeps+=($'Playwright\'s Chromium')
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
# The Node for the standalone build
#

# Whether the standalone build has a Node with single-executable-application
# support: the installed one, or the official build already downloaded.
function sea-node-is-installed {
    node "${srcDir}/tester/build/sea-node.js" --check "${seaNodeDistDir}" \
        > /dev/null
}

# Notes the standalone build's Node as missing if it is not in place.
function require-sea-node {
    local what

    if what="$(
        node "${srcDir}/tester/build/sea-node.js" --check "${seaNodeDistDir}"
    )"; then
        return 0
    fi

    missingDeps+=("${what}")
}

# Network: downloads the official Node build for the standalone build, unless
# the installed Node can build it or the download is already in place.
function install-sea-node {
    node "${srcDir}/tester/build/sea-node.js" --fetch "${seaNodeDistDir}"
}


#
# Rust crates
#
# Cargo keeps downloaded crates in its own cache (under `~/.cargo`), outside
# this tree. Every `cargo` run here is offline, except the fetch in the
# install step.
#

# Runs `cargo` in the Rust workspace, offline, with the project's `PATH`
# additions in effect (so that `cargo` is the `rustup` proxy).
function cargo-in-workspace {
    . "${projectDir}/scripts/dev-setup.sh"
    (cd "${rustDir}" && CARGO_NET_OFFLINE=true cargo "$@")
}

# Whether every crate the Rust workspace needs (for any target) is in Cargo's
# cache.
function cargo-crates-are-installed {
    cargo-in-workspace fetch --quiet > /dev/null 2>&1
}

# Notes the Rust workspace's crates as missing if any is not in Cargo's cache.
function require-cargo-crates {
    if ! cargo-crates-are-installed; then
        missingDeps+=($'Rust crates for src/fabrival-rust (in Cargo\'s cache)')
    fi
}

# Network: fetches every crate the Rust workspace needs, for every target,
# into Cargo's cache.
function install-cargo-crates {
    . "${projectDir}/scripts/dev-setup.sh"
    (cd "${rustDir}" && CARGO_NET_OFFLINE=false cargo fetch)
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
        "${srcDir}/${name}/" "${outDir}/${name}/"
}

# Assembles a JS package tree (a `src/` directory of packages, such as
# `fabrival-js`) under `out/` as a Node-resolvable tree: its generated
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

    # Drop packages that no longer exist in the source.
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

        if [[ " ${npmTrees[*]} " == *" ${name} "* ]]; then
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

    rm -rf "${outDir}/fabrival-js/node_modules/${umbrellaName}"
}
