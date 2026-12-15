import fs from 'fs'
import os from 'os'
import path from 'path'
import { REMOTE_CLAUDE_TOKEN_DIR } from '../shared/remoteSession'
import {
    LOCAL_CLAUDE_ACCOUNT_KEY,
    checkLocalClaudeAccountInput,
    localClaudeTokenFile,
    readLocalClaudeAccount,
    type LocalClaudeAccount,
    type LocalClaudeAccountView
} from '../shared/localClaudeAccount'

export interface LocalClaudeAccountKeyStore {
    get(key: string): unknown
    set(key: string, value: unknown): void
    delete(key: string): void
}

export class LocalClaudeAccountSetting {
    constructor(
        private readonly store: LocalClaudeAccountKeyStore,
        private readonly onChange: (view: LocalClaudeAccountView) => void,
        private readonly home: () => string = os.homedir
    ) {}

    current(): LocalClaudeAccount | null {
        return readLocalClaudeAccount(this.store.get(LOCAL_CLAUDE_ACCOUNT_KEY))
    }

    view(): LocalClaudeAccountView {
        const account = this.current()
        if (!account) return { mode: 'none' }
        return { mode: 'fixed', name: account.name, tokenFile: localClaudeTokenFile(account.name), tokenFileFound: this.fileReadable(account.name) }
    }

    set(input: unknown): { ok: true; view: LocalClaudeAccountView } | { ok: false } {
        const next = checkLocalClaudeAccountInput(input)
        if (next === 'bad') return { ok: false }
        if (next) this.store.set(LOCAL_CLAUDE_ACCOUNT_KEY, next)
        else this.store.delete(LOCAL_CLAUDE_ACCOUNT_KEY)
        const view = this.view()
        this.onChange(view)
        return { ok: true, view }
    }

    private fileReadable(name: string): boolean {
        try {
            fs.accessSync(path.join(this.home(), REMOTE_CLAUDE_TOKEN_DIR, `token-${name}`), fs.constants.R_OK)
            return true
        } catch {
            return false
        }
    }
}
