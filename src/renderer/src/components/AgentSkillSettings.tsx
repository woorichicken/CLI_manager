import { useState } from 'react'
import { Loader2, Check, Puzzle } from 'lucide-react'
import { AGENT_CLIS, type AgentCli } from '../../../shared/gettingStarted'
import { AGENT_NAMES, defaultMainAgent } from '../../../shared/onboarding'
import { useSkillInstall } from '../hooks/useSkillInstall'
import { useMainAgent } from '../hooks/useMainAgent'
import { useAgentCliStatus } from '../hooks/useAgentCliStatus'
import { AgentLogo } from './Sidebar/AgentLogo'
import { Button, CopyButton } from './ui'

export function AgentSkillSettings({ apiEnabled }: { apiEnabled: boolean }) {
    const mainAgent = useMainAgent()
    const statuses = useAgentCliStatus()
    const [picked, setPicked] = useState<AgentCli | null>(null)
    const agent = picked ?? defaultMainAgent(statuses, mainAgent)
    const { command, skillPath, installing, failure, install } = useSkillInstall(agent)

    return (
        <div className="mb-8 pb-6 border-b border-ds-line" data-settings-agent-skill>
            <h3 className="text-ds-label font-semibold text-ds-ink mb-1 flex items-center gap-2">
                <Puzzle size={14} className="text-ds-success" />
                Agent Skill
            </h3>
            <p className="text-ds-control text-ds-ink-2 mb-4">
                Teaches an agent how to use the AI Control API — open sessions here, hand work to other agents and read the results.
                Installed with the <code className="font-mono text-ds-ink">skills</code> CLI, one agent at a time.
            </p>

            <div className="flex flex-wrap gap-1.5 mb-3" role="radiogroup" aria-label="Agent">
                {AGENT_CLIS.map((option) => (
                    <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={option === agent}
                        disabled={installing}
                        onClick={() => setPicked(option)}
                        className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-ds-control transition-colors disabled:opacity-50 ${option === agent ? 'border-emerald-500/60 bg-emerald-500/10 text-white' : 'border-ds-line text-ds-ink hover:bg-white/5'}`}
                        data-agent-skill-agent={option}
                    >
                        <AgentLogo agent={option} size={13} className={option === 'claude' ? '' : 'text-gray-100'} />
                        {AGENT_NAMES[option]}
                    </button>
                ))}
            </div>

            <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                    <p className="text-ds-label text-ds-ink">Install the CLI Manager skill for {AGENT_NAMES[agent]}</p>
                    {skillPath && <p className="text-ds-control text-ds-ink-2 mt-1 truncate" title={skillPath} data-agent-skill-path>{skillPath}</p>}
                </div>
                {skillPath ? (
                    <span className="flex items-center gap-1 text-ds-control text-ds-success shrink-0" data-agent-skill-installed>
                        <Check size={13} /> Installed
                    </span>
                ) : installing ? (
                    <span className="flex items-center gap-1.5 text-ds-control text-ds-ink shrink-0" data-agent-skill-installing>
                        <Loader2 size={13} className="animate-spin" /> Installing…
                    </span>
                ) : (
                    <Button
                        type="button"
                        onClick={() => {
                            setPicked(agent)
                            void install()
                        }}
                        data-agent-skill-install
                    >
                        {failure ? 'Try again' : 'Install'}
                    </Button>
                )}
            </div>
            {failure && <p className="text-ds-control text-ds-danger mt-2 leading-snug" data-agent-skill-failed={failure.reason}>{failure.message}</p>}
            <div className="flex items-start gap-2 mt-2">
                <code className="min-w-0 flex-1 break-all font-mono text-ds-meta text-ds-ink-2" data-agent-skill-command>{command}</code>
                <CopyButton value={command} label="installation command" aria-label="Copy instead" data-agent-skill-copy />
            </div>
            {!apiEnabled && (
                <p className="text-ds-control text-ds-warning mt-3" data-agent-skill-api-off>
                    The skill drives the AI Control API — turn it on above for the agent to reach this app.
                </p>
            )}
        </div>
    )
}
