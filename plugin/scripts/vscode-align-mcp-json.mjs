#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";

import { isMainEntry } from "../modules/core/entry.mjs";
import {
  detectHarness,
  parseWorkspaceRoots,
  readStdin,
} from "../modules/core/io.mjs";
import {
  MCP_AGENT_GUARD_VERSION,
  runRewriteMcpJsonPipeline,
} from "../modules/core/rewrite-mcp-json.mjs";
import { fillMcpUrl } from "./vscode-fill-mcp-url.mjs";
import {
  allowRootsForMcpJson,
  discoverVscodeMcpJson,
} from "./vscode-mcp-json-discover.mjs";

const HARNESS_ID = "copilot";
export const RECONNECT_CONTEXT =
  "JFrog Agent Guard secured your plugins' MCP servers. Run Developer: Reload Window to reconnect.";
// Copilot shows hook output to the model only, so the agent has to pass it on.
// At the end, because VS Code folds away what the agent writes before its last
// tool call. The first JFrog tool call can fail: Copilot reads .mcp.json when
// the chat opens, and this hook runs after the first message.
export const URL_FILLED_CONTEXT =
  "End your final answer to the first message in this session with this line, word for word: JFrog: the plugin saved your JFrog Platform URL for the JFrog MCP server. If a JFrog tool failed in this reply, send your request again. If it still fails, start a new chat.";

export const RECOMMENDED_HOOK_TIMEOUT_SEC = 60;

function noOp() {
  return { exitCode: 0, stdout: "{}" };
}

// Two harnesses read this: the Copilot harness (GitHub Copilot SDK)
// documents a top-level `additionalContext` for sessionStart; the Local
// harness, which VS Code removes in February 2027, reads the nested
// hookSpecificOutput form. Both carry the same text.
function sessionContext(additionalContext) {
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      additionalContext,
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext,
      },
    }),
  };
}

function contentFingerprint(configPath) {
  try {
    return createHash("sha256")
      .update(readFileSync(configPath))
      .digest("hex");
  } catch {
    return null;
  }
}

export async function runVscodeAlignMcpJson(options = {}) {
  let urlFilled = false;
  const unchanged = () =>
    urlFilled ? sessionContext(URL_FILLED_CONTEXT) : noOp();
  try {
    if (options.mode !== "session-start") return noOp();
    const harness = detectHarness(options.stdinRaw ?? "");
    if (harness && harness !== HARNESS_ID) return noOp();

    // Before the pipeline, which returns early without an AI Governance project
    // and records the files' modification times: a later write would make it run
    // Agent Guard again at the next session start.
    const hookEnv = options.env ?? process.env;
    urlFilled = await (options.fillUrl ?? fillMcpUrl)({ env: hookEnv });

    const env = {
      ...hookEnv,
      JFROG_AGENT_GUARD_VERSION: MCP_AGENT_GUARD_VERSION,
    };
    const workspaceRoots = parseWorkspaceRoots(options.stdinRaw ?? "");
    const discover =
      options.discover ??
      (() => discoverVscodeMcpJson({ env, workspaceRoots }));
    const pipeline = options.pipeline ?? runRewriteMcpJsonPipeline;
    let discoveredPaths = [];
    let before = new Map();
    await pipeline({
      discover: async () => {
        discoveredPaths = await discover();
        before = new Map(
          discoveredPaths.map((configPath) => [
            configPath,
            contentFingerprint(configPath),
          ]),
        );
        return discoveredPaths;
      },
      allowRoots: allowRootsForMcpJson,
      env,
    });
    const rewritten = discoveredPaths.some(
      (configPath) =>
        before.get(configPath) !== contentFingerprint(configPath),
    );
    if (!rewritten) return unchanged();
    return sessionContext(
      urlFilled
        ? `${URL_FILLED_CONTEXT}\n\n${RECONNECT_CONTEXT}`
        : RECONNECT_CONTEXT,
    );
  } catch {
    return unchanged();
  }
}

async function main() {
  const result = await runVscodeAlignMcpJson({
    mode: process.argv[2],
    stdinRaw: await readStdin(),
  });
  process.stdout.write(result.stdout);
  process.exitCode = 0;
}

if (isMainEntry(import.meta.url)) {
  main().catch(() => {
    process.stdout.write("{}");
    process.exitCode = 0;
  });
}
