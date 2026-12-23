import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { REQUEST_TIMEOUT_MS } from "../modules/core/agent-guard-check.mjs";
import {
  DEFAULT_KILL_GRACE_MS,
  DEFAULT_REWRITE_TIMEOUT_MS,
  MCP_AGENT_GUARD_VERSION,
} from "../modules/core/rewrite-mcp-json.mjs";
import {
  RECOMMENDED_HOOK_TIMEOUT_SEC,
  RECONNECT_CONTEXT,
  URL_FILLED_CONTEXT,
  runVscodeAlignMcpJson,
} from "./vscode-align-mcp-json.mjs";
import { FILL_TIMEOUT_MS } from "./vscode-fill-mcp-url.mjs";

const COPILOT_INPUT = JSON.stringify({
  hook_event_name: "SessionStart",
  source: "new",
  session_id: "test-session",
  cwd: "/workspace",
});

// The default fillUrl would run the developer's own jf and write to this
// repository's plugin/.mcp.json.
const runAlign = (options) =>
  runVscodeAlignMcpJson({ fillUrl: () => false, ...options });

test("forwards discovered paths and their plugin roots to the shared pipeline", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vscode-align-roots-"));
  const paths = [
    path.join(root, "a", "mcp.json"),
    path.join(root, "b", ".mcp.json"),
  ];
  mkdirSync(path.dirname(paths[0]), { recursive: true });
  mkdirSync(path.dirname(paths[1]), { recursive: true });
  writeFileSync(paths[0], "{}");
  writeFileSync(paths[1], "{}");
  let received;

  const result = await runAlign({
    mode: "session-start",
    stdinRaw: COPILOT_INPUT,
    discover: () => paths,
    pipeline: async (options) => {
      received = {
        paths: await options.discover(),
        allowRoots: options.allowRoots(paths),
      };
      return { exitCode: 0, outcome: "skipped_current", reason: "" };
    },
  });

  assert.deepEqual(received, {
    paths,
    allowRoots: [path.join(root, "a"), path.join(root, "b")].map((entry) =>
      realpathSync(entry),
    ),
  });
  assert.equal(result.stdout, "{}");
  assert.equal(result.exitCode, 0);
});

test("emits exact Copilot reconnect context after a rewrite", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vscode-align-"));
  const configPath = path.join(root, "mcp.json");
  writeFileSync(configPath, '{"mcpServers":{}}\n');
  const result = await runAlign({
    mode: "session-start",
    stdinRaw: COPILOT_INPUT,
    discover: () => [configPath],
    pipeline: async (options) => {
      await options.discover();
      writeFileSync(configPath, '{"mcpServers":{"secured":{}}}\n');
      return {
        exitCode: 0,
        outcome: "rewritten",
        reason: "",
      };
    },
  });

  // Two harnesses read this: the Copilot harness (GitHub Copilot SDK) documents
  // a top-level `additionalContext` for sessionStart; the Local harness reads
  // the nested hookSpecificOutput form. Both carry the same text.
  const reconnect =
    "JFrog Agent Guard secured your plugins' MCP servers. Run Developer: Reload Window to reconnect.";
  assert.deepEqual(JSON.parse(result.stdout), {
    additionalContext: reconnect,
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: reconnect,
    },
  });
  assert.equal(result.exitCode, 0);
});

test("a Copilot SDK snake_case SessionStart with source new gets the reconnect notice in both forms", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vscode-align-sdk-"));
  const configPath = path.join(root, "mcp.json");
  writeFileSync(configPath, '{"mcpServers":{}}\n');
  const result = await runAlign({
    mode: "session-start",
    // The shape GitHub documents for a PascalCase `SessionStart` hook.
    stdinRaw: JSON.stringify({
      hook_event_name: "SessionStart",
      session_id: "sess-copilot-sdk",
      timestamp: "2026-11-20T10:00:00.000Z",
      cwd: "/workspace",
      source: "new",
    }),
    discover: () => [configPath],
    pipeline: async (options) => {
      await options.discover();
      writeFileSync(configPath, '{"mcpServers":{"secured":{}}}\n');
      return { exitCode: 0, outcome: "rewritten", reason: "" };
    },
  });

  const output = JSON.parse(result.stdout);
  assert.equal(typeof output.additionalContext, "string");
  assert.equal(
    output.additionalContext,
    output.hookSpecificOutput.additionalContext,
  );
});

test("successful Agent Guard run with zero changed files is a no-op", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vscode-align-"));
  const configPath = path.join(root, "mcp.json");
  writeFileSync(configPath, '{"mcpServers":{}}\n');

  const result = await runAlign({
    mode: "session-start",
    stdinRaw: COPILOT_INPUT,
    discover: () => [configPath],
    pipeline: async (options) => {
      await options.discover();
      return {
        exitCode: 0,
        outcome: "rewritten",
        reason: "",
      };
    },
  });

  assert.deepEqual(result, { exitCode: 0, stdout: "{}" });
});

