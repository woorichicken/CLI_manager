#!/usr/bin/env node
/**
 * Builds the System Monitor's recorder (native/resources/main.swift) into native/resources/bin/climanager-resources —
 * one universal binary (arm64 + x86_64), as scripts/build-dictation.cjs does for the dictation helper.
 *
 * macOS only. Elsewhere it prints a note and exits 0: without the helper the System Monitor shows the numbers of the
 * moment and says that it keeps no history.
 *
 * Run by `pnpm build:mac` / `publish:mac` before electron-builder; `pnpm build:resources` alone for dev and tests.
 */
const { spawnSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const SOURCE = path.join(ROOT, 'native/resources/main.swift')
const OUT_DIR = path.join(ROOT, 'native/resources/bin')
const OUT = path.join(OUT_DIR, 'climanager-resources')
// Electron itself needs 11.
const MIN_MACOS = '11.0'
const ARCHES = ['arm64', 'x86_64']

function run(cmd, args) {
    const result = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf-8' })
    if (result.status !== 0) {
        process.stderr.write(result.stdout || '')
        process.stderr.write(result.stderr || '')
        throw new Error(`${cmd} ${args.join(' ')} failed (exit ${result.status})`)
    }
    return result.stdout
}

function main() {
    if (process.platform !== 'darwin') {
        console.log('[build-resources] Not macOS — skipped (the resource history is macOS only).')
        return
    }
    fs.mkdirSync(OUT_DIR, { recursive: true })
    const parts = ARCHES.map((arch) => {
        const part = path.join(OUT_DIR, `climanager-resources-${arch}`)
        run('xcrun', ['swiftc', '-O', '-target', `${arch}-apple-macos${MIN_MACOS}`, SOURCE, '-o', part])
        return part
    })
    run('xcrun', ['lipo', '-create', ...parts, '-output', OUT])
    for (const part of parts) fs.rmSync(part, { force: true })
    fs.chmodSync(OUT, 0o755)
    console.log(`[build-resources] ${path.relative(ROOT, OUT)} (${run('xcrun', ['lipo', '-archs', OUT]).trim()})`)
}

try {
    main()
} catch (error) {
    console.error(`[build-resources] ${error.message}`)
    process.exit(1)
}
