import { cronRuns, type CronJob } from './autocron'
import { cutText } from './cutText'

export const CRON_SUMMARY_MAX = 120

/** `GET /v1/health` lists it when this app keeps a job's `summary`: an app without it drops the field and says nothing. */
export const CRON_SUMMARY_FEATURE = 'cron-summary'

const PROMPT_READ = 2_000
const LINE_MARK = /^(?:#{1,6}|[-*•]|\d+[.)])\s+/
const SENTENCE = /^.{12,}?[.!?…。！？](?=\s|$)/u

/** The first sentence of a prompt, on one line. */
export function firstSentence(prompt: string, mask: (line: string) => string): string {
    const line = cutText(prompt.trimStart(), PROMPT_READ).split('\n', 1)[0].trim()
    const shown = mask(line).replace(/\s+/g, ' ').replace(LINE_MARK, '')
    const sentence = SENTENCE.exec(shown)?.[0] ?? shown
    return sentence.length > CRON_SUMMARY_MAX ? `${cutText(sentence, CRON_SUMMARY_MAX - 1).trimEnd()}…` : sentence
}

type Summarized = Pick<CronJob, 'summary' | 'task' | 'mode' | 'agent' | 'template' | 'prompt'>

/** The one line that says what a job does: what was written, else the start of its prompt. Empty: nothing says it. */
export function aboutCron(job: Summarized, mask: (line: string) => string): string {
    if (job.summary) return mask(job.summary)
    if (job.task === 'tidy') return "Tidies the bot's memory"
    return cronRuns(job).kind === 'script' ? '' : firstSentence(job.prompt, mask)
}
