import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricBlob, FabricIota, FabricObject, FabricString, IotaFactory
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import {
  FabricFileSystem, FabricInputStream, FabricOutputStream
} from '@this/std-core';
import { Utf8 } from '@this/util';

/**
 * Makes a file opener over an in-memory set of files, by path, each a
 * string of its contents, which records the opens and closes asked of it.
 * A path not there cannot be opened to read (`ENOENT`), and `.` cannot be
 * opened to write (`EISDIR`).
 *
 * @param {object} [files] The files, by path.
 * @returns {{ opener: object, files: Map<string, string>,
 *   log: Array<string> }} The opener, the files, and the record.
 */
const openerOver = (files = {}) => {
  const all = new Map(Object.entries(files));
  const log = [];

  const failure = (code) =>
    Object.assign(new Error(`Cannot open file: ${code}.`), { code });

  const opener = {
    openSource: (path) => {
      if (!all.has(path)) {
        throw failure('ENOENT');
      }

      const bytes = Utf8.encode(/** @type {string} */ (all.get(path)));
      let   at    = 0;

      log.push(`read ${path}`);

      return {
        read: (buffer) => {
          const count = Math.min(buffer.length, bytes.length - at);

          buffer.set(bytes.subarray(at, at + count));
          at += count;

          return count;
        },
        close: () => log.push(`close read ${path}`)
      };
    },
    openOutput: (path, append) => {
      if (path === '.') {
        throw failure('EISDIR');
      }

      log.push(`write ${path}${append ? ' append' : ''}`);

      if (!append || !all.has(path)) {
        all.set(path, '');
      }

      return {
        write:      (text) => all.set(path, all.get(path) + text),
        writeBytes: (bytes) =>
          all.set(path, all.get(path) + Utf8.decode(bytes)),
        close:      () => log.push(`close write ${path}`)
      };
    }
  };

  return { opener, files: all, log };
};

/**
 * Makes a file system over the given files.
 *
 * @param {object} [files] The files, by path.
 * @returns {{ fs: FabricFileSystem, files: Map<string, string>,
 *   log: Array<string>, factory: IotaFactory }} The file system, its files,
 *   the record of its opener, and its vat's `iota` maker.
 */
const fileSystemOver = (files = {}) => {
  const { opener, files: all, log } = openerOver(files);
  const factory = new IotaFactory();
  const fs      =
    new FabricFileSystem(new FabricIota(-14n, 'fileSystem'), factory, opener);

  return { fs, files: all, log, factory };
};

/**
 * Parses an FVAL1 value.
 *
 * @param {string} text The text.
 * @returns {*} The value.
 */
const valueOf = (text) => Fval1Parser.parseOne(text);

