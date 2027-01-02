import type { CronInput } from '../../../shared/autocron'
import { DEFAULT_MISSED, type MissedPolicy } from '../../../shared/cron'

const PLAIN_WORD = /^[A-Za-z0-9_./:@%+,-]+$/

/** One word of a shell line: as it is when no shell reads anything in it, else in single quotes. */
export function shellWord(value: string): string {
    return PLAIN_WORD.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

/** `POST /v1/crons`' body for a new job: the form's values without the fields its mode does not use. */
export function cronApiBody(input: CronInput): Record<string, unknown> {
    return Object.fromEntries(Object.entries(input).filter(([key, value]) => value !== undefined && value !== null && value !== '' && !(key === 'task' && value === 'prompt')))
}

/**
 * The `clim cron new` line that makes the same job (climanager-session's CLI), or null when its CLI could not say it: it
 * reads a name that starts with `--` as an option, and has no option for a summary.
 */
export function climCronNew(input: CronInput): string | null {
    const body = cronApiBody(input)
    const text = (key: string): string => String(body[key] ?? '')
    if (text('name').startsWith('--') || body.summary !== undefined) return null
    const words = ['clim', 'cron', 'new', shellWord(text('name')), '--schedule', shellWord(text('schedule'))]
    const option = (flag: string, key: string): void => {
        if (body[key] !== undefined) words.push(flag, shellWord(text(key)))
    }
    if (body.mode === 'attach') words.push('--mode', 'attach')
    option('--loop', 'loopProjectId')
    option('--cwd', 'cwd')
    option('--agent', 'agent')
    option('--template', 'template')
    option('--bot', 'bot')
    option('--owner-bot', 'ownerBot')
    if (body.task === 'tidy') words.push('--tidy')
    option('--prompt', 'prompt')
    const missed = body.missed as { policy: MissedPolicy; withinMinutes: number } | undefined
    if (missed && missed.policy !== DEFAULT_MISSED.policy) words.push('--missed', missed.policy)
    else if (missed && missed.withinMinutes !== DEFAULT_MISSED.withinMinutes) words.push('--within', String(missed.withinMinutes))
    return words.join(' ')
}

/** What a job still lacks before the line would make it. */
export function cronMissing(input: CronInput): string[] {
    const empty = (value: unknown): boolean => typeof value !== 'string' || !value.trim()
    return [
        ...(empty(input.name) ? ['a name'] : []),
        ...(input.mode === 'new' && empty(input.cwd) ? ['a folder'] : []),
        ...(input.mode === 'new' && empty(input.agent) && empty(input.template) ? ['an agent or a template'] : []),
        ...(input.mode === 'attach' && empty(input.loopProjectId) ? ['a loop'] : []),
        ...(input.mode === 'bot' && empty(input.bot) ? ['a bot'] : []),
        ...(input.task !== 'tidy' && empty(input.prompt) ? ['a prompt'] : [])
    ]
}

/** «Copy for agent»: the job in words an agent can run — the CLI line, and the same over the Control API. */
export function cronForAgent(input: CronInput): string {
    const line = climCronNew(input)
    const body = JSON.stringify(cronApiBody(input))
    return [
        'Make this Autocron job in CLI Manager on this Mac.',
        ...(line ? ['', line, '', 'Without clim, the same over the Control API (address and token in ~/.climanager/control-api.json):'] : ['', 'Over the Control API (address and token in ~/.climanager/control-api.json):']),
        `POST /v1/crons ${body}`,
        '',
        'Change the name, schedule (five cron fields, this Mac\'s local time) or prompt first if asked to. A job made this way runs only while the AI Control API is on.'
    ].join('\n')
}
