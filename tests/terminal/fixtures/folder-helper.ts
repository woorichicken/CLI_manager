import path from 'path'

/** The app's folder helper as the build would write it, for a test without a build. Empty where the code has none. */
export async function buildFolderHelper(dir: string): Promise<string> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const esbuild = require(require.resolve('esbuild', { paths: [require.resolve('vite')] })) as { build(options: unknown): Promise<unknown> }
    const outfile = path.join(dir, 'folderHelper.js')
    return esbuild.build({ entryPoints: [path.resolve('src/main/folderHelper.ts')], bundle: true, format: 'cjs', platform: 'node', outfile, logLevel: 'silent' }).then(() => outfile, () => '')
}
