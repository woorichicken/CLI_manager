/**
 * Masks credentials in terminal text before it leaves the app in a feedback report.
 *
 * Terminals are where people paste tokens, print env files and log in. A report
 * carries the last lines of one terminal, so anything shaped like a credential
 * is replaced first. The patterns lean towards masking too much: a hidden
 * harmless value costs a line of context, a leaked key costs a rotation.
 * The screenshot is not covered — it shows the screen as it is.
 */

export const MASK = '[REDACTED]'

/** Prefixed vendor tokens. The prefix makes them safe to match anywhere in a line. */
const VENDOR_TOKENS: RegExp[] = [
    /\bsk-[A-Za-z0-9_-]{16,}/g, // OpenAI, Anthropic (sk-ant-…)
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, // GitHub
    /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
    /\bglpat-[A-Za-z0-9_-]{20,}/g, // GitLab
    /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
    /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
    /\bAIza[0-9A-Za-z_-]{35}/g, // Google API key
    /\b[rs]k_live_[0-9A-Za-z]{16,}/g, // Stripe
    /\bnpm_[A-Za-z0-9]{30,}/g,
    /\blin_api_[A-Za-z0-9]{20,}/g, // Linear
    /\bsbp_[A-Za-z0-9]{20,}/g, // Supabase personal token
    /\bdp_[a-z]+_[A-Za-z0-9_-]{8,}/g, // Lasso Run keys (dp_ingest_…)
    /\b(?=eyJ)(?<=(?<![A-Za-z0-9_-])(?:(?!\beyJ)[A-Za-z0-9_-])*)eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
    /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g, // Telegram bot token
    /\bvcp_[A-Za-z0-9]{20,}/g, // Vercel
    /\bhttps:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[^\s"'<>)]+/g, // Slack webhook URL
    // Cloudflare API tokens have no prefix: 40 token characters with upper case, lower case and a digit (a git id is lower-case hex)
    /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]{0,39}[A-Z])(?=[A-Za-z0-9_-]{0,39}[a-z])(?=[A-Za-z0-9_-]{0,39}\d)[A-Za-z0-9_-]{40}(?![A-Za-z0-9_-])/g
]

/**
 * `NAME=value`, `name: value`, `"name": "value"` where the name says it is secret.
 * Group 1 is the name, 2 the separator (quotes included), 3 the value.
 */
const SECRET_NAME_WORDS = String.raw`password|passwd|passphrase|secret|token|api[_ -]?key|access[_ -]?key|private[_ -]?key|credential`
/** The separator: `:` or `=` (a markdown `**` around the name included), or ` is ` in a sentence («the password is …»). */
const SECRET_SEPARATOR = String.raw`(\**["']?(?:\s*[:=]\s*|\s+is\s+)\**["']?)`
const FIRST_WORD_CHAR_OF_NAME = String.raw`(?=\w)(?<!\w[.-]*)`
const UP_TO_LAST_SECRET_WORD = String.raw`(?=(?<upToLastSecretWord>[A-Za-z0-9_.-]*(?:${SECRET_NAME_WORDS})))\k<upToLastSecretWord>`
const SECRET_ASSIGNMENT = new RegExp(
    String.raw`${FIRST_WORD_CHAR_OF_NAME}(${UP_TO_LAST_SECRET_WORD}[A-Za-z0-9_.-]*)${SECRET_SEPARATOR}([^\s"',;*]{4,})`,
    'gi'
)
/** Korean names (`비번: …`, `비밀번호는 …`, `암호 = …`): no `\b` — a Hangul letter is no word character to it. */
const KOREAN_SECRET_NAMES = String.raw`비밀번호|비번|암호|패스워드|토큰|시크릿|API\s?키|api\s?키|액세스\s?키`
const KOREAN_SECRET_ASSIGNMENT = new RegExp(
    String.raw`(${KOREAN_SECRET_NAMES})(\**["']?\s*(?:[:=]|은|는|이|가)\s*\**["']?)([^\s"',;*]{4,})`,
    'g'
)
/** A line without one of these words cannot match SECRET_ASSIGNMENT. */
const SECRET_NAME_WORD = new RegExp(`${SECRET_NAME_WORDS}|${KOREAN_SECRET_NAMES}`, 'i')

