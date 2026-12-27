import { TestScreen } from './TestScreen.js';

import { EntryEditor } from '#x/EntryEditor';
import { KeyReader } from '#x/KeyReader';

/** An editor on a screen, with a keyboard. */
class Bench {
  /** @type {EntryEditor} The editor. */
  editor;

  /** @type {KeyReader} The keyboard. */
  keys = new KeyReader();

  /** @type {TestScreen} The screen. */
  screen;

  /** @type {Array<string>} The entries sent. */
  sent = [];

  /**
   * Constructs an instance, with the first prompt drawn.
   *
   * @param {number} [columns] The number of columns.
   * @param {number} [rows] The number of rows.
   */
  constructor(columns = 20, rows = 8) {
    this.screen = new TestScreen(columns, rows);
    this.editor = new EntryEditor(
      (text) => this.screen.write(text), () => this.screen.size);
    this.editor.draw();
  }

  /** @returns {string} What the screen shows. */
  get shown() {
    return this.screen.shown;
  }

  /**
   * Types, drawing the entry after each chunk, and starting a new one at Enter.
   *
   * @param {Array<string>} chunks What to type.
   * @returns {Bench} `this`.
   */
  type(...chunks) {
    for (const chunk of chunks) {
      for (const event of this.keys.read(chunk)) {
        if (this.editor.apply(event) === 'enter') {
          this.sent.push(this.editor.next(true));
        }
      }

      this.editor.draw();
    }

    return this;
  }
}

/** @type {Array<string>} Arrow keys, and others with a sequence. */
const [UP, DOWN, RIGHT, LEFT] = ['\x1b[A', '\x1b[B', '\x1b[C', '\x1b[D'];

/** @type {string} The escape character. */
const ESC = '\x1b';

/** @type {RegExp} Matches each key of some typed ones, or character. */
const KEY_REGEX = new RegExp(`${ESC}(?:\\[.|.)|.`, 'gu');

/**
 * Makes a bracketed paste.
 *
 * @param {string} text The text.
 * @returns {string} The paste.
 */
const paste = (text) => `\x1b[200~${text}\x1b[201~`;

describe('EntryEditor: editing', () => {
  test.each([
    // What is typed, and what is shown, `▏` being the cursor.
    ['13⇠2',               '> 12▏3'],
    ['abc⇠⇠⇢X',            '> abX▏c'],
    ['abc\x01X\x05Y',      '> XabcY▏'],
    ['abc⇠\x7f',           '> a▏c'],
    ['abc\x01\x04',        '> ▏bc'],
    ['abc\x04',            '> abc▏'],
    ['abc⇠\x0b',           '> ab▏'],
    ['abc⇠\x15',           '> ▏c'],
    ['\x7f\x15\x17⇠a',     '> a▏'],
    // Words.
    ['foo.bar_1(x)\x17',   '> foo.bar_1(▏'],
    ['foo.bar_1(\x17',     '> foo.▏'],
    ['a é中\x17',          '> a ▏'],
    ['foo.bar  \x1bbX',    '> foo.X▏bar'],
    ['foo.bar\x01\x1bfX',  '> fooX▏.bar'],
    ['a.b\x01\x1bf\x1bfX', '> a.bX▏'],
    // A cluster is one unit, and one drawn wide.
    ['a👩‍🚀b⇠⇠X',            '> aX▏👩‍🚀b'],
    ['👍🏻b⇠a\x05z',          '> 👍🏻abz▏'],
    ['🇦🇺\x7fb',            '> b▏'],
    ['é\x7f',              '> ▏'],
    ['中文字⇠⇠\x7f',        '> ▏文字'],
    ['中\x01\x04',          '> ▏']
  ])('%j shows %j', (typed, shown) => {
    const keys = typed.replaceAll('⇠', LEFT).replaceAll('⇢', RIGHT);

    // All in one read, and each character or key in its own.
    expect(new Bench().type(keys).shown).toBe(shown);
    expect(new Bench().type(...(keys.match(KEY_REGEX) ?? [])).shown)
      .toBe(shown);
  });

  test('edits by line in an entry of several', () => {
    const bench = new Bench().type('one\x1b\rtwo\x1b\rthree', UP);

    expect(bench.shown).toBe('> one\n| two▏\n| three');
    expect(bench.type('\x01X').shown).toBe('> one\n| X▏two\n| three');
    expect(bench.type('\x0b').shown).toBe('> one\n| X▏\n| three');
    expect(bench.type('\x15').shown).toBe('> one\n| ▏\n| three');
    expect(bench.type('\x7f').shown).toBe('> one▏\n| three');
    expect(bench.type('\x04').shown).toBe('> one▏three');
    expect(bench.type('\r').sent).toEqual(['onethree']);
  });

  test('moves between lines at the same column, or as near as there is', () => {
    const bench = new Bench().type(paste('abcdef\n中文\nx'));

    expect(bench.type(UP).shown).toBe('> abcdef\n| ▏中文\n| x');
    expect(bench.type(RIGHT, UP).shown).toBe('> ab▏cdef\n| 中文\n| x');
    expect(bench.type('\x05', DOWN).shown).toBe('> abcdef\n| 中文▏\n| x');
    expect(bench.type(DOWN).shown).toBe('> abcdef\n| 中文\n| x▏');
  });

  test('moves up to an empty line, the first one included', () => {
    const bench = new Bench().type(paste('\n\nab'));

    expect(bench.type(UP).shown).toBe('>\n| ▏\n| ab');
    expect(bench.type(UP).shown).toBe('> ▏\n|\n| ab');
    expect(new Bench().type(paste('\nab'), UP, 'X').shown)
      .toBe('> X▏\n| ab');
  });

  test('keeps a tab and other control characters which are pasted', () => {
    const bench = new Bench().type(paste('a\tb\x1b[A\x07'));

    expect(bench.shown).toBe('> a     b^[[A^G▏');
    expect(bench.type('\r').sent).toEqual(['a\tb\x1b[A\x07']);
  });

  test('returns the name of a key which is not an edit', () => {
    const { editor } = new Bench();
    const of = (/** @type {string} */ key) => editor.apply({ key, text: '' });

    expect(['enter', 'interrupt', 'suspend', 'deleteOrEnd'].map(of))
      .toEqual(['enter', 'interrupt', 'suspend', 'end']);

    editor.apply({ key: 'text', text: 'a' });
    expect(of('deleteOrEnd')).toBe(null);
  });
});

