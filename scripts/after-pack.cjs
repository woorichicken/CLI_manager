/**
 * electron-builder's `afterPack` hook: runs once per chip, after the app's files are in place and before it is signed.
 *
 * node_modules holds node-pty for this Mac's chip only, and electron-builder copies that one into every app. For the
 * other chip it is compiled here from the same patched source, in a temporary folder: node_modules is what the
 * development app and the tests run on, so it is only read. (`npmRebuild: true` compiles inside node_modules and leaves
 * the last chip's build there, or a half-done one when the build is killed.)
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { Arch } = require('electron-builder')
const { CHIP_NAMES, chipsOf, checkAppChips, describeWrong } = require('./app-chips.cjs')

const NODE_PTY = path.join(__dirname, '..', 'node_modules', 'node-pty')
const NODE_PTY_PROGRAMS = ['pty.node', 'spawn-helper']
const COMPILED = path.join('build', 'Release')

/** Compiles node-pty for `arch` in `workFolder` and returns the folder that holds its programs. */
async function compileNodePty(arch, workFolder) {
    const source = fs.realpathSync(NODE_PTY)
    const copy = path.join(workFolder, 'node_modules', 'node-pty')
    const ownBuild = path.join(source, 'build')
    fs.cpSync(source, copy, { recursive: true, dereference: true, filter: (file) => file !== ownBuild })

    const { dependencies = {} } = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf-8'))
    for (const name of Object.keys(dependencies)) {
        const from = path.dirname(require.resolve(`${name}/package.json`, { paths: [source] }))
        fs.cpSync(from, path.join(workFolder, 'node_modules', name), { recursive: true, dereference: true })
    }
    fs.writeFileSync(
        path.join(workFolder, 'package.json'),
        JSON.stringify({ name: 'node-pty-for-another-chip', version: '1.0.0', dependencies: { 'node-pty': '*' } })
    )

    const { rebuild } = await import('@electron/rebuild')
    await rebuild({
        buildPath: workFolder,
        electronVersion: require('electron/package.json').version,
        arch,
        onlyModules: ['node-pty'],
        force: true
    })
    return path.join(copy, COMPILED)
}

async function putNodePtyFor(arch, appPath) {
    const packed = path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', 'node-pty', COMPILED)
    const runsHere = (name) => chipsOf(path.join(packed, name))?.includes(CHIP_NAMES[arch])
    if (NODE_PTY_PROGRAMS.every(runsHere)) return

    const workFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-node-pty-'))
    try {
        const compiled = await compileNodePty(arch, workFolder)
        for (const name of NODE_PTY_PROGRAMS) {
            const target = path.join(packed, name)
            // electron-builder may have hard-linked it to node_modules (CI, USE_HARD_LINKS): writing in place would go through.
            fs.rmSync(target)
            fs.copyFileSync(path.join(compiled, name), target)
            fs.chmodSync(target, 0o755)
        }
        console.log(`  • node-pty compiled for ${arch}`)
    } finally {
        fs.rmSync(workFolder, { recursive: true, force: true })
    }
}

async function afterPack(context) {
    if (context.electronPlatformName !== 'darwin') return
    const arch = Arch[context.arch]
    const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
    await putNodePtyFor(arch, appPath)

    const { wrong } = checkAppChips(appPath, arch)
    if (wrong.length > 0) throw new Error(`the ${arch} app holds programs for another chip: ${describeWrong(wrong)}`)
}

module.exports = { afterPack }
