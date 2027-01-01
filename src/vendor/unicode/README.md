Unicode Data
============

The files of Unicode's data which this project is built from, exactly as Unicode
publishes them. They determine everything in the manual which depends on the
properties that Unicode gives characters (see [the Unicode
version](../../flan-system/skeletons/core/implementation.flan#the-unicode-version)).

The version of Unicode is:

Version: 18.0.0

That line is the one statement of the version. The tools read it, and a check
reports whatever disagrees with it (see "Checks", below).

## The files

Each file is at the path here which it has under
<code>https://www.unicode.org/Public/<i>version</i>/</code>, and is not to be
edited: it is as it was fetched, byte for byte. [`SHA256SUMS`](./SHA256SUMS)
lists them all, in the format of `shasum`, so that `shasum -c SHA256SUMS`, run
here, checks them.

* `ucd/extracted/DerivedGeneralCategory.txt`: `General_Category`.
* `ucd/DerivedCoreProperties.txt`: `Default_Ignorable_Code_Point` and
  `Indic_Conjunct_Break`, among others.
* `ucd/PropList.txt`: `Prepended_Concatenation_Mark`, among others.
* `ucd/EastAsianWidth.txt`: `East_Asian_Width`.
* `ucd/HangulSyllableType.txt`: `Hangul_Syllable_Type`.
* `ucd/auxiliary/GraphemeBreakProperty.txt`: `Grapheme_Cluster_Break`.
* `ucd/auxiliary/GraphemeBreakTest.txt`: Unicode's test of an implementation of
  grapheme clusters.
* `ucd/emoji/emoji-data.txt`: `Emoji`, `Emoji_Modifier`, `Emoji_Modifier_Base`,
  and `Extended_Pictographic`, among others.
* `emoji/emoji-sequences.txt` and `emoji/emoji-zwj-sequences.txt`: together,
  `RGI_Emoji`, the emoji which are recommended for general interchange.

One more is not under that directory:

* [`license.txt`](./license.txt), from <https://www.unicode.org/license.txt>:
  the license of the files, Unicode License V3, as it was when they were fetched
  (the years in its notice change). It requires its notice to go with copies of
  them, or to be in the documentation of what has them.

What is generated from the files is build output, and is never here.

## Checks

`scripts/dev-lint --js` checks that the files are the ones which `SHA256SUMS`
lists, and that the version in the heading of each is the one above
(`src/tester/lint/check-unicode-data.js`). `scripts/dev-lint --docs` checks that
the manual states the same version (`src/tester/lint/check-docs.js`).

The JS is built from the files, and the Rust takes its data from crates.
`src/flan-rust/flan-text-width/tests/unicode_data.rs`, which `scripts/dev-test
--rust` runs, checks that those agree with the files.

## Changing the version

* Fetch each file from under the new version's directory into its place here,
  and the license if it has changed. Change the version above, and make
  `SHA256SUMS` again:

  ```
  find . -name '*.txt' | sed 's,^\./,,' | LC_ALL=C sort \
      | xargs shasum -a 256 > SHA256SUMS
  ```

* Read the "Modifications" sections of
  [UAX #29](https://www.unicode.org/reports/tr29/) and
  [UTS #51](https://www.unicode.org/reports/tr51/), since the rules can change
  along with the data.
* Move the Rust's crates (`emojis`, `icu_properties`, and
  `unicode-segmentation`) to their releases of that version.
* Change the version in the manual, and wherever else `scripts/dev-lint` or a
  test reports it.