describe('FabricFileSystem', () => {
  test('is an object of the class `FileSystem`', () => {
    const { fs } = fileSystemOver();

    expect(fs).toBeInstanceOf(FabricObject);
    expect(fs.typeName).toBe('object');
    expect(fs.name).toBe('fileSystem');
    expect(FabricFileSystem.CLASS_NAME).toBe('FileSystem');
    expect(fs['_model_get class']()).toBe(FabricFileSystem.CLASS);
    expect(FabricFileSystem.CLASS.iota.sequence).toBe(-13n);
  });

  test('checks its opener', () => {
    const iota = new FabricIota(-14n, 'fileSystem');

    // @ts-expect-error: no opener, on purpose
    expect(() => new FabricFileSystem(iota, new IotaFactory(), null))
      .toThrow(FabrivalArgumentError);
    expect(() => new FabricFileSystem(iota, new IotaFactory(),
      // @ts-expect-error: an opener without `openOutput`, on purpose
      { openSource: () => null }))
      .toThrow(FabrivalArgumentError);
  });

  test('`openRead()` opens an input stream over the file, named by its path, with the next `iota`', () => {
    const { fs, factory } = fileSystemOver({ 'a.txt': 'hey' });

    factory.makeIota();

    const stream = fs._model_openRead(new FabricString('a.txt'));

    expect(stream).toBeInstanceOf(FabricInputStream);
    expect(stream.name).toBe('a.txt');
    expect(stream.iota.sequence).toBe(1n);
    expect(stream._model_readAll().equals(
      new FabricBlob(Utf8.encode('hey')))).toBe(true);
  });

  test('`openWrite()` opens an output stream to the file, emptying it first', () => {
    const { fs, files, log } = fileSystemOver({ 'b.txt': 'old' });
    const stream = fs._model_openWrite(new FabricString('b.txt'));

    expect(stream).toBeInstanceOf(FabricOutputStream);
    expect(stream.name).toBe('b.txt');

    stream._model_printStr(new FabricString('one\n'));
    stream._model_writeBytes(new FabricBlob(Utf8.encode('AB')));
    stream._model_close();

    expect(files.get('b.txt')).toBe('one\nAB');
    expect(log).toStrictEqual(['write b.txt', 'close write b.txt']);
  });

  test('`openWrite()` with `append: true` adds to the file\'s end; `false` empties it', () => {
    const { fs, files } = fileSystemOver({ 'c.txt': 'old\n' });

    fs._model_openWrite(new FabricString('c.txt'), valueOf('{ append: true }'))
      ._model_printStr(new FabricString('new\n'));
    expect(files.get('c.txt')).toBe('old\nnew\n');

    fs._model_openWrite(new FabricString('c.txt'), valueOf('{ append: false }'))
      ._model_printStr(new FabricString('x'));
    expect(files.get('c.txt')).toBe('x');
  });

  test('a path which is not a string is an argument error', () => {
    const { fs } = fileSystemOver();

    expect(() => fs._model_openRead(valueOf('@a')))
      .toThrow(new FabrivalRuntimeError(
        'Argument 1 of `.openRead()` must be a value of type `string`;'
        + ' got `symbol`.'));
    expect(() => fs._model_openWrite(valueOf('1')))
      .toThrow(new FabrivalRuntimeError(
        'Argument 1 of `.openWrite()` must be a value of type `string`;'
        + ' got `int`.'));
  });

  test('`openWrite()`\'s options are checked', () => {
    const { fs } = fileSystemOver();
    const path   = new FabricString('d.txt');

    expect(() => fs._model_openWrite(path, valueOf('[]')))
      .toThrow(new FabrivalRuntimeError(
        'Argument 2 of `.openWrite()` must be a value of type `record`;'
        + ' got `array`.'));
    expect(() => fs._model_openWrite(path, valueOf('{ append: 1 }')))
      .toThrow(new FabrivalRuntimeError(
        'Write option `append` must be a value of type `boolean`; got `int`.'));
    expect(() => fs._model_openWrite(path, valueOf('{ q: true }')))
      .toThrow(new FabrivalRuntimeError('Unknown write option: `q`.'));
  });

  test('a file which cannot be opened is a runtime error with the host\'s code', () => {
    const { fs } = fileSystemOver();

    expect(() => fs._model_openRead(new FabricString('nope')))
      .toThrow(new FabrivalRuntimeError('Cannot open file: ENOENT.'));
    expect(() => fs._model_openWrite(new FabricString('.')))
      .toThrow(new FabrivalRuntimeError('Cannot open file: EISDIR.'));
  });

  test('an opener\'s failure without a code is `Cannot open file.`; its `FabrivalError` goes as it is', () => {
    const iota    = new FabricIota(-14n, 'fileSystem');
    const plain   = new FabricFileSystem(iota, new IotaFactory(), {
      openSource: () => { throw new Error('nope'); },
      openOutput: () => { throw new Error('nope'); }
    });
    const thrown  = FabrivalRuntimeError.cannotOpenFile('EACCES');
    const passing = new FabricFileSystem(iota, new IotaFactory(), {
      openSource: () => { throw thrown; },
      openOutput: () => { throw thrown; }
    });

    expect(() => plain._model_openRead(new FabricString('x')))
      .toThrow(new FabrivalRuntimeError('Cannot open file.'));
    expect(() => passing._model_openWrite(new FabricString('x')))
      .toThrow(thrown);
  });

  test('`closeAll()` closes the streams still open, each once', () => {
    const { fs, log } = fileSystemOver({ 'e.txt': 'e' });
    const reading     = fs._model_openRead(new FabricString('e.txt'));
    const writing     = fs._model_openWrite(new FabricString('f.txt'));

    writing._model_close();
    fs.closeAll();
    fs.closeAll();

    expect(reading.closed).toBe(true);
    expect(writing.closed).toBe(true);
    expect(log).toStrictEqual([
      'read e.txt', 'write f.txt', 'close write f.txt', 'close read e.txt'
    ]);
  });
});
