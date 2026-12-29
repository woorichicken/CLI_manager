import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, writeToTerminal } from '../helpers'
import { removeFolder } from '../fixtures/remove-folder'
import { provider, reply, skill } from './provider'

const terminal = 't1830'
const command = 'opencode --standalone'
const greeting = 'first-message'
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'))

/** Reject a capture before writing it, including on another Mac with a different login name. */
export function checkCapture(data: string): void {
    const lower = data.toLowerCase()
    const personal = [userInfo().username, hostname().split('.')[0]]
    const words = new Set(lower.split(/[^\p{L}\p{N}_.-]+/u))
    if (/\/(?:Users|home|private|var|tmp)\/|[\w.-]+@[\w.-]+\.[a-z]+/i.test(data) ||
        personal.some(name => name && words.has(name.toLowerCase()))) {
        throw new Error('Review unexpected personal data')
    }
}

export async function until(check: () => boolean | Promise<boolean>, ms = 4000) {
    const end = Date.now() + ms
    do {
        if (await check()) return true
        await delay(100)
    } while (Date.now() < end)
    return false
}

type Part = { type: string; text?: string; name?: string; state?: { status: string; content?: Part[] } }
type Message = { seq: number; type: string; text?: string; model?: string; outcome?: string; error?: string; parts: Part[] }
type Screen = { lines: string[]; session: { state: string; awaitingInput: boolean } }

export async function live(group: string, run: (gold: Gold) => Promise<void>, prepare?: (gold: Gold) => void) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'gold-')))
    const server = await provider()
    let gold: Gold | undefined
    try {
        gold = new Gold(root, server.config)
        prepare?.(gold)
        await gold.start()
        await run(gold)
    } finally {
        try {
            await gold?.finish(group)
        } finally {
            if (gold?.app) await closeApp(gold.app)
            server.close()
            await removeFolder(root)
        }
    }
}

export class Gold {
    app?: LaunchResult
    readonly project: string
    readonly database: string
    readonly env: Record<string, string>
    private readonly version: string
    private readonly screens: Record<string, string[]> = {}
    private readonly states: Record<string, { state: string; awaitingInput: boolean }> = {}
    private readonly scores: { name: string; input: string; expected: string; actual: string; pass: boolean }[] = []
    id = ''
    initialCommand = command
    remote?: { host: string; cwd: string; command: string }

    constructor(private root: string, config: object) {
        this.project = join(root, 'project')
        this.database = join(root, 'opencode.db')
        const dir = join(root, '.config/opencode/skills', skill)
        mkdirSync(dir, { recursive: true })
        mkdirSync(this.project)
        writeFileSync(join(dir, 'SKILL.md'), '---\nname: ' + skill + '\ndescription: Gold test skill\n---\nSay hello.\n')
        this.env = {
            HOME: root, ZDOTDIR: root, SHELL: '/bin/zsh', PATH: process.env.PATH!, LANG: 'en_US.UTF-8',
            XDG_CONFIG_HOME: join(root, '.config'), XDG_CACHE_HOME: join(root, '.cache'),
            XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'),
            OPENCODE_DB: this.database, OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
            OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1',
            CLIMANAGER_HOME: join(root, 'control'), CLIMANAGER_OPENCODE_SYNC_MS: '300'
        }
        this.version = execFileSync('opencode', ['--version'], { cwd: this.project, env: this.env, encoding: 'utf8' }).trim()
        if (!/^opencode v2\.5\.1$/.test(this.version)) throw new Error('Check provider compatibility before changing the pinned version')
    }

    get page() { return this.app!.page }
    get chat() { return this.page.getByTestId('chat-view').filter({ visible: true }) }
    get composer() { return this.chat.getByTestId('chat-composer') }
    get working() { return this.chat.getByTestId('chat-working') }
    saved() { return read(join(this.app!.userDataDir, 'config.json')).workspaces.flatMap((w: { sessions: object[] }) => w.sessions).find((s: { id: string }) => s.id === terminal) }

    async start(resume = false) {
        const session = { id: terminal, name: 'Gold terminal', ...(resume ?
            { cliSessionId: this.id, cliToolName: 'opencode', cliCommand: command } : this.remote ? { remote: this.remote } : { initialCommand: this.initialCommand }) }
        this.app = await launchAppWithWorkspaces([{ id: 'gold', name: 'Gold workspace', path: this.project, sessions: [session] }],
            { env: this.env, config: this.remote ? { remoteHosts: [{ id: 'gold-host', name: 'Gold', target: this.remote.host, enabled: true, createdAt: 1 }] } : {},
                settings: { controlApi: { enabled: true, port: 0 } } })
        this.page.setDefaultTimeout(3000)
        await this.page.getByText(session.name, { exact: true }).first().click()
        if (!await until(async () => (await this.screen()).includes('Alpha Gold') || (await this.screen()).includes('Beta Gold'), 12000)) throw new Error('Missing OpenCode footer')
        if (!resume) {
            await this.capture('home')
            await this.key(greeting)
            await this.key('\r')
            const bound = () => this.remote ? this.saved()?.remote?.conversation?.id : this.saved()?.cliSessionId
            if (!await until(() => !!bound(), this.remote ? 18000 : 8000)) throw new Error('No bound conversation')
            this.id = bound()
        }
        await this.page.getByTestId('view-toggle-chat').click()
        if (!await this.visibleAnswer(greeting, 6000)) throw new Error('Missing initial answer')
    }

