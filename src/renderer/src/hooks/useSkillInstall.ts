import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentCli } from '../../../shared/gettingStarted'
import { skillInstallCommandFor, type SkillInstallResult } from '../../../shared/onboarding'

const COPIED_MS = 1500

export type SkillInstallFailed = Extract<SkillInstallResult, { status: 'failed' }>

export interface SkillInstall {
    command: string
    apiOn: boolean
    skillPath: string | null
    installing: boolean
    failure: SkillInstallFailed | null
    copied: boolean
    install: () => Promise<void>
    copy: () => Promise<void>
    refresh: () => Promise<void>
}

export function useSkillInstall(agent: AgentCli): SkillInstall {
    const [apiOn, setApiOn] = useState(false)
    const [skillPath, setSkillPath] = useState<string | null>(null)
    const [installing, setInstalling] = useState(false)
    const [failure, setFailure] = useState<SkillInstallFailed | null>(null)
    const [copied, setCopied] = useState(false)
    const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const currentAgent = useRef(agent)
    currentAgent.current = agent
    const command = skillInstallCommandFor(agent)

    const refresh = useCallback(async () => {
        const asked = agent
        const status = await window.api.onboardingAiStatus(asked)
        if (currentAgent.current !== asked) return
        setApiOn(status.apiOn)
        setSkillPath(status.skillPath)
    }, [agent])

    useEffect(() => {
        setFailure(null)
        setSkillPath(null)
        void refresh().catch(() => {})
    }, [refresh])

    useEffect(() => {
        const onFocus = (): void => { void refresh().catch(() => {}) }
        window.addEventListener('focus', onFocus)
        return () => window.removeEventListener('focus', onFocus)
    }, [refresh])

    useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current) }, [])

    const install = useCallback(async () => {
        const asked = agent
        setInstalling(true)
        setFailure(null)
        try {
            const result = await window.api.onboardingInstallSkill(asked)
            if (currentAgent.current !== asked) {
                void refresh().catch(() => {})
                return
            }
            if (result.status === 'installed') setSkillPath(result.path)
            else setFailure(result)
        } finally {
            setInstalling(false)
        }
    }, [agent, refresh])

    const copy = useCallback(async () => {
        try {
            await navigator.clipboard.writeText(command)
            setCopied(true)
            if (copiedTimer.current) clearTimeout(copiedTimer.current)
            copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS)
        } catch {
            setCopied(false)
        }
    }, [command])

    return { command, apiOn, skillPath, installing, failure, copied, install, copy, refresh }
}
