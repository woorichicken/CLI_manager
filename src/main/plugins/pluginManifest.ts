import { PLUGIN_MENTION_DEFAULT_TRIGGER, pluginMentionTriggerError, type PluginManifest } from '../../shared/plugins'

/**
 * Reading `climanager-plugin.json` (decision 0016). The plugin is trusted code the person chose, but its manifest is
 * still read defensively: it decides which file runs as a process and which origins the panel may reach, so a path
 * that leaves the folder or an origin we cannot write into a CSP is refused, not cleaned.
 *
 * No Electron here: the unit test runs it on Node.
 */

const ID = /^[a-z0-9][a-z0-9-]{1,39}$/
const MAX_NAME = 60
const MAX_DESCRIPTION = 300
const MAX_TITLE = 40
const MAX_NETWORK = 16
const SERVER_EXTENSIONS = /\.(js|mjs|cjs|ts|mts|cts)$/
const PANEL_EXTENSIONS = /\.html?$/

const oneLine = (value: string): string => value.replace(/\s+/g, ' ').trim()

/** A relative path inside the plugin's folder: plain segments, no dot folders (the panel's frame serves only those). */
export function pluginRelativePath(value: unknown): string | null {
    if (typeof value !== 'string' || value.length === 0 || value.length > 300) return null
    const clean = value.replace(/^\.\//, '')
    if (clean.includes('\\') || clean.includes('\0') || clean.startsWith('/')) return null
    const segments = clean.split('/')
    return segments.every((segment) => segment !== '' && !segment.startsWith('.')) ? segments.join('/') : null
}

/**
 * An origin the panel may connect to: `https://host[:port]`, or `http://` on this machine only. A bare host means
 * https. Anything with a path, a wildcard or a character a CSP source cannot hold is refused.
 */
export function pluginNetworkOrigin(value: unknown): string | null {
    if (typeof value !== 'string' || value.length > 200) return null
    const raw = value.trim()
    const withScheme = /^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`
    let url: URL
    try {
        url = new URL(withScheme)
    } catch {
        return null
    }
    if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) return null
    if (!/^[a-z0-9.-]+$/i.test(url.hostname) || url.hostname.startsWith('.')) return null
    if (url.protocol === 'http:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') return null
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url.origin
}

const text = (value: unknown, max: number): string | null => (typeof value === 'string' && oneLine(value).length > 0 ? oneLine(value).slice(0, max) : null)

export type ManifestResult = { manifest: PluginManifest } | { error: string }

export function parsePluginManifest(raw: string): ManifestResult {
    let data: unknown
    try {
        data = JSON.parse(raw)
    } catch (error) {
        return { error: `climanager-plugin.json is not valid JSON (${(error as Error).message.slice(0, 80)})` }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: 'climanager-plugin.json is not a JSON object' }
    const obj = data as Record<string, unknown>
    if (typeof obj.id !== 'string' || !ID.test(obj.id)) return { error: '"id" must be 2–40 lowercase letters, digits or dashes' }
    const name = text(obj.name, MAX_NAME)
    if (!name) return { error: '"name" is missing' }
    const version = text(obj.version, 40)
    if (!version) return { error: '"version" is missing' }

    let requiresApp: string | null = null
    if (obj.requires !== undefined) {
        const requires = obj.requires as Record<string, unknown> | null
        const range = requires && typeof requires === 'object' ? requires.climanager : undefined
        if (range !== undefined) {
            if (typeof range !== 'string' || parseRange(range) === null) return { error: '"requires.climanager" must look like ">=1.40.0", "^1.40.0" or "1.40.0"' }
            requiresApp = range.trim()
        }
    }

    let server: string | null = null
    if (obj.server !== undefined && obj.server !== null) {
        server = pluginRelativePath(obj.server)
        if (!server || !SERVER_EXTENSIONS.test(server)) return { error: '"server" must be a .js, .mjs, .cjs or .ts file inside the plugin folder' }
    }

    let panel: PluginManifest['panel'] = null
    if (obj.panel !== undefined && obj.panel !== null) {
        const p = obj.panel as Record<string, unknown>
        const entry = p && typeof p === 'object' ? pluginRelativePath(p.entry) : null
        if (!entry || !PANEL_EXTENSIONS.test(entry)) return { error: '"panel.entry" must be an .html file inside the plugin folder' }
        panel = { title: text(p.title, MAX_TITLE) ?? name, entry }
    }

    let mentions: PluginManifest['mentions'] = null
    if (obj.mentions !== undefined && obj.mentions !== null) {
        const m = obj.mentions as Record<string, unknown>
        if (!server) return { error: '"mentions" needs a "server" to answer them' }
        const given = m && typeof m === 'object' ? m : {}
        let trigger = PLUGIN_MENTION_DEFAULT_TRIGGER
        if (given.trigger !== undefined && given.trigger !== null) {
            const problem = pluginMentionTriggerError(given.trigger)
            if (problem) return { error: problem }
            trigger = given.trigger as string
        }
        mentions = { title: text(given.title, MAX_TITLE) ?? name, trigger }
    }

    let usage: PluginManifest['usage']
    if (obj.usage !== undefined) {
        if (!server) return { error: '"usage" needs a "server"' }
        const title = text((obj.usage as Record<string, unknown> | null)?.title, MAX_TITLE)
        if (!title) return { error: '"usage.title" is missing' }
        usage = { title }
    }

    const network: string[] = []
    if (obj.network !== undefined) {
        if (!Array.isArray(obj.network) || obj.network.length > MAX_NETWORK) return { error: `"network" must be a list of at most ${MAX_NETWORK} origins` }
        for (const entry of obj.network) {
            const origin = pluginNetworkOrigin(entry)
            if (!origin) return { error: `"network" entry ${JSON.stringify(entry).slice(0, 60)} is not an https origin (or http on localhost)` }
            if (!network.includes(origin)) network.push(origin)
        }
    }

    let feedback: boolean | null = null
    if (obj.feedback !== undefined && obj.feedback !== null) {
        if (typeof obj.feedback !== 'boolean') return { error: '"feedback" must be true or false' }
        feedback = obj.feedback
    }

    return {
        manifest: {
            id: obj.id,
            name,
            version,
            description: text(obj.description, MAX_DESCRIPTION) ?? '',
            requiresApp,
            server,
            panel,
            mentions,
            ...(usage ? { usage } : {}),
            network,
            feedback
        }
    }
}

type Version = [number, number, number]

const parseVersion = (value: string): Version | null => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(value.trim())
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

const compare = (a: Version, b: Version): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

type Range = { op: '>=' | '^' | '='; version: Version }

function parseRange(value: string): Range | null {
    const match = /^\s*(>=|\^|=)?\s*(v?\d+\.\d+\.\d+)\s*$/.exec(value)
    if (!match) return null
    const version = parseVersion(match[2])
    if (!version) return null
    return { op: (match[1] as Range['op'] | undefined) ?? '=', version }
}

/** Whether the app's version meets the plugin's range. Only the three forms the manifest accepts. */
export function versionSatisfies(appVersion: string, range: string): boolean {
    const app = parseVersion(appVersion)
    const wanted = parseRange(range)
    if (!app || !wanted) return false
    const { op, version } = wanted
    if (op === '=') return compare(app, version) === 0
    if (op === '>=') return compare(app, version) >= 0
    // ^: the same major (or, under 1.0, the same minor), not older
    if (compare(app, version) < 0) return false
    return version[0] > 0 ? app[0] === version[0] : app[0] === 0 && app[1] === version[1]
}
