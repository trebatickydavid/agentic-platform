#!/bin/sh
# Opens the City quick input (a small window to write a task to a floor lead) from anywhere on macOS.
# Bind this script (or the same address in Shortcuts > Open URLs, or Raycast) to a global keyboard shortcut.
# An installed Chrome app (Install app) with the same address is focused instead of a new tab (manifest launch_handler).
URL="${CITY_URL:-http://127.0.0.1:4747}/?quick"
APP="$HOME/Applications/Chrome Apps.localized/Agentic Platform.app"
if [ -d "$APP" ]; then exec open -a "$APP" "$URL"; fi
exec open -a "Google Chrome" "$URL"
