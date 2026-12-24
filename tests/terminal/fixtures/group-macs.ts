import { expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { shQuote } from '../../../src/shared/remoteSession'
import { sandbox, type Sandbox } from './fake-ssh-host'
import { closeBoxes, sshBox, type SshBox } from './ssh-box'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from '../helpers'

export type Api = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>

export interface TestMac {
    name: string
    /** Its ssh destination, as the others' entries have it. */
    host: string
    box: Sandbox
    ctx: LaunchResult
    call: Api
    config(): Record<string, any>
    /** No ssh gets through to it while this is on. */
    unreachable(on: boolean): void
}

export interface MacPlan {
    /** Its Remote hosts entries. */
    remoteHosts?: Array<Record<string, unknown>>
    config?: Record<string, unknown>
    env?: Record<string, string>
    /** Another build of the app. */
    appRoot?: string
}

export const hostOf = (name: string): string => `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-host`
/** An entry that leads to `to`, as Settings would save it. */
export const entry = (to: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ id: `h-${hostOf(to)}`, name: to, target: hostOf(to), enabled: true, runsCliManager: true, createdAt: 1, ...more })

/** The app's Control API, with the token of its own file. */
async function apiOf(file: string): Promise<Api> {
    await expect.poll(() => fs.existsSync(file), { timeout: 20_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(url + route, {
            method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 'group-macs' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

/**
 * Real apps side by side, each on its own home, reaching each other over a fake ssh that runs on the home of the host it
 * names. No file of this Mac's own `~/.ssh` or `~/.climanager` is read or written.
 */
export async function withMacs(plans: Record<string, MacPlan>, run: (macs: Record<string, TestMac>) => Promise<void>): Promise<void> {
    const temps: string[] = []
    const macs: Record<string, TestMac> = {}
    const names = Object.keys(plans)
    try {
        const boxes = Object.fromEntries(names.map((name) => [name, sandbox({ tmux: false, apiForward: true })]))
        temps.push(...Object.values(boxes).map((box) => box.root))
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-group-macs-'))
        temps.push(root)
        const ssh = path.join(root, 'ssh')
        fs.writeFileSync(ssh, [
            '#!/bin/sh',
            'host=""; skip=""',
            'for a in "$@"; do',
            '  if [ -n "$skip" ]; then skip=""; continue; fi',
            '  case "$a" in -o|-W|-O|-F) skip=1 ;; -*) ;; *) host=$a; break ;; esac',
            'done',
            'case "$host" in',
            ...names.map((name) => `  ${hostOf(name)}|*@${hostOf(name)}) exec ${shQuote(path.join(boxes[name].bin, 'ssh'))} "$@" ;;`),
            'esac',
            'echo "ssh: Could not resolve hostname $host: nodename nor servname provided, or not known" >&2; exit 255', ''
        ].join('\n'), { mode: 0o755 })
        await Promise.all(names.map(async (name) => {
            const plan = plans[name]
            const box = boxes[name]
            const apiHome = path.join(box.home, '.climanager')
            const ctx = await launchAppWithWorkspaces([{ id: `ws-${hostOf(name)}`, path: box.home, name: `${name} work`, sessions: [] }], {
                settings: { controlApi: { enabled: true, port: 0 } },
                env: { HOME: box.home, CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_MAC_NAME: name, CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500', CLIMANAGER_TEST_SSH: ssh, ...plan.env },
                config: { ...plan.config, remoteHosts: plan.remoteHosts ?? [] },
                ...(plan.appRoot ? { appRoot: plan.appRoot } : {})
            })
            const file = path.join(apiHome, 'control-api.json')
            macs[name] = {
                name, host: hostOf(name), box, ctx,
                call: async () => { throw new Error('not up yet') },
                config: () => JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf8')),
                unreachable: (on) => fs.writeFileSync(path.join(box.root, 'fail-hosts'), on ? `${hostOf(name)}\n` : '')
            }
            await resizeMainWindow(ctx.app, 1200, 800)
            macs[name].call = await apiOf(file)
        }))
        await run(macs)
    } finally {
        await Promise.all(Object.values(macs).map((mac) => closeApp(mac.ctx).catch(() => undefined)))
        for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
}

export interface SshMac extends Omit<TestMac, 'box' | 'unreachable'> {
    box: SshBox
}

/** Like `withMacs`, with a real ssh and an sshd of its own for each Mac: the logins the app makes are used for real. */
export async function withSshMacs(plans: Record<string, MacPlan>, before: (boxes: Record<string, SshBox>) => void, run: (macs: Record<string, SshMac>) => Promise<void>): Promise<void> {
    const names = Object.keys(plans)
    const macs: Record<string, SshMac> = {}
    const boxes: Record<string, SshBox> = {}
    try {
        for (const name of names) boxes[name] = await sshBox(name)
        before(boxes)
        await Promise.all(names.map(async (name) => {
            const box = boxes[name]
            const plan = plans[name]
            const self = path.join(box.root, 'self.json')
            fs.writeFileSync(self, JSON.stringify({ port: box.port, hosts: ['127.0.0.1'], hostKey: box.hostKey() }))
            const ctx = await launchAppWithWorkspaces([{ id: `ws-${hostOf(name)}`, path: box.home, name: `${name} work`, sessions: [] }], {
                settings: { controlApi: { enabled: true, port: 0 } },
                env: {
                    HOME: box.home, CLIMANAGER_HOME: path.join(box.home, '.climanager'), CLIMANAGER_TEST_MAC_NAME: name, CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500', CLIMANAGER_TEST_SSH: box.ssh,
                    CLIMANAGER_TEST_SSH_CONTROL_DIR: box.controlDir, CLIMANAGER_TEST_GROUP_SELF: self,
                    // never the CLI Manager that is installed on this machine
                    CLIMANAGER_TEST_REMOTE_BRIDGE: 'exit 3', CLIMANAGER_TEST_HOST_APP: 'No Such App', ...plan.env
                },
                config: { ...plan.config, remoteHosts: plan.remoteHosts ?? [] }, ...(plan.appRoot ? { appRoot: plan.appRoot } : {})
            })
            macs[name] = { name, host: hostOf(name), box, ctx, call: async () => { throw new Error('not up yet') }, config: () => JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf8')) }
            await resizeMainWindow(ctx.app, 1200, 800)
            macs[name].call = await apiOf(path.join(box.home, '.climanager', 'control-api.json'))
        }))
        await run(macs)
    } finally {
        await Promise.all(Object.values(macs).map((mac) => closeApp(mac.ctx).catch(() => undefined)))
        closeBoxes(Object.values(boxes))
    }
}
