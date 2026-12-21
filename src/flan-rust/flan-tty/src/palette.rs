//! Span styles, palettes, default light/dark palettes, per-mode overrides, and
//! `overlay_palette` / `resolve_palette`.
//!
//! Based on `src/flan-js/std-tty/export/Style.js`, `Palette.js`,
//! `DefaultPalette.js`, `src/flan-js/cli-common/export/PaletteOverride.js`,
//! and `src/flan-system/core/tty.flan`.

use std::collections::BTreeMap;

use flan_data_model::{FabricRecord, Value};
use flan_fval1::{SpanKind, parse_value};
use flan_util::{Wtf8String, content_of_wtf8, visible_of_wtf8};

use crate::color::{Color, ColorDepth, ColorMode, DepthColor};

/// Key for the default style entry in a palette record.
pub const DEFAULT_PALETTE_KEY: &str = "default";

/// Default palette record for a light terminal background (verbatim from
/// `DefaultPalette.LIGHT_TEXT`).
pub const DEFAULT_LIGHT_PALETTE_TEXT: &str = r##"{
  default:      {},
  key:          { bold: true, color: "red" },
  string:       { color: "xterm28" },
  int:          { color: "blue" },
  float:        { color: "blue" },
  boolean:      { bold: true, color: { ansi16: "blue", rgb: "#5454b4" } },
  null:         { bold: true, color: { ansi16: "blue", rgb: "#5454b4" } },
  keyword:      { bold: true,
                color: { ansi16: "brightBlack", rgb: "#8c7458" } },
  type:         { bold: true, color: "xterm28" },
  blob:         { color: { ansi16: "magenta", rgb: "#a000a0" } },
  symbol:       { color: "xterm28" },
  prefix:       { bold: true,
                color: { ansi16: "brightBlack", rgb: "#8c7458" } },
  continuation: { dim: true, color: "yellow" }
}"##;

/// Default palette record for a dark terminal background (verbatim from
/// `DefaultPalette.DARK_TEXT`).
pub const DEFAULT_DARK_PALETTE_TEXT: &str = r##"{
  default:      {},
  key:          { bold: true, color: { ansi16: "red", rgb: "#ee4444" } },
  string:       { color: "green" },
  int:          { color: { ansi16: "brightBlue", rgb: "#8484e0" } },
  float:        { color: { ansi16: "brightBlue", rgb: "#8484e0" } },
  boolean:      { bold: true, color: { ansi16: "brightBlue", rgb: "#8484e0" } },
  null:         { bold: true, color: { ansi16: "brightBlue", rgb: "#8484e0" } },
  keyword:      { bold: true,
                color: { ansi16: "brightBlack", rgb: "#a89060" } },
  type:         { bold: true, color: "green" },
  blob:         { color: { ansi16: "brightMagenta", rgb: "#e070e0" } },
  symbol:       { color: "green" },
  prefix:       { bold: true,
                color: { ansi16: "brightBlack", rgb: "#a89060" } },
  continuation: { dim: true, color: "yellow" }
}"##;

/// Returns the unresolved default palette record for `mode`.
pub fn default_palette_record(mode: ColorMode) -> Value {
    let text = match mode {
        ColorMode::Light => DEFAULT_LIGHT_PALETTE_TEXT,
        ColorMode::Dark => DEFAULT_DARK_PALETTE_TEXT,
    };
    parse_value(text, None).expect("built-in default palette is valid FVAL1")
}

/// Tri-state value for a single [`Style`] property: absent, explicitly unset
/// (`null`), or set to a value.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum StyleProp<T> {
    /// Not specified in this style entry.
    #[default]
    Absent,
    /// Explicitly unset (`null`), removing an underlying property under
    /// [`Style::layer`].
    Unset,
    /// Set to a concrete value.
    Set(T),
}

impl<T: Copy> StyleProp<T> {
    /// Returns the value if [`StyleProp::Set`], else `None`.
    pub const fn as_option(self) -> Option<T> {
        match self {
            Self::Set(v) => Some(v),
            Self::Absent | Self::Unset => None,
        }
    }

    /// Returns `true` iff this property is [`StyleProp::Set`].
    pub const fn is_set(self) -> bool {
        matches!(self, Self::Set(_))
    }

