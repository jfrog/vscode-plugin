@echo off
rem Copyright (c) JFrog Ltd. 2026
rem Licensed under the Apache License, Version 2.0
rem https://www.apache.org/licenses/LICENSE-2.0
rem
rem Runs a plugin node script, or fails open when node is not installed.
rem   node-guard.cmd <script relative to the plugin root> [up to 8 args]
rem
rem The Windows twin of node-guard.sh. hooks.json starts it as `cmd /d /c <path>\node-guard.cmd`,
rem which runs the same under PowerShell (VS Code's local agent) and under cmd.exe (VS Code's
rem Agent Host). Copilot's runtime denies a tool call on any PreToolUse exit other than 0, so a
rem machine without node had every tool call denied. This answers {} with exit 0 instead, and
rem says why on stderr. `where` does not read stdin, so the hook payload still reaches node.
setlocal
where node >nul 2>nul
if errorlevel 1 goto nonode
set "script=%~dp0..\%~1"
shift
node "%script%" %1 %2 %3 %4 %5 %6 %7 %8
exit /b %errorlevel%

:nonode
>&2 echo [jfrog] Node.js 20 or later was not found on PATH, so JFrog skill governance did not run. Install Node.js 20+ and restart VS Code.
echo {}
exit /b 0
