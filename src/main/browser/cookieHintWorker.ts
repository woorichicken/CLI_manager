import { parentPort, workerData } from 'node:worker_threads'
import { findChromeLoginProfiles, type ChromeMetadataCache } from './cookieImport'
import type { BrowserLoginProfile } from '../../shared/browser'

export interface ChromeLoginLookup {
    id: number
    root: string
    url: string
}

export interface ChromeLoginLookupResult {
    id: number
    profiles: BrowserLoginProfile[]
}

const cache: ChromeMetadataCache = new Map()
const directory = workerData as string
parentPort?.on('message', ({ id, root, url }: ChromeLoginLookup) => {
    const reply: ChromeLoginLookupResult = { id, profiles: findChromeLoginProfiles(root, new URL(url), cache, directory) }
    parentPort?.postMessage(reply)
})
