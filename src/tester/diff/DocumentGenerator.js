import { DocumentMaker, documents, valueFrom } from '../bench/documents.js';
import { BaseGenerator } from './BaseGenerator.js';

/** @typedef {import('./CorpusItem.js').CorpusItem} CorpusItem */
/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of documents of the shapes the benchmarks time (see
 * `../bench/documents.js`): the six bench documents themselves, and smaller
 * ones of each shape made from the seed. Each is written as FVAL1 by the
 * library given to the generator (a stream document as one value per line),
 * and each that JSON can carry is also written as JSON; without a library,
 * only the JSON forms are made.
 */
export class DocumentGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('documents',
      'the bench documents, and smaller ones of each of their shapes');
    Object.freeze(this);
  }

  /** @override */
  _impl_fixed(library) {
    return documents().flatMap(
      ({ stream, json, value }) => this.#itemsOf(value, stream, json, library));
  }

  /**
   * Makes one document of a random shape and size, as FVAL1 if there is a
   * library, and as JSON otherwise (the one shape JSON cannot carry is then
   * not chosen).
   *
   * @override
   */
  _impl_seeded(random, library) {
    const maker  = new DocumentMaker(random.seed());
    const shapes = [
      () => [maker.recordsOf(random.inRange(1, 20)), false, true],
      () => [Array.from({ length: random.inRange(1, 50) },
        () => maker.floatOf()), false, true],
      () => [[maker.proseOf(random.inRange(1, 300))], false, true],
      () => [maker.smallValuesOf(random.inRange(1, 20)), true, true],
      () => [maker.tagRecordsOf(random.inRange(1, 20)), false, true],
      () => [maker.binaryRecordsOf(random.inRange(1, 5)), false, false]
    ];
    const [value, stream, json] =
      random.pick((library === null) ? shapes.slice(0, -1) : shapes)();

    return this.#itemsOf(value, stream, json, library)[0];
  }

  /**
   * Makes the items of one document: its FVAL1 form if there is a library,
   * and its JSON form if JSON can carry it.
   *
   * @param {*} value The document, as plain JS data.
   * @param {boolean} stream Whether it is a stream, its elements written one
   *   per line.
   * @param {boolean} json Whether JSON can carry it.
   * @param {?object} library The library, or `null`.
   * @returns {Array<CorpusItem>} The items.
   */
  #itemsOf(value, stream, json, library) {
    const parts  = stream ? value : [value];
    const result = [];

    if (library !== null) {
      const text = parts.map((part) => library.Fval1Stringifier.stringify(
        valueFrom(library, part), 'compact'));
      result.push(this._prot_item('any', `${text.join('\n')}\n`));
    }

    if (json) {
      // This is JSON proper, the format of the text being made.
      const text = parts.map((part) => JSON.stringify(part));
      result.push(this._prot_item('any', `${text.join('\n')}\n`, 'json'));
    }

    return result;
  }
}
