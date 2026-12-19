"""Runs an interactive `flan` session in a pseudo-terminal, for
`check-examples.js`, and writes the transcript, as a page shows one.

Usage: python3 run-session.py <entries> <command> [<arg>...]

`<entries>` is a JSON array of strings, the entries to type. Each one is sent as
a bracketed paste, so that its line breaks stay within it, and then Enter. The
transcript has each entry after its prompt (`> `, and `| ` on the lines after the
first), then what the session wrote before its next prompt. It leaves out the
opening line, which has the version in it, and the escape sequences.

The terminal is 80 columns wide. Exits with status 1, after what there is of the
transcript, if the session does not start or does not give another prompt.
"""

import fcntl
import json
import os
import pty
import re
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

ESCAPES = re.compile(r'\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?>]*[a-zA-Z]')


class Session:
    """A command running in a pseudo-terminal, and what it has written."""

    def __init__(self, command):
        self.pending = b''
        self.pid, self.fd = pty.fork()

        if self.pid == 0:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
            os.execvp(command[0], command)

    def read_to(self, marker):
        """Reads through `marker`, and returns what came before it, or `None`
        if it does not come. Reads all the while, since the session blocks if
        the terminal fills up."""
        deadline = time.monotonic() + TIMEOUT

        while marker not in self.pending:
            left = deadline - time.monotonic()

            if left <= 0 or not select.select([self.fd], [], [], left)[0]:
                return None

            try:
                data = os.read(self.fd, 65536)
            except OSError:
                data = b''

            if not data:
                return None

            self.pending += data

        before, _, self.pending = self.pending.partition(marker)
        return before

    def send(self, entry):
        """Types an entry."""
        data = b'\x1b[200~' + entry.encode('utf-8') + b'\x1b[201~\r'

        while data:
            data = data[os.write(self.fd, data):]

    def end(self):
        """Ends the session."""
        os.kill(self.pid, signal.SIGKILL)
        os.close(self.fd)
        os.waitpid(self.pid, 0)


def main():
    entries = json.loads(sys.argv[1])
    session = Session(sys.argv[2:])

    try:
        if session.read_to(PROMPT_START) is None:
            print('(The session did not start.)')
            return 1

        for entry in entries:
            first, *rest = entry.split('\n')
            print(f'> {first}')

            for line in rest:
                print(f'| {line}'.rstrip())

            session.send(entry)

            if session.read_to(PROMPT_END) is None:
                print('(The session did not take the entry.)')
                return 1

            output = session.read_to(PROMPT_START)

            if output is None:
                print('(The session did not give another prompt.)')
                return 1

            text = ESCAPES.sub('', output.decode('utf-8', 'replace'))
            text = text.replace('\r\n', '\n')

            # The session puts its prompt on a line of its own.
            if text and not text.endswith('\n'):
                text += '\n'

            sys.stdout.write(text)
    finally:
        session.end()

    return 0


sys.exit(main())
