import { ReplSession, StandardImports, Vat, VatMaker } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { Utf8 } from '@this/util';
import { hostError } from 'flan-tester/unit/hostError.js';

/**
 * Makes a vat with files, each of which can't be closed if its path has
 * `bad` in it. A file which is read has the text given for it, or none.
 *
 * @param {Record<string, string>} [texts] The texts, by path.
 * @returns {{ vat: Vat, closes: Array<string> }} The vat, and the paths of the
 *   files which the host was asked to close, in order.
 */
const makeVat = (texts = {}) => {
  const closes = [];
  const close  = (/** @type {string} */ path) => {
    closes.push(path);

    if (path.includes('bad')) {
      throw hostError('EIO');
    }
  };

  const opener = {
    openSource: (/** @type {string} */ path) => {
      let rest = Utf8.encode(texts[path] ?? '');

      return {
        read: (/** @type {Uint8Array} */ buffer) => {
          const count = Math.min(buffer.length, rest.length);

          buffer.set(rest.subarray(0, count));
          rest = rest.subarray(count);

          return count;
        },
        close: () => close(path)
      };
    },
    openOutput: (/** @type {string} */ path) => ({
      write: () => null, writeBytes: () => null, close: () => close(path)
    }),
    kindOf: (/** @type {string} */ path) => {
      if (Object.hasOwn(texts, path)) {
        return 'file';
      }

      return Object.keys(texts).some((name) => name.startsWith(`${path}/`))
        ? 'directory'
        : null;
    },
    subDirectory: () => { throw new Error('unused'); }
  };

  const vat = new Vat(StandardImports.of({
    fileSystem: opener, vats: VatMaker.STANDARD
  }));

  return { vat, closes };
};

/**
 * Runs a program in a vat of {@link makeVat}'s.
 *
 * @param {string} text The program, which produces a string.
 * @param {Record<string, string>} [texts] The texts of files, by path.
 * @returns {{ result: string, closes: Array<string>, left: Array<string> }} The
 *   string, the closes, and the messages of the failures which no call raised.
 */
const run = (text, texts = {}) => {
  const { vat, closes } = makeVat(texts);
  // What a program has and doesn't use is an error.
  const given = [
    ['RewindableInputStream',
      'import { RewindableInputStream } from core:base'],
    ['flanCode', 'import { flanCode } from core:dataFormats'],
    ['problemOf', `fn problemOf(work) {
      try { work() } catch (e) { return e.problem }
      return "nothing raised"
    }`],
    // What is told to a supervisor: the path of each file which couldn't be
    // closed, and the tag of each reason.
    ['LOG', `const LOG = """
      class Log {
        let last = null
        let told = []
        public unhandledError(error, vat) {
          last = vat
          told = [...told, error.problem.payload[@path]]
        }
        public vatEnded(-, reason) { told = [...told, reason.tag] }
        public "get last"() => last
        public "get told"() :: Array => told
      }
      => new Log()
      """`]
  ].flatMap(([name, code]) => (text.includes(name) ? [code] : []));
  const program = FlanParser.parseProgram([...given, text].join('\n'));
  const value   = vat.prepareProgram(program)
    .evaluate(vat.environmentFor(program));

  return {
    result: /** @type {*} */ (value).text,
    closes,
    left:   vat.takeUnhandledErrors().map((failure) => failure.message)
  };
};

/**
 * Gets the text of the problem of a file which can't be closed.
 *
 * @param {string} path The file's path.
 * @returns {string} The text.
 */
const failureOf = (path) =>
  `#core.problem.IoFailed@1{code:@EIO,operation:@close,path:"${path}"}`;

