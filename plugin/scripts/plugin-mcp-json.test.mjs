import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { hasMcpPlaceholder } from "../skills/jfrog-init/scripts/lib/jf.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function jfrogServer() {
  const config = JSON.parse(readFileSync(path.join(pluginRoot, ".mcp.json"), "utf8"));
  return config.mcpServers.jfrog;
}

// VS Code's Copilot harness reads plugin MCP configs in the Claude Code format, which
// writes an environment variable as ${VAR}. ${env:VAR} is the editor's own mcp.json form.
test("the jfrog MCP server url uses the plain ${JFROG_PLATFORM_URL} placeholder", () => {
  assert.deepEqual(jfrogServer(), {
    type: "http",
    url: "https://${JFROG_PLATFORM_URL}/mcp",
  });
});

// When a harness leaves the placeholder unexpanded, /jfrog-init Step 5 writes the real
// host into the url. It only does so for a url that its placeholder pattern matches.
test("/jfrog-init recognizes the jfrog MCP server url as a placeholder to substitute", () => {
  assert.equal(hasMcpPlaceholder(jfrogServer().url), true);
});
