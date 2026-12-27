"""Attaches to a pid as a debugger does (ptrace), lets it run, and lets go of it at the first line on stdin.
With a second argument it does not let go: the program may end, and is held that many seconds more."""
import ctypes, os, signal, subprocess, sys, time

PT_CONTINUE, PT_ATTACH, PT_DETACH = 7, 10, 11
AS_IT_WAS = ctypes.c_void_p(1)

pid = int(sys.argv[1])
libc = ctypes.CDLL(None, use_errno=True)
libc.ptrace.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_int]

if libc.ptrace(PT_ATTACH, pid, None, 0):
    sys.exit("ptrace: " + os.strerror(ctypes.get_errno()))
os.waitpid(pid, os.WUNTRACED)
libc.ptrace(PT_CONTINUE, pid, AS_IT_WAS, 0)
print("attached", flush=True)
if len(sys.argv) > 2:
    time.sleep(float(sys.argv[2]))
    os.waitpid(pid, 0)
    sys.exit()
sys.stdin.readline()
os.kill(pid, signal.SIGSTOP)
os.waitpid(pid, os.WUNTRACED)
libc.ptrace(PT_DETACH, pid, AS_IT_WAS, 0)
# One SIGCONT may come before the stop is over and be lost, and the program would stay stopped.
while True:
    os.kill(pid, signal.SIGCONT)
    time.sleep(0.05)
    state = subprocess.run(["/bin/ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout
    if not state.startswith("T"):
        break
