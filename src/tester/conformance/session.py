"""Runs a command in a pseudo-terminal, types at it, and writes what the terminal
then shows: the `session` command of the conformance harness, which
`conformance/README.md` ("Interactive sessions") specifies.

Usage: python3 session.py <command> [<arg>...] -- <step>...

Nothing here waits for a length of time, but for what the command writes, since
how long a machine takes to get anywhere is not to be guessed.
"""

import fcntl
import os
import pty
import re
import select
import signal
import struct
import sys
import termios
import time

# The size of the terminal.
COLUMNS = 80
ROWS = 24

# How long the whole run may take, in seconds: less than the harness gives a
# command by default, so that a run which is stuck can say where.
TIMEOUT = 50

# The exit status for a run which did not go as it should.
FAILED = 125

# What the prompt looks like, with nothing typed at it.
PROMPT = '> '

# What each key sends, but for `Ctrl-` or `Opt-` and a letter.
KEYS = {
    'Backspace': '\x7f',
    'Delete':    '\x1b[3~',
    'Down':      '\x1b[B',
    'End':       '\x1b[F',
    'Enter':     '\r',
    'Home':      '\x1b[H',
    'Left':      '\x1b[D',
    'Opt-Enter': '\x1b\r',
    'Right':     '\x1b[C',
    'Up':        '\x1b[A'
}

# The keys after which there is a new prompt, unless the session ends.
ENDS_LINE = ('Enter', 'Ctrl-C')

# The start of a step which waits for a line to be done, and of one which waits
# for the line which the cursor is at the end of.
LINE_STEP = 'Line:'
AT_STEP = 'At:'

# One control sequence, or the start of one which is not all here yet.
CONTROL = re.compile(r'\x1b\[([?>]?)([0-9;]*)([A-Za-z])')
PARTIAL = re.compile(r'\x1b(\[[?>]?[0-9;]*)?$')


class SessionError(Exception):
    """A run which did not go as it should."""


class Screen:
    """What a terminal shows, as far as a session writes to one, with the rows
    which have scrolled off its top. Rows are numbered from the first of all."""

    def __init__(self):
        self.lines = [[]]
        self.top = 0
        self.row = 0
        self.column = 0
        self.unread = ''

    def line(self, row):
        """Gets the text of a row, without the spaces at its end."""
        return ''.join(self.lines[row]).rstrip()

    def is_at_end_of(self, line):
        """Indicates whether the cursor is at the end of the given line."""
        return (not self.unread and self.column == len(line)
                and self.line(self.row) == line.rstrip())

    def write(self, text):
        """Writes to the screen."""
        text = self.unread + text
        self.unread = ''
        at = 0

        while at < len(text):
            found = CONTROL.match(text, at)

            if found:
                self.control(*found.groups())
                at = found.end()
            elif PARTIAL.match(text, at):
                self.unread = text[at:]
                break
            else:
                self.put(text[at])
                at += 1

    def put(self, char):
        """Writes one character which is not of a control sequence."""
        if char == '\r':
            self.column = 0
        elif char == '\n':
            self.go_to(self.row + 1)
        elif char == '\b':
            self.column = max(self.column - 1, 0)
        elif ' ' <= char <= '~':
            if self.column == COLUMNS:
                self.column = 0
                self.go_to(self.row + 1)

            line = self.lines[self.row]
            line.extend(' ' * (self.column + 1 - len(line)))
            line[self.column] = char
            self.column += 1
        else:
            raise SessionError(f'Cannot show the character {ascii(char)}.')

    def control(self, private, digits, final):
        """Does what a control sequence says."""
        count = int(digits) if digits.isdigit() else 1

        if (private and final in 'hlm') or final == 'm':
            # A mode of the keyboard's, or a color.
            pass
        elif final == 'A':
            self.row = max(self.row - count, self.top)
        elif final == 'B':
            self.row = min(self.row + count, self.top + ROWS - 1)
            self.go_to(self.row)
        elif final == 'C':
            self.column = min(self.column + count, COLUMNS - 1)
        elif final == 'H' and not digits:
            self.row = self.top
            self.column = 0
        elif final == 'J' and digits == '2':
            # As many terminals do, this keeps what was there, off the top.
            self.go_to(len(self.lines) + self.row - self.top)
            self.top = self.row
        elif final == 'J' and not digits:
            del self.lines[self.row + 1:]
            del self.lines[self.row][self.column:]
        elif final == 'K' and not digits:
            del self.lines[self.row][self.column:]
        else:
            raise SessionError(
                f'Cannot show the control sequence `ESC [ {private}{digits}{final}`.')

    def go_to(self, row):
        """Moves the cursor to a row, which may be past the last one."""
        self.row = row
        self.lines.extend([] for _ in range(row + 1 - len(self.lines)))
        self.top = max(self.top, row + 1 - ROWS)


