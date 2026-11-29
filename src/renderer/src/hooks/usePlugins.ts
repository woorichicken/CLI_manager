import { useEffect, useState } from 'react'
import type { PluginsOverview } from '../../../shared/plugins'

const EMPTY: PluginsOverview = { enabled: false, plugins: [] }

/**
 * The installed plugins and their states (decision 0016), kept fresh by main's `plugins-changed`. Reading it starts
 * nothing: with the switch off main has no process to report.
 */
export function usePlugins(): { overview: PluginsOverview; refresh: () => void } {
    const [overview, setOverview] = useState<PluginsOverview>(EMPTY)
    const [tick, setTick] = useState(0)
    useEffect(() => {
        let live = true
        void window.api
            .pluginsOverview()
            .then((next) => live && setOverview(next))
            .catch(() => undefined)
        return () => {
            live = false
        }
    }, [tick])
    useEffect(() => window.api.onPluginsChanged(() => setTick((value) => value + 1)), [])
    return { overview, refresh: () => setTick((value) => value + 1) }
}
