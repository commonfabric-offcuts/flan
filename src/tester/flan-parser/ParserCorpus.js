import { Corpus } from '../diff/Corpus.js';
import { CorpusItem } from '../diff/CorpusItem.js';
import { GeneratorRandom } from '../diff/GeneratorRandom.js';
import { Generators } from '../diff/Generators.js';
import { ProjectText } from '../diff/ProjectText.js';
import { SuiteCorpus } from '../diff/SuiteCorpus.js';
import { TextChanger } from '../diff/TextChanger.js';
import { ParserTask } from './ParserTask.js';

/** @typedef {import('../conformance/CaseFile.js').CaseFile} CaseFile */

/**
 * The texts to compare the parser in Flan with the built-in one on: those of
 * the repository, and ones made from a seed. Runtime-neutral.
 */
export class ParserCorpus {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {number} The most bytes which a made text may have. The parser in
   * Flan takes a second or so for every 50,000, and a longer text has only more
   * of the same in it.
   */
  static #MAX_MADE_SIZE = 20000;

  /**
   * @type {number} How many changed programs there are for each item which a
   * generator makes from the seed. It is the changed programs which find the
   * most, as most of them do not parse.
   */
  static #CHANGED_PER_ITEM = 10;

  /** @type {TextDecoder} Decoder of the texts. */
  static #DECODER = new TextDecoder();

  /** @type {TextEncoder} Encoder of the texts. */
  static #ENCODER = new TextEncoder();

  /**
   * Gets the repository's texts: its `.flan` files, and the programs of the
   * conformance suite, those of its command lines among them, which are not all
   * well-formed.
   *
   * @param {ReadonlyArray<CorpusItem>} files The files outside the suite.
   * @param {ReadonlyArray<CaseFile>} caseFiles The suite's case files.
   * @returns {Array<CorpusItem>} The texts, with no two the same.
   */
  static ofRepository(files, caseFiles) {
    const corpus = new Corpus();

    for (const item of [...files, ...SuiteCorpus.programsOf(caseFiles)]) {
      corpus.add('repository', item);
    }

    return corpus.items;
  }

  /**
   * Makes texts from a seed: those of every generator of the diff tool which
   * are Flan, as the text of a value in FVAL1 is too; and programs of the
   * repository, each with a token or two changed.
   *
   * @param {ReadonlyArray<CorpusItem>} repository The repository's texts.
   * @param {number} seed The seed.
   * @param {number} count How many texts each generator makes from the seed.
   * @returns {Array<CorpusItem>} The texts, with no two the same.
   */
  static made(repository, seed, count) {
    const corpus = new Corpus();
    const add    = (item) => {
      if (item.bytes.length <= ParserCorpus.#MAX_MADE_SIZE) {
        corpus.add('made', item);
      }
    };

    for (const generator of Generators.ALL) {
      generator.items(seed, count).flatMap(ParserCorpus.#programsOf)
        .forEach(add);
    }

    const random = new GeneratorRandom(seed, 'changed-programs');
    const bases  = repository
      .filter((item) => item.bytes.length <= ParserCorpus.#MAX_MADE_SIZE);

    for (let i = 0; i < (count * ParserCorpus.#CHANGED_PER_ITEM); i++) {
      const base = random.pick(bases);
      const text = TextChanger.changed(random,
        ParserCorpus.#DECODER.decode(base.bytes));

      add(new CorpusItem(`${base.source}, changed`, CorpusItem.PROGRAM_FORMAT,
        ParserCorpus.#ENCODER.encode(text)));
    }

    return corpus.items;
  }

  /**
   * Makes the tasks which compare the parsers on texts in every form.
   *
   * @param {ReadonlyArray<CorpusItem>} items The texts.
   * @returns {Array<ParserTask>} The tasks.
   */
  static tasksInEveryForm(items) {
    return items.flatMap((item) =>
      ParserTask.FORMS.map((form) => new ParserTask(item, form)));
  }

  /**
   * Makes the tasks which compare the parsers on texts, each in one form, which
   * the forms take turns to be.
   *
   * @param {ReadonlyArray<CorpusItem>} items The texts.
   * @returns {Array<ParserTask>} The tasks.
   */
  static tasksByTurns(items) {
    return items.map((item, i) =>
      new ParserTask(item, ParserTask.FORMS[i % ParserTask.FORMS.length]));
  }

  /**
   * Gets the Flan in a generated item.
   *
   * @param {CorpusItem} item The item.
   * @returns {Array<CorpusItem>} The item itself, or the files of one which is
   *   a whole project; or none, if it is of a format which is not Flan.
   */
  static #programsOf(item) {
    switch (item.format) {
      case CorpusItem.PROGRAM_FORMAT:
      case 'fval1': {
        return [item];
      }

      case CorpusItem.PROJECT_FORMAT: {
        const files =
          ProjectText.filesOf(ParserCorpus.#DECODER.decode(item.bytes));

        return [...files].filter(([path]) => path.endsWith('.flan'))
          .map(([path, text]) => new CorpusItem(`${item.source}: ${path}`,
            CorpusItem.PROGRAM_FORMAT, ParserCorpus.#ENCODER.encode(text)));
      }

      default: {
        return [];
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
