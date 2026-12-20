"""Runs an interactive `flan` session in a pseudo-terminal, for
`check-examples.js`, and writes the transcript, as a page shows one.

Usage: python3 run-session.py <entries> <command> [<arg>...]

`<entries>` is a JSON array of strings, the entries to type. Each one is sent as
a bracketed paste, so that its line breaks stay within it, and then Enter. The
transcript has each entry after its prompt (`> `, and `| ` on the lines after the
first), then what the session wrote before its next prompt. It leaves out the
opening line, which has the version in it.

The terminal is 80 columns wide, and the session runs without color. If the
session ends, or takes too long, where another prompt is due, the transcript
stops there with a line saying so, and the exit status is 1.
"""

import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time

# What `NodeRepl` writes when it goes to its prompt, and when it leaves it to
# evaluate an entry.
PROMPT_START = b'\x1b[?2004h\x1b[>4;1m'
PROMPT_END = b'\x1b[?2004l\x1b[>4;0m'

# How long to wait for any one thing, in seconds.
TIMEOUT = 30


class SessionError(Exception):
    """A session which did not get to its next prompt."""


class Session:
    """A command running in a pseudo-terminal, what it has written that is not
    read yet, and what is not typed yet."""

    def __init__(self, command):
        self.unread = b''
        self.untyped = b''
        self.pid, self.fd = pty.fork()

        if self.pid == 0:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
            # With color, `flan` would first ask the terminal for its background
            # color, and wait a second for the answer, which nothing here gives.
            os.environ['NO_COLOR'] = '1'
            os.execvp(command[0], command)

        os.set_blocking(self.fd, False)

    def type(self, entry):
        """Types an entry, which `read_to()` sends as the session takes it."""
        self.untyped += b'\x1b[200~' + entry.encode('utf-8') + b'\x1b[201~\r'

    def read_to(self, marker):
        """Reads through `marker`, and returns what came before it. We read and
        type by turns: the session stops taking what is typed while what it
        writes (the echo of a long entry, say) goes unread."""
        deadline = time.monotonic() + TIMEOUT

        while marker not in self.unread:
            left = max(0, deadline - time.monotonic())
            readable, writable, _ = select.select(
                [self.fd], [self.fd] if self.untyped else [], [], left)

            if readable:
                try:
                    data = os.read(self.fd, 65536)
                except OSError:
                    # How Linux reports that the session has ended.
                    data = b''

                if not data:
                    raise SessionError('The session ended here.')

                self.unread += data
            elif writable:
                try:
                    count = os.write(self.fd, self.untyped)
                    self.untyped = self.untyped[count:]
                except BlockingIOError:
                    pass

            if left == 0:
                raise SessionError(
                    f'The session gave no prompt within {TIMEOUT} seconds.')

        before, _, self.unread = self.unread.partition(marker)
        return before

    def end(self):
        """Ends the session, whatever it is doing."""
        os.kill(self.pid, signal.SIGKILL)
        os.close(self.fd)
        os.waitpid(self.pid, 0)


def write(data):
    """Writes part of the transcript, ending it with a line break if it has
    none, since the session puts its prompt on a line of its own."""
    data = data.replace(b'\r\n', b'\n')

    if data and not data.endswith(b'\n'):
        data += b'\n'

    # The bytes as they are, whatever encoding the locale has Python use.
    sys.stdout.buffer.write(data)


def main():
    entries = json.loads(os.fsencode(sys.argv[1]).decode('utf-8'))
    session = Session(sys.argv[2:])

    try:
        session.read_to(PROMPT_START)

        for entry in entries:
            first, *rest = entry.split('\n')
            write(f'> {first}'.encode('utf-8'))

            for line in rest:
                write((f'| {line}' if line else '|').encode('utf-8'))

            session.type(entry)
            session.read_to(PROMPT_END)
            write(session.read_to(PROMPT_START))
    except SessionError as e:
        write(session.unread)
        write(f'({e})'.encode('utf-8'))
        return 1
    finally:
        session.end()

    return 0


sys.exit(main())
