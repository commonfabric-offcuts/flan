#!/bin/bash
#
# Development environment setup for `fabrival`. Meant to be sourced, not run:
#
#     . scripts/dev-setup.sh
#
# Puts the `rustup`-managed Rust toolchain ahead of everything else on `PATH`,
# so that `cargo` and friends are `rustup` proxies (from `~/.cargo/bin` or from
# the keg-only `rustup` Homebrew formula's `bin`) rather than from a Homebrew
# or distribution `rust` package. Also adds `~/.wasmtime/bin`, where the
# `wasmtime` installer script puts its binary. Safe to source repeatedly:
# nothing is added twice.
#
# See `docs/development/building.md` for the installation steps this assumes.

# Prepends the given directory to `PATH`, if it exists and isn't already there.
function fabrival-prepend-path {
    local dir="$1"

    if [[ ! -d ${dir} ]]; then
        return
    fi

    case ":${PATH}:" in
        *":${dir}:"*)
            # Already present.
            ;;
        *)
            PATH="${dir}:${PATH}"
            ;;
    esac
}

# The `rustup` Homebrew formula is keg-only, so its `bin` is not on the default
# path. Prepend it first, and `~/.cargo/bin` after it, so that `~/.cargo/bin`
# ends up in front.
if command -v brew >/dev/null 2>&1; then
    fabrival-prepend-path "$(brew --prefix rustup 2>/dev/null)/bin"
fi
fabrival-prepend-path "${HOME}/.wasmtime/bin"
fabrival-prepend-path "${HOME}/.cargo/bin"

export PATH

unset -f fabrival-prepend-path