    /// Lays `over` on top of `self` per `Style#layer`.
    pub const fn layer(self, over: Self) -> Self {
        match over {
            Self::Absent => self,
            Self::Unset => Self::Absent,
            Self::Set(v) => Self::Set(v),
        }
    }

    /// Fills `self` from `defaults` per `Style#withDefaults` (never keeps
    /// `Unset`).
    pub const fn with_default(self, defaults: Self) -> Self {
        match self {
            Self::Set(v) => Self::Set(v),
            Self::Absent | Self::Unset => match defaults {
                Self::Set(v) => Self::Set(v),
                Self::Absent | Self::Unset => Self::Absent,
            },
        }
    }
}

/// Partial style for a span kind: `bold`, `dim`, `color`, and `background`.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Style {
    /// Whether text is bold.
    pub bold: StyleProp<bool>,
    /// Whether text is dim.
    pub dim: StyleProp<bool>,
    /// Foreground color.
    pub color: StyleProp<Color>,
    /// Background color.
    pub background: StyleProp<Color>,
}

impl Style {
    /// The empty style (no property given).
    pub const EMPTY: Self = Self {
        bold: StyleProp::Absent,
        dim: StyleProp::Absent,
        color: StyleProp::Absent,
        background: StyleProp::Absent,
    };

    /// Returns `true` iff none of the four properties is set.
    pub const fn is_empty(self) -> bool {
        !self.bold.is_set()
            && !self.dim.is_set()
            && !self.color.is_set()
            && !self.background.is_set()
    }

    /// Returns whether bold is active (`false` if absent/unset).
    pub const fn bold(self) -> bool {
        matches!(self.bold, StyleProp::Set(true))
    }

    /// Returns whether dim is active (`false` if absent/unset).
    pub const fn dim(self) -> bool {
        matches!(self.dim, StyleProp::Set(true))
    }

    /// Returns the foreground color, if set.
    pub const fn color(self) -> Option<Color> {
        self.color.as_option()
    }

    /// Returns the background color, if set.
    pub const fn background(self) -> Option<Color> {
        self.background.as_option()
    }

    /// Lays `over` on top of `self` (`Style#layer`).
    pub const fn layer(self, over: Self) -> Self {
        Self {
            bold: self.bold.layer(over.bold),
            dim: self.dim.layer(over.dim),
            color: self.color.layer(over.color),
            background: self.background.layer(over.background),
        }
    }

    /// Fills any missing/unset property from `defaults` (`Style#withDefaults`).
    pub const fn with_defaults(self, defaults: Self) -> Self {
        Self {
            bold: self.bold.with_default(defaults.bold),
            dim: self.dim.with_default(defaults.dim),
            color: self.color.with_default(defaults.color),
            background: self.background.with_default(defaults.background),
        }
    }

    /// Converts this style into a Flan record value.
    pub fn to_value(self) -> Value {
        let mut map = BTreeMap::new();
        match self.bold {
            StyleProp::Absent => {}
            StyleProp::Unset => {
                map.insert(Wtf8String::from("bold"), Value::Null);
            }
            StyleProp::Set(b) => {
                map.insert(Wtf8String::from("bold"), Value::Boolean(b));
            }
        }
        match self.dim {
            StyleProp::Absent => {}
            StyleProp::Unset => {
                map.insert(Wtf8String::from("dim"), Value::Null);
            }
            StyleProp::Set(b) => {
                map.insert(Wtf8String::from("dim"), Value::Boolean(b));
            }
        }
        match self.color {
            StyleProp::Absent => {}
            StyleProp::Unset => {
                map.insert(Wtf8String::from("color"), Value::Null);
            }
            StyleProp::Set(c) => {
                map.insert(Wtf8String::from("color"), c.to_value());
            }
        }
        match self.background {
            StyleProp::Absent => {}
            StyleProp::Unset => {
                map.insert(Wtf8String::from("background"), Value::Null);
            }
            StyleProp::Set(c) => {
                map.insert(Wtf8String::from("background"), c.to_value());
            }
        }
        Value::Record(FabricRecord::from_map(map).expect("valid style keys"))
    }

