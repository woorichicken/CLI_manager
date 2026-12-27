import { test, expect } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import setup from '../runTemp'

const marker = '.climanager-test-pid'
const old = new Date(Date.now() - 25 * 60 * 60 * 1000)

function inTempParent(check: (parent: string) => void): void {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'runs-'))
    const keys = ['TMPDIR', 'TEMP', 'KEEP_TEST_TMP', 'PWTEST_CACHE_DIR']
    const saved = new Map(keys.map((key) => [key, process.env[key]]))
    Object.assign(process.env, { TMPDIR: parent, TEMP: parent, KEEP_TEST_TMP: '0' })
    delete process.env.PWTEST_CACHE_DIR
    try {
        check(parent)
    } finally {
        for (const [key, value] of saved) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
        fs.rmSync(parent, { recursive: true, force: true })
    }
}

test('teardown removes only its own run and restores the original temp and cache settings', () => {
    inTempParent((parent) => {
        const cleanup = setup()
        const dir = os.tmpdir()
        expect(path.dirname(dir)).toBe(parent)
        expect(fs.readFileSync(path.join(dir, marker), 'utf8')).toBe(String(process.pid))
        expect(path.dirname(process.env.PWTEST_CACHE_DIR!)).toBe(parent)
        fs.mkdtempSync(path.join(dir, 'fixture-'))
        cleanup()
        expect(os.tmpdir()).toBe(parent)
        expect(process.env.PWTEST_CACHE_DIR).toBeUndefined()
        expect(fs.existsSync(dir)).toBe(false)

        process.env.KEEP_TEST_TMP = '1'
        process.env.PWTEST_CACHE_DIR = path.join(parent, 'custom')
        const keep = setup()
        const kept = os.tmpdir()
        expect(process.env.PWTEST_CACHE_DIR).toBe(path.join(parent, 'custom'))
        keep()
        fs.utimesSync(kept, old, old)
        process.env.KEEP_TEST_TMP = '0'
        setup()()
        expect(fs.existsSync(kept)).toBe(true)
    })
})

test('only an old private run with an old, readable dead owner is collected, without following links', () => {
    test.skip(process.platform === 'win32', 'Unix permissions and symbolic links')
    inTempParent((parent) => {
        const child = spawnSync(process.execPath, ['-e', ''])
        expect(child.status).toBe(0)
        const dead = String(child.pid)
        function run(value = dead, prefix = 'cmt-'): string {
            const dir = fs.mkdtempSync(path.join(parent, prefix))
            if (value) {
                const file = path.join(dir, marker)
                fs.writeFileSync(file, value)
                fs.utimesSync(file, old, old)
            }
            fs.utimesSync(dir, old, old)
            return dir
        }

        const unrelated = run(dead, 'cmt-other-')
        const target = path.join(unrelated, marker)
        const link = path.join(parent, 'cmt-abcdef')
        fs.symlinkSync(unrelated, link)
        const linkedMarker = run('')
        fs.symlinkSync(target, path.join(linkedMarker, marker))
        fs.utimesSync(linkedMarker, old, old)
        const fresh = run()
        fs.utimesSync(fresh, new Date(), new Date())
        const newMarker = run()
        fs.utimesSync(path.join(newMarker, marker), new Date(), new Date())
        const unreadable = run()
        fs.chmodSync(path.join(unreadable, marker), 0)
        const keep = [unrelated, link, linkedMarker, fresh, newMarker, run(''), run('invalid'), run('0'), run(String(process.pid))]
        if (process.geteuid?.() !== 0) keep.push(unreadable)
        const abandoned = run()
        fs.symlinkSync(unrelated, path.join(abandoned, 'outside'))
        fs.utimesSync(abandoned, old, old)

        setup()()
        expect(fs.existsSync(abandoned)).toBe(false)
        for (const dir of keep) expect(fs.existsSync(dir), dir).toBe(true)
        expect(fs.readFileSync(target, 'utf8')).toBe(dead)
    })
})
