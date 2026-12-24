import type { ResourceUserKind } from '../../shared/resources'

const MACOS_FOLDERS = ['/System/', '/usr/', '/bin/', '/sbin/', '/Library/Apple/']
const NOT_MACOS_FOLDERS = ['/usr/local/', '/System/Applications/', '/System/Volumes/Preboot/Cryptexes/App/']
const VERSION_ONLY = /^\d+(\.\d+)+/

/** The program a path belongs to — for an app the app itself, not its helper — and whether macOS brought it. The path is not kept. */
export function programOf(path: string): { kind: Exclude<ResourceUserKind, 'session' | 'rest'>; name: string } {
    const parts = path.split('/').filter(Boolean)
    const last = parts.at(-1) ?? 'unknown'
    const macos = !NOT_MACOS_FOLDERS.some((folder) => path.startsWith(folder)) && MACOS_FOLDERS.some((folder) => path.startsWith(folder))
    if (macos) return { kind: 'macos', name: last }
    // Claude Code runs from …/claude/versions/<version>, or from a bundle under it
    const versions = parts.indexOf('versions')
    if (versions > 0 && parts.length > versions + 1) return { kind: 'program', name: VERSION_ONLY.test(last) ? parts[versions - 1] : last }
    const bundle = parts.find((part) => part.endsWith('.app'))
    if (bundle) return { kind: 'app', name: bundle.slice(0, -'.app'.length) }
    return { kind: 'program', name: last }
}
