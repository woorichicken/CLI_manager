import type { RemoteCode } from './remoteSession'

const verify = String.raw`
import os, stat, sys

folder, owner = sys.argv[1:3]
flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
root = os.open(os.path.realpath(os.environ['HOME']), flags)
for part in ('.climanager', 'work', folder):
    root = os.open(part, flags, dir_fd=root)

def read(name):
    with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=root), 'rb') as f:
        info = os.fstat(f.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            sys.exit('Cannot verify the project folder.')
        return f.read(64)

if read('owner') != owner.encode() + b'\n':
    sys.exit('Cannot verify the project folder.')
os.fchdir(os.open('project', flags, dir_fd=root))
`

// A pane that exits immediately can take its error message with it. Check before entering tmux too.
export function remoteCodeCheck(code: RemoteCode, quote: (text: string) => string): string {
    return `python3 -I -c ${[verify, code.id, code.owner].map(quote).join(' ')} 2>/dev/null || { echo 'Cannot verify the project folder.'; exit 1; }`
}

// pipe-pane runs separately in the tmux server. Write only to the file the launcher just created.
const writer = verify + String.raw`
fd = os.open('run.log', os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=root)
info = os.fstat(fd)
if info.st_nlink != 1 or [str(info.st_dev), str(info.st_ino)] != sys.argv[3:]:
    sys.exit(1)
os.dup2(fd, 1)
os.execlp('cat', 'cat', '-u')
`

const run = verify + String.raw`
import shlex, signal, subprocess, time

command = sys.argv[3]
where = '~/.climanager/work/' + folder
print('Project · ' + where + '/project', flush=True)
if not command:
    sys.exit(0)

def create(name):
    return os.open(name, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600, dir_fd=root)

def finished(status):
    return 'Finished · exit %d · %s/run.log' % (status, where)

try:
    os.close(create('started'))
except FileExistsError:
    try:
        print(finished(int(read('exit'))))
    except (FileNotFoundError, ValueError):
        print('No recorded result. The command was already started.')
    sys.exit(0)

# The command shares the pane's foreground group. Caught signals reset to default on exec.
for sig in (signal.SIGINT, signal.SIGQUIT, signal.SIGTERM):
    signal.signal(sig, lambda *_: None)
pipe = ['tmux', '-S', os.environ['TMUX'].rsplit(',', 2)[0], 'pipe-pane', '-t', os.environ['TMUX_PANE']]
log = create('run.log')
info = os.fstat(log)
args = [sys.executable, '-I', '-c', sys.argv[4], folder, owner, str(info.st_dev), str(info.st_ino)]
subprocess.run(pipe + ['exec ' + ' '.join(map(shlex.quote, args))], check=True)
try:
    status = subprocess.run([os.environ.get('SHELL') or '/bin/sh', '-c', command]).returncode
    if status < 0:
        status = 128 - status
    with os.fdopen(create('exit'), 'w') as f:
        print(status, file=f)
    mark = finished(status)
    print('\n' + mark, flush=True)
    # Closing the pipe before tmux has drained the pane can lose the final output.
    deadline = time.monotonic() + 10
    while mark.encode() not in os.pread(log, 4096, max(0, os.fstat(log).st_size - 4096)):
        if time.monotonic() >= deadline:
            print('Could not confirm the end of run.log.')
            break
        time.sleep(0.02)
finally:
    subprocess.run(pipe)
`

export function remoteCodeCommand(code: RemoteCode, command: string | undefined, quote: (text: string) => string): string {
    return `trap : INT QUIT TERM; python3 -I -c ${[run, code.id, code.owner, command ?? '', writer].map(quote).join(' ')} || exit 1`
}
