import { useEffect, useState } from 'react'
import type { ChatPreferences } from '../../../shared/conversation'
import type { DictationLocaleOption } from '../../../shared/dictation'

interface Props {
    locale: string
    update(patch: Partial<ChatPreferences>): void
}

/**
 * Settings › Chat › Dictation language: lets a person choose an on-device speech recognition
 * language instead of always following the Mac's system language (default: Mac language).
 */
export function DictationLanguageSetting({ locale, update }: Props) {
    const [locales, setLocales] = useState<DictationLocaleOption[]>([])
    const [systemLocale, setSystemLocale] = useState('')
    const [loaded, setLoaded] = useState(false)

    useEffect(() => {
        let alive = true
        window.api
            .dictationLocales()
            .then((result) => {
                if (!alive) return
                setLocales(result.locales)
                setSystemLocale(result.systemLocale)
                setLoaded(true)
            })
            .catch(() => {
                if (alive) setLoaded(true)
            })
        return () => {
            alive = false
        }
    }, [])

    const sameLocale = (a: string, b: string): boolean => a.replace(/_/g, '-').toLowerCase() === b.replace(/_/g, '-').toLowerCase()
    const systemMatch = systemLocale ? locales.find((item) => sameLocale(item.id, systemLocale)) : undefined
    const systemHint = systemMatch?.label || systemLocale
    const hasMissingSaved = Boolean(locale) && loaded && !locales.some((item) => item.id === locale)

    return (
        <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3" data-testid="chat-dictation-language-settings">
            <div>
                <p className="text-sm text-white">Dictation language</p>
                <p className="text-xs text-gray-400 mt-0.5">
                    Language the Chat mic listens for on this Mac. Only languages this Mac can recognize on the device are listed.
                </p>
                {loaded && locales.length === 0 && (
                    <p className="text-xs text-gray-500 mt-1" data-testid="chat-setting-dictation-language-empty">
                        No on-device speech languages reported on this Mac.
                    </p>
                )}
            </div>
            <select
                data-testid="chat-setting-dictation-language"
                aria-label="Dictation language"
                value={locale}
                onChange={(event) => update({ dictationLocale: event.target.value || undefined })}
                className="px-2.5 py-1.5 text-xs text-white bg-black/40 border border-white/15 rounded-md focus:outline-none focus:border-blue-500 max-w-[220px] shrink-0"
            >
                <option value="">{systemHint ? `Mac language (${systemHint})` : 'Mac language'}</option>
                {hasMissingSaved && <option value={locale}>{locale} (not on this Mac)</option>}
                {locales.map((item) => (
                    <option key={item.id} value={item.id}>
                        {item.label}
                    </option>
                ))}
            </select>
        </div>
    )
}
