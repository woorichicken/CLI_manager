import { isUtf8 } from 'buffer'
import { execFile, spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { realpath } from 'fs/promises'
import { basename, isAbsolute } from 'path'
import { promisify } from 'util'
import type { RemoteCodePreview } from '../shared/remoteSession'

const run = promisify(execFile)
const MiB = 1024 * 1024
const LIMIT = 128 * MiB
const options = ['--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false']
function gitOptions(cwd: string) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
    return { cwd, env: { ...env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' } }
}
async function git(cwd: string, ...args: string[]): Promise<string> {
    const { stdout } = await run('git', [...options, ...args], { ...gitOptions(cwd), encoding: 'buffer', timeout: 30_000, maxBuffer: 16 * MiB })
    if (!isUtf8(stdout)) throw new Error('Invalid Git path')
    return stdout.toString()
}

function protectedName(name: string): boolean {
    if (/^\.env(?:\.|$)/i.test(name)) return !/\.(?:example|sample|template)$/i.test(name)
    return /^id_(?:rsa|dsa|ecdsa|ed25519)$|\.(?:pem|p12|pfx|key)$/i.test(name)
}

// Resolve from Git alone. A link in the middle can change where a later ".." goes.
function insideProject(path: string, links: Map<string, string>): boolean {
    const stack: string[] = []
    const pending = path.split('/').reverse()
    let hops = 0
    while (pending.length) {
        const part = pending.pop()!
        if (!part || part === '.') continue
        if (part === '..') {
            if (!stack.pop()) return false
            continue
        }
        stack.push(part)
        const target = links.get(stack.join('/'))
        if (target === undefined) continue
        if (!target || target.startsWith('/') || target.includes('\0') || ++hops > 40) return false
        stack.pop()
        pending.push(...target.split('/').reverse())
    }
    return true
}

interface Entry { path: string; oid: string; size: number; executable: boolean; link?: string }

export async function remoteCodePlan(cwd: string): Promise<{ preview: RemoteCodePreview; files: Entry[] } | null> {
    try {
        if (!isAbsolute(cwd)) return null
        const root = await realpath(cwd)
        const [top, commit] = (await git(root, 'rev-parse', '--show-toplevel', '--verify', 'HEAD^{commit}')).split('\n')
        if (top !== root || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) return null
        const [status, tree] = await Promise.all([
            git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all'),
            git(root, 'ls-tree', '-rlz', commit)
        ])
        const entries = status.split('\0')
        let changes = 0
        for (let i = 0; i < entries.length - 1; i++) {
            changes++
            if (/[RC]/.test(entries[i].slice(0, 2))) i++
        }
        const links = new Map<string, string>()
        const rows: Entry[] = []
        for (const row of tree.split('\0')) {
            if (!row) continue
            const tab = row.indexOf('\t')
            const [mode, , oid, size] = row.slice(0, tab).split(/ +/)
            const path = row.slice(tab + 1)
            if (mode === '120000' && !protectedName(basename(path))) links.set(path, await git(root, 'cat-file', 'blob', oid))
            rows.push({ path, oid, size: Number(size), executable: mode === '100755', link: links.get(path) })
        }
        const excluded: string[] = []
        const files = rows.filter(({ path, size, link }) => {
            if (Number.isFinite(size) && !protectedName(basename(path)) && (link === undefined || insideProject(path, links))) return true
            excluded.push(path)
            return false
        })
        const bytes = files.reduce((sum, file) => sum + file.size, 0)
        const problem = bytes > LIMIT ? `This commit is ${Math.ceil(bytes / MiB)} MiB. The limit is ${LIMIT / MiB} MiB.` : undefined
        return { preview: { commit, changes, excluded, id: randomUUID(), problem }, files }
    } catch {
        return null
    }
}

export async function remoteCodePreview(cwd: string): Promise<RemoteCodePreview | null> {
    return (await remoteCodePlan(cwd))?.preview ?? null
}

// git archive can substitute or drop tracked bytes via .gitattributes. Stream the original blobs.
export async function* remoteCodeSnapshot(cwd: string, files: Entry[]) {
    yield Buffer.from(JSON.stringify(files) + '\n')
    const child = spawn('git', [...options, 'cat-file', '--batch'], { ...gitOptions(cwd), stdio: ['pipe', 'pipe', 'ignore'] })
    const done = new Promise<boolean>(resolve => {
        child.on('error', () => resolve(false))
        child.on('close', status => resolve(status === 0))
    })
    try {
        child.stdin.on('error', () => {}).end(files.filter(f => !f.link).map(f => f.oid + '\n').join(''))
        yield* child.stdout
        if (!await done) throw new Error('Could not read the committed project files.')
    } finally {
        if (child.exitCode === null) child.kill()
    }
}
