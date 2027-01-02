import os from 'os'
import { aboutCron, CRON_SUMMARY_MAX } from '../shared/cronSummary'
import { cutText } from '../shared/cutText'
import { maskSecretLines } from './maskSecrets'

const maskLine = (line: string): string => maskSecretLines([line], { homeDir: os.homedir() }).lines[0]

type Summarized = Parameters<typeof aboutCron>[0]

export function cronAbout(job: Summarized): { about?: string } {
    const about = aboutCron(job, maskLine)
    return about ? { about } : {}
}

/** The line of another Mac's job: as that Mac masked it, which knows its own folders; made here when its app says none. */
export function cronAboutThere(said: unknown, job: Summarized): { about?: string } {
    const about = typeof said === 'string' ? cutText(said.replace(/\s+/g, ' ').trim(), CRON_SUMMARY_MAX) : ''
    return about ? { about } : cronAbout(job)
}
