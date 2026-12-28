import type { Workspace } from '../shared/types'

interface Pin {
    id: string
    names: string[]
}

const MAX_AWAY_PINS = 500

export class AwaySessionPins {
    private pins: Pin[]

    constructor(
        private readonly store: { get(key: string): unknown; set(key: string, value: unknown): void },
        private readonly key: 'awayHostPins' | 'awayForeignPins'
    ) {
        const rows = store.get(key)
        this.pins = Array.isArray(rows) ? rows.filter(row => typeof row?.id === 'string' && Array.isArray(row.names)
            && row.names.every((name: unknown) => typeof name === 'string')).slice(-MAX_AWAY_PINS) : []
    }

    remember(id: string, names: string[]): void {
        this.save([...this.pins.filter(pin => pin.id !== id || !pin.names.some(name => names.includes(name))), { id, names }].slice(-MAX_AWAY_PINS))
    }

    forgetHost(target: string): void {
        if (this.pins.some(pin => pin.names.includes(target))) {
            this.save(this.pins.map(pin => ({ ...pin, names: pin.names.filter(name => name !== target) })).filter(pin => pin.names.length))
        }
    }

    async restore(id: string, name: string, open: (pinned: boolean) => Promise<void>): Promise<void> {
        const pin = this.pins.find(row => row.id === id && row.names.includes(name))
        await open(!!pin)
        if (!pin) return
        const workspaces = this.store.get('workspaces') as Workspace[] | undefined
        if (workspaces?.some(w => w.sessions?.some(s => s.id === id))) this.save(this.pins.filter(row => row !== pin))
    }

    private save(pins: Pin[]): void {
        this.store.set(this.key, pins)
        this.pins = pins
    }
}
