//! Terminal colors, palettes, ANSI SGR renderer, OSC 11 reply parsing, and
//! `--tty` policy.
//!
//! This crate performs no OS I/O and builds cleanly for `wasm32-wasip2`.
//! Platform-specific terminal queries (`TIOCGWINSZ`, `/dev/tty` raw-mode I/O)
//! live in `flan-cmd`.

mod color;
mod options;
mod palette;
mod renderer;
mod reply;

pub use color::{
    Ansi16Index, Color, ColorDepth, ColorMode, DepthColor, Rgb, STANDARD_COLOR_NAMES, rgb_of_index,
};
pub use options::{StreamFacts, StreamStyles, TTY_HELP_KEYS, TtyOptions};
pub use palette::{
    DEFAULT_PALETTE_KEY, Palette, PaletteKey, PaletteOverride, Style, check_palette_record,
    default_palette_record, resolve_palette, resolve_palette_record,
};
pub use renderer::{
    AnsiRenderer, AnsiRendering, CONTINUATION_MARKER, DEFAULT_WIDTH, HANGING_INDENT_MIN_ROOM,
    MAX_WIDTH, MIN_WIDTH, RESET, RenderWidth,
};
pub use reply::{ScanResult, TERMINAL_QUERY, scan_terminal_reply};

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use flan_fval1::{Layout, OutputSpan, SpanKind, parse_value, spans_fval1};

    use super::{
        Ansi16Index, AnsiRenderer, Color, ColorDepth, ColorMode, DepthColor, PaletteKey,
        PaletteOverride, RenderWidth, Rgb, StreamFacts, StreamStyles, TtyOptions,
        default_palette_record, resolve_palette, scan_terminal_reply,
    };

    #[test]
    fn color_parsing_sgr_and_depth_derivation() {
        let idx = |n| Ansi16Index::new(n).unwrap();
        assert_eq!(Ansi16Index::new(15).map(|i| i.name()), Some("brightWhite"));
        assert_eq!(Color::Ansi16(idx(15)).to_text(), "brightWhite");
        assert_eq!(Ansi16Index::new(16), None);
        assert_eq!(Ansi16Index::new(255), None);

        assert_eq!(Color::parse("red"), Some(Color::Ansi16(idx(1))));
        assert_eq!(Color::parse("brightWhite"), Some(Color::Ansi16(idx(15))));
        assert_eq!(Color::parse("xterm0"), Some(Color::Xterm256(0)));
        assert_eq!(Color::parse("xterm255"), Some(Color::Xterm256(255)));
        assert_eq!(Color::parse("xterm01"), None);
        assert_eq!(Color::parse("xterm256"), None);
        assert_eq!(
            Color::parse("#abc"),
            Some(Color::Rgb(Rgb::new(0xaa, 0xbb, 0xcc)))
        );
        assert_eq!(
            Color::parse("#5454B4"),
            Some(Color::Rgb(Rgb::new(0x54, 0x54, 0xb4)))
        );

        let mut fg = Vec::new();
        Color::Ansi16(idx(9)).push_sgr_params(true, &mut fg);
        assert_eq!(fg, vec![91]);
        let mut bg = Vec::new();
        Color::Ansi16(idx(9)).push_sgr_params(false, &mut bg);
        assert_eq!(bg, vec![101]);

        // Name-only keeps its own index at xterm256; name+rgb derives xterm256 from rgb.
        let red_only = DepthColor::from_value(&parse_value("\"red\"", None).unwrap()).unwrap();
        assert_eq!(red_only.at_depth(ColorDepth::Ansi16), Color::Ansi16(idx(1)));
        assert_eq!(red_only.at_depth(ColorDepth::Xterm256), Color::Xterm256(1));
        assert_eq!(
            red_only.at_depth(ColorDepth::Rgb),
            Color::Rgb(Rgb::new(0xcd, 0x00, 0x00))
        );

        let pair = DepthColor::from_value(
            &parse_value("{ ansi16: \"blue\", rgb: \"#5454b4\" }", None).unwrap(),
        )
        .unwrap();
        assert_eq!(pair.at_depth(ColorDepth::Ansi16), Color::Ansi16(idx(4)));
        assert_eq!(pair.at_depth(ColorDepth::Xterm256), Color::Xterm256(61));
        assert_eq!(
            pair.at_depth(ColorDepth::Rgb),
            Color::Rgb(Rgb::new(0x54, 0x54, 0xb4))
        );

        // BT.601 luma boundary (128_000).
        assert_eq!(Rgb::new(128, 128, 128).color_mode(), ColorMode::Light);
        assert_eq!(Rgb::new(127, 127, 127).color_mode(), ColorMode::Dark);
        assert_eq!(Rgb::new(0, 219, 0).color_mode(), ColorMode::Light); // 587*219 = 128553
        assert_eq!(Rgb::new(0, 218, 0).color_mode(), ColorMode::Dark); // 587*218 = 127966
    }

    #[test]
    fn default_palettes_overlay_and_resolve() {
        let light = default_palette_record(ColorMode::Light);
        let dark = default_palette_record(ColorMode::Dark);
        let light_pal = resolve_palette(&light, ColorDepth::Rgb).unwrap();
        assert!(resolve_palette(&light, ColorDepth::Ansi16).is_ok());
        assert!(resolve_palette(&dark, ColorDepth::Rgb).is_ok());

        let over = parse_value(
            "{ int: { bold: true, color: null }, key: null, string: { color: \"#123456\" } }",
            None,
        )
        .unwrap();
        let over_pal = resolve_palette(&over, ColorDepth::Rgb).unwrap();
        let pal = light_pal.with_overrides(&over_pal);
        assert!(!pal.has(PaletteKey::Kind(SpanKind::Key)));
        let int_style = pal.style_for(SpanKind::Int);
        assert!(int_style.bold());
        assert_eq!(int_style.color(), None);
        assert_eq!(
            pal.style_for(SpanKind::String).color(),
            Some(Color::Rgb(Rgb::new(0x12, 0x34, 0x56)))
        );

        let override_rec = PaletteOverride::from_value(&over).unwrap();
        assert!(override_rec.has_for_mode(ColorMode::Light, PaletteKey::Kind(SpanKind::Int)));
        assert!(!override_rec.has_for_mode(ColorMode::Light, PaletteKey::Kind(SpanKind::Key)));
        assert!(!override_rec.has_for_mode(ColorMode::Dark, PaletteKey::Kind(SpanKind::Border)));
    }

    #[test]
    fn ansi_renderer_wraps_pads_and_borders() {
        let pal = resolve_palette(
            &parse_value(
                "{ string: { color: \"green\" }, continuation: { dim: true, color: \"yellow\" }, border: { background: \"blue\" }, rightMargin: { background: \"black\" } }",
                None,
            )
            .unwrap(),
            ColorDepth::Ansi16,
        )
        .unwrap();
        let renderer = AnsiRenderer::new(pal, RenderWidth::Columns(50)).unwrap();

        // A 60-char ASCII string inside border (inner = 48) wraps at 47 + `\`.
        let spans = vec![OutputSpan::new(SpanKind::String, "a".repeat(60))];
        let rendered = renderer.render(&spans);
        let lines: Vec<&str> = rendered.split('\n').collect();
        // Top border + 2 content lines + bottom border = 4 lines.
        assert_eq!(lines.len(), 4);
        assert_eq!(flan_text_width::display_width(lines[0]), 50);
        assert_eq!(flan_text_width::display_width(lines[1]), 50);
        assert_eq!(flan_text_width::display_width(lines[2]), 50);
        assert_eq!(flan_text_width::display_width(lines[3]), 50);
        assert!(lines[1].contains("\x1b[2;33m\\\x1b[0m"));
    }

    #[test]
    fn ansi_renderer_handles_wide_chars_and_hanging_indent() {
        let pal = resolve_palette(
            &default_palette_record(ColorMode::Light),
            ColorDepth::Ansi16,
        )
        .unwrap();
        let renderer = AnsiRenderer::new(pal, RenderWidth::Columns(50)).unwrap();

        // 4-space indent + 30 CJK chars (60 cols): inner=50, room=50, first piece takes
        // 4 + 22*2 = 48 cols (room-1=49, next 2-col CJK doesn't fit!), plus `\` = 49 cols.
        // Second piece gets 4-space hanging indent + remaining 8*2 = 16 cols.
        let spans = vec![
            OutputSpan::new(SpanKind::Indent, "    "),
            OutputSpan::new(SpanKind::String, "字".repeat(30)),
        ];
        let rendered = renderer.render(&spans);
        let lines: Vec<&str> = rendered.split('\n').collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(flan_text_width::display_width(lines[0]), 49);
        assert!(lines[1].starts_with("    "));
        assert_eq!(flan_text_width::display_width(lines[1]), 20);
    }

    #[test]
    fn terminal_reply_parses_osc11_and_preserves_typeahead() {
        assert_eq!(
            scan_terminal_reply(b"\x1b]11;rgb:ffff/0000/1e1e\x07").color,
            Some(Rgb::new(0xff, 0x00, 0x1e))
        );
        assert_eq!(
            scan_terminal_reply(b"\x1b]11;rgb:f/0/a\x1b\\").color,
            Some(Rgb::new(0xff, 0x00, 0xaa))
        );
        assert_eq!(scan_terminal_reply(b"\x1b]11;bogus\x07").color, None);

        let res = scan_terminal_reply(b"hi\x1b]11;rgb:1010/2020/3030\x1b\\mid\x1b[?62;c!end");
        assert!(res.complete);
        assert_eq!(res.color, Some(Rgb::new(0x10, 0x20, 0x30)));
        assert_eq!(res.input, b"himid!end");

        // Partial reply stripped when incomplete.
        let partial = scan_terminal_reply(b"abc\x1b]11;rgb:12");
        assert!(!partial.complete);
        assert_eq!(partial.color, None);
        assert_eq!(partial.input, b"abc");
    }

    #[test]
    fn tty_options_policy_and_stream_styles() {
        let mut env = BTreeMap::new();
        env.insert("TERM".to_string(), "xterm-256color".to_string());
        let opts = TtyOptions::default();
        assert_eq!(opts.depth_for(true, &env), Some(ColorDepth::Xterm256));
        assert_eq!(opts.depth_for(false, &env), None);
        assert!(opts.needs_background(true, &env));

        env.insert("COLORTERM".to_string(), "truecolor".to_string());
        assert_eq!(opts.depth_for(true, &env), Some(ColorDepth::Rgb));

        env.insert("NO_COLOR".to_string(), "1".to_string());
        assert_eq!(opts.depth_for(true, &env), None);
        assert!(!opts.needs_background(true, &env));

        // StreamStyles queries background at most once and strips `border` when unlimited.
        let rec = parse_value(
            "{ color: @rgb, paletteOverrides: { border: { background: \"blue\" } } }",
            None,
        )
        .unwrap();
        let tty = TtyOptions::from_value(&rec).unwrap();
        let calls = std::cell::Cell::new(0usize);
        let mut styles = StreamStyles::new(
            tty,
            BTreeMap::new(),
            StreamFacts {
                is_terminal: false,
                columns: None,
            },
            StreamFacts {
                is_terminal: true,
                columns: Some(72),
            },
            || {
                calls.set(calls.get() + 1);
                Some(Rgb::new(0, 0, 0))
            },
        );
        let (out_pal, out_w) = styles.stdout_style();
        assert_eq!(out_w, RenderWidth::Unlimited);
        assert!(!out_pal.unwrap().has(PaletteKey::Kind(SpanKind::Border)));
        assert_eq!(calls.get(), 0);

        let (err_pal, err_w) = styles.stderr_style();
        assert_eq!(err_w, RenderWidth::Columns(72));
        assert!(err_pal.unwrap().has(PaletteKey::Kind(SpanKind::Border)));
        assert_eq!(calls.get(), 1);

        // Rendering spans from fval1 produces non-empty ANSI text.
        let val = parse_value("{ a: 1, b: \"hi\" }", None).unwrap();
        let spans = spans_fval1(&val, Layout::Indented, false).unwrap();
        let renderer = AnsiRenderer::new(
            resolve_palette(
                &default_palette_record(ColorMode::Light),
                ColorDepth::Ansi16,
            )
            .unwrap(),
            RenderWidth::Columns(80),
        )
        .unwrap();
        let out = renderer.render(&spans);
        assert!(out.contains("\x1b[1;31ma\x1b[0m"));
    }

    #[test]
    fn tty_options_quotes_non_graphic_errors() {
        let rec = parse_value(
            "{ paletteOverrides: { \"bad\\e\\u{9b}Key\": { color: \"red\" } } }",
            None,
        )
        .unwrap();
        let err = TtyOptions::from_value(&rec).unwrap_err();
        assert_eq!(
            err,
            "The tty option `paletteOverrides` must be a palette record or a per-mode record: Unknown span kind: `bad\\e\\u{9b}Key`."
        );

        let rec = parse_value("{ paletteOverrides: { \"a\\nb\": {} } }", None).unwrap();
        let err = TtyOptions::from_value(&rec).unwrap_err();
        assert_eq!(
            err,
            "The tty option `paletteOverrides` must be a palette record or a per-mode record: Unknown span kind: `a\\nb`."
        );

        let rec = parse_value(
            "{ paletteOverrides: { int: { color: \"\\e\\u{9b,d800}x\" } } }",
            None,
        )
        .unwrap();
        let err = TtyOptions::from_value(&rec).unwrap_err();
        assert_eq!(
            err,
            "The tty option `paletteOverrides` must be a palette record or a per-mode record: Invalid color: `\"\\e\\u{9b,d800}x\"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits)."
        );

        let rec = parse_value(
            "{ paletteOverrides: { light: {}, \"bad\\e\\u{9b}\": {} } }",
            None,
        )
        .unwrap();
        let err = TtyOptions::from_value(&rec).unwrap_err();
        assert_eq!(
            err,
            "The tty option `paletteOverrides` must be a palette record or a per-mode record: A per-mode palette record may only have the keys `light` and `dark`; got `bad\\e\\u{9b}`."
        );

        let rec = parse_value("{ palette: {}, width: 80, colour: @ansi16 }", None).unwrap();
        let err = TtyOptions::from_value(&rec).unwrap_err();
        assert_eq!(err, "Unknown tty options: `colour` and `palette`.");
    }

    #[test]
    fn tty_options_quotes_out_of_range_width_exactly() {
        let huge_pos = format!("1{}", "0".repeat(400));
        let huge_neg = format!("-{huge_pos}");
        for raw in [
            "-1",
            "0",
            "49",
            "10001",
            "9007199254740993",
            "9223372036854775809",
            "-9223372036854775809",
            huge_pos.as_str(),
            huge_neg.as_str(),
        ] {
            let rec = parse_value(&format!("{{ width: {raw} }}"), None).unwrap();
            let err = TtyOptions::from_value(&rec).unwrap_err();
            assert_eq!(
                err,
                format!(
                    "The tty option `width` must be an integer from 50 through 10000, `@none`, or `@auto`; got {raw}."
                )
            );
        }
    }

    #[test]
    fn unknown_option_keys_reported_first_and_all_together() {
        // Style: unknown keys `yy`/`zz` come after `bold`/`color`, still reported first.
        let style = parse_value("{ bold: 1, color: 5, yy: 2, zz: 1 }", None).unwrap();
        assert_eq!(
            super::Style::from_value(&style).unwrap_err(),
            "`style` has unrecognized options `yy` and `zz`."
        );

        // Palette: unknown span kinds come before invalid style values.
        let pal = parse_value("{ int: 5, bogus: {}, zog: {} }", None).unwrap();
        assert_eq!(
            super::Palette::from_value(&pal).unwrap_err(),
            "Unknown span kinds: `bogus` and `zog`."
        );
        assert_eq!(
            super::check_palette_record(&pal).unwrap_err(),
            "Unknown span kinds: `bogus` and `zog`."
        );

        // DepthColor: unknown depths come before invalid depth values.
        let dc = parse_value("{ ansi16: 5, yy: 2, zz: 1 }", None).unwrap();
        assert_eq!(
            DepthColor::from_value(&dc).unwrap_err(),
            "Invalid color: unknown depths `yy` and `zz`."
        );

        // PaletteOverride: per-mode record reports all unknown mode keys together.
        let over = parse_value("{ light: 5, bogus: {}, zog: {} }", None).unwrap();
        assert_eq!(
            PaletteOverride::from_value(&over).unwrap_err(),
            "A per-mode palette record may only have the keys `light` and `dark`; got `bogus` and `zog`."
        );

        // TtyOptions: unknown keys come before invalid known values.
        let tty = parse_value("{ color: 5, yy: 2, zz: 1 }", None).unwrap();
        assert_eq!(
            TtyOptions::from_value(&tty).unwrap_err(),
            "Unknown tty options: `yy` and `zz`."
        );
    }
}
