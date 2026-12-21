//! Terminal colors, color depths, depth conversion, and BT.601 luma mode
//! detection.
//!
//! Based on `src/flan-js/std-tty/export/Color.js`, `DepthColor.js`,
//! `ColorLuma.js`, and `src/flan-js/cli-common/export/ColorMode.js`.

use flan_data_model::Value;
use flan_util::{Wtf8String, content_of_wtf8, visible_of_wtf8};

/// The three color depths a terminal may support.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub enum ColorDepth {
    /// The 16 standard ANSI colors.
    Ansi16,
    /// The 256-color xterm palette.
    Xterm256,
    /// 24-bit RGB.
    Rgb,
}

impl ColorDepth {
    /// Returns the symbol name for this depth (`"ansi16"`, `"xterm256"`, or
    /// `"rgb"`).
    pub const fn name(self) -> &'static str {
        match self {
            Self::Ansi16 => "ansi16",
            Self::Xterm256 => "xterm256",
            Self::Rgb => "rgb",
        }
    }

    /// Parses a depth name.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "ansi16" => Some(Self::Ansi16),
            "xterm256" => Some(Self::Xterm256),
            "rgb" => Some(Self::Rgb),
            _ => None,
        }
    }
}

/// Terminal background color mode (`@light` or `@dark`).
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub enum ColorMode {
    /// Light background palette.
    Light,
    /// Dark background palette.
    Dark,
}

impl ColorMode {
    /// Returns the symbol name for this mode (`"light"` or `"dark"`).
    pub const fn name(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }

    /// Parses a mode name.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "light" => Some(Self::Light),
            "dark" => Some(Self::Dark),
            _ => None,
        }
    }
}

/// An 8-bit-per-channel RGB color.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub struct Rgb {
    /// Red channel (`0..=255`).
    pub r: u8,
    /// Green channel (`0..=255`).
    pub g: u8,
    /// Blue channel (`0..=255`).
    pub b: u8,
}

impl Rgb {
    /// Creates an [`Rgb`] color.
    pub const fn new(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }

    /// Formats this color as `#rrggbb` in lowercase hex.
    pub fn to_hex_string(self) -> String {
        format!("#{:02x}{:02x}{:02x}", self.r, self.g, self.b)
    }

    /// Judges whether a terminal background of this color is light or dark by
    /// BT.601 luma (`299*R + 587*G + 114*B >= 128_000` is [`ColorMode::Light`]).
    pub const fn color_mode(self) -> ColorMode {
        let luma1000 = 299 * (self.r as u32) + 587 * (self.g as u32) + 114 * (self.b as u32);
        if luma1000 >= 128_000 {
            ColorMode::Light
        } else {
            ColorMode::Dark
        }
    }
}

/// The sixteen standard terminal color names in SGR code order (`0..16`).
pub const STANDARD_COLOR_NAMES: [&str; 16] = [
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
    "brightBlack",
    "brightRed",
    "brightGreen",
    "brightYellow",
    "brightBlue",
    "brightMagenta",
    "brightCyan",
    "brightWhite",
];

/// Xterm's default RGB values for the 16 standard colors (`XTerm-col.ad`).
const STANDARD_RGB: [Rgb; 16] = [
    Rgb::new(0x00, 0x00, 0x00),
    Rgb::new(0xcd, 0x00, 0x00),
    Rgb::new(0x00, 0xcd, 0x00),
    Rgb::new(0xcd, 0xcd, 0x00),
    Rgb::new(0x00, 0x00, 0xee),
    Rgb::new(0xcd, 0x00, 0xcd),
    Rgb::new(0x00, 0xcd, 0xcd),
    Rgb::new(0xe5, 0xe5, 0xe5),
    Rgb::new(0x7f, 0x7f, 0x7f),
    Rgb::new(0xff, 0x00, 0x00),
    Rgb::new(0x00, 0xff, 0x00),
    Rgb::new(0xff, 0xff, 0x00),
    Rgb::new(0x5c, 0x5c, 0xff),
    Rgb::new(0xff, 0x00, 0xff),
    Rgb::new(0x00, 0xff, 0xff),
    Rgb::new(0xff, 0xff, 0xff),
];

