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

# Copies a source tree to its place under `out/`, exactly, except that an
# existing `node_modules` in the destination is preserved.
function sync-tree {
    local name="$1"

    mkdir -p "${outDir}/${name}" || return "$?"
    rsync -a --delete --exclude='/node_modules/' \
        "${srcDir}/${name}/" "${outDir}/${name}/"
}
