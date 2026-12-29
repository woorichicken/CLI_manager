import { test, expect } from '@playwright/test'
import { spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { removeFolder } from './fixtures/remove-folder'

test('T2060 removes a folder while a child process keeps creating files in it', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 't2060-remove-folder-'))
    for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(folder, `seed-${i}`), '')
    const writer = spawn(process.execPath, ['-e', `
const fs = require('fs'), path = require('path')
const folder = process.argv[1]
const end = Date.now() + 500
let i = 0
fs.writeFileSync(path.join(folder, 'f-' + (i++)), '')
process.stdout.write('ready\\n')
while (Date.now() < end) {
    try { fs.writeFileSync(path.join(folder, 'f-' + (i++)), '') } catch {}
}
`, folder], { stdio: ['ignore', 'pipe', 'ignore'] })
    const exited = new Promise<void>((resolve) => writer.once('close', () => resolve()))
    try {
        await new Promise<void>((resolve, reject) => {
            writer.stdout!.once('data', () => resolve())
            writer.once('error', reject)
            writer.once('close', () => resolve())
        })
        await removeFolder(folder)
        await exited
        expect(writer.exitCode).toBe(0)
        expect(fs.existsSync(folder)).toBe(false)
    } finally {
        if (writer.exitCode === null && writer.signalCode === null) writer.kill('SIGKILL')
        await exited
        fs.rmSync(folder, { recursive: true, force: true })
    }
})

test('T2060 throws an error other than ENOTEMPTY at once', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 't2060-remove-folder-err-'))
    const target = path.join(parent, 'child')
    fs.mkdirSync(target)
    fs.chmodSync(parent, 0o555)
    try {
        const started = Date.now()
        await expect(removeFolder(target)).rejects.toMatchObject({ code: 'EACCES' })
        expect(Date.now() - started).toBeLessThan(1_000)
    } finally {
        fs.chmodSync(parent, 0o755)
        fs.rmSync(parent, { recursive: true, force: true })
    }
})
