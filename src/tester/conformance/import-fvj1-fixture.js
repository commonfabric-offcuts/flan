// Converts the `labs` project's FVJ1 conformance fixture into conformance
// case files for this project. Usage:
//
//     node import-fvj1-fixture.js --fvi=<path> <fixture.json> <out-dir>
//
// The fixture (`fvj1-conformance.json` in `labs`, a copy of which is kept at
// `conformance/fvj1/labs-fixture.json`) records, per case, a value as a
// descriptor (per `value-descriptors.md` beside it) and the exact text it
// encodes to, and a text and the value it decodes to or the fact that it is
// refused. This tool writes:
//
// * `<area>-conversions.txt` (the area being the output directory's name):
//   for each `encode` outcome with a text, a conversion from the value (in the
//   value syntax) to `fvj1`; for each `decode` outcome with a value, a
//   conversion `<-- fvj1` from the text to `compact`.
// * `<area>-rejects.txt`: for each refused `decode`, a reject `<-- fvj1` of
//   the text. The expected error line is left for the usual regeneration from
//   the reference implementation.
//
// Where the fixture notes a divergence of the `labs` implementation from the
// format, the format's outcome is what gets written. A case which has no
// value in this language (a cycle, an unregistered symbol) is skipped and
// listed on stderr, as is a refused decode whose top-level tag names one of
// the `labs` instance types this project treats as an unknown tag (so the
// text is not refused here), and a refusal that depends on validating a
// regular expression pattern, which this project's `regExp` type does not do.
//
// Descriptors are rendered as value-syntax text and then canonicalized by
// running the given `fvi` (`--read=one-value --write-format=compact`), so that
// decode cases compare against exactly the compact form; `fvi` is used only
// for that normalization, never to decode FVJ1.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { argv, exit } from 'node:process';


/** @type {Set<string>} Tags of `labs` instance types; unknown tags here. */
const LABS_INSTANCE_TAGS = new Set(
  ['Link@1', 'Map@1', 'Set@1', 'Error@1', 'Problematic@1']);

/**
 * Renders a JS string as a value-syntax string literal.
 *
 * @param {string} string The string.
 * @returns {string} The literal.
 */
function stringLiteral(string) {
  const parts = ['"'];

  for (let i = 0; i < string.length; i++) {
    const c    = string[i];
    const unit = string.charCodeAt(i);

    if (c === '"') {
      parts.push('\\"');
    } else if (c === '\\') {
      parts.push('\\\\');
    } else if ((unit < 0x20) || (unit === 0x7f)
        || ((unit >= 0xd800) && (unit <= 0xdfff))) {
      parts.push(`\\u{${unit.toString(16)}}`);
    } else {
      parts.push(c);
    }
  }

  parts.push('"');
  return parts.join('');
}

/**
 * Renders a descriptor string (a JSON string or a `utf16` descriptor) as a
 * JS string.
 *
 * @param {*} descriptor The descriptor.
 * @returns {string} The string.
 */
function stringOf(descriptor) {
  if (typeof descriptor === 'string') {
    return descriptor;
  } else if (descriptor && Array.isArray(descriptor.utf16)) {
    return String.fromCharCode(...descriptor.utf16);
  }

  throw new Error(`Not a string descriptor: ${JSON.stringify(descriptor)}`);
}

/**
 * Renders a JS number as a value-syntax float literal.
 *
 * @param {number} value The number.
 * @returns {string} The literal.
 */
function floatLiteral(value) {
  if (Number.isNaN(value)) {
    return 'nan';
  } else if (value === Infinity) {
    return 'infinity';
  } else if (value === -Infinity) {
    return '-infinity';
  } else if (Object.is(value, -0)) {
    return '-0.';
  }

  const text = String(value);
  return /[.e]/.test(text) ? text : `${text}.`;
}

/**
 * Renders bytes given as hex as a value-syntax bytes literal.
 *
 * @param {string} hex The hex.
 * @returns {string} The literal.
 */
function bytesLiteral(hex) {
  return `(: 0x ${hex} :)`;
}

