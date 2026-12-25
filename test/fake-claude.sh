#!/bin/bash
# Stands in for Claude Code in the tests. It says how it was started and repeats each line.
echo "FAKE CLAUDE args=[$*] folder=[${PWD##*/}] node=[$ELECTRON_RUN_AS_NODE] nested=[$CLAUDECODE] tty=[$(test -t 0 && echo yes)]"
while read -r line; do
  case "$line" in
    quit) exit 0 ;;
    size) stty size ;;
    *) printf 'got %q\n' "$line" ;;
  esac
done
