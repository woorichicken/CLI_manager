import { lstat, readlink, realpath } from 'fs/promises'
import path from 'path'
import type { GitRunner } from './pluginInstall'

export const TREE_HINT = 'Could not identify the ref and folder. Use a GitHub link with the commit.'
export const OUTSIDE_LINK = 'A symbolic link points outside the plugin folder'
export const OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

export function validSubdir(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 4096 && !/[\\:\x00-\x1f\x7f]/.test(value)
        && value.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')
}

/** Split before decoding: a single URL component must remain a single directory name. */
export function treePath(parts: string[]): string | null {
    try {
        const names = parts.map(part => decodeURIComponent(part))
        const tail = names.join('/')
        return names.some(name => name.includes('/')) || !validSubdir(tail) ? null : tail
    } catch {
        return null
    }
}

/** A slash in a pasted tree link can be part of a branch or tag. Only Git knows the boundary. */
export async function resolveTreeLink(git: GitRunner, cwd: string, tail: string): Promise<{ commit: string; subdir?: string }> {
    const branch = 'refs/remotes/origin/'
    const tag = 'refs/tags/'
    const qualified = /^refs\/(heads|tags)\//.exec(tail)
    const kinds = qualified ? [qualified[1] === 'heads' ? branch : tag] : [branch, tag]
    const name = tail.slice(qualified?.[0].length ?? 0)
    const refs = new Set((await git(['for-each-ref', '--format=%(refname)', ...kinds], cwd)).split('\n'))
    const commitOf = async (ref: string) => {
        const commit = (await git(['rev-parse', '--verify', '--quiet', ref + '^{commit}'], cwd)).trim()
        if (!OBJECT_ID.test(commit)) throw Error(TREE_HINT)
        return commit
    }
    // Preserve whole-repository links, including a branch with a tag of the same name.
    for (const kind of kinds) {
        if (refs.has(kind + name)) return { commit: await commitOf(kind + name) }
    }

    let match: { commit: string; subdir?: string } | undefined
    for (let slash = name.indexOf('/'); slash !== -1; slash = name.indexOf('/', slash + 1)) {
        for (const kind of kinds) {
            const ref = kind + name.slice(0, slash)
            if (!refs.has(ref)) continue
            const commit = await commitOf(ref)
            const subdir = name.slice(slash + 1)
            if (match && (match.commit !== commit || match.subdir !== subdir)) throw Error(TREE_HINT)
            match = { commit, subdir }
        }
    }
    if (match) return match
    const [first] = name.split('/')
    if (qualified || !/^[0-9a-f]{4,64}$/i.test(first)) throw Error(TREE_HINT)
    const ids = await git(['rev-parse', '--disambiguate=' + first], cwd)
    for (const commit of ids.split('\n')) {
        if (!OBJECT_ID.test(commit) || (await git(['cat-file', '-t', commit], cwd)).trim() !== 'commit') continue
        if (match) throw Error(TREE_HINT)
        match = { commit, subdir: name.slice(first.length + 1) || undefined }
    }
    if (!match) throw Error(TREE_HINT)
    return match
}

export async function folderTree(git: GitRunner, cwd: string, commit: string, subdir: string): Promise<string> {
    if ((await git(['cat-file', '-t', commit], cwd)).trim() !== 'commit') throw Error('No such commit')
    const tree = (await git(['rev-parse', '--verify', commit + ':' + subdir], cwd)).trim()
    if (!OBJECT_ID.test(tree) || (await git(['cat-file', '-t', tree], cwd)).trim() !== 'tree') throw Error('No such folder at this commit')
    return tree
}

async function targetParts(file: string): Promise<string[]> {
    const target = await readlink(file)
    if (path.isAbsolute(target)) throw Error(OUTSIDE_LINK)
    return target.split('/').reverse()
}

// Walk before resolving the final path. A link may never leave the folder, even temporarily.
// Let the volume decide which spellings refer to a link at each step.
async function checkLink(root: string, file: string): Promise<void> {
    const dirs = file.split('/').slice(0, -1)
    const link = path.join(root, file)
    const pending = await targetParts(link)
    let hops = 0
    while (pending.length) {
        const part = pending.pop()
        if (!part || part === '.') continue
        if (part === '..') {
            if (!dirs.length) throw Error(OUTSIDE_LINK)
            dirs.pop()
            continue
        }
        const next = path.join(root, ...dirs, part)
        const info = await lstat(next).catch(error => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        if (!info) {
            // A future component can itself become a link, so its depth is unknown.
            if (pending.includes('..')) throw Error(OUTSIDE_LINK)
            return
        }
        if (info.isSymbolicLink()) {
            if (++hops > 40) throw Error(OUTSIDE_LINK)
            pending.push(...await targetParts(next))
        } else {
            dirs.push(part)
        }
    }
    const resolved = await realpath(link)
    if (resolved !== root && !resolved.startsWith(root + path.sep)) throw Error(OUTSIDE_LINK)
}

/** Keep ancestor attributes in the index, but only materialize the plugin's own files. */
export async function checkoutFolder(git: GitRunner, staging: string, commit: string, subdir: string): Promise<string> {
    // Pass the same path bytes that identified the selected tree, including decomposed names.
    const config = ['-c', 'core.precomposeunicode=false']
    const folder = ':(literal)' + subdir + '/'
    await git([...config, 'read-tree', commit], staging)
    await git([...config, 'checkout', '--', folder], staging)
    const entries = await git([...config, 'ls-files', '--stage', '-z', '--', folder], staging)
    const root = await realpath(path.join(staging, subdir))
    for (const entry of entries.split('\0')) {
        if (!entry.startsWith('120000 ')) continue
        const file = entry.slice(entry.indexOf('\t') + 1)
        await checkLink(root, file.slice(subdir.length + 1))
    }
    return root
}
