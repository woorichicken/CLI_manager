import { execFile } from 'child_process'
import { randomBytes } from 'crypto'
import { constants } from 'fs'
import { cp, lstat, mkdir, open, readdir, realpath, rm, stat, type FileHandle } from 'fs/promises'
import path from 'path'
import type { PluginInstallFile, PluginInstallPreview, PluginManifest, PluginPreviewResult, PluginRecord, PluginSource } from '../../shared/plugins'
import { PLUGIN_GITHUB_SPEC_HINT, PLUGIN_MANIFEST_FILE } from '../../shared/plugins'
import { checkoutFolder, folderTree, OBJECT_ID, OUTSIDE_LINK, resolveTreeLink, TREE_HINT, treePath, validSubdir } from './pluginTree'
import { parsePluginManifest } from './pluginManifest'

/**
 * Installing a plugin (decision 0016): a folder used where it is, or `owner/repo@ref` cloned with the person's own
 * `git` and pinned to one commit. Nothing is kept before the person approves what they were shown; a failed or
 * cancelled install throws its candidate away and leaves what was there. No `npm install`, no build, no script.
 *
 * No Electron here: the unit test runs it on Node against local Git repositories.
 */

const MAX_FILES = 5_000
const MAX_TOTAL_BYTES = 200 * 1024 * 1024
const MAX_DIFF_CHARS = 200_000
const MAX_MANIFEST_BYTES = 256 * 1024
const NOT_A_PLAIN_MANIFEST = `${PLUGIN_MANIFEST_FILE} must be a plain file in the plugin's folder`
const PREVIEW_TTL_MS = 15 * 60_000
const GIT_TIMEOUT_MS = 120_000

const REPO = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/

function validRepo(repo: string): boolean {
    const match = REPO.exec(repo)
    return !!match && match[2] !== '.' && match[2] !== '..'
}

export interface GithubSpec {
    repo: string
    ref: string | null
}

/** The part after `github.com/` of a link copied from the browser, the clone box or SSH — `null` when it is not GitHub. */
function githubPathOf(raw: string): string | null {
    const ssh = /^(?:ssh:\/\/)?git@github\.com[:/](.+)$/i.exec(raw)
    if (ssh) return ssh[1]
    const web = /^(?:(?:https?|git):\/\/)?(?:www\.)?github\.com\/(.+)$/i.exec(raw)
    return web ? web[1] : null
}

/**
 * `owner/repo`, `owner/repo@ref`, `github:owner/repo`, or any github.com link a person copies: the repository page,
 * `…/tree/<branch>`, `…/commit/<sha>`, `…/releases/tag/<tag>`, `…/blob/<ref>/<file>`, the clone address (`.git`,
 * `git@github.com:…`), with `?tab=…` or `#readme` on the end. Any other page of the repository means the repository.
 */
export function parseGithubSpec(value: unknown): GithubSpec | null {
    const spec = githubInput(value)
    return spec && { repo: spec.repo, ref: spec.ref }
}

type GithubInput = GithubSpec & { treeLink?: boolean; subdir?: string }

