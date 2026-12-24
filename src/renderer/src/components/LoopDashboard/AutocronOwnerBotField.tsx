import { useEffect, useState } from 'react'

/** «event», or that there is no such bot — which stops nothing. */
export function ownerBotWords(bot: string, missing: boolean | undefined, mac?: string): string {
    return missing ? `${bot} — no such bot on ${mac ?? 'this Mac'}. The job runs all the same.` : bot
}

/** «Belongs to» of a job that wakes no bot: whose bot screen lists it, or none. */
export function AutocronOwnerBotField({ value, onChange, label, field, elsewhere }: {
    value: string
    onChange: (name: string) => void
    label: string
    field: string
    /** The job is on another Mac: that Mac's bots (undefined while they are read, null when it did not say). */
    elsewhere?: { name: string; bots: string[] | null | undefined }
}) {
    const [own, setOwn] = useState<string[] | undefined>(undefined)
    const here = elsewhere === undefined
    useEffect(() => {
        if (!here) return undefined
        let alive = true
        void window.api.listBots().then((result) => {
            if (alive) setOwn(result.bots.map((bot) => bot.name))
        }).catch(() => undefined)
        return () => {
            alive = false
        }
    }, [here])
    const bots = here ? own : elsewhere.bots
    const unlisted = value !== '' && !bots?.includes(value)

    return (
        <div>
            <span className={label}>Belongs to</span>
            <select className={field} value={value} onChange={(event) => onChange(event.target.value)} aria-label="Belongs to" data-testid="autocron-owner-bot">
                <option value="">None</option>
                {unlisted && <option value={value}>{value}{bots ? ` — no such bot on ${elsewhere?.name ?? 'this Mac'}` : ''}</option>}
                {bots?.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <p className="mt-1 text-[11px] text-gray-500">
                {bots === null ? `${elsewhere?.name} did not say which bots it has.` : 'Lists the job on that bot\'s screen. It does not wake the bot.'}
            </p>
        </div>
    )
}
