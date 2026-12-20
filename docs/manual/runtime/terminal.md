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
`void`](../flan/evaluation.md#producing-void).

Run with no controlling terminal:

```console
$ flan --eval 'import { modeOf } from core:tty

=> modeOf(terminal.queryBackground() ?? "#ffffff")'
@light
```

## Asking the terminal

`.queryBackground()` asks as `fvi` does for its
[`colorMode: auto`](../fvi/fvi-tty.md#the-color-mode-and-the-default-palettes),
by the same exchange: it writes the xterm query for the background color
(OSC 11) and then a request for the terminal's attributes (DA1), and reads
the replies from the terminal until the second reply arrives, or for at most
one second. A terminal that answers both, as most do, takes one round trip;
one that answers neither takes the whole second. Each component of the
color in the reply, one to four hex digits, is taken to 8 bits as the top
two digits of its four-digit form: `f` is `ff`, `1e` is `1e`, and `1e2f` is
`1e`.

The replies come back mixed with whatever the user has typed at the terminal
and no program has read yet, and reading them reads that too. When the
standard input is a terminal, taken to be the same one, that input is kept
for the standard input, which delivers it before anything else; otherwise it
is lost.
