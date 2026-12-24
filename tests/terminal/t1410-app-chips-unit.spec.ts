import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

/**
 * T1410 — every program inside a released app is built for that app's chip.
 * The packaging hook is the one electron-builder.yml names, called as electron-builder calls it on a folder shaped like
 * a packed app; the release check runs in a throwaway checkout with stand-ins for spctl and codesign. No app is launched.
 */

const ROOT = path.join(__dirname, '..', '..')
const NODE_PTY = path.join(ROOT, 'node_modules', 'node-pty')
const PTY_IN_APP = 'Contents/Resources/app.asar.unpacked/node_modules/node-pty/build/Release'
const PTY_PROGRAMS = ['pty.node', 'spawn-helper']
const APP_NAME = 'CLI Manager'
const VERSION = '9.9.9'

const CPU = { x86_64: 0x01000007, arm64: 0x0100000c }
type Chip = keyof typeof CPU

const lipo = (file: string) => execFileSync('lipo', ['-archs', file], { encoding: 'utf-8' }).trim().split(/\s+/)
const digest = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')

function thinProgram(chip: Chip): Buffer {
    const program = Buffer.alloc(64)
    program.writeUInt32LE(0xfeedfacf, 0)
    program.writeUInt32LE(CPU[chip], 4)
    return program
}

function universalProgram(chips: Chip[]): Buffer {
    const program = Buffer.alloc(8 + chips.length * 20)
    program.writeUInt32BE(0xcafebabe, 0)
    program.writeUInt32BE(chips.length, 4)
    chips.forEach((chip, i) => program.writeUInt32BE(CPU[chip], 8 + i * 20))
    return program
}

function write(file: string, content: Buffer | string, mode = 0o644) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, { mode })
}

/** An asar archive as Electron reads it: two pickles (the header's size, the header), then the files. */
function asar(files: Record<string, Buffer>): Buffer {
    let offset = 0
    const entries = Object.entries(files).map(([name, content]) => {
        const entry = [name, { size: content.length, offset: String(offset) }] as const
        offset += content.length
        return entry
    })
    const json = Buffer.from(JSON.stringify({ files: { out: { files: Object.fromEntries(entries) } } }))
    const padded = Math.ceil(json.length / 4) * 4
    const head = Buffer.alloc(16 + padded)
    head.writeUInt32LE(4, 0)
    head.writeUInt32LE(8 + padded, 4)
    head.writeUInt32LE(4 + padded, 8)
    head.writeUInt32LE(json.length, 12)
    json.copy(head, 16)
    return Buffer.concat([head, ...Object.values(files)])
}

let folder: string

test.beforeEach(() => {
    test.skip(process.platform !== 'darwin', 'a macOS app')
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 't1410-'))
})

test.afterEach(() => {
    if (folder) fs.rmSync(folder, { recursive: true, force: true })
})

