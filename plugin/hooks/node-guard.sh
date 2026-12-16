#!/bin/sh
# Copyright (c) JFrog Ltd. 2026
# Licensed under the Apache License, Version 2.0
# https://www.apache.org/licenses/LICENSE-2.0
#
# Runs a plugin node script, or fails open when node is not installed.
#   sh node-guard.sh <script relative to the plugin root> [args...]
#
# The launcher's own fail-open (modules/core/enforce-skill.mjs) cannot help when node itself is
# missing: the hook command fails before any JavaScript runs. Copilot's runtime denies a tool call
# on any PreToolUse exit other than 0, so a machine without node had every tool call denied
# ("Denied by preToolUse hook ... (hook errored)"). This wrapper answers `{}` with exit 0 instead,
# and says why on stderr.
#
# Builtins only: no dirname, no external commands, so it works on a minimal PATH.

script=$1
shift

if command -v node >/dev/null 2>&1; then
  exec node "${0%/*}/../$script" "$@"
fi

echo "[jfrog] Node.js 20 or later was not found on PATH, so JFrog skill governance did not run. Install Node.js 20+ and restart VS Code." >&2
printf '{}'
exit 0
