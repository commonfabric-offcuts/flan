Runtime library: the terminal
=============================

The terminal object is the [`object`](./object.md) through which a program
reaches the **controlling terminal**: the terminal the process runs under,
which a user typically started it from, whether or not its standard streams
go to that terminal. It is a capability, as the [streams](./streams.md) and
the [file system](./file-system.md) are, and its vat's
[grant](./imports.md#the-grant) holds it as `terminal`. Unlike those, every vat has one: where the
evaluating context gives the program no terminal to reach, or there is none
to give, the terminal object is there and answers as "no terminal," so a
program has one case to handle (no terminal) and not two (no terminal, or
no terminal object).

`fvi` and `flan` give the program the process's controlling terminal. A
program embedding the library gives a vat one, if any, when it makes the
vat.

## The value

The terminal object is an [object](./object.md) of the [class](./class.md)
`Terminal`, which `.class` yields, and has what every object has.

## Methods

Besides [an object's](../../../src/flan-system/skeletons/core/base/Object.flan),
the terminal object has `.isPresent`, which is whether there is a controlling
terminal, and `.queryBackground()`, which asks it for its background color. The
class's [reference
page](../../../src/flan-system/skeletons/core/base/Terminal.flan) specifies
them.

Nothing about the terminal itself is an error: where there is no terminal, or one
which does not answer, `.queryBackground()` [produces
`void`](../../flan/evaluation.md#producing-void).

Run with no controlling terminal:

```console
$ flan --eval 'import { modeOf } from core:tty

=> modeOf(terminal.queryBackground() ?? "#ffffff")'
@light
```

## Asking the terminal

`.queryBackground()` asks by the exchange which `fvi` and `flan` use for their
own palettes, where their [color mode](../../tools/terminal-output.md#the-color-mode) is
detected. It puts the terminal in raw mode, and restores it after, whatever
comes of it, but for a signal which ends the process during the exchange,
which the exchange cannot act on: `SIGINT` or `SIGTERM` leaves the terminal in
line mode, but on macOS with its `PENDIN` flag set (its input marked as still
to be processed as lines, until something reads it), and `SIGHUP` leaves it in
raw mode. An interactive `flan` session handles these signals itself from the
point where it has asked for its own palette, as it starts, and so handles one
which arrives during a later exchange once the exchange is over. Nothing is
printed, and nothing is reported: a terminal which does not answer, or whose
answer is not understood, has given no color.

* **What is sent.** The xterm query for the background color, OSC 11
  (`ESC ] 11 ; ? BEL`), and right after it a request for the terminal's
  attributes, the Primary Device Attributes query, DA1 (`ESC [ c`).
* **The reply with the color.** <code>ESC &#93; 11 ;
  rgb:<i>R</i>/<i>G</i>/<i>B</i></code>, ended by `BEL` or by `ESC \`. Each
  component is one to four hex digits, and is taken to 8 bits as the top two
  digits of its four-digit form: `f` is `ff`, `1e` is `1e`, and `1e2f` is `1e`.
* **The reply which ends it.** Virtually every terminal answers DA1 (<code>ESC
  &#91; ? <i>params</i> c</code>), and answers queries in order, so its reply
  means that the terminal has sent all of its replies, and the waiting stops. A
  terminal that answers both, as most do, takes one round trip. One that answers
  neither is waited for up to one second. A reply which arrives after the
  waiting has stopped is left on the terminal's input, for whatever reads it
  next to read as typed, but for an interactive `flan` session's prompt, which
  [drops it](../../tools/flan.md#printing-errors-and-leaving).

The replies come back mixed with whatever the user has typed at the terminal and
no program has read yet, and reading them reads that too. Input that arrives
during the exchange itself is not echoed, and gets no line editing: a backspace
or end-of-file key arrives as an ordinary character. The exchange takes one
round trip, so this is seldom noticeable.

The input which the exchange reads is kept for whatever reads the terminal next,
which delivers it before anything else: the standard input, when it is a
terminal, which is taken to be the same one; or a file opened as `/dev/tty`,
which is the terminal itself. Where nothing reads the terminal, it is lost, as
input typed ahead for whatever runs next is.

## References

* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html):
  OSC 11, whose `?` queries the background color, and the Primary Device
  Attributes query, DA1.
* Xlib's [color
  strings](https://www.x.org/releases/current/doc/libX11/libX11/libX11.html#Color_Strings),
  "RGB Device String Specification": the
  <code>rgb:<i>R</i>/<i>G</i>/<i>B</i></code> form of the reply to OSC 11, each
  component one to four hex digits, a value scaled to 4, 8, 12, or 16 bits.
* terminal-colorsaurus's [feature
  detection](https://github.com/tautropfli/terminal-colorsaurus/blob/main/doc/feature-detection.md)
  (Apache-2.0 or MIT): the design of the exchange, the OSC 11 query followed by
  DA1, so that no timeout is needed to tell a terminal which does not answer OSC
  11.