    async restart() {
        await closeApp(this.app!)
        this.app = undefined
        await this.start(true)
    }

    async output(): Promise<Screen> {
        const { url, token } = read(join(this.env.CLIMANAGER_HOME, 'control-api.json'))
        const response = await fetch(url + '/v1/sessions/' + terminal + '/output', { headers: { Authorization: 'Bearer ' + token, 'X-Client-Name': 'gold' } })
        if (!response.ok) throw new Error('Output HTTP ' + response.status)
        return response.json()
    }

    async screen() { return (await this.output()).lines.join('\n') }
    async capture(name: string) {
        const { lines, session } = await this.output()
        this.states[name] = { state: session.state, awaitingInput: session.awaitingInput }
        this.screens[name] = lines.map(line => line.replaceAll(this.root, '<home>').replaceAll('~/project', '<project>').trimEnd()).filter(Boolean)
        return { text: lines.join('\n'), state: session.state, waiting: session.awaitingInput }
    }

    async key(keys: string, ms = 200) {
        await writeToTerminal(this.page, terminal, keys)
        await delay(ms)
    }

    async send(text: string) {
        await this.composer.fill(text)
        await this.composer.press('Enter')
    }

    async clim(verb: string, ...args: string[]) {
        const script = process.env.GOLD_CLIM
        if (!script) throw new Error('Set GOLD_CLIM to clim.mjs')
        return promisify(execFile)(process.execPath, [script, verb, terminal, ...args], { env: this.env, cwd: this.project, timeout: 9000 })
            .then(({ stdout }) => ({ ok: true, stdout, code: 0, timedOut: false }), error => ({ ok: false, code: error.code, stdout: String(error.stdout || ''), timedOut: !!error.killed }))
    }

    private query<T>(fn: (db: DatabaseSync) => T) {
        const db = new DatabaseSync(this.database, { readOnly: true })
        try { return fn(db) } finally { db.close() }
    }

    session() {
        return this.query(db => db.prepare('SELECT title, directory, idle_outcome FROM session_v2 WHERE id=?').get(this.id))!
    }

    rows(): Message[] {
        return this.query(db => {
            const parts = db.prepare('SELECT data FROM session_part WHERE session_id=? AND message_id=? ORDER BY ordinal')
            return db.prepare('SELECT id, seq, type, data FROM session_message WHERE session_id=? ORDER BY seq').all(this.id).map(row => {
                const data = JSON.parse(String(row.data))
                const blocks = parts.all(this.id, row.id).map(part => JSON.parse(String(part.data)))
                return { seq: Number(row.seq), type: String(row.type), text: data.text, model: data.model?.id,
                    outcome: data.outcome, error: data.error?.type, parts: blocks.map(({ type, text, name, state }: Part) =>
                        ({ type, text, name, state: state && { status: state.status, content: state.content?.map(({ type, text }) => ({ type, text })) } })) }
            })
        })
    }

    count(text: string) { return this.rows().filter(row => row.type === 'user' && row.text === text).length }
    /** The conversations `text` was sent in, one entry a turn. */
    turns(text: string): string[] {
        return this.query(db => db.prepare("SELECT session_id, data FROM session_message WHERE type='user'").all()
            .filter(row => JSON.parse(String(row.data)).text === text).map(row => String(row.session_id)))
    }
    async visibleAnswer(text: string, ms = 4000) {
        return until(async () => {
            const answer = this.rows().flatMap(row => row.parts).find(part => part.type === 'text' && part.text === reply(text))?.text
            return !!answer && (await this.chat.getByTestId('chat-answer').allTextContents()).some(line => line.includes(answer))
        }, ms)
    }

    score(name: string, input: string, expected: string, pass: boolean, actual: string) {
        this.scores.push({ name, input, expected, pass, actual })
        console.log(pass ? 'PASS' : 'FAIL', name, actual)
    }

    async finish(group: string) {
        if (this.app) await this.capture('last').catch(() => {})
        const rows = this.id ? this.rows() : []
        // /init expands the isolated project path into a user row as well as the screen.
        const result = JSON.stringify({ version: this.version, screens: this.screens, states: this.states, rows, scores: this.scores },
            (_, value) => typeof value === 'string' ? value.replaceAll(this.root, '<home>') : value, 2)
        // Check decoded strings. A serialized newline before @notes.txt would look like an email.
        JSON.parse(result, (key, value) => {
            checkCapture(key)
            // T1869 sends this literal sample as text. Every other temporary path stays blocked.
            if (typeof value === 'string') checkCapture(group.startsWith('replies-')
                ? value.replace(/\/tmp\/build\.log(?=\s|$)/g, '<sample>') : value)
            return value
        })
        const dir = process.env.GOLD_OUT!
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, group + '.json'), result + '\n')
    }
}
