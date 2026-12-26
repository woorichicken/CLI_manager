import { shQuote } from '../shared/remoteSession'
import { HOOK_MARKER } from './hookScripts'

/** One tagged file, in bytes. The characters are counted when a hook is saved and shown; a file grown since stops here. */
export const TEXT_HOOK_FILE_BYTES = 40_000

/**
 * The SessionStart hook that prints a session's text hooks: what it prints, Claude Code adds to the conversation.
 *
 * It runs for every Claude Code session of the Mac, so it leaves at once unless the session is one of the app's
 * (CLIMANAGER_SESSION_ID) with a list of its own, and unless it is the session itself: a `claude -p` an agent runs
 * inherits the id and says `sdk-cli` (2.1.358). It needs neither the app nor node, and always ends with 0.
 */
export function textHookScript(folder: string): string {
    return `#!/bin/sh
# ${HOOK_MARKER}: text hooks (Settings > Hooks) -> the conversation
folder=${shQuote(folder)}
case "\${CLAUDE_CODE_ENTRYPOINT:-cli}" in cli) ;; *) exit 0 ;; esac
case "\${CLIMANAGER_SESSION_ID:-}" in ''|*[!A-Za-z0-9-]*) exit 0 ;; esac
case "\${1:-}" in start|compact) ;; *) exit 0 ;; esac
list="$folder/sessions/$CLIMANAGER_SESSION_ID.$1"
[ -f "$list" ] || exit 0
{
  while IFS= read -r hook; do
    case "$hook" in ''|*[!a-z0-9-]*) continue ;; esac
    [ -d "$folder/words/$hook" ] || continue
    for part in "$folder/words/$hook"/*; do
      case "$part" in
        *.txt) cat "$part" ;;
        *.path)
          IFS= read -r file < "$part"
          if [ -f "$file" ] && [ -r "$file" ]; then
            head -c ${TEXT_HOOK_FILE_BYTES} "$file" || printf '(%s could not be read)' "$file"
          else
            printf '(%s could not be read)' "$file"
          fi ;;
      esac
    done
    printf '\\n\\n'
    printf '%s %s %s %s\\n' "$(date +%s)" "$1" "$CLIMANAGER_SESSION_ID" "$hook" >> "$folder/added.log"
  done < "$list"
} 2>/dev/null
exit 0
`
}
