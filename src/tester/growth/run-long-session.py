"""Runs an interactive `flan` session in a pseudo-terminal over many entries,
for `check-memory-growth.js`, and writes the most memory it held, in KiB.

Usage: python3 run-long-session.py <entries> <count> <command> [<arg>...]

`<entries>` is a JSON array of strings, the entries to type, each one line of
ASCII, which are typed over and over until there have been `<count>` of them.

The session runs without color, and each entry is typed once the session is at
its prompt. If the session ends, or takes too long, where a prompt is due, a line
on stderr says so, and the exit status is 1.
"""

import json
import os
import pty
import select
import signal
import sys
import time

# What the session's output ends with when it is at its prompt, and takes keys:
# it sets the terminal's modes for typing an entry, and then draws an empty one.
PROMPT = b'\x1b[?2004h\x1b[>4;1m\r> \x1b[K'

# How long to wait for a prompt, in seconds.
TIMEOUT = 30


class SessionError(Exception):
    """A session which did not get to its next prompt."""


def read_to_prompt(fd):
    """Reads until the session is at its prompt."""
    deadline = time.monotonic() + TIMEOUT
    tail = b''

    while not tail.endswith(PROMPT):
        left = deadline - time.monotonic()

        if left <= 0 or not select.select([fd], [], [], left)[0]:
            raise SessionError(f'no prompt within {TIMEOUT} seconds')

        try:
            data = os.read(fd, 65536)
        except OSError:
            # How Linux reports that the session has ended.
            data = b''

        if not data:
            raise SessionError('the session ended')

        tail = (tail + data)[-len(PROMPT):]


def end(pid, fd):
    """Ends the session, and gets the most resident memory it had, in KiB."""
    os.kill(pid, signal.SIGKILL)
    os.close(fd)
    peak = os.wait4(pid, 0)[2].ru_maxrss

    # It is in bytes on macOS, and in KiB on Linux.
    return peak // 1024 if sys.platform == 'darwin' else peak


def main():
    entries = json.loads(sys.argv[1])
    count = int(sys.argv[2])
    os.environ['NO_COLOR'] = '1'
    pid, fd = pty.fork()

    if pid == 0:
        os.execvp(sys.argv[3], sys.argv[3:])

    try:
        read_to_prompt(fd)

        for i in range(count):
            os.write(fd, entries[i % len(entries)].encode('ascii') + b'\r')
            read_to_prompt(fd)
    except SessionError as e:
        end(pid, fd)
        print(e, file=sys.stderr)
        return 1

    print(end(pid, fd))
    return 0


sys.exit(main())
