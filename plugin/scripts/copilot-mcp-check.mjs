#!/usr/bin/env node
// Copyright (c) JFrog Ltd. 2026
// Licensed under the Apache License, Version 2.0
// https://www.apache.org/licenses/LICENSE-2.0
//
// Copilot SessionStart hook: a read-only check of the MCP servers the VS Code
// Copilot harness and Copilot CLI load. When the admin sets allowedMcpServers
// and some of them do not run Agent Guard, it tells the user to run
// /jfrog-migrate-mcps. It changes no file. Always exits 0.
//
// Check and message: modules/core/copilot-mcp-check.mjs
// MCP files: the jfrog-migrate-mcps skill's jfrog-mcp-files.mjs, the list
// /jfrog-migrate-mcps changes

import process from "node:process";

import { sessionStartOutput } from "../modules/core/copilot-mcp-check.mjs";
import { isMainEntry } from "../modules/core/entry.mjs";
import {
  detectHarness,
  parseSessionId,
  parseWorkspaceRoots,
  readStdin,
} from "../modules/core/io.mjs";
import { createLogger, setLogContext } from "../modules/core/logger.mjs";

const HARNESS_ID = "copilot";
const log = createLogger("mcp-check");

/**
 * The skill's MCP file lists, or null. Imported inside a try, as
 * vscode-fill-mcp-url.mjs imports jf.mjs: a skills sync that renamed it must
 * not stop the hook. See VENDOR.md.
 */
async function loadMcpFiles() {
  try {
    const lists = await import(
      "../skills/jfrog-migrate-mcps/scripts/jfrog-mcp-files.mjs"
    );
    return typeof lists.mcpFiles === "function" &&
      typeof lists.notMigratedFiles === "function"
      ? lists
      : null;
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   home?: string,
 *   platform?: NodeJS.Platform,
 *   readFileSyncFn?: typeof import("node:fs").readFileSync,
 *   loadMcpFilesFn?: typeof loadMcpFiles,
 *   readStdinFn?: () => Promise<string>,
 *   writeStdout?: (s: string) => void,
 * }} [deps]
 * @returns {Promise<number>} always 0
 */
export async function runMcpCheck(deps = {}) {
  const env = deps.env ?? process.env;
  const writeStdout = deps.writeStdout ?? ((s) => process.stdout.write(s));
  const stdinRaw = await (deps.readStdinFn ?? readStdin)();
  setLogContext({ ide: HARNESS_ID, sessionId: parseSessionId(stdinRaw) });

  const harness = detectHarness(stdinRaw);
  if (harness && harness !== HARNESS_ID) {
    log.info("invoked by another harness; no-op", { harness });
    return 0;
  }

  const lists = await (deps.loadMcpFilesFn ?? loadMcpFiles)();
  if (!lists) {
    log.warn("no MCP file list in this plugin; skipped");
    return 0;
  }
  const fileOptions = {
    workspace: parseWorkspaceRoots(stdinRaw, env)[0],
    env,
    home: deps.home,
    platform: deps.platform,
  };
  const output = sessionStartOutput({
    files: lists.mcpFiles(HARNESS_ID, fileOptions).files,
    notMigrated: lists.notMigratedFiles(HARNESS_ID, fileOptions),
    platform: deps.platform,
    readFileSyncFn: deps.readFileSyncFn,
  });
  if (output) writeStdout(`${output}\n`);
  return 0;
}

if (isMainEntry(import.meta.url)) {
  runMcpCheck()
    .catch((err) => {
      log.error("unexpected failure", { error: err?.message ?? String(err) });
    })
    .finally(() => process.exit(0));
}
