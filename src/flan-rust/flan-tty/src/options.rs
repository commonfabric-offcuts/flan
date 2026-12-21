//! `--tty` option record parsing, `ttyPolicy` decisions, and per-stream style
//! resolution.
//!
//! Based on `src/flan-js/cli-common/export/TtyOptions.js`,
//! `src/flan-js/cli-common/export/StreamStyles.js`, and
//! `src/flan-system/ttyPolicy.flan`.

use std::collections::BTreeMap;

use flan_data_model::Value;
use flan_fval1::SpanKind;
use flan_util::{Wtf8String, content_of_wtf8};
use num_bigint::BigInt;

use crate::color::{ColorDepth, ColorMode, Rgb};
use crate::palette::{
    Palette, PaletteKey, PaletteOverride, default_palette_record, resolve_palette,
};
use crate::renderer::{DEFAULT_WIDTH, MAX_WIDTH, MIN_WIDTH, RenderWidth};

/// The keys of the `--tty` record, formatted for `--help` (indented to column
/// 31, matching `TtyOptions.HELP_KEYS`).
pub const TTY_HELP_KEYS: &str = concat!(
    "                              color: `@auto` (default), `@none`, or a depth\n",
    "                                (`@ansi16`, `@xterm256`, `@rgb`).\n",
    "                              colorMode: `@auto` (default), `@light`, or\n",
    "                                `@dark`: which default palette.\n",
    "                              paletteOverrides: a palette record, laid\n",
    "                                over the default palette.\n",
    "                              width: `@auto` (default: the terminal's),\n",
    "                                `@none`, or 50 through 10000 columns.",
);

/// The `color` key of `--tty`.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum TtyColorOption {
    /// Detect from terminal and environment (`@auto`).
    #[default]
    Auto,
    /// Disable color (`@none`).
    None,
    /// Force a specific color depth.
    Depth(ColorDepth),
}

/// The `colorMode` key of `--tty`.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum TtyColorModeOption {
    /// Detect via OSC 11 background query, defaulting to light (`@auto`).
    #[default]
    Auto,
    /// Force light background palette (`@light`).
    Light,
    /// Force dark background palette (`@dark`).
    Dark,
}

/// The `width` key of `--tty`.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum TtyWidthOption {
    /// Detect from terminal columns (`@auto`).
    #[default]
    Auto,
    /// Unlimited width (`@none`).
    None,
    /// Fixed width in columns (`MIN_WIDTH..=MAX_WIDTH`).
    Columns(usize),
}

/// Facts about a single output stream (`stdout` or `stderr`).
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct StreamFacts {
    /// Whether the stream is attached to a terminal.
    pub is_terminal: bool,
    /// Terminal column count, if reported.
    pub columns: Option<usize>,
}

/// Full environment and terminal facts used by `ttyPolicy` decisions.
#[derive(Clone, Debug)]
pub struct TtyFacts<'a> {
    /// Whether the output is a terminal.
    pub is_terminal: bool,
    /// Terminal column count, if reported.
    pub columns: Option<usize>,
    /// Environment variables (`TERM`, `COLORTERM`, `NO_COLOR`).
    pub env: &'a BTreeMap<String, String>,
    /// Terminal background color, if already queried.
    pub background: Option<Rgb>,
}

/// Validated `--tty` options.
#[derive(Clone, Debug, Default)]
pub struct TtyOptions {
    /// Color option (`@auto`, `@none`, or a depth).
    pub color: TtyColorOption,
    /// Color mode option (`@auto`, `@light`, or `@dark`).
    pub color_mode: TtyColorModeOption,
    /// Output width option (`@auto`, `@none`, or a column count).
    pub width: TtyWidthOption,
    /// Optional palette overrides (flat or per-mode).
    pub palette_overrides: Option<PaletteOverride>,
    /// Treat output as not a terminal regardless of OS facts (`--tty=none`).
    pub not_terminal: bool,
}

impl TtyOptions {
    /// Default options when `--tty` is omitted.
    pub fn default_options() -> Self {
        Self::default()
    }

    /// Shorthand `--tty=none`: not a terminal, no color, unlimited width.
    pub fn none() -> Self {
        Self {
            color: TtyColorOption::None,
            color_mode: TtyColorModeOption::Auto,
            width: TtyWidthOption::None,
            palette_overrides: None,
            not_terminal: true,
        }
    }

