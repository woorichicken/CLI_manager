import { REMOTE_TMUX_SOCKET } from '../shared/remoteSession'
import { MAX_SESSION_BYTES, MAX_SESSION_ROWS } from './transcript/opencodeStore'

/** The command lines sent for a session with no conversation: longer ones, and those past the count, are left out. */
export const FRONT_LINE_CHARS = 1024
export const FRONT_LINES = 16

export const remoteTranscriptProbe = String.raw`
import collections, contextlib, hashlib, json, os, pathlib, re, shutil, subprocess, sys

Path = pathlib.Path
home = Path.home()
uuid = re.compile(r'[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}')
rows, chunk, budget, tail = json.loads(sys.argv[1])
children = collections.defaultdict(list)
commands = {}
groups = {}
foreground = {}
opened = collections.defaultdict(list)
folders = {}

def command(args, check=True, env=None):
    return subprocess.run(args, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          timeout=5, check=check).stdout.decode('utf-8', 'replace').splitlines()

def pane(row):
    if row.get('pid'):
        return row['pid']
    tmux = row['tmux']
    args = ['tmux', '-u']
    if tmux['socket'] != 'default':
        args += ['-L', '${REMOTE_TMUX_SOCKET}']
    target = '=' + tmux['name']
    lines = command(args + ['list-panes', '-t', target, '-F', '#{pane_active} #{pane_pid} #{pane_title}'])
    if len(lines) == 1 and lines[0].isdigit():
        return int(lines[0])
    for line in lines:
        if line.startswith('1 '):
            pid, _, title = line[2:].partition(' ')
            row['title'] = title
            return int(pid)

def program(argv):
    if not argv:
        return ''
    exe = os.path.basename(argv[0])
    if exe in ('node', 'nodejs', 'bun') and len(argv) > 1:
        exe = os.path.basename(argv[1])
    if re.fullmatch(r'codex(?:\.js|-(?:aarch64|x86_64|arm64)[\w-]*)?', exe):
        return 'codex'
    if exe in ('opencode', 'opencode.exe'):
        return 'opencode'
    return 'agy' if exe == 'agy' else ''

def tree(root):
    queue = collections.deque([root])
    seen = set()
    while queue:
        pid = queue.popleft()
        if pid in seen or pid not in commands:
            continue
        seen.add(pid)
        if foreground[root] <= 0 or groups[pid] == foreground[root]:
            yield pid
        queue.extend(children[pid])

def descriptors(pids):
    if not pids:
        return
    lsof = shutil.which('lsof') or '/usr/sbin/lsof'
    if not os.path.exists(lsof):
        for pid in pids:
            root = Path('/proc') / str(pid)
            with contextlib.suppress(OSError):
                folders[pid] = os.readlink(root / 'cwd')
                for fd in (root / 'fd').iterdir():
                    with contextlib.suppress(OSError):
                        opened[pid].append(Path(os.readlink(fd)))
        return
    pid = fd = None
    env = dict(os.environ, LC_ALL='en_US.UTF-8' if sys.platform == 'darwin' else 'C.UTF-8')
    for line in command([lsof, '-nP', '-p', ','.join(map(str, pids)), '-Ffn'], check=False, env=env):
        if line.startswith('p'):
            pid = int(line[1:])
        elif line.startswith('f'):
            fd = line[1:]
        elif line.startswith('n/') and pid in pids:
            if fd == 'cwd':
                folders[pid] = line[1:]
            elif fd and fd.isdigit():
                opened[pid].append(Path(line[1:]))

def codex(pid):
    matches = set()
    for file in opened[pid]:
        if not file.match('sessions/????/??/??/rollout-*.jsonl') or not file.is_file():
            continue
        with file.open('rb') as stream:
            head = stream.readline(256 * 1024)
        try:
            entry = json.loads(head)
        except ValueError:
            continue
        meta = entry.get('payload') or {}
        if entry.get('type') != 'session_meta' or meta.get('source', 'cli') not in ('cli', 'vscode'):
            continue
        if meta.get('originator') not in (None, 'codex-tui', 'codex_cli_rs', 'codex_vscode'):
            continue
        key = meta.get('id', '')
        if uuid.fullmatch(key) and re.search('-' + key + r'(?:_.*)?\.jsonl$', file.name):
            cwd = meta.get('cwd')
            matches.add((key, file, cwd if isinstance(cwd, str) else ''))
    if len(matches) == 1:
        return matches.pop()

def agy(pid):
    locks = {f for f in opened[pid] if f.parent.name == 'presence' and f.suffix == '.lock' and uuid.fullmatch(f.stem)}
    if len(locks) == 1:
        lock = locks.pop()
        return lock.stem, lock.parent.parent / 'brain' / lock.stem / '.system_generated/logs/transcript_full.jsonl', ''

def store(pid):
    args = commands[pid]
    owners = [pid]
    if '--standalone' in args:
        owners += [p for p in children[pid] if program(commands[p]) == 'opencode' and '--stdio' in commands[p]]
    files = {file for p in owners for file in opened[p] if file.suffix == '.db'}
    if files:
        preferred = {f for f in files if f.parent.name == 'opencode'} or files
        return preferred.pop() if len(preferred) == 1 else None
    if any(a in ('--standalone', '--server') or a.startswith('--server=') for a in args):
        return None
    data = Path(os.getenv('XDG_DATA_HOME') or home / '.local/share')
    return data / 'opencode' / (os.getenv('OPENCODE_DB') or 'opencode.db')

def terminal_title(name):
    # OpenCode cuts a long title by UTF-16 units, where an emoji is two; half of one reaches the terminal as U+FFFD
    units = name.encode('utf-16-le', 'surrogatepass')
    return 'OC | ' + (name if len(units) <= 80 else units[:74].decode('utf-16-le', 'replace') + '…')

def selected(db, tables, pid, title):
    sources = []
    if 'session_v2' in tables:
        sources.append(('session_v2', ''))
    if 'session' in tables:
        sources.append(('session', ' AND id NOT IN (SELECT id FROM session_v2)' if sources else ''))
    matches = []
    for table, exclude in sources:
        if title.startswith('OC | ') and folders.get(pid):
            query = 'SELECT id, title, revert FROM ' + table + ' WHERE parent_id IS NULL AND directory = ?' + exclude
            for key, name, revert in db.execute(query, (folders[pid],)):
                if name and title == terminal_title(name):
                    matches.append((table, key, revert))
        elif not title.startswith('OC | '):
            named = re.search(r'(?:^|\s)(?:-s |--session[ =])(ses_[a-zA-Z0-9]{1,64})(?:\s|$)', ' '.join(commands[pid]))
            if named:
                query = 'SELECT id, revert FROM ' + table + ' WHERE id = ? AND parent_id IS NULL' + exclude
                matches.extend((table, key, revert) for key, revert in db.execute(query, (named[1],)))
    if len(matches) == 1 and re.fullmatch('ses_[a-zA-Z0-9]{1,64}', matches[0][1]):
        return matches[0]

def snapshot(row, pid):
    import sqlite3
    file = store(pid)
    if not file or not file.is_file():
        return
    title = row.get('title') or ''
    # /new leaves --session on the command line. Never reopen it behind an empty composer.
    if row.get('opencodeHome') and not title.startswith('OC | '):
        return
    with contextlib.closing(sqlite3.connect(file.as_uri() + '?mode=ro', uri=True, timeout=0.25)) as db:
        db.execute('BEGIN')
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        found = selected(db, tables, pid, title)
        if not found:
            return
        table, key, revert = found
        v2 = table == 'session_v2'
        messages, parts = ('session_message', 'session_part') if v2 else ('message', 'part')
        stats = []
        for source in [messages] + ([parts] if parts in tables else []):
            stats.append(db.execute('SELECT count(*), max(time_updated) FROM ' + source + ' WHERE session_id=?', (key,)).fetchone())
        version = hashlib.sha256(json.dumps([table, key, revert, stats]).encode()).hexdigest()
        if row.get('version') == version and row['known'] == key and row['offset']:
            return key, version, None
        if sum(s[0] for s in stats) > ${MAX_SESSION_ROWS}:
            return
        if not row.get('fetchSnapshot'):
            return key, version, b''
        size = sum(db.execute('SELECT coalesce(sum(length(CAST(data AS BLOB))),0) FROM ' + source + ' WHERE session_id=?', (key,)).fetchone()[0]
                   for source in [messages, parts] if source in tables)
        if size > ${MAX_SESSION_BYTES}:
            return
        blocks = collections.defaultdict(list)
        if parts in tables:
            order = 'message_id, ordinal' if v2 else 'time_created, id'
            for mid, data in db.execute('SELECT message_id, data FROM ' + parts + ' WHERE session_id=? ORDER BY ' + order, (key,)):
                blocks[mid].append(json.loads(data))
        boundary = (json.loads(revert) if revert else {}).get('messageID')
        query = ('SELECT id, data, type, time_created FROM session_message WHERE session_id=? ORDER BY seq' if v2
                 else 'SELECT id, data, NULL, time_created FROM message WHERE session_id=? ORDER BY time_created, id')
        result = []
        for mid, data, kind, created in db.execute(query, (key,)):
            if mid == boundary:
                break
            result.append([mid, json.loads(data), blocks.get(mid), kind, created])
        # half an emoji, where a text was cut, has no UTF-8 of its own: it goes escaped, as JSON may have it
        data = json.dumps([key, result], ensure_ascii=False, separators=(',', ':')).encode('utf-8', 'backslashreplace')
        if len(data) <= ${MAX_SESSION_BYTES}:
            return key, version, data

def frame(row, agent='-', key='-', version='-', size=0, offset=0, data=b'', codex_home='', codex_cwd='', from_tail=False):
    if key == '-':
        lines = [line for line in (' '.join(commands[pid]) for pid in row['tree']) if len(line) <= ${FRONT_LINE_CHARS}]
        data = '\n'.join(lines[:${FRONT_LINES}]).encode()
        size = len(data)
    header = '@@ %s %s %s %d %d %d %s' % (row['sessionId'], agent, key, size, offset, len(data), version)
    if codex_home:
        header += ' ' + os.fsencode(codex_home).hex()
    if codex_cwd:
        header += ' cwd=' + codex_cwd.encode('utf-8', 'replace').hex()
    if from_tail:
        header += ' tail'
    if row.get('code'):
        status = code_exit(row['code'])
        if status is not None:
            header += ' exit=%d' % status
    header += '\n'
    sys.stdout.buffer.write(header.encode())
    sys.stdout.buffer.write(data)

def claude_folder(pid):
    # an account of agent-swap runs with a folder of its own; nothing else of the environment is looked at
    usual = Path(os.getenv('CLAUDE_CONFIG_DIR') or home / '.claude')
    registry = Path('sessions') / (str(pid) + '.json')
    if (usual / registry).is_file() or not any(os.path.basename(word) in ('claude', 'claude.js', 'cli.js') for word in commands[pid][:2]):
        return usual
    for line in command(['ps', 'eww', '-o', 'command=', '-p', str(pid)], check=False):
        for folder in re.findall(r'(?:^|\s)CLAUDE_CONFIG_DIR=(.*?)(?=\s[A-Za-z_][A-Za-z0-9_]*=|$)', line):
            if (Path(folder) / registry).is_file():
                usual = Path(folder)
    return usual

def copy(row):
    global budget
    for pid in row['tree']:
        cwd = ''
        agent = program(commands[pid])
        config = claude_folder(pid)
        registry = config / 'sessions' / (str(pid) + '.json')
        if agent and not files_available:
            return
        if not agent and registry.is_file():
            entry = json.loads(registry.read_bytes())
            key = entry.get('sessionId', '')
            if str(entry.get('entrypoint') or '').startswith('sdk') or not uuid.fullmatch(key):
                continue
            agent = 'claude'
            file = next((config / 'projects').glob('*/' + key + '.jsonl'), None)
        elif agent == 'opencode':
            if any(arg in ('serve', 'run') for arg in commands[pid][1:3]):
                continue
            result = snapshot(row, pid)
            if not result:
                if any(program(commands[child]) == agent for child in children[pid]):
                    continue
                return frame(row)
            key, version, data = result
            if data is None:
                return frame(row, agent, key, version, row['offset'], row['offset'])
            return frame(row, agent, key, version, len(data), 0, data)
        elif agent:
            result = codex(pid) if agent == 'codex' else agy(pid)
            if not result:
                if any(program(commands[child]) == agent for child in children[pid]):
                    continue
                return frame(row) if pid in folders or pid in opened else None
            key, file, cwd = result
        else:
            continue
        if not file or not file.is_file():
            return frame(row, agent, key)
        with file.open('rb') as stream:
            info = os.fstat(stream.fileno())
            size = info.st_size
            version = str(info.st_ino)
            offset = row['offset']
            if (row['known'] != key or row.get('agent', 'claude') != agent
                    or row.get('version', version) != version or offset > size):
                offset = 0
            from_tail = not offset and size > tail
            if from_tail:
                offset = size - tail
            stream.seek(offset)
            data = stream.read(min(chunk, budget, size - offset))
            budget -= len(data)
            return frame(row, agent, key, version, size, offset, data, file.parents[4] if agent == 'codex' else '', cwd, from_tail)
    frame(row)

for line in command(['ps', '-axww', '-o', 'pid=,ppid=,pgid=,tpgid=,args='], check=False):
    fields = line.split()
    if len(fields) < 5 or not all(f.lstrip('-').isdigit() for f in fields[:4]):
        continue
    pid, parent, group, front = map(int, fields[:4])
    commands[pid] = fields[4:]
    groups[pid] = group
    foreground[pid] = front
    children[parent].append(pid)

ready = []
for row in rows:
    try:
        root = pane(row)
        if root in commands:
            row['tree'] = list(tree(root))
            ready.append(row)
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        continue
try:
    descriptors({p for row in ready for p in row['tree'] if program(commands[p])})
    files_available = True
except (OSError, ValueError, subprocess.SubprocessError):
    files_available = False
for row in ready:
    try:
        copy(row)
    except Exception:
        continue
`
