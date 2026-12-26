import { shQuote } from '../shared/remoteSession'
import { TEXT_HOOK_SESSION_CHARACTERS } from '../shared/textHooks'
import { HOOK_MARKER } from './hookScripts'

/** One tagged file, in bytes: whatever its letters, more than a session has room for, so a file cut here is never added. */
export const TEXT_HOOK_FILE_BYTES = 40_000

/** Hooks left out that are named; the others are a number. With names of 60 letters the line stays far below what is free over a session's room. */
const TEXT_HOOK_NAMES_SAID = 3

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
words_of() {
  for part in "$1"/*; do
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
}
room=${TEXT_HOOK_SESSION_CHARACTERS}
left=0
names=
{
  while IFS= read -r hook; do
    case "$hook" in ''|*[!a-z0-9-]*) continue ;; esac
    [ -d "$folder/words/$hook" ] || continue
    words=$(words_of "$folder/words/$hook")
    # Claude Code counts as JavaScript does: a letter past the first 65,536 is two
    length=$(($(printf '%s\\n\\n' "$words" | iconv -c -f UTF-8 -t UTF-16LE | wc -c) / 2))
    if [ "$length" -gt "$room" ]; then
      left=$((left + 1))
      if [ "$left" -le ${TEXT_HOOK_NAMES_SAID} ]; then
        IFS= read -r name < "$folder/words/$hook/000.txt"
        name=\${name#*«}
        names="$names\${names:+, }«\${name%»*}»"
      fi
      continue
    fi
    room=$((room - length))
    printf '%s\\n\\n' "$words"
    printf '%s %s %s %s\\n' "$(date +%s)" "$1" "$CLIMANAGER_SESSION_ID" "$hook" >> "$folder/added.log"
  done < "$list"
  if [ "$left" -gt ${TEXT_HOOK_NAMES_SAID} ]; then names="$names and $((left - ${TEXT_HOOK_NAMES_SAID})) more"; fi
  if [ "$left" -gt 0 ]; then printf '[CLI Manager] No room for these hooks, so they were left out: %s\\n' "$names"; fi
} 2>/dev/null
exit 0
`
}
