import { readdirSync, statSync } from 'fs'
import path from 'path'

const MOST_FOUND = 100
const SKIPPED_FOLDERS = ['.git', 'node_modules', '.next', 'dist', 'build', '.turbo', '.cache', 'coverage']

export interface FoundFile {
    path: string
    relativePath: string
    name: string
}

/** Files under a folder whose name or relative path holds the query, in the order of the disk's listing. */
export function filesNamed({ folder, query }: { folder: string; query: string }): FoundFile[] {
    const wanted = query.toLowerCase()
    const files: FoundFile[] = []
    const search = (dir: string): void => {
        let names: string[]
        try {
            names = readdirSync(dir)
        } catch {
            return
        }
        for (const name of names) {
            if (files.length >= MOST_FOUND) return
            const full = path.join(dir, name)
            const relativePath = path.relative(folder, full)
            try {
                const stat = statSync(full)
                if (stat.isDirectory()) {
                    if (!SKIPPED_FOLDERS.includes(name) && !name.startsWith('.')) search(full)
                } else if (stat.isFile() && (name.toLowerCase().includes(wanted) || relativePath.toLowerCase().includes(wanted))) {
                    files.push({ path: full, relativePath, name })
                }
            } catch {
                continue
            }
        }
    }
    if (query) search(folder)
    return files
}