/**
 * Renders a record's entries.
 *
 * @param {Array<Array<*>>} entries Key (string descriptor) and value
 *   descriptor pairs.
 * @returns {string} The literal.
 */
function recordLiteral(entries) {
  const parts = entries.map(
    ([k, v]) => `${stringLiteral(stringOf(k))}: ${valueLiteral(v)}`);

  return `{ ${parts.join(', ')} }`;
}

/**
 * Renders a descriptor as value-syntax text.
 *
 * @param {*} d The descriptor.
 * @returns {string} The text.
 */
function valueLiteral(d) {
  if (d === null) {
    return 'null';
  } else if (typeof d === 'boolean') {
    return String(d);
  } else if (typeof d === 'number') {
    return floatLiteral(d);
  } else if (typeof d === 'string') {
    return stringLiteral(d);
  }

  const [kind] = Object.keys(d);
  const state  = d[kind];

  switch (kind) {
    case 'utf16': {
      return stringLiteral(stringOf(d));
    }

    case 'number': {
      return floatLiteral(Number(state.replace('+', '')));
    }

    case 'undefined': {
      return 'undefined';
    }

    case 'bigint': {
      return state;
    }

    case 'symbol': {
      return `@${stringLiteral(stringOf(state))}`;
    }

    case 'array': {
      const parts = state.map((e) =>
        (e && (typeof e === 'object') && ('hole' in e))
          ? `void * ${e.hole}`
          : valueLiteral(e));
      return `[${parts.join(', ')}]`;
    }

    case 'record': {
      return recordLiteral(state);
    }

    case 'Bytes': {
      return bytesLiteral(state);
    }

    case 'EpochNsec': case 'EpochDay': case 'DurationNsec': case 'DurationDay': {
      const type = kind[0].toLowerCase() + kind.slice(1);
      return `(= ${type}: ${state} =)`;
    }

    case 'Hash': {
      return `(# ${stringLiteral(stringOf(state.tag))}: ${bytesLiteral(state.hash)} #)`;
    }

    case 'KeyPair': {
      return `(= keyPair: { algorithm: ${stringLiteral(stringOf(state.algorithm))}, `
        + `publicKey: ${bytesLiteral(state.publicKey)}, `
        + `privateKey: ${bytesLiteral(state.privateKey)} } =)`;
    }

    case 'RegExp': {
      return `(= regExp: { source: ${stringLiteral(stringOf(state.source))}, `
        + `flags: ${stringLiteral(stringOf(state.flags))}, `
        + `flavor: ${stringLiteral(stringOf(state.flavor))} } =)`;
    }

    case 'Unavailable': {
      const parts = [`reason: ${stringLiteral(stringOf(state.reason))}`];
      if ('errorKind' in state) {
        parts.push(`errorKind: ${stringLiteral(stringOf(state.errorKind))}`);
      }
      if ('errorMessage' in state) {
        parts.push(`errorMessage: ${stringLiteral(stringOf(state.errorMessage))}`);
      }
      return `(= unavailable: { ${parts.join(', ')} } =)`;
    }

    case 'Unknown': {
      return `(: ${instanceTag(state.tag)}: ${valueLiteral(state.state)} :)`;
    }

    case 'Link': {
      return `(: Link@1: ${valueLiteral(state)} :)`;
    }

    case 'Map': {
      const entries = state.map(([k, v]) => `[${valueLiteral(k)}, ${valueLiteral(v)}]`);
      return `(: Map@1: [${entries.join(', ')}] :)`;
    }

    case 'Set': {
      return `(: Set@1: [${state.map(valueLiteral).join(', ')}] :)`;
    }

    case 'Problematic': {
      return `(: Problematic@1: ${recordLiteral([
        ['error', state.error], ['state', state.state], ['tag', state.tag]
      ])} :)`;
    }

    case 'Error': {
      // The wire writes `null` for a name equal to the type.
      const sameName = stringOf(state.name) === stringOf(state.type);
      const name     = sameName ? null : state.name;
      const entries = [['message', state.message], ['name', name], ['type', state.type]];
      if ('stack' in state) {
        entries.push(['stack', state.stack]);
      }
      if ('cause' in state) {
        entries.push(['cause', state.cause]);
      }
      for (const extra of state.extras ?? []) {
        entries.push(extra);
      }
      return `(: Error@1: ${recordLiteral(entries)} :)`;
    }

    case 'cycle': case 'unregisteredSymbol': {
      throw new Skip(`no value in this language (${kind})`);
    }
  }

  throw new Error(`Unknown descriptor kind: ${kind}`);
}

