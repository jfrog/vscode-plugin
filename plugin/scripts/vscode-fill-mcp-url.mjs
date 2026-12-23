import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import {
  hasMcpPlaceholder,
  jfrogMcpUrl,
} from "../skills/jfrog-init/scripts/lib/jf.mjs";
import { resolvePluginRoot } from "./vscode-mcp-json-discover.mjs";

/**
 * Time limit for the substitution. The rewrite pipeline that runs after it can
 * take about 50 seconds (Agent Guard check, 35-second rewrite, stopping a stuck
 * child), and the hook has 60.
 */
export const FILL_TIMEOUT_MS = 8_000;

function hasPlaceholderUrl(mcpJson) {
  try {
    const url = jfrogMcpUrl(JSON.parse(readFileSync(mcpJson, "utf8")));
    return url !== null && hasMcpPlaceholder(url);
  } catch {
    return false;
  }
}

/**
 * Writes the JFrog URL over the ${JFROG_PLATFORM_URL} placeholder in this
 * plugin's own .mcp.json. A plugin update replaces the whole plugin folder, so
 * the placeholder comes back after /jfrog-init has filled it.
 *
 * /jfrog-init's own script does the write, so both pick the same server: the jf
 * CLI default, or the only one. Otherwise the file stays as it is. The server in
 * setup.json is not used: it is the AI Governance server, which can differ.
 *
 * The script runs as a child process because it calls jf synchronously, with up
 * to 30 seconds for each of two calls. In this process nothing could stop it
 * before the hook's own 60-second limit.
 *
 * @returns {boolean} true when the URL was written
 */
export function fillMcpUrl({
  pluginRoot = resolvePluginRoot(),
  env = process.env,
  timeoutMs = FILL_TIMEOUT_MS,
} = {}) {
  // Copilot expands the variable itself.
  if (env.JFROG_PLATFORM_URL?.trim()) return false;
  const mcpJson = path.join(pluginRoot, ".mcp.json");
  if (!hasPlaceholderUrl(mcpJson)) return false;

  const script = path.join(
    pluginRoot,
    "skills",
    "jfrog-init",
    "scripts",
    "jfrog-substitute-mcp-placeholders.mjs",
  );
  const result = spawnSync(process.execPath, [script, mcpJson], {
    env,
    stdio: "ignore",
    timeout: timeoutMs,
    windowsHide: true,
  });
  return result.status === 0;
}
