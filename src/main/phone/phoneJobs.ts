import type http from 'http'
import type { CronView } from '../../shared/autocron'
import type { OwnerAnswer, OwnerCronDetail, SharedWorkState } from '../../shared/sharedCrons'
import type { PhoneJobAction } from '../../shared/phoneJobs'
import type { PhoneApiDeps } from './phoneApi'

/** Autocron as the Loop tab has it (CronService and SharedCrons). `macId` null: this Mac. */
export interface PhoneJobsDeps {
    own(): CronView[]
    others(): SharedWorkState<'cron'>
    detail(macId: string | null, jobId: string): Promise<OwnerAnswer<OwnerCronDetail>>
    act(macId: string | null, jobId: string, action: PhoneJobAction, rev: string | null): Promise<OwnerAnswer<null>>
}

/** The Autocron routes; false when the path is none of them. */
export async function handlePhoneJobs(_req: http.IncomingMessage, _res: http.ServerResponse, _path: string, _method: string, _deps: PhoneApiDeps): Promise<boolean> {
    return false
}
