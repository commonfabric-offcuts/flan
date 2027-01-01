import { Fval1Parser } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricBlob, FabricIota, FabricObject, FabricRecord,
  FabricString, FabricSymbol, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import {
  FabricFileSystem, FabricInputStream, FabricOutputStream
} from '@this/std-core';
import { Utf8 } from '@this/util';
import { hostError } from 'flan-tester/unit/hostError.js';

/**
 * Makes a file opener over an in-memory set of files, by path, each a
 * string of its contents, which records its opens and closes, and what it is
 * asked the kind of. A path not there cannot be opened to read (`ENOENT`), and
 * `.`, the one directory, cannot be opened to write (`EISDIR`).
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
    },
    kindOf: (path) => {
      log.push(`kind ${path}`);

      if (path === '.') {
        return 'directory';
      }

      return all.has(path) ? 'file' : null;
    },
    subDirectory: (path, followLinks) => {
      log.push(`directory ${path}${followLinks ? ' followLinks' : ''}`);

      if (path !== '.') {
        throw failure('ENOTDIR');
      }

      return openerOver(files).opener;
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
    expect(FabricFileSystem.CLASS.iota.sequence).toBeLessThan(0n);
  });

  test('checks its opener', () => {
    const iota = new FabricIota(-14n, 'fileSystem');

    // @ts-expect-error: no opener, on purpose
    expect(() => new FabricFileSystem(iota, new IotaFactory(), null))
      .toThrow(FlanArgError);
    expect(() => new FabricFileSystem(iota, new IotaFactory(),
      /** @type {*} */ ({
        openSource: () => null, kindOf: () => null, subDirectory: () => null
      })))
      .toThrow(FlanArgError);
    expect(() => new FabricFileSystem(iota, new IotaFactory(),
      /** @type {*} */ ({
        openSource: () => null, openOutput: () => null,
        subDirectory: () => null
      })))
      .toThrow(FlanArgError);
    expect(() => new FabricFileSystem(iota, new IotaFactory(),
      /** @type {*} */ ({
        openSource: () => null, openOutput: () => null, kindOf: () => null
      })))
      .toThrow(FlanArgError);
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

    fs._model_openWrite(new FabricString('c.txt'),
      new Map([['append', valueOf('true')]]))
      ._model_printStr(new FabricString('new\n'));
    expect(files.get('c.txt')).toBe('old\nnew\n');

    fs._model_openWrite(new FabricString('c.txt'),
      new Map([['append', valueOf('false')]]))
      ._model_printStr(new FabricString('x'));
    expect(files.get('c.txt')).toBe('x');
  });

  test('a path which is not a string is an argument error', () => {
    const { fs } = fileSystemOver();

    expect(() => fs._model_openRead(valueOf('@a')))
      .toThrow(new FlanRuntimeError(
        'Argument 1 of `.openRead()` must be a `String`; got a value of'
        + ' class `Symbol`.'));
    expect(() => fs._model_openWrite(valueOf('1')))
      .toThrow(new FlanRuntimeError(
        'Argument 1 of `.openWrite()` must be a `String`; got a value of'
        + ' class `Int`.'));
  });

  test('`openWrite()`\'s keyword argument `append` is checked', () => {
    const { fs } = fileSystemOver();
    const path   = new FabricString('d.txt');

    expect(() => fs._model_openWrite(path, new Map([['append', valueOf('1')]])))
      .toThrow(new FlanRuntimeError(
        'Keyword argument `append` must be a `Boolean`; got a value of'
        + ' class `Int`.'));
    expect(BaseFabricValue.keywordArgsOf(
      /** @type {*} */ (fs)._model_openWrite)).toStrictEqual(['append']);
  });

  test('a file which cannot be opened is a runtime error with the host\'s code', () => {
    const { fs } = fileSystemOver();

    expect(() => fs._model_openRead(new FabricString('nope')))
      .toThrow(new FlanRuntimeError('Cannot open file: ENOENT.'));
    expect(() => fs._model_openWrite(new FabricString('.')))
      .toThrow(new FlanRuntimeError('Cannot open file: EISDIR.'));
  });

  test('a path with an unpaired surrogate throws, without a call of the opener', () => {
    const fs = new FabricFileSystem(
      new FabricIota(-14n, 'fileSystem'), new IotaFactory(), {
        openSource: (path) => { throw new Error(`Asked to open: ${path}`); },
        openOutput: (path) => { throw new Error(`Asked to open: ${path}`); },
        kindOf:     (path) => { throw new Error(`Asked about: ${path}`); },
        subDirectory: (path) => { throw new Error(`Asked for: ${path}`); }
      });
    const expected = new FlanRuntimeError('Cannot open file: EILSEQ.');

    for (const text of ['\ud83d', 'a\ude00b', '\ude00\ud83d', 'x/\ud83d/y']) {
      const path = new FabricString(text);

      expect(() => fs._model_openRead(path)).toThrow(expected);
      expect(() => fs._model_openWrite(path)).toThrow(expected);
      expect(() => fs._model_stat(path))
        .toThrow(new FlanRuntimeError('Cannot get file status: EILSEQ.'));
      expect(() => fs._model_subDirectory(path))
        .toThrow(new FlanRuntimeError('Cannot get file status: EILSEQ.'));
    }
  });

  test('a path with a NUL throws, without a call of the opener', () => {
    const fs = new FabricFileSystem(
      new FabricIota(-14n, 'fileSystem'), new IotaFactory(), {
        openSource: (path) => { throw new Error(`Asked to open: ${path}`); },
        openOutput: (path) => { throw new Error(`Asked to open: ${path}`); },
        kindOf:     (path) => { throw new Error(`Asked about: ${path}`); },
        subDirectory: (path) => { throw new Error(`Asked for: ${path}`); }
      });

    for (const files of [fs, fs._model_readOnly()]) {
      for (const text of ['\0', 'a\0b', 'a\0', 'x/\0/y']) {
        const path = new FabricString(text);

        expect(() => files._model_openRead(path))
          .toThrow(new FlanRuntimeError('Cannot open file: EINVAL.'));
        expect(() => files._model_openWrite(path))
          .toThrow(new FlanRuntimeError('Cannot open file: EINVAL.'));
        expect(() => files._model_stat(path))
          .toThrow(new FlanRuntimeError('Cannot get file status: EINVAL.'));
        expect(() => files._model_subDirectory(path))
          .toThrow(new FlanRuntimeError('Cannot get file status: EINVAL.'));
      }

      // An unpaired surrogate comes first, wherever it is.
      expect(() => files._model_openWrite(new FabricString('a\0\ud83d')))
        .toThrow(new FlanRuntimeError('Cannot open file: EILSEQ.'));
    }
  });

  test('an empty path leads to nothing, without a call of the opener', () => {
    const fs   = new FabricFileSystem(
      new FabricIota(-14n, 'fileSystem'), new IotaFactory(), {
        openSource: () => { throw new Error('Asked to open'); },
        openOutput: () => { throw new Error('Asked to open'); },
        kindOf:     () => { throw new Error('Asked about'); },
        subDirectory: () => { throw new Error('Asked for'); }
      });
    const path = new FabricString('');

    for (const files of [fs, fs._model_readOnly()]) {
      expect(() => files._model_openRead(path))
        .toThrow(new FlanRuntimeError('Cannot open file: ENOENT.'));
      expect(() => files._model_openWrite(path))
        .toThrow(new FlanRuntimeError('Cannot open file: ENOENT.'));
      expect(files._model_stat(path)).toBeNull();
      expect(() => files._model_subDirectory(path))
        .toThrow(new FlanRuntimeError('Cannot get file status: ENOENT.'));
    }
  });

  test('a failure of the engine in the opener goes as it is', () => {
    const thrown = new RangeError('Maximum call stack size exceeded');
    const fs     = new FabricFileSystem(
      new FabricIota(-14n, 'fileSystem'), new IotaFactory(), {
        openSource: () => { throw thrown; },
        openOutput: () => { throw thrown; },
        kindOf:     () => { throw thrown; },
        subDirectory: () => { throw thrown; }
      });

    expect(() => fs._model_openRead(new FabricString('x'))).toThrow(thrown);
    expect(() => fs._model_openWrite(new FabricString('x'))).toThrow(thrown);
    expect(() => fs._model_stat(new FabricString('x'))).toThrow(thrown);
    expect(() => fs._model_subDirectory(new FabricString('x')))
      .toThrow(thrown);
  });

  test('an opener\'s failure without a code is reported without one; its `FlanError` goes as it is, or gets the path', () => {
    const iota    = new FabricIota(-14n, 'fileSystem');
    const plain   = new FabricFileSystem(iota, new IotaFactory(), {
      openSource: () => { throw new Error('nope'); },
      openOutput: () => { throw new Error('nope'); },
      kindOf:     () => { throw new Error('nope'); },
      subDirectory: () => { throw new Error('nope'); }
    });
    const thrown  = FlanRuntimeError.ioFailed('open', 'EACCES');
    const passing = new FabricFileSystem(iota, new IotaFactory(), {
      openSource: () => { throw thrown; },
      openOutput: () => { throw thrown; },
      kindOf:     () => { throw thrown; },
      subDirectory: () => { throw thrown; }
    });

    expect(() => plain._model_openRead(new FabricString('x')))
      .toThrow(new FlanRuntimeError('Cannot open file.'));
    expect(() => plain._model_stat(new FabricString('x')))
      .toThrow(new FlanRuntimeError('Cannot get file status.'));
    expect(() => plain._model_subDirectory(new FabricString('x')))
      .toThrow(new FlanRuntimeError('Cannot get file status.'));
    expect(() => passing._model_stat(new FabricString('x'))).toThrow(thrown);

    for (const method of ['openRead', 'openWrite']) {
      let error = null;

      try {
        passing[`_model_${method}`](new FabricString('x'));
      } catch (e) {
        error = /** @type {*} */ (e);
      }

      expect(error.problem.facts).toStrictEqual({
        operation: 'open', code: 'EACCES', path: 'x', objectName: null
      });
    }
  });

  test('a write which fails is a runtime error naming the file, with the host\'s code', () => {
    const iota   = new FabricIota(-14n, 'fileSystem');
    const failed = () => { throw hostError('ENOSPC'); };
    const fs     = new FabricFileSystem(iota, new IotaFactory(), {
      openSource: failed,
      openOutput: () => ({
        write: failed, writeBytes: failed, close: () => null
      }),
      kindOf: failed,
      subDirectory: failed
    });
    const stream = fs._model_openWrite(new FabricString('full.txt'));
    const error  = new FlanRuntimeError('Cannot write to `full.txt`: ENOSPC.');

    expect(() => stream._model_printStr(new FabricString('x')))
      .toThrow(error);
    expect(() => stream._model_writeBytes(new FabricBlob(Utf8.encode('x'))))
      .toThrow(error);
  });

  test('a failure of the engine, or a `FlanError`, in writing goes as it is', () => {
    const iota = new FabricIota(-14n, 'fileSystem');

    for (const thrown of [
      new RangeError('Maximum call stack size exceeded'),
      FlanRuntimeError.streamClosed('x', false)
    ]) {
      const fs     = new FabricFileSystem(iota, new IotaFactory(), {
        openSource: () => { throw thrown; },
        openOutput: () => ({
          write: () => { throw thrown; }, close: () => null
        }),
        kindOf: () => { throw thrown; },
        subDirectory: () => { throw thrown; }
      });
      const stream = fs._model_openWrite(new FabricString('x'));

      expect(() => stream._model_printStr(new FabricString('x')))
        .toThrow(thrown);
    }
  });

  describe('`stat()`', () => {
    test('gives a new record of the kind of what is there, opening nothing', () => {
      const { fs, log } = fileSystemOver({ 'a.txt': 'hey' });
      const file        = fs._model_stat(new FabricString('a.txt'));

      expect(file).toBeInstanceOf(FabricRecord);
      expect(file?.equals(valueOf('{ type: @file }'))).toBe(true);
      expect(fs._model_stat(new FabricString('.'))
        ?.equals(valueOf('{ type: @directory }'))).toBe(true);
      expect(log).toStrictEqual(['kind a.txt', 'kind .']);
      expect(fs.openedCount).toBe(0);
    });

    test.each([['file'], ['directory'], ['other']])('has the kind `%s` as a symbol', (kind) => {
      const fs = new FabricFileSystem(
        new FabricIota(-14n, 'fileSystem'), new IotaFactory(), {
          openSource: () => { throw new Error('unused'); },
          openOutput: () => { throw new Error('unused'); },
          kindOf:     () => /** @type {*} */ (kind),
          subDirectory: () => { throw new Error('unused'); }
        });

      expect(fs._model_stat(new FabricString('x'))?.equals(
        new FabricRecord([['type', new FabricSymbol(kind)]]))).toBe(true);
    });

    test('is `null` for nothing', () => {
      const { fs } = fileSystemOver();

      expect(fs._model_stat(new FabricString('nope'))).toBeNull();
      expect(fs._model_stat(new FabricString(''))).toBeNull();
    });

    test('takes only a string', () => {
      const { fs } = fileSystemOver();

      expect(() => fs._model_stat(valueOf('@a')))
        .toThrow(new FlanRuntimeError(
          'Argument 1 of `.stat()` must be a `String`; got a value of class'
          + ' `Symbol`.'));
    });

    test('is an error with the host\'s code where the host can\'t tell', () => {
      const fs = new FabricFileSystem(
        new FabricIota(-14n, 'fileSystem'), new IotaFactory(), {
          openSource: () => { throw new Error('unused'); },
          openOutput: () => { throw new Error('unused'); },
          kindOf:     () => {
            throw Object.assign(new Error('nope'), { code: 'EACCES' });
          },
          subDirectory: () => { throw new Error('unused'); }
        });

      expect(() => fs._model_stat(new FabricString('x')))
        .toThrow(new FlanRuntimeError('Cannot get file status: EACCES.'));
    });
  });

  describe('a file system made from another', () => {
    /**
     * Makes a file system over an opener whose every function throws, but for
     * `subDirectory()`, which gives a working one.
     *
     * @returns {{ fs: FabricFileSystem, log: Array<string> }} The file system,
     *   and the record of the working opener.
     */
    const unusableOver = () => {
      const { opener, log } = openerOver({ 'a.txt': 'hey' });
      const unusable        = () => { throw new Error('The full opener!'); };

      return {
        log,
        fs: new FabricFileSystem(
          new FabricIota(-14n, 'fileSystem'), new IotaFactory(),
          /** @type {*} */ ({
            kindOf:       unusable,
            openOutput:   unusable,
            openSource:   unusable,
            subDirectory: () => opener
          }))
      };
    };

    /**
     * A use of each method which a `FileSystem` has, with what it gives in one
     * which is limited to a directory. A new method has to be added here.
     *
     * @type {Record<string, (fs: *) => void>}
     */
    const USES = {
      _model_openRead: (fs) => {
        expect(fs._model_openRead(new FabricString('a.txt')))
          .toBeInstanceOf(FabricInputStream);
      },
      _model_openWrite: (fs) => {
        expect(fs._model_openWrite(new FabricString('b.txt')))
          .toBeInstanceOf(FabricOutputStream);
      },
      _model_readOnly: (fs) => {
        USES._model_openRead(fs._model_readOnly());
      },
      _model_stat: (fs) => {
        expect(fs._model_stat(new FabricString('a.txt')))
          .toBeInstanceOf(FabricRecord);
      },
      _model_subDirectory: (fs) => {
        expect(fs._model_subDirectory(new FabricString('.')))
          .toBeInstanceOf(FabricFileSystem);
      }
    };

    test('has every method use the opener of its own', () => {
      const names = Object.getOwnPropertyNames(FabricFileSystem.prototype)
        .filter((name) => name.startsWith('_model_'));

      expect(names.sort()).toStrictEqual(Object.keys(USES).sort());

      for (const use of Object.values(USES)) {
        const { fs, log } = unusableOver();

        use(fs._model_subDirectory(new FabricString('x')));
        expect(log.length).not.toBe(0);
      }
    });

    test('has the next `iota`, and the name and class of the other', () => {
      const { fs, factory } = fileSystemOver();

      factory.makeIota();

      const one = fs._model_subDirectory(new FabricString('.'));
      const two = one._model_readOnly();

      expect(one.iota.sequence).toBe(1n);
      expect(two.iota.sequence).toBe(2n);
      expect(two.name).toBe('fileSystem');
      expect(two['_model_get class']()).toBe(FabricFileSystem.CLASS);
      expect(new Set([fs.opener, one.opener, two.opener]).size).toBe(3);
      expect(fs._model_readOnly().opener).not.toBe(fs._model_readOnly().opener);
    });

    test('has the opener limited to a directory, with links followed or not', () => {
      const { fs, log } = fileSystemOver();
      const path        = new FabricString('.');

      fs._model_subDirectory(path);
      fs._model_subDirectory(path, new Map([['followLinks', valueOf('false')]]));
      fs._model_subDirectory(path, new Map([['followLinks', valueOf('true')]]));
      expect(log).toStrictEqual(
        ['directory .', 'directory .', 'directory . followLinks']);
      expect(() => fs._model_subDirectory(new FabricString('x')))
        .toThrow(new FlanRuntimeError('Cannot get file status: ENOTDIR.'));
    });

    test('checks the arguments of `subDirectory()`', () => {
      const { fs } = fileSystemOver();

      expect(() => fs._model_subDirectory(valueOf('@a')))
        .toThrow(new FlanRuntimeError(
          'Argument 1 of `.subDirectory()` must be a `String`; got a value of'
          + ' class `Symbol`.'));
      expect(() => fs._model_subDirectory(new FabricString('.'),
        new Map([['followLinks', valueOf('1')]])))
        .toThrow(new FlanRuntimeError(
          'Keyword argument `followLinks` must be a `Boolean`; got a value of'
          + ' class `Int`.'));
      expect(BaseFabricValue.keywordArgsOf(
        /** @type {*} */ (fs)._model_subDirectory))
        .toStrictEqual(['followLinks']);
    });

    test('by `readOnly()` opens nothing to write, and asks nothing of the opener for that', () => {
      const { fs, log } = fileSystemOver({ 'a.txt': 'hey' });
      const expected    = new FlanRuntimeError('Cannot open file: EROFS.');
      const readOnly    = fs._model_readOnly();

      for (const path of ['a.txt', 'b.txt', '.', 'x/y']) {
        expect(() => readOnly._model_openWrite(new FabricString(path)))
          .toThrow(expected);
      }

      expect(log).toStrictEqual([]);
      readOnly._model_openRead(new FabricString('a.txt'));
      readOnly._model_stat(new FabricString('a.txt'));
      expect(log).toStrictEqual(['read a.txt', 'kind a.txt']);

      const both = [
        readOnly._model_subDirectory(new FabricString('.')),
        fs._model_subDirectory(new FabricString('.'))._model_readOnly(),
        readOnly._model_readOnly()
      ];

      for (const one of both) {
        expect(() => one._model_openWrite(new FabricString('a.txt')))
          .toThrow(expected);
      }
    });

    test('has its streams closed with those of the other, and dropped by `closeSince()`', () => {
      const { fs }  = fileSystemOver({ 'a.txt': 'hey' });
      const limited = fs._model_subDirectory(new FabricString('.'));
      const path    = new FabricString('a.txt');
      const first   = limited._model_openRead(path);
      const count   = fs.openedCount;
      const second  = limited._model_readOnly()._model_openRead(path);

      expect(count).toBe(1);
      fs.closeSince(count);
      expect([first.closed, second.closed]).toStrictEqual([false, true]);
      fs.closeAll();
      expect(first.closed).toBe(true);

      const third = limited._model_openRead(path);

      fs.closeAll();
      expect(third.closed).toBe(true);
    });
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
