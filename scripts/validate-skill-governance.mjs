#!/usr/bin/env node
// Copyright (c) JFrog Ltd. 2026
// Licensed under the Apache License, Version 2.0
// https://www.apache.org/licenses/LICENSE-2.0

// Tests the skill-governance hook wiring. hooks.json starts the shared node launcher,
// plugin/modules/core/enforce-skill.mjs, which spawns agent-guard via npx. It is vendored from
// JFrog agent hooks, so it is never edited here. The launcher is not a policy engine: it only
// builds the argv, the deadline, and a spawn that Windows can run. VS Code executes the hook
// string with PowerShell when ComSpec is cmd.exe, so the string itself cannot be a POSIX
// one-liner. This validator asserts that shape, then EXECUTES the real command string out of
// hooks.json against a stub agent-guard. The launcher's spawn plan, exit-code mapping and
// Windows paths are tested where it is authored, in agent hooks.
//
// Four properties carry the whole design:
//
//  1. A VS Code verdict travels as JSON on stdout. An ALLOW is explicit `{"continue": true}` and
//     never `permissionDecision: "allow"`, which would APPROVE the call, bypass VS Code's own
//     permission prompt and overrule every other hook.
//
//  2. Infrastructure failure fails OPEN. npx missing, a failed install, an unreachable registry
//     or no configured JFrog server must let the skill through: a machine that cannot run the
//     guard is not governed by it. PreToolUse denies on ANY non-zero exit but 2, so failing open
//     means exit 0 with `{}`. A real policy denial still blocks, in the JSON payload or exit 2.
//
//  3. The governed machine cannot choose the agent-guard version. The vendored launcher runs the
//     exact GOVERNANCE_AGENT_GUARD_VERSION from modules/core/rewrite-mcp-json.mjs (the plugin
//     directory blocks a launcher without an exact version), so neither the hook string nor an
//     environment variable may select a different one.
//
//  4. UserPromptSubmit refreshes the npx cache and PreToolUse reads it. VS Code has no `async`
//     hook, so there is no session-start pre-warm to keep `--prefer-offline` safe; without the
//     split, agent-guard freezes at whatever version a machine first fetched.
//
//  5. A machine without node fails OPEN too. The launcher's fail-open is JavaScript, so it cannot
//     run when node is missing, and Copilot's runtime denies every tool call on a PreToolUse exit
//     other than 0 ("Denied by preToolUse hook ... (hook errored)"). The hooks therefore start a
//     small wrapper, hooks/node-guard.sh (`command`) or hooks/node-guard.cmd (`windows`), that runs
//     the launcher when node exists and answers `{}` with exit 0 when it does not. The Windows
//     string is `cmd /d /c <path>`, which runs the same under PowerShell (VS Code's local agent)
//     and under cmd.exe (VS Code's Agent Host).

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginRoot = path.join(repoRoot, "plugin");

// The exact agent-guard version the vendored launcher runs. Read from the vendored module so a
// sync that bumps the pin does not need a validator edit.
const pinnedVersion = /GOVERNANCE_AGENT_GUARD_VERSION\s*=\s*"([^"]+)"/.exec(
  readFileSync(path.join(pluginRoot, "modules/core/rewrite-mcp-json.mjs"), "utf8"))?.[1];
if (!pinnedVersion) throw new Error("GOVERNANCE_AGENT_GUARD_VERSION not found in the vendored rewrite-mcp-json.mjs");
const pinnedSpec = `@jfrog/agent-guard@${pinnedVersion}`;
const hooks = JSON.parse(readFileSync(path.join(pluginRoot, "hooks", "hooks.json"), "utf8"));

const RELEASES_REGISTRY = "https://releases.jfrog.io/artifactory/api/npm/coding-agents-npm/";
const LAUNCHER_COMMAND =
  'sh "${CLAUDE_PLUGIN_ROOT}/hooks/node-guard.sh" modules/core/enforce-skill.mjs --client vscode';
const WINDOWS_COMMAND =
  "cmd /d /c ${CLAUDE_PLUGIN_ROOT}\\hooks\\node-guard.cmd modules\\core\\enforce-skill.mjs --client vscode";
const GOVERNED_EVENTS = ["UserPromptSubmit", "PreToolUse"];
// An absolute sh: the PATH below is deliberately minimal, so `sh` by name would not resolve.
const SH = "/bin/sh";

