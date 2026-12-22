//! Checks that the crates from which the Rust implementation takes its Unicode
//! data have that of the release's version of Unicode: that what they give is
//! what Unicode's own files, in `src/vendor/unicode/`, which the JS is built
//! from, state. Each property which the workspace uses is checked on every code
//! point, so that a change of one of those crates' versions, or of the files,
//! which leaves the others behind fails here. The versions of the crates are
//! pinned once for the workspace, so this covers its other crates too.

use std::collections::HashSet;

use icu_properties::props::{
    BinaryProperty, DefaultIgnorableCodePoint, EastAsianWidth, EmojiModifier, EmojiModifierBase,
    ExtendedPictographic, GeneralCategory, GraphemeClusterBreak, HangulSyllableType,
    PrependedConcatenationMark,
};
use icu_properties::{CodePointMapData, CodePointSetData, PropertyNamesLong, PropertyNamesShort};
use unicode_segmentation::UnicodeSegmentation;

/// How many code points there are.
const CODE_POINT_COUNT: usize = 0x11_0000;

/// The text of one of the files, by its path within `src/vendor/unicode/`.
macro_rules! unicode_file {
    ($path:literal) => {
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../vendor/unicode/",
            $path
        ))
    };
}

/// The fields of each line of a file which has any, without its comment.
fn lines_of(text: &str) -> impl Iterator<Item = Vec<&str>> {
    text.lines()
        .map(|line| line.split('#').next().unwrap().trim())
        .filter(|line| !line.is_empty())
        .map(|line| line.split(';').map(str::trim).collect())
}

/// Parses a code point in hex.
fn code_point_from(hex: &str) -> u32 {
    u32::from_str_radix(hex, 16).unwrap()
}

/// Parses a sequence of code points in hex, none of them a surrogate.
fn string_from<'a>(hexes: impl Iterator<Item = &'a str>) -> String {
    hexes
        .map(|hex| char::from_u32(code_point_from(hex)).unwrap())
        .collect()
}

/// The code points of a field which is one of them or a range.
fn range_from(field: &str) -> std::ops::RangeInclusive<u32> {
    let (first, last) = field.split_once("..").unwrap_or((field, field));

    code_point_from(first)..=code_point_from(last)
}

