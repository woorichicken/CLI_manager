import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import type { Workspace } from '../../src/shared/types'
import { alive, QuitApp } from './fixtures/quit-app'

test('T1940 removing a workspace ends its hidden and visible shells only', async () => {
    const app = new QuitApp()
    try {
        app.use({ HOME: app.dir, ZDOTDIR: app.dir })
        const job = path.join(app.dir, 'job')
        fs.mkdirSync(job)
        const agent = path.join(app.dir, 'agent')
        fs.writeFileSync(agent, `#!/bin/sh\necho "$PPID" > '${app.startsFile('cron')}'\nexec sleep 60\n`, { mode: 0o755 })
        await app.launch([
            { id: 'target', name: 'Target', path: job, sessions: [app.session('visible')] },
            { id: 'other', name: 'Other', path: app.dir, sessions: [app.session('outside')] }
        ], false, [], { showHomeWorkspace: false })
        await app.waitForStarts(['visible', 'outside'])
        const run = await app.api('/v1/crons', {
            name: 'Background', schedule: '0 8 * * 0', agent, cwd: job, prompt: 'work', runNow: true
        })
        expect(run.status, run.text).toBe(201)
        const sessionId = JSON.parse(run.text).run.sessionId
        const ids = ['cron', 'visible', 'outside']
        await app.waitForStarts(ids)
        const pids = ids.map(id => app.starts(id)[0])
        const running = () => ids.filter((_, index) => alive(pids[index]))
        const rows = (): Workspace[] => JSON.parse(fs.readFileSync(path.join(app.userData, 'config.json'), 'utf8')).workspaces
        expect(running()).toEqual(ids)
        expect(rows().find(w => w.id === 'target')?.sessions.find(s => s.id === sessionId)?.hidden).toBe(true)
        expect(await app.page.evaluate(() => window.api.removeWorkspace('target'))).toBe(true)
        expect(rows().some(w => w.id === 'target')).toBe(false)
        expect(rows().find(w => w.id === 'other')?.sessions.map(s => s.id)).toEqual(['outside'])
        await expect.poll(running).toEqual(['outside'])
        expect(await app.shellOf('outside')).toBe(pids[2])
    } finally {
        await app.dispose()
    }
})
