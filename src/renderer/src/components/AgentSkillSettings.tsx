import { useState } from 'react'
import { Loader2, Check, Puzzle } from 'lucide-react'
import { AGENT_CLIS, type AgentCli } from '../../../shared/gettingStarted'
import { AGENT_NAMES, defaultMainAgent } from '../../../shared/onboarding'
import { useSkillInstall } from '../hooks/useSkillInstall'
import { useMainAgent } from '../hooks/useMainAgent'
import { useAgentCliStatus } from '../hooks/useAgentCliStatus'
import { AgentLogo } from './Sidebar/AgentLogo'

export function AgentSkillSettings({ apiEnabled }: { apiEnabled: boolean }) {
    const mainAgent = useMainAgent()
    const statuses = useAgentCliStatus()
    const [picked, setPicked] = useState<AgentCli | null>(null)
    const agent = picked ?? defaultMainAgent(statuses, mainAgent)
    const { command, skillPath, installing, failure, copied, install, copy } = useSkillInstall(agent)

    return (
        <div className="mb-8 pb-6 border-b border-white/10" data-settings-agent-skill>
            <h3 className="text-sm font-semibold text-white mb-1 flex items-center gap-2">
                <Puzzle size={14} className="text-emerald-400" />
                Agent Skill
            </h3>
            <p className="text-xs text-gray-400 mb-4">
                Teaches an agent how to use the AI Control API — open sessions here, hand work to other agents and read the results.
                Installed with the <code className="font-mono text-gray-300">skills</code> CLI, one agent at a time.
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
                        className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs transition-colors disabled:opacity-50 ${option === agent ? 'border-emerald-500/60 bg-emerald-500/10 text-white' : 'border-white/10 text-gray-300 hover:bg-white/5'}`}
                        data-agent-skill-agent={option}
                    >
                        <AgentLogo agent={option} size={13} className={option === 'claude' ? '' : 'text-gray-100'} />
                        {AGENT_NAMES[option]}
                    </button>
                ))}
            </div>

            <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                    <p className="text-sm text-gray-300">Install the CLI Manager skill for {AGENT_NAMES[agent]}</p>
                    {skillPath && <p className="text-xs text-gray-500 mt-1 truncate" title={skillPath} data-agent-skill-path>{skillPath}</p>}
                </div>
                {skillPath ? (
                    <span className="flex items-center gap-1 text-xs text-emerald-400 shrink-0" data-agent-skill-installed>
                        <Check size={13} /> Installed
                    </span>
                ) : installing ? (
                    <span className="flex items-center gap-1.5 text-xs text-gray-300 shrink-0" data-agent-skill-installing>
                        <Loader2 size={13} className="animate-spin" /> Installing…
                    </span>
                ) : (
                    <button
                        type="button"
                        onClick={() => {
                            setPicked(agent)
                            void install()
                        }}
                        className="px-3 py-1 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded shrink-0"
                        data-agent-skill-install
                    >
                        {failure ? 'Try again' : 'Install'}
                    </button>
                )}
            </div>
            {failure && <p className="text-xs text-red-300 mt-2 leading-snug" data-agent-skill-failed={failure.reason}>{failure.message}</p>}
            <div className="flex items-start gap-2 mt-2">
                <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-gray-500" data-agent-skill-command>{command}</code>
                <button type="button" onClick={() => void copy()} className="shrink-0 text-xs text-blue-300 hover:text-blue-200" data-agent-skill-copy>
                    {copied ? 'Copied' : 'Copy instead'}
                </button>
            </div>
            {!apiEnabled && (
                <p className="text-xs text-amber-300/90 mt-3" data-agent-skill-api-off>
                    The skill drives the AI Control API — turn it on above for the agent to reach this app.
                </p>
            )}
        </div>
    )
}