const sandbox = mkdtempSync(path.join(tmpdir(), "vscode-gov-"));
const binDir = path.join(sandbox, "bin");
mkdirSync(binDir, { recursive: true });
// A directory holding ONLY node, so the launcher and the stub's shebang resolve while the real
// npx stays unreachable in isolate mode.
const nodeDir = path.join(sandbox, "node-only");
mkdirSync(nodeDir, { recursive: true });
symlinkSync(process.execPath, path.join(nodeDir, "node"));
// A PATH directory holding only sh: neither node nor npx resolves, which is a machine without
// Node.js. The hook starts with `sh`, which every macOS and Linux PATH has.
const emptyDir = path.join(sandbox, "sh-only");
mkdirSync(emptyDir, { recursive: true });
for (const dir of [nodeDir, emptyDir]) symlinkSync("/bin/sh", path.join(dir, "sh"));

const failures = [];
const check = async (label, fn) => {
  try { await fn(); console.log(`  ok   ${label}`); }
  catch (e) { failures.push(label); console.log(`  FAIL ${label}\n         ${e.message}`); }
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

const groupsFor = (event) => hooks?.hooks?.[event] ?? [];
const hooksFor = (event) => groupsFor(event).flatMap((g) => g.hooks ?? []);
const commandFor = (event) => hooksFor(event)[0]?.command ?? "";
// A blocking answer is a deny in the JSON, or an exit code VS Code treats as one: exit 2 on
// either surface, and any non-zero exit on PreToolUse, which fails closed on a hook error.
const blocks = (event, r) =>
  (event === "PreToolUse" ? r.code !== 0 : r.code === 2) ||
  /"permissionDecision"\s*:\s*"deny"|"continue"\s*:\s*false/.test(r.stdout);

// A stub npx that records the argv it was handed and the stdin it received, then replays a canned
// result. Installed as `npx` so the hook command finds it first on PATH.
function stubNpx({ stdout = "", exitCode = 0 }) {
  const record = path.join(sandbox, "record.json");
  rmSync(record, { force: true });
  writeFileSync(path.join(binDir, "npx"), `#!/usr/bin/env node
const fs = require("node:fs");
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), stdin: input, deadline: process.env.JF_AGENT_GUARD_ENFORCE_DEADLINE ?? "", retries: process.env.npm_config_fetch_retries ?? "", fetchTimeout: process.env.npm_config_fetch_timeout ?? "" }));
  if (${JSON.stringify(stdout)}) process.stdout.write(${JSON.stringify(stdout)});
  process.exit(${exitCode});
});
`, { mode: 0o755 });
  chmodSync(path.join(binDir, "npx"), 0o755);
  return record;
}

// Run a hook command the way VS Code does: the string from hooks.json handed to a shell, with the
// event JSON on the child's real stdin. `isolate` drops the stub from PATH, which is how "npx is
// not installed at all" is reproduced.
//
// The delivery model is client-specific and must be checked per client, not assumed. VS Code
// writes the payload to the process's stdin pipe — `stdin.write(JSON.stringify(...))` with
// `stdio: ["pipe", ...]` in agentHostMain.js — so `input:` below is faithful. Cursor does NOT:
// it base64s the event into the command string and pipes it in from a pipeline the spawned shell
// builds, leaving the child's own stdin as /dev/null. Testing Cursor this way is what let
// a regression ship — a top-level `;` in the command severed Cursor's pipeline and every skill
// was silently allowed, while a stdin-based harness passed all 34 checks. If a third delivery shape
// ever appears, model it here rather than reusing this one.
function runHook(command, payload, { isolate = false, noNode = false, extraEnv = {} } = {}) {
  const result = spawnSync(SH, ["-c", command], {
    input: Buffer.from(payload),
    encoding: "buffer",
    timeout: 30_000,
    env: {
      PATH: noNode ? emptyDir : isolate ? nodeDir : `${binDir}:${nodeDir}`,
      HOME: sandbox,
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      ...extraEnv,
    },
  });
  if (result.error) throw new Error(`could not run the hook via ${SH}: ${result.error.message}`);
  return {
    code: result.status,
    stdout: result.stdout ? result.stdout.toString() : "",
    stderr: result.stderr ? result.stderr.toString() : "",
  };
}

console.log("Validating the skill-governance hook wiring…");

check("no plugin-side governance code exists", () => {
  const gone = [
    "scripts/governance/block-skill.mjs",
    "scripts/governance/request-waiver.mjs",
    "scripts/governance/helpers/credentials.mjs",
    "scripts/governance/helpers/governance-client.mjs",
    "scripts/governance/helpers/skill-fingerprint.mjs",
    "scripts/governance/helpers/skill-package.mjs",
    "scripts/governance/helpers/skill-path.mjs",
    "scripts/governance/helpers/policy-block.mjs",
    "scripts/governance/helpers/template-messages.mjs",
  ];
  for (const rel of gone) {
    let exists = true;
    try { readFileSync(path.join(pluginRoot, rel)); } catch { exists = false; }
    assert(!exists, `${rel} exists; all governance logic — waivers included — lives in agent-guard`);
  }
});

check("the launcher is the vendored shared one, with no plugin-side copy", () => {
  // A second launcher under plugin/scripts would drift from the one agent hooks tests on
  // Windows, and nothing here would notice which one hooks.json happened to name.
  let exists = true;
  try { readFileSync(path.join(pluginRoot, "scripts", "enforce-skill.mjs")); } catch { exists = false; }
  assert(!exists, "plugin/scripts/enforce-skill.mjs exists; the hooks run the vendored " +
    "plugin/modules/core/enforce-skill.mjs, so a plugin copy would only drift from it");
  readFileSync(path.join(pluginRoot, "modules", "core", "enforce-skill.mjs"));
});

check("the SessionStart hooks are untouched", () => {
  // Located by CONTENT, never by index: SessionStart is a shared list that other features append
  // to, so an index pins this check to whatever happens to sit there.
  const found = hooksFor("SessionStart");
  for (const [needle, timeout] of [
    ["modules/copilot-session-start.mjs", 15],
    ["scripts/vscode-align-mcp-json.mjs", 60],
  ]) {
    const h = found.find((e) => e.command.includes(needle));
    assert(h, `the SessionStart hook running ${needle} is missing or was altered; found: ` +
      found.map((e) => e.command).join(" | "));
    assert(h.timeout === timeout, `${needle} timeout changed from ${timeout} to ${h.timeout}`);
  }
});

check("one governed hook refreshes the npx cache, the other reads it", () => {
  // VS Code documents no `async` hook field, so there is no session-start pre-warm that could
  // keep the cache fresh without delaying startup. The refresh therefore has to happen on a hook
  // VS Code already waits for: UserPromptSubmit fires once per prompt and revalidates against the
  // registry; PreToolUse fires on EVERY tool call — VS Code ignores matchers — and reads what the
  // prompt hook left behind.
  assert(!hooksFor("SessionStart").some((h) => h.command.includes("@jfrog/agent-guard")),
    "SessionStart must not pre-warm agent-guard: VS Code has no async hook, so it would delay startup");
  assert(!commandFor("UserPromptSubmit").includes("--prefer-offline"),
    "UserPromptSubmit must NOT pass --prefer-offline: it is the only thing that refreshes the " +
    "cache, and without it agent-guard is frozen at whatever version was first fetched");
  assert(commandFor("PreToolUse").includes("--prefer-offline"),
    "PreToolUse must pass --prefer-offline: VS Code ignores matchers, so it fires on every tool call");
});

for (const event of GOVERNED_EVENTS) {
  check(`${event} starts the launcher through the node guard, with no shell syntax in the hook strings`, () => {
    const entries = hooksFor(event);
    assert(entries.length === 1, `expected exactly one ${event} hook, got ${entries.length}`);
    const h = entries[0];
    assert(h.type === "command", `${event} must be a command hook, got ${h.type}`);
    const flag = event === "PreToolUse" ? " --prefer-offline" : "";
    assert(h.command === LAUNCHER_COMMAND + flag,
      `${event} command must start the launcher through hooks/node-guard.sh, so a machine without ` +
      `node fails open. A POSIX env prefix or $(...) would not belong here either. Got: ${h.command}`);
    assert(h.windows === WINDOWS_COMMAND + flag,
      `${event} must carry a windows command that starts hooks/node-guard.cmd through ` +
      `"cmd /d /c", which runs the same under PowerShell and cmd.exe. Without it, Windows would ` +
      `run the sh command and fail. Got: ${h.windows}`);
    for (const [field, value] of [["command", h.command], ["windows", h.windows]]) {
      const beyondPluginRoot = value.replaceAll("${CLAUDE_PLUGIN_ROOT}", "");
      assert(!beyondPluginRoot.includes("$") && !beyondPluginRoot.includes("%"),
        `${event} ${field} must not use shell substitution other than the plugin-root token ` +
        `VS Code expands before the shell runs`);
      assert(!value.includes("command -v"),
        `${event} ${field} must not have a PATH fast path: a hijackable agent-guard earlier on PATH would win`);
      assert(!/block-skill|governance-client|skill-path|request-waiver|--waiver-helper/.test(value),
        `${event} ${field} must not route through a plugin governance script; agent-guard owns the waiver flow`);
    }
  });

  check(`${event} carries no matcher, which VS Code would ignore anyway`, () => {
    assert(groupsFor(event).every((g) => g.matcher === undefined),
      `VS Code parses matchers for Claude Code compatibility but ignores their values, so one ` +
      `here reads as protection that does not exist. The tool-name filter lives in agent-guard.`);
  });

  check(`${event} fails OPEN: no exit-2 wrapper`, () => {
    assert(!/\|\|\s*exit\b/.test(commandFor(event)),
      `${event} must not wrap the call in "|| exit": converting an npx or install failure into a ` +
      `block refuses every skill on a machine that simply cannot run the guard`);
  });

  check(`${event} leaves time for an npx cold start`, () => {
    const h = hooksFor(event)[0];
    assert((h.timeout ?? 0) >= 30, `${event} timeout ${h.timeout} is too short for an npx cold start`);
  });

  check(`${event} cannot pin the agent-guard version from the hook string`, () => {
    const h = hooksFor(event)[0];
    // Deliberately unlike the MCP-align hook, which pins on purpose. Governance must pick up a
    // shipped GA fix without waiting for a plugin release. The package spec itself lives in the
    // launcher; the hook string must not grow a pin of its own.
    assert(!h.command.includes("JFROG_AGENT_GUARD_VERSION"),
      `${event} must resolve latest, so a shipped GA fix reaches users without a plugin release`);
    assert(!/@jfrog\/agent-guard@/.test(h.command),
      `${event} hook string must not pin the package: ${h.command}`);
  });
}

check("the two governed hooks differ ONLY in the cache flag", () => {
  const norm = (c) => c.replace(" --prefer-offline", "");
  assert(norm(commandFor("UserPromptSubmit")) === norm(commandFor("PreToolUse")),
    "the two surfaces must enforce identically apart from --prefer-offline; they have drifted:\n" +
    `  UserPromptSubmit: ${commandFor("UserPromptSubmit")}\n  PreToolUse: ${commandFor("PreToolUse")}`);
  const win = (event) => hooksFor(event)[0]?.windows ?? "";
  assert(norm(win("UserPromptSubmit")) === norm(win("PreToolUse")),
    "the two windows commands must match apart from --prefer-offline; they have drifted:\n" +
    `  UserPromptSubmit: ${win("UserPromptSubmit")}\n  PreToolUse: ${win("PreToolUse")}`);
});

check("node-guard.cmd fails open without node, keeps stdin for node, and has CRLF line endings", () => {
  // Windows cannot run in this Linux check, so the batch file is checked by shape. Its behaviour
  // is tested by hand on Windows under PowerShell, cmd.exe and the Copilot runtime.
  const raw = readFileSync(path.join(pluginRoot, "hooks", "node-guard.cmd"), "utf8");
  assert(!/[^\r]\n/.test(raw), "node-guard.cmd must use CRLF line endings: cmd.exe can mis-run a " +
    "goto in a batch file with LF endings (.gitattributes pins plugin/hooks/*.cmd to CRLF)");
  assert(/^where node >nul 2>nul\r$/m.test(raw), "node-guard.cmd must look node up with `where`, " +
    "which neither reads stdin nor prints when its output is discarded");
  const nonode = raw.slice(raw.indexOf(":nonode"));
  assert(raw.includes(":nonode") && /^echo \{\}\r$/m.test(nonode) && /^exit \/b 0\r$/m.test(nonode),
    "without node, node-guard.cmd must print {} and exit 0, so PreToolUse lets the call through");
  assert(/^>&2 echo .*Node\.js/m.test(nonode), "without node, node-guard.cmd must say why on stderr");
  assert(/^node "%script%" %1 %2 %3 %4 %5 %6 %7 %8\r$/m.test(raw) && /^exit \/b %errorlevel%\r$/m.test(raw),
    "with node, node-guard.cmd must run the script with the hook's arguments and keep its exit code");
});

// ---------------------------------------------------------------------------
// Behavioural: execute the real hooks.json command string.
// ---------------------------------------------------------------------------

// A payload shaped like the surface actually sends, so a check cannot pass by feeding one
// surface's event to the other's hook.
const payloadFor = (event) => event === "PreToolUse"
  ? `{"hook_event_name":"PreToolUse","tool_name":"skill","tool_input":{"skill":"demo"},"cwd":"/w"}`
  : `{"hook_event_name":"UserPromptSubmit","prompt":"/demo","cwd":"/w"}`;

// Run every behavioural check against BOTH governed surfaces. The cache-flag check above already
// makes divergence loud, but it only holds while it runs first; looping here means a future hook
// that stops matching is still exercised on its own terms.
for (const event of GOVERNED_EVENTS) {
  await check(`${event}: forwards stdin verbatim and hands agent-guard the expected argv`, async () => {
    const record = stubNpx({ stdout: `{"continue":true}` });
    const payload = payloadFor(event);
    const r = runHook(commandFor(event), payload);
    assert(r.code === 0, `exit=${r.code} stderr=${r.stderr}`);
    const seen = JSON.parse(readFileSync(record, "utf8"));
    assert(seen.stdin === payload, `stdin altered: ${seen.stdin}`);
    assert(seen.argv.includes("--enforce-skill"), `argv missing --enforce-skill: ${seen.argv}`);
    assert(seen.argv[seen.argv.indexOf("--client") + 1] === "vscode", `bad --client: ${seen.argv}`);
    assert(seen.argv[seen.argv.indexOf("--registry") + 1] === RELEASES_REGISTRY,
      `must default to the releases registry: ${seen.argv}`);
    if (event === "PreToolUse") {
      assert(seen.argv.includes("--prefer-offline"), `PreToolUse must read the npx cache: ${seen.argv}`);
    } else {
      assert(!seen.argv.includes("--prefer-offline"), `UserPromptSubmit must refresh the registry: ${seen.argv}`);
    }
    assert(seen.retries === "0" && seen.fetchTimeout === "10000",
      `fetch must be bounded: retries=${seen.retries} timeout=${seen.fetchTimeout}`);
  });

  await check(`${event}: hands agent-guard a deadline in the future, computed at invocation`, async () => {
    const record = stubNpx({ stdout: `{"continue":true}` });
    const before = Math.floor(Date.now() / 1000);
    runHook(commandFor(event), payloadFor(event), {
      // A stale value in the environment must NOT survive into the child.
      extraEnv: { JF_AGENT_GUARD_ENFORCE_DEADLINE: "1" },
    });
    const seen = JSON.parse(readFileSync(record, "utf8"));
    const deadline = Number(seen.deadline);
    assert(Number.isFinite(deadline) && deadline > before,
      `the deadline must be recomputed, not inherited; got ${seen.deadline}`);
  });

  await check(`${event}: forwards a deny verbatim and exits 0 (the JSON decides)`, async () => {
    const deny = event === "PreToolUse"
      ? `{"systemMessage":"blocked","hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"policy"}}`
      : `{"continue":false,"stopReason":"blocked","systemMessage":"blocked"}`;
    stubNpx({ stdout: deny });
    const r = runHook(commandFor(event), payloadFor(event));
    assert(r.code === 0, `a rendered verdict must exit 0 and let the JSON decide, got ${r.code}`);
    assert(r.stdout === deny, `stdout altered: ${r.stdout}`);
    assert(blocks(event, r), "a deny payload must read as a block");
  });

  await check(`${event}: an allow is forwarded as-is (explicit JSON, never silence)`, async () => {
    stubNpx({ stdout: `{"continue":true}` });
    const r = runHook(commandFor(event), payloadFor(event));
    assert(r.code === 0 && r.stdout === `{"continue":true}`,
      `an allow must be explicit JSON: exit=${r.code} stdout=${r.stdout}`);
    assert(!blocks(event, r), "continue:true must not read as a block");
    // permissionDecision:"allow" would APPROVE the call, bypassing VS Code's own permission
    // prompt and overruling every other hook.
    assert(!r.stdout.includes("permissionDecision"), "an allow must carry no permission decision");
  });

  await check(`${event}: output that is not valid JSON is forwarded, not repaired`, async () => {
    stubNpx({ stdout: "not json at all" });
    const r = runHook(commandFor(event), payloadFor(event));
    assert(r.stdout === "not json at all",
      `the hook must forward bytes verbatim and never rewrite a verdict: ${r.stdout}`);
    assert(!blocks(event, r), "unparseable output is not a deny");
  });

  await check(`${event}: empty stdout with exit 0 stays empty`, async () => {
    stubNpx({ stdout: "", exitCode: 0 });
    const r = runHook(commandFor(event), payloadFor(event));
    assert(r.stdout === "", `the hook must not invent a verdict: ${r.stdout}`);
    assert(!blocks(event, r), "silence is not a deny");
  });

  // PreToolUse denies the tool call on any non-zero exit but 2, so failing open must be exactly
  // exit 0 with `{}`. Partial output from the failed run is dropped, never spliced into `{}`.
  await check(`${event}: an agent-guard failure fails OPEN with exit 0 and {}`, async () => {
    stubNpx({ stdout: `{"hookSpecificOutput":{"perm`, exitCode: 1 });
    const r = runHook(commandFor(event), payloadFor(event));
    assert(r.code === 0 && r.stdout === "{}",
      `an internal failure must let the skill through, got exit=${r.code} stdout=${r.stdout}`);
    assert(!blocks(event, r), "a failed run must not read as a block");
    assert(/npx exited with code 1\); this skill was not governed/.test(r.stderr),
      `a fail-open must say why on stderr: ${r.stderr}`);
  });

  // With npx absent the guard never runs at all. That machine is not governed, so it must not be
  // punished.
  await check(`${event}: npx missing entirely fails OPEN with exit 0 and {}`, async () => {
    const r = runHook(commandFor(event), payloadFor(event), { isolate: true });
    assert(r.code === 0 && r.stdout === "{}",
      `a missing npx must fail open, got exit=${r.code} stdout=${r.stdout}`);
    assert(/could not start npx: .*ENOENT.*this skill was not governed/.test(r.stderr),
      `a fail-open must say why on stderr: ${r.stderr}`);
  });

  // With node absent the launcher cannot run at all, so its JavaScript fail-open never starts.
  // The guard must answer for it: Copilot's runtime denies every tool call on a non-zero exit.
  await check(`${event}: node missing entirely fails OPEN with exit 0 and {}`, async () => {
    const r = runHook(commandFor(event), payloadFor(event), { noNode: true });
    assert(r.code === 0 && r.stdout === "{}",
      `a missing node must fail open, got exit=${r.code} stdout=${r.stdout} stderr=${r.stderr}`);
    assert(!blocks(event, r), "a machine without node must not read as a block");
    assert(/Node\.js 20 or later was not found on PATH, so JFrog skill governance did not run/.test(r.stderr),
      `a fail-open must say why on stderr: ${r.stderr}`);
  });

  await check(`${event}: agent-guard's own exit 2 still blocks`, async () => {
    stubNpx({ stdout: "", exitCode: 2 });
    const r = runHook(commandFor(event), payloadFor(event));
    assert(r.code === 2,
      `agent-guard exits 2 for a block it could not deliver; the hook must not mask it, got ${r.code}`);
  });

  await check(`${event}: JFROG_AGENT_GUARD_REPO redirects the registry, and nothing can pin the version`, async () => {
    const record = stubNpx({ stdout: `{"continue":true}` });
    runHook(commandFor(event), payloadFor(event), {
      extraEnv: {
        JFROG_AGENT_GUARD_REPO: "https://example.invalid/npm/dev/",
        JFROG_AGENT_GUARD_VERSION: "0.0.0-master.1.gabc",
      },
    });
    const seen = JSON.parse(readFileSync(record, "utf8"));
    assert(seen.argv[seen.argv.indexOf("--registry") + 1] === "https://example.invalid/npm/dev/",
      `registry override ignored: ${seen.argv}`);
    assert(seen.argv.includes(pinnedSpec),
      `the package spec must be the vendored governance pin ${pinnedSpec}: ${seen.argv}`);
    assert(!seen.argv.some((a) => a.includes("0.0.0-master")),
      `no environment variable may override the pinned version: ${seen.argv}`);
  });
}

rmSync(sandbox, { recursive: true, force: true });
if (failures.length) { console.error(`\n${failures.length} check(s) failed.`); process.exit(1); }
console.log("\nAll checks passed.");
