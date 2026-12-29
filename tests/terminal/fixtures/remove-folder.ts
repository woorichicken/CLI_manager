import fs from 'fs'

const REMOVE_FOLDER_TIMEOUT_MS = 15_000
const REMOVE_FOLDER_RETRY_MS = 200

/**
 * The app's shells outlive `app.close()` for a moment and zsh writes `.zsh_history` as it exits. A file written while
 * the folder is being removed leaves ENOTEMPTY, and rmSync's own `maxRetries` tries only the rmdir again, never the
 * new file. So the whole removal starts over until the last shell is gone.
 */
export async function removeFolder(folder: string): Promise<void> {
    const deadline = Date.now() + REMOVE_FOLDER_TIMEOUT_MS
    for (;;) {
        try {
            fs.rmSync(folder, { recursive: true, force: true })
            return
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY' || Date.now() >= deadline) throw error
            await new Promise((resolve) => setTimeout(resolve, REMOVE_FOLDER_RETRY_MS))
        }
    }
}