    /// Parses and validates a `--tty` FVAL1 [`Value`] record, matching
    /// `TtyOptions.fromValue()` error messages verbatim.
    pub fn from_value(value: &Value) -> Result<Self, String> {
        let Value::Record(rec) = value else {
            return Err(format!(
                "The tty options must be a `Record`; got a value of class `{}`.",
                value.value_type().class_name()
            ));
        };

        let mut opts = Self::default();

        for (key, member) in rec.iter() {
            match key.as_str() {
                Some("color") => {
                    let sym = symbol_option("color", member)?;
                    opts.color = match sym.as_str() {
                        Some("auto") => TtyColorOption::Auto,
                        Some("none") => TtyColorOption::None,
                        Some(other) => match ColorDepth::from_name(other) {
                            Some(d) => TtyColorOption::Depth(d),
                            None => {
                                return Err(format!(
                                    "Unknown tty color: `{}`.",
                                    content_of_wtf8(sym)
                                ));
                            }
                        },
                        None => {
                            return Err(format!("Unknown tty color: `{}`.", content_of_wtf8(sym)));
                        }
                    };
                }
                Some("colorMode") => {
                    let sym = symbol_option("colorMode", member)?;
                    opts.color_mode = match sym.as_str() {
                        Some("auto") => TtyColorModeOption::Auto,
                        Some("light") => TtyColorModeOption::Light,
                        Some("dark") => TtyColorModeOption::Dark,
                        _ => {
                            return Err(format!(
                                "Unknown tty color mode: `{}`.",
                                content_of_wtf8(sym)
                            ));
                        }
                    };
                }
                Some("width") => {
                    opts.width = width_option(member)?;
                }
                Some("paletteOverrides") => {
                    if !matches!(member, Value::Record(_)) {
                        return Err(format!(
                            "The tty option `paletteOverrides` must be a `Record`; got a value of class `{}`.",
                            member.value_type().class_name()
                        ));
                    }
                    let over = PaletteOverride::from_value(member).map_err(|why| {
                        format!(
                            "The tty option `paletteOverrides` must be a palette record or a per-mode record: {why}"
                        )
                    })?;
                    opts.palette_overrides = Some(over);
                }
                _ => {
                    return Err(format!("Unknown tty option: `{}`.", content_of_wtf8(key)));
                }
            }
        }

        if opts.width == TtyWidthOption::None
            && let Some(ref over) = opts.palette_overrides
        {
            let border = PaletteKey::Kind(SpanKind::Border);
            if over.has_for_mode(ColorMode::Light, border)
                || over.has_for_mode(ColorMode::Dark, border)
            {
                return Err(
                    "Cannot use a `border` palette entry without a tty option `width` of a number of columns or `@auto`."
                        .to_string(),
                );
            }
        }

        Ok(opts)
    }

    /// `ttyPolicy.isTerminal`: whether output is treated as a terminal.
    pub const fn is_terminal(&self, is_tty: bool) -> bool {
        !self.not_terminal && is_tty
    }

    /// `ttyPolicy.widthOf`: resolved [`RenderWidth`] for `facts`.
    pub fn width_for(&self, is_tty: bool, columns: Option<usize>) -> RenderWidth {
        match self.width {
            TtyWidthOption::None => RenderWidth::Unlimited,
            TtyWidthOption::Columns(cols) => RenderWidth::Columns(cols),
            TtyWidthOption::Auto => {
                if !self.is_terminal(is_tty) {
                    return RenderWidth::Unlimited;
                }
                match columns {
                    Some(c) if c > 0 => RenderWidth::Columns(c.clamp(MIN_WIDTH, MAX_WIDTH)),
                    _ => RenderWidth::Columns(DEFAULT_WIDTH),
                }
            }
        }
    }

    /// `ttyPolicy.depthOf`: resolved [`ColorDepth`], or `None` for uncolored
    /// output.
    pub fn depth_for(&self, is_tty: bool, env: &BTreeMap<String, String>) -> Option<ColorDepth> {
        match self.color {
            TtyColorOption::None => None,
            TtyColorOption::Depth(d) => Some(d),
            TtyColorOption::Auto => {
                if !self.is_terminal(is_tty) {
                    return None;
                }
                let term = env.get("TERM").map(String::as_str).unwrap_or("");
                let no_color = env.get("NO_COLOR").map(String::as_str).unwrap_or("");
                if term == "dumb" || !no_color.is_empty() {
                    return None;
                }
                let colorterm = env.get("COLORTERM").map(String::as_str).unwrap_or("");
                if colorterm == "truecolor" || colorterm == "24bit" {
                    Some(ColorDepth::Rgb)
                } else if term.contains("256color") {
                    Some(ColorDepth::Xterm256)
                } else {
                    Some(ColorDepth::Ansi16)
                }
            }
        }
    }

    /// `ttyPolicy.needsBackground`: whether resolving color mode requires
    /// querying the terminal background color.
    pub fn needs_background(&self, is_tty: bool, env: &BTreeMap<String, String>) -> bool {
        self.color_mode == TtyColorModeOption::Auto
            && self.depth_for(is_tty, env).is_some()
            && self.is_terminal(is_tty)
    }

