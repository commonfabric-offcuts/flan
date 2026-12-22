import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';
import { ProgramValues } from './ProgramValues.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of programs exercising the `debugger` grant (`inspect`,
 * `inspectTo`, `format.write`), the `terminal` grant (`isPresent`,
 * `queryBackground`), and `OutputStream.printStr()`'s `style:` keyword across
 * user-defined classes, print/style options, closed streams, and error cases.
 */
export class GrantOutputGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('grant-output',
      'programs which use `debugger`, `terminal`, and `printStr(style:)`');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_fixed() {
    return GrantOutputGenerator.#FIXED.map((text) =>
      this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT));
  }

  /** @override */
  _impl_seeded(random) {
    const text = GrantOutputGenerator.#program(random);

    return this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} Fixed programs for edge cases. */
  static #FIXED = Object.freeze([
    // `debugger` and `debugger.format` identity, classes, and state rendering.
    'import { DataFormat, Debugger, DebuggerFormat } from core:base\nimport { debug } from core:dataFormats\nclass Point { unused const x; unused let y; constructor(x, y) {} }\nconst p = new Point(3, 4)\n=> [debugger.class == Debugger, debugger.format.class == DebuggerFormat, debugger.format instanceof DataFormat, debugger.format == debugger.format, debugger.format.name, debugger.iota.name, debugger.format.iota.name, debugger.inspect(p, layout: @compact), debugger.inspect(p, indent: 4), debugger.inspect([p, { a: p }], width: 50)]',
    // `debugger.inspectTo` and `debugger.format.write` with styles and
    // `incrementalWrites`.
    'class Box { unused const v; constructor(v) {} }\nconst b = new Box([1, "a"])\ndebugger.inspectTo(b, stdout, layout: @compact, palette: { int: { color: "red" }, key: { bold: true } })\ndebugger.format.write(stdout, b, layout: @indented, indent: 3, incrementalWrites: true, width: 50)\ndebugger.format.write(stderr, { b: b }, layout: @compact)',
    // `debugger` and `debugger.format` missing methods and non-callability.
    'import { messageOf } from core:errors\n=> [try { => debugger(1) } catch (e) { => messageOf(e) }, try { => debugger.write(stdout, 1) } catch (e) { => messageOf(e) }, try { => debugger.parse("1") } catch (e) { => messageOf(e) }, try { => debugger.format.parse("1") } catch (e) { => messageOf(e) }, try { => debugger.format.readToEnd(stdin) } catch (e) { => messageOf(e) }]',
    // `debugger` option errors and argument-order errors.
    'import { messageOf } from core:errors\n=> [try { => debugger.inspect(1, palette: {}) } catch (e) { => messageOf(e) }, try { => debugger.inspect(1, prefixed: false) } catch (e) { => messageOf(e) }, try { => debugger.inspect(1, incrementalWrites: true) } catch (e) { => messageOf(e) }, try { => debugger.inspect(1, layout: @compact, indent: 2) } catch (e) { => messageOf(e) }, try { => debugger.inspect(1, width: 10) } catch (e) { => messageOf(e) }, try { => debugger.inspectTo(stdout, 1) } catch (e) { => messageOf(e) }, try { => debugger.format.write(1, stdout) } catch (e) { => messageOf(e) }, try { => debugger.format.write(stdout, 1, prefixed: true) } catch (e) { => messageOf(e) }]',
    // `terminal` identity, class, getters, and method errors.
    'import { Terminal } from core:base\nimport { messageOf } from core:errors\n=> [terminal.class == Terminal, terminal.iota.name, terminal.isPresent, terminal.queryBackground() ?? @none, try { => terminal.queryBackground(1) } catch (e) { => messageOf(e) }, try { => terminal.nope() } catch (e) { => messageOf(e) }]',
    // `printStr` with `style:` covering properties, colors, multiline, empty.
    'stdout.printStr("a", style: { bold: true })\nstdout.printStr("b", style: { dim: true })\nstdout.printStr("c", style: { bold: false })\nstdout.printStr("d", style: { color: "brightCyan", background: "xterm28" })\nstdout.printStr("e\\n\\nf\\n", style: { color: "#c00", background: "#112233", bold: true, dim: true })\nstdout.printStr("\\n\\n", style: { bold: true })\nstdout.printStr("", style: { color: "red" })\nstdout.printStr("plain", style: {})\nstdout.printStr("unset", style: { bold: null, dim: null, color: null, background: null })\nstderr.printStr("err\\n", style: { color: "yellow" })',
    // `printStr(style:)` errors: RuntimeRecord values and unpaired surrogates.
    'import { messageOf } from core:errors\n=> [try { stdout.printStr("x", style: "bold"); => @ok } catch (e) { => messageOf(e) }, try { stdout.printStr("x", style: null); => @ok } catch (e) { => messageOf(e) }, try { stdout.printStr("x", color: @ansi16, style: { bold: true }); => @ok } catch (e) { => messageOf(e) }, try { stdout.printStr("x", style: { florp: 1 }); => @ok } catch (e) { => messageOf(e) }, try { stdout.printStr("x", style: { florp: stdout }); => @ok } catch (e) { => messageOf(e) }, try { stdout.printStr("x", style: { bold: "yes" }); => @ok } catch (e) { => messageOf(e) }, try { stdout.printStr("x", style: { bold: stdout }); => @ok } catch (e) { => messageOf(e) }, try { stdout.printStr("x", style: { color: "reddish" }); => @ok } catch (e) { => messageOf(e) }, try { stdout.printStr("x", style: { color: { rgb: "#c00" } }); => @ok } catch (e) { => messageOf(e) }, try { stdout.printStr("x", style: { color: stdout }); => @ok } catch (e) { => messageOf(e) }, try { stdout.printStr("a\\u{d800}b", style: { bold: true }); => @ok } catch (e) { => messageOf(e) }]',
    // Closed-stream error precedence across `printStr`, `debugger.inspectTo`,
    // and `debugger.format.write`.
    'import { messageOf } from core:errors\nstdout.close()\n=> [try { stdout.printStr("x", style: { florp: 1 }); => @ok } catch (e) { => messageOf(e) }, try { stdout.printStr(123, style: "bad"); => @ok } catch (e) { => messageOf(e) }, try { debugger.inspectTo(1, stdout, width: 10); => @ok } catch (e) { => messageOf(e) }, try { debugger.inspectTo(1, stdout, layout: @compact, indent: 2); => @ok } catch (e) { => messageOf(e) }, try { debugger.format.write(stdout, 1, palette: { bogus: {} }); => @ok } catch (e) { => messageOf(e) }, try { debugger.format.write(stdout, 1, prefixed: false); => @ok } catch (e) { => messageOf(e) }]',
    // Shared (non-cyclic DAG) objects rendered by `debugger.inspect`,
    // `debugger.inspectTo`, and `debugger.format.write`.
    'class Leaf { unused const v; constructor(v) {} }\nclass Pair { unused const a; unused const b; constructor(a, b) {} }\nconst leaf = new Leaf(1)\nconst pair = new Pair(leaf, leaf)\ndebugger.inspectTo(pair, stdout, layout: @compact)\ndebugger.format.write(stdout, [pair, { leaf: leaf }], layout: @indented, indent: 2)\n=> debugger.inspect({ p1: pair, p2: pair, l: leaf }, layout: @compact)',
    // Cyclic user object in `debugger.inspect` ends the run (not catchable).
    'class H { let held = null; public set(h) { held = h; => [held].length } }\nconst h = new H()\nunused const n = h.set(h)\n=> try { => debugger.inspect(h) } catch (unused e) { => @caught }',
    // Two-object mutual cycle in `debugger.inspectTo` ends the run.
    'class Node { let next = null; public link(o) { next = o; => [next].length } }\nconst a = new Node()\nconst b = new Node()\nunused const n1 = a.link(b)\nunused const n2 = b.link(a)\n=> try { debugger.inspectTo(a, stdout); => @ok } catch (unused e) { => @caught }',
    // Cyclic static class state in `debugger.format.write` ends the run.
    'class C { static let self = null; static public set(c) { self = c; => [self].length } }\nunused const n = C.set(C)\n=> try { debugger.format.write(stdout, C); => @ok } catch (unused e) { => @caught }'
  ]);

  /** @type {ReadonlyArray<string>} Valid and invalid color literals. */
  static #COLORS = Object.freeze([
    '"red"', '"brightBlue"', '"xterm0"', '"xterm28"', '"xterm255"',
    '"#c00"', '"#12abEF"', 'null', '"reddish"', '"xterm256"', '"#12"',
    '42', '{ rgb: "#c00" }', 'stdout'
  ]);

  /** @type {ReadonlyArray<string>} Sample strings for `printStr`. */
  static #STRINGS = Object.freeze([
    '""', '"x"', '"one\\ntwo\\n"', '"a\\n\\nb"', '"\\n\\n"',
    '"a\\tb \\u{3042, 1f600}"', '"a\\u{d800}b"', '42'
  ]);

  /** @type {ReadonlyArray<string>} Style records for `printStr`. */
  static #STYLES = Object.freeze([
    '{}',
    '{ bold: true }',
    '{ bold: false }',
    '{ dim: true }',
    '{ bold: null, color: null }',
    '{ color: "red", background: "white" }',
    '{ bold: true, dim: true, color: "#c00", background: "xterm28" }',
    '{ florp: 1 }',
    '{ florp: stdout }',
    '{ bold: "yes" }',
    '{ bold: stdout }',
    '{ color: "reddish" }',
    '{ color: stdout }',
    '{ background: { ansi16: "red", rgb: "#c00" } }',
    '"bold"',
    'null'
  ]);

  /** @type {ReadonlyArray<string>} Keyword snippets for debugger writes. */
  static #DEBUG_KW = Object.freeze([
    'layout: @compact',
    'layout: @indented',
    'layout: @bad',
    'indent: 1',
    'indent: 4',
    'indent: 0',
    'indent: 17',
    'indent: "2"',
    'width: 50',
    'width: 80',
    'width: @none',
    'width: 10',
    'width: @auto',
    'width: "50"',
    'prefixed: false',
    'prefixed: true',
    'incrementalWrites: true',
    'incrementalWrites: false',
    'incrementalWrites: 1',
    'palette: {}',
    'palette: { int: { color: "red" }, key: { bold: true } }',
    'palette: { border: { background: "white" } }',
    'palette: { bogus: {} }',
    'palette: "bad"',
    'extra: 1'
  ]);

  /**
   * Builds a seeded program exercising `debugger`, `terminal`, or
   * `printStr(style:)`.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #program(random) {
    const kind = random.pick([
      'inspect', 'inspectTo', 'formatWrite', 'printStr', 'terminal', 'mixed'
    ]);

    switch (kind) {
      case 'inspect': {
        return GrantOutputGenerator.#inspectProgram(random);
      }

      case 'inspectTo': {
        return GrantOutputGenerator.#writeProgram(random, true);
      }

      case 'formatWrite': {
        return GrantOutputGenerator.#writeProgram(random, false);
      }

      case 'printStr': {
        return GrantOutputGenerator.#printStrProgram(random);
      }

      case 'terminal': {
        return GrantOutputGenerator.#terminalProgram(random);
      }

      default: {
        return GrantOutputGenerator.#mixedProgram(random);
      }
    }
  }

  /**
   * Builds a `debugger.inspect` program.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #inspectProgram(random) {
    const shape  = random.pick(['value', 'object', 'shared', 'cycle']);
    const kws    = GrantOutputGenerator.#pickKeywords(random, 0, 3);
    const { header, expr } = GrantOutputGenerator.#targetValue(random, shape);
    const call   = (kws.length === 0)
      ? `debugger.inspect(${expr})`
      : `debugger.inspect(${expr}, ${kws.join(', ')})`;

    return random.chance(0.5)
      ? `${header}=> ${call}`
      : `import { messageOf } from core:errors\n${header}=> try { => ${call} } catch (e) { => [e.problem.tag, messageOf(e)] }`;
  }

  /**
   * Builds a `debugger.inspectTo` or `debugger.format.write` program.
   *
   * @param {GeneratorRandom} random The source.
   * @param {boolean} inspectTo Whether to call `debugger.inspectTo`.
   * @returns {string} Program text.
   */
  static #writeProgram(random, inspectTo) {
    const shape    = random.pick(['value', 'object', 'shared', 'cycle']);
    const close    = random.chance(0.15);
    const wrongArg = random.chance(0.15);
    const stream   = wrongArg ? '42' : random.pick(['stdout', 'stderr']);
    const { header, expr } = GrantOutputGenerator.#targetValue(random, shape);
    const kws      = GrantOutputGenerator.#pickKeywords(random, 0, 3);
    const kwTail   = (kws.length === 0) ? '' : `, ${kws.join(', ')}`;
    const call     = inspectTo
      ? `debugger.inspectTo(${expr}, ${stream}${kwTail})`
      : `debugger.format.write(${stream}, ${expr}${kwTail})`;
    const lines    = [];

    if (header !== '') {
      lines.push(header.trimEnd());
    }

    if (close && !wrongArg) {
      lines.push(`${stream}.close()`);
    }

    if (random.chance(0.5)) {
      lines.push(call);
    } else {
      lines.unshift('import { messageOf } from core:errors');
      lines.push(
        `=> try { ${call}; => @ok } catch (e) { => [e.problem.tag, messageOf(e)] }`);
    }

    return lines.join('\n');
  }

  /**
   * Builds setup lines and an expression for a `debugger` target value.
   *
   * @param {GeneratorRandom} random The source.
   * @param {string} shape One of `'value'`, `'object'`, `'shared'`, `'cycle'`.
   * @returns {{ header: string, expr: string }} Setup header and value expr.
   */
  static #targetValue(random, shape) {
    switch (shape) {
      case 'object': {
        return {
          header: 'class Item { unused const a; unused let b; constructor(a, b) {} }\n',
          expr:   'new Item(1, "ok")'
        };
      }

      case 'shared': {
        return {
          header: [
            'class Leaf { unused const v; constructor(v) {} }',
            'class Pair { unused const a; unused const b; constructor(a, b) {} }',
            'const leaf = new Leaf(7)',
            'const pair = new Pair(leaf, leaf)'
          ].join('\n') + '\n',
          expr: random.pick([
            'pair', '[pair, leaf]', '{ x: pair, y: leaf }'
          ])
        };
      }

      case 'cycle': {
        if (random.chance(0.5)) {
          return {
            header: [
              'class H { let held = null; public set(h) { held = h; => [held].length } }',
              'const h = new H()',
              'unused const n = h.set(h)'
            ].join('\n') + '\n',
            expr: 'h'
          };
        } else {
          return {
            header: [
              'class C { static let self = null; static public set(c) { self = c; => [self].length } }',
              'unused const n = C.set(C)'
            ].join('\n') + '\n',
            expr: 'C'
          };
        }
      }

      default: {
        return { header: '', expr: ProgramValues.pick(random) };
      }
    }
  }

  /**
   * Builds an `OutputStream.printStr(..., style: ...)` program.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #printStrProgram(random) {
    const stream = random.pick(['stdout', 'stderr']);
    const text   = random.pick(GrantOutputGenerator.#STRINGS);
    const style  = random.chance(0.5)
      ? random.pick(GrantOutputGenerator.#STYLES)
      : GrantOutputGenerator.#randomStyle(random);
    const close  = random.chance(0.15);
    const extra  = random.chance(0.15) ? ', color: @ansi16' : '';
    const call   = `${stream}.printStr(${text}, style: ${style}${extra})`;
    const lines  = [];

    if (close) {
      lines.push(`${stream}.close()`);
    }

    if (random.chance(0.5)) {
      lines.push(call);
    } else {
      lines.unshift('import { messageOf } from core:errors');
      lines.push(
        `=> try { ${call}; => @ok } catch (e) { => [e.problem.tag, messageOf(e)] }`);
    }

    return lines.join('\n');
  }

  /**
   * Builds a `terminal` grant program.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #terminalProgram(random) {
    return random.pick([
      '=> [terminal.isPresent, terminal.queryBackground() ?? @none]',
      'import { modeOf } from core:tty\n=> modeOf(terminal.queryBackground() ?? "#ffffff")',
      'import { Terminal } from core:base\n=> [terminal instanceof Terminal, terminal.iota.name, terminal.iota.sequence]',
      'import { messageOf } from core:errors\n=> try { => terminal.queryBackground(1) } catch (e) { => messageOf(e) }',
      'import { messageOf } from core:errors\n=> try { => terminal(1) } catch (e) { => messageOf(e) }'
    ]);
  }

  /**
   * Builds a program combining `debugger`, `terminal`, and styled `printStr`.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #mixedProgram(random) {
    const style = random.pick([
      '{ bold: true }', '{ color: "green" }', '{ dim: true, color: "#888" }'
    ]);

    return [
      'class Pair { unused const a; unused const b; constructor(a, b) {} }',
      'const p = new Pair(terminal.isPresent, terminal.queryBackground() ?? @none)',
      `stdout.printStr(debugger.inspect(p, layout: @compact), style: ${style})`,
      'stdout.printStr("\\n")',
      'debugger.format.write(stdout, p, layout: @compact)'
    ].join('\n');
  }

  /**
   * Builds a random style record literal.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Record literal text.
   */
  static #randomStyle(random) {
    const entries = [];

    if (random.chance(0.5)) {
      entries.push(`bold: ${random.pick(['true', 'false', 'null', '"yes"'])}`);
    }

    if (random.chance(0.4)) {
      entries.push(`dim: ${random.pick(['true', 'false', 'null', '1'])}`);
    }

    if (random.chance(0.6)) {
      entries.push(`color: ${random.pick(GrantOutputGenerator.#COLORS)}`);
    }

    if (random.chance(0.4)) {
      entries.push(`background: ${random.pick(GrantOutputGenerator.#COLORS)}`);
    }

    if (random.chance(0.15)) {
      entries.push(`bogus: ${random.pick(['1', 'stdout'])}`);
    }

    return `{ ${entries.join(', ')} }`;
  }

  /**
   * Picks up to `max` distinct keyword snippets (by key name).
   *
   * @param {GeneratorRandom} random The source.
   * @param {number} min Minimum count.
   * @param {number} max Maximum count.
   * @returns {Array<string>} Keyword argument snippets.
   */
  static #pickKeywords(random, min, max) {
    const count = random.inRange(min, max);
    const seen  = new Set();
    const out   = [];

    for (let i = 0; i < count; i++) {
      const kw  = random.pick(GrantOutputGenerator.#DEBUG_KW);
      const key = kw.slice(0, kw.indexOf(':'));

      if (!seen.has(key)) {
        seen.add(key);
        out.push(kw);
      }
    }

    return out;
  }

  static {
    Object.freeze(this);
  }
}
