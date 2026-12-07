import { useSyncExternalStore } from 'react'
import type { AgentCli } from '../../../shared/gettingStarted'

let current: AgentCli | undefined
const listeners = new Set<() => void>()

export function setMainAgent(agent: AgentCli | undefined): void {
    if (agent === current) return
    current = agent
    for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

export function useMainAgent(): AgentCli | undefined {
    return useSyncExternalStore(subscribe, () => current)
}
