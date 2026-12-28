import { useEffect, useState } from 'react'
import { Github } from 'lucide-react'
import { PLUGIN_GITHUB_SPEC_HINT } from '../../../../shared/plugins'

type Reading = { kind: 'empty' } | { kind: 'repo'; repo: string; ref: string | null } | { kind: 'refused' }

/**
 * The line under the GitHub field (review 11-29 P-2): what the pasted text would install, read by main with the same
 * parser the install uses — so the line and the install never disagree. Nothing is fetched while typing; the commit
 * a branch points at is read when From GitHub is pressed.
 */
export function GithubSpecPreview({ spec }: { spec: string }) {
    const [reading, setReading] = useState<Reading>({ kind: 'empty' })

    useEffect(() => {
        const text = spec.trim()
        if (!text) {
            setReading({ kind: 'empty' })
            return
        }
        let live = true
        void window.api.parsePluginGithub(text).then((parsed) => {
            if (live) setReading(parsed ? { kind: 'repo', repo: parsed.repo, ref: parsed.ref } : { kind: 'refused' })
        })
        return () => {
            live = false
        }
    }, [spec])

    if (reading.kind === 'empty') return null
    if (reading.kind === 'refused') {
        return (
            <p className="text-ds-meta text-ds-warning" data-testid="plugin-github-preview" data-state="refused">
                {PLUGIN_GITHUB_SPEC_HINT}
            </p>
        )
    }
    return (
        <p className="text-ds-meta text-ds-ink flex items-center gap-1.5 min-w-0" data-testid="plugin-github-preview" data-state="repo">
            <Github size={11} className="shrink-0 text-ds-success" />
            <span className="text-ds-ink-2 shrink-0">Installs</span>
            <span className="font-mono text-emerald-200 truncate" data-testid="plugin-github-preview-repo">
                github.com/{reading.repo}
            </span>
            <span className="text-ds-ink-2 shrink-0">·</span>
            <span className="font-mono text-ds-ink truncate" data-testid="plugin-github-preview-ref">
                {reading.ref ?? 'default branch'}
            </span>
        </p>
    )
}