/** `Authorization: Bearer …` and the like. Case-sensitive so prose ("basic usage") is left alone. */
const AUTH_SCHEME = /\b(Bearer|Basic)(\s+)[A-Za-z0-9._~+/=-]{12,}/g

/** `scheme://user:password@host` */
const URL_CREDENTIALS = /(:\/\/(?<=\b[a-z][a-z0-9+.-]*:\/\/)[^\s:@/]+:)([^\s@/]+)@/gi

const PRIVATE_KEY_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/
const PRIVATE_KEY_END = /-----END [A-Z0-9 ]*PRIVATE KEY-----/
/** Whether a key's end is on the line with no other key begun after it (two files printed one after the other can share a line). */
function endsPrivateKey(line: string): boolean {
    const lastOf = (mark: RegExp): number => [...line.matchAll(new RegExp(mark, 'g'))].at(-1)?.index ?? -1
    return lastOf(PRIVATE_KEY_END) > lastOf(PRIVATE_KEY_BEGIN)
}

/**
 * Characters of a token (a key, a path, a URL). A row cut between two of them may have split a
 * secret. Not `%` or `~`: a zsh prompt starts with them, and a prompt row is never a continuation.
 */
const TOKEN_CHAR = /^[A-Za-z0-9_\-+/=.:@]$/

/** Shorter user names are ordinary words; replacing them would garble the text. */
const MIN_USERNAME_LENGTH = 3

export interface MaskOptions {
    /** Replaced with `~`, so reports do not carry the account's folder. */
    homeDir?: string
    /** Replaced where it reads as an account (`name@host`, the shell prompt). */
    username?: string
    /**
     * Rows touching mid-word are joined by default, for a terminal's cut lines. A file's lines were never cut, and
     * its line numbers have to stay true: false keeps one line out for each line in.
     */
    joinLines?: boolean
}

export interface MaskResult {
    lines: string[]
    /** How many values were masked. */
    masked: number
    /** How many input lines each output line is: more than 1 where cut rows were joined back. */
    joined: number[]
}

export function maskSecretLines(lines: string[], options: MaskOptions = {}): MaskResult {
    let masked = 0
    let inPrivateKey = false
    const { rows, joined } = options.joinLines === false ? { rows: lines, joined: lines.map(() => 1) } : joinSplitSecrets(lines, options)
    const out = rows.map((line) => {
        if (inPrivateKey || PRIVATE_KEY_BEGIN.test(line)) {
            inPrivateKey = !endsPrivateKey(line)
            masked++
            return MASK
        }
        const result = maskLine(line, options)
        masked += result.masked
        return result.text
    })
    return { lines: out, masked, joined }
}

/** What a private key's lines look like after its first: base64, the headers of an encrypted one, its last line. */
const PRIVATE_KEY_REST = /^\s*[A-Za-z0-9+/]+={0,2}\s*$|[A-Za-z0-9+/]{40,}|^\s*(?:Proc-Type|DEK-Info):|^\s*$|-----END [A-Z0-9 ]*PRIVATE KEY-----/

/** More lines than a private key takes (8192 bits: 100). Read this many more than are shown, and what is cut knows it is a key. */
export const PRIVATE_KEY_LINES = 120

/**
 * Keeps the last `max` lines, in place. The first line of a private key is what hides the rest of it: when that one goes
 * and the key does not, it stands in for the first line kept. Only as long as the lines read like a key, and no further
 * than one reaches (`PRIVATE_KEY_LINES`). A list trimmed again and again passes back what this returned: how far from
 * the key's first line the one standing in is.
 */