test.describe('T1410 packaging', () => {
    for (const [arch, chip] of [
        ['x64', 'x86_64'],
        ['arm64', 'arm64']
    ] as const) {
        test(`the ${arch} app gets a node-pty for ${chip}, and node_modules stays as it was`, async () => {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { Arch } = require('electron-builder')
            const appOutDir = path.join(folder, 'out')
            const packed = path.join(appOutDir, `${APP_NAME}.app`, PTY_IN_APP)
            const installed = path.join(folder, 'installed')
            fs.mkdirSync(packed, { recursive: true })
            fs.mkdirSync(installed)
            for (const name of PTY_PROGRAMS) {
                fs.copyFileSync(path.join(NODE_PTY, 'build', 'Release', name), path.join(installed, name))
                // As electron-builder packs with USE_HARD_LINKS, or on a CI machine.
                fs.linkSync(path.join(installed, name), path.join(packed, name))
            }
            const own = PTY_PROGRAMS.map((name) => digest(path.join(NODE_PTY, 'build', 'Release', name)))
            const alreadyRight = PTY_PROGRAMS.every((name) => lipo(path.join(installed, name)).includes(chip))

            const hookPath = /^afterPack:\s*(\S+)/m.exec(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf-8'))?.[1]
            if (hookPath) {
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                await require(path.join(ROOT, hookPath)).afterPack({
                    electronPlatformName: 'darwin',
                    arch: Arch[arch],
                    appOutDir,
                    packager: { appInfo: { productFilename: APP_NAME } }
                })
            }

            for (const name of PTY_PROGRAMS) {
                expect(lipo(path.join(packed, name)), `${name} in the ${arch} app`).toContain(chip)
                expect(fs.statSync(path.join(packed, name)).mode & 0o111, `${name} can be run`).toBe(0o111)
            }
            const inApp = PTY_PROGRAMS.map((name) => digest(path.join(packed, name)))
            if (alreadyRight) expect(inApp, 'the build the tests ran on is the one that ships').toEqual(own)
            expect(PTY_PROGRAMS.map((name) => digest(path.join(installed, name))), 'the linked originals').toEqual(own)
            expect(PTY_PROGRAMS.map((name) => digest(path.join(NODE_PTY, 'build', 'Release', name)))).toEqual(own)
        })
    }

    test('packaging stops when another program is for the wrong chip', async () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { afterPack } = require('../../scripts/after-pack.cjs')
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { Arch } = require('electron-builder')
        const app = path.join(folder, `${APP_NAME}.app`)
        for (const name of PTY_PROGRAMS) write(path.join(app, PTY_IN_APP, name), thinProgram('x86_64'), 0o755)
        write(path.join(app, 'Contents/Resources/helper'), thinProgram('arm64'), 0o755)

        const pack = afterPack({
            electronPlatformName: 'darwin',
            arch: Arch.x64,
            appOutDir: folder,
            packager: { appInfo: { productFilename: APP_NAME } }
        })
        await expect(pack).rejects.toThrow('Contents/Resources/helper (arm64)')
    })
})

test.describe('T1410 reading programs', () => {
    test('the chips read are the ones lipo names', () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { chipsOf } = require('../../scripts/app-chips.cjs')
        for (const file of [process.execPath, path.join(NODE_PTY, 'build', 'Release', 'pty.node')]) {
            expect(chipsOf(file), file).toEqual(lipo(file))
        }
        // lipo tells arm64e, the system's own variant, from arm64
        expect(chipsOf('/bin/ls')).toEqual(lipo('/bin/ls').map((name) => name.replace('arm64e', 'arm64')))
    })

    test('other files are not programs, and a program packed in app.asar is one', () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { checkAppChips } = require('../../scripts/app-chips.cjs')
        const app = path.join(folder, 'Some.app')
        const javaClass = Buffer.from('cafebabe00000034', 'hex')
        write(path.join(app, 'Contents/MacOS/Some'), thinProgram('x86_64'), 0o755)
        write(path.join(app, 'Contents/Resources/both'), universalProgram(['arm64', 'x86_64']), 0o755)
        write(path.join(app, 'Contents/Resources/Some.class'), Buffer.concat([javaClass, Buffer.alloc(2000)]))
        write(path.join(app, 'Contents/Resources/empty'), '')
        write(path.join(app, 'Contents/Resources/note.txt'), 'plain text')
        fs.symlinkSync('both', path.join(app, 'Contents/Resources/link'))
        expect(checkAppChips(app, 'x64')).toEqual({ chip: 'x86_64', count: 2, wrong: [] })

        write(
            path.join(app, 'Contents/Resources/app.asar'),
            asar({ 'index.js': Buffer.from('console.log(1)'), empty: Buffer.alloc(0), tool: thinProgram('arm64') })
        )
        expect(checkAppChips(app, 'x64')).toEqual({
            chip: 'x86_64',
            count: 3,
            wrong: [{ file: 'Contents/Resources/app.asar/out/tool', chips: ['arm64'] }]
        })
    })

    test('a folder without programs is refused, not passed', () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { checkAppChips } = require('../../scripts/app-chips.cjs')
        fs.mkdirSync(path.join(folder, 'Empty.app'))
        expect(() => checkAppChips(path.join(folder, 'Empty.app'), 'x64')).toThrow('no program found')
    })
})