describe('EntryEditor: history', () => {
  test('goes back through all of the entries, and forward to the new one', () => {
    const bench = new Bench(20, 20).type('1\r', '22\r', '3\r', '2');

    expect(bench.type(UP).shown).toMatch(/> 3▏$/);
    expect(bench.type(UP).shown).toMatch(/> 22▏$/);
    expect(bench.type(UP).shown).toMatch(/> 1▏$/);
    expect(bench.type(UP).shown).toMatch(/> 1▏$/);
    expect(bench.type(DOWN, DOWN).shown).toMatch(/> 3▏$/);
    expect(bench.type(DOWN).shown).toMatch(/> 2▏$/);
    expect(bench.type(DOWN).shown).toMatch(/> 2▏$/);
  });

  test('goes through the lines of an entry gone back to', () => {
    const bench = new Bench(20, 20).type('1\r', '2\x1b\r3\r', UP);

    expect(bench.shown).toMatch(/\n> 2\n\| 3▏$/);
    expect(bench.type(UP).shown).toMatch(/\n> 2▏\n\| 3$/);
    expect(bench.type(UP).shown).toMatch(/\n> 1▏$/);
  });

  test('does not keep an entry which was given up', () => {
    const bench = new Bench().type('1\r', '2');

    expect(bench.editor.next(false)).toBe('2');
    expect(bench.type(UP).shown).toBe('> 1\n> 2\n> 1▏');
  });
});

