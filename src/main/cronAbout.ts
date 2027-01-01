import os from 'os'
import type { CronJob } from '../shared/autocron'
import { aboutCron } from '../shared/cronSummary'
import { maskSecretLines } from './maskSecrets'

const maskLine = (line: string): string => maskSecretLines([line], { homeDir: os.homedir() }).lines[0]

export function cronAbout(job: Pick<CronJob, 'summary' | 'task' | 'mode' | 'agent' | 'template' | 'prompt'>): { about?: string } {
    const about = aboutCron(job, maskLine)
    return about ? { about } : {}
}