test.describe('T1410 release check', () => {
    type Apps = { ptyOfX64?: Chip; ptyOfArm64?: Chip; without?: 'mac' | 'mac-arm64'; refused?: 'mac' | 'mac-arm64' }

    /** Runs release.cjs's artifact check on a release folder made here, in its own process. */
    function verify({ ptyOfX64 = 'x86_64', ptyOfArm64 = 'arm64', without, refused }: Apps) {
        const checkout = path.join(folder, 'checkout')
        const release = path.join(checkout, 'release')
        fs.cpSync(path.join(ROOT, 'scripts'), path.join(checkout, 'scripts'), { recursive: true })
        write(path.join(checkout, 'out/renderer/assets/a.js'), 'dp-agentation-ingest/')
        for (const arch of ['arm64', 'x64']) {
            for (const kind of ['dmg', 'zip']) write(path.join(release, `cli-manager-${VERSION}-${arch}.${kind}`), 'x')
        }
        write(path.join(release, 'latest-mac.yml'), `version: ${VERSION}\n`)

        const apps: [string, Chip, Chip][] = [
            ['mac', 'x86_64', ptyOfX64],
            ['mac-arm64', 'arm64', ptyOfArm64]
        ]
        for (const [name, chip, pty] of apps) {
            if (name === without) continue
            const app = path.join(release, name, `${APP_NAME}.app`)
            write(path.join(app, 'Contents/MacOS', APP_NAME), thinProgram(chip), 0o755)
            for (const program of PTY_PROGRAMS) write(path.join(app, PTY_IN_APP, program), thinProgram(pty), 0o755)
        }

        const bin = path.join(folder, 'bin')
        const verdict = `case "$*" in *"/release/${refused}/"*) echo rejected;; *) echo "source=Notarized Developer ID";; esac`
        write(path.join(bin, 'spctl'), `#!/bin/sh\n${verdict}\n`, 0o755)
        write(path.join(bin, 'codesign'), '#!/bin/sh\necho TeamIdentifier=TEAM\n', 0o755)

        const run = `const r = require('./scripts/release.cjs'); r.verifyArtifacts('${VERSION}'); console.log(r.hasFailed() ? 'REFUSED' : 'ACCEPTED')`
        const out = execFileSync(process.execPath, ['-e', run], {
            cwd: checkout,
            encoding: 'utf-8',
            env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }
        })
        return { out, last: out.trim().split('\n').pop() }
    }

    test('two whole apps pass', () => {
        const { out, last } = verify({})
        expect(last, out).toBe('ACCEPTED')
    })

    test('an x64 app with a program for arm64 is refused, and the program is named', () => {
        const { out, last } = verify({ ptyOfX64: 'arm64' })
        expect(last, out).toBe('REFUSED')
        expect(out).toContain(`${PTY_IN_APP}/pty.node (arm64)`)
    })

    test('an arm64 app with a program for x64 is refused', () => {
        const { out, last } = verify({ ptyOfArm64: 'x86_64' })
        expect(last, out).toBe('REFUSED')
    })

    for (const name of ['mac', 'mac-arm64'] as const) {
        test(`the app in ${name} must be there and notarized`, () => {
            const refused = verify({ refused: name })
            expect(refused.last, refused.out).toBe('REFUSED')
            fs.rmSync(path.join(folder, 'checkout'), { recursive: true })
            const missing = verify({ without: name })
            expect(missing.last, missing.out).toBe('REFUSED')
        })
    }
})