    /// Parses a resolved style record (each color is one concrete [`Color`]).
    pub fn from_value(value: &Value) -> Result<Self, String> {
        let Value::Record(rec) = value else {
            return Err("`style` must be a `Record` or a `Null`.".to_string());
        };
        let mut style = Self::EMPTY;
        for (key, member) in rec.iter() {
            match key.as_str() {
                Some("bold") => match member {
                    Value::Null => style.bold = StyleProp::Unset,
                    Value::Boolean(b) => style.bold = StyleProp::Set(*b),
                    _ => return Err("`bold` must be a `Boolean` or a `Null`.".to_string()),
                },
                Some("dim") => match member {
                    Value::Null => style.dim = StyleProp::Unset,
                    Value::Boolean(b) => style.dim = StyleProp::Set(*b),
                    _ => return Err("`dim` must be a `Boolean` or a `Null`.".to_string()),
                },
                Some("color") => match member {
                    Value::Null => style.color = StyleProp::Unset,
                    _ => style.color = StyleProp::Set(Color::from_value(member)?),
                },
                Some("background") => match member {
                    Value::Null => style.background = StyleProp::Unset,
                    _ => style.background = StyleProp::Set(Color::from_value(member)?),
                },
                _ => {
                    return Err(format!(
                        "`style` has unrecognized option `{}`.",
                        content_of_wtf8(key)
                    ));
                }
            }
        }
        Ok(style)
    }
}

/// Key in a [`Palette`]: either `default` or a [`SpanKind`].
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub enum PaletteKey {
    /// The `default` fallback entry.
    Default,
    /// A specific [`SpanKind`].
    Kind(SpanKind),
}

impl PaletteKey {
    /// Returns the record key name.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Default => DEFAULT_PALETTE_KEY,
            Self::Kind(k) => k.name(),
        }
    }

    /// Parses a palette key name.
    pub fn from_name(name: &str) -> Option<Self> {
        if name == DEFAULT_PALETTE_KEY {
            Some(Self::Default)
        } else {
            SpanKind::from_name(name).map(Self::Kind)
        }
    }
}

/// Resolved palette mapping [`PaletteKey`]s to optional [`Style`]s (`None`
/// represents an explicitly removed entry when used as an override).
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Palette {
    styles: BTreeMap<PaletteKey, Option<Style>>,
}

impl Palette {
    /// Creates an empty palette.
    pub fn new() -> Self {
        Self {
            styles: BTreeMap::new(),
        }
    }

    /// Creates a palette from an iterator of `(PaletteKey, Option<Style>)`.
    pub fn from_entries(entries: impl IntoIterator<Item = (PaletteKey, Option<Style>)>) -> Self {
        Self {
            styles: entries.into_iter().collect(),
        }
    }

    /// Returns `true` iff the palette has a non-removed entry for `key`.
    pub fn has(&self, key: PaletteKey) -> bool {
        matches!(self.styles.get(&key), Some(Some(_)))
    }

    /// Returns the effective style for `kind`, falling back to `default`.
    pub fn style_for(&self, kind: SpanKind) -> Style {
        let own = self
            .styles
            .get(&PaletteKey::Kind(kind))
            .copied()
            .flatten()
            .unwrap_or(Style::EMPTY);
        let defaults = self
            .styles
            .get(&PaletteKey::Default)
            .copied()
            .flatten()
            .unwrap_or(Style::EMPTY);
        own.with_defaults(defaults)
    }

    /// Lays `overrides` over `self`, name by name and property by property.
    pub fn with_overrides(&self, overrides: &Self) -> Self {
        let mut entries = self.styles.clone();
        for (&key, &style) in &overrides.styles {
            match style {
                None => {
                    entries.remove(&key);
                }
                Some(over) => {
                    let base = entries.get(&key).copied().flatten().unwrap_or(Style::EMPTY);
                    entries.insert(key, Some(base.layer(over)));
                }
            }
        }
        Self { styles: entries }
    }

    /// Removes `key` from a copy of this palette.
    pub fn without(&self, key: PaletteKey) -> Self {
        let mut entries = self.styles.clone();
        entries.remove(&key);
        Self { styles: entries }
    }

