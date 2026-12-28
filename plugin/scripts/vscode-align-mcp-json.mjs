#!/usr/bin/env node
// Copilot SessionStart hook: fills in the JFrog MCP server URL in this plugin's
// .mcp.json (vscode-fill-mcp-url.mjs). Moving other MCPs to Agent Guard is
// /jfrog-migrate-mcps; the session check is copilot-mcp-check.mjs.

import process from "node:process";

import { isMainEntry } from "../modules/core/entry.mjs";
import { detectHarness, readStdin } from "../modules/core/io.mjs";
import { fillMcpUrl } from "./vscode-fill-mcp-url.mjs";

const HARNESS_ID = "copilot";
// Copilot shows hook output to the model only, so the agent has to pass it on.
// At the end, because VS Code folds away what the agent writes before its last
// tool call. The first JFrog tool call can fail: Copilot reads .mcp.json when
// the chat opens, and this hook runs after the first message.
export const URL_FILLED_CONTEXT =
  "End your final answer to the first message in this session with this line, word for word: JFrog: the plugin saved your JFrog Platform URL for the JFrog MCP server. If a JFrog tool failed in this reply, send your request again. If it still fails, start a new chat.";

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

export async function runVscodeAlignMcpJson(options = {}) {
  try {
    if (options.mode !== "session-start") return noOp();
    const harness = detectHarness(options.stdinRaw ?? "");
    if (harness && harness !== HARNESS_ID) return noOp();
    const filled = await (options.fillUrl ?? fillMcpUrl)({
      env: options.env ?? process.env,
    });
    return filled ? sessionContext(URL_FILLED_CONTEXT) : noOp();
  } catch {
    return noOp();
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
