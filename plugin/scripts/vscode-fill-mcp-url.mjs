import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { resolvePluginRoot } from "./vscode-mcp-json-discover.mjs";

/**
 * Time limit for the substitution. jfrog-init gives each of its two jf calls
 * 30 seconds, because `jf config show` can wait on a macOS Keychain prompt; 15
 * seconds covers node start-up and a prompt answered promptly. The rest of the
 * hook's 60 seconds goes to the pipeline that runs after it: the Agent Guard
 * check, the 35-second rewrite and stopping a stuck child. A test pins that sum.
 *
 * spawnSync stops only the node child at the limit, so a Keychain prompt that jf
 * opened can stay on screen. Answering it late does no harm: the next session
 * start fills the URL.
 */
export const FILL_TIMEOUT_MS = 15_000;

/**
 * jf.mjs comes from the vendored skills tree. It is imported here, inside a try,
 * not with a static import: if a skills sync renamed one of these exports, a
 * static import would fail at module linking and stop the whole hook, Agent
 * Guard alignment included. See VENDOR.md.
 */
async function loadJfHelpers() {
  try {
    const { hasMcpPlaceholder, jfrogMcpUrl } = await import(
      "../skills/jfrog-init/scripts/lib/jf.mjs"
    );
    if (
      typeof hasMcpPlaceholder !== "function" ||
      typeof jfrogMcpUrl !== "function"
    ) {
      return null;
    }
    return { hasMcpPlaceholder, jfrogMcpUrl };
  } catch {
    return null;
  }
}

function hasPlaceholderUrl(mcpJson, { hasMcpPlaceholder, jfrogMcpUrl }) {
  try {
    const url = jfrogMcpUrl(JSON.parse(readFileSync(mcpJson, "utf8")));
    return url !== null && hasMcpPlaceholder(url);
  } catch {
    return false;
  }
}

/**
 * True when dir, or a folder above it, holds a .git entry. The Local harness
 * installs the plugin from source as a git checkout under
 * ~/.vscode/agent-plugins/ and updates it with `git merge --ff-only`, which a
 * changed .mcp.json would block. The walk stops below the home folder, so a
 * dotfiles repository at ~ does not count.
 */
export function isInGitWorkTree(dir, env = process.env) {
  const home = env.HOME || env.USERPROFILE;
  const stop = home ? path.resolve(home) : null;
  let current = path.resolve(dir);
  for (;;) {
    if (current === stop) return false;
    if (existsSync(path.join(current, ".git"))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/**
 * Writes the JFrog URL over the ${JFROG_PLATFORM_URL} placeholder in this
 * plugin's own .mcp.json. On the Copilot harness a plugin update replaces the
 * whole plugin folder, so the placeholder comes back after /jfrog-init has
 * filled it.
 *
 * /jfrog-init's own script does the write, so both pick the same server: the jf
 * CLI default, or the only one. Otherwise the file stays as it is. The server in
 * setup.json is not used: it is the AI Governance server, which can differ.
 *
 * The script runs as a child process because it calls jf synchronously, with up
 * to 30 seconds for each of two calls. In this process nothing could stop it
 * before the hook's own 60-second limit.
 *
 * @returns {Promise<boolean>} true when the URL was written
 */
export async function fillMcpUrl({
  pluginRoot = resolvePluginRoot(),
  env = process.env,
  timeoutMs = FILL_TIMEOUT_MS,
} = {}) {
  // Copilot expands the variable itself.
  if (env.JFROG_PLATFORM_URL?.trim()) return false;
  // A git checkout (the Local harness) is never written to.
  if (isInGitWorkTree(pluginRoot, env)) return false;
  const helpers = await loadJfHelpers();
  if (!helpers) return false;
  const mcpJson = path.join(pluginRoot, ".mcp.json");
  if (!hasPlaceholderUrl(mcpJson, helpers)) return false;

  // Also a vendored path; see VENDOR.md.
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
