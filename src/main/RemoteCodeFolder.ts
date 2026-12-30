import { shQuote, type RemoteCode } from '../shared/remoteSession'

const codeFolder = String.raw`
def code_dir(stack, parent, name, create=False):
    import os
    if create:
        try:
            os.mkdir(name, 0o700, dir_fd=parent)
        except FileExistsError:
            pass
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    stack.callback(os.close, fd)
    return fd

def code_folder(stack, code, create=False):
    import os, re
    for key in ('id', 'owner'):
        if not re.fullmatch(r'[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}', code[key]):
            raise ValueError()
    home = os.environ['HOME']
    if not os.path.isabs(home):
        raise ValueError()
    parent = code_dir(stack, None, os.path.realpath(home))
    for name in ('.climanager', 'work'):
        parent = code_dir(stack, parent, name, create)
    if create:
        os.mkdir(code['id'], 0o700, dir_fd=parent)
    session = code_dir(stack, parent, code['id'])
    if create:
        os.mkdir('project', 0o700, dir_fd=session)
    return session, code_dir(stack, session, 'project')
`

const createFolder = String.raw`
import contextlib, gzip, json, os, sys, time

last = time.monotonic()
def progress():
    global last
    if time.monotonic() - last >= 5:
        print('unpacking', flush=True)
        last = time.monotonic()


def reject(reason, index):
    while stream.read(65536):
        progress()
    print('code-' + reason, index)
    sys.exit(1)

def put(parent, name, size, executable):
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
    with os.fdopen(os.open(name, flags, 0o700 if executable else 0o600, dir_fd=parent), 'wb') as f:
        while size:
            data = stream.read(min(size, 65536))
            if not data:
                raise EOFError()
            f.write(data)
            size -= len(data)
            progress()

code = json.loads(sys.argv[1])
os.umask(0o077)
with contextlib.ExitStack() as stack, gzip.GzipFile(fileobj=sys.stdin.buffer) as stream:
    files = json.loads(stream.readline())
    session, project = code_folder(stack, code, True)
    directories = set()
    for index, entry in sorted(enumerate(files), key=lambda item: 'link' in item[1]):
        *parts, name = entry['path'].split('/')
        if any(part.lower() in ('', '.', '..', '.git') for part in [*parts, name]):
            raise ValueError()
        with contextlib.ExitStack() as parents:
            directory = project
            try:
                for depth, part in enumerate(parts, 1):
                    prefix = tuple(parts[:depth])
                    if prefix not in directories:
                        os.mkdir(part, 0o700, dir_fd=directory)
                        directories.add(prefix)
                    directory = code_dir(parents, directory, part)
                if 'link' in entry:
                    target = entry['link']
                    dest = os.path.normpath(os.path.join(*parts, target))
                    if os.path.isabs(dest) or dest.split('/')[0] == '..':
                        reject('outside', index)
                    os.symlink(target, name, dir_fd=directory)
                else:
                    header = '%s blob %d\n' % (entry['oid'], entry['size'])
                    if stream.readline() != header.encode():
                        raise ValueError()
                    put(directory, name, entry['size'], entry['executable'])
                    if stream.read(1) != b'\n':
                        raise ValueError()
            except FileExistsError:
                reject('conflict', index)
        progress()
    if stream.read(1):
        raise ValueError()
    os.fchdir(project)
    root = os.getcwd()
    for index, entry in enumerate(files):
        if 'link' in entry:
            resolved = os.path.realpath(os.path.join(root, entry['path']))
            if os.path.commonpath([root, resolved]) != root:
                reject('outside', index)
            progress()
    with open('owner', 'xb', opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW, 0o600, dir_fd=session)) as f:
        f.write((code['owner'] + '\n').encode())
print('created')
`

export function remoteCodeCreate(code: RemoteCode): string {
    const marker = JSON.stringify({ id: code.id, owner: code.owner })
    return `python3 -I -B -S -c ${shQuote(codeFolder + createFolder)} ${shQuote(marker)} 2>/dev/null`
}

export const remoteCodeResultProbe = codeFolder + String.raw`
def code_exit(code):
    import contextlib, os, re, stat
    def read(name):
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=session)
        with os.fdopen(fd, 'rb') as f:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError()
            return f.read(38)
    if not code:
        return None
    try:
        with contextlib.ExitStack() as stack:
            session, _ = code_folder(stack, code)
            if read('owner') == (code['owner'] + '\n').encode():
                value = read('exit')
                if re.fullmatch(rb'[0-9]{1,3}\n?', value) and int(value) <= 255:
                    return int(value)
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None
`