describe('a file which can\'t be closed', () => {
  test.each([
    ['openRead("bad")'], ['openWrite("bad")'], ['readOnly().openRead("bad")']
  ])('is an error of the `.close()` of `fileSystem.%s`, once, and counts as closed', (open) => {
    const { result, closes } = run(`
      const f = fileSystem.${open}
      => \`\${[problemOf(fn () { f.close() }), problemOf(fn () { f.close() })]}\``);

    expect(result).toBe(`[${failureOf('bad')},"nothing raised"]`);
    expect(closes).toStrictEqual(['bad']);
  });

  test('can\'t be written to after that', () => {
    const { result } = run(`
      const f = fileSystem.openWrite("bad")
      problemOf(fn () { f.close() })
      => \`\${problemOf(fn () { f.printStr("x") }).tag}\``);

    expect(result).toBe('@core.problem.StreamClosed@1');
  });

  test('is an error of the `.close()` of a rewindable stream over it', () => {
    const { result, closes } = run(`
      const f = new RewindableInputStream(fileSystem.openRead("bad"))
      => \`\${[problemOf(fn () { f.close() }), problemOf(fn () { f.close() })]}\``);

    expect(result).toBe(`[${failureOf('bad')},"nothing raised"]`);
    expect(closes).toStrictEqual(['bad']);
  });

  test('is an error of the `.close()` which another vat calls, and ends neither', () => {
    const { result, left } = run(`
      const v = vats.make(flanCode.parse("""
        => fn (f) {
          try { f.close() } catch (e) { return e.problem }
        }
        """))
      const closer = v.init()
      => \`\${[closer(fileSystem.openWrite("bad")), v.ended]}\``);

    expect(result).toBe(`[${failureOf('bad')},false]`);
    expect(left).toStrictEqual([]);
  });

  test('is an error of `.end()`, once every file is closed, and every vat ended', () => {
    const { result, closes, left } = run(`
      const code = flanCode.parse("""
        unused const own = fileSystem.openWrite("1")
        => fn (files, name) {
          files.openWrite(\`bad \${name}\`)
          fileSystem.openWrite(\`\${name} own\`)
          const inner = vats.make(program, grant: { :fileSystem, :program, :vats })
          => inner.init()
        }
        """)
      const v = vats.make(code,
        grant: { :fileSystem, program: code, :vats })
      const inner = v.init()(fileSystem, "a")
      inner(fileSystem, "b")
      const first = problemOf(fn () { v.end() })
      => \`\${[first, v.ended, v.endReason.tag, v.children[0].ended,
        problemOf(fn () { v.end() })]}\``);

    expect(result).toBe(
      `[${failureOf('bad a')},true,@core.problem.EndedByController@1,true,`
        + '"nothing raised"]');
    // Each vat's files are closed in the order they were opened, whichever file
    // system did it, before any vat which it made ends.
    expect(closes).toStrictEqual(
      ['1', 'bad a', 'a own', '1', 'bad b', 'b own', '1']);
    // The one which the call didn't raise is the host's to report.
    expect(left).toStrictEqual(['Cannot close `bad b`: EIO.']);
  });

  test('is the host\'s to report where a vat ended by itself, at any depth', () => {
    const { result, left } = run(`
      const inner = flanCode.parse("""
        fileSystem.openWrite("bad inner")
        => fn () { intrinsics.exit.break(3) }
        """)
      const outer = flanCode.parse("""
        const v = vats.make(inner, grant: { :fileSystem })
        const f = v.init()
        => fn (ends) {
          fileSystem.openWrite("bad outer")
          try { f() } catch (unused e) { fileSystem.openWrite("bad after") }
          if (ends) { (fn g(n) => g(n + 1))(0) }
        }
        """)
      const v = vats.make(outer, grant: { :fileSystem, :inner, :vats })
      const f = v.init()
      f(false)
      => \`\${[v.ended, problemOf(fn () { f(true) }).tag]}\``);

    expect(result).toBe('[false,@core.problem.VatEnded@1]');
    // Each call of `f()` opens the last two.
    expect(left).toStrictEqual(
      ['bad inner', 'bad outer', 'bad after', 'bad outer', 'bad after'].map(
        (path) => `Cannot close \`${path}\`: EIO.`));
  });

  test.each([
    ['that of a vat which ended by itself, after that it ended', `
      const log = vats.make(flanCode.parse(LOG)).init()
      const v = vats.make(flanCode.parse("""
        fileSystem.openWrite("bad 1")
        fileSystem.openWrite("2")
        fileSystem.openWrite("bad 3")
        => fn () { intrinsics.exit.break(1) }
        """), grant: { :fileSystem }, supervisor: log)
      problemOf(v.init())
      => \`\${[log.told, log.last == v]}\``,
    '[[@core.problem.Exited@1,"bad 1","bad 3"],true]', []],
    ['that of a vat whose `.end()` raised another, before that', `
      const log = vats.make(flanCode.parse(LOG)).init()
      const v = vats.make(flanCode.parse("""
        fileSystem.openWrite("bad 1")
        fileSystem.openWrite("bad 2")
        """), grant: { :fileSystem }, supervisor: log)
      v.init()
      const first = problemOf(fn () { v.end() })
      => \`\${[first.payload[@path], log.told, log.last == v]}\``,
    '["bad 1",["bad 2"],true]', []],
    ['that of a vat whose initialization failed', `
      const log = vats.make(flanCode.parse(LOG)).init()
      const v = vats.make(flanCode.parse("""
        fileSystem.openWrite("bad")
        throw #my.Mistake@1 {}
        """), grant: { :fileSystem }, supervisor: log)
      const problem = problemOf(fn () { v.init() })
      => \`\${[problem.tag, log.told]}\``,
    '[@my.Mistake@1,[@core.problem.VatInitFailed@1,"bad"]]', []],
    ['that of a vat beneath one which it supervises, if that has no supervisor', `
      const log = vats.make(flanCode.parse(LOG)).init()
      const inner = flanCode.parse("""
        fileSystem.openWrite("bad")
        => fn () { intrinsics.exit.break(1) }
        """)
      const v = vats.make(flanCode.parse("""
        const f = vats.make(inner, grant: { :fileSystem }).init()
        => fn () { try { f() } catch {} }
        """), grant: { :fileSystem, :inner, :vats }, supervisor: log)
      v.init()()
      => \`\${[log.told, log.last == v, v.ended]}\``,
    '[["bad"],true,false]', []],
    ['none once its own vat has ended, which leaves it to the host', `
      const s = vats.make(flanCode.parse(LOG))
      const v = vats.make(flanCode.parse("""
        fileSystem.openWrite("bad")
        => fn () { intrinsics.exit.break(1) }
        """), grant: { :fileSystem }, supervisor: s.init())
      const f = v.init()
      s.end()
      problemOf(f)
      => \`\${[v.ended]}\``,
    '[true]', ['Cannot close `bad`: EIO.']]
  ])('is told to a supervisor: %s', (name_unused, text, expected, expectedLeft) => {
    const { result, left } = run(text);

    expect(result).toBe(expected);
    expect(left).toStrictEqual(expectedLeft);
  });

  test('doesn\'t matter to another vat whose call the vat ends in', () => {
    const { result, closes, left } = run(`
      const a = vats.make(flanCode.parse("""
        fileSystem.openWrite("bad")
        => fn () { intrinsics.exit.break(3) }
        """), grant: { :fileSystem })
      const b = vats.make(flanCode.parse("""
        => fn () {
          try { f() } catch (e) { return e.problem.tag }
        }
        """), grant: { f: a.init() })
      const g = b.init()
      => \`\${[g(), a.endReason, b.ended, g()]}\``);

    expect(result).toBe('[@core.problem.VatEnded@1,'
      + '#core.problem.Exited@1{status:3},false,@core.problem.VatEnded@1]');
    expect(closes).toStrictEqual(['bad']);
    expect(left).toStrictEqual(['Cannot close `bad`: EIO.']);
  });

  test.each([
    ['the program', 'bad.flan', { 'bad.flan': '=> 1' }, ['bad.flan']],
    ['a project\'s file', 'bad', {
      'bad/project.flan': 'export const PROGRAM = "project:main"'
    }, ['bad/project.flan']]
  ])('keeps a vat from being made of %s at a path', (name_unused, path, texts, files) => {
    const { result, closes } = run(`
      fn make() {
        try { vats.make("${path}", :fileSystem) } catch (e) { return e }
        return "nothing raised"
      }
      const e = make()
      => \`\${[e.problem.tag, e.cause.problem]}\``, texts);

    expect(result).toBe('[@core.problem.VatNotMade@1,'
      + '#core.problem.IoFailed@1{code:@EIO,operation:@close,path:"'
      + `${files[0]}"}]`);
    expect(closes).toStrictEqual(files);
  });

  test('doesn\'t hide the error for which an entry of a session is undone', () => {
    const { vat, closes } = makeVat();
    const session  = new ReplSession(vat);
    const evaluate = (/** @type {string} */ text) => {
      const { program, topBlocks } = FlanParser.parseReplEntry(
        text, null, session.priorBindings, session.namespaceImports);

      return session.evaluate(program, { topBlocks });
    };

    evaluate('const kept = fileSystem.openWrite("kept")');
    expect(() => evaluate(
      'fileSystem.openWrite("bad"); fileSystem.openWrite("x");'
        + ' (fn f(n) => f(n + 1))(0)'))
      .toThrow('Maximum call stack size exceeded');
    expect(closes).toStrictEqual(['bad', 'x']);
    expect(vat.takeUnhandledErrors().map(({ message }) => message))
      .toStrictEqual(['Cannot close `bad`: EIO.']);
    expect(vat.takeUnhandledErrors()).toStrictEqual([]);
  });
});
