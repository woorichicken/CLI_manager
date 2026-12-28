#!/bin/sh
folder="$HOME/.climanager/text-hooks"
case "${CLAUDE_CODE_ENTRYPOINT:-cli}" in cli) ;; *) exit 0 ;; esac
case "${CLIMANAGER_SESSION_ID:-}" in ''|*[!A-Za-z0-9-]*) exit 0 ;; esac
case "${1:-}" in start|compact) ;; *) exit 0 ;; esac
list="$folder/sessions/$CLIMANAGER_SESSION_ID.$1"
[ -f "$list" ] || exit 0
words_of() {
  for part in "$1"/*; do
    case "$part" in
      *.txt) cat "$part" ;;
      *.path)
        IFS= read -r file < "$part"
        if [ -f "$file" ] && [ -r "$file" ]; then
          head -c 40000 "$file" || printf '(%s could not be read)' "$file"
        else
          printf '(%s could not be read)' "$file"
        fi ;;
    esac
  done
}
room=9000
left=0
names=
{
  while IFS= read -r hook; do
    case "$hook" in ''|*[!a-z0-9-]*) continue ;; esac
    [ -d "$folder/words/$hook" ] || continue
    words=$(words_of "$folder/words/$hook")
    length=$(($(printf '%s\n\n' "$words" | iconv -c -f UTF-8 -t UTF-16LE | wc -c) / 2))
    if [ "$length" -gt "$room" ]; then
      left=$((left + 1))
      if [ "$left" -le 3 ]; then
        IFS= read -r name < "$folder/words/$hook/000.txt"
        name=${name#*«}
        names="$names${names:+, }«${name%»*}»"
      fi
      continue
    fi
    room=$((room - length))
    printf '%s\n\n' "$words"
    printf '%s %s %s %s\n' "$(date +%s)" "$1" "$CLIMANAGER_SESSION_ID" "$hook" >> "$folder/added.log"
  done < "$list"
  if [ "$left" -gt 3 ]; then names="$names and $((left - 3)) more"; fi
  if [ "$left" -gt 0 ]; then printf '[CLI Manager] No room for these hooks, so they were left out: %s\n' "$names"; fi
} 2>/dev/null
exit 0
