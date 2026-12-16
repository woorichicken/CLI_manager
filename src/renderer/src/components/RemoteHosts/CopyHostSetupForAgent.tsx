import { useState } from 'react'
import { Check, Copy } from 'lucide-react'

const COPIED_MS = 1500

export const HOST_SETUP_PROMPT = [
    'Help me connect two Macs in CLI Manager so sessions opened on one run in CLI Manager on the other.',
    'Use the CLI Manager Control API (the clim skill, or REST at the url in ~/.climanager/control-api.json). Explain each step before you run it.',
    '1. On the Mac that will run the sessions: POST /v1/sessions-from-other-macs {"enabled": true}',
    '2. On the Mac that opens them: POST /v1/hosts {"name": "<name>", "target": "<ssh alias>"} — the alias must already work with ssh.',
    '3. POST /v1/hosts/<name>/check — when CLI Manager is ready there, it turns on «Open new sessions in CLI Manager» (turnedOnCliManager).',
    '4. GET /v1/hosts to confirm. If the check says no-daemon, step 1 is not done on that Mac.'
].join('\n')

/** Copies a prompt an agent can follow through the Control API to set up this page's hosts. */
export function CopyHostSetupForAgent() {
    const [copied, setCopied] = useState(false)
    return (
        <button
            type="button"
            onClick={async () => {
                await navigator.clipboard.writeText(HOST_SETUP_PROMPT)
                setCopied(true)
                setTimeout(() => setCopied(false), COPIED_MS)
            }}
            className="px-2.5 py-1 text-xs rounded bg-white/10 hover:bg-white/15 text-gray-200 flex items-center gap-1 shrink-0"
            title="Copy a prompt an agent can follow through the Control API"
            data-testid="remote-hosts-copy-for-agent"
        >
            {copied ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
            {copied ? 'Copied' : 'Copy for agent'}
        </button>
    )
}
