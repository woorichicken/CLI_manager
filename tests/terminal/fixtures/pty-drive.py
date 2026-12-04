"""
Runs one program in a pseudo-terminal and plays steps against it (T291 — a real tmux client needs a tty,
and node-pty here is built for Electron). Reads a JSON spec from argv[1]:
  { "argv": [...], "env": {...}, "steps": [["wait", s] | ["write", text] | ["run", [argv...]]] }
Prints a JSON list with the stdout of every "run" step, in order. The program gets SIGHUP when the tty closes.
"""
import json
import os
import pty
import select
import subprocess
import sys
import time

spec = json.load(open(sys.argv[1]))
env = spec['env']
pid, fd = pty.fork()
if pid == 0:
    os.execve(spec['argv'][0], spec['argv'], env)


def drain(seconds):
    end = time.time() + seconds
    while time.time() < end:
        ready, _, _ = select.select([fd], [], [], 0.05)
        if ready:
            try:
                os.read(fd, 65536)
            except OSError:
                return


results = []
for step in spec['steps']:
    kind = step[0]
    if kind == 'wait':
        drain(step[1])
    elif kind == 'write':
        os.write(fd, step[1].encode())
        drain(0.4)
    elif kind == 'run':
        done = subprocess.run(step[1], env=env, capture_output=True, text=True)
        results.append(done.stdout.strip())
os.close(fd)
try:
    os.kill(pid, 9)
except OSError:
    pass
os.waitpid(pid, 0)
print(json.dumps(results))