    /// `ttyPolicy.colorModeOf`: resolved [`ColorMode`], or `None` if uncolored.
    pub fn color_mode_for(&self, facts: &TtyFacts<'_>) -> Option<ColorMode> {
        self.depth_for(facts.is_terminal, facts.env)?;
        match self.color_mode {
            TtyColorModeOption::Light => Some(ColorMode::Light),
            TtyColorModeOption::Dark => Some(ColorMode::Dark),
            TtyColorModeOption::Auto => {
                if !self.needs_background(facts.is_terminal, facts.env) {
                    return Some(ColorMode::Light);
                }
                match facts.background {
                    Some(rgb) => Some(rgb.color_mode()),
                    None => Some(ColorMode::Light),
                }
            }
        }
    }

    /// Checks whether these options can be drawn on a tool's own output
    /// (without querying the terminal): rejects `border` when colored with
    /// unlimited width.
    pub fn check_styling(
        &self,
        is_tty: bool,
        columns: Option<usize>,
        env: &BTreeMap<String, String>,
    ) -> Result<(), String> {
        let Some(ref over) = self.palette_overrides else {
            return Ok(());
        };
        if self.depth_for(is_tty, env).is_none() || !self.width_for(is_tty, columns).is_unlimited()
        {
            return Ok(());
        }
        let border = PaletteKey::Kind(SpanKind::Border);
        if over.has_for_mode(ColorMode::Light, border) || over.has_for_mode(ColorMode::Dark, border)
        {
            return Err(
                "Cannot use a `border` palette entry without a tty option `width` of a number of columns when the output is not a terminal."
                    .to_string(),
            );
        }
        Ok(())
    }

    /// Resolves the final [`Palette`] for an output, invoking `query_background`
    /// only when [`TtyOptions::needs_background`] is `true`.
    pub fn palette_for<F>(
        &self,
        is_tty: bool,
        env: &BTreeMap<String, String>,
        query_background: F,
    ) -> Option<Palette>
    where
        F: FnOnce() -> Option<Rgb>,
    {
        let depth = self.depth_for(is_tty, env)?;
        let background = if self.needs_background(is_tty, env) {
            query_background()
        } else {
            None
        };
        let facts = TtyFacts {
            is_terminal: is_tty,
            columns: None,
            env,
            background,
        };
        let mode = self.color_mode_for(&facts).unwrap_or(ColorMode::Light);
        let base_rec = default_palette_record(mode);
        let base = resolve_palette(&base_rec, depth).expect("valid default palette");
        match self
            .palette_overrides
            .as_ref()
            .and_then(|o| o.for_mode(mode, depth))
        {
            Some(over) => Some(base.with_overrides(&over)),
            None => Some(base),
        }
    }
}

/// Lazily resolved per-stream styling (`stdout` and `stderr`) for a CLI run,
/// caching width, palette, and the single controlling-terminal background query
/// (based on `StreamStyles.js`).
pub struct StreamStyles<Q: FnMut() -> Option<Rgb>> {
    tty: TtyOptions,
    env: BTreeMap<String, String>,
    stdout_facts: StreamFacts,
    stderr_facts: StreamFacts,
    query_bg: Q,
    asked_bg: bool,
    cached_bg: Option<Rgb>,
    stdout_width: Option<RenderWidth>,
    stderr_width: Option<RenderWidth>,
    stdout_palette: Option<Option<Palette>>,
    stderr_palette: Option<Option<Palette>>,
}

impl<Q: FnMut() -> Option<Rgb>> StreamStyles<Q> {
    /// Creates a new [`StreamStyles`] resolver.
    pub fn new(
        tty: TtyOptions,
        env: BTreeMap<String, String>,
        stdout_facts: StreamFacts,
        stderr_facts: StreamFacts,
        query_bg: Q,
    ) -> Self {
        Self {
            tty,
            env,
            stdout_facts: StreamFacts {
                is_terminal: stdout_facts.is_terminal,
                columns: if stdout_facts.is_terminal {
                    stdout_facts.columns
                } else {
                    None
                },
            },
            stderr_facts: StreamFacts {
                is_terminal: stderr_facts.is_terminal,
                columns: if stderr_facts.is_terminal {
                    stderr_facts.columns
                } else {
                    None
                },
            },
            query_bg,
            asked_bg: false,
            cached_bg: None,
            stdout_width: None,
            stderr_width: None,
            stdout_palette: None,
            stderr_palette: None,
        }
    }

    /// Returns the resolved `(Option<Palette>, RenderWidth)` for stdout,
    /// stripping `border` if width is unlimited (matching
    /// `StreamStyles.formatFor`).
    pub fn stdout_style(&mut self) -> (Option<Palette>, RenderWidth) {
        self.stream_style(true)
    }