export function keepLastLines(lines: string[], max: number, stoodFor = 0): number {
    if (lines.length <= max) return stoodFor
    let begin: string | null = null
    let from = 0
    lines.splice(0, lines.length - max).forEach((line, i) => {
        const opens = PRIVATE_KEY_BEGIN.exec(line)?.[0]
        if (opens) {
            begin = opens
            from = i === 0 ? stoodFor : 0
        } else if (!PRIVATE_KEY_REST.test(line)) begin = null
        if (endsPrivateKey(line)) begin = null
        from++
    })
    const first = lines[0]
    if (begin === null || from > PRIVATE_KEY_LINES || first === undefined || PRIVATE_KEY_BEGIN.test(first) || !PRIVATE_KEY_REST.test(first)) return 0
    lines[0] = PRIVATE_KEY_END.test(first) ? `${begin}${first}` : begin
    return from
}

/**
 * Terminal rows are cut at the right edge, and a secret cut in two matches no
 * pattern on either row. The terminal's own wraps are already joined
 * (TerminalMirror.logicalTail), but zsh breaks a long typed command itself, and
 * a resize leaves such cuts where they were — so no width test can find them.
 * Two rows touching mid-word are joined when masking them together hides more
 * of the original text than masking them apart: only then, so ordinary rows
 * keep their shape — and a join that would hide less (it can: an account name
 * glued to the row before) is never made.
 */
function joinSplitSecrets(lines: string[], options: MaskOptions): { rows: string[]; joined: number[] } {
    const out: string[] = []
    const joinedCount: number[] = []
    for (const line of lines) {
        const last = out.length - 1
        // Whether a row was cut or simply ended there cannot be told from the text. Joining
        // costs at most a merged row and a masked word; not joining can leak half a key.
        if (last >= 0 && cutsToken(out[last], line)) {
            const joined = out[last] + line
            if (visibleLength(maskLine(joined, options).text) < visibleLength(maskLine(out[last], options).text) + visibleLength(maskLine(line, options).text)) {
                out[last] = joined
                joinedCount[last]++
                continue
            }
        }
        out.push(line)
        joinedCount.push(1)
    }
    return { rows: out, joined: joinedCount }
}

/** Characters of the original still shown — the mask itself does not count. */
function visibleLength(text: string): number {
    return text.split(MASK).join('').length
}

function cutsToken(before: string, after: string): boolean {
    return TOKEN_CHAR.test(before.charAt(before.length - 1)) && TOKEN_CHAR.test(after.charAt(0))
}

/** One line on its own; private key blocks span lines and are handled by the caller. */
function maskLine(line: string, options: MaskOptions): { text: string; masked: number } {
    let masked = 0
    let text = line
    for (const pattern of VENDOR_TOKENS) {
        text = text.replace(pattern, () => {
            masked++
            return MASK
        })
    }
    if (SECRET_NAME_WORD.test(text)) {
        const hide = (match: string, name: string, separator: string, value: string): string => {
            if (value === MASK || value.startsWith(MASK)) return match
            masked++
            return `${name}${separator}${MASK}`
        }
        text = text
            .replace(SECRET_ASSIGNMENT, (match, name: string, _upToLastSecretWord, separator: string, value: string) => hide(match, name, separator, value))
            .replace(KOREAN_SECRET_ASSIGNMENT, hide)
    }
    text = text.replace(AUTH_SCHEME, (_match, scheme: string, space: string) => {
        masked++
        return `${scheme}${space}${MASK}`
    })
    text = text.replace(URL_CREDENTIALS, (_match, prefix: string) => {
        masked++
        return `${prefix}${MASK}@`
    })
    return { text: maskAccount(text, options), masked }
}

function maskAccount(text: string, { homeDir, username }: MaskOptions): string {
    let result = text
    if (homeDir && homeDir.length > 1) result = result.split(homeDir).join('~')
    if (username && username.length >= MIN_USERNAME_LENGTH) {
        // No word boundary: a row joined to the one before glues the name to other text.
        result = result.split(`${username}@`).join('user@')
    }
    return result
}
