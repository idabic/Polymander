#!/bin/bash
# Stands in for secret-tool, the program that Linux uses to reach the password keyring. It keeps values in a folder.
[ -n "$FAKE_KEYRING" ] || { echo "secret-tool: Cannot autolaunch D-Bus without X11 \$DISPLAY" >&2; exit 1; }
command="$1"
shift
case "$1" in --label=*) shift ;; esac
[ "$1" = service ] && [ "$3" = account ] || { echo "usage" >&2; exit 2; }
file="$FAKE_KEYRING/$2 $4"
case "$command" in
  store) cat > "$file" ;;
  lookup) [ -f "$file" ] && cat "$file" ;;
  clear) [ -f "$file" ] && rm "$file" ;;
esac
