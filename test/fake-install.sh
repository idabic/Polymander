#!/bin/bash
# Stands in for Anthropic's installer in the tests. $1 is where the program goes. The file "$1.fail" makes it fail.
echo "FAKE INSTALLER tty=[$(test -t 0 && echo yes)]"
[ -e "$1.fail" ] && { echo "Download failed" >&2; exit 1; }
[ -e "$1.wait" ] && sleep 30
cp "$(dirname "$0")/fake-claude.sh" "$1"