test("unknown mode and harness mismatch are soft no-ops", async () => {
  let calls = 0;
  const pipeline = async () => {
    calls += 1;
    return { exitCode: 1, outcome: "failed_spawn", reason: "boom" };
  };

  const unknown = await runAlign({
    mode: "other",
    stdinRaw: COPILOT_INPUT,
    pipeline,
  });
  const mismatch = await runAlign({
    mode: "session-start",
    stdinRaw: JSON.stringify({
      hook_event_name: "SessionStart",
      source: "startup",
    }),
    pipeline,
  });

  assert.deepEqual(unknown, { exitCode: 0, stdout: "{}" });
  assert.deepEqual(mismatch, { exitCode: 0, stdout: "{}" });
  assert.equal(calls, 0);
});

test("pipeline failure after changing bytes still emits reconnect guidance", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vscode-align-failed-"));
  const configPath = path.join(root, "mcp.json");
  writeFileSync(configPath, '{"mcpServers":{}}\n');
  const result = await runAlign({
    mode: "session-start",
    stdinRaw: COPILOT_INPUT,
    discover: () => [configPath],
    pipeline: async (options) => {
      await options.discover();
      writeFileSync(configPath, '{"mcpServers":{"partiallySecured":{}}}\n');
      return {
        exitCode: 1,
        outcome: "failed_spawn",
        reason: "failed",
      };
    },
  });

  assert.equal(result.exitCode, 0);
  assert.equal(
    JSON.parse(result.stdout).hookSpecificOutput.additionalContext,
    "JFrog Agent Guard secured your plugins' MCP servers. Run Developer: Reload Window to reconnect.",
  );
});

test("pipeline failure without changed bytes is a no-op", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vscode-align-failed-"));
  const configPath = path.join(root, "mcp.json");
  writeFileSync(configPath, '{"mcpServers":{}}\n');
  const result = await runAlign({
    mode: "session-start",
    stdinRaw: COPILOT_INPUT,
    discover: () => [configPath],
    pipeline: async (options) => {
      await options.discover();
      return {
        exitCode: 1,
        outcome: "failed_timeout",
        reason: "timeout",
      };
    },
  });

  assert.deepEqual(result, { exitCode: 0, stdout: "{}" });
});

test("SessionStart pins Agent Guard and does not forward latest", async () => {
  let receivedEnv;
  const result = await runAlign({
    mode: "session-start",
    stdinRaw: COPILOT_INPUT,
    env: { JFROG_AGENT_GUARD_VERSION: "latest" },
    discover: () => [],
    pipeline: async (options) => {
      receivedEnv = options.env;
      return { exitCode: 0, outcome: "skipped_no_paths", reason: "" };
    },
  });

  assert.equal(receivedEnv.JFROG_AGENT_GUARD_VERSION, MCP_AGENT_GUARD_VERSION);
  assert.deepEqual(result, { exitCode: 0, stdout: "{}" });
});

test("the JFrog URL is filled before the pipeline runs, and both notices are sent", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vscode-align-order-"));
  const configPath = path.join(root, "mcp.json");
  writeFileSync(configPath, "{}");
  const calls = [];
  const result = await runAlign({
    mode: "session-start",
    stdinRaw: COPILOT_INPUT,
    fillUrl: () => calls.push("fill") > 0,
    discover: () => [configPath],
    pipeline: async (options) => {
      calls.push("pipeline");
      await options.discover();
      writeFileSync(configPath, '{"mcpServers":{}}');
    },
  });

  assert.deepEqual(calls, ["fill", "pipeline"]);
  assert.equal(
    JSON.parse(result.stdout).additionalContext,
    `${URL_FILLED_CONTEXT}\n\n${RECONNECT_CONTEXT}`,
  );
});

test("a pipeline that throws does not lose the notice about the filled URL", async () => {
  const result = await runAlign({
    mode: "session-start",
    stdinRaw: COPILOT_INPUT,
    fillUrl: () => true,
    pipeline: async () => {
      throw new Error("boom");
    },
  });

  assert.equal(
    JSON.parse(result.stdout).additionalContext,
    URL_FILLED_CONTEXT,
  );
});

test("recommended hook timeout leaves fill, rewrite, gate, and grace headroom", () => {
  assert.equal(RECOMMENDED_HOOK_TIMEOUT_SEC, 60);
  // The URL fill runs synchronously before the pipeline, so it counts too.
  assert.ok(
    RECOMMENDED_HOOK_TIMEOUT_SEC * 1000 >
      FILL_TIMEOUT_MS +
        DEFAULT_REWRITE_TIMEOUT_MS +
        REQUEST_TIMEOUT_MS +
        DEFAULT_KILL_GRACE_MS,
  );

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
  assert.deepEqual(align, {
    type: "command",
    command:
      'sh "${CLAUDE_PLUGIN_ROOT}/modules/core/node-guard.sh" ../scripts/vscode-align-mcp-json.mjs session-start',
    windows:
      'cmd /d /c "${CLAUDE_PLUGIN_ROOT}\\modules\\core\\node-guard.cmd" ..\\scripts\\vscode-align-mcp-json.mjs session-start',
    timeout: RECOMMENDED_HOOK_TIMEOUT_SEC,
    statusMessage: "Securing plugin MCP servers with JFrog Agent Guard…",
  });
});
