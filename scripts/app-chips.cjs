#!/usr/bin/env node
/**
 * Which chips the programs inside a built .app are for.
 *
 * macOS signs, notarizes and starts an app whose own executable is right while a program inside it is for another
 * chip; that one fails only when the app uses it. So every Mach-O file is read, the ones packed in app.asar too.
 *
 *   node scripts/app-chips.cjs "<path to>/CLI Manager.app" x64|arm64      exit 1 when a program lacks that chip
 *
 * Read-only. Used by after-pack.cjs (before signing) and release.cjs (on the finished apps).
 */
const fs = require('fs')
const path = require('path')

/** electron-builder's name for a chip → the name `lipo -archs` prints. */
const CHIP_NAMES = { x64: 'x86_64', arm64: 'arm64' }

// <mach/machine.h>, <mach-o/loader.h>, <mach-o/fat.h>
const CPU_TYPES = new Map([
    [0x01000007, 'x86_64'],
    [0x0100000c, 'arm64'],
    [0x00000007, 'i386']
])
const THIN_BIG_ENDIAN = new Set([0xfeedface, 0xfeedfacf])
const THIN_LITTLE_ENDIAN = new Set([0xcefaedfe, 0xcffaedfe])
const FAT_ENTRY_BYTES = new Map([
    [0xcafebabe, 20],
    [0xcafebabf, 32]
])
// A Java class starts with 0xcafebabe too, then its version, which is 45 or more. No Mach-O holds that many chips.
const MAX_FAT_CHIPS = 30
const HEAD_BYTES = 8 + MAX_FAT_CHIPS * 32

const chipName = (cpuType) => CPU_TYPES.get(cpuType) ?? `cpu-${cpuType}`

/** The chips of a Mach-O file from its first bytes, or null when it is not one. */
function chipsInHead(head) {
    if (head.length < 8) return null
    const magic = head.readUInt32BE(0)
    if (THIN_LITTLE_ENDIAN.has(magic)) return [chipName(head.readUInt32LE(4))]
    if (THIN_BIG_ENDIAN.has(magic)) return [chipName(head.readUInt32BE(4))]

    const entryBytes = FAT_ENTRY_BYTES.get(magic)
    const count = head.readUInt32BE(4)
    if (!entryBytes || count === 0 || count > MAX_FAT_CHIPS || head.length < 8 + count * entryBytes) return null
    return Array.from({ length: count }, (_, i) => chipName(head.readUInt32BE(8 + i * entryBytes)))
}

function readAt(fd, position, length) {
    const buffer = Buffer.alloc(length)
    return buffer.subarray(0, fs.readSync(fd, buffer, 0, length, position))
}

function withFile(file, read) {
    const fd = fs.openSync(file, 'r')
    try {
        return read(fd)
    } finally {
        fs.closeSync(fd)
    }
}

const chipsOf = (file) => withFile(file, (fd) => chipsInHead(readAt(fd, 0, HEAD_BYTES)))

/** Mach-O files packed inside an asar archive (Electron's format: a pickled JSON header, then the files end to end). */
function programsInAsar(archive) {
    return withFile(archive, (fd) => {
        const sizes = readAt(fd, 0, 16)
        const filesStart = 8 + sizes.readUInt32LE(4)
        const header = JSON.parse(readAt(fd, 16, sizes.readUInt32LE(12)).toString('utf-8'))
        const found = []
        const walk = (entries, parent) => {
            for (const [name, entry] of Object.entries(entries)) {
                const inside = path.join(parent, name)
                if (entry.files) walk(entry.files, inside)
                else if (entry.offset !== undefined) {
                    const chips = chipsInHead(readAt(fd, filesStart + Number(entry.offset), Math.min(entry.size, HEAD_BYTES)))
                    if (chips) found.push({ file: inside, chips })
                }
            }
        }
        walk(header.files, archive)
        return found
    })
}

/** Every Mach-O file of the app as `{ file, chips }`. Links are skipped: what they point to in the app is read itself. */
function programsIn(folder) {
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const file = path.join(folder, entry.name)
        if (entry.isDirectory()) return programsIn(file)
        if (!entry.isFile()) return []
        if (entry.name.endsWith('.asar')) return programsInAsar(file)
        const chips = chipsOf(file)
        return chips ? [{ file, chips }] : []
    })
}

/** `arch` is electron-builder's name. `wrong` are the programs not built for it, by their path in the app. */
function checkAppChips(appPath, arch) {
    const chip = CHIP_NAMES[arch]
    if (!chip) throw new Error(`no such chip: ${arch}`)
    const programs = programsIn(appPath)
    if (programs.length === 0) throw new Error(`no program found in ${appPath}`)
    const wrong = programs
        .filter(({ chips }) => !chips.includes(chip))
        .map(({ file, chips }) => ({ file: path.relative(appPath, file), chips }))
    return { chip, count: programs.length, wrong }
}

const describeWrong = (wrong) => wrong.map(({ file, chips }) => `${file} (${chips.join(' ')})`).join(', ')

function main() {
    const [appPath, arch] = process.argv.slice(2)
    if (!appPath || !CHIP_NAMES[arch]) {
        console.error('Usage: node scripts/app-chips.cjs <path to the .app> x64|arm64')
        return 2
    }
    const { chip, count, wrong } = checkAppChips(appPath, arch)
    if (wrong.length === 0) {
        console.log(`OK — all ${count} programs are built for ${chip}`)
        return 0
    }
    console.log(`WRONG CHIP — ${wrong.length} of ${count} programs are not built for ${chip}:`)
    for (const { file, chips } of wrong) console.log(`  ${file} (${chips.join(' ')})`)
    return 1
}

if (require.main === module) process.exit(main())

module.exports = { CHIP_NAMES, chipsOf, checkAppChips, describeWrong }
