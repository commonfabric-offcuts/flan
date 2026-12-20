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

Besides [an object's](./object.md#methods), the terminal object has these.

### `.isPresent`

```
.isPresent :: Boolean
```

`true` if there is a controlling terminal, and `false` if not. For `fvi` and
`flan`, there is one when the device `/dev/tty` can be opened, which is the
first step of asking the terminal anything: a process started without one (by a
service manager or `cron`, or in a new session, as with `setsid`) has none, even
if a standard stream is a terminal. Whether a standard stream is a terminal is
the stream's [`.isTerminal`](./streams.md#isterminal-of-outputstream). The
answer is found the first time it is read, and stays the same for the rest of
the run.

### `.queryBackground()`

```
.queryBackground() :: String | void
```

Asks the controlling terminal for its background color, and gives it as
`"#rrggbb"`: `#` and two lowercase hex digits for each of red, green, and blue.
It [produces `void`](../flan/evaluation.md#producing-void) if there is no
answer: if there is no controlling terminal (`.isPresent` is `false`), if the
terminal does not answer in time, or if its answer is not understood. Each call
asks anew. Whether the color suits light or dark text is [`core:tty`'s
`modeOf()`](./tty.md#what-it-holds)'s to judge, not this method's.

### Examples

Run with no controlling terminal:

```console
$ flan --eval 'terminal.isPresent'
false

$ flan --eval 'terminal.queryBackground() ?? "#ffffff"'
"#ffffff"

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

## Errors

`.queryBackground()` takes no arguments: an argument is a
[runtime error](../flan/errors.md#runtime-error-catalog), as for any method
called with too many. Nothing about the terminal itself is an error: no
terminal, or one which does not answer, is `void`.

```console
$ flan --eval 'terminal.queryBackground(1)'
program:1:1-27: Method `.queryBackground()` takes 0 arguments; got 1.
```
