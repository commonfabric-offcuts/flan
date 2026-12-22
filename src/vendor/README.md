Vendor
======

Data and code from elsewhere which this project is built from, checked in as
published. What is here determines part of what a program can observe, and so
part of the behavior of a release. Reproducing a release exactly, as replaying a
vat's messages does, takes the exact files it was built from. With them here,
the repository alone has all of it, and no build depends on being able to fetch
them.

Each directory holds what is from one source, under its own license, which is
beside it. Its `README.md` states where the files are from, which version they
are of, and how to change to another. The files themselves are not to be edited.

* [`unicode/`](./unicode/README.md): Unicode's data files.

The packages which the project takes from `npm` and from Cargo's registry are not
here: its lockfiles pin them (see [dependency
versions](../../docs/development/building.md#dependency-versions)). Nor are
copies which nothing is built from: see the [archive](../../archive/README.md).