/// Component levels of the xterm 6x6x6 color cube (indices `16..=231`).
const CUBE_LEVELS: [u8; 6] = [0, 95, 135, 175, 215, 255];

/// Returns the xterm RGB value for any 256-color index (`0..=255`).
pub const fn rgb_of_index(index: u8) -> Rgb {
    if index < 16 {
        STANDARD_RGB[index as usize]
    } else if index < 232 {
        let n = (index - 16) as usize;
        Rgb::new(
            CUBE_LEVELS[n / 36],
            CUBE_LEVELS[(n / 6) % 6],
            CUBE_LEVELS[n % 6],
        )
    } else {
        let gray = 8 + (index - 232) * 10;
        Rgb::new(gray, gray, gray)
    }
}

/// A validated ANSI-16 color index (`0..16`) into [`STANDARD_COLOR_NAMES`].
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub struct Ansi16Index(u8);

impl Ansi16Index {
    /// Creates an [`Ansi16Index`] if `index < 16`, returning `None` otherwise.
    pub const fn new(index: u8) -> Option<Self> {
        if index < 16 { Some(Self(index)) } else { None }
    }

    /// Returns the raw index (`0..16`).
    pub const fn get(self) -> u8 {
        self.0
    }

    /// Returns the standard terminal color name for this index.
    pub const fn name(self) -> &'static str {
        STANDARD_COLOR_NAMES[self.0 as usize]
    }
}

/// One concrete terminal color in the exact form it will be written in.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum Color {
    /// One of the 16 standard colors, stored by validated index `0..16` into
    /// [`STANDARD_COLOR_NAMES`].
    Ansi16(Ansi16Index),
    /// A 256-color xterm index (`0..=255`).
    Xterm256(u8),
    /// A 24-bit RGB color.
    Rgb(Rgb),
}

impl Color {
    /// Returns the form/depth of this color.
    pub const fn form(self) -> ColorDepth {
        match self {
            Self::Ansi16(_) => ColorDepth::Ansi16,
            Self::Xterm256(_) => ColorDepth::Xterm256,
            Self::Rgb(_) => ColorDepth::Rgb,
        }
    }

    /// Parses a single color string (`"red"`, `"xterm28"`, `"#abc"`,
    /// `"#aabbcc"`).
    pub fn parse(text: &str) -> Option<Self> {
        if let Some(idx) = standard_color_index(text) {
            return Some(Self::Ansi16(idx));
        }
        if let Some(idx) = parse_xterm_index(text) {
            return Some(Self::Xterm256(idx));
        }
        if let Some(rgb) = parse_css_rgb(text) {
            return Some(Self::Rgb(rgb));
        }
        None
    }

    /// Parses a single color from a [`Value`] (must be a string in one of the
    /// three color forms).
    pub fn from_value(value: &Value) -> Result<Self, String> {
        let Value::String(s) = value else {
            return Err(format!(
                "Invalid color: must be one color, as a string; got a value of class `{}`.",
                value.value_type().class_name()
            ));
        };
        let Some(text) = s.as_str() else {
            return Err(format!(
                "Invalid color: `\"{}\"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).",
                content_of_wtf8(s)
            ));
        };
        Self::parse(text).ok_or_else(|| {
            format!(
                "Invalid color: `\"{}\"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).",
                content_of_wtf8(s)
            )
        })
    }

    /// Formats this color as its canonical string representation (`"red"`,
    /// `"xterm28"`, or `"#rrggbb"`).
    pub fn to_text(self) -> String {
        match self {
            Self::Ansi16(i) => i.name().to_string(),
            Self::Xterm256(i) => format!("xterm{i}"),
            Self::Rgb(rgb) => rgb.to_hex_string(),
        }
    }

    /// Converts this color to a [`Value::String`].
    pub fn to_value(self) -> Value {
        Value::String(Wtf8String::from(self.to_text()))
    }

