/** Leaves `py` empty when no Python runs there: without Apple's developer tools, macOS answers /usr/bin/python3 with an install dialog on that Mac's screen. */
export const FIND_PYTHON = [
    'py=$(command -v python3 2>/dev/null)',
    'if [ "$(uname -s)" = Darwin ] && [ "$py" -ef /usr/bin/python3 ]; then',
    '  tools=$(xcode-select -p 2>/dev/null) && [ -x "$tools/usr/bin/python3" ] || py=',
    'fi'
].join('\n')

/**
 * Finds the SKILL.md files Codex would, in its order, and sends the head of each. What a head means is read on this
 * Mac (chatCommands.ts). `whole` turns false when a limit or an unreadable file left something out.
 */
export const remoteCodexSkillsProbe = String.raw`
import errno, itertools, json, os, signal, stat, sys, time

mark, project, named, limits = json.loads(sys.argv[1])
signal.alarm(int(limits['seconds']) + 4)
deadline = time.monotonic() + limits['seconds']
home = os.environ.get('HOME') or os.path.expanduser('~')
whole = True
skills = []
seen = {}

def spend(what, count=1):
    global whole
    limits[what] -= count
    if limits[what] < 0 or time.monotonic() >= deadline:
        whole = False
        return False
    return True

def look(path, follow=True):
    global whole
    try:
        return os.stat(path, follow_symlinks=follow)
    except OSError as error:
        if error.errno not in (errno.ENOENT, errno.ENOTDIR, errno.ELOOP):
            whole = False

def read(folder, file):
    global whole
    if not spend('skills'):
        return
    try:
        with open(os.open(file, os.O_RDONLY | os.O_NONBLOCK | os.O_NOCTTY), 'rb') as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                return
            head = stream.read(limits['head'])
    except OSError:
        whole = False
        return
    end = head.find(b'\n---', head.find(b'\n') + 1)
    if end >= 0:
        head = head[:end + 4]
    if spend('bytes', len(head)):
        skills.append([folder, head.decode('utf-8', 'replace')])

def walk(folder, level):
    global whole
    found = look(folder)
    if not found or not stat.S_ISDIR(found.st_mode):
        return
    here = (found.st_dev, found.st_ino)
    file = os.path.join(folder, 'SKILL.md')
    own = look(file, False) if level else None
    if own and stat.S_ISREG(own.st_mode):
        name = os.path.basename(folder)
        if (here, name) not in seen:
            seen[here, name] = level
            read(name, file)
        return
    if level >= limits['depth'] or seen.get(here, limits['depth']) <= level:
        return
    seen[here] = level
    try:
        with os.scandir(folder) as entries:
            names = sorted(entry.name for entry in itertools.islice(entries, max(limits['entries'], 0) + 1))
    except OSError:
        whole = False
        return
    for name in names:
        if not spend('entries'):
            return
        if not name.startswith('.') and name.lower() != 'synced':
            walk(os.path.join(folder, name), level + 1)

def projects(folder):
    if folder == '~' or folder.startswith('~/'):
        folder = home + folder[1:]
    if not folder.startswith('/'):
        return []
    folder = folder.rstrip('/') or '/'
    chain = []
    for _ in range(20):
        chain.append(os.path.dirname(chain[-1]) if chain else folder)
        if os.path.exists(os.path.join(chain[-1], '.git')):
            return chain
        if chain[-1] in ('/', home):
            break
    return [folder]

def logs(folder):
    return os.path.realpath(os.path.join(folder, 'sessions'))

codex = os.environ.get('CODEX_HOME') or os.path.join(home, '.codex')
# named after where the log really is: a home that only links its sessions there is still the login shell's
if named and logs(named) != logs(codex):
    codex = named
roots = [os.path.join(folder, kind) for folder in projects(project) for kind in ('.agents', '.codex')]
for root in roots + [os.path.join(home, '.agents'), codex]:
    walk(os.path.join(root, 'skills'), 0)
walk(os.path.join(codex, 'skills', '.system'), 0)
answer = json.dumps([home, whole, skills], ensure_ascii=False)
sys.stdout.buffer.write((mark + '\n' + answer + '\n').encode('utf-8', 'backslashreplace'))
`