class Session:
    """A command running in a pseudo-terminal, and what it has shown."""

    def __init__(self, command):
        self.deadline = time.monotonic() + TIMEOUT
        self.screen = Screen()
        self.first_row = 0
        self.status = None

        # Whether the next thing typed is to wait for a new prompt, and the row
        # which that one is to be below.
        self.awaits_prompt = True
        self.from_row = -1

        # Whether anything typed may not have been taken yet.
        self.has_typed = False

        os.environ.setdefault('TERM', 'xterm-256color')
        self.is_dumb = (os.environ['TERM'] == 'dumb')
        self.pid, self.fd = pty.fork()

        if self.pid == 0:
            fcntl.ioctl(0, termios.TIOCSWINSZ,
                        struct.pack('HHHH', ROWS, COLUMNS, 0, 0))
            try:
                os.execvp(command[0], command)
            finally:
                os._exit(127)

    def has_mode(self, mode):
        """Indicates whether the terminal has all of the given local modes."""
        return termios.tcgetattr(self.fd)[3] & mode == mode

    def read_until(self, is_done, what):
        """Shows what the command writes, until `is_done()`. It is an error if
        the command ends first, or if `is_done` is `None`, if it does not."""
        while is_done is None or not is_done():
            if self.status is not None:
                raise SessionError(f'The session ended before {what}.')
            elif time.monotonic() > self.deadline:
                raise SessionError(f'Waited too long for {what}.')

            # A change of the terminal's mode is not something to wait for with
            # `select()`, so this looks again now and then.
            if not select.select([self.fd], [], [], 0.02)[0]:
                continue

            try:
                data = os.read(self.fd, 65536)
            except OSError:
                # How Linux says that nothing has the terminal open any more.
                data = b''

            if data:
                self.screen.write(data.decode('utf-8', 'backslashreplace'))
                continue

            status = os.waitpid(self.pid, 0)[1]
            self.status = (128 + os.WTERMSIG(status) if os.WIFSIGNALED(status)
                           else os.WEXITSTATUS(status))

            if is_done is None:
                return

    def is_ready(self):
        """Indicates whether the session is at a new prompt, and takes keys."""
        return (self.screen.row > self.from_row and self.screen.is_at_end_of(PROMPT)
                and (self.is_dumb or not self.has_mode(termios.ICANON)))

    def await_prompt(self):
        """Waits for a new prompt, if one is due."""
        if self.awaits_prompt:
            self.read_until(self.is_ready, 'a prompt')
            self.awaits_prompt = False
            self.has_typed = False

    def expect_prompt(self):
        """Notes that what was just sent is to bring a new prompt."""
        self.awaits_prompt = True
        self.from_row = self.screen.row

    def do(self, step):
        """Does one step."""
        if step.startswith(LINE_STEP):
            # A line which the cursor is still in may have a newline to come,
            # which the terminal can drop at a `Ctrl-C`.
            line = step[len(LINE_STEP):]
            start = self.from_row + 1
            self.read_until(
                lambda: line in map(self.screen.line,
                                    range(start, self.screen.row)),
                f'the line `{line}`')
            self.awaits_prompt = False
            self.has_typed = False
            return

        self.await_prompt()

        if step.startswith(AT_STEP):
            line = step[len(AT_STEP):]
            self.read_until(
                lambda: (self.screen.row > self.from_row
                         and self.screen.is_at_end_of(line)),
                f'the cursor to be at the end of `{line}`')
            self.has_typed = False
            return

        if step.startswith('SIG'):
            if self.has_typed:
                raise SessionError(
                    f'`{step}` must come at a new prompt, or after a '
                    f'`{LINE_STEP}` or `{AT_STEP}`.')

            self.expect_prompt()
            os.kill(self.pid, getattr(signal, step))
            return

        if step in KEYS:
            text = KEYS[step]
        elif re.match(r'(Ctrl|Opt)-[A-Z]$', step):
            text = (chr(ord(step[-1]) - ord('@')) if step[0] == 'C'
                    else '\x1b' + step[-1].lower())
        elif step.isprintable():
            text = step
        else:
            raise SessionError(f'Cannot type {ascii(step)}.')

        self.has_typed = True

        if step in ENDS_LINE:
            self.expect_prompt()
        elif step == 'Ctrl-L':
            # What is drawn after it is on new rows.
            self.from_row = self.screen.row

        try:
            os.write(self.fd, text.encode('utf-8'))
        except OSError:
            raise SessionError(f'The session ended before `{step}`.')

    def run(self, steps):
        """Does the steps, and then waits for the command to end."""
        self.read_until(self.is_ready, 'its first prompt')
        self.first_row = self.screen.row

        for step in steps:
            self.do(step)

        self.read_until(None, 'its end')

        # A new pseudo-terminal has these.
        if not self.has_mode(termios.ECHO | termios.ICANON | termios.ISIG):
            raise SessionError('It left the terminal in another mode.')

    def shown(self):
        """Gets what the terminal shows, from the first prompt on."""
        lines = [self.screen.line(row) for row
                 in range(self.first_row, len(self.screen.lines))]

        while lines and not lines[-1]:
            lines.pop()

        return ''.join(f'{line}\n' for line in lines)


def main():
    args = sys.argv[1:]

    if '--' not in args[1:]:
        sys.exit('Usage: session <command> [<arg>...] -- <step>...')

    split = args.index('--')
    session = Session(args[:split])

    try:
        session.run(args[split + 1:])
        status = session.status
    except SessionError as e:
        print(f'session: {e}', file=sys.stderr)
        status = FAILED
    finally:
        if session.status is None:
            os.kill(session.pid, signal.SIGKILL)

    sys.stdout.write(session.shown())
    return status


sys.exit(main())
