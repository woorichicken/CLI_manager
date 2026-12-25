"""Runs a program on a pty of its own: its pid on the first line, then what it prints; stdin is typed into it.
Ends the program it started, and only that one, when stdin closes."""
import os, pty, select, signal, sys

pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
os.write(1, f"{pid}\n".encode())
sources = [0, fd]
while sources:
    ready, _, _ = select.select(sources, [], [])
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        os.write(1, data)
    if 0 in ready:
        typed = os.read(0, 65536)
        if not typed:
            break
        os.write(fd, typed)
os.close(fd)
try:
    os.kill(pid, signal.SIGKILL)
except ProcessLookupError:
    pass
os.waitpid(pid, 0)
