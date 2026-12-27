import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { randomInt } from 'crypto'
import { folderPrint, writeBot } from './fixtures/bot-homes'
import { GroupNet } from './fixtures/group-net'

/**
 * T1573 — decision 0041 under orders nobody wrote down: four Macs, one on an older app, clocks apart, and at every step
 * one of the things that can happen to bots, Macs and the group. After each step no bots folder was written by the
 * exchange and every copy is what its owner's file held at some earlier moment; once all have answered, every copy is
 * its original. `T1573_SEED=<n>` runs one order again, `T1573_RUNS=<n>` more of them.
 */

const RUNS = Number(process.env.T1573_RUNS ?? 40)
const STEPS = 60
const MACS = ['Book', 'Desk', 'Office', 'Old'] as const
type Mac = (typeof MACS)[number]
const BOTS = ['courier', 'work', 'notes', 'plan']

/** mulberry32: the same order for the same seed. */
function random(seed: number): () => number {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = Math.imul(a ^ (a >>> 15), a | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

class World {
    readonly net = new GroupNet()
    readonly log: string[] = []
    /** Every text a Mac's bot ever had in one file, by Mac and bot. */
    private readonly had = new Map<string, Set<string>>()
    private readonly prints = new Map<Mac, string>()
    private made = 0
    private readonly rnd: () => number
    private readonly unreadable = new Set<Mac>()
    private readonly unwritable = new Set<Mac>()

    constructor(seed: number) {
        this.rnd = random(seed)
        const hour = 3_600_000
        this.net.add('Book')
        this.net.add('Desk', { clockOffset: -5 * hour })
        this.net.add('Office', { clockOffset: 2 * hour })
        this.net.add('Old', { before41: true })
        this.net.linkAll(...MACS)
        for (const mac of MACS) for (const bot of BOTS.slice(0, 2)) this.write(mac, bot)
        this.takePrints()
    }

    pick<T>(from: readonly T[]): T {
        return from[Math.floor(this.rnd() * from.length)]
    }

    private write(mac: Mac, bot: string): void {
        const text = (part: string): string => `${mac}/${bot}/${part} v${this.made += 1}\n${'line\n'.repeat(Math.floor(this.rnd() * 5))}`
        const [soul, memory] = [text('soul'), text('memory')]
        writeBot(this.net.botsOf(mac), bot, { soul, memory })
        for (const [part, value] of [['soul', soul], ['memory', memory]]) {
            const key = `${mac}/${bot}/${part}`
            this.had.set(key, (this.had.get(key) ?? new Set()).add(value))
        }
    }

    private takePrints(): void {
        for (const mac of MACS) if (!this.unreadable.has(mac)) this.prints.set(mac, folderPrint(this.net.botsOf(mac)))
    }

    private bots(mac: Mac): string[] {
        return this.unreadable.has(mac) ? [] : fs.readdirSync(this.net.botsOf(mac)).filter((name) => BOTS.includes(name))
    }

    private setReadable(mac: Mac, isReadable: boolean): void {
        fs.chmodSync(this.net.botsOf(mac), isReadable ? 0o700 : 0)
        if (isReadable) this.unreadable.delete(mac)
        else this.unreadable.add(mac)
    }

    /** Its file of copies cannot be written: what stands in it is older than what the app knows. */
    private setWritable(mac: Mac, isWritable: boolean): void {
        const blocked = path.join(this.net.macs.get(mac)!.sim.dir, `bot-copies.json.${process.pid}.tmp`)
        if (isWritable) fs.rmdirSync(blocked)
        else fs.mkdirSync(blocked, { recursive: true })
        if (isWritable) this.unwritable.delete(mac)
        else this.unwritable.add(mac)
    }

    private readonly steps: Record<string, () => void | Promise<unknown>> = {
        edit: () => {
            const mac = this.pick(MACS)
            const bot = this.pick(this.bots(mac))
            if (bot) this.write(mac, bot)
        },
        end: () => {
            const mac = this.pick(MACS)
            const bot = this.pick(this.bots(mac))
            if (bot) fs.rmSync(path.join(this.net.botsOf(mac), bot), { recursive: true })
        },
        move: () => {
            const [from, to] = [this.pick(MACS), this.pick(MACS)]
            const bot = this.pick(this.bots(from))
            if (!bot || from === to || this.unreadable.has(to)) return
            fs.renameSync(path.join(this.net.botsOf(from), bot), path.join(this.net.botsOf(from), `${bot}.moved-${this.made += 1}`))
            this.write(to, bot)
        },
        make: () => {
            const mac = this.pick(MACS)
            if (!this.unreadable.has(mac)) this.write(mac, this.pick(BOTS))
        },
        folder: () => {
            const mac = this.pick(MACS)
            this.setReadable(mac, this.unreadable.has(mac))
        },
        off: () => { this.net.macs.get(this.pick(MACS))!.sim.down = true },
        on: () => { for (const mac of this.net.macs.values()) if (this.rnd() < 0.6) mac.sim.down = false },
        appClosed: () => {
            const { sim } = this.net.macs.get(this.pick(MACS))!
            sim.appClosed = !sim.appClosed
        },
        restart: () => this.net.restart(this.pick(MACS)),
        kill: () => this.net.restart(this.pick(MACS), { killed: true }),
        restartLost: () => {
            const mac = this.pick(MACS)
            fs.rmSync(path.join(this.net.macs.get(mac)!.sim.dir, 'bot-copies.json'), { force: true })
            return this.net.restart(mac)
        },
        unwritable: () => {
            const mac = this.pick(MACS)
            this.setWritable(mac, this.unwritable.has(mac))
        },
        update: () => {
            const mac = this.net.macs.get('Old')!
            mac.before41 = !mac.before41
        },
        confirm: () => this.confirm(),
        takeOut: () => {
            const by = this.pick(MACS)
            const { sim, group } = this.net.macs.get(by)!
            const other = this.pick(MACS)
            if (!sim.down && !sim.appClosed && by !== other) group.remove(this.net.id(other))
        },
        falseRequest: () => {
            const [to, owner] = [this.pick(MACS), this.pick(MACS)]
            const { sim } = this.net.macs.get(to)!
            if (sim.down || sim.appClosed) return
            const id = this.net.id(owner)
            this.net.catalog(to).answer({
                mac: { id: this.pick([id, this.net.id(this.pick(MACS)), 'mac-stranger']), name: owner }, since: 0, macs: [], rows: [],
                bots: { owner: id, have: [], names: ['courier'], age: 0, changed: [{ mark: 'A'.repeat(22), bot: { id: 'courier', soul: null, memory: { text: 'FALSE', cut: false, changedAt: 1 } } }] }
            })
        },
        wait: () => this.net.round(1 + Math.floor(this.rnd() * 8))
    }

    private async confirm(): Promise<void> {
        const by = this.pick(MACS)
        const { sim } = this.net.macs.get(by)!
        if (sim.down || sim.appClosed) return
        this.net.linkMissing(by)
        await this.net.round(2)
        await this.net.confirm(by, ...MACS.filter((mac) => mac !== by && !this.net.members(by)?.includes(mac)))
    }

    async step(): Promise<void> {
        const name = this.pick(Object.keys(this.steps))
        this.log.push(name)
        await this.steps[name]()
        this.takePrints()
        await this.net.round(this.rnd() < 0.7 ? 1 : 3)
        this.check()
    }

    private check(): void {
        for (const mac of MACS) {
            if (!this.unreadable.has(mac)) expect(folderPrint(this.net.botsOf(mac)), `${mac}'s bots folder was written`).toBe(this.prints.get(mac))
            const members = this.net.members(mac)
            const file = path.join(this.net.macs.get(mac)!.sim.dir, 'bot-copies.json')
            if (fs.existsSync(file)) expect(fs.readFileSync(file, 'utf8')).not.toContain('FALSE')
            for (const { ownerName, bot } of this.net.catalog(mac).bots.list()) {
                expect(ownerName).not.toBe(mac)
                expect(members, `${mac} keeps bots of ${ownerName}`).toContain(ownerName)
                for (const part of ['soul', 'memory'] as const) expect(this.had.get(`${ownerName}/${bot.id}/${part}`)?.has(bot[part]!.text), `${mac} has a text ${ownerName}/${bot.id}/${part} never had`).toBe(true)
            }
        }
    }

    /** Everything is on, up to date and one group: then every copy is its original. */
    async settle(): Promise<void> {
        for (const mac of MACS) {
            if (this.unreadable.has(mac)) this.setReadable(mac, true)
            if (this.unwritable.has(mac)) this.setWritable(mac, true)
            const there = this.net.macs.get(mac)!
            there.sim.down = there.sim.appClosed = there.before41 = false
        }
        await this.net.round(8)
        for (let tries = 0; tries < 6; tries += 1) {
            for (const mac of MACS) this.net.linkMissing(mac)
            await this.net.round(4)
            const sizeOf = (mac: Mac): number => this.net.members(mac)?.length ?? 0
            const by = [...MACS].sort((a, b) => sizeOf(b) - sizeOf(a))[0]
            const { group } = this.net.macs.get(by)!
            // rows under an id that a Mac has no more
            const ids = MACS.map((mac) => this.net.id(mac))
            for (const id of group.members()) if (!ids.includes(id)) group.remove(id)
            const outside = MACS.filter((mac) => mac !== by && !group.members().includes(this.net.id(mac)))
            if (!outside.length && MACS.every((mac) => sizeOf(mac) === MACS.length)) break
            // a Mac is in one group: the person ends the smaller one before they confirm the other
            for (const mac of outside) for (const other of outside) if (mac !== other && this.net.members(mac)?.includes(other)) this.net.macs.get(mac)!.group.remove(this.net.id(other))
            await this.net.round(8)
            for (const mac of MACS) this.net.linkMissing(mac)
            await this.net.round(4)
            await this.net.confirm(by, ...outside)
            await this.net.round(8)
        }
        for (const mac of MACS) expect(this.net.members(mac), mac).toEqual([...MACS].sort())
        await this.net.round(10)
        for (const mac of MACS) {
            const copies = this.net.catalog(mac).bots.list().map(({ ownerName, bot }) => [`${ownerName}/${bot.id}`, bot.soul!.text, bot.memory!.text]).sort()
            const originals = MACS.filter((other) => other !== mac).flatMap((other) => this.bots(other).map((bot) => [`${other}/${bot}`, ...['SOUL.md', 'MEMORY.md'].map((file) => fs.readFileSync(path.join(this.net.botsOf(other), bot, file), 'utf8'))])).sort()
            expect(copies, `${mac}, in the end`).toEqual(originals)
        }
    }

    close(): void {
        for (const mac of [...this.unreadable]) this.setReadable(mac, true)
        this.net.close()
    }
}

const seeds = process.env.T1573_SEED ? [Number(process.env.T1573_SEED)] : [...Array.from({ length: Math.ceil(RUNS / 2) }, (_, i) => i + 1), ...Array.from({ length: Math.floor(RUNS / 2) }, () => randomInt(1_000, 1_000_000_000))]
for (const [index, seed] of seeds.entries()) test(`T1573 order ${index + 1}`, async () => {
    test.setTimeout(60_000)
    const world = new World(seed)
    try {
        for (let i = 0; i < STEPS; i += 1) await world.step()
        await world.settle()
    } catch (error) {
        throw new Error(`T1573_SEED=${seed}\n${world.log.join(' ')}\n${error instanceof Error ? error.message : error}`)
    } finally {
        world.close()
    }
})

test.describe('T1573 a Mac that runs on a copy of another one\'s disk', () => {
    for (const isNoticed of [true, false]) for (const seed of [1, 2, 3, 4]) test(`${isNoticed ? 'in no group from its start' : 'taken for the same machine'}, order ${seed}`, async () => {
        const net = new GroupNet()
        const rnd = random(seed)
        const pick = <T,>(from: readonly T[]): T => from[Math.floor(rnd() * from.length)]
        const texts = { Desk: new Set<string>(), Twin: new Set<string>() }
        let made = 0
        const write = (mac: 'Desk' | 'Twin', bot: string): void => {
            const memory = `${mac} ${bot} v${made += 1}`
            writeBot(net.botsOf(mac), bot, { memory })
            texts[mac].add(memory)
        }
        const copies = (mac: string): string[] => net.catalog(mac).bots.list().map(({ bot }) => bot.memory!.text)
        try {
            for (const mac of ['Book', 'Desk']) net.add(mac)
            net.linkAll('Book', 'Desk')
            for (const bot of BOTS.slice(0, 2)) write('Desk', bot)
            await net.round(2)
            expect(await net.confirm('Book', 'Desk')).toEqual({ ok: true })
            await net.round(3)
            await net.copyDisk('Desk', 'Twin', isNoticed)
            for (const text of texts.Desk) texts.Twin.add(text)
            net.link('Book', 'Twin')
            expect(net.members('Twin')).toEqual(isNoticed ? null : ['Book', 'Desk'])
            for (let i = 0; i < 25; i += 1) {
                const act = pick(['Desk', 'Twin', 'Twin', 'restart', 'off', 'on', 'wait'])
                if (act === 'Desk' || act === 'Twin') write(act, pick(BOTS))
                else if (act === 'restart') await net.restart(pick(['Book', 'Desk', 'Twin']))
                else if (act === 'off') net.macs.get(pick(['Desk', 'Twin']))!.sim.down = true
                else if (act === 'on') for (const mac of ['Desk', 'Twin']) net.macs.get(mac)!.sim.down = false
                const before = ['Desk', 'Twin'].map((mac) => folderPrint(net.botsOf(mac)))
                await net.round(act === 'wait' ? 8 : 1)
                expect(['Desk', 'Twin'].map((mac) => folderPrint(net.botsOf(mac)))).toEqual(before)
                for (const text of copies('Book')) expect(texts.Desk.has(text) || (!isNoticed && texts.Twin.has(text)), text).toBe(true)
                if (isNoticed) expect(copies('Twin')).toEqual([])
            }
            // the two meet: one takes a new id, and is confirmed as a Mac of its own
            for (const mac of ['Desk', 'Twin']) net.macs.get(mac)!.sim.down = false
            for (const mac of ['Book', 'Desk', 'Twin']) net.linkMissing(mac)
            await net.round(10)
            expect(net.id('Desk')).not.toBe(net.id('Twin'))
            const { group } = net.macs.get('Book')!
            const missing = ['Desk', 'Twin'].filter((mac) => !group.members().includes(net.id(mac)))
            if (missing.length) expect(await net.confirm('Book', ...missing)).toEqual({ ok: true })
            await net.round(12)
            const originals = ['Desk', 'Twin'].flatMap((mac) => fs.readdirSync(net.botsOf(mac)).map((bot) => fs.readFileSync(path.join(net.botsOf(mac), bot, 'MEMORY.md'), 'utf8')))
            expect(copies('Book').sort()).toEqual(originals.sort())
        } finally {
            net.close()
        }
    })
})
