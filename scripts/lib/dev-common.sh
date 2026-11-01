# Common definitions for the `dev-*` scripts. Sourced, not run.

# Project directories, derived from this file's location.
devCommonDir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
projectDir="$(cd "${devCommonDir}/../.." && pwd)"
srcDir="${projectDir}/src"
outDir="${projectDir}/out"
unset devCommonDir

# Runs `npm install` in the given directory, if its `package.json` has changed
# since the last install there (or there has been no install). Extra arguments
# are passed to `npm install`.
function npm-install-if-needed {
    local dir="$1"
    shift

    local stamp="${dir}/node_modules/.installed-package.json"

    if [[ -r ${stamp} ]] && cmp -s "${dir}/package.json" "${stamp}"; then
        return 0
    fi

    echo "Installing dependencies in ${dir#${projectDir}/}..."
    (cd "${dir}" && npm install --no-audit --no-fund --loglevel=error "$@") \
    || return "$?"

    # With no dependencies, `npm install` makes no `node_modules` at all.
    mkdir -p "${dir}/node_modules" \
    && cp "${dir}/package.json" "${stamp}"
}

# The Rust workspace, and where Cargo puts its output (see the workspace's
# `.cargo/config.toml`).
rustDir="${srcDir}/fabrival-rust"
rustTargetDir="${outDir}/rust-target"

# Runs `cargo` in the Rust workspace, with the project's `PATH` additions in
# effect (so that `cargo` is the `rustup` proxy).
function cargo-in-workspace {
    . "${projectDir}/scripts/dev-setup.sh"
    (cd "${rustDir}" && cargo "$@")
}

# Mirrors a source tree (such as `tester`) into `out/`. What a build generates
# into the mirrored tree is kept: `node_modules/` and
# `conformance/generated/` (the conformance file list that `dev-build --js`
# writes, which the tests need).
function sync-tree {
    local name="$1"

    mkdir -p "${outDir}/${name}" || return "$?"
    rsync -a --delete --exclude='/node_modules/' \
        --exclude='/conformance/generated/' \
        "${srcDir}/${name}/" "${outDir}/${name}/"
}

# The umbrella under which the project's own JS packages live, as in
# `@this/parser`. The sources spell it literally; a library distribution
# renames it by rewriting package names and import specifiers mechanically.
umbrellaName='@this'

# Assembles a JS package tree (a `src/` directory of packages, such as
# `fabrival-js`) under `out/` as a Node-resolvable tree: a generated top-level
# `package.json` carrying the packages' external dependencies, an `npm install`
# of those (if any), and then each package copied to
# `node_modules/<umbrella>/<package>/`. The packages are copied after the
# install so that `npm` never sees them as extraneous.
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

    node "${srcDir}/tester/build/make-tree-manifest.js" \
        "${treeSrc}" "${name}-build" > "${treeOut}/package.json" \
    || return "$?"

    npm-install-if-needed "${treeOut}" || return "$?"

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
