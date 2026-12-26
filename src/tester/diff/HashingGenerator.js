import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';
import { ProgramValues } from './ProgramValues.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of programs exercising `.hash(@fid1)`, `.hash(@flan)`, and
 * `.hash(@sha256)` across all 15 data types (including boundary strings,
 * surrogates, special floats, huge ints, standard and non-standard quants,
 * sparse hole arrays, records, pickles, messages), identity-bearing objects
 * alone and nested in runtime containers, and error precedence.
 */
export class HashingGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('hashing',
      'programs which call `.hash()` with `@fid1`, `@flan`, `@sha256`, and '
      + 'error cases');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_fixed() {
    return HashingGenerator.#FIXED.map((text) =>
      this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT));
  }

  /** @override */
  _impl_seeded(random) {
    const text = HashingGenerator.#program(random);

    return this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} Fixed programs for edge cases. */
  static #FIXED = Object.freeze([
    // Primitive and boundary values under `@fid1` and `@flan`.
    '=> [null.hash(@fid1), undefined.hash(@fid1), true.hash(@fid1), false.hash(@fid1), (0).hash(@fid1), (-1).hash(@fid1), (127).hash(@fid1), (128).hash(@fid1), (-128).hash(@fid1), (-129).hash(@fid1), (1 << 100).hash(@fid1), (-(1 << 100)).hash(@fid1), (0.0).hash(@fid1), (-0.0).hash(@fid1), (nan).hash(@fid1), (infinity).hash(@fid1), (-infinity).hash(@fid1), null.hash(@flan), (0).hash(@flan)]',
    // Strings at the 64/65-byte threshold, UTF-8 multibyte, and surrogates.
    `=> ["${'a'.repeat(64)}".hash(@fid1), "${'a'.repeat(65)}".hash(@fid1), "${'\\u{e9}'.repeat(32)}".hash(@fid1), "${'\\u{e9}'.repeat(33)}".hash(@fid1), "\\u{d800}".hash(@fid1), "\\u{dc00}\\u{d800}".hash(@fid1), "${'\\u{d800}'.repeat(22)}".hash(@fid1), "${'a'.repeat(65)}".hash(@flan)]`,
    // Standard and non-standard quants, sparse hole arrays, records, pickles,
    // hashes, and messages.
    '=> [#quant(epochNsec: 0).hash(@fid1), #quant(epochDay: -1).hash(@fid1), #quant(durationNsec: 128).hash(@fid1), #quant(durationDay: -129).hash(@fid1), #quant(epochNsec: 1.5).hash(@fid1), #quant(m: 1).hash(@fid1), [hole * 1000, 1, hole * 2000].hash(@fid1), { b: 2, a: 1 }.hash(@fid1) == { a: 1, b: 2 }.hash(@fid1), #T@1([1, hole, 2]).hash(@fid1), #.m(1, 2, b: 3, a: 4).hash(@fid1), #base64[fid1:].hash(@fid1)]',
    // `@sha256` on blobs of block-boundary lengths (0..128).
    `=> [#0x[].hash(@sha256), #0x[616263].hash(@sha256), #0x[${'61'.repeat(55)}].hash(@sha256), #0x[${'61'.repeat(56)}].hash(@sha256), #0x[${'61'.repeat(63)}].hash(@sha256), #0x[${'61'.repeat(64)}].hash(@sha256), #0x[${'61'.repeat(65)}].hash(@sha256), #0x[${'61'.repeat(128)}].hash(@sha256)]`,
    // Identity-bearing objects, user classes, `super.hash()`, and nested
    // runtime containers under `@flan`.
    'class Base {}\nclass Sub extends Base { public sh(a) => super.hash(a) }\nconst i = intrinsics.iota()\nconst s = new Sub()\n=> [i.hash(@flan) == i.hash(@flan), i.hash(@flan) != i.sequence.hash(@flan), s.hash(@flan) == s.sh(@flan), s.hash(@flan) != s.iota.hash(@flan), s.hash(@flan) != Sub.hash(@flan), stdout.hash(@flan) == stdout.hash(@flan), stdout.hash(@flan) != stderr.hash(@flan), [hole * 3, i, s, stdout].hash(@flan) == [hole * 3, i, s, stdout].hash(@flan), { b: s, a: i }.hash(@flan) == { a: i, b: s }.hash(@flan), #P@1(s).hash(@flan) != #P@1(i).hash(@flan), #.go(i, k: s).hash(@flan) != #.go(s, k: i).hash(@flan)]',
    // Error precedence across arity, keywords, arg class, unknown algorithm,
    // and class refusal (including nested runtime objects).
    'import { messageOf } from core:errors\nclass Box {}\nconst b = new Box()\n=> [try { => stdout.hash() } catch (e) { => [e.problem.tag, messageOf(e)] }, try { => stdout.hash(@fid1, @flan) } catch (e) { => [e.problem.tag, messageOf(e)] }, try { => stdout.hash(1, extra: 2) } catch (e) { => [e.problem.tag, messageOf(e)] }, try { => stdout.hash("fid1") } catch (e) { => [e.problem.tag, messageOf(e)] }, try { => stdout.hash(@md5) } catch (e) { => [e.problem.tag, messageOf(e)] }, try { => stdout.hash(@fid1) } catch (e) { => [e.problem.tag, messageOf(e)] }, try { => [1, b].hash(@fid1) } catch (e) { => [e.problem.tag, messageOf(e)] }, try { => { a: intrinsics.iota() }.hash(@fid1) } catch (e) { => [e.problem.tag, messageOf(e)] }, try { => #P@1(b).hash(@fid1) } catch (e) { => [e.problem.tag, messageOf(e)] }, try { => #.go(1, k: b).hash(@fid1) } catch (e) { => [e.problem.tag, messageOf(e)] }, try { => "abc".hash(@sha256) } catch (e) { => [e.problem.tag, messageOf(e)] }, try { => [1, b].hash(@sha256) } catch (e) { => [e.problem.tag, messageOf(e)] }]'
  ]);

  /** @type {ReadonlyArray<string>} Hash algorithm arguments (good and bad). */
  static #ALGS = Object.freeze([
    '@fid1', '@flan', '@sha256', '@md5', '@Fid1', '@""', '"fid1"', '1', 'null'
  ]);

  /** @type {ReadonlyArray<string>} Rich data expressions for hashing. */
  static #DATA_EXPRS = Object.freeze([
    'null',
    'undefined',
    'true',
    'false',
    '0',
    '-1',
    '127',
    '128',
    '-128',
    '-129',
    '1 << 80',
    '-(1 << 80)',
    '0.0',
    '-0.0',
    'nan',
    'infinity',
    '-infinity',
    '#char("a")',
    '#char("\\u{d800}")',
    '#char(0x10ffff)',
    '""',
    `"${'a'.repeat(64)}"`,
    `"${'a'.repeat(65)}"`,
    '"\\u{d800}"',
    `"${'\\u{e9}'.repeat(33)}"`,
    '#0x[]',
    '#0x[616263]',
    `#0x[${'78'.repeat(64)}]`,
    '@sym',
    '#base64[fid1:]',
    '#quant(epochNsec: 42)',
    '#quant(epochDay: -1)',
    '#quant(durationNsec: 0)',
    '#quant(durationDay: 7)',
    '#quant(epochNsec: 1.5)',
    '#quant(km: 10)',
    '[1, hole * 5, 2]',
    '{ z: 1, a: [2, hole, 3] }',
    '#T@1({ k: "v" })',
    '#.go(1, 2, b: 3, a: 4)'
  ]);

  /**
   * Builds a seeded hashing program.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #program(random) {
    const kind = random.pick([
      'data', 'identity', 'nestedIdentity', 'errors', 'hashUse'
    ]);

    switch (kind) {
      case 'data': {
        return HashingGenerator.#dataProgram(random);
      }

      case 'identity': {
        return HashingGenerator.#identityProgram(random);
      }

      case 'nestedIdentity': {
        return HashingGenerator.#nestedIdentityProgram(random);
      }

      case 'hashUse': {
        return HashingGenerator.#hashUseProgram(random);
      }

      default: {
        return HashingGenerator.#errorProgram(random);
      }
    }
  }

  /**
   * Hashes a data expression under a chosen algorithm.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #dataProgram(random) {
    const val = random.chance(0.7)
      ? random.pick(HashingGenerator.#DATA_EXPRS)
      : ProgramValues.pick(random);
    const alg = random.pick(HashingGenerator.#ALGS);
    const call = `(${val}).hash(${alg})`;

    return random.chance(0.5)
      ? `=> ${call}`
      : `import { messageOf } from core:errors\n=> try { => ${call} } catch (e) { => [e.problem.tag, messageOf(e)] }`;
  }

  /**
   * Hashes an identity-bearing object directly.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #identityProgram(random) {
    const target = random.pick([
      'stdout', 'stderr', 'Int', 'intrinsics.iota()', 'new Box()', 'Box',
      'fn f(x) => x'
    ]);
    const alg    = random.pick(HashingGenerator.#ALGS);
    const header = target.includes('Box') ? 'class Box {}\n' : '';
    const expr   = (alg === '@flan')
      ? `const t = ${target}; => [t.hash(@flan).tag, t.hash(@flan) == t.hash(@flan)]`
      : `=> (${target}).hash(${alg})`;

    if (random.chance(0.5) || (alg === '@flan')) {
      return `${header}${expr}`;
    }

    return `import { messageOf } from core:errors\n${header}=> try { => (${target}).hash(${alg}) } catch (e) { => [e.problem.tag, messageOf(e)] }`;
  }

  /**
   * Hashes a container holding an identity-bearing object.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #nestedIdentityProgram(random) {
    const leaf = random.pick(['i', 'b', 'stdout']);
    const wrap = random.pick([
      `[hole * 2, ${leaf}, 1]`,
      `{ z: 1, a: ${leaf} }`,
      `#Tag@1(${leaf})`,
      `#.send(${leaf}, k: 1)`,
      `#.send(1, k: ${leaf})`
    ]);
    const alg  = random.pick(['@fid1', '@flan', '@sha256', '@nope']);
    const head = [
      'class Box {}',
      'const i = intrinsics.iota()',
      'const b = new Box()',
      'unused const keep = [i, b]'
    ].join('\n');

    if (alg === '@flan') {
      return `${head}\nconst v = ${wrap}\n=> [v.hash(@flan).tag, v.hash(@flan) == v.hash(@flan)]`;
    }

    return random.chance(0.5)
      ? `${head}\n=> (${wrap}).hash(${alg})`
      : `import { messageOf } from core:errors\n${head}\n=> try { => (${wrap}).hash(${alg}) } catch (e) { => [e.problem.tag, messageOf(e)] }`;
  }

  /**
   * Exercises `.hash()` call/argument/keyword error paths.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #errorProgram(random) {
    const recv = random.pick(['1', '"abc"', '#0x[01]', 'stdout', '[1, stdout]']);
    const args = random.pick([
      '',
      '@fid1, @flan',
      '1, extra: 2',
      '@fid1, a: 1, b: 2',
      '...[]',
      '...[@fid1, @flan]',
      '...[1]',
      '...[hole]',
      '...1',
      '{}[@missing]',
      '"fid1"',
      '@unknown'
    ]);
    const call = random.chance(0.15)
      ? '({}[@missing]).hash(@fid1)'
      : `(${recv}).hash(${args})`;

    return random.chance(0.8)
      ? `=> ${call}`
      : `import { messageOf } from core:errors\n=> try { => ${call} } catch (e) { => [e.problem.tag, messageOf(e)] }`;
  }

  /**
   * Computes a hash and uses its getters, comparisons, guards, or formats
   * (including uncaught mistakes around the resulting `Hash`).
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #hashUseProgram(random) {
    const val = random.pick(HashingGenerator.#DATA_EXPRS);
    const alg = random.pick(['@fid1', '@flan', '@sha256']);
    const src = (alg === '@sha256') ? '#0x[616263]' : val;
    const op  = random.pick([
      'h.tag',
      'h.blob',
      'h == h',
      'h :==: h',
      'h.hash(@fid1)',
      'h.missing',
      'h.missing()',
      'h[0]',
      'h[0..1]',
      'h()',
      'h as Int',
      'h == 1',
      'h < "a"',
      'h instanceof 1',
      'new Hash()',
      'h.blob[@x]',
      'h.blob[2..1]',
      'h.blob.length / 0',
      'block { const x :: Hash = 1; => x }',
      'json.toString(h)'
    ]);
    const head = (op === 'json.toString(h)')
      ? 'import { json } from core:dataFormats\n'
      : '';

    return `${head}const h = (${src}).hash(${alg})\n=> ${op}`;
  }

  static {
    Object.freeze(this);
  }
}
