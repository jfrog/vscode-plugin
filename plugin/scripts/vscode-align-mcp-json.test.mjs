import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  URL_FILLED_CONTEXT,
  runVscodeAlignMcpJson,
} from "./vscode-align-mcp-json.mjs";

const COPILOT_INPUT = JSON.stringify({
  hook_event_name: "SessionStart",
  source: "new",
  session_id: "test-session",
  cwd: "/workspace",
});

test("a filled URL sends the notice in both forms", async () => {
  const result = await runVscodeAlignMcpJson({
    mode: "session-start",
    stdinRaw: COPILOT_INPUT,
    fillUrl: () => true,
  });
  assert.deepEqual(JSON.parse(result.stdout), {
    additionalContext: URL_FILLED_CONTEXT,
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: URL_FILLED_CONTEXT,
    },
  });
  assert.equal(result.exitCode, 0);
});

test("no fill, a failing fill, an unknown mode and another harness are no-ops", async () => {
  const runs = [
    { mode: "session-start", stdinRaw: COPILOT_INPUT, fillUrl: () => false },
    {
      mode: "session-start",
      stdinRaw: COPILOT_INPUT,
      fillUrl: () => {
        throw new Error("boom");
      },
    },
    { mode: "other", stdinRaw: COPILOT_INPUT, fillUrl: () => true },
    {
      mode: "session-start",
      stdinRaw: JSON.stringify({
        hook_event_name: "SessionStart",
        source: "startup",
      }),
      fillUrl: () => true,
    },
  ];
  for (const options of runs) {
    assert.deepEqual(await runVscodeAlignMcpJson(options), {
      exitCode: 0,
      stdout: "{}",
    });
  }
});

test("the SessionStart hook fills the URL and rewrites no MCP", () => {
  const pluginRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  const config = JSON.parse(
    readFileSync(path.join(pluginRoot, "hooks", "hooks.json"), "utf8"),
  );
  const hooks = config.hooks.SessionStart.flatMap((entry) => entry.hooks);
  const align = hooks.find((hook) =>
    hook.command.includes("vscode-align-mcp-json.mjs"),
  );
  assert.equal(align.statusMessage, "Filling in the JFrog MCP server URL…");
  const source = readFileSync(
    path.join(pluginRoot, "scripts", "vscode-align-mcp-json.mjs"),
    "utf8",
  );
  assert.doesNotMatch(source, /rewrite-mcp-json/);
});