/**
 * Renders a tag for an instance in the value syntax: unquoted if it fits.
 *
 * @param {string} tag The tag.
 * @returns {string} The tag text.
 */
function instanceTag(tag) {
  return /^[A-Za-z][A-Za-z0-9]*(@(0|[1-9][0-9]*))?$/.test(tag)
    ? tag
    : stringLiteral(tag);
}

/** Thrown to skip a case. */
class Skip extends Error {}

/**
 * Canonicalizes value-syntax text to compact form via `fvi`.
 *
 * @param {string} fvi Path to `fvi`.
 * @param {string} text The text.
 * @returns {string} The compact form.
 */
function canonical(fvi, text) {
  const result = spawnSync(
    fvi, ['--read=one-value', '--write-format=compact'],
    { input: `${text}\n`, encoding: 'utf-8' });

  if (result.status !== 0) {
    throw new Error(`fvi rejected a rendered value:\n${text}\n${result.stderr}`);
  }

  return result.stdout.replace(/\n$/, '');
}

/**
 * Gets the top-level tag of an encoded text, if it is a single tagged object.
 *
 * @param {string} text The text, prefix included.
 * @returns {?string} The tag, or `null`.
 */
function topLevelTag(text) {
  const match = /^fvj1:\s*\{\s*"\/([^"]+)"/.exec(text);
  return match ? match[1] : null;
}

function main() {
  let fvi = null;
  const rest = [];

  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--fvi=')) {
      fvi = arg.slice('--fvi='.length);
    } else {
      rest.push(arg);
    }
  }

  const [fixturePath, outDir] = rest;

  if (!(fvi && fixturePath && outDir)) {
    console.error('Usage: node import-fvj1-fixture.js --fvi=<path> <fixture.json> <out-dir>');
    return 2;
  }

  const fixture     = JSON.parse(readFileSync(fixturePath, 'utf-8'));
  const conversions = [];
  const rejects     = [];
  const skipped     = [];

  for (const c of fixture.cases) {
    try {
      if (c.encode && ('text' in c.encode)) {
        conversions.push(
          `${valueLiteral(c.encode.value)}\n--> fvj1\n${c.encode.text}`);
      } else if (c.encode && ('refused' in c.encode)) {
        // Rendering the value says whether this language has it at all; a
        // refusal of a value it does have is not something a case can state.
        valueLiteral(c.encode.value);
        throw new Skip('an encode refusal, which a case cannot state');
      }

      if (c.decode && ('value' in c.decode)) {
        const expected = canonical(fvi, valueLiteral(c.decode.value));
        conversions.push(
          `<-- fvj1\n${c.decode.text}\n--> compact\n${expected}`);
      } else if (c.decode && ('refused' in c.decode)) {
        const tag = topLevelTag(c.decode.text);
        if (tag && LABS_INSTANCE_TAGS.has(tag)) {
          throw new Skip(`refused in labs for \`${tag}\`, an unknown tag here`);
        } else if (/regular expression that does not construct/.test(c.name)) {
          throw new Skip('pattern validation, which regExp does not do');
        }
        rejects.push(`<-- fvj1\n${c.decode.text}`);
      }
    } catch (e) {
      if (e instanceof Skip) {
        skipped.push(`${c.name}: ${e.message}`);
      } else {
        throw e;
      }
    }
  }

  const area = basename(outDir);

  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, `${area}-conversions.txt`), `${conversions.join('\n\n')}\n`);
  writeFileSync(join(outDir, `${area}-rejects.txt`), `${rejects.join('\n\n')}\n`);

  console.log(`Wrote ${conversions.length} conversions and ${rejects.length} rejects.`);
  for (const s of skipped) {
    console.error(`skipped: ${s}`);
  }

  return 0;
}

exit(main());
