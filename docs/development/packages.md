Package dependencies
====================

The packages of the JavaScript implementation, under `src/flan-js/`, and
their dependencies on one another, as each package's `package.json` declares
them. An arrow goes from a package to a package it depends on, so a package is
drawn above what it depends on. The graph is transitively reduced: a
dependency which another dependency of the same package implies is not drawn.
A package's full set of dependencies is its `package.json`'s.

![The package dependency graph](./packages.svg)

`@this/flan`, the umbrella, is the library's public API: it depends on the
packages whose classes it re-exports, by name. The other packages import what
they use from the package which defines it, never through the umbrella (except
the umbrella's own `Flan`), so the graph shows each package's real dependencies.
See "Public API and internals" in the [JavaScript coding
guidelines](./coding-guidelines/javascript.md#public-api-and-internals).

The diagram is generated. `src/tester/lint/package-graph.js` writes its
source, [`packages.dot`](./packages.dot), from the manifests, and
`scripts/dev-render-graph` regenerates that file and renders it to
`packages.svg`; run it after a change to any package's `@this/*`
dependencies, and commit both files. `scripts/dev-lint` checks that
`packages.dot` is what the manifests make. See "Rendering the package
diagram" in [Building](./building.md#rendering-the-package-diagram).
