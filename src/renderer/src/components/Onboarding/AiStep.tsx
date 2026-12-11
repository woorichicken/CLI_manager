import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { CONTROL_API_WARNING, type AgentCli } from '../../../../shared/gettingStarted'
import { AGENT_NAMES } from '../../../../shared/onboarding'
import { useSkillInstall } from '../../hooks/useSkillInstall'
import { AgentLogo } from '../Sidebar/AgentLogo'
import { GHOST_BUTTON, PRIMARY_BUTTON, ROW, StatusPill, StepFooter, StepTitle } from './wizardUi'

const SMALL_BUTTON = 'rounded-md bg-purple-600 px-3 py-1 text-[12.5px] font-semibold text-white hover:bg-purple-500 disabled:opacity-50'

interface AiStepProps {
    agent: AgentCli
    onTurnOnControlApi: () => Promise<void>
    controlApiError: string | null
    onControlApiRunning?: () => void
    onBack: () => void
    onNext: () => void
    onBusyChange: (busy: boolean) => void
}

export function AiStep({ agent, onTurnOnControlApi, controlApiError, onControlApiRunning, onBack, onNext, onBusyChange }: AiStepProps) {
    const { command, apiOn, skillPath, installing, failure, copied, install, copy, refresh } = useSkillInstall(agent)
    const [turningOn, setTurningOn] = useState(false)

    useEffect(() => { onBusyChange(installing) }, [installing, onBusyChange])
    useEffect(() => { if (apiOn) onControlApiRunning?.() }, [apiOn, onControlApiRunning])

    const turnOn = async (): Promise<void> => {
        setTurningOn(true)
        try {
            await onTurnOnControlApi()
        } finally {
            setTurningOn(false)
            await refresh()
        }
    }

    const done = apiOn && !!skillPath
    return (
        <>
            <StepTitle
                optional
                icon={<AgentLogo agent={agent} size={20} className={agent === 'claude' ? '' : 'text-gray-100'} />}
                title={`Let ${AGENT_NAMES[agent]} drive CLI Manager`}
                sub={`${AGENT_NAMES[agent]} can then open sessions here and hand work to other agents.`}
            />
            {!apiOn && <p className="mb-3.5 text-xs leading-relaxed text-gray-400" data-wizard-ai-warning>{CONTROL_API_WARNING}</p>}
            <div className="space-y-2">
                <div className={ROW}>
                    <span>1 · Turn on AI Control API</span>
                    {apiOn
                        ? <StatusPill tone="ok" testId="wizard-api-on">On</StatusPill>
                        : (
                            <button type="button" className={SMALL_BUTTON} disabled={turningOn} onClick={() => void turnOn()} data-wizard-turn-on-api>
                                {turningOn ? 'Turning on…' : 'Turn on'}
                            </button>
                        )}
                </div>
                {controlApiError && !apiOn && <p className="text-xs text-red-300" data-wizard-api-error>{controlApiError}</p>}
                <div className={ROW}>
                    <span>2 · Install the skill for {AGENT_NAMES[agent]}</span>
                    {skillPath
                        ? <StatusPill tone="ok" testId="wizard-skill-installed">Installed</StatusPill>
                        : installing
                            ? <StatusPill tone="busy" testId="wizard-skill-installing"><Loader2 size={11} className="animate-spin" /> Installing…</StatusPill>
                            : <button type="button" className={SMALL_BUTTON} onClick={() => void install()} data-wizard-install-skill>{failure ? 'Try again' : 'Install'}</button>}
                </div>
                {failure && <p className="text-xs leading-snug text-red-300" data-wizard-install-failed={failure.reason}>{failure.message}</p>}
                <div className="flex items-start gap-2 pl-3">
                    <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-gray-500" data-wizard-install-command>{command}</code>
                    <button type="button" className="shrink-0 text-xs text-blue-300 hover:text-blue-200" onClick={() => void copy()} data-wizard-copy-install>
                        {copied ? 'Copied' : 'Copy instead'}
                    </button>
                </div>
            </div>
            <StepFooter
                left={<button type="button" className={GHOST_BUTTON} onClick={onBack} disabled={installing}>Back</button>}
                right={(
                    <>
                        {!done && <button type="button" className={GHOST_BUTTON} onClick={onNext} disabled={installing} data-wizard-later>Do this later</button>}
                        <button type="button" className={PRIMARY_BUTTON} disabled={!done || installing} onClick={onNext} data-wizard-next>Next</button>
                    </>
                )}
            />
        </>
    )
}