    /// Parses a resolved palette record (every color must be a single concrete
    /// color string).
    pub fn from_value(value: &Value) -> Result<Self, String> {
        let Value::Record(rec) = value else {
            return Err("`palette` must be a `Record`.".to_string());
        };
        let mut styles = BTreeMap::new();
        for (key, member) in rec.iter() {
            let parsed_style = match member {
                Value::Null => None,
                _ => Some(Style::from_value(member)?),
            };
            let pk = key
                .as_str()
                .and_then(PaletteKey::from_name)
                .ok_or_else(|| format!("Unknown span kind: `{}`.", content_of_wtf8(key)))?;
            styles.insert(pk, parsed_style);
        }
        Ok(Self { styles })
    }

    /// Converts this palette to a Flan record value.
    pub fn to_value(&self) -> Value {
        let mut map = BTreeMap::new();
        for (&key, &style) in &self.styles {
            let v = match style {
                None => Value::Null,
                Some(s) => s.to_value(),
            };
            map.insert(Wtf8String::from(key.name()), v);
        }
        Value::Record(FabricRecord::from_map(map).expect("valid palette keys"))
    }
}

/// Validates an unresolved (depth-aware) palette record following the exact
/// pass order of `src/flan-system/core/tty.flan`'s `checkPalette()`:
/// 1. Record check.
/// 2. Every color value (`background` / `color`) in every record entry.
/// 3. Every style value (`Record` or `Null`) and style keys (`bold`, `dim`).
/// 4. Every palette key (span kind or `default`).
pub fn check_palette_record(value: &Value) -> Result<(), String> {
    let Value::Record(rec) = value else {
        return Err("`palette` must be a `Record`.".to_string());
    };

    // Pass 1: check all colors in all record-valued entries.
    for (_, style) in rec.iter() {
        if let Value::Record(style_rec) = style {
            for (k, member) in style_rec.iter() {
                if matches!(k.as_str(), Some("color" | "background"))
                    && !matches!(member, Value::Null)
                {
                    DepthColor::from_value_for_palette_option(member)?;
                }
            }
        }
    }

    // Pass 2: check style record shape and flag/unknown keys.
    for (_, style) in rec.iter() {
        match style {
            Value::Null => {}
            Value::Record(style_rec) => {
                for (k, member) in style_rec.iter() {
                    match k.as_str() {
                        Some("bold" | "dim") => {
                            if !matches!(member, Value::Boolean(_) | Value::Null) {
                                return Err(format!(
                                    "`{}` must be a `Boolean` or a `Null`.",
                                    k.as_str().unwrap_or("")
                                ));
                            }
                        }
                        Some("color" | "background") => {}
                        _ => {
                            return Err(format!(
                                "`style` has unrecognized option `{}`.",
                                visible_of_wtf8(k)
                            ));
                        }
                    }
                }
            }
            _ => {
                return Err("`style` must be a `Record` or a `Null`.".to_string());
            }
        }
    }

    // Pass 3: check palette keys.
    for (k, _) in rec.iter() {
        if k.as_str().and_then(PaletteKey::from_name).is_none() {
            return Err(format!("Unknown span kind: `{}`.", visible_of_wtf8(k)));
        }
    }

    Ok(())
}

/// Resolves every color in a depth-aware palette record for `depth`, returning
/// a resolved palette record (matching `core:tty`'s `resolvePalette()`).
pub fn resolve_palette_record(value: &Value, depth: ColorDepth) -> Result<Value, String> {
    check_palette_record(value)?;
    let Value::Record(rec) = value else {
        unreachable!()
    };
    let mut out = BTreeMap::new();
    for (name, style) in rec.iter() {
        let resolved_style = match style {
            Value::Record(style_rec) => {
                let mut s_out = BTreeMap::new();
                for (k, member) in style_rec.iter() {
                    let resolved_member = if matches!(k.as_str(), Some("color" | "background"))
                        && !matches!(member, Value::Null)
                    {
                        DepthColor::from_value(member)?.at_depth(depth).to_value()
                    } else {
                        member.clone()
                    };
                    s_out.insert(k.clone(), resolved_member);
                }
                Value::Record(FabricRecord::from_map(s_out).expect("valid style keys"))
            }
            other => other.clone(),
        };
        out.insert(name.clone(), resolved_style);
    }
    Ok(Value::Record(
        FabricRecord::from_map(out).expect("valid palette keys"),
    ))
}