describe('EntryEditor: drawing', () => {
  test('wraps a line at the edge of the screen', () => {
    const bench = new Bench(10).type('12345678');

    expect(bench.shown).toBe('> 12345678\n▏');
    expect(bench.type('9').shown).toBe('> 12345678\n9▏');
    expect(bench.type('\x7f').shown).toBe('> 12345678\n▏');
    expect(bench.type('\x7f').shown).toBe('> 1234567▏');
    expect(bench.type('8', LEFT).shown).toBe('> 1234567▏8');
    expect(bench.type('\r').shown).toBe('> 12345678\n> ▏');
    expect(bench.type('12345678\r').shown)
      .toBe('> 12345678\n> 12345678\n> ▏');
  });

  test('wraps a cluster whole, whatever its characters add up to', () => {
    expect(new Bench(10).type('12345', '👩‍🚀', 'b', 'c').shown)
      .toBe('> 12345👩‍🚀b\nc▏');
    expect(new Bench(10).type('123456', '👍', '🏻', 'b').shown)
      .toBe('> 123456👍🏻\nb▏');

    const bench = new Bench(10).type('1234567', '中', 'b');

    expect(bench.shown).toBe('> 1234567\n中b▏');
    expect(bench.type(LEFT, LEFT).shown).toBe('> 1234567\n▏中b');
    expect(bench.type(LEFT).shown).toBe('> 123456▏7\n中b');
    expect(bench.type('\x05\x7f\x7f').shown).toBe('> 1234567▏');
  });

  test('redraws an entry with a wrapped line in place', () => {
    const bench = new Bench(10).type(paste('aa\n123456789012\ncc'));

    expect(bench.shown).toBe('> aa\n| 12345678\n9012\n| cc▏');
    expect(bench.type('\x7f').shown).toBe('> aa\n| 12345678\n9012\n| c▏');
    expect(bench.type(UP, 'X').shown).toBe('> aa\n| 1X▏2345678\n9012\n| c'
      .replace('345678\n9', '34567\n89'));
    expect(bench.type(UP, 'Y').shown).toBe('> aaY▏\n| 1X234567\n89012\n| c');
    expect(bench.type('\r').shown).toBe('> aaY\n| 1X234567\n89012\n| c\n> ▏');
  });

  test('shows the rows around the cursor of an entry taller than the screen, and all of it once it is sent', () => {
    const lines = ['a', 'b', 'c', 'd', 'e', 'f'];
    const bench = new Bench(10, 4).type(paste(lines.join('\n')));

    expect(bench.shown).toBe('| c\n| d\n| e\n| f▏');
    expect(bench.type('\x7f').shown).toBe('| c\n| d\n| e\n| ▏');
    expect(bench.type(UP, UP).shown).toBe('| c\n| ▏d\n| e\n|');
    expect(bench.type(UP, UP).shown).toBe('| ▏b\n| c\n| d\n| e');
    expect(bench.type(UP).shown).toBe('> ▏a\n| b\n| c\n| d');
    expect(bench.type('\r').shown).toBe('> a\n| b\n| c\n| d\n| e\n|\n> ▏');
  });

  test('scrolls an entry up as it grows at the foot of the screen', () => {
    const bench = new Bench(10, 4).type('1\r', '2\r', '3\r', 'a\x1b\rb');

    expect(bench.shown).toBe('> 1\n> 2\n> 3\n> a\n| b▏');
    expect(bench.type(UP, 'c').shown).toBe('> 1\n> 2\n> 3\n> ac▏\n| b');
  });

  test('follows a change of the width of the screen', () => {
    const typed = ['1\r', paste(`aa\n${'b'.repeat(25)}\ncc`), UP, RIGHT];

    for (const widths of [[10], [40], [12, 33, 7], [27], [9, 20]]) {
      const bench  = new Bench(20, 14).type(...typed);
      const direct = new Bench(widths.at(-1), 14).type(...typed);

      for (const width of widths) {
        bench.screen.resize(width);
        bench.editor.draw();
      }

      expect(bench.shown).toBe(direct.shown);
      expect(bench.type('X\r').shown).toBe(direct.type('X\r').shown);
    }
  });

  test('clears the screen and draws the entry at the top of it', () => {
    expect(new Bench().type('1\r', '23', LEFT, '\x0c').shown).toBe('> 2▏3');
  });

  test('draws a cluster whole when more of it is typed', () => {
    expect(new Bench().type('👍', '🏻', 'b').shown).toBe('> 👍🏻b▏');
    expect(new Bench().type('e', '\u0301', 'b').shown).toBe('> e\u0301b▏');
  });

  test('draws no row of a long entry twice', () => {
    const text  = `"${'x'.repeat(70_000)}"`;
    const bench = new Bench(80, 24).type(paste(text), LEFT, '\x7f', '\r');

    expect(bench.sent).toEqual([`"${'x'.repeat(69_999)}"`]);
    expect(bench.shown.split('\n')).toHaveLength(877);
  });

  test('writes only what is typed at the end of an entry', () => {
    let   written = '';
    const editor  = new EntryEditor(
      (text) => { written += text; }, () => ({ columns: 80, rows: 24 }));

    editor.draw();
    written = '';

    for (const text of ['ab', 'c']) {
      editor.apply({ key: 'text', text });
      editor.draw();
    }

    expect(written).toBe('abc');
  });
});
