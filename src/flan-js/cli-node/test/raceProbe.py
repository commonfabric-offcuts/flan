"""Repeats a `Ctrl-Z` session at a pseudo-terminal, several ways, to find where it hangs.
Usage: race.py <node> <flan.js> <runs> <parallel> <variant>..."""
import collections, concurrent.futures, fcntl, os, pty, select, signal, struct, subprocess, sys, termios, time

READY = b'\x1b[?2004h\x1b[>4;1m'

class Run:
    def __init__(self, cmd):
        self.m, s = pty.openpty()
        fcntl.ioctl(s, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
        def setup():
            os.setsid(); fcntl.ioctl(s, termios.TIOCSCTTY, 0)
        env = dict(os.environ, TERM='xterm-256color')
        self.p = subprocess.Popen(cmd, stdin=s, stdout=s, stderr=s, env=env, preexec_fn=setup)
        os.close(s); self.raw = b''; self.at = 0
    def read(self, t=0.02):
        if select.select([self.m], [], [], t)[0]:
            try: d = os.read(self.m, 65536)
            except OSError: d = b''
            self.raw += d
            return bool(d)
        return True
    def until(self, mark, limit=15):
        """Waits for `mark` after the last one found."""
        end = time.monotonic() + limit
        while time.monotonic() < end:
            i = self.raw.find(mark, self.at)
            if i >= 0: self.at = i + len(mark); return True
            if not self.read(): return False
        return False
    def send(self, b): os.write(self.m, b)
    def end(self, limit=8):
        end = time.monotonic() + limit
        while time.monotonic() < end and self.p.poll() is None: self.read()
        if self.p.poll() is None:
            f = termios.tcgetattr(self.m)[3]
            state = subprocess.run(['ps', '-o', 'stat=', '-p', str(self.p.pid)], capture_output=True, text=True).stdout.strip()
            self.p.kill(); self.p.wait()
            r = f'HUNG state={state} icanon={bool(f & termios.ICANON)} tail={self.raw[-60:]!r}'
        else: r = f'exit {self.p.returncode}'
        os.close(self.m); return r

def original(cmd):      # As the test has it: `Ctrl-D` a while after the value shows.
    r = Run(cmd + ['--tty=none']); r.until(b'> '); r.send(b'13\x1b[D2\r')
    t = time.monotonic()
    while time.monotonic() - t < .25: r.read()
    r.send(b'45\x1a6\r'); r.until(b'm456\r\n', 5); r.send(b'\x04'); return r.end()
def at_prompt(cmd):     # `Ctrl-D` only once the next prompt is there.
    r = Run(cmd + ['--tty=none']); r.until(READY); r.send(b'45\x1a6\r'); r.until(READY); r.until(b'm456\r\n'); r.until(READY); r.until(b'> '); r.send(b'\x04'); return r.end()
def in_entry(cmd):      # `Ctrl-D` in the middle of an entry, in line mode, with no `Ctrl-Z` at all.
    r = Run(cmd + ['--tty=none']); r.until(READY); r.until(b'> '); r.send(b'let i = 0; while (i < 400000) { i += 1 }\r'); r.until(b'\x1b[>4;0m'); time.sleep(.05); r.send(b'\x04'); return r.end(6)
def many(cmd):          # `Ctrl-Z` 8 times in a session, its Enter in the same read or a later one.
    r = Run(cmd + ['--tty=none']); r.until(READY); r.until(b'> ')
    for k in range(8):
        if k % 2: r.send(b'45\x1a'); r.until(READY); r.until(b'45'); r.send(b'6\r')
        else: r.send(b'45\x1a6\r'); r.until(READY)
        if not r.until(b'm456\r\n') or not r.until(READY) or not r.until(b'> '): return f'no answer at {k}: ' + r.end(.1)
    r.send(b'/exit\r'); return r.end()
def shell(cmd, middle=()):   # `Ctrl-Z` and `fg` 6 times, from a shell with job control.
    r = Run(['bash', '--norc', '--noprofile', '-i'])
    r.send(b"PS1='SH$ '\r"); r.until(b"SH$ '"); r.until(b'SH$ ')
    r.send(' '.join(cmd).encode() + b' --tty=none\r')
    if not r.until(READY) or not r.until(b'> '): return 'no start: ' + r.end(.1)
    for k in range(6):
        r.send(b'4\x1a')
        if not r.until(b'topped') or not r.until(b'SH$ '): return f'not stopped at {k}: ' + r.end(.1)
        for line in middle:
            r.send(line + b'\r'); time.sleep(.3); r.send(b'\r')
            if not r.until(b'topped') or not r.until(b'SH$ '): return f'{line} at {k}: ' + r.end(.1)
        r.send(b'fg\r')
        if not r.until(READY) or not r.until(b'> 4'): return f'no prompt after fg at {k}: ' + r.end(.1)
        r.send(b'2\r')
        if not r.until(b'm42\r\n') or not r.until(READY) or not r.until(b'> '): return f'no answer after fg at {k}: ' + r.end(.1)
    r.send(b'/exit\r'); r.until(b'SH$ '); r.send(b'exit $?\r'); return r.end()
def shell_bg(cmd): return shell(cmd, (b'bg',))
def shell_fast(cmd):    # As `shell`, with `fg` and an entry typed ahead of it all.
    r = Run(['bash', '--norc', '--noprofile', '-i'])
    r.send(b"PS1='SH$ '\r"); r.until(b"SH$ '"); r.until(b'SH$ ')
    r.send(' '.join(cmd).encode() + b' --tty=none\r')
    if not r.until(READY) or not r.until(b'> '): return 'no start: ' + r.end(.1)
    for k in range(6):
        r.send(b'4\x1a')
        if not r.until(b'topped'): return f'not stopped at {k}: ' + r.end(.1)
        r.send(b'fg\r')
        if not r.until(READY) or not r.until(b'> 4'): return f'no prompt after fg at {k}: ' + r.end(.1)
        r.send(b'2\r')
        if not r.until(b'm42\r\n') or not r.until(b'> '): return f'no answer after fg at {k}: ' + r.end(.1)
    r.send(b'/exit\r'); r.until(b'SH$ '); r.send(b'exit $?\r'); return r.end()
def kernel(_unused):    # No `flan`: what a `Ctrl-D` typed in line mode is once the terminal is raw.
    m, s = pty.openpty(); os.write(m, b'\x04'); time.sleep(.02)
    a = termios.tcgetattr(s); a[3] &= ~(termios.ICANON | termios.ECHO); a[6][termios.VMIN] = 1; termios.tcsetattr(s, termios.TCSANOW, a)
    got = os.read(s, 9) if select.select([s], [], [], .5)[0] else None
    os.close(m); os.close(s); return f'reads {got!r}'

if __name__ == '__main__':
    node, flan, runs, par = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    for name in sys.argv[5:]:
        t = time.monotonic()
        with concurrent.futures.ThreadPoolExecutor(par) as pool:
            c = collections.Counter(pool.map(lambda _: globals()[name]([node, flan]), range(runs)))
        print(f'RACE {sys.platform} {name}: {dict(c)} ({time.monotonic() - t:.0f}s)', flush=True)