    /// Returns the resolved `(Option<Palette>, RenderWidth)` for stderr,
    /// stripping `border` if width is unlimited.
    pub fn stderr_style(&mut self) -> (Option<Palette>, RenderWidth) {
        self.stream_style(false)
    }

    fn stream_style(&mut self, is_stdout: bool) -> (Option<Palette>, RenderWidth) {
        let width = self.width_of(is_stdout);
        let palette = self.palette_of(is_stdout).map(|p| {
            let border = PaletteKey::Kind(SpanKind::Border);
            if width.is_unlimited() && p.has(border) {
                p.without(border)
            } else {
                p
            }
        });
        (palette, width)
    }

    fn width_of(&mut self, is_stdout: bool) -> RenderWidth {
        let slot = if is_stdout {
            &mut self.stdout_width
        } else {
            &mut self.stderr_width
        };
        if let Some(w) = *slot {
            return w;
        }
        let facts = if is_stdout {
            self.stdout_facts
        } else {
            self.stderr_facts
        };
        let w = self.tty.width_for(facts.is_terminal, facts.columns);
        *slot = Some(w);
        w
    }

    fn palette_of(&mut self, is_stdout: bool) -> Option<Palette> {
        let already = if is_stdout {
            self.stdout_palette.as_ref()
        } else {
            self.stderr_palette.as_ref()
        };
        if let Some(p) = already {
            return p.clone();
        }
        let facts = if is_stdout {
            self.stdout_facts
        } else {
            self.stderr_facts
        };
        let needs_bg = self.tty.needs_background(facts.is_terminal, &self.env);
        let bg = if needs_bg {
            if !self.asked_bg {
                self.asked_bg = true;
                self.cached_bg = (self.query_bg)();
            }
            self.cached_bg
        } else {
            None
        };
        let palette = self.tty.palette_for(facts.is_terminal, &self.env, || bg);
        if is_stdout {
            self.stdout_palette = Some(palette.clone());
        } else {
            self.stderr_palette = Some(palette.clone());
        }
        palette
    }
}

fn symbol_option<'a>(key: &str, value: &'a Value) -> Result<&'a Wtf8String, String> {
    match value {
        Value::Symbol(sym) => Ok(sym.as_wtf8()),
        _ => Err(format!(
            "The tty option `{key}` must be a `Symbol`; got a value of class `{}`.",
            value.value_type().class_name()
        )),
    }
}

fn width_option(value: &Value) -> Result<TtyWidthOption, String> {
    match value {
        Value::Symbol(sym) => match sym.as_str() {
            Some("auto") => Ok(TtyWidthOption::Auto),
            Some("none") => Ok(TtyWidthOption::None),
            _ => Err(format!(
                "Unknown tty width: `{}`.",
                content_of_wtf8(sym.as_wtf8())
            )),
        },
        Value::Int(n) => {
            let bi: &BigInt = n.as_bigint();
            let min_bi = BigInt::from(MIN_WIDTH);
            let max_bi = BigInt::from(MAX_WIDTH);
            if bi >= &min_bi && bi <= &max_bi {
                let cols: usize = bi.try_into().expect("within 50..=10000");
                Ok(TtyWidthOption::Columns(cols))
            } else {
                // Match JS PrintFormat.widthOption: clamp BigInt -> Number to
                // +/- Number.MAX_VALUE before stringifying.
                let actual = format_out_of_range_width(bi);
                Err(format!(
                    "The tty option `width` must be an integer from {MIN_WIDTH} through {MAX_WIDTH}, `@none`, or `@auto`; got {actual}."
                ))
            }
        }
        _ => Err(format!(
            "The tty option `width` must be an `Int` or a `Symbol`; got a value of class `{}`.",
            value.value_type().class_name()
        )),
    }
}

fn format_out_of_range_width(bi: &BigInt) -> String {
    if let Ok(v) = i64::try_from(bi) {
        return v.to_string();
    }
    if let Some(f) = bigint_to_clamped_js_number(bi) {
        // Use ryu-js-equivalent formatting for huge numbers (same as JS
        // `String(Math.min(Math.max(Number(bi), -Number.MAX_VALUE), Number.MAX_VALUE))`).
        return format_js_number(f);
    }
    bi.to_string()
}

fn bigint_to_clamped_js_number(bi: &BigInt) -> Option<f64> {
    let s = bi.to_string();
    let f = s.parse::<f64>().ok()?;
    if f.is_infinite() {
        Some(if f.is_sign_negative() {
            -f64::MAX
        } else {
            f64::MAX
        })
    } else {
        Some(f)
    }
}

fn format_js_number(f: f64) -> String {
    // `flan_data_model::format_float` appends `.0` for integer-valued floats
    // below 1e21; strip that suffix for JS `String(number)`.
    let s = flan_data_model::format_float(f);
    s.strip_suffix(".0").unwrap_or(&s).to_string()
}