/// The value of every code point which `value_of` gets from the fields after
/// the first of some line of the file, or else `default`.
fn values_of<'a, T: Copy>(
    text: &'a str,
    default: T,
    value_of: impl Fn(&[&'a str]) -> Option<T>,
) -> Vec<T> {
    let mut result = vec![default; CODE_POINT_COUNT];

    for fields in lines_of(text) {
        if let Some(value) = value_of(&fields[1..]) {
            for code_point in range_from(fields[0]) {
                result[code_point as usize] = value;
            }
        }
    }

    result
}

/// Checks a property on every code point, given what the file states and what
/// the crate gives.
fn check_every<T: PartialEq + std::fmt::Debug>(expected: &[T], actual: impl Fn(u32) -> T) {
    let wrong: Vec<_> = (0..)
        .zip(expected)
        .map(|(code_point, value)| (code_point, value, actual(code_point)))
        .filter(|(_, value, got)| *value != got)
        .collect();

    assert!(
        wrong.is_empty(),
        "{} code points differ (code point, file's, crate's), among them {:x?}",
        wrong.len(),
        &wrong[..wrong.len().min(5)]
    );
}

/// Every string with the property `RGI_Emoji`, by the files.
fn rgi_emoji() -> HashSet<String> {
    let mut result = HashSet::new();

    for text in [
        unicode_file!("emoji/emoji-sequences.txt"),
        unicode_file!("emoji/emoji-zwj-sequences.txt"),
    ] {
        for fields in lines_of(text) {
            if fields[0].contains(' ') {
                result.insert(string_from(fields[0].split(' ')));
            } else {
                result.extend(
                    range_from(fields[0]).map(|cp| char::from_u32(cp).unwrap().to_string()),
                );
            }
        }
    }

    result
}

#[test]
fn versions_are_the_one_of_the_files() {
    let version = unicode_file!("README.md")
        .lines()
        .find_map(|line| line.strip_prefix("Version: "))
        .unwrap();
    let (major, minor, update) = unicode_segmentation::UNICODE_VERSION;

    assert_eq!(format!("{major}.{minor}.{update}"), version);

    let emojis = emojis::UNICODE_VERSION;

    assert_eq!(format!("{}.{}.0", emojis.major(), emojis.minor()), version);
}

#[test]
fn general_category_is_as_in_the_files() {
    let map = CodePointMapData::<GeneralCategory>::new();
    let names = PropertyNamesShort::<GeneralCategory>::new();
    let expected = values_of(
        unicode_file!("ucd/extracted/DerivedGeneralCategory.txt"),
        "",
        |fields| Some(fields[0]),
    );

    check_every(&expected, |cp| names.get(map.get32(cp)).unwrap());

    // What a message shows as an escape is by that property.
    let not_graphic: Vec<_> = (0..)
        .zip(&expected)
        .map(|(cp, value)| cp != 0x20 && (value.starts_with('C') || value.starts_with('Z')))
        .collect();

    check_every(&not_graphic, flan_util::is_non_graphic);
}

#[test]
fn east_asian_width_is_as_in_the_files() {
    let map = CodePointMapData::<EastAsianWidth>::new();
    let names = PropertyNamesShort::<EastAsianWidth>::new();
    let expected = values_of(unicode_file!("ucd/EastAsianWidth.txt"), "N", |fields| {
        Some(fields[0])
    });

    check_every(&expected, |cp| names.get(map.get32(cp)).unwrap());
}

#[test]
fn hangul_syllable_type_is_as_in_the_files() {
    let map = CodePointMapData::<HangulSyllableType>::new();
    let names = PropertyNamesShort::<HangulSyllableType>::new();
    let expected = values_of(
        unicode_file!("ucd/HangulSyllableType.txt"),
        "NA",
        |fields| Some(fields[0]),
    );

    check_every(&expected, |cp| names.get(map.get32(cp)).unwrap());
}

#[test]
fn grapheme_cluster_break_is_as_in_the_files() {
    let map = CodePointMapData::<GraphemeClusterBreak>::new();
    let names = PropertyNamesLong::<GraphemeClusterBreak>::new();
    let expected = values_of(
        unicode_file!("ucd/auxiliary/GraphemeBreakProperty.txt"),
        "Other",
        |fields| Some(fields[0]),
    );

    check_every(&expected, |cp| names.get(map.get32(cp)).unwrap());
}

/// Checks which code points have a property, against a file which lists those
/// which do.
fn check_flags<P: BinaryProperty>(text: &str) {
    let name = std::str::from_utf8(P::NAME).unwrap();
    let expected = values_of(text, false, |fields| (fields[0] == name).then_some(true));

    assert!(expected.contains(&true), "{name}");
    check_every(&expected, |cp| CodePointSetData::new::<P>().contains32(cp));
}

#[test]
fn flags_are_as_in_the_files() {
    let derived = unicode_file!("ucd/DerivedCoreProperties.txt");
    let list = unicode_file!("ucd/PropList.txt");
    let emoji = unicode_file!("ucd/emoji/emoji-data.txt");

    check_flags::<DefaultIgnorableCodePoint>(derived);
    check_flags::<PrependedConcatenationMark>(list);
    check_flags::<EmojiModifier>(emoji);
    check_flags::<EmojiModifierBase>(emoji);
    check_flags::<ExtendedPictographic>(emoji);
}

#[test]
fn rgi_emoji_are_those_of_the_files() {
    let expected = rgi_emoji();
    let mut missing: Vec<_> = expected
        .iter()
        .filter(|e| emojis::get(e).map(emojis::Emoji::as_str) != Some(e.as_str()))
        .map(String::as_str)
        .collect();

    missing.sort_unstable();

    // The crate leaves out the skin tones and the kinds of hair, each a part of
    // other emoji, and one of `RGI_Emoji` alone too. Their width is the same
    // either way, as the next assertion checks, since each is wide.
    assert_eq!(
        missing,
        ["🏻", "🏼", "🏽", "🏾", "🏿", "🦰", "🦱", "🦲", "🦳"]
    );

    for emoji in &expected {
        assert_eq!(flan_text_width::display_width(emoji), 2, "{emoji:?}");
    }

    let extra: Vec<_> = emojis::iter()
        .flat_map(|e| {
            std::iter::once(e.as_str()).chain(
                e.skin_tones()
                    .into_iter()
                    .flatten()
                    .map(emojis::Emoji::as_str),
            )
        })
        .filter(|e| !expected.contains(*e))
        .collect();

    assert!(extra.is_empty(), "{extra:?}");
}

#[test]
fn segmentation_passes_the_test_of_the_files() {
    let mut count = 0;

    for fields in lines_of(unicode_file!("ucd/auxiliary/GraphemeBreakTest.txt")) {
        let clusters: Vec<_> = fields[0]
            .split('÷')
            .map(str::trim)
            .filter(|cluster| !cluster.is_empty())
            .map(|cluster| string_from(cluster.split(" × ")))
            .collect();
        let text = clusters.concat();

        assert_eq!(text.graphemes(true).collect::<Vec<_>>(), clusters);
        count += 1;
    }

    assert!(count > 800);
}
