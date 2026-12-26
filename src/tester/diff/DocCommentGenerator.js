import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of programs with doc comments: valid ones (file doc comments,
 * variable/function/class/member doc comments, `* args:` and `* returns:`
 * sections, variable dash runs, indentation, and fenced code blocks) and small
 * mutations of them that exercise syntax, attachment, and section checks.
 */
export class DocCommentGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('doc-comments',
      'programs with valid doc comments and small mutations of them');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_fixed() {
    return DocCommentGenerator.#FIXED.map((text) =>
      this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT));
  }

  /** @override */
  _impl_seeded(random) {
    const text = DocCommentGenerator.#program(random);

    return this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} Fixed programs for doc comment edges. */
  static #FIXED = Object.freeze([
    // Valid file doc + documented declarations and function sections.
    '---\nFile summary.\n---\n\n---\nA constant.\n---\nconst X = 1\n---\nAdds two ints.\n\n* args:\n  * a: First.\n  * b: Second.\n* returns: The sum.\n---\nfn add(a :: Int, b :: Int) :: Int => a + b\n=> add(X, 2)',
    // Longer dash runs, inner dashes, raw backslashes, and fenced decoys.
    '----\nContains --- dashes and \\n raw escapes.\n\n```flan\n* args:\n  * fake: Not a section.\n* returns: Also not a section.\n```\n\n~~~\n* returns: Still fenced.\n~~~\n\n* args:\n  * x: Multi-line\n    continuation\n      * nested bullet\n* returns: Multi-line\n  return text.\n----\nfn id(x) => x\n=> id(1)',
    // Placeholders, optional, rest, keyword, and keyword-rest params.
    '---\nVarious parameters.\n\n* args:\n  * a: Required.\n  * b: Optional.\n  * xs: Rest.\n  * k: Keyword.\n  * m: Shorthand.\n  * kw: Keyword rest.\n* returns: All values.\n---\nfn f(a, -, ?b, ...xs, key: k, :m, ...: kw) => [a, b ?? 0, xs, k, m, kw]\n=> f(1, 2, 3, key: 4, m: 5, extra: 6)',
    // Documented class with members, constructor, methods, and statics.
    '---\nA box class.\n---\nclass Box {\n  ---\n  Stored value.\n  ---\n  const v\n  ---\n  Counter.\n  ---\n  static let n = 0\n  ---\n  Creates a box.\n\n  * args:\n    * v: Initial value.\n  ---\n  constructor(v) {}\n  ---\n  Reads the value.\n\n  * returns: The stored value.\n  ---\n  public get() => v\n  ---\n  Helper.\n\n  * args:\n    * x: Input.\n  * returns: Doubled.\n  ---\n  fn twice(x) => x + x\n  ---\n  Next id.\n\n  * returns: Incremented count.\n  ---\n  static public next() {\n    n += 1\n    return n\n  }\n  ---\n  Run helper.\n\n  * returns: Twice v.\n  ---\n  public run() => twice(v)\n}\n=> [Box.next(), new Box(3).get(), new Box(4).run()]',
    // Optional result guard allows `* returns:` on an empty body; throw too.
    '---\nMay return nothing.\n\n* returns: An int or void.\n---\nfn maybe() :: ?Int {}\n---\nAlways throws.\n\n* returns: Never.\n---\nfn fail() => throw #my.Err@1 {}\n=> [maybe() ?? 0, try { => fail() } catch { => 1 }]',
    // Doc comments in nested blocks; `const` fn values have no section check.
    '{\n  ---\n  * args:\n    * bogus: Not checked on const.\n  ---\n  const f = fn (x) => x + 1\n  => f(2)\n}',
    // Attachment and delimiting error edges.
    '---\nUnterminated.',
    '---\n----\n---',
    '  ---\nBad indent.\n  ---\nconst x = 1\n=> x',
    '---\nBad\x07control.\n---\nconst x = 1\n=> x',
    'const a = 1\n---\nGap.\n---\n\nconst b = a\n=> b',
    '---\nComment gap.\n---\n// hi\nconst x = 1\n=> x',
    '---\nAt eof.\n---',
    '---\nOne.\n---\n---\nTwo.\n---\nconst x = 1\n=> x',
    '---\nBad target.\n---\n1 + 2',
    'class A {\n  ---\n  Bad.\n  ---\n  static {}\n}\n=> A',
    '=> 1 --- 2',
    // Section syntax and matching error edges.
    '---\n* args: inline\n---\nfn f(x) => x\n=> f(1)',
    '---\n* args:\n  * x: ok\n* args:\n  * x: dup\n---\nfn f(x) => x\n=> f(1)',
    '---\n* returns: a\n* args:\n  * x: late\n---\nfn f(x) => x\n=> f(1)',
    '---\n* returns: a\n* returns: b\n---\nfn f() => 1\n=> f()',
    '---\n* returns:\n---\nfn f() => 1\n=> f()',
    '---\n* args:\n\t* x: tab\n---\nfn f(x) => x\n=> f(1)',
    '---\n* returns: ok\nTrailing text.\n---\nfn f() => 1\n=> f()',
    '---\n* returns: ok\n bad indent\n---\nfn f() => 1\n=> f()',
    '---\n* args:\n  * x:\n---\nfn f(x) => x\n=> f(1)',
    '---\n* args:\n  * b: Wrong.\n---\nfn f(a) => a\n=> f(1)',
    '---\n* args:\n  * ?a: Prefix.\n---\nfn f(?a) => a ?? 0\n=> f()',
    '---\n* args:\n  * k: Keyword not binding.\n---\nfn f(k: a) => a\n=> f(k: 1)',
    '---\n* args:\n  * b: Later.\n  * a: Earlier.\n---\nfn f(a, b) => a + b\n=> f(1, 2)',
    '---\n* args:\n  * a: First.\n  * a: Again.\n---\nfn f(a, b) => a + b\n=> f(1, 2)',
    '---\n* args:\n  * a : Space before colon.\n---\nfn f(a) => a\n=> f(1)',
    '---\n* args:\n  * a: One.\n  * extra: Too many.\n---\nfn f(a) => a\n=> f(1)',
    '---\n* args:\n  * a: Missing b.\n---\nfn f(a, b) => a + b\n=> f(1, 2)',
    '---\n* args:\n  * a: None.\n---\nfn f(-) => 1\n=> f(0)',
    '---\n* returns: Bad.\n---\nfn f() :: void {}\n=> f()',
    '---\n* returns: Bad.\n---\nfn f() {}\n=> f()',
    '---\n* returns: Bad.\n---\nfn f() => ?void\n=> f()',
    'class A {\n  ---\n  * returns: Bad.\n  ---\n  constructor() {}\n}\n=> new A()'
  ]);

  /**
   * Builds a doc comment block with the given indentation, dash count, and
   * content lines.
   *
   * @param {string} indent Leading spaces on every non-empty line.
   * @param {number} dashes Number of `-` characters in the delimiter.
   * @param {ReadonlyArray<string>} lines Content lines.
   * @returns {string} Formatted doc comment.
   */
  static #docBlock(indent, dashes, lines) {
    const fence = '-'.repeat(dashes);
    const body  = lines.map((line) => ((line === '') ? '' : `${indent}${line}`));

    return `${indent}${fence}\n${body.join('\n')}\n${indent}${fence}`;
  }

  /**
   * Generates a seeded program with valid doc comments, and half the time
   * applies a small mutation to test error detection and locations.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #program(random) {
    const mutate = random.chance(0.5);
    const kind   = random.pick(['fn', 'class', 'block', 'file']);

    if (kind === 'fn') {
      return DocCommentGenerator.#fnProgram(random, mutate);
    }

    if (kind === 'class') {
      return DocCommentGenerator.#classProgram(random, mutate);
    }

    if (kind === 'block') {
      return DocCommentGenerator.#blockProgram(random, mutate);
    }

    return DocCommentGenerator.#fileProgram(random, mutate);
  }

  /**
   * Generates a documented function program (optionally mutated).
   *
   * @param {GeneratorRandom} random The source.
   * @param {boolean} mutate Whether to apply a mutation.
   * @returns {string} Program text.
   */
  static #fnProgram(random, mutate) {
    const dashes     = random.pick([3, 3, 4, 5]);
    const indent     = random.pick(['', '  ']);
    const paramSpecs = DocCommentGenerator.#pickParams(random);
    const named      = paramSpecs.filter((p) => p.bind !== null);
    const bodyKind   = random.pick([
      'arrow', 'blockResult', 'blockReturn', 'voidGuard', 'emptyBlock',
      'arrowVoid', 'optGuard', 'throwBody'
    ]);
    const isVoid     = (bodyKind === 'voidGuard')
      || (bodyKind === 'emptyBlock') || (bodyKind === 'arrowVoid');

    const lines = ['Summary line.'];

    if (random.chance(0.3)) {
      const f = random.pick(['```', '~~~']);

      lines.push('', f, '* args:', '  * fake: inside fence', f);
    }

    if (dashes >= 4 && random.chance(0.4)) {
      lines.push('---');
    }

    const argEntries = named.map((p) => {
      const entry = [`  * ${p.bind}: Doc for ${p.bind}.`];

      if (random.chance(0.3)) {
        entry.push('    Continued text.');
      }

      return entry;
    });

    const wantArgs    = (named.length > 0) && random.chance(0.8);
    const wantReturns = !isVoid && random.chance(0.75);

    const sectionLines = [];

    if (wantArgs) {
      sectionLines.push('* args:');
      for (const e of argEntries) {
        sectionLines.push(...e);
      }
    }

    if (wantReturns) {
      sectionLines.push('* returns: Result value.');
      if (random.chance(0.3)) {
        sectionLines.push('  More return detail.');
      }
    }

    let docLines = (sectionLines.length > 0)
      ? [...lines, '', ...sectionLines]
      : [...lines];
    let gap      = '\n';
    let close    = '-'.repeat(dashes);

    if (mutate) {
      const m = DocCommentGenerator.#mutateDoc(
        random, docLines, named, isVoid, dashes, indent);

      docLines = m.docLines;
      gap      = m.gap;
      close    = m.close;
    }

    const open  = `${indent}${'-'.repeat(dashes)}`;
    const body  = docLines.map((l) => ((l === '') ? '' : `${indent}${l}`));
    const doc   = (close === '')
      ? `${open}\n${body.join('\n')}`
      : `${open}\n${body.join('\n')}\n${indent}${close}`;
    const sig   = paramSpecs.map((p) => p.decl).join(', ');
    const fnDef = DocCommentGenerator.#fnDecl(
      indent, sig, named, bodyKind);
    const call  = DocCommentGenerator.#fnCall(paramSpecs);

    if (indent === '') {
      return `${doc}${gap}${fnDef}\n=> ${call}`;
    }

    return `{\n${doc}${gap}${fnDef}\n  => ${call}\n}`;
  }

  /**
   * Generates a documented class program (optionally mutated).
   *
   * @param {GeneratorRandom} random The source.
   * @param {boolean} mutate Whether to apply a mutation.
   * @returns {string} Program text.
   */
  static #classProgram(random, mutate) {
    const dashes  = random.pick([3, 4]);
    const members = [];

    members.push(`${DocCommentGenerator.#docBlock('  ', dashes, ['Field a.'])}\n  const a`);
    members.push(`${DocCommentGenerator.#docBlock('  ', dashes, ['Static s.'])}\n  static const S = 1`);

    const ctorLines = ['Makes one.', '', '* args:', '  * a: Value.'];

    if (mutate && random.chance(0.35)) {
      ctorLines.push('* returns: Invalid on constructor.');
    }

    members.push(`${DocCommentGenerator.#docBlock('  ', dashes, ctorLines)}\n  constructor(a) {}`);

    const methLines = ['Gets sum.', '', '* args:', '  * b: Delta.', '* returns: Sum.'];

    if (mutate && random.chance(0.35)) {
      const mut = random.pick([
        () => {
          methLines[3] = '  * wrong: Delta.';
        },
        () => {
          methLines.push('Unindented tail.');
        },
        () => {
          methLines.splice(2, 0, '* returns: Early.');
        },
        () => {
          methLines[3] = '\t* b: Tabbed.';
        }
      ]);

      mut();
    }

    members.push(`${DocCommentGenerator.#docBlock('  ', dashes, methLines)}\n  public add(b) => a + b + class.S`);

    if (mutate && random.chance(0.35)) {
      members.push(`${DocCommentGenerator.#docBlock('  ', dashes, ['Illegal on static block.'])}\n  static {}`);
    }

    const classDoc = DocCommentGenerator.#docBlock('', dashes, ['A class.']);
    const gap      = (mutate && random.chance(0.3))
      ? random.pick(['\n\n', '\n// comment\n'])
      : '\n';

    return `${classDoc}${gap}class C {\n${members.join('\n')}\n}\n=> new C(2).add(3)`;
  }

  /**
   * Generates a program with doc comments inside a block (optionally mutated).
   *
   * @param {GeneratorRandom} random The source.
   * @param {boolean} mutate Whether to apply a mutation.
   * @returns {string} Program text.
   */
  static #blockProgram(random, mutate) {
    const dashes = random.pick([3, 4]);
    const doc    = DocCommentGenerator.#docBlock('  ', dashes, [
      'Local binding.',
      '',
      '* args:',
      '  * ignored: Not a function.'
    ]);
    const target = mutate
      ? random.pick([
        '  => 1',
        '  1 + 2',
        '  \n  const x = 1\n  => x',
        '  // gap\n  const x = 1\n  => x',
        `${doc}\n  const x = 1\n  => x`
      ])
      : random.pick([
        '  const x = 1\n  => x',
        '  let x = 1\n  x += 1\n  => x'
      ]);

    return `{\n${doc}\n${target}\n}`;
  }

  /**
   * Generates a program with a file doc comment at the top.
   *
   * @param {GeneratorRandom} random The source.
   * @param {boolean} mutate Whether to apply a mutation.
   * @returns {string} Program text.
   */
  static #fileProgram(random, mutate) {
    const dashes = random.pick([3, 4]);
    const lines  = ['Program header.', 'Second line.'];

    if (mutate && random.chance(0.3)) {
      lines.push('-'.repeat(dashes + 1));
    }

    const header = DocCommentGenerator.#docBlock('', dashes, lines);
    const after  = mutate
      ? random.pick([
        '',
        '\n// comment\nconst x = 1\n=> x',
        '\nimport { exact } from core:guards\n=> exact(1)',
        '\n=> 1',
        `\n\n${header}`
      ])
      : '\n\nconst x = 1\n=> x';

    return `${header}${after}`;
  }

  /**
   * Picks 0 to 3 parameter specifications for a generated function.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {Array<{
   *   decl: string, bind: ?string, kw: ?string, prefix: string, callArg: string
   * }>} Parameter specs.
   */
  static #pickParams(random) {
    const count = random.below(4);
    const specs = [];
    let hasOpt  = false;
    let hasKw   = false;

    for (let i = 0; i < count; i++) {
      const name = ['a', 'b', 'c'][i];

      if (!hasKw && random.chance(0.2)) {
        specs.push({
          decl: '-', bind: null, kw: null, prefix: '', callArg: '0'
        });
      } else if (!hasKw && !hasOpt && random.chance(0.5)) {
        specs.push({
          decl: `${name} :: Int`, bind: name, kw: null, prefix: '', callArg: `${i + 1}`
        });
      } else if (!hasKw && random.chance(0.5)) {
        hasOpt = true;
        specs.push({
          decl: `?${name}`, bind: name, kw: null, prefix: '?', callArg: `${i + 1}`
        });
      } else {
        hasKw = true;
        const kw = `k${i}`;

        if (random.chance(0.5)) {
          specs.push({
            decl: `:${name}`, bind: name, kw: name, prefix: ':', callArg: `${name}: ${i + 1}`
          });
        } else {
          specs.push({
            decl: `${kw}: ${name}`, bind: name, kw, prefix: '', callArg: `${kw}: ${i + 1}`
          });
        }
      }
    }

    if (random.chance(0.25)) {
      specs.push({
        decl: '...: kw', bind: 'kw', kw: null, prefix: '...:', callArg: ''
      });
    }

    return specs;
  }

  /**
   * Builds a function statement matching `bodyKind` and `named` parameters.
   *
   * @param {string} indent Indentation prefix.
   * @param {string} sig Parameter list text.
   * @param {ReadonlyArray<{bind: ?string, prefix: string}>} named Named params.
   * @param {string} bodyKind Body variant.
   * @returns {string} Function declaration text.
   */
  static #fnDecl(indent, sig, named, bodyKind) {
    const uses = named.map((p) => (p.prefix === '?' ? `${p.bind} ?? 0` : p.bind));
    const expr = (uses.length === 0) ? '1' : `[${uses.join(', ')}]`;

    switch (bodyKind) {
      case 'arrow': {
        return `${indent}fn f(${sig}) => ${expr}`;
      }

      case 'blockResult': {
        return `${indent}fn f(${sig}) { => ${expr} }`;
      }

      case 'blockReturn': {
        return `${indent}fn f(${sig}) { return ${expr} }`;
      }

      case 'voidGuard': {
        return `${indent}fn f(${sig}) :: void { ${expr} }`;
      }

      case 'emptyBlock': {
        return `${indent}fn f(${sig}) { ${expr} }`;
      }

      case 'arrowVoid': {
        return (uses.length === 0)
          ? `${indent}fn f(${sig}) => ?void`
          : `${indent}fn f(${sig}) { ${expr} }`;
      }

      case 'optGuard': {
        return `${indent}fn f(${sig}) :: ?Any { ${expr} }`;
      }

      default: {
        return `${indent}fn f(${sig}) { ${expr}; throw #my.E@1 {} }`;
      }
    }
  }

  /**
   * Builds a call expression matching `paramSpecs`.
   *
   * @param {ReadonlyArray<{callArg: string}>} paramSpecs Parameter specs.
   * @returns {string} Call expression wrapped in `try` for throw bodies.
   */
  static #fnCall(paramSpecs) {
    const args = paramSpecs.map((p) => p.callArg).filter((a) => a !== '');

    return `try { => f(${args.join(', ')}) ?? @void } catch { => @err }`;
  }

  /**
   * Mutates a doc comment's lines, attachment gap, or closing fence.
   *
   * @param {GeneratorRandom} random The source.
   * @param {Array<string>} docLines Original content lines.
   * @param {ReadonlyArray<{bind: ?string, kw: ?string, prefix: string}>} named
   *   Named parameter specs.
   * @param {boolean} isVoid Whether the function always produces `void`.
   * @param {number} dashes Opening dash count.
   * @param {string} indent Indentation string.
   * @returns {{docLines: Array<string>, gap: string, close: string}} Mutated
   *   doc pieces; empty `close` omits the closing fence.
   */
  static #mutateDoc(random, docLines, named, isVoid, dashes, indent) {
    const lines = [...docLines];
    let gap     = '\n';
    let close   = '-'.repeat(dashes);
    const kind  = random.pick([
      'blankGap', 'commentGap', 'unterminated', 'longDash', 'controlChar',
      'badIndent', 'argsInline', 'emptyReturns', 'dupReturns', 'argsAfterReturns',
      'tabSection', 'trailingText', 'badArgName', 'argPrefix', 'missingArg',
      'extraArg', 'emptyArgText', 'spaceBeforeColon', 'returnsOnVoid',
      'argsOnEmpty'
    ]);

    switch (kind) {
      case 'blankGap': {
        gap = '\n\n';
        break;
      }

      case 'commentGap': {
        gap = `\n${indent}// between\n`;
        break;
      }

      case 'unterminated': {
        close = '';
        break;
      }

      case 'longDash': {
        lines.splice(1, 0, '-'.repeat(dashes + 1));
        break;
      }

      case 'controlChar': {
        lines.push('bad\x01char');
        break;
      }

      case 'badIndent': {
        if (indent.length > 0) {
          lines.push('ok');
        }
        // Force mismatch by adding a space to the closing fence.
        close = ` ${'-'.repeat(dashes)}`;
        break;
      }

      case 'argsInline': {
        lines.push('* args: not allowed');
        break;
      }

      case 'emptyReturns': {
        lines.push('* returns:');
        break;
      }

      case 'dupReturns': {
        lines.push('* returns: one.', '* returns: two.');
        break;
      }

      case 'argsAfterReturns': {
        lines.push('* returns: first.', '* args:', '  * x: second.');
        break;
      }

      case 'tabSection': {
        lines.push('* args:', '\t* x: tabbed.');
        break;
      }

      case 'trailingText': {
        lines.push('* returns: done.', 'After section.');
        break;
      }

      case 'badArgName': {
        if (named.length > 0) {
          const idx = lines.findIndex((l) => l.startsWith('  * '));

          if (idx >= 0) {
            lines[idx] = `  * ${named[0].kw ?? 'nope'}_bad: wrong.`;
          } else {
            lines.push('* args:', '  * wrong: bad.');
          }
        }
        break;
      }

      case 'argPrefix': {
        if (named.length > 0) {
          const p   = named[0];
          const pre = (p.prefix !== '') ? p.prefix : '?';

          lines.push('* args:', `  * ${pre}${p.bind}: prefixed.`);
        }
        break;
      }

      case 'missingArg': {
        const idx = lines.findIndex((l) => l.startsWith('  * '));

        if (idx >= 0) {
          lines.splice(idx, 1);
        }
        break;
      }

      case 'extraArg': {
        if (lines.includes('* args:')) {
          const retIdx = lines.findIndex((l) => l.startsWith('* returns:'));
          const at     = (retIdx >= 0) ? retIdx : lines.length;

          lines.splice(at, 0, '  * extra: too many.');
        } else {
          lines.push('* args:', '  * extra: too many.');
        }
        break;
      }

      case 'emptyArgText': {
        if (named.length > 0) {
          lines.push('* args:', `  * ${named[0].bind}:`);
        }
        break;
      }

      case 'spaceBeforeColon': {
        if (named.length > 0) {
          lines.push('* args:', `  * ${named[0].bind} : spaced.`);
        }
        break;
      }

      case 'returnsOnVoid': {
        if (isVoid) {
          lines.push('* returns: forbidden.');
        } else {
          lines.push('* returns: ok.', ' bad return indent.');
        }
        break;
      }

      case 'argsOnEmpty': {
        lines.push('* args:', '  not an entry');
        break;
      }

      default: {
        break;
      }
    }

    return { docLines: lines, gap, close };
  }

  static {
    Object.freeze(this);
  }
}
