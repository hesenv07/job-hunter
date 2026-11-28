#!/bin/zsh
# Stops and removes the launchd agents. Your data dir is kept.
set -uo pipefail
for name in daily evening server; do
  label="com.jobhunter.$name"
  launchctl bootout "gui/$UID/$label" 2>/dev/null || true
  [[ -f "$HOME/Library/LaunchAgents/$label.plist" ]] && mv "$HOME/Library/LaunchAgents/$label.plist" "${TMPDIR:-/tmp}/$label.plist.removed"
done
echo "launchd agents removed. Data kept in ~/Library/Application Support/JobHunter/data"