    /// Appends SGR parameters for this color (foreground if `foreground`, else
    /// background) into `params`.
    pub fn push_sgr_params(self, foreground: bool, params: &mut Vec<u8>) {
        match self {
            Self::Ansi16(i) => {
                let idx = i.get();
                let base = if idx < 8 { 30 + idx } else { 90 + (idx - 8) };
                params.push(if foreground { base } else { base + 10 });
            }
            Self::Xterm256(i) => {
                params.push(if foreground { 38 } else { 48 });
                params.push(5);
                params.push(i);
            }
            Self::Rgb(rgb) => {
                params.push(if foreground { 38 } else { 48 });
                params.push(2);
                params.push(rgb.r);
                params.push(rgb.g);
                params.push(rgb.b);
            }
        }
    }
}

/// A depth-aware color known at every color depth (`ansi16`, `xterm256`,
/// `rgb`), deriving missing depths from the most precise one given.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DepthColor {
    ansi16: Ansi16Index,
    xterm256: u8,
    rgb: Rgb,
}

impl DepthColor {
    /// Builds a [`DepthColor`] from any non-empty subset of `(ansi16,
    /// xterm256, rgb)`.
    pub fn from_parts(
        ansi16: Option<Ansi16Index>,
        xterm256: Option<u8>,
        rgb: Option<Rgb>,
    ) -> Result<Self, String> {
        if ansi16.is_none() && xterm256.is_none() && rgb.is_none() {
            return Err("Invalid color: no depth given.".to_string());
        }
        let final_rgb = match rgb {
            Some(c) => c,
            None => match xterm256 {
                Some(idx) => rgb_of_index(idx),
                None => rgb_of_index(ansi16.expect("at least one part").get()),
            },
        };
        let final_xterm = match xterm256 {
            Some(idx) => idx,
            None => {
                if rgb.is_none()
                    && let Some(idx) = ansi16
                {
                    idx.get()
                } else {
                    nearest_index(final_rgb, 16, 255)
                }
            }
        };
        let final_ansi16 = match ansi16 {
            Some(idx) => idx,
            None => Ansi16Index::new(nearest_index(final_rgb, 0, 15))
                .expect("nearest_index(0..=15) is always < 16"),
        };
        Ok(Self {
            ansi16: final_ansi16,
            xterm256: final_xterm,
            rgb: final_rgb,
        })
    }

    /// Creates a [`DepthColor`] from a single concrete [`Color`].
    pub fn from_color(color: Color) -> Self {
        match color {
            Color::Ansi16(i) => Self::from_parts(Some(i), None, None).expect("valid"),
            Color::Xterm256(i) => Self::from_parts(None, Some(i), None).expect("valid"),
            Color::Rgb(rgb) => Self::from_parts(None, None, Some(rgb)).expect("valid"),
        }
    }

    /// Parses a depth-aware color from a [`Value`] (either a single color
    /// string or a record with keys among `ansi16`, `xterm256`, `rgb`).
    pub fn from_value(value: &Value) -> Result<Self, String> {
        Self::from_value_with_escaper(value, content_of_wtf8)
    }

    /// Parses a depth-aware color from a [`Value`], escaping invalid color
    /// strings and unknown depth keys with `visible_of_wtf8` (matching
    /// `core:tty`'s `resolvePalette()` error text after `OptionNotWellFormed`
    /// renders its `why` phrase through `visibleOf`).
    pub(crate) fn from_value_for_palette_option(value: &Value) -> Result<Self, String> {
        Self::from_value_with_escaper(value, visible_of_wtf8)
    }

