# Runs a program as macOS leaves one whose login has ended: its bootstrap port is dead, for it and all it starts.
# Nothing outside this process and its children is touched.
import ctypes
import os
import sys

MACH_PORT_RIGHT_RECEIVE = 1
MACH_MSG_TYPE_MAKE_SEND = 20
TASK_BOOTSTRAP_PORT = 4

lib = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
task = ctypes.c_uint.in_dll(lib, 'mach_task_self_')
port = ctypes.c_uint(0)
failed = [
    lib.mach_port_allocate(task, MACH_PORT_RIGHT_RECEIVE, ctypes.byref(port)),
    lib.mach_port_insert_right(task, port, port, MACH_MSG_TYPE_MAKE_SEND),
    lib.task_set_special_port(task, TASK_BOOTSTRAP_PORT, port),
    lib.mach_port_mod_refs(task, port, MACH_PORT_RIGHT_RECEIVE, -1),
]
if any(failed):
    sys.exit('could not end the login of this process: %r' % failed)
os.execv(sys.argv[1], sys.argv[1:])
