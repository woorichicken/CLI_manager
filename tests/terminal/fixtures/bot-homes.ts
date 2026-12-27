import fs from 'fs'
import path from 'path'

/** A bot's home in a Mac's bots folder: what is given of `soul`, `memory` and `config` is written, the rest stays. */
export function writeBot(root: string, name: string, files: { soul?: string; memory?: string; config?: unknown } = {}): string {
    const home = path.join(root, name)
    fs.mkdirSync(home, { recursive: true, mode: 0o700 })
    const soul = path.join(home, 'SOUL.md')
    if (files.soul !== undefined || !fs.existsSync(soul)) fs.writeFileSync(soul, files.soul ?? `# ${name}\nWho I am.\n`)
    if (files.memory !== undefined) fs.writeFileSync(path.join(home, 'MEMORY.md'), files.memory)
    if (files.config !== undefined) fs.writeFileSync(path.join(home, 'bot.json'), JSON.stringify(files.config))
    return home
}

/** Every file under `root` with its bytes, its time and its inode: any write to it shows. */
export function folderPrint(root: string): string {
    if (!fs.existsSync(root)) return 'none'
    return (fs.readdirSync(root, { recursive: true }) as string[]).sort().map((name) => {
        const file = path.join(root, name)
        const stat = fs.lstatSync(file)
        return [name, stat.ino, stat.mtimeMs, stat.isFile() ? fs.readFileSync(file, 'utf8') : ''].join('|')
    }).join('\n')
}