    fn from_value_with_escaper(
        value: &Value,
        escape: fn(&Wtf8String) -> String,
    ) -> Result<Self, String> {
        match value {
            Value::String(s) => {
                let color = s.as_str().and_then(Color::parse).ok_or_else(|| {
                    format!(
                        "Invalid color: `\"{}\"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).",
                        escape(s)
                    )
                })?;
                Ok(Self::from_color(color))
            }
            Value::Record(rec) => {
                let mut ansi16 = None;
                let mut xterm256 = None;
                let mut rgb = None;

                for (key, member) in rec.iter() {
                    let parsed = match member {
                        Value::String(s) => s.as_str().and_then(Color::parse),
                        _ => None,
                    };
                    match key.as_str() {
                        Some("ansi16") => match parsed {
                            Some(Color::Ansi16(i)) => ansi16 = Some(i),
                            _ => {
                                return Err(
                                    "Invalid color: `ansi16` must be a standard color name."
                                        .to_string(),
                                );
                            }
                        },
                        Some("xterm256") => match parsed {
                            Some(Color::Xterm256(i)) => xterm256 = Some(i),
                            _ => {
                                return Err(
                                    "Invalid color: `xterm256` must be an `xterm<N>` index, `xterm0` through `xterm255`."
                                        .to_string(),
                                );
                            }
                        },
                        Some("rgb") => match parsed {
                            Some(Color::Rgb(c)) => rgb = Some(c),
                            _ => {
                                return Err(
                                    "Invalid color: `rgb` must be an RGB value (`#` and three or six hex digits)."
                                        .to_string(),
                                );
                            }
                        },
                        _ => {
                            return Err(format!("Invalid color: unknown depth `{}`.", escape(key)));
                        }
                    }
                }

                Self::from_parts(ansi16, xterm256, rgb)
            }
            _ => Err(format!(
                "Invalid color: a value of class `{}` is not a color.",
                value.value_type().class_name()
            )),
        }
    }

    /// Returns the color's RGB components (given or derived).
    pub const fn rgb(self) -> Rgb {
        self.rgb
    }

    /// Returns the concrete [`Color`] at `depth`.
    pub const fn at_depth(self, depth: ColorDepth) -> Color {
        match depth {
            ColorDepth::Ansi16 => Color::Ansi16(self.ansi16),
            ColorDepth::Xterm256 => Color::Xterm256(self.xterm256),
            ColorDepth::Rgb => Color::Rgb(self.rgb),
        }
    }
}

/// Finds the index in `first..=last` with minimal squared Euclidean RGB
/// distance to `target` (lowest index wins ties).
///
/// Follows `DepthColor.#nearest` in `src/flan-js/std-tty/export/DepthColor.js`
/// and `docs/manual/runtime/tty.md`; the brute-force Euclidean RGB search over
/// the xterm table is also used by substack's `node-x256` and Martin Garcia's
/// `python-x256` (both MIT), which differ only in tie-breaking.
fn nearest_index(target: Rgb, first: u8, last: u8) -> u8 {
    let mut best = first;
    let mut best_dist = u32::MAX;
    for i in first..=last {
        let c = rgb_of_index(i);
        let dr = i32::from(target.r) - i32::from(c.r);
        let dg = i32::from(target.g) - i32::from(c.g);
        let db = i32::from(target.b) - i32::from(c.b);
        let dist = (dr * dr + dg * dg + db * db) as u32;
        if dist < best_dist {
            best = i;
            best_dist = dist;
        }
    }
    best
}

fn standard_color_index(text: &str) -> Option<Ansi16Index> {
    STANDARD_COLOR_NAMES
        .iter()
        .position(|&name| name == text)
        .and_then(|i| Ansi16Index::new(i as u8))
}

fn parse_xterm_index(text: &str) -> Option<u8> {
    let digits = text.strip_prefix("xterm")?;
    if digits.is_empty() || digits.len() > 3 {
        return None;
    }
    if digits.len() > 1 && digits.starts_with('0') {
        return None;
    }
    if !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let value: u16 = digits.parse().ok()?;
    u8::try_from(value).ok()
}

fn parse_css_rgb(text: &str) -> Option<Rgb> {
    let hex = text.strip_prefix('#')?;
    let bytes = hex.as_bytes();
    match bytes.len() {
        3 => {
            let r = hex_digit(bytes[0])? * 17;
            let g = hex_digit(bytes[1])? * 17;
            let b = hex_digit(bytes[2])? * 17;
            Some(Rgb::new(r, g, b))
        }
        6 => {
            let r = (hex_digit(bytes[0])? << 4) | hex_digit(bytes[1])?;
            let g = (hex_digit(bytes[2])? << 4) | hex_digit(bytes[3])?;
            let b = (hex_digit(bytes[4])? << 4) | hex_digit(bytes[5])?;
            Some(Rgb::new(r, g, b))
        }
        _ => None,
    }
}

#[inline]
fn hex_digit(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