/// Resolves a depth-aware palette record into a [`Palette`] at `depth`.
pub fn resolve_palette(value: &Value, depth: ColorDepth) -> Result<Palette, String> {
    let resolved = resolve_palette_record(value, depth)?;
    Palette::from_value(&resolved)
}

/// Lays `overrides` over `palette`, name by name and property by property
/// (matching `core:tty`'s `overlayPalette()`).
pub fn overlay_palette_records(palette: &Value, overrides: &Value) -> Result<Value, String> {
    check_palette_record(palette)?;
    check_palette_record(overrides)?;

    let Value::Record(base_rec) = palette else {
        unreachable!()
    };
    let Value::Record(over_rec) = overrides else {
        unreachable!()
    };

    let mut result: BTreeMap<Wtf8String, Value> = base_rec
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();

    for (name, style) in over_rec.iter() {
        if matches!(style, Value::Null) {
            result.remove(name);
            continue;
        }
        let Value::Record(over_style) = style else {
            unreachable!("validated by check_palette_record")
        };
        let mut props: BTreeMap<Wtf8String, Value> = match result.get(name) {
            Some(Value::Record(under)) => {
                under.iter().map(|(k, v)| (k.clone(), v.clone())).collect()
            }
            _ => BTreeMap::new(),
        };
        for (k, v) in over_style.iter() {
            if matches!(v, Value::Null) {
                props.remove(k);
            } else {
                props.insert(k.clone(), v.clone());
            }
        }
        result.insert(
            name.clone(),
            Value::Record(FabricRecord::from_map(props).expect("valid style keys")),
        );
    }

    Ok(Value::Record(
        FabricRecord::from_map(result).expect("valid palette keys"),
    ))
}

/// Per-mode or mode-independent palette override (from `--tty`'s
/// `paletteOverrides`).
#[derive(Clone, Debug)]
pub struct PaletteOverride {
    light: Option<Value>,
    dark: Option<Value>,
}

impl PaletteOverride {
    /// Parses a `paletteOverrides` record (either a single palette record or a
    /// `{ light?, dark? }` per-mode record).
    pub fn from_value(value: &Value) -> Result<Self, String> {
        let Value::Record(rec) = value else {
            return Err("`palette` must be a `Record`.".to_string());
        };

        let is_per_mode = rec
            .iter()
            .any(|(k, _)| matches!(k.as_str(), Some("light" | "dark")));

        if !is_per_mode {
            check_palette_record(value)?;
            return Ok(Self {
                light: Some(value.clone()),
                dark: Some(value.clone()),
            });
        }

        for (k, _) in rec.iter() {
            if !matches!(k.as_str(), Some("light" | "dark")) {
                return Err(format!(
                    "A per-mode palette record may only have the keys `light` and `dark`; got `{}`.",
                    content_of_wtf8(k)
                ));
            }
        }

        let mut light = None;
        let mut dark = None;
        for (k, member) in rec.iter() {
            let mode_name = k.as_str().expect("checked light or dark");
            check_palette_record(member).map_err(|why| format!("In `{mode_name}`: {why}"))?;
            match mode_name {
                "light" => light = Some(member.clone()),
                "dark" => dark = Some(member.clone()),
                _ => unreachable!(),
            }
        }

        Ok(Self { light, dark })
    }

    /// Returns the unresolved override record for `mode`, if any.
    pub fn record_for_mode(&self, mode: ColorMode) -> Option<&Value> {
        match mode {
            ColorMode::Light => self.light.as_ref(),
            ColorMode::Dark => self.dark.as_ref(),
        }
    }

    /// Resolves the override for `mode` at `depth`.
    pub fn for_mode(&self, mode: ColorMode, depth: ColorDepth) -> Option<Palette> {
        let rec = self.record_for_mode(mode)?;
        Some(resolve_palette(rec, depth).expect("pre-validated override palette"))
    }

    /// Returns `true` iff the override for `mode` has a non-removed entry for
    /// `key`.
    pub fn has_for_mode(&self, mode: ColorMode, key: PaletteKey) -> bool {
        self.for_mode(mode, ColorDepth::Rgb)
            .is_some_and(|p| p.has(key))
    }
}