function githubInput(value: unknown): GithubInput | null {
    if (typeof value !== 'string') return null
    let raw = value.trim().replace(/^github:/i, '')
    const linked = githubPathOf(raw)
    if (linked !== null) {
        const address = linked.replace(/[?#].*$/, '').replace(/\/+$/, '')
        const parts = address.split('/').filter(Boolean)
        if (parts.length < 2) return null
        const [owner, name, page, ...rest] = parts
        if (page === 'tree' && rest.length) {
            const repo = owner + '/' + name.replace(/\.git$/i, '')
            // Keep empty components inside a folder path so validation can reject them.
            const tail = address.replace(/^\/*[^/]+\/+[^/]+\/+tree\/+/, '')
            const ref = treePath(tail.split('/'))
            if (!ref || !validRepo(repo)) return null
            return { repo, ref, treeLink: true }
        }
        const ref =
            page === 'commit' && rest.length ? rest.join('/')
            : page === 'blob' && rest.length ? rest[0]
            : page === 'releases' && rest[0] === 'tag' && rest[1] ? rest[1]
            : null
        raw = `${owner}/${name.replace(/\.git$/i, '')}${ref ? `@${ref}` : ''}`
    }
    const at = raw.indexOf('@')
    const repo = (at < 0 ? raw : raw.slice(0, at)).replace(/\.git$/i, '')
    const ref = at < 0 ? null : raw.slice(at + 1)
    if (!validRepo(repo)) return null
    if (ref !== null && (!REF.test(ref) || ref.includes('..') || ref.endsWith('/') || ref.endsWith('.lock'))) return null
    return { repo, ref }
}

export interface PluginPin {
    id: string
    repo: string
    commit: string
    subdir?: string
}

export function validPluginPin(value: unknown): value is PluginPin {
    if (!value || typeof value !== 'object') return false
    const { id, repo, commit, subdir } = value as Partial<PluginPin>
    return typeof id === 'string' && /^[a-z0-9][a-z0-9-]{1,39}$/.test(id)
        && typeof repo === 'string' && parseGithubSpec(repo)?.repo === repo
        && typeof commit === 'string' && OBJECT_ID.test(commit)
        && (subdir === undefined || validSubdir(subdir))
}

function cloneProblem(error: unknown): string {
    const message = error instanceof Error ? error.message : ''
    if (/repository .*not found|repository not found|does not exist/i.test(message)) return 'Repository not found'
    if (/authentication failed|could not read username|permission denied/i.test(message)) return 'Git needs access on that Mac'
    if (/could not resolve host|failed to connect/i.test(message)) return 'Cannot reach GitHub'
    return 'Git could not download the repository'
}

export type GitRunner = (args: string[], cwd: string) => Promise<string>

/** The person's own `git`, with the places a Finder launch's PATH lacks; never asks for a password. */
export const runGit: GitRunner = (args, cwd) =>
    new Promise((resolve, reject) => {
        const env = {
            ...process.env,
            PATH: [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(':'),
            GIT_TERMINAL_PROMPT: '0'
        }
        // a hook of the person's own config does not run on a plugin's checkout
        execFile('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, env, timeout: GIT_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
            if (error) reject(new Error((stderr || error.message).trim().split('\n').slice(-3).join(' ').slice(0, 400)))
            else resolve(stdout)
        })
    })

export interface InstallPaths {
    /** where approved GitHub plugins live: `<root>/<id>/<commit>` */
    pluginsRoot: string
    /** where candidates wait for approval */
    stagingRoot: string
}

export interface InstallOptions extends InstallPaths {
    git?: GitRunner
    /** the clone address for a repo; a test points it at a local repository */
    cloneUrl?: (repo: string) => string
    now?: () => number
}

interface Candidate {
    preview: PluginInstallPreview
    /** the folder whose files become the plugin: the person's folder, or a clone in staging */
    dir: string
    staging: string | null
    expires: number
}

export async function readManifestIn(dir: string): Promise<{ manifest: PluginManifest } | { error: string }> {
    let file: FileHandle
    try {
        file = await open(path.join(dir, PLUGIN_MANIFEST_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    } catch (error) {
        return { error: (error as NodeJS.ErrnoException).code === 'ELOOP' ? NOT_A_PLAIN_MANIFEST : `No ${PLUGIN_MANIFEST_FILE} in this folder` }
    }
    try {
        const info = await file.stat()
        if (!info.isFile()) return { error: NOT_A_PLAIN_MANIFEST }
        if (info.size > MAX_MANIFEST_BYTES) return { error: `${PLUGIN_MANIFEST_FILE} is larger than ${MAX_MANIFEST_BYTES / 1024} KB` }
        return parsePluginManifest(await file.readFile('utf8'))
    } catch {
        return { error: `Could not read ${PLUGIN_MANIFEST_FILE}` }
    } finally {
        await file.close()
    }
}

/** Folders listed by name only: `.git` is never kept, and a bundler's `node_modules` would pass the caps by itself. */
const NOT_LISTED = new Set(['.git', 'node_modules'])

/** The files a plugin holds, without `.git` and `node_modules`. Refused past the caps: a plugin is not a home folder. */
export async function listPluginFiles(dir: string): Promise<{ files: PluginInstallFile[]; totalBytes: number; unlisted: string[] } | { error: string }> {
    const files: PluginInstallFile[] = []
    const unlisted: string[] = []
    let totalBytes = 0
    const walk = async (relative: string): Promise<string | null> => {
        const entries = await readdir(path.join(dir, relative), { withFileTypes: true })
        entries.sort((a, b) => a.name.localeCompare(b.name))
        for (const entry of entries) {
            const child = relative ? `${relative}/${entry.name}` : entry.name
            if (NOT_LISTED.has(entry.name) && entry.isDirectory()) {
                if (entry.name !== '.git') unlisted.push(`${child}/`)
                continue
            }
            if (entry.isDirectory()) {
                const problem = await walk(child)
                if (problem) return problem
            } else if (entry.isFile() || entry.isSymbolicLink()) {
                const info = await lstat(path.join(dir, child))
                files.push({ path: child, size: info.size })
                totalBytes += info.size
                if (files.length > MAX_FILES) return `More than ${MAX_FILES} files`
                if (totalBytes > MAX_TOTAL_BYTES) return `Larger than ${MAX_TOTAL_BYTES / 1024 / 1024} MB`
            }
        }
        return null
    }
    try {
        const problem = await walk('')
        return problem ? { error: problem } : { files, totalBytes, unlisted }
    } catch (error) {
        return { error: `Could not read the folder (${(error as Error).message.slice(0, 120)})` }
    }
}

/** What the person reads before approving. */
export function installWarnings(manifest: PluginManifest, source: PluginSource): string[] {
    const warnings: string[] = []
    if (manifest.server) {
        warnings.push(`Runs ${manifest.server} as a program with your account's rights — it can read your files, start programs and use the network.`)
    }
    if (manifest.network.length > 0) warnings.push(`Says its data goes to: ${manifest.network.join(', ')}. Its panel may connect there.`)
    else if (manifest.server) warnings.push("Lists no network use. Its server is not limited by that list — only its author's word.")
    if (source.kind === 'folder') warnings.push(`Used where it is (${source.path}). Changes to that folder take effect when the plugin restarts; removing the plugin keeps the folder.`)
    else warnings.push(`Pinned to commit ${source.commit.slice(0, 12)} of github.com/${source.repo}${source.subdir ? ' in ' + source.subdir : ''}. It does not update by itself.`)
    return warnings
}

export class PluginInstaller {
    private readonly candidates = new Map<string, Candidate>()
    private readonly git: GitRunner
    private readonly cloneUrl: (repo: string) => string
    private readonly now: () => number

    constructor(private readonly options: InstallOptions) {
        this.git = options.git ?? runGit
        this.cloneUrl = options.cloneUrl ?? ((repo) => `https://github.com/${repo}.git`)
        this.now = options.now ?? Date.now
    }

    async previewFolder(folder: unknown, installed: readonly PluginRecord[]): Promise<PluginPreviewResult> {
        if (typeof folder !== 'string' || !path.isAbsolute(folder)) return refused('Choose a folder')
        let real: string
        try {
            real = await realpath(folder)
            if (!(await stat(real)).isDirectory()) return refused('Not a folder')
        } catch {
            return refused('Folder not found')
        }
        const read = await readManifestIn(real)
        if ('error' in read) return refused(read.error)
        if (installed.some((record) => record.id === read.manifest.id)) return refused(`A plugin with the id "${read.manifest.id}" is already installed`)
        const listed = await listPluginFiles(real)
        if ('error' in listed) return refused(listed.error)
        const source: PluginSource = { kind: 'folder', path: real }
        const { unlisted, ...counted } = listed
        return this.keep({ kind: 'install', manifest: read.manifest, source, ...counted, previousCommit: null, diff: null, diffTruncated: false }, real, null, unlisted)
    }

    /** A new plugin from GitHub (`update` null), or a newer commit of one installed from there. */
    async previewGithub(specText: unknown, installed: readonly PluginRecord[], update: PluginRecord | null = null): Promise<PluginPreviewResult> {
        this.sweep()
        if (update && (update.source.kind !== 'github' || !validPluginPin({ ...update.source, id: update.id }))) {
            return refused('Invalid GitHub source')
        }
        const spec = update?.source.kind === 'github'
            ? { repo: update.source.repo, ref: null, subdir: update.source.subdir } : githubInput(specText)
        if (!spec) return refused(PLUGIN_GITHUB_SPEC_HINT)
        return this.previewClone(spec, installed, update, null)
    }

    async previewPinned(pin: PluginPin, installed: readonly PluginRecord[]): Promise<PluginPreviewResult> {
        this.sweep()
        if (!validPluginPin(pin)) return refused('Invalid plugin pin')
        return this.previewClone({ repo: pin.repo, ref: null, subdir: pin.subdir }, installed, null, pin)
    }

    async previewInstalled(record: PluginRecord): Promise<PluginPreviewResult> {
        this.sweep()
        const { source, id, dir } = record
        if (source.kind !== 'github' || !validPluginPin({ ...source, id })) return refused('Choose a plugin installed from GitHub')
        const read = await readManifestIn(dir)
        if ('error' in read) return refused(read.error)
        if (read.manifest.id !== id) return refused('The installed plugin has a different id')
        const listed = await listPluginFiles(dir)
        if ('error' in listed) return refused(listed.error)
        const { unlisted, ...counted } = listed
        return this.keep({
            kind: 'install', otherMacs: true, manifest: read.manifest, source, ...counted, previousCommit: null, diff: null, diffTruncated: false
        }, dir, null, unlisted)
    }

    private async previewClone(spec: GithubInput, installed: readonly PluginRecord[], update: PluginRecord | null, pin: PluginPin | null): Promise<PluginPreviewResult> {
        await mkdir(this.options.stagingRoot, { recursive: true })
        const staging = path.join(this.options.stagingRoot, randomBytes(8).toString('hex'))
        const discard = async (message: string): Promise<PluginPreviewResult> => {
            await rm(staging, { recursive: true, force: true }).catch(() => undefined)
            return refused(message)
        }
        try {
            await this.git(['clone', '--quiet', '--no-checkout', '--', this.cloneUrl(spec.repo), staging], this.options.stagingRoot)
        } catch (error) {
            if (pin) return discard(`Could not clone — ${cloneProblem(error)}`)
            return discard(`Could not clone ${spec.repo}: ${(error as Error).message}`)
        }
        let commit: string
        let subdir = spec.subdir
        if (spec.treeLink && spec.ref) {
            try {
                const resolved = await resolveTreeLink(this.git, staging, spec.ref)
                commit = resolved.commit
                subdir = resolved.subdir
            } catch {
                return discard(TREE_HINT)
            }
        } else {
            try {
                commit = pin ? pin.commit : await this.resolve(staging, spec.ref)
            } catch {
                return discard(spec.ref ? `No commit or branch "${spec.ref}" in ${spec.repo}` : `Could not read ${spec.repo}`)
            }
        }
        let dir = staging
        let tree: string | undefined
        if (subdir) {
            try {
                tree = await folderTree(this.git, staging, commit, subdir)
            } catch {
                return discard('No such folder at this commit')
            }
            try {
                dir = await checkoutFolder(this.git, staging, commit, subdir)
            } catch (error) {
                return discard(error instanceof Error && error.message === OUTSIDE_LINK ? OUTSIDE_LINK : 'Could not read the plugin folder')
            }
        } else {
            try {
                await this.git(['checkout', '--quiet', '--detach', commit], staging)
                if (pin && (await this.git(['rev-parse', '--verify', 'HEAD^{commit}'], staging)).trim() !== commit) {
                    return discard('Git did not check out the approved commit')
                }
            } catch (error) {
                if (pin) return discard('Could not check out the approved commit')
                return discard(spec.ref ? `No commit or branch "${spec.ref}" in ${spec.repo}` : `Could not read ${spec.repo}: ${(error as Error).message}`)
            }
        }
        const read = await readManifestIn(dir)
        if ('error' in read) return discard(read.error)
        const { manifest } = read
        if (pin && manifest.id !== pin.id) return discard('The approved commit has a different plugin id')
        let previousCommit: string | null = null
        let diff: string | null = null
        let diffTruncated = false
        if (update) {
            if (update.source.kind !== 'github') return discard('Only a plugin installed from GitHub updates')
            if (manifest.id !== update.id) return discard(`The new commit's id is "${manifest.id}", not "${update.id}"`)
            previousCommit = update.source.commit
            const previousTree = subdir ? update.source.tree ?? await folderTree(this.git, staging, previousCommit, subdir).catch(() => null) : null
            const unchanged = tree && previousTree === tree
            const keepPin = unchanged && await this.git(['cat-file', '-e', previousCommit + '^{commit}'], staging).then(() => true, () => false)
            if (previousCommit === commit || keepPin) {
                await rm(staging, { recursive: true, force: true }).catch(() => undefined)
                return { status: 'up_to_date', commit: previousCommit }
            }
            if (unchanged) {
                diff = 'The folder is unchanged. The previous commit is no longer available.'
            } else {
                try {
                    if (tree && (!previousTree || !OBJECT_ID.test(previousTree))) throw Error('Missing previous tree')
                    if (!tree) await this.git(['cat-file', '-e', `${previousCommit}^{commit}`], staging)
                    const full = await this.git(['diff', '--no-color', '--no-ext-diff', previousTree ?? previousCommit, tree ?? commit], staging)
                    diffTruncated = full.length > MAX_DIFF_CHARS
                    diff = diffTruncated ? full.slice(0, MAX_DIFF_CHARS) : full
                } catch {
                    diff = null
                }
            }
        } else if (installed.some((record) => record.id === manifest.id)) {
            return discard(`A plugin with the id "${manifest.id}" is already installed`)
        }
        const listed = await listPluginFiles(dir)
        if ('error' in listed) return discard(listed.error)
        const source: PluginSource = { kind: 'github', repo: spec.repo, commit, ...(subdir && { subdir, tree }) }
        const { unlisted, ...counted } = listed
        const result = this.keep({ kind: update ? 'update' : 'install', manifest, source, ...counted, previousCommit, diff, diffTruncated }, dir, staging, unlisted)
        if (update && previousCommit && diff === null) {
            result.preview.warnings.unshift(`The commit you have (${previousCommit.slice(0, 12)}) is no longer in the repository, so there is no diff — read the files.`)
        }
        return result
    }

    /**
     * Approve: the record to keep. A GitHub candidate is copied, without `.git`, to `<pluginsRoot>/<id>/<commit>`.
     * The caller saves the record and then calls `removeRevisions` for the old copy.
     */
    async approve(token: unknown): Promise<{ record: PluginRecord; manifest: PluginManifest; kind: 'install' | 'update' } | { error: string }> {
        this.sweep()
        const candidate = typeof token === 'string' ? this.candidates.get(token) : undefined
        if (!candidate) return { error: 'This install expired — start it again' }
        this.candidates.delete(token as string)
        const { preview } = candidate
        if (preview.otherMacs) return { error: 'This plugin is already installed here' }
        let dir = candidate.dir
        if (preview.source.kind === 'github') {
            dir = path.join(this.options.pluginsRoot, preview.manifest.id, preview.source.commit)
            try {
                await rm(dir, { recursive: true, force: true })
                await mkdir(path.dirname(dir), { recursive: true })
                await cp(candidate.dir, dir, { recursive: true, verbatimSymlinks: true, filter: (from) => path.basename(from) !== '.git' })
            } catch (error) {
                await rm(dir, { recursive: true, force: true }).catch(() => undefined)
                await this.drop(candidate)
                return { error: `Could not copy the plugin (${(error as Error).message.slice(0, 120)})` }
            }
        }
        await this.drop(candidate)
        return {
            record: { id: preview.manifest.id, source: preview.source, dir, enabled: true, installedAt: this.now() },
            manifest: preview.manifest,
            kind: preview.kind
        }
    }

    /** What a token would install, without spending it — so the caller can refuse before anything is copied. */
    peek(token: unknown): PluginInstallPreview | null {
        this.sweep()
        return typeof token === 'string' ? (this.candidates.get(token)?.preview ?? null) : null
    }

    async cancel(token: unknown): Promise<void> {
        const candidate = typeof token === 'string' ? this.candidates.get(token) : undefined
        if (!candidate) return
        this.candidates.delete(token as string)
        await this.drop(candidate)
    }

    /** Old copies of a GitHub plugin, everything but `keep` (null: all of them, on remove). Never a person's folder. */
    async removeRevisions(id: string, keep: string | null): Promise<void> {
        const root = path.join(this.options.pluginsRoot, id)
        const names = await readdir(root).catch(() => [] as string[])
        for (const name of names) {
            const dir = path.join(root, name)
            if (dir !== keep) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
        }
        if (keep === null) await rm(root, { recursive: true, force: true }).catch(() => undefined)
    }

    /** Candidates left by a crash: staging is never kept across a start. */
    async clearStaging(): Promise<void> {
        await rm(this.options.stagingRoot, { recursive: true, force: true }).catch(() => undefined)
    }

    private async resolve(staging: string, ref: string | null): Promise<string> {
        const tries = ref === null ? ['HEAD'] : [`origin/${ref}`, ref]
        for (const candidate of tries) {
            try {
                const sha = (await this.git(['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`], staging)).trim()
                if (OBJECT_ID.test(sha)) return sha
            } catch {
                // the next form
            }
        }
        throw new Error('not found')
    }

    private keep(
        fields: Omit<PluginInstallPreview, 'token' | 'warnings'>,
        dir: string,
        staging: string | null,
        unlisted: string[]
    ): { status: 'ok'; preview: PluginInstallPreview } {
        const token = randomBytes(16).toString('hex')
        const warnings = installWarnings(fields.manifest, fields.source)
        if (unlisted.length > 0) warnings.push(`Ships ${unlisted.slice(0, 3).join(', ')}${unlisted.length > 3 ? ` and ${unlisted.length - 3} more` : ''} — not listed below.`)
        const preview: PluginInstallPreview = { ...fields, token, warnings }
        this.candidates.set(token, { preview, dir, staging, expires: this.now() + PREVIEW_TTL_MS })
        return { status: 'ok', preview }
    }

    private sweep(): void {
        const now = this.now()
        for (const [token, candidate] of this.candidates) {
            if (candidate.expires > now) continue
            this.candidates.delete(token)
            void this.drop(candidate)
        }
    }

    private async drop(candidate: Candidate): Promise<void> {
        if (candidate.staging) await rm(candidate.staging, { recursive: true, force: true }).catch(() => undefined)
    }
}

const refused = (message: string): PluginPreviewResult => ({ status: 'refused', message })
