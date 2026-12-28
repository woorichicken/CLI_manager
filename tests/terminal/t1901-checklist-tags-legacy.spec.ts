import { test, expect } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { closeApp, launchAppWithWorkspaces } from './helpers'

test('T1901 a pre-tag app can edit a title and add items without erasing saved tags', async () => {
    const old = process.env.T1901_OLD_APP
    test.skip(!old, 'T1901_OLD_APP points to a built app without checklist tags')
    test.setTimeout(50_000)
    const dir = mkdtempSync(join(tmpdir(), 'legacy-tags-'))
    let checklists: unknown[] = []
    let id = ''
    try {
        for (const step of ['create', 'legacy', 'read']) {
            const ctx = await launchAppWithWorkspaces([{ name: 'Example', id: 'test', path: dir, sessions: [] }], {
                noTerminals: true,
                appRoot: step === 'legacy' ? old : undefined,
                settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false, portMonitorEnabled: false },
                config: { checklists },
                env: { HOME: dir, CLIMANAGER_HOME: join(dir, step), CLAUDE_CONFIG_DIR: join(dir, 'claude'), CODEX_HOME: join(dir, 'codex'), ZDOTDIR: dir }
            })
            try {
                const { url, token } = JSON.parse(readFileSync(join(dir, step, 'control-api.json'), 'utf8'))
                const request = async (route: string, body?: unknown) => {
                    const response = await fetch(url + '/v1/checklists' + route, {
                        method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                        body: JSON.stringify(body)
                    })
                    expect(response.ok).toBe(true)
                    return (await response.json()).checklist
                }
                if (step === 'create') {
                    const list = await request('', { title: 'Mail', tags: ['feedback'], items: ['Read'] })
                    id = list.id
                } else if (step === 'legacy') {
                    expect(await request('/' + id)).not.toHaveProperty('tags')
                    await request('/' + id, { title: 'Reports' })
                    await request('', { title: 'Reports', items: ['Review'] })
                } else {
                    const list = await request('/' + id)
                    expect(list).toMatchObject({ title: 'Reports', tags: ['feedback'] })
                    expect(list.items).toHaveLength(2)
                }
                checklists = JSON.parse(readFileSync(join(ctx.userDataDir, 'config.json'), 'utf8')).checklists
                expect(checklists).toMatchObject([{ id, tags: ['feedback'] }])
            } finally {
                await closeApp(ctx)
            }
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})
