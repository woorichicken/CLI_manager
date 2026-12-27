import { createHash } from 'crypto'
import { shQuote } from '../../shared/remoteSession'
import type { PhoneFileRefusal } from '../../shared/phone'
import { PROTECTED_IN_HOME, isProtectedPath, usablePath, withinRoots } from './phoneFileAccess'

const readOnHost = String.raw`
import fcntl, hashlib, json, os, stat, sys

path, cwd, protected, limit, marker, expected = json.loads(sys.argv[1])
home = os.environ['HOME']
real = os.path.realpath
requested = os.path.normpath(os.path.expanduser(path))

def deny(reason):
    print(marker)
    print(reason if expected else json.dumps(dict(reason=reason)))
    sys.exit(0)

def identity(st):
    return [st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns]

def disk_name(target, st):
    if sys.platform != 'darwin' or not (stat.S_ISREG(st.st_mode) or stat.S_ISDIR(st.st_mode)):
        return target
    flags = os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY | getattr(os, 'O_EVTONLY', os.O_RDONLY)
    fd = os.open(target, flags)
    try:
        if not os.path.samestat(st, os.fstat(fd)):
            deny('unreadable')
        raw = fcntl.fcntl(fd, getattr(fcntl, 'F_GETPATH', 50), bytes(1024))
        return os.fsdecode(raw.split(bytes(1), 1)[0])
    finally:
        os.close(fd)

def under(target, root):
    if root == '/' or not os.path.isdir(root):
        return False
    ancestor = '/'.join(target.split('/')[:len(root.split('/'))])
    return os.path.samefile(root, ancestor)

def inspect():
    target = real(requested)
    st = os.lstat(target)
    if not os.path.samestat(os.stat(requested), st):
        deny('unreadable')
    roots = [home, '/tmp', '/private/tmp', os.environ.get('TMPDIR', '')]
    if cwd:
        roots.append(os.path.expanduser(cwd))
    real_home = real(home)
    candidates = [real(root) for root in roots if os.path.isabs(root)]
    moved = []
    for name in protected:
        place = os.path.join(real_home, name)
        destination = real(place)
        if destination != place:
            moved.append(destination)
    try:
        disk = disk_name(target, st)
    except PermissionError:
        disk = None
    location = dict(requested=requested, real=target, disk=disk,
                    homes=[home, real_home], places=moved, regular=stat.S_ISREG(st.st_mode),
                    roots=[root for root in candidates if under(target, root)],
                    device=st.st_dev, inode=st.st_ino)
    scope = hashlib.sha256(json.dumps(location, sort_keys=True).encode()).hexdigest()
    return dict(location, scope=scope, identity=identity(st), size=st.st_size, modified=st.st_mtime)

def read():
    checked = inspect()
    encoded = json.dumps(checked, sort_keys=True)
    if not expected:
        print(marker)
        print(encoded)
        return
    scope, version = expected.split(':')
    if checked['scope'] != scope or not checked['regular']:
        deny('unreadable')
    if checked['size'] > limit:
        deny('too_large')
    if hashlib.sha256(encoded.encode()).hexdigest() != version:
        deny('unreadable')
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY
    folder = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
    parts = checked['real'].split('/')[1:]
    for part in parts[:-1]:
        parent = folder
        folder = os.open(part, flags | os.O_DIRECTORY, dir_fd=parent)
        os.close(parent)
    fd = os.open(parts[-1], flags, dir_fd=folder)
    if identity(os.fstat(fd)) != checked['identity'] or inspect() != checked:
        deny('unreadable')
    with os.fdopen(fd, 'rb') as f:
        data = f.read(checked['size'])
        if len(data) != checked['size'] or identity(os.fstat(fd)) != checked['identity'] or inspect() != checked:
            deny('unreadable')
    print(marker)
    print('ok', flush=True)
    sys.stdout.buffer.write(data)

try:
    read()
except (FileNotFoundError, NotADirectoryError):
    deny('not_found')
except OSError:
    deny('unreadable')
`

export function phoneReadScript(path: string, cwd: string | undefined, limit: number, marker: string, expected?: string): string {
    const protectedNames = [...PROTECTED_IN_HOME, 'Library/Application Support/CLI Manager']
    const args = JSON.stringify([path, cwd, protectedNames, limit, marker, expected])
    return [
        `failed() { printf '%s\\n' ${shQuote(marker)} "$1"; exit 0; }`,
        'py=$(command -v python3) || failed no_python',
        'if [ "$(uname -s)" = Darwin ] && [ "$py" -ef /usr/bin/python3 ]; then',
        '    tools=$(xcode-select -p 2>/dev/null) || failed no_python',
        '    [ -x "$tools/usr/bin/python3" ] || failed no_python',
        'fi',
        `"$py" -I -S -c ${shQuote(readOnHost)} ${shQuote(args)} || case $? in`,
        '    126|127) failed no_python ;;',
        '    *) failed unreadable ;;',
        'esac'
    ].join('\n')
}

export function phoneHostBytes(copy: Buffer | null, size: number): Buffer | PhoneFileRefusal {
    if (!copy) return 'unreachable'
    const newline = copy.indexOf(10)
    if (newline < 0 || newline > 32) return 'unreadable'
    const status = copy.toString('ascii', 0, newline)
    if (status === 'no_python' || status === 'too_large' || status === 'not_found' || status === 'not_a_file') return status
    const bytes = copy.subarray(newline + 1)
    return status === 'ok' && bytes.length === size ? bytes : 'unreadable'
}

type HostCheck =
    | { ok: true; real: string; size: number; modifiedAt: string; fingerprint: string }
    | { ok: false; reason: PhoneFileRefusal }

export function phoneHostCheck(probe: Buffer, limit: number): HostCheck {
    const invalid = { ok: false, reason: 'unreadable' } as const
    const text = probe.toString('utf8').trimEnd()
    try {
        if (text === 'no_python' || text === 'unreadable') return { ok: false, reason: text }
        const { reason, real, disk, requested, homes, roots, places, regular, size, modified, scope } = JSON.parse(text)
        if (reason === 'not_found') return { ok: false, reason }
        const valid = (item: unknown) => typeof item === 'string' && usablePath(item) === item
        const resolved = disk === null ? [real] : [real, disk]
        if (!valid(requested) || homes.length !== 2 || ![resolved, homes, roots, places].every(list => Array.isArray(list) && list.every(valid))) return invalid
        if (!resolved.every(name => withinRoots(name, roots))) return { ok: false, reason: 'outside_roots' }
        if ([requested, ...resolved].some(name => isProtectedPath(name, homes, places))) return { ok: false, reason: 'protected' }
        if (disk === null) return invalid
        if (regular !== true) return { ok: false, reason: 'not_a_file' }
        if (!/^[a-f0-9]{64}$/.test(scope) || !Number.isSafeInteger(size) || size < 0 || !Number.isFinite(modified)) return invalid
        if (size > limit) return { ok: false, reason: 'too_large' }
        return { ok: true, real, size, modifiedAt: new Date(modified * 1000).toISOString(), fingerprint: scope + ':' + createHash('sha256').update(text).digest('hex') }
    } catch {
        return invalid
    }
}
